const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const classify = require('./words');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static('public'));

const rooms = {};
const HOST_GRACE_MS = 30000;
const ROOM_IDLE_MS = 2 * 60 * 60 * 1000;
const NAMES = ["Tony Tony Chopper", "Bepo", "Karoo", "Moo Deng", "Capybara", "Red Panda", "Sakura", "Daisy", "Peony", "Matcha Mochi", "Sonny Angel", "Smiski"];

const AVATARS = ['🦊 Sneaky Fox', '🐼 Snack Panda', '🐸 Disco Frog', '🦄 Glitter Unicorn', '🐙 Juggling Octopus', '🦖 Tiny Rex', '🐧 Fancy Penguin', '🦥 Turbo Sloth', '🦉 Night Owl', '🐝 Busy Bee', '🦩 Yoga Flamingo', '🐨 Sleepy Koala', '🦝 Trash Bandit', '🐳 Singing Whale', '🦁 Shy Lion', '🐢 Speedy Turtle'];
const pickAvatar = room => { const used = Object.values(room.players).map(p => p.avatar); const free = AVATARS.filter(a => !used.includes(a)); return shuffle(free.length ? free : AVATARS)[0]; };
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const clamp = (v, min, max, def) => Math.min(max, Math.max(min, parseInt(v) || def));
const clean = s => String(s || '').replace(/[<>&"'`]/g, '').trim().slice(0, 20);
const online = (room, n) => !!room.players[n]?.online;
const actorOf = room => { const i = room.turn.teamIndex, m = room.teams[i].members; return m[room.turn.playerIndices[i] % m.length]; };
const newTurn = (room) => { room.turnState = { id: (room.turnState?.id || 0) + 1, status: 'idle', endsAt: 0, left: 0 }; };

// Each player gets their own snapshot. Words are never sent to anyone but the actor.
function sync(room, only) {
    const { bucket, activeBucket, timer, hostTimer, players, turnState: t, ...pub } = room;
    const safe = {};
    for (const [n, p] of Object.entries(players)) safe[n] = { avatar: p.avatar, team: p.team, wordsSubmitted: p.wordsSubmitted, wordCount: p.wordCount, online: p.online };
    const actor = room.state === 'playing' ? actorOf(room) : null;
    const left = t.status === 'running' ? Math.max(0, t.endsAt - Date.now()) : t.left * 1000;
    for (const [n, p] of Object.entries(players)) {
        if (!p.online || (only && n !== only)) continue;
        io.to(p.socketId).emit('updateRoom', { ...pub, players: safe, actor,
            turnState: { id: t.id, status: t.status, msLeft: left, pausedBy: t.pausedBy },
            word: n === actor && t.status !== 'idle' ? activeBucket[0] : null });
    }
}

// Move to the first team/player (from the current position) who is actually connected.
function seekOnlineActor(room) {
    const n = room.teams.length;
    for (let k = 0; k < n; k++) {
        const ti = (room.turn.teamIndex + k) % n, m = room.teams[ti].members;
        for (let j = 0; j < m.length; j++) {
            const idx = (room.turn.playerIndices[ti] + j) % m.length;
            if (online(room, m[idx])) { room.turn.teamIndex = ti; room.turn.playerIndices[ti] = idx; return; }
        }
    }
}

function endTurn(room) {
    clearTimeout(room.timer);
    const ti = room.turn.teamIndex;
    room.turn.playerIndices[ti] = (room.turn.playerIndices[ti] + 1) % (room.teams[ti].members.length || 1);
    room.turn.teamIndex = (ti + 1) % room.teams.length;
    room.carryOver = null;
    seekOnlineActor(room);
    newTurn(room);
}

function run(room, seconds) {
    clearTimeout(room.timer);
    Object.assign(room.turnState, { status: 'running', endsAt: Date.now() + seconds * 1000, pausedBy: null });
    room.timer = setTimeout(() => { endTurn(room); sync(room); }, seconds * 1000);
}

function pause(room, by) {
    if (room.turnState.status !== 'running') return;
    clearTimeout(room.timer);
    const left = Math.max(1, Math.ceil((room.turnState.endsAt - Date.now()) / 1000));
    Object.assign(room.turnState, { status: 'paused', left, pausedBy: by });
}

function assignTeams(room) {
    for (const [name, p] of Object.entries(room.players)) {
        if (p.team !== -1) continue;
        const min = Math.min(...room.teams.map(t => t.members.length));
        const i = shuffle(room.teams.map((t, i) => i)).find(i => room.teams[i].members.length === min);
        p.team = i; room.teams[i].members.push(name);
    }
    room.state = 'team_review';
}

// Keeps the host if they are only briefly away; 'sharky' still reclaims on rejoin.
function watchHost(room) {
    clearTimeout(room.hostTimer);
    if (online(room, room.host)) return;
    room.hostTimer = setTimeout(() => {
        const next = Object.keys(room.players).find(n => online(room, n));
        if (next && !online(room, room.host)) { room.host = next; sync(room); }
    }, HOST_GRACE_MS);
}

io.on('connection', (socket) => {
    // Handlers only act for a socket that currently owns a seat, so stale or unknown sockets are ignored.
    const on = (event, fn) => socket.on(event, (data) => {
        const room = rooms[socket.data.room], name = socket.data.name;
        if (!room || room.players[name]?.socketId !== socket.id) return socket.emit('needRejoin');
        room.touched = Date.now();
        try { fn(room, name, data || {}); } catch (e) { console.error(event, e); }
    });

    function seat(room, name, clientId) {
        room.players[name] = { team: -1, wordsSubmitted: false, wordCount: 0, avatar: room.players[name]?.avatar || pickAvatar(room), ...room.players[name], socketId: socket.id, clientId, online: true };
        socket.data = { room: room.id, name };
        room.touched = Date.now();
        if (name.toLowerCase() === 'sharky' || !room.host) room.host = name;
        watchHost(room);
        socket.emit('roomJoined', { roomCode: room.id, playerName: name });
        sync(room);
    }

    socket.on('checkWord', (word, reply) => { if (typeof reply === 'function') reply(classify(word)); });

    socket.on('createRoom', (data) => {
        const { playerName, clientId, settings = {} } = data || {};
        let id; do { id = Math.random().toString(36).substring(2, 6).toUpperCase(); } while (rooms[id] || id.length < 4);
        const numTeams = clamp(settings.numTeams, 2, 4, 2), names = shuffle(NAMES);
        const room = rooms[id] = {
            id, host: null, state: 'lobby',
            settings: { numTeams, wordsPerPlayer: clamp(settings.wordsPerPlayer, 1, 20, 5), baseTime: clamp(settings.baseTime, 10, 300, 60) },
            players: {}, teams: Array.from({ length: numTeams }, (_, i) => ({ name: names[i], score: 0, members: [] })),
            bucket: [], activeBucket: [], round: 1, carryOver: null,
            turn: { teamIndex: 0, playerIndices: Array(numTeams).fill(0) }
        };
        newTurn(room);
        seat(room, clean(playerName) || 'Host', clientId);
    });

    socket.on('joinRoom', (data) => {
        const { roomCode, playerName, clientId } = data || {};
        const room = rooms[roomCode], name = clean(playerName) || 'Player';
        if (!room) return socket.emit('roomGone');
        const existing = Object.hasOwn(room.players, name) && room.players[name];
        if (existing && existing.online && existing.clientId !== clientId) return socket.emit('errorMsg', 'That name is taken. Pick another.');
        if (!existing && ['playing', 'gameover'].includes(room.state)) return socket.emit('errorMsg', 'Game already in progress.');
        if (!existing && name in {}) return socket.emit('errorMsg', 'Pick another name.');
        seat(room, name, clientId);
    });

    const isHost = (room, name) => room.host === name;

    on('sync', (room, name) => sync(room, name));
    on('startGamePhase', (room, name) => { if (isHost(room, name) && room.state === 'lobby') { room.state = 'submitting'; sync(room); } });
    on('updateWordCount', (room, name, { count }) => { room.players[name].wordCount = clamp(count, 0, 20, 0); sync(room); });

    on('submitWords', (room, name, { words }) => {
        const p = room.players[name];
        if (room.state !== 'submitting' || p.wordsSubmitted || !Array.isArray(words)) return sync(room, name);
        const list = words.map(w => String(w).trim().slice(0, 60)).filter(Boolean).slice(0, room.settings.wordsPerPlayer);
        room.bucket.push(...list);
        Object.assign(p, { wordsSubmitted: true, wordCount: list.length });
        if (Object.values(room.players).every(p => p.wordsSubmitted)) assignTeams(room);
        sync(room);
    });

    // Host escape hatch when someone never comes back during word entry.
    on('forceReview', (room, name) => { if (isHost(room, name) && room.state === 'submitting' && room.bucket.length) { assignTeams(room); sync(room); } });

    on('assignTeam', (room, name, { targetPlayer, newTeamIndex }) => {
        const p = Object.hasOwn(room.players, targetPlayer) && room.players[targetPlayer];
        if (!isHost(room, name) || room.state !== 'team_review' || !p || !room.teams[newTeamIndex]) return;
        if (p.team !== -1) room.teams[p.team].members = room.teams[p.team].members.filter(n => n !== targetPlayer);
        p.team = newTeamIndex; room.teams[newTeamIndex].members.push(targetPlayer);
        sync(room);
    });

    on('confirmTeamsAndStart', (room, name) => {
        if (!isHost(room, name) || room.state !== 'team_review') return;
        room.state = 'playing'; room.activeBucket = shuffle(room.bucket);
        seekOnlineActor(room); newTurn(room); sync(room);
    });

    on('sendHurryUp', (room) => {
        for (const p of Object.values(room.players)) if (!p.wordsSubmitted && p.online) io.to(p.socketId).emit('receiveHurryUp');
    });

    // turnId rejects late or duplicate taps that belong to an earlier turn.
    const live = (room, turnId, status) => room.state === 'playing' && room.turnState.id === turnId && room.turnState.status === status;

    on('startTurn', (room, name, { turnId }) => {
        if (!live(room, turnId, 'idle') || name !== actorOf(room)) return sync(room, name);
        const seconds = room.carryOver?.time || room.settings.baseTime;
        room.carryOver = null; run(room, seconds); sync(room);
    });

    on('pauseGame', (room, name, { turnId }) => { if (live(room, turnId, 'running')) { pause(room, name); sync(room); } });
    on('resumeGame', (room, name, { turnId }) => { if (live(room, turnId, 'paused')) { run(room, room.turnState.left); sync(room); } });

    // For an actor who is asleep or gone.
    on('skipTurn', (room, name, { turnId }) => {
        if (room.state !== 'playing' || room.turnState.id !== turnId) return;
        if (!isHost(room, name) && online(room, actorOf(room))) return;
        endTurn(room); sync(room);
    });

    on('skipWord', (room, name, { turnId }) => {
        if (!live(room, turnId, 'running') || room.players[name].team !== room.turn.teamIndex || room.activeBucket.length <= 1) return;
        room.activeBucket.push(room.activeBucket.shift()); sync(room);
    });

    on('wordGuessed', (room, name, { turnId, word }) => {
        if (!live(room, turnId, 'running') || name !== actorOf(room) || word !== room.activeBucket[0]) return sync(room, name);
        room.teams[room.turn.teamIndex].score += 1;
        room.activeBucket.shift();
        if (!room.activeBucket.length) {
            const left = Math.floor((room.turnState.endsAt - Date.now()) / 1000);
            clearTimeout(room.timer);
            room.round += 1;
            if (room.round > 3) { room.state = 'gameover'; }
            else {
                room.activeBucket = shuffle(room.bucket);
                if (left > 0) { room.carryOver = { time: left, teamIndex: room.turn.teamIndex }; newTurn(room); }
                else endTurn(room);
                io.to(room.id).emit('roundOver', { keeper: left > 0 ? name : null, time: left });
            }
        }
        sync(room);
    });

    socket.on('disconnect', () => {
        const room = rooms[socket.data.room], p = room?.players[socket.data.name];
        if (!p || p.socketId !== socket.id) return; // already rejoined on a newer socket
        p.online = false;
        if (room.state === 'playing' && socket.data.name === actorOf(room)) pause(room, `${socket.data.name} (disconnected)`);
        watchHost(room);
        sync(room);
    });
});

// Free tier has limited memory: drop rooms nobody has used for a while.
setInterval(() => {
    for (const [id, room] of Object.entries(rooms)) {
        if (Date.now() - room.touched > ROOM_IDLE_MS && !Object.values(room.players).some(p => p.online)) {
            clearTimeout(room.timer); clearTimeout(room.hostTimer); delete rooms[id];
        }
    }
}, 10 * 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
