// Pure helpers for watch-together sync (see useWatchTogether).

export const GUARD_MS = 500;
const DRIFT_S = 1.5;

export function makeRoomId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => alphabet[b % 36]).join('');
}

// Where the room's video is now. `at` is when this tab received the state, on
// its own clock (minus the server-reported age), so device clocks never matter.
export function expectedTime(state, now = Date.now()) {
  return state.time + (state.playing ? ((now - state.at) / 1000) * state.rate : 0);
}

// Small drift is left alone so the player never stutters from constant seeks.
export function needsSeek(localTime, state, now = Date.now()) {
  return Math.abs(localTime - expectedTime(state, now)) > DRIFT_S;
}

// Events fired by applying a remote change must not be sent back (echo loop).
export function shouldSend(guardUntil, now = Date.now()) {
  return now >= guardUntil;
}

const SEEK_MATCH_S = 0.5;
// A room on YouTube matches only the same YouTube video (Animei episode and
// track don't apply there); otherwise the Animei show, episode and track must match.
const sameMedia = (a, b) => {
  if (!a || !b) return false;
  if (a.yt || b.yt) return !!a.yt && !!b.yt && a.yt.v === b.yt.v && a.yt.list === b.yt.list;
  return String(a.animeId) === String(b.animeId) && a.episode === b.episode && a.track === b.track;
};

/**
 * Watch-together decisions, free of React and sockets so they can be tested.
 * send(msg) goes to the room; getMedia() is what the page shows now;
 * onRemoteMedia(media) asks the page to switch; onBlocked(bool) drives the
 * "Tap play to catch up" hint.
 */
export function createSync({ send, getMedia, onRemoteMedia, onBlocked, now = Date.now }) {
  let room = null;        // last state the room agreed on, with local `at`
  let video = null;
  let media = null;       // media of the attached player (not the page's latest)
  let pendingRemote = false;
  let guardUntil = 0;     // ignore our play/pause/ratechange caused by apply
  let seekTarget = null;  // ignore the seeked caused by apply (HLS seeks are slow)
  let catchingUp = false; // joined: apply once the player can play
  let announcing = false; // we changed media: report our autoplay once it can play
  let blocked = false;
  let joined = false;     // heard from the room; until then we must not speak for it

  const setBlocked = (b) => { if (blocked !== b) { blocked = b; onBlocked?.(b); } };
  const snapshot = () => ({
    type: 'state', ...media,
    playing: !video.paused, time: video.currentTime, rate: video.playbackRate, sentAt: now(),
  });
  const share = (state) => { room = { ...state, at: now() }; send(state); };
  const report = () => {
    if (!video?.isConnected || video.readyState < 2 || catchingUp || now() < guardUntil) return;
    share(snapshot());
  };
  const play = () => video.play().catch((e) => { if (e?.name === 'NotAllowedError') setBlocked(true); });

  const sync = () => {
    guardUntil = now() + GUARD_MS;
    video.playbackRate = room.rate;
    video.defaultPlaybackRate = room.rate; // survives hls.js swapping the source
    if (needsSeek(video.currentTime, room, now())) {
      seekTarget = expectedTime(room, now());
      video.currentTime = seekTarget;
    }
    if (room.playing && video.paused) play();
    else if (!room.playing && !video.paused) video.pause();
  };

  const apply = (state, ageS = 0) => {
    room = { ...state, at: now() - ageS * 1000 };
    if (!sameMedia(room, getMedia())) {
      pendingRemote = true;
      onRemoteMedia?.(room);
      return;
    }
    pendingRemote = false;
    if (!video || !sameMedia(room, media)) return; // applied when the right player mounts
    if (video.readyState < 2) catchingUp = true;
    else sync();
  };

  const handlers = {
    play: () => {
      if (!blocked) return report();
      setBlocked(false);
      if (room) sync(); // catch up to the room, don't drag it back to our time
    },
    pause: report,
    ratechange: report,
    seeked: () => {
      if (seekTarget !== null && Math.abs(video.currentTime - seekTarget) < SEEK_MATCH_S) {
        seekTarget = null;
        return;
      }
      report();
    },
    waiting: () => send({ type: 'buffering', on: true }),
    playing: () => { send({ type: 'buffering', on: false }); report(); },
    canplay: () => {
      if (catchingUp) { catchingUp = false; if (room) sync(); }
      else if (announcing) { announcing = false; report(); }
    },
  };

  return {
    receive(msg) {
      joined = true;
      if (msg.type === 'hello') {
        if (msg.state) apply(msg.state, msg.age || 0);
        else if (video) share(snapshot()); // empty room (new, or server restarted): seed it
      } else if (msg.type === 'state') {
        apply(msg);
      } else if (msg.type === 'buffering' && video) {
        if (msg.on) {
          if (video.readyState >= 3 && !video.paused) { guardUntil = now() + GUARD_MS; video.pause(); }
        } else if (room?.playing && video.paused && !catchingUp) {
          guardUntil = now() + GUARD_MS;
          play();
        }
      }
    },

    attach(el, elMedia) {
      video = el;
      media = elMedia;
      catchingUp = false;
      announcing = false;
      seekTarget = null;
      if (room && sameMedia(room, media)) {
        if (video.readyState < 2) catchingUp = true;
        else sync();
      } else if (room && pendingRemote) {
        pendingRemote = false; // page reset part of the media while switching; ask once more
        onRemoteMedia?.(room);
      } else if (joined) {
        share({ ...snapshot(), playing: false, time: 0 }); // we changed show/episode/track
        announcing = true;
      } // not joined yet: hello will seed or catch us up
      Object.entries(handlers).forEach(([t, h]) => el.addEventListener(t, h));
      return () => {
        Object.entries(handlers).forEach(([t, h]) => el.removeEventListener(t, h));
        if (video === el) video = null;
      };
    },
  };
}
