import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoomId, expectedTime, needsSeek, shouldSend, GUARD_MS } from './together.js';

test('room id is 10 lowercase alphanumerics and random', () => {
  assert.match(makeRoomId(), /^[a-z0-9]{10}$/);
  assert.notEqual(makeRoomId(), makeRoomId());
});

test('expected time advances only while playing, scaled by rate', () => {
  assert.equal(expectedTime({ time: 10, playing: true, rate: 2, sentAt: 0 }, 1000), 12);
  assert.equal(expectedTime({ time: 10, playing: false, rate: 1, sentAt: 0 }, 5000), 10);
});

test('drift threshold is 1.5s', () => {
  const s = { time: 10, playing: false, rate: 1, sentAt: 0 };
  assert.equal(needsSeek(11.4, s, 0), false);
  assert.equal(needsSeek(11.6, s, 0), true);
  assert.equal(needsSeek(8.4, s, 0), true);
});

test('echo guard blocks sends inside the window', () => {
  assert.equal(shouldSend(1000, 999), false);
  assert.equal(shouldSend(1000, 1000), true);
  assert.equal(GUARD_MS, 500);
});
