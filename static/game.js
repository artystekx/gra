const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
const scoreElement = document.getElementById('score');
const countElement = document.getElementById('count');
const authScreen = document.getElementById('auth-screen');
const gameContainer = document.getElementById('game-container');
const authMsg = document.getElementById('auth-msg');

const socket = io();

let myId = null;
let players = {};
let bullets = [];
let particles = [];
let muzzleFlashes = [];
const keys = {};
let lastMoveEmit = 0;
let isGameStarted = false;

// Fixed dimensions
const GAME_WIDTH = 800;
const GAME_HEIGHT = 600;

function resize() {
    const scale = Math.min(window.innerWidth / GAME_WIDTH, window.innerHeight / GAME_HEIGHT);
    canvas.width = GAME_WIDTH;
    canvas.height = GAME_HEIGHT;
    canvas.style.width = (GAME_WIDTH * scale) + "px";
    canvas.style.height = (GAME_HEIGHT * scale) + "px";
}
window.addEventListener('resize', resize);
resize();

// Auth Logic
document.getElementById('register-btn').onclick = () => {
    const u = document.getElementById('username').value;
    const p = document.getElementById('password').value;
    if (u.length < 3) return authMsg.innerText = "Login za krótki";
    socket.emit('register', { username: u, password: p });
};

document.getElementById('login-btn').onclick = () => {
    const u = document.getElementById('username').value;
    const p = document.getElementById('password').value;
    socket.emit('login', { username: u, password: p });
};

socket.on('auth_success', (data) => {
    authScreen.style.display = 'none';
    gameContainer.style.display = 'flex';
    document.getElementById('current-user').innerText = data.username;
    isGameStarted = true;
    socket.emit('start_game', data.username);
});

socket.on('auth_error', (msg) => {
    authMsg.innerText = msg;
});

// Input handling
window.addEventListener('keydown', e => keys[e.code] = true);
window.addEventListener('keyup', e => keys[e.code] = false);

window.addEventListener('mousedown', e => {
    if (!isGameStarted || !myId || !players[myId]) return;
    const player = players[myId];

    // Calculate click coordinates relative to canvas scale
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const mouseX = (e.clientX - rect.left) * scaleX;
    const mouseY = (e.clientY - rect.top) * scaleY;

    const angle = Math.atan2(mouseY - player.y, mouseX - player.x);

    const bullet = {
        x: player.x + Math.cos(angle) * 30,
        y: player.y + Math.sin(angle) * 30,
        angle: angle,
        speed: 12,
        owner: myId,
        id: Math.random().toString(36).substr(2, 9)
    };

    muzzleFlashes.push({
        x: player.x + Math.cos(angle) * 25,
        y: player.y + Math.sin(angle) * 25,
        angle: angle,
        life: 1.0,
        color: player.color
    });

    socket.emit('shoot', bullet);
});

// Socket events
socket.on('init', data => {
    myId = data.id;
    players = data.players;
    Object.values(players).forEach(p => { p.targetX = p.x; p.targetY = p.y; });
    updatePlayerCount();
});

socket.on('new_player', player => {
    player.targetX = player.x; player.targetY = player.y;
    players[player.id] = player;
    updatePlayerCount();
});

socket.on('player_disconnected', id => {
    delete players[id];
    updatePlayerCount();
});

socket.on('player_moved', data => {
    if (players[data.id]) {
        players[data.id].targetX = data.x;
        players[data.id].targetY = data.y;
    }
});

socket.on('new_bullet', bullet => {
    bullets.push(bullet);
});

socket.on('player_hit', data => {
    if (players[data.targetId]) {
        createExplosion(players[data.targetId].x, players[data.targetId].y, players[data.targetId].color);
        players[data.targetId].x = data.respawnX;
        players[data.targetId].y = data.respawnY;
        players[data.targetId].targetX = data.respawnX;
        players[data.targetId].targetY = data.respawnY;
    }
    if (players[data.shooterId]) players[data.shooterId].score = data.newScore;
    if (data.shooterId === myId) scoreElement.innerText = data.newScore;
});

function createExplosion(x, y, color) {
    for (let i = 0; i < 15; i++) {
        particles.push({
            x, y, vx: (Math.random() - 0.5) * 10, vy: (Math.random() - 0.5) * 10,
            radius: Math.random() * 4 + 1, color, life: 1.0
        });
    }
}

