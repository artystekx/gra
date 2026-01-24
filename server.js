const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const bcrypt = require('bcryptjs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" }
});

app.use(express.static('static'));
app.use(express.json());

// Prosta baza danych w pamięci (zniknie po restarcie, idealna do testów przed MongoDB)
const users = {};
const players = {};
let lastActivity = Date.now();
const BOT_ID = "BOT_AI";

// Obsługa plików HTML
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'templates/index.html'));
});

// Rejestracja i logowanie przez Socket.io (dla uproszczenia gry)
io.on('connection', (socket) => {
    console.log('Nowe połączenie:', socket.id);

    socket.on('register', ({ username, password }) => {
        if (users[username]) {
            return socket.emit('auth_error', 'Użytkownik już istnieje');
        }
        const hashedPassword = bcrypt.hashSync(password, 10);
        users[username] = { username, password: hashedPassword, highscore: 0 };
        socket.emit('auth_success', { message: 'Zarejestrowano!', username });
    });

    socket.on('login', ({ username, password }) => {
        const user = users[username];
        if (user && bcrypt.compareSync(password, user.password)) {
            socket.emit('auth_success', { username, highscore: user.highscore });
        } else {
            socket.emit('auth_error', 'Błędny login lub hasło');
        }
    });

    socket.on('start_game', (username) => {
        lastActivity = Date.now();
        players[socket.id] = {
            id: socket.id,
            x: Math.random() * 700 + 50,
            y: Math.random() * 500 + 50,
            color: `hsl(${Math.random() * 360}, 70%, 60%)`,
            username: username || 'Gość',
            score: 0,
            isBot: false
        };

        socket.emit('init', { id: socket.id, players });
        socket.broadcast.emit('new_player', players[socket.id]);

        // Spawn bota jeśli tylko 1 gracz
        if (Object.keys(players).length === 1) spawnBot();
    });

    socket.on('move', (data) => {
        if (players[socket.id]) {
            players[socket.id].x = data.x;
            players[socket.id].y = data.y;
            socket.broadcast.emit('player_moved', { id: socket.id, x: data.x, y: data.y });
            lastActivity = Date.now();
            updateBot();
        }
    });

    socket.on('shoot', (bullet) => {
        io.emit('new_bullet', bullet);
    });

    socket.on('hit', ({ targetId, shooterId }) => {
        if (players[targetId] && players[shooterId]) {
            players[shooterId].score += 10;
            players[targetId].x = Math.random() * 700 + 50;
            players[targetId].y = Math.random() * 500 + 50;
            io.emit('player_hit', {
                targetId, shooterId,
                newScore: players[shooterId].score,
                respawnX: players[targetId].x,
                respawnY: players[targetId].y
            });
        }
    });

    socket.on('disconnect', () => {
        if (players[socket.id]) {
            delete players[socket.id];
            io.emit('player_disconnected', socket.id);
        }
    });
});

function spawnBot() {
    if (!players[BOT_ID]) {
        players[BOT_ID] = {
            id: BOT_ID,
            x: 400, y: 300,
            color: '#ff0055',
            username: 'BOT_AI',
            score: 0,
            isBot: true
        };
        io.emit('new_player', players[BOT_ID]);
    }
}

function updateBot() {
    const bot = players[BOT_ID];
    if (!bot) return;

    let target = null;
    for (const id in players) {
        if (id !== BOT_ID) { target = players[id]; break; }
    }

    if (target) {
        const dx = target.x - bot.x;
        const dy = target.y - bot.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > 5) {
            bot.x += (dx / dist) * 2;
            bot.y += (dy / dist) * 2;
            io.emit('player_moved', { id: BOT_ID, x: bot.x, y: bot.y });
        }
        if (Math.random() < 0.01) {
            const angle = Math.atan2(dy, dx);
            io.emit('new_bullet', { x: bot.x, y: bot.y, angle, speed: 8, owner: BOT_ID });
        }
    }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Serwer działa na porcie ${PORT}`);
});
