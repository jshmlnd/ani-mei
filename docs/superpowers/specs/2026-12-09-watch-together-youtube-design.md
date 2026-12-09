# Watch Together on YouTube — design

Extends `2026-12-08-watch-together-design.md`.

## Intent
The anime stream proxy is currently refused by the video host (HTTP 429), so rooms can't play. Muse Asia posts Frieren with English sub on YouTube (video `7JUTF_faWKE`, playlist `PLwLSw1_eDZl10YPPR7qDsVf10wZfYnIMK`; YouTube's oEmbed answers 200 for both, so embedding is allowed). A room can switch to YouTube's official embedded player and keep the same synced playback, link, presence line and late-joiner catch-up.

## Goals
- In a room, a "Watch on YouTube" box takes a pasted YouTube video or playlist link. Both people's pages then show YouTube's player for it.
- Play, pause, seek, speed and buffering sync exactly as they do for the Animei player, through the existing `createSync` controller.
- Moving to another video in a playlist moves the other person too.
- A button returns the room to the regular Animei player.
- A video that won't embed shows a clear message instead of a blank player.

## Non-goals
Catalog or search, YouTube account or API key, syncing volume or captions (personal), ad syncing, non-YouTube sources.

## Anti-goals
- Changing how the Animei player or solo viewing works.
- Any workaround of the stream host's access controls.

## Constraints
- YouTube's IFrame Player API is the only supported way to control an embed; it has no `seeked`, `canplay` or `isConnected`, and reports time by polling.
- Ads play per person and cannot be synced. They drift the pair until they end; pressing play together re-syncs.
- The relay server passes any JSON `state` message up to 1 KB, so a new media field needs no server change.
- Region or age limits can't be checked from here; the player must surface embed errors (YouTube error codes 2, 5, 100, 101, 150).

## Approaches
1. **YouTube IFrame Player API wrapped as a video-like object (picked).** A wrapper exposes the same surface `createSync` already drives (`paused`, `currentTime`, `playbackRate`, `readyState`, `isConnected`, `play()`, `pause()`, `addEventListener`), so the sync logic is reused unchanged.
2. **Plain `<iframe>` with no API.** Can't read or set playback, so nothing would sync. Rejected.

## Design
**Room media.** `media` gains an optional `yt: { v, list }` (video id, optional playlist id). `sameMedia` also compares `yt.v`. While `yt` is set, the Animei episode and track are ignored for matching.

**Link parsing.** `parseYouTubeLink(text) → { v, list } | null` accepts `watch?v=`, `youtu.be/`, and `playlist?list=` links. `v` must match `^[A-Za-z0-9_-]{11}$` and `list` must match `^[A-Za-z0-9_-]{10,64}$`; anything else returns null.

**Wrapper (`src/lib/youtubeVideo.js`).** `createYouTubeVideo(player)` returns the video-like object:
- `currentTime` reads `getCurrentTime()` and writes `seekTo(t, true)`.
- `playbackRate` reads and writes `getPlaybackRate()` and `setPlaybackRate()`; `defaultPlaybackRate` is accepted and ignored.
- `paused` is derived from player state; `readyState` is 4 once the player is ready and not buffering, 1 while buffering or cueing.
- Events from `onStateChange` and `onPlaybackRateChange`: `play` (state 1 after not playing), `pause` (state 2), `waiting` (state 3), `playing` (state 1 after buffering), `canplay` (state 5 or first state 1), `ratechange`.
- `seeked` is synthesized by polling every 500 ms: a jump of more than 1 s beyond the elapsed time (or any jump while paused) fires `seeked`.
- `isConnected` is false after `destroy()`.

**Player component (`src/components/YouTubePlayer.jsx`).** Loads `https://www.youtube.com/iframe_api` once, creates the player with `{ v, list }`, and passes the wrapper to the page through `onVideoReady`, like `VideoPlayer`. On a YouTube error code it shows the message "This video can't be embedded here" with a button back to the Animei player. When the playing video id changes (playlist advance), it reports the new `yt.v` so the page updates the room's media.

**Watch page.** `yt` lives in page state and in the URL (`?yt=<v>&list=<list>`), so a late joiner or reconnect lands on it. Shown only inside a room. The paste box validates with `parseYouTubeLink`. "Back to Animei player" clears `yt`. `onRemoteMedia` sets or clears `yt` when the room's media carries or drops it.

## Left to the builder
Wording and layout of the paste box and the back button (follow DESIGN.md); polling interval tuning; `createSync` stays unchanged unless a test shows the wrapper can't meet its surface.
