import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { io } from 'socket.io-client';

let serverProcess;
let serverUrl;
let sockets = [];
let databaseDirectory;
let serverPort;

function startServer() {
  serverProcess = spawn(process.execPath, ['server/server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: String(serverPort), WEB_ORIGIN: serverUrl, DATABASE_PATH: join(databaseDirectory, 'test.sqlite'), ADMIN_USERNAME: 'test-admin', ADMIN_PASSWORD: 'test-password-long-1', ADMIN_SESSION_SECRET: 'test-session-secret-long-random-value' },
    stdio: 'ignore',
  });
  return waitForServer();
}

async function stopServer() {
  if (!serverProcess || serverProcess.exitCode !== null) return;
  const exited = once(serverProcess, 'exit');
  serverProcess.kill('SIGTERM');
  await exited;
}

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  return address.port;
}

function receive(socket, event, predicate = () => true, timeout = 7000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeout);
    function listener(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(payload);
    }
    socket.on(event, listener);
  });
}

async function waitForServer() {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) throw new Error('Game server exited before becoming ready.');
    try {
      const response = await fetch(`${serverUrl}/health`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Game server did not become ready.');
}

before(async () => {
  serverPort = await freePort();
  databaseDirectory = mkdtempSync(join(tmpdir(), 'openbattle-test-'));
  serverUrl = `http://127.0.0.1:${serverPort}`;
  await startServer();
});

after(async () => {
  for (const socket of sockets) socket.disconnect();
  await stopServer();
  rmSync(databaseDirectory, { recursive: true, force: true });
});

test('pairs two players and enforces server-side attack and capture rules', async () => {
  const first = io(serverUrl);
  const second = io(serverUrl);
  sockets.push(first, second);
  await Promise.all([receive(first, 'connect'), receive(second, 'connect')]);

  const waiting = receive(first, 'matchmaking:waiting');
  first.emit('matchmaking:join', { name: 'فرمانده یک' });
  await waiting;

  const firstPlaying = receive(first, 'game:state', (state) => state.status === 'playing');
  const secondPlaying = receive(second, 'game:state', (state) => state.status === 'playing');
  second.emit('matchmaking:join', { name: 'فرمانده دو' });
  const [state, rivalState] = await Promise.all([firstPlaying, secondPlaying]);

  assert.equal(state.players.length, 2);
  assert.equal(state.roomId, rivalState.roomId);
  const firstPlayer = state.players.find((player) => player.name === 'فرمانده یک');
  assert.ok(firstPlayer);
  const home = state.territories.find((territory) => territory.ownerId === firstPlayer.id);
  assert.ok(home);

  const invalid = receive(first, 'server:error', (message) => message.includes('همسایه'));
  first.emit('game:attack', { fromId: home.id, toId: '6-4' });
  await invalid;

  await new Promise((resolve) => setTimeout(resolve, 550));
  const target = state.territories.find((territory) => territory.id === '1-2');
  assert.ok(target);
  const captured = receive(second, 'game:state', (next) => next.territories.some((territory) => territory.id === target.id && territory.ownerId === firstPlayer.id));
  first.emit('game:attack', { fromId: home.id, toId: target.id });
  const result = await captured;
  assert.equal(result.territories.find((territory) => territory.id === target.id).ownerId, firstPlayer.id);
});

test('creates a six-character private room and admits a second player', async () => {
  const host = io(serverUrl);
  const guest = io(serverUrl);
  sockets.push(host, guest);
  await Promise.all([receive(host, 'connect'), receive(guest, 'connect')]);

  const codeReady = receive(host, 'room:created');
  const hostWaiting = receive(host, 'game:state', (state) => state.status === 'waiting');
  host.emit('room:create', { name: 'میزبان' });
  const code = await codeReady;
  await hostWaiting;
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);

  const hostPlaying = receive(host, 'game:state', (state) => state.status === 'playing');
  const guestPlaying = receive(guest, 'game:state', (state) => state.status === 'playing');
  guest.emit('room:join', { name: 'همراه', roomCode: code });
  const [state, guestState] = await Promise.all([hostPlaying, guestPlaying]);
  assert.equal(state.roomId, code);
  assert.equal(state.roomId, guestState.roomId);
  assert.equal(state.players.length, 2);
});

