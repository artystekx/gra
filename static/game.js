const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
const scoreElement = document.getElementById('score');
const authScreen = document.getElementById('auth-screen');
const menuScreen = document.getElementById('menu-screen');
const loadingScreen = document.getElementById('loading-screen'); // Re-adding these
const gameContainer = document.getElementById('game-container'); // Re-adding these
const authMsg = document.getElementById('auth-msg'); // THIS WAS MISSING

console.log("Game.js loaded!"); // DEBUG

const socket = io({
    reconnection: true,
    reconnectionAttempts: 5
});

// Pokaż status połączenia od razu na ekranie
authMsg.innerText = "Łączenie z serwerem gry...";
authMsg.style.color = "orange";

socket.on('connect', () => {
    console.log("Socket connected!", socket.id);
    authMsg.innerText = "Połączono z serwerem. Możesz grać!";
    authMsg.style.color = "green";

    // Po 2 sekundach wyczyść komunikat, jeśli to tylko info o połączeniu
    setTimeout(() => {
        if (authMsg.innerText.includes("Połączono")) authMsg.innerText = "";
    }, 2000);
});

socket.on('connect_error', (err) => {
    console.error("Connection error:", err);
    authMsg.innerText = "Błąd połączenia z serwerem! (Socket.IO)";
    authMsg.style.color = "red";
    setAuthLoading(false);
});

socket.on('disconnect', () => {
    authMsg.innerText = "Rozłączono z serwerem.";
    authMsg.style.color = "red";
});

let myId = null;
let myUsername = "";
let players = {};
let bullets = [];
let particles = [];
let muzzleFlashes = [];
const keys = {};
let lastMoveEmit = 0;
let isGameStarted = false;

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

// --- ASSETS ---
const assets = {
    skobi: new Image()
};
assets.skobi.src = '/skobi.png';

// --- UI Switching Helpers ---
// --- Menu Buttons ---
document.getElementById('play-btn').onclick = () => {
    showScreen('loading-screen');
    socket.emit('find_game', myUsername);
};

window.leaveQueue = () => {
    socket.emit('leave_queue');
    showScreen('menu-screen');
};

socket.on('queue_left', () => {
    // Confirmation from server, already handled by UI switch but good for sync
    console.log("Queue left confirmed");
});

document.getElementById('shop-btn').onclick = () => {
    showScreen('shop-screen');
    socket.emit('get_shop_items');
};

document.getElementById('character-btn').onclick = () => {
    showScreen('characters-screen');
};

document.getElementById('inventory-btn').onclick = () => {
    showScreen('inventory-screen');
    renderInventory();
};

document.getElementById('logout-btn').onclick = () => location.reload();

// --- STATS ---
document.getElementById('stats-btn').onclick = () => {
    showScreen('stats-screen');
    socket.emit('get_stats', myUsername);
};

window.switchStatsTab = (tab) => {
    const globalTab = document.getElementById('stats-tab-global');
    const myTab = document.getElementById('stats-tab-my');
    const globalContent = document.getElementById('stats-content-global');
    const myContent = document.getElementById('stats-content-my');

    if (tab === 'global') {
        globalTab.classList.add('primary');
        myTab.classList.remove('primary');
        globalContent.classList.remove('hidden');
        myContent.classList.add('hidden');
    } else {
        globalTab.classList.remove('primary');
        myTab.classList.add('primary');
        globalContent.classList.add('hidden');
        myContent.classList.remove('hidden');
    }
};

