// Pure helpers for watch-together sync (see useWatchTogether).

export const GUARD_MS = 500;
const DRIFT_S = 1.5;

export function makeRoomId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => alphabet[b % 36]).join('');
}

// Where the sender's video is now, given how long ago it sent its state.
export function expectedTime(state, now = Date.now()) {
  return state.time + (state.playing ? ((now - state.sentAt) / 1000) * state.rate : 0);
}

// Small drift is left alone so the player never stutters from constant seeks.
export function needsSeek(localTime, state, now = Date.now()) {
  return Math.abs(localTime - expectedTime(state, now)) > DRIFT_S;
}

// Events fired by applying a remote change must not be sent back (echo loop).
export function shouldSend(guardUntil, now = Date.now()) {
  return now >= guardUntil;
}
