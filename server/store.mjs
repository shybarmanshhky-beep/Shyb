import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const configuredPath = process.env.DATABASE_PATH || 'db/openbattle.sqlite';
const databasePath = configuredPath === ':memory:' ? ':memory:' : resolve(configuredPath);
if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

export const db = new DatabaseSync(databasePath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS game_rooms (
    code TEXT PRIMARY KEY,
    is_private INTEGER NOT NULL,
    status TEXT NOT NULL,
    state_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS game_rooms_status_idx ON game_rooms(status, updated_at);
  CREATE TABLE IF NOT EXISTS admins (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login TEXT
  );
  CREATE TABLE IF NOT EXISTS guest_players (
    player_key TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    is_banned INTEGER NOT NULL DEFAULT 0 CHECK (is_banned IN (0,1))
  );
  CREATE INDEX IF NOT EXISTS guest_players_seen_idx ON guest_players(last_seen DESC);
  CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS admin_sessions_expiration_idx ON admin_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS admin_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS admin_audit (
    id INTEGER PRIMARY KEY,
    admin_username TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL,
    ip TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

const saveStatement = db.prepare(`INSERT INTO game_rooms(code,is_private,status,state_json,updated_at)
  VALUES(?,?,?,?,CURRENT_TIMESTAMP)
  ON CONFLICT(code) DO UPDATE SET is_private=excluded.is_private,
  status=excluded.status,state_json=excluded.state_json,updated_at=CURRENT_TIMESTAMP`);

export function saveGameRoom(room) {
  const state = {
    roomId: room.code,
    status: room.status,
    players: room.players,
    territories: room.territories,
    startedAt: room.startedAt,
    winnerId: room.winnerId,
    log: room.log,
  };
  saveStatement.run(room.code, room.private ? 1 : 0, room.status, JSON.stringify(state));
}

export function loadGameRooms() {
  return db.prepare('SELECT code,is_private,state_json FROM game_rooms ORDER BY created_at').all().flatMap((row) => {
    try {
      const saved = JSON.parse(row.state_json);
      return [{
        code: row.code,
        private: Boolean(row.is_private),
        status: saved.status,
        players: saved.players.map((player) => ({ ...player, connected: false })),
        territories: saved.territories,
        startedAt: saved.startedAt,
        winnerId: saved.winnerId,
        log: saved.log || [],
      }];
    } catch (error) {
      console.error(`Could not restore saved match ${row.code}:`, error);
      return [];
    }
  });
}

export function closeStore() {
  db.close();
}

export function registerGuestPlayer(playerKey, username) {
  db.prepare(`INSERT INTO guest_players(player_key,username,last_seen) VALUES(?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(player_key) DO UPDATE SET username=excluded.username,last_seen=CURRENT_TIMESTAMP`)
    .run(playerKey, username);
}

export function isGuestBanned(playerKey) {
  return Boolean(db.prepare('SELECT is_banned FROM guest_players WHERE player_key=?').get(playerKey)?.is_banned);
}

export function recordMatchResult(room) {
  for (const player of room.players) {
    if (player.bot) continue;
    const result = player.id === room.winnerId ? 'wins' : 'losses';
    db.prepare(`UPDATE guest_players SET ${result}=${result}+1 WHERE player_key=?`).run(player.id);
  }
}
