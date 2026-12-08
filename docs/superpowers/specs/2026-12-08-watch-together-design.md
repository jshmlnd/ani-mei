# Watch Together — design

## Intent
You and Jimei watch the same episode from different places while talking on a Facebook Messenger call. Animei only has to keep the two players in step and show that the other person is there. Chat and voice already happen on Messenger.

## Goals
- Either person can play, pause, seek or change speed, and the other screen follows.
- Both people get the same anime, episode and sub/dub track. Changing the episode moves both.
- If one person buffers, the other waits, and then both resume together.
- Someone who joins late or reconnects lands at the room's current point.
- Joining is a link sent over Messenger, with no sign-up.

## Non-goals
Chat, voice, reactions, accounts, saved rooms, groups bigger than two, the 18+ section and the manhwa reader.

## Anti-goals
- Sync that fights you, such as constant re-seeking or stutter from small drift.
- Anything that slows the normal solo path from opening the site to pressing play.

## Constraints
- Live on Heroku through `server.js` (plain `node:http` static server, one dyno). Cloudflare Pages is not the target.
- Heroku closes idle connections after 55s and restarts dynos daily, so rooms kept in memory disappear.
- The Watch page (`src/pages/Watch.jsx`) owns `id`, `episode` and `track`, and remounts `VideoPlayer` on any change to them (its `key`). `VideoPlayer` keeps its `<video>` in an internal `videoRef`.

## Approaches
1. **WebSocket room in `server.js` (picked).** The site already runs there, so this adds no new service. Costs: the `ws` dependency, and rooms are lost on restart, which clients recover from (below).
2. **Cloudflare Worker with a Durable Object.** A sturdier room server, but it is a second deploy next to Heroku, which the site doesn't use.
3. **Peer-to-peer with WebRTC (PeerJS).** No server to run, but it depends on PeerJS's public connection broker and sometimes fails on strict mobile or home networks.

Picked: 1, because the site lives on Heroku.

## Design
**Server (`server.js`).** Attach a `ws` `WebSocketServer` at path `/together` to the existing HTTP server. Rooms live in memory: `Map<roomId, { state, clients }>`.
- On join, the server sends the joining client the room's last `state`.
- Each `state` or `buffering` message is stored as the room's latest and relayed to the other clients.
- A room is deleted when its last client leaves.
- Room ids are random, 8 characters or more. Each message is size-capped and checked to be well-formed JSON with a known `type`. Everything else is dropped.

**Message.** `{ type: 'state', animeId, episode, track, playing, time, rate, sentAt }`, plus `{ type: 'buffering', on }`. Last writer wins.

**Restart recovery.** Clients reconnect with backoff. If the room is gone after a restart, the first client to reconnect sends its current `state`, which recreates the room. Clients ping every 25s to stay under Heroku's idle timeout.

**Client.**
- A `useWatchTogether` hook in `src/lib/` handles connecting, reconnecting and messages.
- The room lives in the URL: `/anime/:id?room=<id>`.
- **Starting a room:** the Watch page gets a "Watch together" button. It creates a room id, adds it to the URL, and opens the share sheet (`navigator.share`), or copies the link where sharing isn't available.
- **When the remote episode, track or anime differs:** the Watch page navigates or sets state to match.
- **Video access:** `VideoPlayer` gets one new prop, `onVideoReady(videoEl)`, so the hook can attach to the `<video>` element.
- **Sending:** the hook listens to `play`, `pause`, `seeked`, `ratechange`, `waiting` and `playing` and sends updates.
- **Applying remote updates:** while applying one, the hook ignores the events that update fires, so nothing echoes back. It re-seeks only when drift is more than about 1.5s, adjusted for `sentAt`.

**Indicator.** A small line near the player, in the pink accent: "Together · waiting for the other person" or "Together · both here". Tapping it copies the link again.

**Local dev.** Add a Vite `server.proxy` entry for `/together` (`ws: true`) pointing to `node server.js` on port 3000.

## Left to the builder
- Exact wording and placement of the button and indicator, following DESIGN.md.
- Backoff timings.
- A small `node:test` check of the room relay: join, state replay, relay to the other client, and cleanup.
