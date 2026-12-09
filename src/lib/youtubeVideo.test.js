import test from 'node:test';
import assert from 'node:assert/strict';
import { createYouTubeVideo } from './youtubeVideo.js';

class FakePlayer {
  time = 0; rate = 1; calls = []; videoId = 'aaaaaaaaaaa';
  getVideoData() { return { video_id: this.videoId }; }
  getCurrentTime() { return this.time; }
  seekTo(t, allow) { this.calls.push(['seekTo', t, allow]); this.time = t; }
  getPlaybackRate() { return this.rate; }
  setPlaybackRate(r) { this.calls.push(['setPlaybackRate', r]); this.rate = r; }
  playVideo() { this.calls.push(['playVideo']); }
  pauseVideo() { this.calls.push(['pauseVideo']); }
  destroy() { this.calls.push(['destroy']); }
}

function setup(opts = {}) {
  const clock = { t: 0 };
  const player = new FakePlayer();
  const video = createYouTubeVideo(player, { now: () => clock.t, timeoutMs: 20, ...opts });
  const events = [];
  ['play', 'pause', 'waiting', 'playing', 'canplay', 'ratechange', 'seeked']
    .forEach((t) => video.addEventListener(t, () => events.push(t)));
  return { clock, player, video, events };
}

test('normal playback progress is not a seek, a scrub is', () => {
  const { clock, player, video, events } = setup();
  video.handleReady();
  video.handleState(1);
  video.tick();
  for (let i = 0; i < 5; i++) { clock.t += 500; player.time += 0.5; video.tick(); }
  assert.equal(events.filter((e) => e === 'seeked').length, 0);
  clock.t += 500; player.time += 30.5; video.tick();
  assert.equal(events.filter((e) => e === 'seeked').length, 1);
});

test('a jump while paused is a seek', () => {
  const { clock, player, video, events } = setup();
  video.handleReady();
  video.handleState(2);
  video.tick();
  clock.t += 500; player.time = 5; video.tick();
  assert.equal(events.filter((e) => e === 'seeked').length, 1);
});

test('player states become play, pause and playing events (a start from pause also says play)', () => {
  const { video, events } = setup();
  video.handleReady();
  video.handleState(2);
  video.handleState(1);
  video.handleState(2);
  video.handleState(3);
  video.handleState(1);
  assert.deepEqual(events.filter((e) => e !== 'canplay'), ['pause', 'play', 'pause', 'play', 'playing']);
});

test('readyState follows ready and buffering', () => {
  const { video } = setup();
  assert.equal(video.readyState, 1);
  video.handleReady();
  video.handleState(2);
  assert.equal(video.readyState, 4);
  video.handleState(3);
  assert.equal(video.readyState, 1);
  video.handleState(1);
  assert.equal(video.readyState, 4);
});

test('paused is true except while playing', () => {
  const { video } = setup();
  video.handleReady();
  assert.equal(video.paused, true);
  video.handleState(1);
  assert.equal(video.paused, false);
  video.handleState(2);
  assert.equal(video.paused, true);
});

test('canplay fires once the player first settles', () => {
  const { video, events } = setup();
  video.handleReady();
  video.handleState(5);
  assert.equal(events.filter((e) => e === 'canplay').length, 1);
});

test('play() rejects with NotAllowedError when nothing starts, resolves when it does', async () => {
  const a = setup();
  a.video.handleReady();
  await assert.rejects(a.video.play(), (e) => e.name === 'NotAllowedError');
  assert.deepEqual(a.player.calls.at(-1), ['playVideo']);
  const b = setup();
  b.video.handleReady();
  const p = b.video.play();
  b.video.handleState(1);
  await p;
});

test('setting time and rate drives the player; handleRate announces ratechange', () => {
  const { player, video, events } = setup();
  video.currentTime = 50;
  assert.deepEqual(player.calls.at(-1), ['seekTo', 50, true]);
  video.playbackRate = 1.5;
  assert.deepEqual(player.calls.at(-1), ['setPlaybackRate', 1.5]);
  video.defaultPlaybackRate = 2; // accepted and ignored
  assert.equal(player.rate, 1.5);
  video.handleRate();
  assert.deepEqual(events, ['ratechange']);
});

test('destroy stops everything', () => {
  const { clock, player, video, events } = setup();
  video.handleReady();
  video.handleState(2);
  assert.equal(video.isConnected, true);
  video.destroy();
  assert.equal(video.isConnected, false);
  clock.t += 500; player.time = 99; video.tick();
  assert.equal(events.filter((e) => e === 'seeked').length, 0);
  assert.deepEqual(player.calls.at(-1), ['destroy']);
});

test('createSync drives the wrapper: remote play seeks and plays; a refused start shows the catch-up prompt', async () => {
  const { createSync } = await import('./together.js');
  const media = { animeId: 'a', episode: 1, track: 'sub', yt: { v: 'aaaaaaaaaaa', list: null } };
  const blocked = [];
  const sync = createSync({ send() {}, getMedia: () => media, onRemoteMedia() {}, onBlocked: (b) => blocked.push(b) });
  const { player, video } = setup();
  video.handleReady();
  video.handleState(2);
  sync.attach(video, media);
  sync.receive({ type: 'state', ...media, playing: true, time: 120, rate: 1.5 });
  assert.deepEqual(player.calls.filter((c) => c[0] !== 'destroy').map((c) => c[0]), ['setPlaybackRate', 'seekTo', 'playVideo']);
  await new Promise((r) => setTimeout(r, 40)); // the fake player never starts
  assert.deepEqual(blocked, [true]);
});