test('allows a queued player to cancel and immediately requeue', async () => {
  const player = io(serverUrl);
  sockets.push(player);
  await receive(player, 'connect');

  const firstWait = receive(player, 'matchmaking:waiting');
  player.emit('matchmaking:join', { name: 'فرمانده صف' });
  await firstWait;
  const cancelled = receive(player, 'matchmaking:cancelled');
  player.emit('matchmaking:cancel');
  await cancelled;

  const secondWait = receive(player, 'matchmaking:waiting');
  player.emit('matchmaking:join', { name: 'فرمانده صف' });
  await secondWait;
  const finalCancel = receive(player, 'matchmaking:cancelled');
  player.emit('matchmaking:cancel');
  await finalCancel;
});

test('starts an authoritative bot match for solo players', async () => {
  const playerKey = '80ff1f15-df60-4df3-9994-54f31ff41d59';
  const player = io(serverUrl, { auth: { playerKey, playerName: 'فرمانده تنها' } });
  sockets.push(player);
  await receive(player, 'connect');
  const playing = receive(player, 'game:state', (state) => state.status === 'playing');
  player.emit('bot:start', { name: 'فرمانده تنها' });
  const state = await playing;
  assert.equal(state.players.length, 2);
  assert.ok(state.players.some((entry) => entry.bot && entry.name === 'نگهبان مرز'));
  assert.ok(state.territories.some((territory) => territory.ownerId === playerKey));
});

test('authenticates an administrator before showing persistent controls', async () => {
  const unauthorized = await fetch(`${serverUrl}/api/admin/overview`);
  assert.equal(unauthorized.status, 401);
  const login = await fetch(`${serverUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'test-admin', password: 'test-password-long-1' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie?.startsWith('openbattle_admin='));
  const overview = await fetch(`${serverUrl}/api/admin/overview`, { headers: { cookie } });
  assert.equal(overview.status, 200);
  const state = await overview.json();
  assert.ok(state.rooms >= 1);
  const update = await fetch(`${serverUrl}/api/admin/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ botDifficulty: 'hard', maintenance: false, matchmakingEnabled: true, announcement: 'آماده‌باش' }),
  });
  assert.equal(update.status, 200);
});

test('persists a game across a server restart and reconnects the saved player', async () => {
  const playerKey = '40631af4-7349-4cd0-9917-2aa01392b131';
  const firstConnection = io(serverUrl, { auth: { playerKey, playerName: 'فرمانده پایدار' }, reconnection: false });
  sockets.push(firstConnection);
  await receive(firstConnection, 'connect');
  const playing = receive(firstConnection, 'game:state', (state) => state.status === 'playing');
  firstConnection.emit('bot:start', { name: 'فرمانده پایدار' });
  const original = await playing;
  firstConnection.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 100));
  sockets = sockets.filter((socket) => socket !== firstConnection);
  for (const socket of sockets) socket.disconnect();
  sockets = [];
  await new Promise((resolve) => setTimeout(resolve, 100));
  await stopServer();
  await startServer();

  const reconnect = io(serverUrl, { auth: { playerKey, playerName: 'فرمانده پایدار' }, reconnection: false });
  sockets.push(reconnect);
  await receive(reconnect, 'connect');
  const restored = await receive(reconnect, 'game:state', (state) => state.roomId === original.roomId && state.status === 'playing');
  assert.ok(restored.territories.some((territory) => territory.ownerId === playerKey));
  assert.equal(restored.players.find((entry) => entry.id === playerKey)?.connected, true);
});
