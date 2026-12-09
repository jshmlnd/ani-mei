import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoomId, expectedTime, needsSeek, shouldSend, GUARD_MS, createSync } from './together.js';

test('room id is 10 lowercase alphanumerics and random', () => {
  assert.match(makeRoomId(), /^[a-z0-9]{10}$/);
  assert.notEqual(makeRoomId(), makeRoomId());
});

test('expected time advances only while playing, scaled by rate', () => {
  assert.equal(expectedTime({ time: 10, playing: true, rate: 2, at: 0 }, 1000), 12);
  assert.equal(expectedTime({ time: 10, playing: false, rate: 1, at: 0 }, 5000), 10);
});

test('drift threshold is 1.5s', () => {
  const s = { time: 10, playing: false, rate: 1, at: 0 };
  assert.equal(needsSeek(11.4, s, 0), false);
  assert.equal(needsSeek(11.6, s, 0), true);
  assert.equal(needsSeek(8.4, s, 0), true);
});

test('echo guard blocks sends inside the window', () => {
  assert.equal(shouldSend(1000, 999), false);
  assert.equal(shouldSend(1000, 1000), true);
  assert.equal(GUARD_MS, 500);
});

// ---- createSync: the hook's decision logic, driven by a fake <video> ----

class FakeVideo extends EventTarget {
  paused = true; currentTime = 0; readyState = 4; playbackRate = 1; defaultPlaybackRate = 1;
  isConnected = true; playError = null;
  play() {
    if (this.playError) { const e = new Error('no'); e.name = this.playError; return Promise.reject(e); }
    this.paused = false; this.fire('play'); return Promise.resolve();
  }
  pause() { this.paused = true; this.fire('pause'); }
  fire(type) { this.dispatchEvent(new Event(type)); }
}
const EP = { animeId: 'ani-1', episode: 3, track: 'sub' };
const tick = () => new Promise((r) => setTimeout(r, 0));
function setup({ media = EP } = {}) {
  const clock = { t: 100000 };
  const sent = [];
  const blocked = [];
  const remote = [];
  const page = { media };
  const sync = createSync({
    send: (m) => sent.push(m),
    getMedia: () => page.media,
    onRemoteMedia: (m) => remote.push(m),
    onBlocked: (b) => blocked.push(b),
    now: () => clock.t,
  });
  const states = () => sent.filter((m) => m.type === 'state');
  return { clock, sent, states, blocked, remote, page, sync };
}
const roomMsg = (over = {}) => ({ type: 'state', ...EP, playing: true, time: 100, rate: 1, ...over });

test('autoplay-blocked tab catches up on tap instead of rewinding the room', async () => {
  const { clock, sync, states, blocked } = setup();
  const v = new FakeVideo();
  v.playError = 'NotAllowedError';
  sync.attach(v, EP);
  sync.receive(roomMsg());
  await tick();
  assert.deepEqual(blocked, [true]);
  clock.t += 10000; // the room plays on for 10s
  v.playError = null;
  v.play(); // user taps play
  await tick();
  assert.equal(states().length, 0, 'tap must not send the stale time');
  assert.ok(Math.abs(v.currentTime - 110) < 0.01);
  assert.deepEqual(blocked, [true, false]);
});

test('an aborted play is not shown as blocked', async () => {
  const { sync, blocked } = setup();
  const v = new FakeVideo();
  v.playError = 'AbortError';
  sync.attach(v, EP);
  sync.receive(roomMsg());
  await tick();
  assert.deepEqual(blocked, []);
});

test('joiner: player startup is not reported; catch-up waits for canplay', () => {
  const { sync, states } = setup();
  sync.receive({ type: 'hello', peers: 2, state: roomMsg({ playing: false, time: 50 }) });
  const v = new FakeVideo();
  v.readyState = 0;
  sync.attach(v, EP);
  v.play(); // VideoPlayer autoplays on MANIFEST_PARSED
  v.fire('seeked');
  assert.equal(states().length, 0);
  v.readyState = 4;
  v.fire('canplay');
  assert.equal(v.paused, true, 'paused room keeps the joiner paused');
  assert.equal(v.currentTime, 50);
  assert.equal(states().length, 0);
});

test('initiator: media change is announced, then its autoplay on first canplay', () => {
  const { sync, states, page } = setup({ media: { ...EP, episode: 2 } });
  sync.receive(roomMsg({ episode: 2 }));
  page.media = EP; // we moved to episode 3 ourselves
  const v = new FakeVideo();
  v.readyState = 0;
  sync.attach(v, EP);
  assert.deepEqual([states()[0].episode, states()[0].time, states()[0].playing], [3, 0, false]);
  v.play();
  v.readyState = 4;
  v.fire('canplay');
  assert.equal(states().at(-1).playing, true);
  assert.equal(states().length, 2);
});