socket.on('stats_data', (data) => {
    // 1. Render Global
    const globalList = document.getElementById('global-stats-list');
    globalList.innerHTML = '';
    data.leaderboard.forEach((u, index) => {
        const row = document.createElement('tr');
        row.innerHTML = `
            <td style="padding: 10px;">${index + 1}.</td>
            <td>${u.username}</td>
            <td style="color: yellow;">${u.trophies} 🏆</td>
            <td>${u.favChar}</td>
        `;
        row.style.borderBottom = "1px solid rgba(255,255,255,0.1)";
        globalList.appendChild(row);
    });

    // 2. Render My Stats
    const mySummary = document.getElementById('my-stats-summary');
    const myChars = document.getElementById('my-chars-stats-list');

    if (data.myStats) {
        mySummary.innerHTML = `
            <div>Grasz jako: <strong>${data.myStats.username}</strong></div>
            <div>Wszystkie puchary: <strong style="color:var(--accent-color)">${data.myStats.trophies} 🏆</strong></div>
        `;

        myChars.innerHTML = '';
        if (data.myStats.characterTrophies) {
            for (const [charName, count] of Object.entries(data.myStats.characterTrophies)) {
                const card = document.createElement('div');
                card.style.background = 'rgba(255,255,255,0.05)';
                card.style.padding = '10px';
                card.style.borderRadius = '5px';
                card.style.textAlign = 'center';
                card.innerHTML = `
                    <div style="font-weight:bold; color:#fff; text-transform:capitalize;">${charName}</div>
                    <div style="color:yellow; font-size:1.2rem;">${count} 🏆</div>
                 `;
                myChars.appendChild(card);
            }
        }
    }
});

// --- Shop Logic ---
socket.on('shop_items', (items) => {
    const list = document.getElementById('shop-list');
    list.innerHTML = '';

    items.forEach(item => {
        const isOwned = myInventory.some(i => i._id === item._id);
        const div = document.createElement('div');
        div.style.background = '#222';
        div.style.padding = '10px';
        div.style.border = '1px solid #444';

        let buttonHtml = `<button onclick="buyItem('${item._id}')">KUP</button>`;
        if (isOwned) {
            buttonHtml = `<button disabled style="background:#444; cursor:not-allowed; opacity:0.7;">POSIADASZ</button>`;
        }

        div.innerHTML = `
            <strong style="color:${item.value}">${item.name}</strong><br>
            Cena: ${item.price}<br>
            ${buttonHtml}
        `;
        list.appendChild(div);
    });
});

window.buyItem = (id) => {
    socket.emit('buy_item', { username: myUsername, itemId: id });
};

socket.on('shop_msg', msg => {
    const el = document.getElementById('shop-msg');
    el.innerText = msg;
    setTimeout(() => el.innerText = '', 3000);
});

// --- Inventory Logic ---
let myInventory = [];
let myNickColor = '#ffffff';
let myCoins = 0;
let myTrophies = 0;
let myCharTrophies = {};

socket.on('auth_success', (data) => {
    myUsername = data.username;

    // Zapisz dane z serwera
    if (data.inventory) myInventory = data.inventory;
    if (data.nickColor) myNickColor = data.nickColor;
    if (data.coins !== undefined) myCoins = data.coins;
    myTrophies = data.trophies || 0;
    myCharTrophies = data.characterTrophies || {};

    document.getElementById('current-user').innerText = myUsername;
    updateCoinDisplay();
    updateTrophiesDisplay();
    showScreen('menu-screen');
});

socket.on('trophy_update', (data) => {
    myTrophies = data.total;
    if (data.character && data.charTrophies !== undefined) {
        myCharTrophies[data.character] = data.charTrophies;
    }
    updateTrophiesDisplay();
});

function updateTrophiesDisplay() {
    const totalEl = document.getElementById('menu-trophies');
    if (totalEl) totalEl.innerText = myTrophies;

    // Update each character card if element exists
    // Fallback for 'skobi' specifically if needed, but loop is better
    for (const [charId, amount] of Object.entries(myCharTrophies)) {
        const charEl = document.getElementById(`trophies-${charId}`);
        if (charEl) charEl.innerText = amount;
    }

    // Ensure 0 is shown if not in map but element exists (e.g. fresh load)
    const skobiEl = document.getElementById('trophies-skobi');
    if (skobiEl && (!myCharTrophies['skobi'])) skobiEl.innerText = 0;
}

