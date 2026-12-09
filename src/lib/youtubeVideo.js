// Makes a YouTube IFrame player look like the <video> element createSync drives,
// so watch-together syncs a YouTube video with the same code as an Animei stream.
// The IFrame API has no `seeked` event and reports time only by polling, so
// seeks are detected in tick(). States: -1 unstarted, 0 ended, 1 playing,
// 2 paused, 3 buffering, 5 cued.

const SEEK_PLAYING_S = 1;  // tolerance while playing (poll jitter)
const SEEK_IDLE_S = 0.3;   // any real movement while paused/buffering is a seek

class YouTubeVideo extends EventTarget {
  constructor(player, { intervalMs = 500, timeoutMs = 1500, now = Date.now } = {}) {
    super();
    this.player = player;
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.defaultPlaybackRate = 1; // accepted for parity with <video>, ignored
    this.isConnected = true;
    this.ready = false;
    this.state = -1;
    this.wasPlaying = false;
    this.canplayFired = false;
    this.last = null;      // { time, at } from the previous tick
    this.timer = null;
    this.waiters = [];     // play() promises waiting for the player to start
  }

  get paused() { return !(this.state === 1 || (this.state === 3 && this.wasPlaying)); }
  get readyState() { return this.ready && ![3, -1, 5].includes(this.state) ? 4 : 1; }
  get currentTime() { return this.player.getCurrentTime(); }
  set currentTime(t) { this.player.seekTo(t, true); }
  get playbackRate() { return this.player.getPlaybackRate(); }
  set playbackRate(r) { this.player.setPlaybackRate(r); }

  fire(type) { this.dispatchEvent(new Event(type)); }

  play() {
    this.player.playVideo();
    return new Promise((resolve, reject) => {
      const waiter = { resolve, timer: setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        const err = new Error('The browser did not allow the video to start');
        err.name = 'NotAllowedError';
        reject(err);
      }, this.timeoutMs) };
      this.waiters.push(waiter);
    });
  }

  pause() { this.player.pauseVideo(); }

  handleReady() { this.ready = true; }

  handleRate() { this.fire('ratechange'); }

  handleState(next) {
    const prev = this.state;
    this.state = next;
    if (next === 1) this.wasPlaying = true;
    else if (next !== 3) this.wasPlaying = false;
    if ((next === 1 || next === 3)) {
      this.waiters.splice(0).forEach((w) => { clearTimeout(w.timer); w.resolve(); });
    }
    if (next === 1 && prev !== 1) this.fire(prev === 3 ? 'playing' : 'play');
    else if (next === 2 && prev !== 2) this.fire('pause');
    else if (next === 3 && prev !== 3) this.fire('waiting');
    if (this.ready && !this.canplayFired && [1, 2, 5].includes(next)) {
      this.canplayFired = true;
      this.fire('canplay');
    }
  }

  // One polling step: a jump beyond what real playback explains is a seek.
  tick() {
    if (!this.isConnected) return;
    const time = this.player.getCurrentTime();
    const at = this.now();
    if (this.last) {
      const playing = this.state === 1;
      const expected = this.last.time + (playing ? ((at - this.last.at) / 1000) * this.player.getPlaybackRate() : 0);
      if (Math.abs(time - expected) > (playing ? SEEK_PLAYING_S : SEEK_IDLE_S)) this.fire('seeked');
    }
    this.last = { time, at };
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
