// Makes a YouTube IFrame player look like the <video> element createSync drives,
// so watch-together syncs a YouTube video with the same code as an Animei stream.
// The IFrame API has no `seeked` event and reports time only by polling, so
// seeks are detected in tick(). States: -1 unstarted, 0 ended, 1 playing,
// 2 paused, 3 buffering, 5 cued.

const SEEK_PLAYING_S = 1;  // tolerance while playing (poll jitter)
const SEEK_IDLE_S = 0.3;   // any real movement while paused/buffering is a seek

class YouTubeVideo extends EventTarget {
  constructor(player, { intervalMs = 500, timeoutMs = 1500, now = Date.now, videoId = null, getVideoId, onVideoChange } = {}) {
    super();
    this.player = player;
    this.videoId = videoId;          // the video this wrapper was made for
    this.getVideoId = getVideoId;    // what the player is actually on (playlists advance by themselves)
    this.onVideoChange = onVideoChange;
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.defaultPlaybackRate = 1; // accepted for parity with <video>, ignored
    this.isConnected = true;
    this.ready = false;
    this.state = -1;
    this.wasPlaying = false;
    this.last = null;      // { time, at } from the previous tick
    this.timer = null;
    this.waiters = [];     // play() promises waiting for the player to start
  }

  get paused() { return !(this.state === 1 || (this.state === 3 && this.wasPlaying)); }
  get readyState() { return this.ready && ![3, -1].includes(this.state) ? 4 : 1; }
  get currentTime() { return this.player.getCurrentTime(); }
  set currentTime(t) { this.player.seekTo(t, true); }
  get playbackRate() { return this.player.getPlaybackRate(); }
  set playbackRate(r) { this.player.setPlaybackRate(r); }

  fire(type) { this.dispatchEvent(new Event(type)); }

  play() {
    this.player.playVideo();
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      waiter.fail = () => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        const err = new Error('The browser did not allow the video to start');
        err.name = 'NotAllowedError';
        reject(err);
      };
      waiter.timer = setTimeout(waiter.fail, this.timeoutMs);
      this.waiters.push(waiter);
    });
  }

  pause() { this.player.pauseVideo(); }

  handleReady() { this.ready = true; }

  handleRate() { this.fire('ratechange'); }

  // A playlist moves to its next video on its own. Once it has, this wrapper
  // belongs to the old video: go silent and let the page remount for the new one.
  checkVideo() {
    const id = this.getVideoId?.();
    if (!id || id === this.videoId) return false;
    this.isConnected = false;
    this.onVideoChange?.(id);
    return true;
  }

  handleState(next) {
    if (!this.isConnected || this.checkVideo()) return;
    const prev = this.state;
    const wasPaused = this.paused;
    const wasReady = this.readyState >= 2;
    this.state = next;
    if (next === 1) this.wasPlaying = true;
    else if (next !== 3) this.wasPlaying = false;

    if (next === 1) this.waiters.splice(0).forEach((w) => { clearTimeout(w.timer); w.resolve(); });
    else if (next === 3) this.waiters.forEach((w) => { clearTimeout(w.timer); w.timer = setTimeout(w.fail, this.timeoutMs * 5); });
    else if (next === -1 || next === 5) this.waiters.slice().forEach((w) => { clearTimeout(w.timer); w.fail(); }); // a blocked start bounces back

    // Same events a <video> would give: canplay on every rise to ready, play when
    // playback is requested, playing once it runs, waiting only for a stall.
    if (!wasReady && this.readyState >= 2) this.fire('canplay');
    if (wasPaused && !this.paused) this.fire('play');
    if (next === 1 && prev === 3) this.fire('playing');
    else if (next === 2 && prev !== 2) this.fire('pause');
    else if (next === 3 && prev === 1) this.fire('waiting');
  }

  // One polling step: a jump beyond what real playback explains is a seek.
  tick() {
    if (!this.isConnected || this.checkVideo()) return;
    const time = this.player.getCurrentTime();
    const at = this.now();
    const playing = this.state === 1;
    if (this.last) {
      const elapsed = ((at - this.last.at) / 1000) * this.player.getPlaybackRate();
      // Playback may have run for part of the interval even if the state changed since.
      const moved = playing || this.last.playing
        ? time < this.last.time - SEEK_IDLE_S || time > this.last.time + elapsed + SEEK_PLAYING_S
        : Math.abs(time - this.last.time) > SEEK_IDLE_S;
      if (moved) this.fire('seeked');
    }
    this.last = { time, at, playing };
  }

  start() { this.timer = setInterval(() => this.tick(), this.intervalMs); }

  destroy() {
    this.isConnected = false;
    clearInterval(this.timer);
    this.waiters.splice(0).forEach((w) => clearTimeout(w.timer));
    this.player.destroy();
  }
}

export function createYouTubeVideo(player, opts) {
  return new YouTubeVideo(player, opts);
}