socket.on('coins_update', (coins) => {
    myCoins = coins;
    updateCoinDisplay();
});

function updateCoinDisplay() {
    const menuEl = document.getElementById('menu-coins');
    const shopEl = document.getElementById('shop-coins');
    if (menuEl) menuEl.innerText = myCoins;
    if (shopEl) shopEl.innerText = myCoins;
}

socket.on('inventory_update', (inv) => {
    myInventory = inv;
    renderInventory();
});

socket.on('user_update', (data) => {
    if (data.nickColor) {
        myNickColor = data.nickColor;
        renderInventory();
    }
    if (data.character) {
        alert("Postać zmieniona!");
        showScreen('menu-screen');
    }
});

// --- Character Selection ---
let selectedCharId = null;

window.selectChar = (id) => {
    selectedCharId = id;
    document.querySelectorAll('.char-card').forEach(c => c.style.borderColor = 'transparent');
    const card = document.getElementById(`card-${id}`);
    if (card) card.style.borderColor = '#00f2ff';
    document.getElementById('confirm-char-btn').disabled = false;
};

window.confirmCharacter = () => {
    if (selectedCharId) {
        socket.emit('change_character', { username: myUsername, charId: selectedCharId });
    }
};

window.showCharInfo = (charId, event) => {
    event.stopPropagation();
    if (charId === 'skobi') {
        alert("Postać: Skobi\nHP: 50\nAtak: 10\nSzybkość: Wolny (75%)\nRzadkość: Rzadki\nZdolność: Magazynek 3 naboje");
    }
};

function renderInventory() {
    const list = document.getElementById('inventory-list');
    list.innerHTML = '';

    if (myInventory.length === 0) {
        list.innerText = "Pusto...";
        return;
    }

    myInventory.forEach(item => {
        if (item.type === 'color') {
            const isEquipped = (myNickColor === item.value);
            const card = document.createElement('div');
            card.style.background = 'rgba(255, 255, 255, 0.05)';
            card.style.border = isEquipped ? '1px solid white' : '1px solid #444';
            card.style.padding = '15px';
            card.style.borderRadius = '10px';
            card.style.textAlign = 'center';

            const title = document.createElement('strong');
            title.innerText = item.name;
            title.style.color = item.value;
            title.style.display = 'block';
            title.style.marginBottom = '10px';
            card.appendChild(title);

            const btn = document.createElement('button');
            if (isEquipped) {
                btn.innerText = "ZDEJMIJ";
                btn.className = "danger";
                btn.onclick = () => socket.emit('equip_color', { username: myUsername, color: '#ffffff' });
            } else {
                btn.innerText = "UBIERZ";
                btn.className = "primary";
                btn.onclick = () => socket.emit('equip_color', { username: myUsername, color: item.value });
            }
            btn.style.width = '100%';
            btn.style.padding = '8px';
            btn.style.fontSize = '0.75rem';

            card.appendChild(btn);
            list.appendChild(card);
        }
    });
}

// --- Drawing logic update in game.js ---
// Find where 'p.username' is drawn and update color

// UI Switching Helpers updated to include new screens
// UI Switching Helpers updated to include new screens
function showScreen(screenId) {
    ['auth-screen', 'menu-screen', 'loading-screen', 'game-over-screen', 'game-container', 'shop-screen', 'inventory-screen', 'characters-screen', 'stats-screen'].forEach(id => {
        document.getElementById(id).classList.add('hidden');
    });
    document.getElementById(screenId).classList.remove('hidden');

    if (screenId === 'game-container') resize();
}

// --- Auth Handling ---
const registerBtn = document.getElementById('register-btn');
const loginBtn = document.getElementById('login-btn');

function setAuthLoading(isLoading) {
    if (isLoading) {
        registerBtn.disabled = true;
        loginBtn.disabled = true;
        authMsg.innerText = "Łączenie z bazą danych...";
        authMsg.style.color = "#aaa";
    } else {
        registerBtn.disabled = false;
        loginBtn.disabled = false;
    }
}

