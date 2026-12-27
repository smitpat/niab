const socket = io();

let myRoom = '';
let myName = '';
let isHost = false;
let myWordsReq = 5;
let numTeams = 2;

// Timer State Management
let turnInterval;
let currentTimeLeft = 0;
let isTurnActive = false;
let turnId = 0;
let currentWord = null;
let wakeLock = null;
let clientId = localStorage.getItem('niab_clientId');
if (!clientId) { clientId = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('niab_clientId', clientId); }

function rejoin() { if (myRoom) socket.emit('joinRoom', { roomCode: myRoom, playerName: myName, clientId }); }
// Every reconnect gets a new socket id, so the seat has to be claimed again.
socket.on('connect', rejoin);
socket.on('needRejoin', rejoin);
socket.on('disconnect', () => setOffline(true));
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !myRoom) return;
    if (socket.connected) rejoin(); else socket.connect();
});
function setOffline(off) {
    let el = document.getElementById('offline-bar');
    if (!el) {
        el = document.createElement('div'); el.id = 'offline-bar';
        el.className = 'fixed top-0 left-0 w-full bg-yellow-400 text-center font-bold p-2 z-50';
        el.innerText = 'Reconnecting… (the server can take about a minute to wake)';
        document.body.appendChild(el);
    }
    el.classList.toggle('hidden', !off);
}

window.onload = () => {
    const savedName = localStorage.getItem('niab_playerName');
    const savedRoom = localStorage.getItem('niab_roomCode');
    if (savedName && savedRoom) {
        document.getElementById('playerName').value = savedName;
        document.getElementById('btn-rejoin').classList.remove('hidden');
        document.getElementById('btn-rejoin').onclick = () => {
            myName = savedName;
            socket.emit('joinRoom', { roomCode: savedRoom, playerName: myName, clientId });
        };
    }
};

const screens = { 
    landing: document.getElementById('landing-screen'), 
    lobby: document.getElementById('lobby-screen'), 
    submit: document.getElementById('submit-screen'), 
    review: document.getElementById('team-review-screen'), 
    game: document.getElementById('game-screen'),
    winner: document.getElementById('winner-screen')
};

function showScreen(screenName) {
    Object.values(screens).forEach(s => s.classList.add('hidden'));
    screens[screenName].classList.remove('hidden');
    if (screenName !== 'landing') {
        document.getElementById('game-banner').classList.remove('hidden');
    }
}

const face = (room, n) => (room.players[n]?.avatar || '🙂').split(' ')[0];
const title = (room, n) => (room.players[n]?.avatar || '').split(' ').slice(1).join(' ');

function updateBanner(roomData) {
    document.getElementById('bannerRoomCode').innerText = myRoom;
    document.getElementById('bannerPlayer').innerText = `${face(roomData, myName)} ${myName}`;
    
    if (roomData && roomData.players[myName] && roomData.players[myName].team !== -1) {
        document.getElementById('bannerTeamContainer').classList.remove('hidden');
        document.getElementById('bannerTeam').innerText = roomData.teams[roomData.players[myName].team].name;
    } else {
        document.getElementById('bannerTeamContainer').classList.add('hidden');
    }
}

function playBeep(frequency = 800, duration = 0.1, type = 'sine') {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type; osc.frequency.setValueAtTime(frequency, ctx.currentTime);
        gain.gain.setValueAtTime(0.5, ctx.currentTime);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(); osc.stop(ctx.currentTime + duration);
    } catch (e) { console.log("Audio not supported"); }
}

function launchConfetti() {
    const container = document.getElementById('confetti-container');
    container.classList.remove('hidden');
    const colors = ['#fde047', '#a3e635', '#38bdf8', '#c084fc', '#f472b6', '#ef4444'];
    
    for(let i=0; i<80; i++) {
        let conf = document.createElement('div');
        conf.classList.add('confetti-piece');
        conf.style.left = Math.random() * 100 + 'vw';
        conf.style.animationDuration = (Math.random() * 3 + 2) + 's';
        conf.style.animationDelay = Math.random() * 2 + 's';
        conf.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
        container.appendChild(conf);
    }
}

