const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIO(server);

const PORT = process.env.PORT || 3000;

// Konfiguracja gry
const GAME_CONFIG = {
    maxPlayers: 8,
    waitTime: 30000, // 30 sekund
    gameWidth: 1600,
    gameHeight: 900,
    playerSpeed: 5,
    bulletSpeed: 10,
    playerRadius: 20,
    bulletRadius: 5
};

// Stan gry
let gameState = {
    players: {},
    bullets: [],
    bots: {},
    gameStarted: false,
    gameStartTime: null,
    waitingForPlayers: true
};

// Lobby
let lobby = {
    players: [],
    timer: null,
    startTime: null
};

// Statystyki botów
let botCounter = 1;

// Inicjalizacja mapy
const MAP = {
    width: GAME_CONFIG.gameWidth,
    height: GAME_CONFIG.gameHeight,
    obstacles: [
        { x: 400, y: 300, width: 100, height: 100 },
        { x: 1000, y: 200, width: 150, height: 80 },
        { x: 600, y: 600, width: 200, height: 50 },
        { x: 1200, y: 500, width: 80, height: 200 }
    ]
};

// Funkcje pomocnicze
function getRandomPosition() {
    return {
        x: Math.random() * (GAME_CONFIG.gameWidth - 100) + 50,
        y: Math.random() * (GAME_CONFIG.gameHeight - 100) + 50,
        rotation: 0
    };
}

function distance(a, b) {
    return Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2));
}

// AI Bota
class BotAI {
    constructor(id) {
        this.id = id;
        this.name = `Bot_${botCounter++}`;
        this.position = getRandomPosition();
        this.health = 100;
        this.kills = 0;
        this.deaths = 0;
        this.color = `hsl(${Math.random() * 360}, 70%, 50%)`;
        this.target = null;
        this.actionTimer = 0;
        this.reloadTime = 0;
        this.bullets = 20;
        this.lastShootTime = 0;
    }

    update(deltaTime) {
        this.actionTimer -= deltaTime;
        this.reloadTime -= deltaTime;
        
        if (this.actionTimer <= 0) {
            this.decideAction();
            this.actionTimer = Math.random() * 1000 + 500;
        }
        
        // Szukaj najbliższego gracza
        let closestPlayer = null;
        let closestDistance = Infinity;
        
        // Szukaj wśród graczy
        Object.values(gameState.players).forEach(player => {
            if (player.health > 0) {
                const dist = distance(this.position, player.position);
                if (dist < closestDistance) {
                    closestDistance = dist;
                    closestPlayer = player;
                }
            }
        });
        
        // Szukaj wśród innych botów
        Object.values(gameState.bots).forEach(bot => {
            if (bot.id !== this.id && bot.health > 0) {
                const dist = distance(this.position, bot.position);
                if (dist < closestDistance) {
                    closestDistance = dist;
                    closestPlayer = bot;
                }
            }
        });
        
        this.target = closestPlayer;
        
        // AI zachowanie
        if (this.target && closestDistance < 300) {
            // Strzelaj jeśli blisko
            if (closestDistance < 200 && this.reloadTime <= 0 && this.bullets > 0) {
                this.shoot();
            }
            
            // Podążaj za celem
            const dx = this.target.position.x - this.position.x;
            const dy = this.target.position.y - this.position.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            
            if (dist > 0) {
                this.position.x += (dx / dist) * GAME_CONFIG.playerSpeed * 0.8;
                this.position.y += (dy / dist) * GAME_CONFIG.playerSpeed * 0.8;
                this.position.rotation = Math.atan2(dy, dx);
            }
        } else {
            // Losowe poruszanie się
            if (Math.random() < 0.02) {
                this.position.x += (Math.random() - 0.5) * 20;
                this.position.y += (Math.random() - 0.5) * 20;
            }
        }
        
        // Ogranicz do mapy
        this.position.x = Math.max(30, Math.min(GAME_CONFIG.gameWidth - 30, this.position.x));
        this.position.y = Math.max(30, Math.min(GAME_CONFIG.gameHeight - 30, this.position.y));
        
        return this;
    }
    
    decideAction() {
        // Losowe zmiany celu
        if (Math.random() < 0.3) {
            this.target = null;
        }
    }
    
    shoot() {
        if (this.reloadTime > 0 || this.bullets <= 0) return;
        
        this.bullets--;
        this.lastShootTime = Date.now();
        this.reloadTime = 500; // 0.5s reload
        
        const bullet = {
            id: Date.now() + '_' + this.id,
            x: this.position.x,
            y: this.position.y,
            rotation: this.position.rotation,
            speedX: Math.cos(this.position.rotation) * GAME_CONFIG.bulletSpeed,
            speedY: Math.sin(this.position.rotation) * GAME_CONFIG.bulletSpeed,
            owner: this.id,
            ownerType: 'bot',
            damage: 25
        };
        
        gameState.bullets.push(bullet);
        
        // Przeładuj po pewnym czasie
        if (this.bullets <= 0) {
            setTimeout(() => {
                if (gameState.bots[this.id]) {
                    this.bullets = 20;
                }
            }, 3000);
        }
        
        return bullet;
    }
    
