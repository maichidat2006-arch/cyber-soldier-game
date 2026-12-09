const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));

const ADMIN_PASS = "admin123";
const MAP_W = 2400;
const MAP_H = 1800;
const DB_FILE = path.join(__dirname, 'users.json');

// --- HỆ THỐNG LƯU TRỮ DỮ LIỆU NGƯỜI CHƠI (users.json) ---
let usersDB = {};
function loadUsersDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            usersDB = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            console.log(`📂 Đã tải ${Object.keys(usersDB).length} tài khoản người chơi từ users.json`);
        } else {
            fs.writeFileSync(DB_FILE, JSON.stringify({}, null, 2));
        }
    } catch (e) {
        console.error("Lỗi đọc users.json:", e);
        usersDB = {};
    }
}

function saveUsersDB() {
    try {
        fs.writeFileSync(DB_FILE, JSON.stringify(usersDB, null, 2));
    } catch (e) {
        console.error("Lỗi lưu users.json:", e);
    }
}

function hashPassword(pass) {
    return crypto.createHash('sha256').update(pass).digest('hex');
}

loadUsersDB();

let state = {
    maintenance: false,
    doubleScore: false,
    players: {},
    crates: [],
    bullets: [],
    boss: null,
    banned: [],
    logs: []
};

Object.values(usersDB).forEach(u => {
    if (u.banned && !state.banned.includes(u.username)) {
        state.banned.push(u.username);
    }
});

const walls = [
    { x: 1050, y: 750, w: 300, h: 35 },
    { x: 1050, y: 1015, w: 300, h: 35 },
    { x: 920, y: 840, w: 35, h: 120 },
    { x: 1445, y: 840, w: 35, h: 120 },
    { x: 400, y: 350, w: 220, h: 35 },
    { x: 400, y: 350, w: 35, h: 220 },
    { x: 1780, y: 350, w: 220, h: 35 },
    { x: 1965, y: 350, w: 35, h: 220 },
    { x: 400, y: 1415, w: 220, h: 35 },
    { x: 400, y: 1230, w: 35, h: 220 },
    { x: 1780, y: 1415, w: 220, h: 35 },
    { x: 1965, y: 1230, w: 35, h: 220 },
    { x: 750, y: 550, w: 120, h: 40 },
    { x: 1530, y: 550, w: 120, h: 40 },
    { x: 750, y: 1210, w: 120, h: 40 },
    { x: 1530, y: 1210, w: 120, h: 40 }
];

function addLog(msg) {
    const time = new Date().toLocaleTimeString();
    state.logs.unshift(`[${time}] ${msg}`);
    if (state.logs.length > 30) state.logs.pop();
    io.to('admins').emit('admin_sync', getAdminData());
}

function getAdminData() {
    return {
        maintenance: state.maintenance,
        doubleScore: state.doubleScore,
        players: state.players,
        banned: state.banned,
        logs: state.logs
    };
}

function syncPlayerToDB(p) {
    if (!p || !p.username || !usersDB[p.username]) return;
    usersDB[p.username].score = p.score;
    usersDB[p.username].hasVipGun = p.hasVipGun;
    usersDB[p.username].color = p.color;
    usersDB[p.username].lastSeen = new Date().toLocaleString('vi-VN');
}

function checkWall(x, y, r) {
    for (let w of walls) {
        if (x + r > w.x && x - r < w.x + w.w && y + r > w.y && y - r < w.y + w.h) return true;
    }
    return false;
}

function getSafeSpawn() {
    for (let i = 0; i < 30; i++) {
        const x = Math.floor(Math.random() * (MAP_W - 200)) + 100;
        const y = Math.floor(Math.random() * (MAP_H - 200)) + 100;
        if (!checkWall(x, y, 25)) return { x, y };
    }
    return { x: 1200, y: 900 };
}

function spawnCrate(isGold = false) {
    const pos = getSafeSpawn();
    state.crates.push({
        id: Math.random().toString(36).substr(2, 8),
        x: pos.x,
        y: pos.y,
        val: isGold ? 100 : 20,
        isGold
    });
}
for (let i = 0; i < 45; i++) spawnCrate(false);

