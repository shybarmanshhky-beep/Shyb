import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';

const SESSION_DURATION = 12 * 60 * 60 * 1000;
const passwordKey = (password, salt) => new Promise((resolve, reject) => {
  scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key));
});
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export async function initializeAdmin(db) {
  const username = (process.env.ADMIN_USERNAME || '').trim().slice(0, 40);
  const password = process.env.ADMIN_PASSWORD || '';
  if (!username || password.length < 12) return;
  if (db.prepare('SELECT id FROM admins WHERE username=?').get(username)) return;
  const salt = randomBytes(16).toString('hex');
  const hash = await passwordKey(password, salt);
  db.prepare('INSERT INTO admins(id,username,password_salt,password_hash) VALUES(?,?,?,?)')
    .run(randomUUID(), username, salt, hash.toString('hex'));
  console.info(`Initial admin account created: ${username}`);
}

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  response.end(JSON.stringify(body));
}

async function bodyOf(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) throw new Error('Request too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function cookies(request) {
  const output = {};
  for (const part of (request.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0) output[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return output;
}

function authenticate(request, db, secret) {
  const value = cookies(request).openbattle_admin;
  if (!value) return null;
  const [nonce, expiresString, signature, extra] = value.split('.');
  if (!nonce || !expiresString || !signature || extra || !/^\d+$/.test(expiresString)) return null;
  const expires = Number(expiresString);
  if (expires <= Date.now() || expires > Date.now() + SESSION_DURATION + 60_000) return null;
  const expected = createHmac('sha256', secret).update(`${nonce}.${expires}`).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const session = db.prepare(`SELECT admins.id,admins.username FROM admin_sessions
    JOIN admins ON admins.id=admin_sessions.admin_id WHERE token_hash=? AND expires_at>?`)
    .get(hashToken(value), Date.now());
  return session ? { ...session, token: value } : null;
}

function writeAudit(db, username, action, details = {}) {
  db.prepare('INSERT INTO admin_audit(admin_username,action,details) VALUES(?,?,?)')
    .run(username, action, JSON.stringify(details));
}

export async function handleAdminRequest(request, response, { db, rooms, io, secret }) {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  const route = url.pathname;
  if (!route.startsWith('/api/admin/')) return false;

  if (route === '/api/admin/login' && request.method === 'POST') {
    let input;
    try { input = await bodyOf(request); } catch { send(response, 400, { error: 'فرم ورود معتبر نیست.' }); return true; }
    const username = typeof input.username === 'string' ? input.username.trim().slice(0, 40) : '';
    const password = typeof input.password === 'string' ? input.password.slice(0, 256) : '';
    const ip = request.socket.remoteAddress || 'unknown';
    db.prepare('DELETE FROM login_attempts WHERE created_at<?').run(Date.now() - 15 * 60_000);
    const attempts = Number(db.prepare(`SELECT count(*) AS count FROM login_attempts
      WHERE (username=? OR ip=?) AND created_at>?`).get(username, ip, Date.now() - 15 * 60_000).count);
    if (attempts >= 8) {
      send(response, 429, { error: 'تلاش‌های ورود زیاد است؛ ۱۵ دقیقهٔ دیگر دوباره تلاش کن.' });
      return true;
    }
    const admin = db.prepare('SELECT id,username,password_salt,password_hash FROM admins WHERE username=?').get(username);
    const result = await passwordKey(password, admin?.password_salt || '00000000000000000000000000000000');
    const expected = Buffer.from(admin?.password_hash || randomBytes(64).toString('hex'), 'hex');
    if (!admin || !timingSafeEqual(result, expected)) {
      db.prepare('INSERT INTO login_attempts(username,ip,created_at) VALUES(?,?,?)').run(username || 'unknown', ip, Date.now());
      send(response, 401, { error: 'نام کاربری یا گذرواژه درست نیست.' });
      return true;
    }
    db.prepare('DELETE FROM login_attempts WHERE username=? AND ip=?').run(username, ip);
    db.prepare('UPDATE admins SET last_login=CURRENT_TIMESTAMP WHERE id=?').run(admin.id);
    const nonce = randomBytes(32).toString('base64url');
    const expires = Date.now() + SESSION_DURATION;
    const signature = createHmac('sha256', secret).update(`${nonce}.${expires}`).digest('base64url');
    const token = `${nonce}.${expires}.${signature}`;
    db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,expires_at,created_at) VALUES(?,?,?,?)')
      .run(hashToken(token), admin.id, expires, Date.now());
    writeAudit(db, username, 'login');
    const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
    send(response, 200, { username }, { 'set-cookie': `openbattle_admin=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
    return true;
  }

  const admin = authenticate(request, db, secret);
  if (route === '/api/admin/logout' && request.method === 'POST') {
    if (admin) {
      db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(hashToken(admin.token));
      writeAudit(db, admin.username, 'logout');
    }
    send(response, 200, { ok: true }, { 'set-cookie': 'openbattle_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    return true;
  }
  if (route === '/api/admin/me' && request.method === 'GET' && !admin) {
    send(response, 200, { username: null });
    return true;
  }
  if (!admin) {
    send(response, 401, { error: 'برای دسترسی به این بخش ابتدا وارد شو.' });
    return true;
  }

  if (route === '/api/admin/me' && request.method === 'GET') {
    send(response, 200, { username: admin.username });
    return true;
  }
  if (route === '/api/admin/overview' && request.method === 'GET') {
    const counts = Object.fromEntries(db.prepare('SELECT status,count(*) AS count FROM game_rooms GROUP BY status')
      .all().map((row) => [row.status, Number(row.count)]));
    send(response, 200, {
      online: io.engine.clientsCount,
      registeredGuests: Number(db.prepare('SELECT count(*) AS count FROM guest_players').get().count),
      bannedGuests: Number(db.prepare('SELECT count(*) AS count FROM guest_players WHERE is_banned=1').get().count),
      rooms: rooms.size,
      activeRooms: counts.playing || 0,
      finishedRooms: counts.finished || 0,
      settings: currentSettings(db),
    });
    return true;
  }
  if (route === '/api/admin/players' && request.method === 'GET') {
    const players = db.prepare(`SELECT player_key AS id,username,wins,losses,is_banned AS banned,last_seen
      FROM guest_players ORDER BY last_seen DESC LIMIT 100`).all();
    send(response, 200, { players });
    return true;
  }
  if (route === '/api/admin/player-ban' && request.method === 'POST') {
    let input;
    try { input = await bodyOf(request); } catch { send(response, 400, { error: 'درخواست معتبر نیست.' }); return true; }
    if (typeof input.playerId !== 'string' || typeof input.banned !== 'boolean') {
      send(response, 400, { error: 'فرمان مدیریت بازیکن معتبر نیست.' });
      return true;
    }
    const result = db.prepare('UPDATE guest_players SET is_banned=? WHERE player_key=?').run(input.banned ? 1 : 0, input.playerId);
    if (!result.changes) {
      send(response, 404, { error: 'بازیکن پیدا نشد.' });
      return true;
    }
    if (input.banned) {
      for (const [socketId, socket] of io.sockets.sockets) {
        if (socket.data.playerId === input.playerId) socket.disconnect(true);
      }
    }
    writeAudit(db, admin.username, input.banned ? 'player.ban' : 'player.unban', { playerId: input.playerId });
    send(response, 200, { ok: true });
    return true;
  }
  if (route === '/api/admin/matches' && request.method === 'GET') {
    send(response, 200, { matches: [...rooms.values()].map((room) => ({
      roomId: room.code, privacy: room.private ? 'private' : 'public', status: room.status,
      players: room.players.map((player) => ({ name: player.name, bot: Boolean(player.bot), connected: player.connected })),
      territories: room.territories.length, startedAt: room.startedAt,
      winner: room.players.find((player) => player.id === room.winnerId)?.name || null,
    })).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).slice(0, 100) });
    return true;
  }
  if (route === '/api/admin/settings' && request.method === 'GET') {
    send(response, 200, currentSettings(db));
    return true;
  }
  if (route === '/api/admin/settings' && request.method === 'PUT') {
    let input;
    try { input = await bodyOf(request); } catch { send(response, 400, { error: 'تنظیمات معتبر نیست.' }); return true; }
    const current = currentSettings(db);
    const next = {
      botDifficulty: ['easy', 'balanced', 'hard'].includes(input.botDifficulty) ? input.botDifficulty : current.botDifficulty,
      maintenance: typeof input.maintenance === 'boolean' ? input.maintenance : current.maintenance,
      matchmakingEnabled: typeof input.matchmakingEnabled === 'boolean' ? input.matchmakingEnabled : current.matchmakingEnabled,
      announcement: typeof input.announcement === 'string' ? input.announcement.trim().slice(0, 240) : current.announcement,
    };
    for (const [key, value] of Object.entries(next)) {
      db.prepare(`INSERT INTO admin_settings(key,value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`)
        .run(key, JSON.stringify(value));
    }
    io.emit('game:announcement', next.announcement);
    writeAudit(db, admin.username, 'settings.update', next);
    send(response, 200, next);
    return true;
  }
  if (route === '/api/admin/end-match' && request.method === 'POST') {
    let input;
    try { input = await bodyOf(request); } catch { send(response, 400, { error: 'درخواست معتبر نیست.' }); return true; }
    const room = typeof input.roomId === 'string' ? rooms.get(input.roomId) : null;
    if (!room || !['playing', 'waiting'].includes(room.status)) {
      send(response, 404, { error: 'مسابقهٔ فعالی با این کد پیدا نشد.' });
      return true;
    }
    room.status = 'finished';
    room.log.push('مسابقه توسط مدیر متوقف شد.');
    persistRoom(db, room);
    io.to(room.code).emit('game:finished', null);
    io.to(room.code).emit('game:state', room);
    writeAudit(db, admin.username, 'match.end', { roomId: room.code });
    send(response, 200, { ok: true });
    return true;
  }
  if (route === '/api/admin/audit' && request.method === 'GET') {
    send(response, 200, { entries: db.prepare(`SELECT admin_username,action,details,created_at
      FROM admin_audit ORDER BY id DESC LIMIT 50`).all() });
    return true;
  }
  send(response, 404, { error: 'مسیر مدیریتی پیدا نشد.' });
  return true;
}

function currentSettings(db) {
  const get = (key, fallback) => {
    const row = db.prepare('SELECT value FROM admin_settings WHERE key=?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  };
  return {
    botDifficulty: get('botDifficulty', 'balanced'),
    maintenance: get('maintenance', false),
    matchmakingEnabled: get('matchmakingEnabled', true),
    announcement: get('announcement', ''),
  };
}

function persistRoom(db, room) {
  db.prepare(`INSERT INTO game_rooms(code,is_private,status,state_json,updated_at)
    VALUES(?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(code) DO UPDATE SET is_private=excluded.is_private,
    status=excluded.status,state_json=excluded.state_json,updated_at=CURRENT_TIMESTAMP`)
    .run(room.code, room.private ? 1 : 0, room.status, JSON.stringify(room));
}