test('peer buffering does not pause a player that is buffering itself', () => {
  const { sync } = setup();
  const v = new FakeVideo();
  sync.attach(v, EP);
  v.paused = false;
  v.readyState = 2;
  sync.receive({ type: 'buffering', on: true });
  assert.equal(v.paused, false);
  v.readyState = 4;
  sync.receive({ type: 'buffering', on: true });
  assert.equal(v.paused, true);
});

test('a slow seeked at the applied target is not echoed, a real seek is', () => {
  const { clock, sync, states } = setup();
  const v = new FakeVideo();
  sync.attach(v, EP);
  sync.receive(roomMsg({ playing: false, time: 300 }));
  assert.equal(v.currentTime, 300);
  clock.t += 3000; // HLS refetch: seeked lands long after the time guard
  v.fire('seeked');
  assert.equal(states().length, 0);
  v.currentTime = 20;
  v.fire('seeked');
  assert.equal(states().at(-1).time, 20);
});

test('remote speed survives a source reset via defaultPlaybackRate', () => {
  const { sync } = setup();
  const v = new FakeVideo();
  sync.attach(v, EP);
  sync.receive(roomMsg({ rate: 1.5 }));
  assert.equal(v.playbackRate, 1.5);
  assert.equal(v.defaultPlaybackRate, 1.5);
});

test('a removed player never reports, and reports carry its own media', () => {
  const { clock, sync, states, page } = setup();
  const v = new FakeVideo();
  sync.attach(v, EP);
  clock.t += 1000;
  page.media = { ...EP, episode: 4 }; // page already moved on
  v.paused = false;
  v.isConnected = false;
  v.pause();
  assert.equal(states().length, 0);
  v.isConnected = true;
  v.currentTime = 9;
  v.fire('seeked');
  assert.equal(states().at(-1).episode, 3);
});

test('resuming after a stall refreshes the room state', () => {
  const { clock, sync, states } = setup();
  const v = new FakeVideo();
  sync.attach(v, EP);
  clock.t += 1000;
  v.paused = false;
  v.currentTime = 42;
  v.fire('playing');
  assert.deepEqual(sent(states), { time: 42, playing: true });
  function sent(s) { const m = s().at(-1); return { time: m.time, playing: m.playing }; }
});

test('a player mounted before hello stays quiet until the room answers', () => {
  const { sync, states } = setup();
  const v = new FakeVideo();
  sync.attach(v, EP);
  assert.equal(states().length, 0);
  sync.receive({ type: 'hello', peers: 1, state: null });
  assert.equal(states().length, 1, 'empty room is seeded with our state');
});

test('timing uses the local receive clock and the server-reported age', () => {
  const { clock, sync } = setup();
  sync.receive({ type: 'hello', peers: 2, state: roomMsg({ time: 10, sentAt: 999999999 }), age: 2 });
  clock.t += 1000;
  const v = new FakeVideo();
  sync.attach(v, EP);
  v.fire('canplay');
  assert.ok(Math.abs(v.currentTime - 13) < 0.01, `got ${v.currentTime}`);
});

// ---- YouTube media: the room can carry a video the Animei player doesn't show ----
const YT = { v: 'aaaaaaaaaaa', list: null };

test('room on YouTube while this page is not: asks the page to switch', () => {
  const { sync, remote } = setup();
  sync.receive(roomMsg({ yt: YT }));
  assert.equal(remote.length, 1);
  assert.deepEqual(remote[0].yt, YT);
});

test('same YouTube video ignores Animei episode and track', () => {
  const page = { ...EP, episode: 9, track: 'dub', yt: YT };
  const { sync, remote } = setup({ media: page });
  const v = new FakeVideo();
  sync.receive(roomMsg({ yt: YT, time: 50, playing: false }));
  sync.attach(v, page);
  assert.equal(remote.length, 0);
  assert.equal(v.currentTime, 50);
});

test('a different video in the same playlist is a media change', () => {
  const list = 'PLwLSw1_eDZl10YPPR7qDsVf10wZfYnIMK';
  const { sync, remote } = setup({ media: { ...EP, yt: { v: 'aaaaaaaaaaa', list } } });
  sync.receive(roomMsg({ yt: { v: 'bbbbbbbbbbb', list } }));
  assert.equal(remote.length, 1);
});

test('room back on the Animei player while this page shows YouTube: asks the page to switch', () => {
  const { sync, remote } = setup({ media: { ...EP, yt: YT } });
  sync.receive(roomMsg());
  assert.equal(remote.length, 1);
});
