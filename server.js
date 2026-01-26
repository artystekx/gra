const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const bcrypt = require('bcryptjs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const mongoose = require('mongoose');

// Połączenie z MongoDB (lokalnie lub Atlas)
const MONGO_URI = process.env.MONGO_URI || 'mongodb+srv://janekk1388:jasiuaga1@cluster0.66a27ay.mongodb.net/?appName=Cluster0';

mongoose.connect(MONGO_URI)
    .then(() => console.log('MongoDB connected'))
    .catch(err => console.error('MongoDB error:', err));

const UserSchema = new mongoose.Schema({
    username: { type: String, unique: true, required: true },
    password: { type: String, required: true },
    highscore: { type: Number, default: 0 },
    coins: { type: Number, default: 0 },
    inventory: [{ type: mongoose.Schema.Types.ObjectId, ref: 'ShopItem' }],
    nickColor: { type: String, default: '#ffffff' },
    character: { type: String, default: 'skobi' },
    trophies: { type: Number, default: 0 },
    characterTrophies: { type: Map, of: Number, default: {} },
    claimedOneTimeItems: [{ type: String }], // IDs of one-time shop items claimed
    redeemedCodes: [{ type: String }] // Codes already redeemed
});
const User = mongoose.model('User', UserSchema);

const ShopItemSchema = new mongoose.Schema({
    name: String,
    type: String, // np. 'color'
    value: String, // np. '#00ff00'
    price: Number,
    inShop: { type: Boolean, default: false },
    coinAmount: { type: Number, default: 0 }, // If > 0, it's a coin pack
    oneTime: { type: Boolean, default: false } // If true, can only be bought once
});
const ShopItem = mongoose.model('ShopItem', ShopItemSchema);

const PromoCodeSchema = new mongoose.Schema({
    code: { type: String, unique: true },
    rewardType: { type: String, enum: ['coins', 'item'] },
    rewardValue: String, // Coin amount or Item ID
    maxUses: { type: Number, default: -1 }, // -1 = infinite
    uses: { type: Number, default: 0 },
    usedBy: [{ type: String }] // User IDs
});
const PromoCode = mongoose.model('PromoCode', PromoCodeSchema);

app.use(express.static('static'));
app.use(express.json());

const rooms = {}; // Aktywne pokoje 1v1
const lobby = []; // Gracze czekający na grę
const socketUserMap = {}; // Mapowanie socket.id -> username do statusu online

const BOT_ID = "BOT_AI";

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'templates/index.html'));
});

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'templates/admin.html'));
});