document.getElementById('btn-create').addEventListener('click', () => {
    myName = document.getElementById('playerName').value || 'Host';
    const settings = { numTeams: parseInt(document.getElementById('numTeams').value), wordsPerPlayer: parseInt(document.getElementById('wordsReq').value), baseTime: parseInt(document.getElementById('baseTime').value) };
    myWordsReq = settings.wordsPerPlayer; numTeams = settings.numTeams;
    socket.emit('createRoom', { playerName: myName, clientId, settings });
});

document.getElementById('btn-join').addEventListener('click', () => {
    myName = document.getElementById('playerName').value || 'Player';
    const roomCode = document.getElementById('joinCode').value.toUpperCase();
    socket.emit('joinRoom', { roomCode, playerName: myName, clientId });
});

socket.on('errorMsg', (msg) => alert(msg));

socket.on('roomJoined', ({ roomCode, playerName }) => {
    myRoom = roomCode; myName = playerName; setOffline(false);
    localStorage.setItem('niab_playerName', myName); localStorage.setItem('niab_roomCode', myRoom);
    document.getElementById('displayRoomCode').innerText = roomCode;
    history.replaceState(null, '', '/');
});

socket.on('roomGone', () => {
    localStorage.removeItem('niab_roomCode'); myRoom = '';
    alert('That room no longer exists (the server may have restarted). Please start a new one.');
    window.location.href = '/';
});

socket.on('updateRoom', (roomData) => {
    isHost = (roomData.host === myName); myWordsReq = roomData.settings.wordsPerPlayer; numTeams = roomData.settings.numTeams;
    document.getElementById('btn-share').classList.toggle('hidden', !isHost);
    document.getElementById('btn-start-submit').classList.toggle('hidden', !(isHost && roomData.state === 'lobby'));
    renderLobbyOrGame(roomData);
});

function renderLobbyOrGame(roomData) {
    updateBanner(roomData);
    
    if (roomData.state === 'lobby') { updateLobbyRoster(roomData); showScreen('lobby'); } 
    else if (roomData.state === 'submitting') {
        const done = roomData.players[myName].wordsSubmitted;
        if (!done && document.getElementById('word-inputs').innerHTML === '') setupWordInputs();
        document.getElementById('submission-area').classList.toggle('hidden', done);
        document.getElementById('waiting-area').classList.toggle('hidden', !done);
        let force = document.getElementById('btn-force');
        if (!force) {
            force = document.createElement('button'); force.id = 'btn-force';
            force.className = 'w-full bg-gray-700 text-white font-bold p-3 rounded-lg mt-3';
            force.innerText = 'Continue without missing players';
            force.onclick = () => confirm('Skip anyone who has not submitted?') && socket.emit('forceReview');
            document.getElementById('submit-screen').appendChild(force);
        }
        force.classList.toggle('hidden', !isHost);
        updateStatusRoster(roomData); showScreen('submit');
    } 
    else if (roomData.state === 'team_review') { renderTeamReview(roomData); showScreen('review'); } 
    else if (roomData.state === 'playing') { updateGameUI(roomData); showScreen('game'); }
    else if (roomData.state === 'gameover') showWinner(roomData);
}

function updateLobbyRoster(roomData) {
    const rosterDiv = document.getElementById('player-roster'); rosterDiv.innerHTML = '';
    Object.keys(roomData.players).forEach(pName => {
        const pInfo = roomData.players[pName];
        const isOnline = pInfo.online ? '' : '<span class="text-red-500 text-xs">(Offline)</span>';
        const hostCrown = pName === roomData.host ? '👑' : '';
        rosterDiv.innerHTML += `<div class="flex justify-between items-center py-2 border-b last:border-0"><span class="font-medium"><span class="face">${face(roomData, pName)}</span>${pName} ${hostCrown} ${isOnline}</span><span class="text-sm text-gray-500">${title(roomData, pName)}</span></div>`;
    });
}

