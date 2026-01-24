const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const bcrypt = require('bcryptjs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static('static'));
app.use(express.json());

const users = {};
const rooms = {}; // Aktywne pokoje 1v1
const lobby = []; // Gracze czekający na grę

const BOT_ID = "BOT_AI";

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'templates/index.html'));
});

io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    socket.on('register', ({ username, password }) => {
        if (users[username]) return socket.emit('auth_error', 'Użytkownik istnieje');
        users[username] = { username, password: bcrypt.hashSync(password, 10), highscore: 0 };
        socket.emit('auth_success', { username });
    });

    socket.on('login', ({ username, password }) => {
        const user = users[username];
        if (user && bcrypt.compareSync(password, user.password)) {
            socket.emit('auth_success', { username });
        } else {
            socket.emit('auth_error', 'Błędne dane');
        }
    });

    socket.on('find_game', (username) => {
        if (lobby.find(p => p.id === socket.id)) return;

        const playerInfo = { id: socket.id, username, socket };
        lobby.push(playerInfo);
        socket.emit('waiting_for_game');

        // Próba dopasowania
        if (lobby.length >= 2) {
            const p1 = lobby.shift();
            const p2 = lobby.shift();
            createRoom(p1, p2);
        } else {
            // Timer na bota (30s)
            socket.gameTimer = setTimeout(() => {
                const index = lobby.findIndex(p => p.id === socket.id);
                if (index !== -1) {
                    const p1 = lobby.splice(index, 1)[0];
                    createRoomWithBot(p1);
                }
            }, 30000);
        }
    });

    socket.on('move', (data) => {
        if (socket.roomId && rooms[socket.roomId]) {
            const room = rooms[socket.roomId];
            // Serwer jest "autorytatywny" - zapisuje pozycję, żeby nowi gracze/reconnect widzieli stan
            if (room.players[socket.id]) {
                room.players[socket.id].x = data.x;
                room.players[socket.id].y = data.y;
                // Wysyłamy do innych w pokoju (nie do siebie, bo klient ma predykcję)
                socket.to(socket.roomId).emit('player_moved', { id: socket.id, x: data.x, y: data.y });
            }
        }
    });

    socket.on('shoot', (bulletData) => {
        // Upewniamy się, że gracz jest w pokoju
        if (socket.roomId && rooms[socket.roomId]) {
            io.to(socket.roomId).emit('new_bullet', bulletData);
        }
    });

    socket.on('hit', ({ targetId }) => {
        if (socket.roomId && rooms[socket.roomId]) {
            const room = rooms[socket.roomId];
            const shooter = room.players[socket.id];
            const target = room.players[targetId];

            if (shooter && target && target.hp > 0) {
                target.hp -= 10;

                // Aktualizuj wynik strzelca (opcjonalnie, skoro gra kończy się śmiercią)
                // shooter.score += 10; 

                // Sprawdź czy koniec gry
                if (target.hp <= 0) {
                    target.hp = 0;
                    io.to(socket.roomId).emit('game_over', {
                        winnerId: shooter.id,
                        loserId: target.id
                    });
                    // Usuwamy pokój z aktywnych po chwili lub czekamy na wyjście
                    // (Logika wyjścia jest w kliencie)
                } else {
                    // Aktualizacja HP i respawn (JEŚLI gra ma być kontynuowana po trafieniu, 
                    // ale w systemie "deadmatch do śmierci" nie trzeba respawnować po każdym strzale.
                    // Użytkownik pisał "50hp", więc zakładam, że nie ginie na raz, tylko traci HP.
                    // Nie resetujemy pozycji (respawnX), chyba że tak chcesz.
                    // Zostawiam respawn, żeby nie był spamowany strzałami w miejscu.
                    target.x = Math.random() * 700 + 50;
                    target.y = Math.random() * 500 + 50;

                    io.to(socket.roomId).emit('player_hit', {
                        targetId,
                        shooterId: socket.id,
                        newHp: target.hp,
                        respawnX: target.x,
                        respawnY: target.y
                    });
                }
            }
        }
    });

    socket.on('leave_room', () => {
        handleDisconnect(socket);
    });

    socket.on('disconnect', () => {
        handleDisconnect(socket);
    });
});

function handleDisconnect(socket) {
    clearTimeout(socket.gameTimer);
    const lIndex = lobby.findIndex(p => p.id === socket.id);
    if (lIndex !== -1) lobby.splice(lIndex, 1);

    if (socket.roomId && rooms[socket.roomId]) {
        const room = rooms[socket.roomId];
        delete room.players[socket.id];
        socket.to(socket.roomId).emit('player_disconnected', socket.id);

        // Jeśli lobby puste lub sam bot został - usuń pokój
        if (Object.keys(room.players).length === 0 || (Object.keys(room.players).length === 1 && room.hasBot)) {
            delete rooms[socket.roomId];
        }
    }
}

function createRoom(p1, p2) {
    const roomId = `room_${p1.id}_${Date.now()}`;
    p1.socket.join(roomId);
    p2.socket.join(roomId);
    p1.socket.roomId = roomId;
    p2.socket.roomId = roomId;

    const roomData = {
        id: roomId,
        players: {
            [p1.id]: { id: p1.id, x: 100, y: 300, color: 'cyan', username: p1.username, hp: 50, maxHp: 50 },
            [p2.id]: { id: p2.id, x: 700, y: 300, color: 'magenta', username: p2.username, hp: 50, maxHp: 50 }
        }
    };
    rooms[roomId] = roomData;
    io.to(roomId).emit('game_start', { players: roomData.players });
}

function createRoomWithBot(p1) {
    const roomId = `room_bot_${p1.id}_${Date.now()}`;
    p1.socket.join(roomId);
    p1.socket.roomId = roomId;

    const roomData = {
        id: roomId,
        hasBot: true,
        players: {
            [p1.id]: { id: p1.id, x: 100, y: 300, color: 'cyan', username: p1.username, hp: 50, maxHp: 50 },
            [BOT_ID]: { id: BOT_ID, x: 700, y: 300, color: '#ff0055', username: 'BOT_AI', hp: 50, maxHp: 50, isBot: true }
        }
    };
    rooms[roomId] = roomData;
    io.to(roomId).emit('game_start', { players: roomData.players });
    startBotAI(roomId);
}

function startBotAI(roomId) {
    const interval = setInterval(() => {
        const room = rooms[roomId];
        if (!room || !room.players[BOT_ID]) return clearInterval(interval);

        const bot = room.players[BOT_ID];
        const humanId = Object.keys(room.players).find(id => id !== BOT_ID);
        const target = room.players[humanId];

        if (target) {
            const dx = target.x - bot.x;
            const dy = target.y - bot.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > 5) {
                bot.x += (dx / dist) * 2.5;
                bot.y += (dy / dist) * 2.5;
                io.to(roomId).emit('player_moved', { id: BOT_ID, x: bot.x, y: bot.y });
            }
            if (Math.random() < 0.03) {
                io.to(roomId).emit('new_bullet', {
                    x: bot.x, y: bot.y, angle: Math.atan2(dy, dx),
                    speed: 8, owner: BOT_ID
                });
            }
        }
    }, 50);
}

const PORT = 3000;
server.listen(PORT, () => console.log('Server on', PORT));

