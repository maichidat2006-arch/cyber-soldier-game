const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    transports: ['websocket', 'polling'],
    pingInterval: 10000,
    pingTimeout: 5000
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));

const ADMIN_PASS = "admin123";
const MAP_W = 2400;
const MAP_H = 1800;
const DB_FILE = path.join(__dirname, 'users.json');

// --- DANH MỤC NHÂN VẬT & SÚNG TRONG SHOP ---
const CHARACTERS = {
    rookie: { id: 'rookie', name: 'Tân Binh', price: 0, hp: 100, spd: 7.2, color: '#0ea5e9', desc: 'Cân bằng, dễ điều khiển' },
    shadow: { id: 'shadow', name: 'Sát Thủ Đêm', price: 800, hp: 90, spd: 9.0, color: '#a855f7', desc: 'Tốc độ di chuyển cực nhanh' },
    titan:  { id: 'titan',  name: 'Chiến Binh Titan', price: 1500, hp: 160, spd: 6.2, color: '#f97316', desc: 'Giáp siêu trâu (+60% Máu)' },
    cyber:  { id: 'cyber',  name: 'Đặc Nhiệm Cyber', price: 3000, hp: 130, spd: 8.5, color: '#10b981', desc: 'Toàn diện tốc độ & giáp cao' }
};

const WEAPONS = {
    rifle:   { id: 'rifle',   name: 'Tiểu Liên AK', price: 0,    desc: 'Bắn liên thanh ổn định' },
    shotgun: { id: 'shotgun', name: 'Shotgun 5 Tia', price: 500,  desc: 'Sát thương cận chiến cực lớn' },
    laser:   { id: 'laser',   name: 'Súng Laser',    price: 1200, desc: 'Tia năng lượng xuyên mục tiêu' },
    plasma:  { id: 'plasma',  name: 'Pháo Plasma',   price: 2200, desc: 'Đạn nổ diện rộng gây choáng' },
    minigun: { id: 'minigun', name: 'VIP Minigun',   price: 4500, desc: 'Xả đạn 3 nòng tốc độ tối đa' }
};

const BOSS_TYPES = [
    { type: 'MECH',  name: '🤖 BOSS CƠ KHÍ',  hp: 1500, color: '#991b1b', bulletColor: '#ef4444', reward: 600, spd: 2.2 },
    { type: 'INFERNO', name: '🔥 BOSS HỎA NGỤC', hp: 2200, color: '#c2410c', bulletColor: '#f97316', reward: 900, spd: 2.8 },
    { type: 'FROST', name: '❄️ BOSS BĂNG GIÁ', hp: 3000, color: '#0369a1', bulletColor: '#38bdf8', reward: 1300, spd: 1.9 }
];

// --- CƠ SỞ DỮ LIỆU NGƯỜI CHƠI ---
let usersDB = {};
function loadUsersDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            usersDB = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            Object.values(usersDB).forEach(u => {
                if (u.coins === undefined) u.coins = u.score || 0;
                if (!u.ownedChars) u.ownedChars = ['rookie'];
                if (!u.equippedChar) u.equippedChar = 'rookie';
                if (!u.ownedWeapons) u.ownedWeapons = u.hasVipGun ? ['rifle', 'minigun'] : ['rifle'];
                if (!u.equippedWeapon) u.equippedWeapon = u.hasVipGun ? 'minigun' : 'rifle';
            });
        } else {
            fs.writeFileSync(DB_FILE, JSON.stringify({}, null, 2));
        }
    } catch (e) { usersDB = {}; }
}
function saveUsersDB() {
    try { fs.writeFileSync(DB_FILE, JSON.stringify(usersDB, null, 2)); } catch (e) {}
}
function hashPassword(pass) {
    return crypto.createHash('sha256').update(pass).digest('hex');
}
loadUsersDB();

const walls = [
    { x: 1050, y: 750, w: 300, h: 35 }, { x: 1050, y: 1015, w: 300, h: 35 },
    { x: 920, y: 840, w: 35, h: 120 }, { x: 1445, y: 840, w: 35, h: 120 },
    { x: 400, y: 350, w: 220, h: 35 }, { x: 400, y: 350, w: 35, h: 220 },
    { x: 1780, y: 350, w: 220, h: 35 }, { x: 1965, y: 350, w: 35, h: 220 },
    { x: 400, y: 1415, w: 220, h: 35 }, { x: 400, y: 1230, w: 35, h: 220 },
    { x: 1780, y: 1415, w: 220, h: 35 }, { x: 1965, y: 1230, w: 35, h: 220 },
    { x: 750, y: 550, w: 120, h: 40 }, { x: 1530, y: 550, w: 120, h: 40 },
    { x: 750, y: 1210, w: 120, h: 40 }, { x: 1530, y: 1210, w: 120, h: 40 }
];