registerBtn.onclick = () => {
    console.log("Register button clicked"); // DEBUG
    const u = document.getElementById('username').value;
    const p = document.getElementById('password').value;
    if (u.length < 3) return authMsg.innerText = "Nick min. 3 znaki";
    if (p.length < 7) return authMsg.innerText = "Hasło min. 7 znaków";

    setAuthLoading(true);
    console.log("Emitting register event", u); // DEBUG
    socket.emit('register', { username: u, password: p });
};

loginBtn.onclick = () => {
    console.log("Login button clicked"); // DEBUG
    const u = document.getElementById('username').value;
    const p = document.getElementById('password').value;

    setAuthLoading(true);
    console.log("Emitting login event", u); // DEBUG
    socket.emit('login', { username: u, password: p });
};

socket.on('auth_error', (msg) => {
    authMsg.innerText = msg;
    authMsg.style.color = "#ff6666";
    setAuthLoading(false);
});

// --- Lobby Handling --- (This section is now empty as buttons moved)

socket.on('game_start', (data) => {
    players = data.players;
    Object.values(players).forEach(p => { p.targetX = p.x; p.targetY = p.y; });
    myId = socket.id;
    isGameStarted = false; // Wait for countdown

    // Opponent Name Logic
    const opponent = Object.values(players).find(p => p.id !== myId);
    let oppName = opponent ? opponent.username : "???";
    if (opponent && opponent.id === 'BOT_AI') oppName = "BOT AI";

    showScreen('game-container');

    // Countdown Logic
    const overlay = document.getElementById('countdown-overlay');
    const vsText = document.getElementById('vs-text');
    const countNum = document.getElementById('countdown-number');

    overlay.style.display = 'flex';
    vsText.innerText = `VS ${oppName}`;
    countNum.innerText = "3";

    let count = 3;
    const interval = setInterval(() => {
        count--;
        if (count > 0) {
            countNum.innerText = count;
        } else if (count === 0) {
            countNum.innerText = "START!";
            countNum.style.color = "#00ff00";
        } else {
            clearInterval(interval);
            overlay.style.display = 'none';
            isGameStarted = true;
        }
    }, 1000);

    requestAnimationFrame(gameLoop);
});

// --- In-Game Logic ---
window.addEventListener('keydown', e => keys[e.code] = true);
window.addEventListener('keyup', e => keys[e.code] = false);

window.addEventListener('mousedown', e => {
    if (!isGameStarted || !players[myId]) return;
    const player = players[myId];

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const mouseX = (e.clientX - rect.left) * scaleX;
    const mouseY = (e.clientY - rect.top) * scaleY;

    const angle = Math.atan2(mouseY - player.y, mouseX - player.x);

    const bullet = {
        x: player.x, y: player.y, angle, speed: 12, owner: myId, id: Math.random().toString(36).substr(2, 9)
    };

    muzzleFlashes.push({ x: player.x, y: player.y, angle, life: 1.0, color: player.color });
    socket.emit('shoot', bullet);
});

socket.on('player_moved', data => {
    if (players[data.id]) {
        players[data.id].targetX = data.x;
        players[data.id].targetY = data.y;
    }
});

socket.on('new_bullet', b => bullets.push(b));

socket.on('player_hit', data => {
    if (players[data.targetId]) {
        createExplosion(players[data.targetId].x, players[data.targetId].y, players[data.targetId].color);
        players[data.targetId].hp = data.newHp;

        if (data.respawnX) {
            players[data.targetId].x = data.respawnX;
            players[data.targetId].y = data.respawnY;
            players[data.targetId].targetX = data.respawnX;
            players[data.targetId].targetY = data.respawnY;
        }
    }
    if (data.targetId === myId) document.getElementById('hp-display').innerText = data.newHp;
});

socket.on('player_reload', (data) => {
    if (players[data.id]) {
        players[data.id].reloadingUntil = Date.now() + data.duration;
    }
});