function updateStatusRoster(roomData) {
    const statusDiv = document.getElementById('status-roster'); statusDiv.innerHTML = '';
    Object.keys(roomData.players).forEach(pName => {
        const pInfo = roomData.players[pName];
        const statusIcon = pInfo.wordsSubmitted ? '✅' : '✍️';
        statusDiv.innerHTML += `<div class="flex justify-between py-1"><span>${face(roomData, pName)} ${pName}</span><span>${pInfo.wordCount} / ${myWordsReq} ${statusIcon}</span></div>`;
    });
}

document.getElementById('btn-start-submit').addEventListener('click', () => socket.emit('startGamePhase', myRoom));

const WORD_WARNINGS = {
    proper: ['looks like a proper noun (a name). Sure you want it?', 'bg-yellow-100 text-yellow-800'],
    unknown: ["isn't in our dictionary. Check the spelling, or keep it if it's a name.", 'bg-yellow-100 text-yellow-800'],
    other: ["doesn't look like a noun. Try a person, place or thing.", 'bg-red-100 text-red-700']
};

function setupWordInputs() {
    const container = document.getElementById('word-inputs'); container.innerHTML = ''; 
    for (let i = 0; i < myWordsReq; i++) container.innerHTML += `<input type="text" class="word-entry w-full p-3 border rounded-lg" placeholder="Noun ${i+1}" autocapitalize="off" maxlength="60"><p class="word-hint hidden text-sm font-bold rounded-lg p-2" role="status"></p>`;
    document.querySelectorAll('.word-entry').forEach(input => {
        const hint = input.nextElementSibling;
        input.addEventListener('input', () => hint.classList.add('hidden'));
        // 'change' fires when the player moves on from a box they edited. It only warns, never blocks.
        input.addEventListener('change', () => {
            const word = input.value.trim();
            if (!word) return;
            socket.emit('checkWord', word, kind => {
                const warning = WORD_WARNINGS[kind];
                if (input.value.trim() !== word || !warning) return;
                hint.innerText = `"${word}" ${warning[0]}`;
                hint.className = `word-hint text-sm font-bold rounded-lg p-2 ${warning[1]}`;
            });
        });
        input.addEventListener('input', () => {
            const currentCount = Array.from(document.querySelectorAll('.word-entry')).filter(inp => inp.value.trim() !== '').length;
            socket.emit('updateWordCount', { roomCode: myRoom, playerName: myName, count: currentCount });
        });
    });
}

document.getElementById('btn-submit-words').addEventListener('click', () => {
    const inputs = document.querySelectorAll('.word-entry');
    const words = Array.from(inputs).map(input => input.value.trim()).filter(w => w !== '');
    if (words.length < myWordsReq) return alert('Please fill out all your words!');
    socket.emit('submitWords', { roomCode: myRoom, playerName: myName, words });
});

document.getElementById('btn-hurry-up').addEventListener('click', () => {
    socket.emit('sendHurryUp', myRoom);
    document.getElementById('btn-hurry-up').innerText = "Nudge Sent!";
    document.getElementById('btn-hurry-up').classList.add('bg-gray-400'); document.getElementById('btn-hurry-up').disabled = true;
    setTimeout(() => { document.getElementById('btn-hurry-up').innerText = '📣 Send "Hurry Up" Nudge'; document.getElementById('btn-hurry-up').classList.remove('bg-gray-400'); document.getElementById('btn-hurry-up').disabled = false; }, 5000);
});

socket.on('receiveHurryUp', () => {
    const toast = document.getElementById('toast-container'); toast.classList.remove('hidden');
    playBeep(300, 0.2, 'square'); setTimeout(() => playBeep(300, 0.2, 'square'), 250);
    setTimeout(() => toast.classList.add('hidden'), 3000);
});