    takeDamage(damage) {
        this.health -= damage;
        if (this.health <= 0) {
            this.health = 0;
            // Resp po 5 sekundach
            setTimeout(() => {
                if (gameState.bots[this.id]) {
                    this.health = 100;
                    this.position = getRandomPosition();
                    this.bullets = 20;
                }
            }, 5000);
            return true; // Czy zginął
        }
        return false;
    }
}

// Funkcje gry
function startGame() {
    gameState.gameStarted = true;
    gameState.waitingForPlayers = false;
    gameState.gameStartTime = Date.now();
    
    // Dodaj boty jeśli potrzeba
    const totalPlayers = Object.keys(gameState.players).length;
    const botsNeeded = GAME_CONFIG.maxPlayers - totalPlayers;
    
    for (let i = 0; i < botsNeeded; i++) {
        const botId = 'bot_' + (Object.keys(gameState.bots).length + 1);
        gameState.bots[botId] = new BotAI(botId);
    }
    
    console.log(`Gra rozpoczęta! Gracze: ${totalPlayers}, Boty: ${botsNeeded}`);
    
    io.emit('gameStarted', {
        players: gameState.players,
        bots: gameState.bots,
        map: MAP
    });
}

function updateGame() {
    if (!gameState.gameStarted) return;
    
    const deltaTime = 16; // ~60 FPS
    
    // Aktualizuj boty
    Object.values(gameState.bots).forEach(bot => {
        bot.update(deltaTime);
    });
    
    // Aktualizuj pociski
    gameState.bullets = gameState.bullets.filter(bullet => {
        bullet.x += bullet.speedX;
        bullet.y += bullet.speedY;
        
        // Sprawdź kolizje ze ścianami
        if (bullet.x < 0 || bullet.x > GAME_CONFIG.gameWidth || 
            bullet.y < 0 || bullet.y > GAME_CONFIG.gameHeight) {
            return false;
        }
        
        // Sprawdź kolizje z przeszkodami
        for (const obstacle of MAP.obstacles) {
            if (bullet.x > obstacle.x && bullet.x < obstacle.x + obstacle.width &&
                bullet.y > obstacle.y && bullet.y < obstacle.y + obstacle.height) {
                return false;
            }
        }
        
        // Sprawdź kolizje z graczami
        for (const [playerId, player] of Object.entries(gameState.players)) {
            if (player.health > 0 && bullet.owner !== playerId) {
                if (distance({x: bullet.x, y: bullet.y}, player.position) < GAME_CONFIG.playerRadius) {
                    const died = player.takeDamage(bullet.damage);
                    if (died && bullet.owner) {
                        // Dodaj zabójstwo
                        if (bullet.ownerType === 'player' && gameState.players[bullet.owner]) {
                            gameState.players[bullet.owner].kills++;
                        } else if (bullet.ownerType === 'bot' && gameState.bots[bullet.owner]) {
                            gameState.bots[bullet.owner].kills++;
                        }
                        player.deaths++;
                    }
                    return false;
                }
            }
        }
        
        // Sprawdź kolizje z botami
        for (const [botId, bot] of Object.entries(gameState.bots)) {
            if (bot.health > 0 && bullet.owner !== botId) {
                if (distance({x: bullet.x, y: bullet.y}, bot.position) < GAME_CONFIG.playerRadius) {
                    const died = bot.takeDamage(bullet.damage);
                    if (died && bullet.owner) {
                        // Dodaj zabójstwo
                        if (bullet.ownerType === 'player' && gameState.players[bullet.owner]) {
                            gameState.players[bullet.owner].kills++;
                        }
                    }
                    return false;
                }
            }
        }
        
        return true;
    });
    
    // Wyślij aktualizację stanu gry
    io.emit('gameUpdate', {
        players: gameState.players,
        bots: gameState.bots,
        bullets: gameState.bullets,
        time: Date.now() - gameState.gameStartTime
    });
}