const gameOverScreen = document.getElementById('game-over-screen');
const resultTitle = document.getElementById('game-result-title');
const resultMsg = document.getElementById('game-result-msg');
const rewardMsg = document.getElementById('reward-msg');

socket.on('reward_info', (data) => {
    if (rewardMsg) {
        let text = `+${data.coins} Monet`;
        if (data.trophies !== undefined) {
            const sign = data.trophies >= 0 ? '+' : '';
            text += ` | ${sign}${data.trophies} 🏆`;
        }
        text += ` (${data.message})`;
        rewardMsg.innerText = text;
    }
});

socket.on('game_over', data => {
    isGameStarted = false;
    showScreen('game-over-screen');

    // Clear previous reward msg
    if (rewardMsg) rewardMsg.innerText = "";

    if (data.winnerId === myId) {
        resultTitle.innerText = "WYGRAŁEŚ!";
        resultTitle.style.color = "#00ff00";
        resultMsg.innerText = "Przeciwnik został wyeliminowany.";
    } else {
        resultTitle.innerText = "PRZEGRAŁEŚ";
        resultTitle.style.color = "#ff4444";
        resultMsg.innerText = "Zostałeś zniszczony.";
    }
});

document.getElementById('back-to-lobby-btn').onclick = () => {
    socket.emit('leave_room');
    showScreen('menu-screen');
    // Wyczyść stan gry lokalnie, żeby nie było duchów
    bullets = [];
    particles = [];
    muzzleFlashes = [];
};

socket.on('player_disconnected', id => delete players[id]);

function createExplosion(x, y, color) {
    for (let i = 0; i < 20; i++) {
        particles.push({
            x, y, vx: (Math.random() - 0.5) * 12, vy: (Math.random() - 0.5) * 12,
            radius: Math.random() * 6 + 2, color, life: 1.0
        });
    }
}

function update() {
    if (!isGameStarted) return;
    const now = Date.now();

    // Player Interpolation
    Object.values(players).forEach(p => {
        if (p.id !== myId) {
            p.x += (p.targetX - p.x) * 0.25;
            p.y += (p.targetY - p.y) * 0.25;
        }
    });

    // Movement
    if (players[myId]) {
        const p = players[myId];
        const speed = 5;
        let moved = false;
        if (keys['KeyW']) { p.y -= speed; moved = true; }
        if (keys['KeyS']) { p.y += speed; moved = true; }
        if (keys['KeyA']) { p.x -= speed; moved = true; }
        if (keys['KeyD']) { p.x += speed; moved = true; }

        p.x = Math.max(20, Math.min(p.x, GAME_WIDTH - 20));
        p.y = Math.max(20, Math.min(p.y, GAME_HEIGHT - 20));

        if (moved && now - lastMoveEmit > 30) {
            socket.emit('move', { x: p.x, y: p.y });
            lastMoveEmit = now;
        }
    }

    // Bullets
    for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        b.x += Math.cos(b.angle) * b.speed;
        b.y += Math.sin(b.angle) * b.speed;

        Object.values(players).forEach(p => {
            // Check collision
            const d = Math.sqrt((b.x - p.x) ** 2 + (b.y - p.y) ** 2);
            if (d < 25) {
                // Case 1: I shot someone else
                if (b.owner === myId && p.id !== myId) {
                    socket.emit('hit', { targetId: p.id });
                    bullets.splice(i, 1);
                }
                // Case 2: Bot shot ME
                else if (b.owner === 'BOT_AI' && p.id === myId) {
                    socket.emit('bot_hit');
                    bullets.splice(i, 1);
                }
            }
        });
        if (bullets[i] && (b.x < 0 || b.x > GAME_WIDTH || b.y < 0 || b.y > GAME_HEIGHT)) bullets.splice(i, 1);
    }

    // Effects
    particles.forEach((p, i) => {
        p.x += p.vx; p.y += p.vy; p.life -= 0.03;
        if (p.life <= 0) particles.splice(i, 1);
    });
    muzzleFlashes.forEach((f, i) => {
        f.life -= 0.15;
        if (f.life <= 0) muzzleFlashes.splice(i, 1);
    });
}