function renderTeamReview(roomData) {
    const rosterDiv = document.getElementById('team-review-roster'); rosterDiv.innerHTML = '';
    roomData.teams.forEach((team, teamIndex) => {
        let membersHtml = team.members.map(pName => {
            const hostCrown = pName === roomData.host ? '👑' : '';
            let controlHtml = '';
            if (isHost) {
                let options = '';
                for(let i = 0; i < roomData.settings.numTeams; i++) options += `<option value="${i}" ${teamIndex === i ? 'selected' : ''}>Move to ${roomData.teams[i].name}</option>`;
                controlHtml = `<select class="review-team-selector bg-gray-100 border rounded px-1 text-xs py-1" data-player="${pName}">${options}</select>`;
            }
            return `<div class="flex justify-between items-center py-2 border-b last:border-0"><span class="font-medium text-gray-700">${face(roomData, pName)} ${pName} ${hostCrown}</span>${controlHtml}</div>`;
        }).join('');
        if (team.members.length === 0) membersHtml = `<div class="text-sm text-gray-400 italic py-2">No members</div>`;
        rosterDiv.innerHTML += `<div class="bg-white border-2 border-indigo-100 rounded-xl p-4 shadow-sm"><h3 class="font-black text-lg text-indigo-700 border-b-2 border-indigo-50 pb-2 mb-2">${team.name}</h3><div class="space-y-1">${membersHtml}</div></div>`;
    });

    if (isHost) {
        document.getElementById('host-start-controls').classList.remove('hidden'); document.getElementById('waiting-for-host-start').classList.add('hidden');
        document.querySelectorAll('.review-team-selector').forEach(sel => { sel.addEventListener('change', (e) => {
            const targetPlayer = e.target.getAttribute('data-player'); const newTeamIndex = parseInt(e.target.value);
            socket.emit('assignTeam', { roomCode: myRoom, targetPlayer, newTeamIndex });
        });});
    } else {
        document.getElementById('host-start-controls').classList.add('hidden'); document.getElementById('waiting-for-host-start').classList.remove('hidden');
    }
}

document.getElementById('btn-confirm-teams').addEventListener('click', () => socket.emit('confirmTeamsAndStart', myRoom));

// --- GAMEPLAY ---
// The server owns the turn; this only draws whatever it last sent, so it is safe to redraw any time.
const $ = id => document.getElementById(id);
const show = (id, yes) => $(id).classList.toggle('hidden', !yes);

function drawTime(sec) {
    $('displayTimer').innerText = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    $('displayTimer').className = `text-2xl font-black w-14 text-right ${sec <= 10 ? 'text-red-500' : 'text-green-500'}`;
}

function runTimer(msLeft) {
    const endsAt = Date.now() + msLeft; // wall clock, so a throttled or sleeping tab catches up
    const tick = () => {
        const sec = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
        if (sec !== currentTimeLeft && sec <= 10) playBeep(sec ? 800 : 400, sec ? 0.1 : 0.5);
        currentTimeLeft = sec; drawTime(sec);
        if (!sec) clearInterval(turnInterval);
    };
    currentTimeLeft = Math.ceil(msLeft / 1000); drawTime(currentTimeLeft);
    turnInterval = setInterval(tick, 250);
}

async function keepAwake(on) {
    try {
        if (on && (!wakeLock || wakeLock.released)) wakeLock = await navigator.wakeLock.request('screen');
        if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* unsupported or low battery */ }
}