io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    // --- AUTH ---
    socket.on('register', async ({ username, password }) => {
        console.log(`[DEBUG] Register request for: ${username}`);
        if (password.length < 7) {
            console.log('[DEBUG] Password too short');
            return socket.emit('auth_error', 'Hasło min. 7 znaków');
        }

        try {
            console.log('[DEBUG] Hashing password...');
            const hashedPassword = bcrypt.hashSync(password, 10);
            console.log('[DEBUG] Creating user in DB...');
            await User.create({ username, password: hashedPassword });
            console.log(`[DEBUG] User ${username} created successfully! Emitting auth_success.`);
            socketUserMap[socket.id] = username; // Zapisz jako online
            socket.emit('auth_success', { username });
        } catch (err) {
            console.error('[DEBUG] Register Error:', err);
            if (err.code === 11000) {
                socket.emit('auth_error', 'Użytkownik istnieje');
            } else {
                socket.emit('auth_error', 'Błąd serwera (sprawdź logi)');
            }
        }
    });

    socket.on('login', async ({ username, password }) => {
        console.log(`[DEBUG] Login request for: ${username}`);
        try {
            console.log('[DEBUG] Searching for user...');
            const user = await User.findOne({ username }).populate('inventory');
            console.log(`[DEBUG] User found: ${!!user}`);

            if (user && bcrypt.compareSync(password, user.password)) {
                console.log('[DEBUG] Password correct. Logging in.');
                socketUserMap[socket.id] = username; // Zapisz jako online
                socket.emit('auth_success', {
                    username,
                    inventory: user.inventory,
                    nickColor: user.nickColor,
                    coins: user.coins,
                    inventory: user.inventory,
                    nickColor: user.nickColor,
                    coins: user.coins,
                    character: user.character || 'skobi',
                    trophies: user.trophies || 0,
                    characterTrophies: user.characterTrophies || {},
                    claimedOneTimeItems: user.claimedOneTimeItems || []
                });
            } else {
                console.log('[DEBUG] Invalid credentials.');
                socket.emit('auth_error', 'Błędne dane');
            }
        } catch (err) {
            console.error('[DEBUG] Login Error:', err);
            socket.emit('auth_error', 'Błąd logowania');
        }
    });

    // --- ADMIN ---
    socket.on('admin_login', ({ login, password }) => {
        console.log(`[DEBUG] Admin login attempt. Login: ${login}`);
        if (login === 'admin' && password === 'admin123') {
            console.log('[DEBUG] Admin login success');
            socket.emit('admin_success');
        } else {
            console.log('[DEBUG] Admin login failed');
            socket.emit('admin_error', 'Błędne dane administratora');
        }
    });

    // Zarządzanie Przedmiotami
    socket.on('admin_add_item', async (itemData) => {
        try {
            // Domyślnie dodajemy jako ukryty w sklepie (admin musi go wystawić)
            await ShopItem.create({ ...itemData, inShop: false });
            sendAdminItems(socket);
            socket.emit('admin_msg', 'Przedmiot utworzony (niewidoczny w sklepie)');
        } catch (e) {
            socket.emit('admin_msg', 'Błąd tworzenia');
        }
    });

    socket.on('admin_toggle_shop', async ({ id, inShop }) => {
        try {
            await ShopItem.findByIdAndUpdate(id, { inShop });
            io.emit('shop_update'); // Odśwież graczom
            sendAdminItems(socket); // Odśwież adminowi
        } catch (e) {
            console.error(e);
        }
    });

    socket.on('admin_delete_item_permanent', async (id) => {
        try {
            await ShopItem.findByIdAndDelete(id);
            io.emit('shop_update'); // Odśwież sklep u graczy
            socket.emit('admin_msg', 'Przedmiot usunięty PERMANENTNIE!');
            // Odśwież listę u admina
            const items = await ShopItem.find({});
            socket.emit('admin_item_list', items);
        } catch (e) {
            console.error(e);
            socket.emit('admin_msg', 'Błąd usuwania');
        }
    });

    socket.on('admin_update_price', async ({ id, newPrice }) => {
        try {
            await ShopItem.findByIdAndUpdate(id, { price: newPrice });
            io.emit('shop_update');
            sendAdminItems(socket);
            socket.emit('admin_msg', 'Cena zaktualizowana');
        } catch (e) {
            console.error(e);
            socket.emit('admin_msg', 'Błąd aktualizacji ceny');
        }
    });

    socket.on('admin_get_items', () => sendAdminItems(socket));

    // Zarządzanie Graczami
    socket.on('admin_get_users', async () => {
        const users = await User.find({}, 'username highscore inventory nickColor coins trophies characterTrophies').populate('inventory');
        const onlineUsers = Object.values(socketUserMap);

        const userList = users.map(u => ({
            _id: u._id,
            username: u.username,
            online: onlineUsers.includes(u.username),
            inventory: u.inventory,
            highscore: u.highscore,
            nickColor: u.nickColor,
            coins: u.coins,
            trophies: u.trophies || 0,
            characterTrophies: u.characterTrophies || {}
        }));
        socket.emit('admin_user_list', userList);
    });

    socket.on('admin_change_pass', async ({ userId, newPass }) => {
        try {
            const hash = bcrypt.hashSync(newPass, 10);
            await User.findByIdAndUpdate(userId, { password: hash });
            socket.emit('admin_msg', 'Hasło zmienione');
        } catch (e) {
            socket.emit('admin_msg', 'Błąd zmiany hasła');
        }
    });

    socket.on('admin_remove_user_item', async ({ userId, itemId }) => {
        try {
            await User.findByIdAndUpdate(userId, { $pull: { inventory: itemId } });
            // Jeśli gracz jest online, zaktualizuj mu inv
            const user = await User.findById(userId).populate('inventory');
            const userSocketId = Object.keys(socketUserMap).find(key => socketUserMap[key] === user.username);
            if (userSocketId) {
                io.to(userSocketId).emit('inventory_update', user.inventory);
            }
            socket.emit('admin_msg', 'Przedmiot zabrany graczowi');
            // Odśwież listę adminowi
            socket.emit('admin_refresh_users');
        } catch (e) {
            console.error(e);
        }
    });

    socket.on('admin_add_user_item', async ({ userId, itemId }) => {
        try {
            await User.findByIdAndUpdate(userId, { $addToSet: { inventory: itemId } });
            const user = await User.findById(userId).populate('inventory');
            const userSocketId = Object.keys(socketUserMap).find(key => socketUserMap[key] === user.username);
            if (userSocketId) {
                io.to(userSocketId).emit('inventory_update', user.inventory);
            }
            socket.emit('admin_msg', 'Przedmiot dodany graczowi');
            socket.emit('admin_refresh_users');
        } catch (e) {
            console.error(e);
            socket.emit('admin_msg', 'Błąd dodawania przedmiotu');
        }
    });

    socket.on('admin_delete_user', async (userId) => {
        try {
            // Force disconnect if online
            const user = await User.findById(userId);
            if (user) {
                const userSocketId = Object.keys(socketUserMap).find(key => socketUserMap[key] === user.username);
                if (userSocketId) {
                    io.sockets.sockets.get(userSocketId)?.disconnect(true);
                    delete socketUserMap[userSocketId];
                }
            }
            await User.findByIdAndDelete(userId);
            socket.emit('admin_msg', 'Gracz usunięty!');
            socket.emit('admin_refresh_users');
        } catch (e) {
            console.error(e);
            socket.emit('admin_msg', 'Błąd usuwania gracza');
        }
    });

    socket.on('admin_set_trophies', async ({ userId, character, amount }) => {
        try {
            // Find user
            const user = await User.findById(userId);
            if (!user) return;

            // Set trophies map
            if (!user.characterTrophies) user.characterTrophies = new Map();
            user.characterTrophies.set(character, parseInt(amount));

            // Recalculate total
            let total = 0;
            for (let t of user.characterTrophies.values()) total += t;
            user.trophies = total;

            await user.save();

            // Notify if online
            const userSocketId = Object.keys(socketUserMap).find(key => socketUserMap[key] === user.username);
            if (userSocketId) {
                io.to(userSocketId).emit('trophy_update', {
                    total: user.trophies,
                    character: character,
                    charTrophies: amount
                });
            }

            socket.emit('admin_msg', `Ustawiono ${amount} pucharów na ${character}`);
            socket.emit('admin_refresh_users');
        } catch (e) {
            console.error(e);
            socket.emit('admin_msg', 'Błąd ustawiania pucharów');
        }
    });

    socket.on('admin_set_coins', async ({ userId, amount }) => {
        try {
            const user = await User.findById(userId);
            if (!user) return;

            user.coins = parseInt(amount);
            await user.save();

            // Notify if online
            const userSocketId = Object.keys(socketUserMap).find(key => socketUserMap[key] === user.username);
            if (userSocketId) {
                io.to(userSocketId).emit('coins_update', user.coins);
            }
            socket.emit('admin_msg', `Ustawiono ${amount} monet dla gracza ${user.username}`);
            socket.emit('admin_refresh_users');
            socket.emit('admin_msg', `Ustawiono ${amount} monet dla gracza ${user.username}`);
            socket.emit('admin_refresh_users');
        } catch (e) {
            console.error(e);
            socket.emit('admin_msg', 'Błąd ustawiania monet');
        }
    });

    // --- CODES ADMIN ---
    socket.on('admin_create_code', async (data) => {
        try {
            await PromoCode.create(data);
            sendAdminCodes(socket);
            socket.emit('admin_msg', 'Kod utworzony');
        } catch (e) {
            socket.emit('admin_msg', 'Błąd tworzenia kodu (może duplikat?)');
        }
    });

    socket.on('admin_delete_code', async (id) => {
        try {
            await PromoCode.findByIdAndDelete(id);
            sendAdminCodes(socket);
            socket.emit('admin_msg', 'Kod usunięty');
        } catch (e) {
            console.error(e);
        }
    });

    socket.on('admin_get_codes', () => sendAdminCodes(socket));

    async function sendAdminCodes(socket) {
        const codes = await PromoCode.find({});
        socket.emit('admin_code_list', codes);
    }

    async function sendAdminItems(socket) {
        const items = await ShopItem.find({});
        socket.emit('admin_item_list', items);
    }

    // --- SHOP ---
    socket.on('get_shop_items', async () => {
        // Zwracaj tylko te, które są "inShop"
        const items = await ShopItem.find({ inShop: true });
        socket.emit('shop_items', items);
    });

    socket.on('buy_item', async ({ username, itemId }) => {
        try {
            const user = await User.findOne({ username });
            const item = await ShopItem.findById(itemId);

            if (user && item && item.inShop) {
                // Check One Time
                if (item.oneTime && user.claimedOneTimeItems && user.claimedOneTimeItems.includes(itemId)) {
                    return socket.emit('shop_msg', 'Już odebrano ten przedmiot (jednorazowy)!');
                }

                if (user.inventory.includes(itemId) && item.type !== 'coins' && item.coinAmount <= 0) {
                    return socket.emit('shop_msg', 'Już masz ten przedmiot!');
                }

                if (user.coins < item.price) {
                    return socket.emit('shop_msg', 'Za mało monet!');
                }

                user.coins -= item.price;

                if (item.coinAmount > 0) {
                    // It's a coin pack
                    user.coins += item.coinAmount;
                    if (item.oneTime) {
                        user.claimedOneTimeItems.push(itemId);
                    }
                } else {
                    // Normal item
                    user.inventory.push(itemId);
                }

                await user.save();

                const populatedUser = await User.findOne({ username }).populate('inventory');
                socket.emit('inventory_update', populatedUser.inventory);
                socket.emit('coins_update', user.coins); // Update coins (could be more or less)
                if (item.oneTime) socket.emit('claimed_item_update', itemId);
                socket.emit('shop_msg', 'Sukces!');
            }
        } catch (e) {
            console.error(e);
        }
    });

    socket.on('redeem_code', async ({ username, code }) => {
        try {
            const promo = await PromoCode.findOne({ code });
            if (!promo) return socket.emit('shop_msg', 'Kod nie istnieje');

            const user = await User.findOne({ username });
            if (!user) return;

            // Check if already used
            if (user.redeemedCodes.includes(promo.code)) {
                return socket.emit('shop_msg', 'Już wykorzystałeś ten kod!');
            }

            // Check max uses
            if (promo.maxUses !== -1 && promo.uses >= promo.maxUses) {
                return socket.emit('shop_msg', 'Kod wyczerpany!');
            }

            // Grant Reward
            let msg = "";
            if (promo.rewardType === 'coins') {
                const amount = parseInt(promo.rewardValue);
                user.coins += amount;
                msg = `Otrzymano ${amount} monet!`;
            } else if (promo.rewardType === 'item') {
                if (!user.inventory.includes(promo.rewardValue)) {
                    user.inventory.push(promo.rewardValue);
                    msg = "Otrzymano przedmiot!";
                } else {
                    msg = "Masz już ten przedmiot (ale kod zaliczony).";
                }
            }

            // Update stats
            user.redeemedCodes.push(promo.code);
            promo.uses += 1;
            promo.usedBy.push(user._id);

            await user.save();
            await promo.save();

            const populatedUser = await User.findOne({ username }).populate('inventory');
            socket.emit('inventory_update', populatedUser.inventory);
            socket.emit('coins_update', user.coins);
            socket.emit('shop_msg', msg);

        } catch (e) {
            console.error(e);
            socket.emit('shop_msg', 'Błąd kodu');
        }
    });

    socket.on('equip_color', async ({ username, color }) => {
        try {
            const user = await User.findOne({ username });
            if (user) {
                user.nickColor = color;
                await user.save();
                socket.emit('user_update', { nickColor: color });
            }
        } catch (e) {
            console.error(e);
        }
    });

    socket.on('change_character', async ({ username, charId }) => {
        try {
            // Basic validation
            const validChars = ['skobi'];
            if (!validChars.includes(charId)) return;

            const user = await User.findOne({ username });
            if (user) {
                user.character = charId;
                await user.save();
                socket.emit('user_update', { character: charId });
            }
        } catch (e) { console.error(e); }
    });

    // --- GAME ---
    socket.on('find_game', async (username) => {
        if (lobby.find(p => p.id === socket.id)) return;

        // Pobierz dane gracza (kolor, postac)
        const user = await User.findOne({ username });
        const nickColor = user ? user.nickColor : '#ffffff';
        const character = user ? (user.character || 'skobi') : 'skobi';

        const playerInfo = { id: socket.id, username, socket, nickColor, character };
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

    socket.on('leave_queue', () => {
        const index = lobby.findIndex(p => p.id === socket.id);
        if (index !== -1) {
            lobby.splice(index, 1);
            clearTimeout(socket.gameTimer);
            socket.emit('queue_left');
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
            const room = rooms[socket.roomId];
            const player = room.players[socket.id];
            
            if (player && !player.reloading && player.ammo > 0) {
                player.ammo--;
                io.to(socket.roomId).emit('new_bullet', bulletData);
                
                // Reload Logic
                if (player.ammo <= 0) {
                    player.reloading = true;
                    // Notify client? For now client just counts bullets too or waits
                    setTimeout(() => {
                        if (room.players[socket.id]) {
                            room.players[socket.id].ammo = 3;
                            room.players[socket.id].reloading = false;
                        }
                    }, 2000); // 2 seconds reload
                }
            }
        }
    });

    socket.on('hit', ({ targetId }) => {
        if (socket.roomId && rooms[socket.roomId]) {
            const room = rooms[socket.roomId];
            const shooter = room.players[socket.id];
            const target = room.players[targetId];

            if (shooter && target && target.hp > 0) {
                applyDamage(room, shooter, target);
            }
        }
    });

    socket.on('bot_hit', () => {
        if (socket.roomId && rooms[socket.roomId]) {
            const room = rooms[socket.roomId];
            const target = room.players[socket.id]; // Player is the target
            const bot = room.players[BOT_ID];

            if (target && bot && target.hp > 0) {
                applyDamage(room, bot, target);
            }
        }
    });

    function applyDamage(room, shooter, target) {
        target.hp -= 10;
        if (target.hp <= 0) {
            target.hp = 0;
            io.to(room.id).emit('game_over', {
                winnerId: shooter.id,
                loserId: target.id
            });
            handleGameEnd(shooter.id, target.id, shooter.character, target.character);
        } else {
            // Nie zmieniamy pozycji (brak respawnu w losowym miejscu)
            io.to(room.id).emit('player_hit', {
                targetId: target.id,
                shooterId: shooter.id,
                newHp: target.hp
            });
        }
    }

    socket.on('leave_room', () => {
        handleDisconnect(socket);
    });

    socket.on('disconnect', () => {
        handleDisconnect(socket);
    });

    // --- STATS ---
    socket.on('get_stats', async (username) => {
        try {
            // Global Top 10
            const topUsers = await User.find({}, 'username trophies characterTrophies').sort({ trophies: -1 }).limit(10);

            // My Stats
            let myStats = null;
            if (username) {
                const user = await User.findOne({ username });
                if (user) {
                    myStats = {
                        username: user.username,
                        trophies: user.trophies,
                        characterTrophies: user.characterTrophies,
                    };
                }
            }

            const leaderboard = topUsers.map(u => ({
                username: u.username,
                trophies: u.trophies || 0,
                favChar: getFavChar(u.characterTrophies)
            }));

            socket.emit('stats_data', { leaderboard, myStats });
        } catch (e) {
            console.error(e);
        }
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
            [p1.id]: { 
                id: p1.id, x: 100, y: 300, color: 'cyan', username: p1.username, 
                hp: getCharacterStats(p1.character).hp, 
                maxHp: getCharacterStats(p1.character).hp, 
                nickColor: p1.nickColor, character: p1.character,
                ammo: 3, maxAmmo: 3, reloading: false
            },
            [p2.id]: { 
                id: p2.id, x: 700, y: 300, color: 'magenta', username: p2.username, 
                hp: getCharacterStats(p2.character).hp, 
                maxHp: getCharacterStats(p2.character).hp, 
                nickColor: p2.nickColor, character: p2.character,
                ammo: 3, maxAmmo: 3, reloading: false
            }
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
            [p1.id]: { 
                id: p1.id, x: 100, y: 300, color: 'cyan', username: p1.username, 
                hp: getCharacterStats(p1.character).hp, 
                maxHp: getCharacterStats(p1.character).hp, 
                nickColor: p1.nickColor, character: p1.character,
                ammo: 3, maxAmmo: 3, reloading: false
            },
            [BOT_ID]: { 
                id: BOT_ID, x: 700, y: 300, color: '#ff0055', username: 'BOT_AI', 
                hp: 50, maxHp: 50, isBot: true, nickColor: '#ff0055', character: 'skobi',
                ammo: 999, maxAmmo: 999, reloading: false
            }
        }
    };
    rooms[roomId] = roomData;
    io.to(roomId).emit('game_start', { players: roomData.players });
    // Opóźnienie startu bota o 4 sekundy (na odliczanie)
    setTimeout(() => startBotAI(roomId), 4000);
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
            // Bot moves slower too if he is Skobi (which he is by default)
            const speed = 2.5 * 0.75; 
            if (dist > 5) {
                bot.x += (dx / dist) * speed;
                bot.y += (dy / dist) * speed;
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

function getCharacterStats(charId) {
    if (charId === 'skobi') {
        return { hp: 50, damage: 10, speedMultiplier: 0.75 };
    }
    return { hp: 50, damage: 10, speedMultiplier: 1.0 };
}

async function handleGameEnd(winnerId, loserId, winnerChar, loserChar) {
    if (winnerId === BOT_ID) return;

    // Rewards
    const winnerCoins = Math.floor(Math.random() * (10 - 5 + 1)) + 5;

    let loserCoins = 0;
    const r = Math.random() * 100;
    if (r < 50) loserCoins = 0;
    else if (r < 80) loserCoins = 1;
    else if (r < 95) loserCoins = 2;
    else loserCoins = 3;

    try {
        // --- WINNER ---
        if (winnerId !== BOT_ID) {
            const wName = socketUserMap[winnerId];
            if (wName) {
                const user = await User.findOne({ username: wName });
                if (user) {
                    user.coins += winnerCoins;
                    user.highscore += 1;

                    if (!user.characterTrophies) user.characterTrophies = new Map();
                    const current = user.characterTrophies.get(winnerChar || 'skobi') || 0;

                    let gain = 0;
                    if (current < 100) gain = 10;
                    else if (current <= 500) gain = 9;
                    else gain = 8;

                    const newVal = current + gain;
                    user.characterTrophies.set(winnerChar || 'skobi', newVal);

                    // Recalculate total
                    let total = 0;
                    for (let t of user.characterTrophies.values()) total += t;
                    user.trophies = total;

                    await user.save();

                    io.to(winnerId).emit('coins_update', user.coins);
                    io.to(winnerId).emit('trophy_update', {
                        total: user.trophies,
                        character: winnerChar || 'skobi',
                        charTrophies: newVal
                    });
                    io.to(winnerId).emit('reward_info', {
                        coins: winnerCoins,
                        trophies: gain,
                        message: "Wygrana!"
                    });
                }
            }
        }

        // --- LOSER ---
        if (loserId !== BOT_ID) {
            const lName = socketUserMap[loserId];
            if (lName) {
                const user = await User.findOne({ username: lName });
                if (user) {
                    user.coins += loserCoins;

                    if (!user.characterTrophies) user.characterTrophies = new Map();
                    const current = user.characterTrophies.get(loserChar || 'skobi') || 0;

                    // LOSS LOGIC
                    let loss = 0;
                    if (current < 50) loss = 0;
                    else if (current < 100) loss = 1;      // 50-100: -1
                    else if (current < 300) loss = 2;      // 100-200: -2 AND 200-300: -2 (Gap fill)
                    else if (current < 400) loss = 3;      // 300-400: -3
                    else if (current < 500) loss = 4;      // 400-500: -4
                    else loss = 5;                         // 500+: -5

                    const newVal = Math.max(0, current - loss);
                    user.characterTrophies.set(loserChar || 'skobi', newVal);

                    let total = 0;
                    for (let t of user.characterTrophies.values()) total += t;
                    user.trophies = total;

                    await user.save();

                    io.to(loserId).emit('coins_update', user.coins);
                    io.to(loserId).emit('trophy_update', {
                        total: user.trophies,
                        character: loserChar || 'skobi',
                        charTrophies: newVal
                    });
                    io.to(loserId).emit('reward_info', {
                        coins: loserCoins,
                        trophies: -loss,
                        message: "Przegrana."
                    });
                }
            }
        }

    } catch (e) {
        console.error("Error giving rewards:", e);
    }
}

function getFavChar(charMap) {
    if (!charMap || charMap.size === 0) return '-';
    let max = -1;
    let fav = '-';
    for (let [char, count] of charMap.entries()) {
        if (count > max) {
            max = count;
            fav = char;
        }
    }
    return fav;
}

const PORT = 3000;
server.listen(PORT, () => console.log('Server on', PORT));



