function draw() {
    ctx.fillStyle = '#050508';
    ctx.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);

    // Retro Grid
    ctx.strokeStyle = '#111';
    for (let i = 0; i < GAME_WIDTH; i += 40) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, GAME_HEIGHT); ctx.stroke(); }
    for (let i = 0; i < GAME_HEIGHT; i += 40) { ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(GAME_WIDTH, i); ctx.stroke(); }

    // Bullets (Glowy Pixels)
    bullets.forEach(b => {
        ctx.fillStyle = '#fff';
        ctx.shadowBlur = 10; ctx.shadowColor = '#fff';
        ctx.fillRect(b.x - 3, b.y - 3, 6, 6);
    });

    // Players (Retro Squares/Circles)
    Object.values(players).forEach(p => {
        ctx.save();
        ctx.translate(p.x, p.y);

        // Character Sprite or Fallback
        if (p.character && assets[p.character]) {
            // Draw sprite (centered)
            const size = 64;
            // ctx.drawImage(img, dx, dy, dWidth, dHeight)
            // Sprite is 64x64, let's draw it centered so -32, -32
            ctx.drawImage(assets[p.character], -32, -32, size, size);
        } else {
            // Fallback shape
            ctx.fillStyle = p.color;
            ctx.shadowBlur = 20; ctx.shadowColor = p.color;
            ctx.beginPath();
            ctx.arc(0, 0, 20, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
        }

        // Nazwa
        ctx.shadowBlur = 0;
        ctx.fillStyle = p.nickColor ? p.nickColor : '#fff';
        ctx.font = 'bold 14px Outfit';
        ctx.textAlign = 'center';
        ctx.fillText(p.username, 0, -40); // Lifted up slightly

        // HP BAR
        const hp = p.hp !== undefined ? p.hp : 50;
        const maxHp = 50;
        const barWidth = 40; // Szerokość paska
        const hpPercent = Math.max(0, hp / maxHp);

        // Tło paska
        ctx.fillStyle = "#333";
        ctx.fillRect(-20, -30, barWidth, 6);
        // Pasek HP (zielony > 50%, czerwony < 50%)
        ctx.fillStyle = hpPercent > 0.5 ? "#00ff00" : "#ff0000";
        ctx.fillRect(-20, -30, barWidth * hpPercent, 6);

        // --- RELOAD BAR ---
        if (p.reloadingUntil && p.reloadingUntil > Date.now()) {
            const timeLeft = p.reloadingUntil - Date.now();
            const totalTime = 2000; // Hardcoded mostly
            const pct = Math.max(0, timeLeft / totalTime);

            ctx.fillStyle = "orange";
            ctx.fillRect(-20, -42, barWidth * pct, 4);

            ctx.fillStyle = "white";
            ctx.font = "10px sans-serif";
            ctx.fillText(((timeLeft / 1000).toFixed(1)) + "s", 0, -45);
        }

        ctx.restore();
    });

    // Explosions
    particles.forEach(p => {
        ctx.globalAlpha = p.life; ctx.fillStyle = p.color;
        ctx.fillRect(p.x, p.y, p.radius, p.radius);
    });
    ctx.globalAlpha = 1.0;
}

function gameLoop() {
    if (isGameStarted) {
        update();
    }
    // Always draw (so we see the game frozen behind countdown)
    draw();
    requestAnimationFrame(gameLoop);
}

// --- Promo Codes ---
window.redeemCode = () => {
    const input = document.getElementById('promo-code-input');
    const code = input.value.trim();
    if (!code) {
        alert("Wpisz kod!");
        return;
    }
    socket.emit('redeem_code', { username: myUsername, code });
    input.value = "";
};





















