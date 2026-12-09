# Watch Together on YouTube Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a watch-together room switch to YouTube's embedded player for a pasted video or playlist link, with the same synced playback.

**Architecture:** A wrapper makes YouTube's IFrame Player look like the `<video>` object that `createSync` (in `src/lib/together.js`) already drives, so the sync logic is reused. The room's `media` gains an optional `yt` field that the relay server already passes through. The Watch page shows `YouTubePlayer` in place of the Animei player while `yt` is set.

**Tech Stack:** React 19, YouTube IFrame Player API (`https://www.youtube.com/iframe_api`), `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-09-watch-together-youtube-design.md` (extends `2026-12-08-watch-together-design.md`).

## Global Constraints

- Work on `feat/bead-board-redesign` (the watch-together code lives there; PR #10 is open). Never commit to `main`.
- No new npm dependency, no YouTube API key, no server change (`together-server.js` stays as is).
- Video id regex: `^[A-Za-z0-9_-]{11}$`. Playlist id regex: `^[A-Za-z0-9_-]{10,64}$`.
- Accepted link hosts: `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be`. Any other host, or a non-http(s) scheme, is rejected.
- YouTube player states: `-1` unstarted, `0` ended, `1` playing, `2` paused, `3` buffering, `5` cued. Embed error codes with a message: `2`, `5`, `100`, `101`, `150`.
- Animei player and solo viewing must behave exactly as today.
- Volume and captions are never synced. Ads are not synced (known limit).
- Editing `src/pages/Watch.jsx` and `src/lib/together.js` keeps all 29 existing tests green (`node --test together-server.test.js src/lib/*.test.js src/utils/helpers.test.js`).

## Review Focus

1. **Embedding refused (error codes 101, 150, 100):** the player shows "This video can't be embedded here" with a back button; the room isn't stuck. Task 1 (message) and Task 4.
2. **Garbage or hostile links:** `javascript:` URLs, other hosts such as `evil.com/watch?v=…`, 10- or 12-character ids, and the same junk arriving from the other person inside a room message. Never reaches the iframe. Task 1 and Task 4 (remote `yt` is re-validated).
3. **False seeks while playing:** normal playback progress must not look like a seek, and a real scrub must. Task 3.
4. **Autoplay blocked or never starts:** `play()` rejects with `NotAllowedError` so the "Tap play to catch up" prompt appears. Task 3.
5. **Leaving YouTube mode and playlist advance:** the other person follows back to the Animei player, and following the playlist's next video moves both. No leaked polling timers after `destroy()`. Task 2, Task 3, Task 4.

---

### Task 1: Link parsing and validation

**Files:**
- Create: `src/lib/youtube.js`, `src/lib/youtube.test.js`

**Interfaces:**
- Produces:
  - `parseYouTubeLink(text: string): { v: string|null, list: string|null } | null`: accepts `watch?v=`, `youtu.be/<id>`, `embed/<id>`, `shorts/<id>`, `playlist?list=` (so `v` is null), and `watch?v=&list=`. Returns null when neither id validates or the host/scheme is not allowed.
  - `validYt(value: unknown): { v: string|null, list: string|null } | null`: re-validates an already-parsed object (from a URL param or a peer's message); drops invalid parts, returns null if nothing valid remains.
  - `youtubeErrorMessage(code: number): string`: `100`, `101`, `150` → `This video can't be embedded here`; `2` → `That YouTube link isn't valid`; `5` → `YouTube couldn't play this video in the embedded player`; anything else → `YouTube couldn't play this video`.

- [ ] **Step 1: Write the failing tests** in `src/lib/youtube.test.js`
  - `parseYouTubeLink('https://www.youtube.com/watch?v=7JUTF_faWKE&list=PLwLSw1_eDZl10YPPR7qDsVf10wZfYnIMK&index=1')` deep-equals `{ v: '7JUTF_faWKE', list: 'PLwLSw1_eDZl10YPPR7qDsVf10wZfYnIMK' }`.
  - `youtu.be/7JUTF_faWKE` gives `{ v: '7JUTF_faWKE', list: null }`; a `playlist?list=…` link gives `{ v: null, list: <id> }`.
  - Null for: `javascript:alert(1)`, `https://evil.com/watch?v=7JUTF_faWKE`, `https://www.youtube.com/watch?v=short`, a 12-character id, `''`, `'not a link'`.
  - `validYt({ v: '7JUTF_faWKE', list: 'bad' })` is `{ v: '7JUTF_faWKE', list: null }`; `validYt({ v: null, list: null })`, `validYt('x')` and `validYt(null)` are null.
  - `youtubeErrorMessage(101)` and `(150)` equal `This video can't be embedded here`; `(999)` equals `YouTube couldn't play this video`.
- [ ] **Step 2: Run to verify it fails**

Run: `node --test src/lib/youtube.test.js`
Expected: FAIL, `Cannot find module './youtube.js'`.

- [ ] **Step 3: Implement the three functions in `src/lib/youtube.js`** using `new URL()` inside try/catch so garbage returns null.
- [ ] **Step 4: Run to verify it passes**

Run: `node --test src/lib/youtube.test.js`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/youtube.js src/lib/youtube.test.js
git commit -m "feat(together): youtube link parsing and validation"
```

---

### Task 2: Room media carries `yt`

**Files:**
- Modify: `src/lib/together.js` (`sameMedia`, line 28), `src/lib/together.test.js`

**Interfaces:**
- Consumes: nothing new. Media objects now may carry `yt: { v, list } | null`.
- Produces: `sameMedia` rule used by `createSync`: if either side has `yt`, they match only when both have `yt` with equal `v` and equal `list` (Animei `animeId`, `episode`, `track` ignored). If neither has `yt`, the existing rule applies.

- [ ] **Step 1: Write the failing tests** (in `src/lib/together.test.js`, through `createSync` with the existing `setup` helper)
  - Room state with `yt: { v: 'aaaaaaaaaaa', list: null }` received while the page media has no `yt` → `onRemoteMedia` called once with that state.
  - Page media and room state both with the same `yt`, different `episode` → no `onRemoteMedia`, and `attach` applies the state (video seeks to the room's time).
  - Same `yt.list` but different `yt.v` → `onRemoteMedia` called.
  - Room state without `yt` while the page media has `yt` → `onRemoteMedia` called.
- [ ] **Step 2: Run to verify they fail**

Run: `node --test src/lib/together.test.js`
Expected: the new tests FAIL; the 15 existing pass.

- [ ] **Step 3: Update `sameMedia` in `src/lib/together.js`** to the rule above.
- [ ] **Step 4: Run to verify they pass**

Run: `node --test together-server.test.js src/lib/*.test.js src/utils/helpers.test.js`
Expected: all pass (29 existing plus the new ones).

- [ ] **Step 5: Commit**

```bash
git add src/lib/together.js src/lib/together.test.js
git commit -m "feat(together): room media can carry a youtube video"
```

---

### Task 3: YouTube player as a video-like object

**Files:**
- Create: `src/lib/youtubeVideo.js`, `src/lib/youtubeVideo.test.js`

**Interfaces:**
- Produces: `createYouTubeVideo(player, opts?: { intervalMs?: number, timeoutMs?: number, now?: () => number }): YouTubeVideo`. `player` is the YT.Player surface: `getCurrentTime()`, `seekTo(t, true)`, `getPlaybackRate()`, `setPlaybackRate(r)`, `playVideo()`, `pauseVideo()`, `destroy()`. Defaults: `intervalMs` 500, `timeoutMs` 1500.
- `YouTubeVideo` is an `EventTarget` with the surface `createSync` uses:
  - Properties: `paused` (true unless state is 1 or 3-after-playing), `currentTime` (get and set), `playbackRate` (get and set), `defaultPlaybackRate` (settable, ignored), `readyState` (4 when ready and the state is neither `3`, `-1` nor `5`; otherwise 1), `isConnected` (false after `destroy()`).
  - `play(): Promise<void>`: calls `playVideo()`; resolves on state 1, rejects with an error named `NotAllowedError` if no state 1 or 3 arrives within `timeoutMs`.
  - `pause(): void`.
  - `handleReady()`, `handleState(state: number)`, `handleRate()`: called by the component from the player's `onReady`, `onStateChange`, `onPlaybackRateChange` events.
  - `tick(): void`: one polling step (the real interval calls this); `start()` begins the interval, `destroy()` clears it and sets `isConnected` false.
  - Events dispatched (plain `Event`s): `play` (state 1 after not playing), `pause` (state 2), `waiting` (state 3), `playing` (state 1 after 3), `canplay` (state 5, or the first state 1 or 2 after ready), `ratechange` (`handleRate`), `seeked` (from `tick`).
- `seeked` rule in `tick`: compare `getCurrentTime()` with the last tick's time plus elapsed real time (scaled by rate) while playing; fire `seeked` if the difference exceeds 1 s. While paused or buffering, fire it for any change over 0.3 s.

- [ ] **Step 1: Write the failing tests** with a `FakePlayer` (settable time, rate, state; records calls) and an injected `now`
  - Normal progress: five ticks, each 500 ms of clock and 0.5 s of video, fire no `seeked`.
  - A jump of +30 s between ticks fires one `seeked`; a jump backwards while paused fires one `seeked`.
  - `handleState(1)` after `handleState(2)` fires `play`; `handleState(2)` fires `pause`; `handleState(3)` fires `waiting`; `handleState(1)` right after 3 fires `playing`.
  - `readyState` is 1 before `handleReady()`, 4 after `handleReady()` plus `handleState(2)`, 1 during state 3.
  - `play()` rejects with `error.name === 'NotAllowedError'` when no state change arrives within `timeoutMs` (use `timeoutMs: 20`), and resolves when `handleState(1)` arrives.
  - Setting `currentTime = 50` calls `seekTo(50, true)`; setting `playbackRate = 1.5` calls `setPlaybackRate(1.5)`.
  - After `destroy()`: `isConnected` is false and further `tick()` calls fire nothing.
- [ ] **Step 2: Run to verify they fail**

Run: `node --test src/lib/youtubeVideo.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `createYouTubeVideo` in `src/lib/youtubeVideo.js`** (extend `EventTarget`; keep last-tick time and clock for the `seeked` rule).
- [ ] **Step 4: Run to verify they pass**

Run: `node --test src/lib/youtubeVideo.test.js`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/youtubeVideo.js src/lib/youtubeVideo.test.js
git commit -m "feat(together): youtube player wrapper that syncs like a video element"
```

---

### Task 4: YouTube player component and Watch page

**Files:**
- Create: `src/components/YouTubePlayer.jsx`
- Modify: `src/pages/Watch.jsx` (state near line 36, `useWatchTogether` call near line 108, `roomUrl` near line 121, the player block that starts at the stream-loading ternary, and the room section near line 275)

**Interfaces:**
- Consumes: `parseYouTubeLink`, `validYt`, `youtubeErrorMessage` (Task 1); `createYouTubeVideo` (Task 3); `sameMedia` behavior (Task 2).
- Produces: `<YouTubePlayer yt={{v,list}} onVideoReady={(video|null)=>void} onVideoChange={(v:string)=>void} onBack={()=>void} />`. It loads `https://www.youtube.com/iframe_api` once (shared promise), creates `new YT.Player(el, { videoId: yt.v || undefined, playerVars: { list: yt.list || undefined, listType: yt.list ? 'playlist' : undefined, autoplay: 1, playsinline: 1, rel: 0 }, events })`, builds the wrapper with `createYouTubeVideo`, calls `wrapper.start()`, and calls `onVideoReady(wrapper)` on ready (`onVideoReady(null)` and `wrapper.destroy()` on unmount). On player state 1 or 5 it reads `getVideoData().video_id` and calls `onVideoChange(id)` when it differs from `yt.v`. On `onError(code)` it shows `youtubeErrorMessage(code)` with a "Back to Animei player" button calling `onBack`.

- [ ] **Step 1: Build `YouTubePlayer.jsx`** as above. No unit test: it needs the real iframe API, so Step 5 verifies it in the browser.
- [ ] **Step 2: Wire the Watch page**
  - `yt` is derived from the URL: `validYt({ v: searchParams.get('yt'), list: searchParams.get('list') })`. `setYt(next | null)` writes `yt`/`list` into the params with `{ replace: true }`, keeping `ep` and `room`, and removing both when `next` is null.
  - `useWatchTogether` media becomes `{ animeId: id, episode, track: effectiveTrack, yt }` (`yt` is null when unset).
  - `onRemoteMedia(m)`: `const next = validYt(m.yt)`. If the anime differs, `navigate` as today but append `&yt=…&list=…` when `next` is set. Otherwise: if `next`, `setYt(next)`; else if a `yt` is currently set, `setYt(null)` and set episode/track as today.
  - When `yt` is set, render `<YouTubePlayer key={`${yt.v}:${yt.list}`} … onVideoChange={(v) => setYt({ ...yt, v })} onBack={() => setYt(null)} />` instead of the whole stream ternary (loading, error, unavailable, player). `roomUrl` includes `yt` and `list` when set.
  - In the room section: a text input and a "Watch on YouTube" button; submitting runs `parseYouTubeLink` and `setYt` on success, otherwise shows "That doesn't look like a YouTube link". When `yt` is set, also show a "Back to Animei player" button. Follow DESIGN.md styling used by the existing buttons.
- [ ] **Step 3: Lint, full tests, build**

Run: `npm run lint && node --test together-server.test.js src/lib/*.test.js src/utils/helpers.test.js && npm run build`
Expected: no lint output, all tests pass, `✓ built`.

- [ ] **Step 4: Run the relay and the app**

Run `node server.js` (port 3000) and open two tabs on `http://localhost:3000/anime/ani-21?ep=1&room=ytcheck001`.

- [ ] **Step 5: Verify in the browser**
  - Paste `https://www.youtube.com/watch?v=7JUTF_faWKE&list=PLwLSw1_eDZl10YPPR7qDsVf10wZfYnIMK&index=1` in tab A: both tabs show the YouTube player on that video.
  - Play, pause and seek in one tab, and change speed: the other follows with no repeating events.
  - Paste `javascript:alert(1)`: the input shows the invalid-link message and nothing changes.
  - "Back to Animei player" in tab A: tab B returns to the Animei player.
  - If a video refuses embedding or the iframe API can't load in the preview browser, record that as not verified rather than passing it.
- [ ] **Step 6: Commit**

```bash
git add src/components/YouTubePlayer.jsx src/pages/Watch.jsx
git commit -m "feat(together): watch on YouTube inside a room"
```
