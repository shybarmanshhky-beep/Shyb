import { createServer } from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve, normalize, sep } from 'node:path';
import { Server } from 'socket.io';
import { handleAdminRequest, initializeAdmin } from './admin.mjs';
import { closeStore, db, isGuestBanned, loadGameRooms, recordMatchResult, registerGuestPlayer, saveGameRoom } from './store.mjs';

const port = Number(process.env.PORT || 3001);
const webOrigin = process.env.WEB_ORIGIN || 'http://localhost:5173';
const isProduction = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
const sessionSecret = process.env.ADMIN_SESSION_SECRET || randomUUID() + randomUUID();
await initializeAdmin(db);
const frontendDir = resolve('dist');
const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

const httpServer = createServer(async (request, response) => {
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  if (request.url?.startsWith('/api/')) response.setHeader('cache-control', 'no-store');
  if (await handleAdminRequest(request, response, { db, rooms, io, secret: sessionSecret })) return;
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ status: 'ok', service: 'openbattle-game-server', adminConfigured: Boolean(db.prepare('SELECT id FROM admins LIMIT 1').get()) }));
    return;
  }
  const pathname = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`).pathname;
  if (pathname.startsWith('/socket.io/')) {
    response.writeHead(404);
    response.end('Not found');
    return;
  }
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch {
    response.writeHead(400);
    response.end('Bad request');
    return;
  }
  const targetPath = normalize(resolve(frontendDir, decoded.slice(1)));
  if (!targetPath.startsWith(`${frontendDir}${sep}`) && targetPath !== frontendDir) {
    response.writeHead(400);
    response.end('Bad request');
    return;
  }
  const filePath = decoded === '/' || !existsSync(targetPath) ? resolve(frontendDir, 'index.html') : targetPath;
  if (!existsSync(filePath)) {
    response.writeHead(404);
    response.end('Build frontend first with npm run build');
    return;
  }
  response.writeHead(200, { 'content-type': contentTypes[extname(filePath)] || 'application/octet-stream', 'cache-control': filePath.endsWith('.html') ? 'no-cache' : 'public, max-age=3600' });
  response.end(readFileSync(filePath));
});

const io = new Server(httpServer, { cors: { origin: isProduction ? false : [webOrigin, 'http://localhost:5173'] }, maxHttpBufferSize: 16_384, connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 60 * 1000 } });
const rooms = new Map();
const waitingPlayers = [];
const playerRooms = new Map();
const playerSockets = new Map();
const attackTimes = new Map();
const palette = ['#e6a84b', '#55c6a2', '#7c8ff7', '#f07878'];
let resourceLoop;
let botLoop;

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 18);
  return name.length >= 2 ? name : null;
}

function makeTerritories() {
  const terrain = ['plain', 'plain', 'plain', 'forest', 'mountain'];
  const map = [];
  for (let r = 0; r < 5; r += 1) {
    for (let q = 0; q < 7; q += 1) {
      map.push({ id: `${q}-${r}`, q, r, ownerId: null, army: randomInt(1, 4), terrain: terrain[randomInt(terrain.length)] });
    }
  }
  return map;
}

function createRoom(code, isPrivate = false) {
  const room = { code, private: isPrivate, status: 'waiting', players: [], territories: makeTerritories(), startedAt: null, winnerId: null, log: ['میدان نبرد آماده است.'] };
  rooms.set(code, room);
  return room;
}

function stateFor(room) {
  return {
    roomId: room.code,
    status: room.status,
    players: room.players.map(({ id, name, color, resources, connected, eliminated, bot }) => ({ id, name, color, resources, connected, eliminated, bot: Boolean(bot) })),
    territories: room.territories,
    startedAt: room.startedAt,
    winnerId: room.winnerId,
    log: room.log.slice(-12),
  };
}

function broadcast(room) {
  saveGameRoom(room);
  io.to(room.code).emit('game:state', stateFor(room));
}

for (const room of loadGameRooms()) {
  rooms.set(room.code, room);
  for (const player of room.players) playerRooms.set(player.id, room.code);
}

function playerFor(room, playerId) {
  return room.players.find((player) => player.id === playerId);
}

function playerIdFor(socket) {
  return socket.data.playerId;
}

function addPlayer(room, socket, name, { playerId = playerIdFor(socket), bot = false } = {}) {
  if (room.players.length >= 2 || room.players.some((player) => player.id === playerId && player.connected)) return false;
  let player = room.players.find((entry) => entry.id === playerId);
  if (player) {
    player.connected = true;
    player.name = name || player.name;
  } else {
    player = { id: playerId, name, color: palette[room.players.length], resources: 12, connected: true, eliminated: false, bot };
    room.players.push(player);
  }
  if (socket) {
    socket.data.playerId = playerId;
    playerSockets.set(playerId, socket.id);
    playerRooms.set(playerId, room.code);
    registerGuestPlayer(playerId, player.name);
    socket.join(room.code);
  }
  const home = room.players.length === 1 ? room.territories.find((tile) => tile.q === 0 && tile.r === 2) : room.territories.find((tile) => tile.q === 6 && tile.r === 2);
  home.ownerId = playerId;
  home.army = 8;
  if (room.players.length === 2) {
    room.status = 'playing';
    room.startedAt = Date.now();
    room.log.push('نبرد آغاز شد؛ قلمروهای همسایه را فتح کن.');
  }
  broadcast(room);
  return true;
}

function emitError(socket, message) {
  socket.emit('server:error', message);
}

io.use((socket, next) => {
  const requested = socket.handshake.auth?.playerKey;
  const playerId = typeof requested === 'string' && /^[a-f0-9-]{36}$/i.test(requested) ? requested : randomUUID();
  if (isGuestBanned(playerId)) return next(new Error('این حساب بازیکن امکان ورود ندارد.'));
  socket.data.playerId = playerId;
  next();
});

function adjacent(a, b) {
  const dq = b.q - a.q;
  const dr = b.r - a.r;
  return [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]].some(([q, r]) => q === dq && r === dr);
}

function databaseSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM admin_settings WHERE key=?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}

function attemptAttack(socket, payload) {
  if (!payload || typeof payload.fromId !== 'string' || typeof payload.toId !== 'string') return emitError(socket, 'فرمان حمله معتبر نیست.');
  const playerId = playerIdFor(socket);
  const room = rooms.get(playerRooms.get(playerId));
  const player = room && playerFor(room, playerId);
  if (!room || room.status !== 'playing' || !player || player.eliminated) return emitError(socket, 'در حال حاضر نمی‌توانی حمله کنی.');
  const now = Date.now();
  if (now - (attackTimes.get(playerId) || 0) < 500) return emitError(socket, 'کمی صبر کن و بعد دوباره فرمان بده.');
  attackTimes.set(playerId, now);
  const source = room.territories.find((tile) => tile.id === payload.fromId);
  const target = room.territories.find((tile) => tile.id === payload.toId);
  if (!source || !target || source.id === target.id || source.ownerId !== playerId) return emitError(socket, 'قلمرو مبدأ در اختیار تو نیست.');
  if (!adjacent(source, target)) return emitError(socket, 'فقط به قلمروهای همسایه می‌توانی حمله کنی.');
  if (source.army < 2) return emitError(socket, 'برای حمله دست‌کم دو نیرو در قلمرو لازم است.');

  resolveAttack(room, player, source, target);
}

function resolveAttack(room, player, source, target) {
  const sent = Math.max(1, Math.floor(source.army * 0.6));
  source.army -= sent;
  if (target.army < sent) {
    const previousOwner = room.players.find((other) => other.id === target.ownerId);
    target.ownerId = player.id;
    target.army = sent - target.army;
    player.resources = Math.max(0, player.resources - 2);
    room.log.push(`${player.name} یک قلمرو را فتح کرد${previousOwner ? ` و ${previousOwner.name} عقب نشست` : ''}.`);
  } else {
    target.army -= sent;
    room.log.push(`${player.name} حمله کرد؛ مدافع همچنان مقاومت می‌کند.`);
  }

  for (const other of room.players) {
    if (other.id !== player.id && !room.territories.some((tile) => tile.ownerId === other.id)) {
      other.eliminated = true;
      room.log.push(`${other.name} از میدان نبرد حذف شد.`);
    }
  }
  const remaining = room.players.filter((other) => !other.eliminated);
  if (remaining.length === 1) {
    room.status = 'finished';
    room.winnerId = remaining[0].id;
    room.log.push(`${remaining[0].name} پیروز میدان شد!`);
    recordMatchResult(room);
    io.to(room.code).emit('game:finished', remaining[0].id);
  }
  broadcast(room);
}

io.on('connection', (socket) => {
  io.emit('online:count', io.engine.clientsCount);
  const playerId = playerIdFor(socket);
  const previousSocketId = playerSockets.get(playerId);
  playerSockets.set(playerId, socket.id);
  if (previousSocketId && previousSocketId !== socket.id) io.sockets.sockets.get(previousSocketId)?.disconnect(true);
  const existingRoom = rooms.get(playerRooms.get(playerId));
  const existingPlayer = existingRoom && playerFor(existingRoom, playerId);
  if (existingPlayer) {
    existingPlayer.connected = true;
    existingPlayer.name = cleanName(socket.handshake.auth?.playerName) || existingPlayer.name;
    socket.join(existingRoom.code);
    existingRoom.log.push(`${existingPlayer.name} دوباره به میدان پیوست.`);
    broadcast(existingRoom);
  }

  socket.on('matchmaking:cancel', () => {
    const index = waitingPlayers.findIndex((entry) => entry.id === playerId);
    if (index === -1) return;
    waitingPlayers.splice(index, 1);
    socket.emit('matchmaking:cancelled');
  });

  socket.on('matchmaking:join', (payload) => {
    if (isGuestBanned(playerId)) return emitError(socket, 'این حساب امکان ورود به مسابقه را ندارد.');
    if (databaseSetting('maintenance', false) || !databaseSetting('matchmakingEnabled', true)) return emitError(socket, 'صف مسابقه موقتاً غیرفعال است.');
    const name = cleanName(payload?.name);
    if (!name) return emitError(socket, 'نام فرمانده باید بین ۲ تا ۱۸ نویسه باشد.');
    if (playerRooms.has(playerId) || waitingPlayers.some((entry) => entry.id === playerId)) return emitError(socket, 'از قبل در صف یا مسابقه هستی.');
    const opponentIndex = waitingPlayers.findIndex((entry) => entry.id !== playerId);
    if (opponentIndex === -1) {
      waitingPlayers.push({ id: playerId, name, socketId: socket.id });
      socket.emit('matchmaking:waiting');
      return;
    }
    const opponent = waitingPlayers.splice(opponentIndex, 1)[0];
    const room = createRoom(`M${randomInt(100000, 999999)}`);
    const opponentSocket = io.sockets.sockets.get(opponent.socketId);
    if (!opponentSocket) {
      waitingPlayers.push({ id: playerId, name, socketId: socket.id });
      socket.emit('matchmaking:waiting');
      return;
    }
    addPlayer(room, opponentSocket, opponent.name, { playerId: opponent.id });
    addPlayer(room, socket, name, { playerId });
  });

  socket.on('bot:start', (payload) => {
    const name = cleanName(payload?.name);
    if (!name) return emitError(socket, 'نام فرمانده باید بین ۲ تا ۱۸ نویسه باشد.');
    if (playerRooms.has(playerId) || waitingPlayers.some((entry) => entry.id === playerId)) return emitError(socket, 'از قبل در صف یا مسابقه هستی.');
    const room = createRoom(`B${randomInt(100000, 999999)}`);
    addPlayer(room, socket, name, { playerId });
    const botId = `bot-${randomUUID()}`;
    const bot = { id: botId, name: 'نگهبان مرز', color: palette[1], resources: 12, connected: true, eliminated: false, bot: true };
    room.players.push(bot);
    playerRooms.set(botId, room.code);
    const home = room.territories.find((tile) => tile.q === 6 && tile.r === 2);
    home.ownerId = botId;
    home.army = 8;
    room.status = 'playing';
    room.startedAt = Date.now();
    room.log.push('نگهبان مرز به میدان آمد؛ گسترش قلمرو را آغاز کن.');
    socket.emit('bot:created');
    broadcast(room);
  });

  socket.on('room:create', (payload) => {
    const name = cleanName(payload?.name);
    if (!name) return emitError(socket, 'نام فرمانده باید بین ۲ تا ۱۸ نویسه باشد.');
    if (playerRooms.has(playerId) || waitingPlayers.some((entry) => entry.id === playerId)) return emitError(socket, 'ابتدا از صف یا مسابقهٔ فعلی خارج شو.');
    let code = Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');
    while (rooms.has(code)) code = Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');
    const room = createRoom(code, true);
    addPlayer(room, socket, name, { playerId });
    socket.emit('room:created', code);
  });

  socket.on('room:join', (payload) => {
    const name = cleanName(payload?.name);
    const code = typeof payload?.roomCode === 'string' ? payload.roomCode.trim().toUpperCase().slice(0, 6) : '';
    const room = rooms.get(code);
    if (!name) return emitError(socket, 'نام فرمانده باید بین ۲ تا ۱۸ نویسه باشد.');
    if (playerRooms.has(playerId) || waitingPlayers.some((entry) => entry.id === playerId)) return emitError(socket, 'ابتدا از صف یا مسابقهٔ فعلی خارج شو.');
    if (!room || !room.private) return emitError(socket, 'اتاقی با این کد پیدا نشد.');
    if (room.status !== 'waiting' || room.players.length >= 2) return emitError(socket, 'این اتاق دیگر جای خالی ندارد.');
    addPlayer(room, socket, name, { playerId });
  });

  socket.on('game:attack', (payload) => attemptAttack(socket, payload));

  socket.on('disconnect', () => {
    const waitingIndex = waitingPlayers.findIndex((entry) => entry.id === playerId);
    if (waitingIndex !== -1) waitingPlayers.splice(waitingIndex, 1);
    const code = playerRooms.get(playerId);
    const room = code && rooms.get(code);
    const player = room && playerFor(room, playerId);
    if (playerSockets.get(playerId) === socket.id && player) {
      player.connected = false;
      room.log.push(`${player.name} اتصالش را از دست داد.`);
      broadcast(room);
      playerSockets.delete(playerId);
    }
    attackTimes.delete(playerId);
    io.emit('online:count', io.engine.clientsCount);
  });
});

resourceLoop = setInterval(() => {
  for (const room of rooms.values()) {
    if (room.status !== 'playing') continue;
    for (const player of room.players) {
      if (player.eliminated) continue;
      const owned = room.territories.filter((territory) => territory.ownerId === player.id);
      player.resources += owned.length;
      for (const territory of owned) territory.army = Math.min(30, territory.army + 1);
    }
    broadcast(room);
  }
}, 5000);

botLoop = setInterval(() => {
  for (const room of rooms.values()) {
    if (room.status !== 'playing') continue;
    const bot = room.players.find((player) => player.bot && !player.eliminated);
    if (!bot) continue;
    const candidates = [];
    for (const source of room.territories.filter((tile) => tile.ownerId === bot.id && tile.army >= 2)) {
      for (const target of room.territories.filter((tile) => tile.ownerId !== bot.id && adjacent(source, tile))) {
        const sent = Math.floor(source.army * 0.6);
        const difficulty = databaseSetting('botDifficulty', 'balanced');
        const canWin = sent > target.army;
        const score = canWin ? 100 + (target.ownerId ? 25 : 0) + source.army - target.army : difficulty === 'hard' ? -10 : -100;
        candidates.push({ source, target, score: score + Math.random() * 4 });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const move = candidates[0];
    if (!move || move.score < 0) continue;
    const result = playerFor(room, bot.id);
    if (result) resolveAttack(room, result, move.source, move.target);
  }
}, 7000);

botLoop = setInterval(() => {
  for (const room of rooms.values()) {
    if (room.status !== 'playing') continue;
    const bot = room.players.find((player) => player.bot && !player.eliminated);
    if (!bot) continue;
    const difficulty = databaseSetting('botDifficulty', 'balanced');
    const choices = [];
    for (const source of room.territories.filter((tile) => tile.ownerId === bot.id && tile.army >= 2)) {
      for (const target of room.territories.filter((tile) => tile.ownerId !== bot.id && adjacent(source, tile))) {
        const sent = Math.floor(source.army * 0.6);
        const canConquer = sent > target.army;
        const allowedTarget = difficulty !== 'easy' || target.ownerId === null;
        const score = canConquer && allowedTarget
          ? 100 + (target.ownerId ? 30 : 0) + source.army - target.army
          : difficulty === 'hard' && sent + 1 >= target.army ? 5 : -100;
        choices.push({ source, target, score: score + Math.random() * 5 });
      }
    }
    choices.sort((a, b) => b.score - a.score);
    if (choices[0] && choices[0].score >= 0) resolveAttack(room, bot, choices[0].source, choices[0].target);
  }
}, 7000);

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`OpenBattle app and game server listening on http://localhost:${port}`);
  console.log(`SQLite database: ${process.env.DATABASE_PATH || 'db/openbattle.sqlite'}`);
});

function shutdown() {
  clearInterval(resourceLoop);
  clearInterval(botLoop);
  for (const room of rooms.values()) saveGameRoom(room);
  io.close(() => {
    closeStore();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