function updatePlayerCount() {
    countElement.innerText = Object.keys(players).length;
}

function update() {
    if (!isGameStarted) return;
    const now = Date.now();

    // Interpolation
    Object.values(players).forEach(p => {
        if (p.id !== myId) {
            p.x += (p.targetX - p.x) * 0.2;
            p.y += (p.targetY - p.y) * 0.2;
        }
    });

    // Self movement
    if (myId && players[myId]) {
        const p = players[myId];
        const speed = 6;
        let moved = false;
        if (keys['KeyW'] || keys['ArrowUp']) { p.y -= speed; moved = true; }
        if (keys['KeyS'] || keys['ArrowDown']) { p.y += speed; moved = true; }
        if (keys['KeyA'] || keys['ArrowLeft']) { p.x -= speed; moved = true; }
        if (keys['KeyD'] || keys['ArrowRight']) { p.x += speed; moved = true; }

        p.x = Math.max(20, Math.min(p.x, GAME_WIDTH - 20));
        p.y = Math.max(20, Math.min(p.y, GAME_HEIGHT - 20));

        if (moved && now - lastMoveEmit > 30) { // Now 30ms for super smoothness!
            socket.emit('move', { x: p.x, y: p.y });
            lastMoveEmit = now;
        }
    }

    // Bullets & Particles
    for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        b.x += Math.cos(b.angle) * b.speed;
        b.y += Math.sin(b.angle) * b.speed;
        Object.values(players).forEach(p => {
            if (p.id !== b.owner) {
                const dist = Math.sqrt((b.x - p.x) ** 2 + (b.y - p.y) ** 2);
                if (dist < 23) {
                    if (b.owner === myId) socket.emit('hit', { targetId: p.id, shooterId: myId });
                    bullets.splice(i, 1);
                }
            }
        });
        if (b.x < -100 || b.x > GAME_WIDTH + 100 || b.y < -100 || b.y > GAME_HEIGHT + 100) bullets.splice(i, 1);
    }

    for (let i = particles.length - 1; i >= 0; i--) {
        particles[i].x += particles[i].vx;
        particles[i].y += particles[i].vy;
        particles[i].life -= 0.02;
        if (particles[i].life <= 0) particles.splice(i, 1);
    }
    for (let i = muzzleFlashes.length - 1; i >= 0; i--) {
        muzzleFlashes[i].life -= 0.1;
        if (muzzleFlashes[i].life <= 0) muzzleFlashes.splice(i, 1);
    }
}

function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!isGameStarted) return;

    // Grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
    for (let i = 0; i < GAME_WIDTH; i += 50) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, GAME_HEIGHT); ctx.stroke(); }
    for (let i = 0; i < GAME_HEIGHT; i += 50) { ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(GAME_WIDTH, i); ctx.stroke(); }

    // Visuals
    muzzleFlashes.forEach(f => {
        ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.angle);
        ctx.fillStyle = f.color; ctx.globalAlpha = f.life;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(20, -10); ctx.lineTo(30, 0); ctx.lineTo(20, 10); ctx.closePath(); ctx.fill();
        ctx.restore();
    });

    particles.forEach(p => {
        ctx.globalAlpha = p.life; ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1.0;

    bullets.forEach(b => {
        ctx.fillStyle = '#fff'; ctx.shadowBlur = 10; ctx.shadowColor = '#fff';
        ctx.beginPath(); ctx.arc(b.x, b.y, 3, 0, Math.PI * 2); ctx.fill();
    });

    // Players
    Object.values(players).forEach(p => {
        ctx.save(); ctx.translate(p.x, p.y);
        ctx.fillStyle = p.color; ctx.shadowBlur = 20; ctx.shadowColor = p.color;
        ctx.beginPath(); ctx.arc(0, 0, 20, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();

        ctx.fillStyle = '#fff'; ctx.font = 'bold 12px Outfit'; ctx.textAlign = 'center';
        ctx.fillText(p.username, 0, -30);
        ctx.restore();
    });

    ctx.shadowBlur = 0;
    requestAnimationFrame(() => { update(); draw(); });
}

draw();