const soloWalls = [
    { x: 520, y: 320, w: 160, h: 30 }, { x: 520, y: 550, w: 160, h: 30 },
    { x: 320, y: 400, w: 30, h: 100 }, { x: 850, y: 400, w: 30, h: 100 }
];

let state = {
    maintenance: false,
    doubleScore: false,
    onlineUsers: {}, // socket.id -> username
    worldPlayers: {},
    crates: [],
    bullets: [],
    bosses: [],
    soloQueue: [],
    soloMatches: {},
    banned: [],
    logs: []
};

Object.values(usersDB).forEach(u => {
    if (u.banned && !state.banned.includes(u.username)) state.banned.push(u.username);
});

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
        players: state.worldPlayers,
        banned: state.banned,
        logs: state.logs
    };
}

function getProfilePayload(u) {
    return {
        username: u.username,
        displayName: u.displayName,
        coins: u.coins || 0,
        ownedChars: u.ownedChars || ['rookie'],
        equippedChar: u.equippedChar || 'rookie',
        ownedWeapons: u.ownedWeapons || ['rifle'],
        equippedWeapon: u.equippedWeapon || 'rifle'
    };
}

function checkWall(x, y, r, wallList) {
    for (let w of wallList) {
        if (x + r > w.x && x - r < w.x + w.w && y + r > w.y && y - r < w.y + w.h) return true;
    }
    return false;
}

function getSafeSpawn(w = MAP_W, h = MAP_H, wallList = walls) {
    for (let i = 0; i < 30; i++) {
        const x = Math.floor(Math.random() * (w - 200)) + 100;
        const y = Math.floor(Math.random() * (h - 200)) + 100;
        if (!checkWall(x, y, 25, wallList)) return { x, y };
    }
    return { x: w / 2, y: h / 2 };
}

function spawnCrate(isGold = false) {
    const pos = getSafeSpawn();
    state.crates.push({
        id: Math.random().toString(36).substr(2, 8),
        x: pos.x, y: pos.y,
        val: isGold ? 100 : 25,
        isGold
    });
}
for (let i = 0; i < 35; i++) spawnCrate(false);

function spawnBoss(forcedIdx = null) {
    if (state.bosses.length >= 3) return;
    const idx = forcedIdx !== null ? forcedIdx : Math.floor(Math.random() * BOSS_TYPES.length);
    const tpl = BOSS_TYPES[idx];
    const pos = getSafeSpawn();
    state.bosses.push({
        id: 'boss_' + Math.random().toString(36).substr(2, 6),
        type: tpl.type,
        name: tpl.name,
        x: pos.x, y: pos.y,
        hp: tpl.hp, maxHp: tpl.hp,
        color: tpl.color,
        bulletColor: tpl.bulletColor,
        reward: tpl.reward,
        spd: tpl.spd,
        angle: 0, cd: 0
    });
}
// Khởi tạo sẵn 2 Boss trên bản đồ Thế Giới
spawnBoss(0);
spawnBoss(1);

function buildPlayerEntity(socketId, userRecord, spawnPos) {
    const charCfg = CHARACTERS[userRecord.equippedChar] || CHARACTERS.rookie;
    return {
        id: socketId,
        username: userRecord.username,
        name: userRecord.displayName,
        x: spawnPos.x,
        y: spawnPos.y,
        angle: 0,
        hp: charCfg.hp,
        maxHp: charCfg.hp,
        spd: charCfg.spd,
        color: charCfg.color,
        charId: charCfg.id,
        coins: userRecord.coins || 0,
        frozen: false,
        muted: false,
        talking: false,
        weapon: userRecord.equippedWeapon || 'rifle',
        ownedWeapons: userRecord.ownedWeapons || ['rifle'],
        fireCd: 0,
        input: { up: false, down: false, left: false, right: false }
    };
}

function rewardCoins(username, amount, socketId = null) {
    const u = usersDB[username];
    if (!u) return;
    const finalAmt = amount * (state.doubleScore ? 2 : 1);
    u.coins = (u.coins || 0) + finalAmt;
    if (state.worldPlayers[socketId]) state.worldPlayers[socketId].coins = u.coins;
    if (socketId) io.to(socketId).emit('profile_update', getProfilePayload(u));
}

