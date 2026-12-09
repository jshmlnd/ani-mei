import test from 'node:test';
import assert from 'node:assert/strict';
import { createYouTubeVideo } from './youtubeVideo.js';

class FakePlayer {
  time = 0; rate = 1; calls = [];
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

test('player states become play, pause, waiting and playing events', () => {
  const { video, events } = setup();
  video.handleReady();
  video.handleState(2);
  video.handleState(1);
  video.handleState(2);
  video.handleState(3);
  video.handleState(1);
  assert.deepEqual(events.filter((e) => e !== 'canplay'), ['pause', 'play', 'pause', 'waiting', 'playing']);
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