// Socket.io events
io.on('connection', (socket) => {
    console.log('Nowe połączenie:', socket.id);
    
    // Dodaj gracza do lobby
    socket.on('joinLobby', (playerName) => {
        if (lobby.players.length >= GAME_CONFIG.maxPlayers) {
            socket.emit('lobbyFull');
            return;
        }
        
        const player = {
            id: socket.id,
            name: playerName || `Gracz_${socket.id.slice(0, 4)}`,
            position: getRandomPosition(),
            health: 100,
            kills: 0,
            deaths: 0,
            color: `hsl(${Math.random() * 360}, 70%, 50%)`,
            bullets: 20,
            reloadTime: 0,
            lastShootTime: 0
        };
        
        // Dodaj metody dla gracza
        player.takeDamage = function(damage) {
            this.health -= damage;
            if (this.health <= 0) {
                this.health = 0;
                // Resp po 3 sekundach dla graczy
                setTimeout(() => {
                    if (gameState.players[this.id]) {
                        this.health = 100;
                        this.position = getRandomPosition();
                        this.bullets = 20;
                        socket.emit('playerRespawned', this.position);
                    }
                }, 3000);
                return true;
            }
            return false;
        };
        
        gameState.players[socket.id] = player;
        lobby.players.push(socket.id);
        
        socket.emit('joinedLobby', {
            playerId: socket.id,
            player: player,
            playersInLobby: lobby.players.length,
            maxPlayers: GAME_CONFIG.maxPlayers,
            waitTime: GAME_CONFIG.waitTime
        });
        
        io.emit('lobbyUpdate', {
            players: lobby.players.map(id => ({
                id: id,
                name: gameState.players[id].name
            }))
        });
        
        // Rozpocznij odliczanie jeśli to pierwszy gracz
        if (lobby.players.length === 1 && !lobby.timer) {
            lobby.startTime = Date.now();
            lobby.timer = setTimeout(() => {
                startGame();
            }, GAME_CONFIG.waitTime);
            
            // Wyślij odliczanie do wszystkich
            const timerInterval = setInterval(() => {
                const timeLeft = GAME_CONFIG.waitTime - (Date.now() - lobby.startTime);
                io.emit('countdownUpdate', Math.ceil(timeLeft / 1000));
                
                if (timeLeft <= 0) {
                    clearInterval(timerInterval);
                }
            }, 1000);
        }
        
        // Jeśli mamy max graczy, rozpocznij natychmiast
        if (lobby.players.length === GAME_CONFIG.maxPlayers) {
            clearTimeout(lobby.timer);
            startGame();
        }
    });
    
    // Ruch gracza
    socket.on('playerMove', (data) => {
        if (!gameState.players[socket.id] || !gameState.gameStarted) return;
        
        const player = gameState.players[socket.id];
        
        // Aktualizuj pozycję
        player.position.x += data.x * GAME_CONFIG.playerSpeed;
        player.position.y += data.y * GAME_CONFIG.playerSpeed;
        
        // Ogranicz do mapy
        player.position.x = Math.max(30, Math.min(GAME_CONFIG.gameWidth - 30, player.position.x));
        player.position.y = Math.max(30, Math.min(GAME_CONFIG.gameHeight - 30, player.position.y));
        
        // Aktualizuj rotację jeśli podano
        if (data.rotation !== undefined) {
            player.position.rotation = data.rotation;
        }
    });
    
    // Strzelanie
    socket.on('playerShoot', () => {
        if (!gameState.players[socket.id] || !gameState.gameStarted) return;
        
        const player = gameState.players[socket.id];
        const now = Date.now();
        
        // Sprawdź czy może strzelać
        if (player.reloadTime > 0 || player.bullets <= 0 || now - player.lastShootTime < 200) {
            return;
        }
        
        player.bullets--;
        player.lastShootTime = now;
        player.reloadTime = 500; // 0.5s reload
        
        const bullet = {
            id: Date.now() + '_' + socket.id,
            x: player.position.x,
            y: player.position.y,
            rotation: player.position.rotation,
            speedX: Math.cos(player.position.rotation) * GAME_CONFIG.bulletSpeed,
            speedY: Math.sin(player.position.rotation) * GAME_CONFIG.bulletSpeed,
            owner: socket.id,
            ownerType: 'player',
            damage: 25
        };
        
        gameState.bullets.push(bullet);
        
        // Przeładuj po pewnym czasie
        if (player.bullets <= 0) {
            setTimeout(() => {
                if (gameState.players[socket.id]) {
                    gameState.players[socket.id].bullets = 20;
                    socket.emit('reloaded');
                }
            }, 3000);
        }
        
        io.emit('bulletFired', bullet);
    });
    
    // Rozłączenie
    socket.on('disconnect', () => {
        console.log('Rozłączono:', socket.id);
        
        // Usuń z lobby
        const lobbyIndex = lobby.players.indexOf(socket.id);
        if (lobbyIndex > -1) {
            lobby.players.splice(lobbyIndex, 1);
            io.emit('lobbyUpdate', {
                players: lobby.players.map(id => ({
                    id: id,
                    name: gameState.players[id].name
                }))
            });
        }
        
        // Usuń z gry
        delete gameState.players[socket.id];
        
        // Jeśli nikt nie został w lobby, zresetuj
        if (lobby.players.length === 0 && lobby.timer) {
            clearTimeout(lobby.timer);
            lobby.timer = null;
            
            // Zresetuj grę
            gameState = {
                players: {},
                bullets: [],
                bots: {},
                gameStarted: false,
                gameStartTime: null,
                waitingForPlayers: true
            };
            botCounter = 1;
        }
    });
});

// Uruchom pętlę gry
setInterval(updateGame, 16);

// Serwuj pliki statyczne
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

server.listen(PORT, () => {
    console.log(`Serwer działa na porcie ${PORT}`);
    console.log(`http://localhost:${PORT}`);
});