function enterArena(socket, userRecord) {
    if (state.maintenance) {
        socket.emit('auth_err', '🚧 Server đang BẢO TRÌ theo lệnh Admin!');
        return;
    }
    if (userRecord.banned || state.banned.includes(userRecord.username)) {
        socket.emit('auth_err', '🚫 Tài khoản này đã bị Admin BAN vĩnh viễn!');
        return;
    }

    for (let id in state.players) {
        if (state.players[id].username === userRecord.username) {
            io.to(id).emit('kicked', '⚠️ Tài khoản của bạn vừa được đăng nhập ở thiết bị khác!');
            delete state.players[id];
        }
    }

    const spawn = getSafeSpawn();
    state.players[socket.id] = {
        id: socket.id,
        username: userRecord.username,
        name: userRecord.displayName,
        x: spawn.x,
        y: spawn.y,
        angle: 0,
        hp: 100,
        score: userRecord.score || 0,
        frozen: false,
        muted: false,
        talking: false,
        weapon: userRecord.hasVipGun ? 'minigun' : 'rifle',
        hasVipGun: !!userRecord.hasVipGun,
        color: userRecord.color || '#0ea5e9',
        fireCd: 0
    };

    addLog(`"${userRecord.displayName}" (@${userRecord.username}) đã đăng nhập vào game (Điểm: ${userRecord.score || 0}).`);
    socket.emit('joined', {
        id: socket.id,
        walls,
        mapW: MAP_W,
        mapH: MAP_H,
        doubleScore: state.doubleScore,
        hasVipGun: !!userRecord.hasVipGun,
        userInfo: {
            username: userRecord.username,
            displayName: userRecord.displayName,
            score: userRecord.score || 0,
            hasVipGun: !!userRecord.hasVipGun
        }
    });
    socket.broadcast.emit('peer_joined', socket.id);
    io.emit('chat', { sender: 'SYSTEM', text: `⚔️ ${userRecord.displayName} đã tham chiến!`, isAdmin: true });
    io.to('admins').emit('admin_sync', getAdminData());
}