function leaveAllModes(socket) {
    // Rời hàng chờ Solo
    state.soloQueue = state.soloQueue.filter(id => id !== socket.id);

    // Rời Kênh Thế Giới
    if (state.worldPlayers[socket.id]) {
        delete state.worldPlayers[socket.id];
        socket.leave('world');
        socket.broadcast.to('world').emit('peer_left', socket.id);
    }

    // Rời trận Solo nếu đang đấu
    for (let mId in state.soloMatches) {
        const m = state.soloMatches[mId];
        if (m.players[socket.id]) {
            const opponentId = Object.keys(m.players).find(id => id !== socket.id);
            if (opponentId) {
                const oppUser = usersDB[m.players[opponentId].username];
                if (oppUser) rewardCoins(oppUser.username, 300, opponentId);
                io.to(opponentId).emit('solo_end', { win: true, reason: 'Đối thủ đã thoát trận! Bạn thắng (+300 Xu).' });
            }
            delete state.soloMatches[mId];
        }
    }
}

io.on('connection', (socket) => {
    // --- ĐĂNG KÝ / ĐĂNG NHẬP VÀO SẢNH ---
    socket.on('register', ({ username, password, displayName }) => {
        const uKey = (username || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
        const pass = (password || "").trim();
        const dName = (displayName || username || "Chiến Binh").trim().substring(0, 15);
        if (uKey.length < 3 || uKey.length > 16) return socket.emit('auth_err', '❌ Tên đăng nhập từ 3–16 ký tự!');
        if (pass.length < 4) return socket.emit('auth_err', '❌ Mật khẩu tối thiểu 4 ký tự!');
        if (usersDB[uKey]) return socket.emit('auth_err', '❌ Tên đăng nhập đã có người dùng!');

        usersDB[uKey] = {
            username: uKey, displayName: dName, passwordHash: hashPassword(pass),
            coins: 200, // Tặng tân thủ 200 Xu
            ownedChars: ['rookie'], equippedChar: 'rookie',
            ownedWeapons: ['rifle'], equippedWeapon: 'rifle',
            banned: false
        };
        saveUsersDB();
        state.onlineUsers[socket.id] = uKey;
        socket.emit('lobby_enter', { profile: getProfilePayload(usersDB[uKey]), catalog: { chars: CHARACTERS, weapons: WEAPONS } });
    });

    socket.on('login', ({ username, password }) => {
        const uKey = (username || "").trim().toLowerCase();
        const u = usersDB[uKey];
        if (!u) return socket.emit('auth_err', '❌ Tài khoản không tồn tại!');
        if (u.passwordHash !== hashPassword((password || "").trim())) return socket.emit('auth_err', '❌ Sai mật khẩu!');
        if (u.banned || state.banned.includes(uKey)) return socket.emit('auth_err', '🚫 Tài khoản này đã bị Admin BAN!');

        // Đá phiên cũ nếu trùng tài khoản
        for (let sId in state.onlineUsers) {
            if (state.onlineUsers[sId] === uKey && sId !== socket.id) {
                io.to(sId).emit('kicked', '⚠️ Tài khoản được đăng nhập ở nơi khác!');
            }
        }
        state.onlineUsers[socket.id] = uKey;
        socket.emit('lobby_enter', { profile: getProfilePayload(u), catalog: { chars: CHARACTERS, weapons: WEAPONS } });
    });

    // --- TƯƠNG TÁC TẠI SẢNH (ĐỔI TÊN, MUA SÚNG/NHÂN VẬT, TRANG BỊ) ---
    socket.on('change_name', (newName) => {
        const u = usersDB[state.onlineUsers[socket.id]];
        if (!u) return;
        const clean = (newName || "").trim().substring(0, 15);
        if (clean.length < 2) return socket.emit('lobby_msg', { ok: false, text: 'Tên nhân vật phải từ 2 ký tự trở lên!' });
        u.displayName = clean;
        saveUsersDB();
        socket.emit('profile_update', getProfilePayload(u));
        socket.emit('lobby_msg', { ok: true, text: '✅ Đã đổi tên nhân vật thành: ' + clean });
    });

    socket.on('shop_action', ({ category, itemId }) => {
        const u = usersDB[state.onlineUsers[socket.id]];
        if (!u) return;

        if (category === 'char') {
            const item = CHARACTERS[itemId];
            if (!item) return;
            if (u.ownedChars.includes(itemId)) {
                u.equippedChar = itemId;
                saveUsersDB();
                socket.emit('profile_update', getProfilePayload(u));
                socket.emit('lobby_msg', { ok: true, text: `✅ Đã trang bị nhân vật ${item.name}` });
            } else if (u.coins >= item.price) {
                u.coins -= item.price;
                u.ownedChars.push(itemId);
                u.equippedChar = itemId;
                saveUsersDB();
                socket.emit('profile_update', getProfilePayload(u));
                socket.emit('lobby_msg', { ok: true, text: `🎉 Đã mua & trang bị ${item.name}!` });
            } else {
                socket.emit('lobby_msg', { ok: false, text: '❌ Không đủ Xu để mua nhân vật này!' });
            }
        } else if (category === 'weapon') {
            const item = WEAPONS[itemId];
            if (!item) return;
            if (u.ownedWeapons.includes(itemId)) {
                u.equippedWeapon = itemId;
                saveUsersDB();
                socket.emit('profile_update', getProfilePayload(u));
                socket.emit('lobby_msg', { ok: true, text: `✅ Đã chọn súng chính: ${item.name}` });
            } else if (u.coins >= item.price) {
                u.coins -= item.price;
                u.ownedWeapons.push(itemId);
                u.equippedWeapon = itemId;
                saveUsersDB();
                socket.emit('profile_update', getProfilePayload(u));
                socket.emit('lobby_msg', { ok: true, text: `🎉 Đã mua súng ${item.name}!` });
            } else {
                socket.emit('lobby_msg', { ok: false, text: '❌ Không đủ Xu để mua vũ khí này!' });
            }
        }
    });

    // --- CHẾ ĐỘ 1: VÀO KÊNH THẾ GIỚI ---
    socket.on('join_world', () => {
        if (state.maintenance) return socket.emit('lobby_msg', { ok: false, text: '🚧 Server đang BẢO TRÌ!' });
        const u = usersDB[state.onlineUsers[socket.id]];
        if (!u) return;

        leaveAllModes(socket);
        socket.join('world');
        const spawn = getSafeSpawn(MAP_W, MAP_H, walls);
        const p = buildPlayerEntity(socket.id, u, spawn);
        state.worldPlayers[socket.id] = p;

        socket.emit('match_start', {
            mode: 'WORLD', id: socket.id, walls, crates: state.crates,
            mapW: MAP_W, mapH: MAP_H, doubleScore: state.doubleScore,
            ownedWeapons: u.ownedWeapons
        });
        socket.broadcast.to('world').emit('peer_joined', socket.id);
        io.to('world').emit('chat', { sender: 'SYSTEM', text: `⚔️ ${u.displayName} đã vào Kênh Thế Giới!`, isAdmin: true });
    });

    // --- CHẾ ĐỘ 2: GHÉP TRẬN SOLO 1V1 ---
    socket.on('find_solo', () => {
        if (state.maintenance) return socket.emit('lobby_msg', { ok: false, text: '🚧 Server đang BẢO TRÌ!' });
        const u = usersDB[state.onlineUsers[socket.id]];
        if (!u) return;

        leaveAllModes(socket);
        if (!state.soloQueue.includes(socket.id)) state.soloQueue.push(socket.id);
        socket.emit('solo_searching', true);

        if (state.soloQueue.length >= 2) {
            const p1Id = state.soloQueue.shift();
            const p2Id = state.soloQueue.shift();
            const u1 = usersDB[state.onlineUsers[p1Id]];
            const u2 = usersDB[state.onlineUsers[p2Id]];
            if (!u1 || !u2) return;

            const matchId = 'solo_' + Math.random().toString(36).substr(2, 6);
            const p1 = buildPlayerEntity(p1Id, u1, { x: 180, y: 450 });
            const p2 = buildPlayerEntity(p2Id, u2, { x: 1020, y: 450 });
            p1.kills = 0; p2.kills = 0;

            state.soloMatches[matchId] = {
                id: matchId,
                mapW: 1200, mapH: 900,
                walls: soloWalls,
                players: { [p1Id]: p1, [p2Id]: p2 },
                bullets: []
            };

            const s1 = io.sockets.sockets.get(p1Id);
            const s2 = io.sockets.sockets.get(p2Id);
            if (s1) {
                s1.join(matchId);
                s1.emit('match_start', { mode: 'SOLO', matchId, id: p1Id, walls: soloWalls, crates: [], mapW: 1200, mapH: 900, ownedWeapons: u1.ownedWeapons, opponentName: u2.displayName });
            }
            if (s2) {
                s2.join(matchId);
                s2.emit('match_start', { mode: 'SOLO', matchId, id: p2Id, walls: soloWalls, crates: [], mapW: 1200, mapH: 900, ownedWeapons: u2.ownedWeapons, opponentName: u1.displayName });
                s2.broadcast.to(matchId).emit('peer_joined', p2Id);
            }
        }
    });

    socket.on('cancel_solo', () => {
        state.soloQueue = state.soloQueue.filter(id => id !== socket.id);
        socket.emit('solo_searching', false);
    });

    socket.on('return_lobby', () => {
        leaveAllModes(socket);
        const u = usersDB[state.onlineUsers[socket.id]];
        if (u) {
            saveUsersDB();
            socket.emit('lobby_enter', { profile: getProfilePayload(u), catalog: { chars: CHARACTERS, weapons: WEAPONS } });
        }
    });

    // --- VOICE CHAT WEBRTC ---
    socket.on('webrtc_offer', ({ to, offer }) => io.to(to).emit('webrtc_offer', { from: socket.id, offer }));
    socket.on('webrtc_answer', ({ to, answer }) => io.to(to).emit('webrtc_answer', { from: socket.id, answer }));
    socket.on('webrtc_ice', ({ to, candidate }) => io.to(to).emit('webrtc_ice', { from: socket.id, candidate }));
    socket.on('voice_status', (isTalking) => {
        const p = findActivePlayer(socket.id);
        if (p) p.talking = p.muted ? false : isTalking;
    });

    // --- ĐIỀU KHIỂN TRONG TRẬN ---
    function findActivePlayer(id) {
        if (state.worldPlayers[id]) return state.worldPlayers[id];
        for (let mId in state.soloMatches) {
            if (state.soloMatches[mId].players[id]) return state.soloMatches[mId].players[id];
        }
        return null;
    }

    function findPlayerContext(id) {
        if (state.worldPlayers[id]) return { type: 'WORLD', room: 'world', p: state.worldPlayers[id], bullets: state.bullets };
        for (let mId in state.soloMatches) {
            if (state.soloMatches[mId].players[id]) return { type: 'SOLO', room: mId, p: state.soloMatches[mId].players[id], bullets: state.soloMatches[mId].bullets, match: state.soloMatches[mId] };
        }
        return null;
    }

    socket.on('input', (data) => {
        const p = findActivePlayer(socket.id);
        if (!p || p.frozen || state.maintenance) return;
        p.angle = Math.round(data.angle * 100) / 100;
        p.input = { up: !!data.up, down: !!data.down, left: !!data.left, right: !!data.right };
    });

    socket.on('switch_weapon', (w) => {
        const p = findActivePlayer(socket.id);
        if (p && p.ownedWeapons.includes(w)) p.weapon = w;
    });

    socket.on('shoot', () => {
        const ctxObj = findPlayerContext(socket.id);
        if (!ctxObj) return;
        const { p, bullets, room } = ctxObj;
        if (p.frozen || state.maintenance || p.fireCd > 0) return;

        const tipX = Math.round(p.x + Math.cos(p.angle) * 26);
        const tipY = Math.round(p.y + Math.sin(p.angle) * 26);

        if (p.weapon === 'rifle') {
            p.fireCd = 4;
            const spread = (Math.random() - 0.5) * 0.08;
            bullets.push({ x: tipX, y: tipY, vx: Math.cos(p.angle + spread)*20, vy: Math.sin(p.angle + spread)*20, ownerId: p.id, dmg: 16, color: '#facc15', r: 4, pierce: false, life: 50 });
        } else if (p.weapon === 'shotgun') {
            p.fireCd = 14;
            for (let i = -2; i <= 2; i++) {
                const a = p.angle + i * 0.11;
                bullets.push({ x: tipX, y: tipY, vx: Math.cos(a)*17, vy: Math.sin(a)*17, ownerId: p.id, dmg: 14, color: '#fb923c', r: 3.5, pierce: false, life: 18 });
            }
        } else if (p.weapon === 'laser') {
            p.fireCd = 11;
            bullets.push({ x: tipX, y: tipY, vx: Math.cos(p.angle)*26, vy: Math.sin(p.angle)*26, ownerId: p.id, dmg: 36, color: '#38bdf8', r: 5, pierce: true, life: 45 });
        } else if (p.weapon === 'plasma') {
            p.fireCd = 18;
            bullets.push({ x: tipX, y: tipY, vx: Math.cos(p.angle)*16, vy: Math.sin(p.angle)*16, ownerId: p.id, dmg: 52, color: '#c084fc', r: 7, pierce: false, life: 55 });
        } else if (p.weapon === 'minigun') {
            p.fireCd = 2;
            for (let i = -1; i <= 1; i++) {
                const a = p.angle + i * 0.06 + (Math.random() - 0.5) * 0.05;
                bullets.push({ x: tipX, y: tipY, vx: Math.cos(a)*22, vy: Math.sin(a)*22, ownerId: p.id, dmg: 15, color: '#f43f5e', r: 4, pierce: false, life: 48 });
            }
        }
        io.to(room).emit('shoot_fx', { id: p.id, x: tipX, y: tipY, weapon: p.weapon });
    });

    socket.on('chat', (text) => {
        const ctxObj = findPlayerContext(socket.id);
        if (!ctxObj || !text.trim()) return;
        io.to(ctxObj.room).emit('chat', { sender: ctxObj.p.name, text: text.trim().substring(0, 80), isAdmin: false });
    });

    // --- ADMIN ---
    socket.on('admin_login', (pass) => {
        if (pass === ADMIN_PASS) { socket.join('admins'); socket.emit('admin_ok', getAdminData()); }
        else socket.emit('admin_err', '❌ Sai mật khẩu Admin!');
    });

    socket.on('admin_cmd', ({ cmd, targetId, extra }) => {
        if (!socket.rooms.has('admins')) return;
        const target = state.worldPlayers[targetId];
        if (cmd === 'X2') {
            state.doubleScore = !state.doubleScore;
            io.to('world').emit('x2_status', state.doubleScore);
            io.to('world').emit('banner', state.doubleScore ? '🔥 SỰ KIỆN X2 XU & ĐIỂM BẮT ĐẦU!' : 'Sự kiện x2 đã kết thúc.');
        } else if (cmd === 'GOLD_RAIN') {
            for (let i = 0; i < 25; i++) spawnCrate(true);
            io.to('world').emit('crates_sync', state.crates);
            io.to('world').emit('banner', '💰 ADMIN THẢ MƯA HÒM VÀNG (+100 XU)!');
        } else if (cmd === 'SPAWN_BOSS') {
            spawnBoss();
            io.to('world').emit('banner', '⚠️ BOSS MỚI ĐÃ XUẤT HIỆN TRÊN BẢN ĐỒ!');
        } else if (cmd === 'MAINT') {
            state.maintenance = !state.maintenance;
            if (state.maintenance) {
                saveUsersDB();
                io.emit('kicked', '🚧 Server BẢO TRÌ theo lệnh Admin!');
                state.worldPlayers = {};
            }
        } else if (cmd === 'BROADCAST' && extra) {
            io.emit('banner', extra);
            io.emit('chat', { sender: 'ADMIN', text: extra, isAdmin: true });
        } else if (cmd === 'VIP_GUN' && target) {
            const u = usersDB[target.username];
            if (u && !u.ownedWeapons.includes('minigun')) u.ownedWeapons.push('minigun');
            if (u) u.equippedWeapon = 'minigun';
            target.ownedWeapons = u.ownedWeapons; target.weapon = 'minigun';
            saveUsersDB();
            io.to(target.id).emit('unlock_vip');
        } else if (cmd === 'SCORE' && target) {
            rewardCoins(target.username, 500, target.id);
        } else if (cmd === 'HEAL' && target) { target.hp = target.maxHp; }
        else if (cmd === 'FREEZE' && target) { target.frozen = !target.frozen; }
        else if (cmd === 'MUTE' && target) {
            target.muted = !target.muted;
            if (target.muted) target.talking = false;
            io.to(target.id).emit('force_mute', target.muted);
        } else if (cmd === 'KICK' && target) {
            io.to(target.id).emit('kicked', 'Bạn đã bị Admin KICK!');
            delete state.worldPlayers[targetId];
        } else if (cmd === 'BAN' && target) {
            if (!state.banned.includes(target.username)) state.banned.push(target.username);
            if (usersDB[target.username]) usersDB[target.username].banned = true;
            saveUsersDB();
            io.to(target.id).emit('kicked', '🚫 Tài khoản bị BAN vĩnh viễn!');
            delete state.worldPlayers[targetId];
        } else if (cmd === 'UNBAN' && extra) {
            state.banned = state.banned.filter(n => n !== extra);
            if (usersDB[extra]) usersDB[extra].banned = false;
            saveUsersDB();
        }
        io.to('admins').emit('admin_sync', getAdminData());
    });

    socket.on('disconnect', () => {
        leaveAllModes(socket);
        delete state.onlineUsers[socket.id];
        saveUsersDB();
    });
});

// --- VÒNG LẶP XỬ LÝ GAME (20 FPS) ---
setInterval(() => {
    // 1. KÊNH THẾ GIỚI
    let cratesChanged = false;
    Object.values(state.worldPlayers).forEach(p => {
        if (p.fireCd > 0) p.fireCd--;
        if (p.frozen || state.maintenance) return;

        let nx = p.x, ny = p.y;
        if (p.input.up) ny -= p.spd;
        if (p.input.down) ny += p.spd;
        if (p.input.left) nx -= p.spd;
        if (p.input.right) nx += p.spd;
        nx = Math.max(20, Math.min(MAP_W - 20, nx));
        ny = Math.max(20, Math.min(MAP_H - 20, ny));

        if (!checkWall(nx, p.y, 16, walls)) p.x = Math.round(nx);
        if (!checkWall(p.x, ny, 16, walls)) p.y = Math.round(ny);

        for (let i = state.crates.length - 1; i >= 0; i--) {
            const c = state.crates[i];
            if (Math.hypot(p.x - c.x, p.y - c.y) < 28) {
                rewardCoins(p.username, c.val, p.id);
                p.hp = Math.min(p.maxHp, p.hp + 20);
                state.crates.splice(i, 1);
                spawnCrate(false);
                cratesChanged = true;
                io.to(p.id).emit('sfx', { type: 'pickup' });
            }
        }
    });
    if (cratesChanged) io.to('world').emit('crates_sync', state.crates);

    // Duy trì luôn có ít nhất 2 Boss trên Kênh Thế Giới
    if (state.bosses.length < 2 && Math.random() < 0.02) spawnBoss();

    state.bosses.forEach(b => {
        const pList = Object.values(state.worldPlayers);
        if (pList.length > 0) {
            let nearest = pList[0], minDist = Math.hypot(nearest.x - b.x, nearest.y - b.y);
            for (let p of pList) {
                const d = Math.hypot(p.x - b.x, p.y - b.y);
                if (d < minDist) { minDist = d; nearest = p; }
            }
            b.angle = Math.atan2(nearest.y - b.y, nearest.x - b.x);
            if (minDist > 180) { b.x += Math.cos(b.angle) * b.spd; b.y += Math.sin(b.angle) * b.spd; }
        }
        b.cd++;
        if (b.cd >= 30) {
            const spreadCount = b.type === 'FROST' ? 3 : 2;
            for (let i = -spreadCount; i <= spreadCount; i++) {
                const a = b.angle + i * 0.18;
                state.bullets.push({ x: b.x + Math.cos(a)*40, y: b.y + Math.sin(a)*40, vx: Math.cos(a)*11, vy: Math.sin(a)*11, ownerId: 'BOSS', dmg: 18, color: b.bulletColor, r: 6, pierce: false, life: 65 });
            }
            b.cd = 0;
        }
    });

    for (let i = state.bullets.length - 1; i >= 0; i--) {
        const b = state.bullets[i];
        b.x += b.vx; b.y += b.vy; b.life--;
        if (b.life <= 0 || b.x < 0 || b.x > MAP_W || b.y < 0 || b.y > MAP_H || checkWall(b.x, b.y, 2, walls)) {
            state.bullets.splice(i, 1); continue;
        }

        let hitBoss = false;
        if (b.ownerId !== 'BOSS') {
            for (let bi = state.bosses.length - 1; bi >= 0; bi--) {
                const boss = state.bosses[bi];
                if (Math.hypot(b.x - boss.x, b.y - boss.y) < 38) {
                    boss.hp -= b.dmg;
                    if (!b.pierce) { state.bullets.splice(i, 1); hitBoss = true; }
                    if (boss.hp <= 0) {
                        const killer = state.worldPlayers[b.ownerId];
                        if (killer) {
                            rewardCoins(killer.username, boss.reward, killer.id);
                            io.to('world').emit('banner', `🏆 ${killer.name} HẠ GỤC ${boss.name} (+${boss.reward} XU)!`);
                        }
                        io.to('world').emit('kill_fx', { x: boss.x, y: boss.y });
                        state.bosses.splice(bi, 1);
                    }
                    break;
                }
            }
        }
        if (hitBoss) continue;

        for (let id in state.worldPlayers) {
            const p = state.worldPlayers[id];
            if (p.id !== b.ownerId && Math.hypot(b.x - p.x, b.y - p.y) < 18) {
                p.hp -= b.dmg;
                if (!b.pierce) state.bullets.splice(i, 1);
                if (p.hp <= 0) {
                    io.to('world').emit('kill_fx', { x: p.x, y: p.y });
                    const spawn = getSafeSpawn(MAP_W, MAP_H, walls);
                    p.hp = p.maxHp; p.x = spawn.x; p.y = spawn.y;
                    const killer = state.worldPlayers[b.ownerId];
                    if (killer) rewardCoins(killer.username, 150, killer.id);
                }
                break;
            }
        }
    }

    if (Object.keys(state.worldPlayers).length > 0) {
        const compactP = {};
        for (let id in state.worldPlayers) {
            const p = state.worldPlayers[id];
            compactP[id] = { id: p.id, name: p.name, x: p.x, y: p.y, angle: p.angle, hp: p.hp, maxHp: p.maxHp, coins: p.coins, frozen: p.frozen, muted: p.muted, talking: p.talking, weapon: p.weapon, color: p.color };
        }
        const compactB = state.bullets.map(b => ({ x: Math.round(b.x), y: Math.round(b.y), r: b.r, color: b.color }));
        io.to('world').emit('state', { players: compactP, bullets: compactB, bosses: state.bosses });
    }

    // 2. CÁC TRẬN SOLO 1V1
    for (let mId in state.soloMatches) {
        const m = state.soloMatches[mId];
        Object.values(m.players).forEach(p => {
            if (p.fireCd > 0) p.fireCd--;
            let nx = p.x, ny = p.y;
            if (p.input.up) ny -= p.spd;
            if (p.input.down) ny += p.spd;
            if (p.input.left) nx -= p.spd;
            if (p.input.right) nx += p.spd;
            nx = Math.max(20, Math.min(m.mapW - 20, nx));
            ny = Math.max(20, Math.min(m.mapH - 20, ny));
            if (!checkWall(nx, p.y, 16, m.walls)) p.x = Math.round(nx);
            if (!checkWall(p.x, ny, 16, m.walls)) p.y = Math.round(ny);
        });

        for (let i = m.bullets.length - 1; i >= 0; i--) {
            const b = m.bullets[i];
            b.x += b.vx; b.y += b.vy; b.life--;
            if (b.life <= 0 || b.x < 0 || b.x > m.mapW || b.y < 0 || b.y > m.mapH || checkWall(b.x, b.y, 2, m.walls)) {
                m.bullets.splice(i, 1); continue;
            }
            for (let id in m.players) {
                const p = m.players[id];
                if (p.id !== b.ownerId && Math.hypot(b.x - p.x, b.y - p.y) < 18) {
                    p.hp -= b.dmg;
                    if (!b.pierce) m.bullets.splice(i, 1);
                    if (p.hp <= 0) {
                        io.to(mId).emit('kill_fx', { x: p.x, y: p.y });
                        const killer = m.players[b.ownerId];
                        if (killer) killer.kills = (killer.kills || 0) + 1;

                        // Đấu BO5 (Ai hạ 3 mạng trước thắng)
                        if (killer && killer.kills >= 3) {
                            rewardCoins(killer.username, 500, killer.id);
                            io.to(killer.id).emit('solo_end', { win: true, reason: `🏆 CHIẾN THẮNG SOLO 3-${p.kills || 0}! (+500 Xu)` });
                            io.to(p.id).emit('solo_end', { win: false, reason: `💀 THẤT BẠI TRẬN SOLO (${p.kills || 0}-3)!` });
                            delete state.soloMatches[mId];
                        } else {
                            p.hp = p.maxHp;
                            p.x = p.x < 600 ? 180 : 1020;
                            p.y = 450;
                        }
                    }
                    break;
                }
            }
        }

        if (state.soloMatches[mId]) {
            const compactP = {};
            for (let id in m.players) {
                const p = m.players[id];
                compactP[id] = { id: p.id, name: `${p.name} [${p.kills || 0}/3]`, x: p.x, y: p.y, angle: p.angle, hp: p.hp, maxHp: p.maxHp, coins: p.coins, talking: p.talking, weapon: p.weapon, color: p.color };
            }
            const compactB = m.bullets.map(b => ({ x: Math.round(b.x), y: Math.round(b.y), r: b.r, color: b.color }));
            io.to(mId).emit('state', { players: compactP, bullets: compactB, bosses: [] });
        }
    }
}, 50);

setInterval(() => saveUsersDB(), 10000);
setInterval(() => io.to('admins').emit('admin_sync', getAdminData()), 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🚀 SERVER LOBBY + SOLO + WORLD + SHOP RUNNING ON ${PORT}`));