function updateGameUI(room) {
    const roundNames = ['Round 1: Description', 'Round 2: One Word', 'Round 3: Act It Out'];
    $('displayRound').innerText = roundNames[room.round - 1] || 'Bonus Round';
    $('scoreboard').innerHTML = room.teams.map(t => `<div class="bg-white p-2 rounded-lg shadow-sm border border-gray-200"><span class="block text-gray-700 font-bold truncate">${t.name}</span><span class="text-indigo-600 font-black text-2xl">${t.score}</span></div>`).join('');

    const team = room.teams[room.turn.teamIndex], actor = room.actor, mine = actor === myName;
    const { id, status, msLeft, pausedBy } = room.turnState;
    turnId = id; currentWord = room.word;
    const away = !room.players[actor]?.online;
    $('turn-indicator').innerText = mine ? "It's your turn!" : `${face(room, actor)} ${actor}'s Turn (${team.name})${away ? ' - offline' : ''}`;

    clearInterval(turnInterval);
    isTurnActive = status === 'running';
    if (isTurnActive) runTimer(msLeft);
    else drawTime(status === 'paused' ? Math.ceil(msLeft / 1000) : (room.carryOver?.time || room.settings.baseTime));

    show('pause-overlay', status === 'paused');
    $('pause-text').innerText = `Paused by ${pausedBy}`;
    show('btn-pause', isTurnActive);
    show('active-player-view', mine && status !== 'idle');
    show('waiting-player-view', !(mine && status !== 'idle'));
    $('current-word').innerText = room.word || '';
    show('btn-start-turn', mine && status === 'idle');
    show('teammate-controls', !mine && isTurnActive && room.players[myName].team === room.turn.teamIndex);

    // Also offered on the pause overlay, so a vanished actor can't strand the game.
    for (const [btnId, parent] of [['btn-skip-turn', 'waiting-player-view'], ['btn-skip-paused', 'pause-overlay']]) {
        if (!$(btnId)) {
            const b = document.createElement('button'); b.id = btnId;
            b.className = 'mt-4 underline text-gray-500 font-bold';
            b.onclick = () => confirm("End this player's turn?") && socket.emit('skipTurn', { turnId });
            $(parent).appendChild(b);
        }
        $(btnId).innerText = `Skip ${actor}'s turn`;
        show(btnId, away || (isHost && !mine));
    }
    keepAwake(mine && status !== 'idle');
}

// Taps made while disconnected are dropped instead of replayed later.
const act = (event, extra = {}) => { if (socket.connected) socket.emit(event, { turnId, ...extra }); };
$('btn-start-turn').addEventListener('click', () => act('startTurn'));
$('btn-pause').addEventListener('click', () => act('pauseGame'));
$('btn-resume').addEventListener('click', () => act('resumeGame'));
$('btn-skip').addEventListener('click', () => act('skipWord'));
$('btn-got-it').addEventListener('click', () => act('wordGuessed', { word: currentWord }));

socket.on('roundOver', ({ keeper, time }) => {
    // A toast, not alert(), because alert() freezes the page until dismissed.
    const el = document.createElement('div');
    el.className = 'fixed top-10 left-4 right-4 z-50 bg-indigo-600 text-white font-bold text-center p-4 rounded-xl';
    el.innerText = 'Round over! Bucket is empty.' + (keeper ? ` ${keeper} keeps ${time} seconds.` : '');
    document.body.appendChild(el); setTimeout(() => el.remove(), 5000);
});

let winnerShown = false;
function showWinner(room) {
    if (winnerShown) return; winnerShown = true;
    clearInterval(turnInterval); keepAwake(false); show('pause-overlay', false); show('game-banner', false);
    localStorage.removeItem('niab_roomCode');
    const sorted = [...room.teams].sort((a, b) => b.score - a.score);
    $('winner-text').innerText = sorted.filter(t => t.score === sorted[0].score).map(t => t.name).join(' & ');
    $('final-scores').innerHTML = sorted.map((t, i) => `<div class="flex justify-between border-b pb-1"><span>${['🥇','🥈','🥉'][i] || ''} ${t.name}</span><span class="text-indigo-600 font-black">${t.score}</span></div>`).join('');
    showScreen('winner'); show('game-banner', false); launchConfetti(); playBeep(783.99, 0.4, 'square');
}

// --- SHARE LINK AND HOW TO PLAY ---
$('btn-share').addEventListener('click', async () => {
    const url = `${location.origin}/?room=${myRoom}`;
    try {
        if (navigator.share) return await navigator.share({ title: 'Smit in a Bucket', text: 'Join my game!', url });
        await navigator.clipboard.writeText(url);
        $('share-note').innerText = 'Link copied. Paste it to your friends.';
    } catch (e) {
        if (e.name !== 'AbortError') $('share-note').innerText = url;
    }
});
$('btn-help').addEventListener('click', () => $('help').showModal());

// Opened from an invite link: fill in the code and hide the host form.
window.addEventListener('load', () => {
    const code = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(code)) return;
    $('joinCode').value = code;
    show('host-panel', false);
    show('invite-note', true);
    if (localStorage.getItem('niab_roomCode') !== code) show('btn-rejoin', false);
});
