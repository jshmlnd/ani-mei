// Run: node --test together-server.test.js
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { attachTogether } from './together-server.js';

const server = createServer();
const wss = attachTogether(server);
await new Promise((r) => server.listen(0, r));
const url = (room) => `ws://localhost:${server.address().port}/together?room=${room}`;
const sockets = [];
after(() => { sockets.forEach((s) => s.terminate()); wss.close(); server.close(); });

// Buffer every message so none is missed between awaits.
function open(room) {
  const ws = new WebSocket(url(room));
  sockets.push(ws);
  ws.inbox = [];
  ws.waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    const i = ws.waiters.findIndex((w) => w.type === m.type);
    if (i >= 0) ws.waiters.splice(i, 1)[0].resolve(m); else ws.inbox.push(m);
  });
  return ws;
}
function nextOfType(ws, type) {
  const i = ws.inbox.findIndex((m) => m.type === type);
  if (i >= 0) return Promise.resolve(ws.inbox.splice(i, 1)[0]);
  return new Promise((resolve) => ws.waiters.push({ type, resolve }));
}
async function join(room) {
  const ws = open(room);
  return { ws, msg: await nextOfType(ws, 'hello') };
}
const closed = (ws) => new Promise((r) => (ws.readyState === WebSocket.CLOSED ? r() : ws.on('close', r)));
const state = (time) => ({ type: 'state', animeId: '1', episode: 2, track: 'sub', playing: true, time, rate: 1, sentAt: 1 });

test('first joiner gets empty hello', async () => {
  const { ws, msg } = await join('room00001');
  assert.deepEqual(msg, { type: 'hello', state: null, peers: 1 });
  ws.close(); await closed(ws);
});

test('state relays to peer and replays to late joiner', async () => {
  const a = await join('room00002');
  const b = await join('room00002');
  const s = state(10);
  a.ws.send(JSON.stringify(s));
  assert.deepEqual(await nextOfType(b.ws, 'state'), s);
  b.ws.close(); await closed(b.ws);
  const c = await join('room00002');
  assert.deepEqual(c.msg.state, s);
  a.ws.close(); c.ws.close();
});

test('hello reports how many seconds ago the room state was stored', async () => {
  const a = await join('room00008');
  a.ws.send(JSON.stringify(state(5)));
  await new Promise((r) => setTimeout(r, 300));
  const b = await join('room00008');
  assert.ok(b.msg.age >= 0.25 && b.msg.age < 2, `age ${b.msg.age}`);
  a.ws.close(); b.ws.close();
});

test('buffering relays but is not stored', async () => {
  const a = await join('room00003');
  const b = await join('room00003');
  a.ws.send(JSON.stringify({ type: 'buffering', on: true }));
  assert.deepEqual(await nextOfType(b.ws, 'buffering'), { type: 'buffering', on: true });
  const c = await join('room00003');
  assert.equal(c.msg.state, null);
  [a, b, c].forEach((x) => x.ws.close());
});

test('peers count broadcast on join and leave', async () => {
  const a = await join('room00004');
  await nextOfType(a.ws, 'peers'); // own join: 1
  const b = await join('room00004');
  assert.deepEqual(await nextOfType(a.ws, 'peers'), { type: 'peers', peers: 2 });
  b.ws.close();
  assert.deepEqual(await nextOfType(a.ws, 'peers'), { type: 'peers', peers: 1 });
  a.ws.close();
});

test('bad room id closes 1008', async () => {
  const ws = open('BAD!');
  const code = await new Promise((r) => ws.on('close', r));
  assert.equal(code, 1008);
});

test('garbage and unknown types are dropped, server survives', async () => {
  const a = await join('room00005');
  const b = await join('room00005');
  a.ws.send('not json');
  a.ws.send(JSON.stringify({ type: 'evil', x: 1 }));
  a.ws.send(JSON.stringify({ type: 'ping' }));
  a.ws.send(JSON.stringify(state(42)));
  assert.equal((await nextOfType(b.ws, 'state')).time, 42);
  assert.equal(b.ws.inbox.some((m) => m.type === 'evil' || m.type === 'ping'), false);
  a.ws.close(); b.ws.close();
});

test('oversized frame closes only that socket', async () => {
  const a = await join('room00006');
  const b = await join('room00006');
  a.ws.send('x'.repeat(2048));
  await closed(a.ws);
  b.ws.send(JSON.stringify(state(7)));
  const c = await join('room00006');
  assert.equal(c.msg.state.time, 7);
  b.ws.close(); c.ws.close();
});

test('room deleted when last client leaves', async () => {
  const a = await join('room00007');
  const b = await join('room00007');
  a.ws.close(); b.ws.close();
  await Promise.all([closed(a.ws), closed(b.ws)]);
  await new Promise((r) => setTimeout(r, 50)); // let the server see both closes
  assert.equal(wss.rooms.has('room00007'), false);
});