test('canplay fires again after every buffering stall, not once per player', () => {
  const { video, events } = setup();
  video.handleReady();
  video.handleState(2);
  video.handleState(3);
  video.handleState(1);
  video.handleState(3);
  video.handleState(1);
  assert.equal(events.filter((e) => e === 'canplay').length, 3);
});

test('a cued video counts as ready', () => {
  const { video } = setup();
  video.handleReady();
  video.handleState(5);
  assert.equal(video.readyState, 4);
});

test('waiting fires only when buffering interrupts playback', () => {
  const { video, events } = setup();
  video.handleReady();
  video.handleState(2);
  video.handleState(3); // starting or seeking from pause: not a stall
  assert.equal(events.includes('waiting'), false);
  video.handleState(1);
  video.handleState(3); // stalled mid-playback
  assert.equal(events.filter((e) => e === 'waiting').length, 1);
});

test('time that real playback explains is not a seek across a play-to-pause tick', () => {
  const { clock, player, video, events } = setup();
  video.handleReady();
  video.handleState(1);
  video.tick();
  clock.t += 500; player.time += 0.5;
  video.handleState(2); // paused between ticks, 0.5s of playback happened
  video.tick();
  assert.equal(events.filter((e) => e === 'seeked').length, 0);
});

test('play() rejects when the player falls back to unstarted or cued, and keeps waiting through buffering', async () => {
  const a = setup({ timeoutMs: 1000 });
  a.video.handleReady();
  const pa = a.video.play();
  a.video.handleState(3);
  a.video.handleState(-1); // a blocked autoplay bounces back
  await assert.rejects(pa, (e) => e.name === 'NotAllowedError');
  const b = setup({ timeoutMs: 1000 });
  b.video.handleReady();
  const pb = b.video.play();
  b.video.handleState(3);
  b.video.handleState(1);
  await pb;
});

test('a playlist advance is reported once, silences the old player, and sends no stale state', () => {
  const changes = [];
  const { clock, player, video, events } = setup({ videoId: 'aaaaaaaaaaa', getVideoId: () => player.videoId, onVideoChange: (id) => changes.push(id) });
  video.handleReady();
  video.handleState(1);
  video.tick();
  events.length = 0; // from here on, nothing may be reported
  player.videoId = 'bbbbbbbbbbb';
  player.time = 0; clock.t += 500;
  video.tick(); // the poll can see the new video before any state event
  video.handleState(1);
  assert.deepEqual(changes, ['bbbbbbbbbbb']);
  assert.equal(video.isConnected, false);
  assert.equal(events.filter((e) => ['seeked', 'play', 'playing'].includes(e)).length, 0);
});

test('a playlist-only start reports the first video it lands on', () => {
  const changes = [];
  const { player, video } = setup({ videoId: null, getVideoId: () => player.videoId, onVideoChange: (id) => changes.push(id) });
  video.handleReady();
  video.handleState(1);
  assert.deepEqual(changes, ['aaaaaaaaaaa']);
});

test('createSync: an update that lands during buffering does not mute the tab afterwards', async () => {
  const { createSync } = await import('./together.js');
  const media = { animeId: 'a', episode: 1, track: 'sub', yt: { v: 'aaaaaaaaaaa', list: null } };
  const sent = [];
  const clock = { t: 100000 };
  const sync = createSync({ send: (m) => sent.push(m), getMedia: () => media, onRemoteMedia() {}, onBlocked() {}, now: () => clock.t });
  const { player, video } = setup({ now: () => clock.t });
  video.handleReady();
  video.handleState(2);
  sync.attach(video, media);
  sync.receive({ type: 'state', ...media, playing: false, time: 300, rate: 1 });
  video.handleState(3); // the seek buffers
  clock.t += 3000;
  sync.receive({ type: 'state', ...media, playing: false, time: 300, rate: 1 }); // arrives mid-buffer
  video.handleState(2); // buffering ends
  clock.t += 3000; // past the echo guard
  sent.length = 0;
  player.time = 40;
  video.handleState(1); // the user presses play
  assert.ok(sent.some((m) => m.type === 'state' && m.playing), 'play must be reported');
});

test('createSync: tapping play after a blocked autoplay catches up and clears the hint', async () => {
  const { createSync } = await import('./together.js');
  const media = { animeId: 'a', episode: 1, track: 'sub', yt: { v: 'aaaaaaaaaaa', list: null } };
  const sent = [];
  const blocked = [];
  const clock = { t: 100000 };
  const sync = createSync({ send: (m) => sent.push(m), getMedia: () => media, onRemoteMedia() {}, onBlocked: (b) => blocked.push(b), now: () => clock.t });
  const { player, video } = setup({ now: () => clock.t, timeoutMs: 10 });
  video.handleReady();
  video.handleState(5);
  sync.attach(video, media);
  sync.receive({ type: 'state', ...media, playing: true, time: 100, rate: 1 });
  await new Promise((r) => setTimeout(r, 30)); // nothing starts: blocked
  assert.deepEqual(blocked, [true]);
  clock.t += 30000;
  sent.length = 0;
  video.handleState(3);
  video.handleState(1); // the user taps play inside the iframe
  assert.deepEqual(blocked, [true, false]);
  assert.equal(sent.filter((m) => m.type === 'state').length, 0, 'must not send the stale position');
  assert.ok(player.calls.some((c) => c[0] === 'seekTo' && Math.abs(c[1] - 130) < 0.5), 'catches up to the room');
});