io.on('connection', (socket) => {
    socket.on('register', ({ username, password, displayName }) => {
        const uKey = (username || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
        const pass = (password || "").trim();
        const dName = (displayName || username || "Chiến Binh").trim().substring(0, 15);

        if (uKey.length < 3 || uKey.length > 16) {
            socket.emit('auth_err', '❌ Tên đăng nhập phải từ 3–16 ký tự (chữ không dấu hoặc số)!');
            return;
        }
        if (pass.length < 4) {
            socket.emit('auth_err', '❌ Mật khẩu phải có ít nhất 4 ký tự!');
            return;
        }
        if (usersDB[uKey]) {
            socket.emit('auth_err', '❌ Tên đăng nhập này đã có người sử dụng!');
            return;
        }

        const colors = ['#0ea5e9', '#ef4444', '#a855f7', '#f97316', '#10b981', '#ec4899'];
        usersDB[uKey] = {
            username: uKey,
            displayName: dName,
            passwordHash: hashPassword(pass),
            score: 0,
            hasVipGun: false,
            banned: false,
            color: colors[Math.floor(Math.random() * colors.length)],
            createdAt: new Date().toLocaleString('vi-VN'),
            lastSeen: new Date().toLocaleString('vi-VN')
        };
        saveUsersDB();
        addLog(`Tài khoản mới được tạo: "${dName}" (@${uKey}).`);
        enterArena(socket, usersDB[uKey]);
    });

    socket.on('login', ({ username, password }) => {
        const uKey = (username || "").trim().toLowerCase();
        const pass = (password || "").trim();
        const userRecord = usersDB[uKey];

        if (!userRecord) {
            socket.emit('auth_err', '❌ Tài khoản không tồn tại! Hãy bấm tab Đăng Ký nếu chưa có.');
            return;
        }
        if (userRecord.passwordHash !== hashPassword(pass)) {
            socket.emit('auth_err', '❌ Sai mật khẩu đăng nhập!');
            return;
        }

        enterArena(socket, userRecord);
    });

    socket.on('webrtc_offer', ({ to, offer }) => io.to(to).emit('webrtc_offer', { from: socket.id, offer }));
    socket.on('webrtc_answer', ({ to, answer }) => io.to(to).emit('webrtc_answer', { from: socket.id, answer }));
    socket.on('webrtc_ice', ({ to, candidate }) => io.to(to).emit('webrtc_ice', { from: socket.id, candidate }));
    socket.on('voice_status', (isTalking) => {
        const p = state.players[socket.id];
        if (p) p.talking = p.muted ? false : isTalking;
    });

    socket.on('input', (data) => {
        const p = state.players[socket.id];
        if (!p || p.frozen || state.maintenance) return;

        p.angle = data.angle;
        let nx = p.x, ny = p.y;
        const spd = 5;
        if (data.up) ny -= spd;
        if (data.down) ny += spd;
        if (data.left) nx -= spd;
        if (data.right) nx += spd;

        nx = Math.max(20, Math.min(MAP_W - 20, nx));
        ny = Math.max(20, Math.min(MAP_H - 20, ny));

        if (!checkWall(nx, p.y, 16)) p.x = nx;
        if (!checkWall(p.x, ny, 16)) p.y = ny;

        for (let i = state.crates.length - 1; i >= 0; i--) {
            const c = state.crates[i];
            if (Math.hypot(p.x - c.x, p.y - c.y) < 26) {
                p.score += c.val * (state.doubleScore ? 2 : 1);
                p.hp = Math.min(100, p.hp + 15);
                syncPlayerToDB(p);
                state.crates.splice(i, 1);
                spawnCrate(false);
                socket.emit('sfx', { type: 'pickup' });
            }
        }
    });

    socket.on('switch_weapon', (w) => {
        const p = state.players[socket.id];
        if (!p) return;
        if (['rifle', 'shotgun', 'laser'].includes(w) || (w === 'minigun' && p.hasVipGun)) {
            p.weapon = w;
        }
    });

    socket.on('shoot', () => {
        const p = state.players[socket.id];
        if (!p || p.frozen || state.maintenance || p.fireCd > 0) return;

        const tipX = p.x + Math.cos(p.angle) * 26;
        const tipY = p.y + Math.sin(p.angle) * 26;

        if (p.weapon === 'rifle') {
            p.fireCd = 6;
            const spread = (Math.random() - 0.5) * 0.08;
            state.bullets.push({ x: tipX, y: tipY, vx: Math.cos(p.angle + spread)*14, vy: Math.sin(p.angle + spread)*14, ownerId: p.id, dmg: 16, color: '#facc15', r: 4, pierce: false, life: 75 });
        } else if (p.weapon === 'shotgun') {
            p.fireCd = 20;
            for (let i = -2; i <= 2; i++) {
                const a = p.angle + i * 0.11;
                state.bullets.push({ x: tipX, y: tipY, vx: Math.cos(a)*12, vy: Math.sin(a)*12, ownerId: p.id, dmg: 13, color: '#fb923c', r: 3.5, pierce: false, life: 26 });
            }
        } else if (p.weapon === 'laser') {
            p.fireCd = 16;
            state.bullets.push({ x: tipX, y: tipY, vx: Math.cos(p.angle)*19, vy: Math.sin(p.angle)*19, ownerId: p.id, dmg: 35, color: '#38bdf8', r: 5, pierce: true, life: 65 });
        } else if (p.weapon === 'minigun') {
            p.fireCd = 3;
            for (let i = -1; i <= 1; i++) {
                const a = p.angle + i * 0.06 + (Math.random() - 0.5) * 0.05;
                state.bullets.push({ x: tipX, y: tipY, vx: Math.cos(a)*16, vy: Math.sin(a)*16, ownerId: p.id, dmg: 15, color: '#f43f5e', r: 4, pierce: false, life: 70 });
            }
        }
        io.emit('shoot_fx', { id: p.id, x: tipX, y: tipY, weapon: p.weapon });
    });

    socket.on('chat', (text) => {
        const p = state.players[socket.id];
        if (!p || !text.trim()) return;
        io.emit('chat', { sender: p.name, text: text.trim().substring(0, 80), isAdmin: false });
    });

    socket.on('admin_login', (pass) => {
        if (pass === ADMIN_PASS) {
            socket.join('admins');
            socket.emit('admin_ok', getAdminData());
            addLog('Admin đã kết nối vào Bảng Quản Trị.');
        } else {
            socket.emit('admin_err', '❌ Sai mật khẩu Admin!');
        }
    });

    socket.on('admin_cmd', ({ cmd, targetId, extra }) => {
        if (!socket.rooms.has('admins')) return;
        const target = state.players[targetId];

        if (cmd === 'X2') {
            state.doubleScore = !state.doubleScore;
            io.emit('x2_status', state.doubleScore);
            io.emit('banner', state.doubleScore ? '🔥 SỰ KIỆN X2 ĐIỂM TOÀN SERVER BẮT ĐẦU!' : 'Sự kiện x2 điểm đã kết thúc.');
            addLog(`Admin ${state.doubleScore ? 'BẬT' : 'TẮT'} x2 điểm.`);
        } else if (cmd === 'GOLD_RAIN') {
            for (let i = 0; i < 30; i++) spawnCrate(true);
            io.emit('banner', '💰 ADMIN ĐÃ THẢ HÒM TIẾP TẾ VÀNG (+100 ĐIỂM) KHẮP BẢN ĐỒ!');
            addLog('Admin thả mưa hòm vàng.');
        } else if (cmd === 'SPAWN_BOSS') {
            state.boss = { x: 1200, y: 900, hp: 1500, maxHp: 1500, angle: 0, cd: 0 };
            io.emit('banner', '⚠️ CẢNH BÁO: ADMIN ĐÃ TRIỆU HỒI BOSS CƠ KHÍ Ở TRUNG TÂM BẢN ĐỒ!');
            addLog('Admin triệu hồi Boss Cơ Khí.');
        } else if (cmd === 'MAINT') {
            state.maintenance = !state.maintenance;
            addLog(`Admin ${state.maintenance ? 'BẬT' : 'TẮT'} bảo trì server.`);
            if (state.maintenance) {
                Object.values(state.players).forEach(pl => syncPlayerToDB(pl));
                saveUsersDB();
                Object.keys(state.players).forEach(id => io.to(id).emit('kicked', '🚧 Server đóng cửa BẢO TRÌ theo lệnh Admin! Dữ liệu của bạn đã được lưu an toàn.'));
                state.players = {};
            }
        } else if (cmd === 'BROADCAST' && extra) {
            io.emit('banner', extra);
            io.emit('chat', { sender: 'ADMIN', text: extra, isAdmin: true });
            addLog(`[THÔNG BÁO]: ${extra}`);
        } else if (cmd === 'VIP_GUN' && target) {
            target.hasVipGun = true;
            target.weapon = 'minigun';
            syncPlayerToDB(target);
            saveUsersDB();
            io.to(target.id).emit('unlock_vip');
            io.to(target.id).emit('banner', '🔫 ADMIN ĐÃ CẤP CHO BẠN SÚNG VIP MINIGUN (ĐÃ LƯU VĨNH VIỄN)!');
            addLog(`Admin cấp Súng VIP cho "${target.name}".`);
        } else if (cmd === 'SCORE' && target) {
            target.score += 500;
            syncPlayerToDB(target);
            saveUsersDB();
            io.to(target.id).emit('banner', '🎁 Admin đã tặng bạn +500 ĐIỂM!');
            addLog(`Admin tặng +500đ cho "${target.name}".`);
        } else if (cmd === 'HEAL' && target) {
            target.hp = 100;
            addLog(`Admin hồi đầy máu cho "${target.name}".`);
        } else if (cmd === 'FREEZE' && target) {
            target.frozen = !target.frozen;
            addLog(`Admin ${target.frozen ? 'ĐÓNG BĂNG' : 'GỠ BĂNG'} "${target.name}".`);
        } else if (cmd === 'MUTE' && target) {
            target.muted = !target.muted;
            if (target.muted) target.talking = false;
            io.to(target.id).emit('force_mute', target.muted);
            addLog(`Admin ${target.muted ? 'CẤM MIC' : 'MỞ MIC'} "${target.name}".`);
        } else if (cmd === 'KICK' && target) {
            syncPlayerToDB(target);
            saveUsersDB();
            io.to(target.id).emit('kicked', 'Bạn đã bị Admin KICK khỏi Server!');
            addLog(`Admin KICK "${target.name}".`);
            delete state.players[targetId];
        } else if (cmd === 'BAN' && target) {
            if (!state.banned.includes(target.username)) state.banned.push(target.username);
            if (usersDB[target.username]) usersDB[target.username].banned = true;
            syncPlayerToDB(target);
            saveUsersDB();
            io.to(target.id).emit('kicked', '🚫 Tài khoản của bạn đã bị Admin BAN vĩnh viễn!');
            addLog(`Admin BAN vĩnh viễn tài khoản @${target.username}.`);
            delete state.players[targetId];
        } else if (cmd === 'UNBAN' && extra) {
            state.banned = state.banned.filter(n => n !== extra);
            if (usersDB[extra]) usersDB[extra].banned = false;
            saveUsersDB();
            addLog(`Admin gỡ Ban cho tài khoản @${extra}.`);
        }
        io.to('admins').emit('admin_sync', getAdminData());
    });

    socket.on('disconnect', () => {
        const p = state.players[socket.id];
        if (p) {
            syncPlayerToDB(p);
            saveUsersDB();
            addLog(`"${p.name}" (@${p.username}) đã thoát & lưu dữ liệu (${p.score}đ).`);
            delete state.players[socket.id];
            io.emit('peer_left', socket.id);
            io.to('admins').emit('admin_sync', getAdminData());
        }
    });
});

setInterval(() => {
    Object.values(state.players).forEach(p => { if (p.fireCd > 0) p.fireCd--; });

    if (state.boss) {
        const b = state.boss;
        const pList = Object.values(state.players);
        if (pList.length > 0) {
            let nearest = pList[0];
            let minDist = Math.hypot(nearest.x - b.x, nearest.y - b.y);
            for (let p of pList) {
                const d = Math.hypot(p.x - b.x, p.y - b.y);
                if (d < minDist) { minDist = d; nearest = p; }
            }
            b.angle = Math.atan2(nearest.y - b.y, nearest.x - b.x);
            if (minDist > 180) {
                b.x += Math.cos(b.angle) * 1.8;
                b.y += Math.sin(b.angle) * 1.8;
            }
        }
        b.cd++;
        if (b.cd >= 40) {
            for (let i = -2; i <= 2; i++) {
                const a = b.angle + i * 0.2;
                state.bullets.push({ x: b.x + Math.cos(a)*40, y: b.y + Math.sin(a)*40, vx: Math.cos(a)*8, vy: Math.sin(a)*8, ownerId: 'BOSS', dmg: 20, color: '#ef4444', r: 6, pierce: false, life: 90 });
            }
            b.cd = 0;
        }
    }

    for (let i = state.bullets.length - 1; i >= 0; i--) {
        const b = state.bullets[i];
        b.x += b.vx; b.y += b.vy; b.life--;

        if (b.life <= 0 || b.x < 0 || b.x > MAP_W || b.y < 0 || b.y > MAP_H || checkWall(b.x, b.y, 2)) {
            io.emit('hit_fx', { x: b.x, y: b.y, color: '#94a3b8' });
            state.bullets.splice(i, 1);
            continue;
        }

        if (state.boss && b.ownerId !== 'BOSS' && Math.hypot(b.x - state.boss.x, b.y - state.boss.y) < 38) {
            state.boss.hp -= b.dmg;
            io.emit('hit_fx', { x: b.x, y: b.y, color: '#facc15' });
            if (!b.pierce) state.bullets.splice(i, 1);
            if (state.boss.hp <= 0) {
                const killer = state.players[b.ownerId];
                if (killer) {
                    killer.score += 1000;
                    syncPlayerToDB(killer);
                    saveUsersDB();
                    io.emit('banner', `🏆 ${killer.name} ĐÃ HẠ GỤC BOSS CƠ KHÍ (+1000 ĐIỂM)!`);
                    addLog(`${killer.name} tiêu diệt Boss.`);
                }
                io.emit('kill_fx', { x: state.boss.x, y: state.boss.y });
                state.boss = null;
            }
            continue;
        }

        for (let id in state.players) {
            const p = state.players[id];
            if (p.id !== b.ownerId && Math.hypot(b.x - p.x, b.y - p.y) < 18) {
                p.hp -= b.dmg;
                io.emit('hit_fx', { x: b.x, y: b.y, color: '#ef4444' });
                if (!b.pierce) state.bullets.splice(i, 1);
                if (p.hp <= 0) {
                    io.emit('kill_fx', { x: p.x, y: p.y });
                    const spawn = getSafeSpawn();
                    p.hp = 100;
                    p.x = spawn.x;
                    p.y = spawn.y;
                    const killer = state.players[b.ownerId];
                    if (killer) {
                        killer.score += 150 * (state.doubleScore ? 2 : 1);
                        syncPlayerToDB(killer);
                    }
                }
                break;
            }
        }
    }

    io.emit('state', {
        players: state.players,
        crates: state.crates,
        bullets: state.bullets,
        boss: state.boss
    });
}, 33);

setInterval(() => {
    const activePlayers = Object.values(state.players);
    if (activePlayers.length > 0) {
        activePlayers.forEach(p => syncPlayerToDB(p));
        saveUsersDB();
    }
}, 5000);

setInterval(() => io.to('admins').emit('admin_sync', getAdminData()), 500);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 SERVER ACCOUNT + SAVE DATA + VOICE ĐANG CHẠY TẠI CỔNG ${PORT}`);
});