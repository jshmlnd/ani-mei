# Watch Together Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let two people on different devices watch the same Animei episode, with playback kept in sync through a shareable link.

**Architecture:** A small WebSocket room relay is attached to the existing `server.js` HTTP server on Heroku. Each room stores the last playback state in memory and relays it to the other client. In the browser, a `useWatchTogether` hook connects to `/together?room=<id>`. It reads and drives the `<video>` element from `VideoPlayer` and reports episode and track changes back to the Watch page.

**Tech Stack:** Node 20 `node:http`, `ws`, React 19, Vite 8, and `node:test` for tests.

**Spec:** `docs/superpowers/specs/2026-12-08-watch-together-design.md`

## Global Constraints

- Hosting: Heroku through `server.js`, as `web: npm start`. Cloudflare is not involved.
- `ws` is the only new dependency. It goes in `dependencies`, not `devDependencies`.
- Room ids match `^[a-z0-9]{8,32}$`. Any other id is rejected with close code 1008.
- Incoming messages are limited to 1024 bytes (`maxPayload`). Only these JSON `type`s are accepted: `state`, `buffering` and `ping`. Everything else is dropped silently.
- Clients send a `ping` every 25s to stay under Heroku's 55s idle timeout.
- Remote drift correction runs only when drift is greater than 1.5s.
- Indicator copy, exactly: `Together · waiting for the other person` and `Together · both here`.
- Watch-together is not added to the 18+ section or the manhwa reader. There is no chat and there are no accounts.
- The solo path (no `?room`) opens no socket and behaves exactly as it does today.

## Review Focus

1. **Autoplay block.** The partner's tab receives a remote `play` before anyone has touched that page, and the browser rejects `video.play()`. Expected: the indicator shows `Tap play to catch up`, and the next local play syncs normally. Test in Task 4, step 5.
2. **Echo loops.** Applying a remote seek fires `seeked`, which must not be sent back. Without the guard, both clients ping-pong forever. Tested in Task 2 (`shouldSend`).
3. **Server restart.** The dyno restarts mid-episode, so `hello` arrives with `state: null`. Expected: the reconnecting client re-seeds the room with its current state. Tested in Task 1 (empty room) and Task 4, step 5.
4. **Late joiner on a different show.** Jimei opens the link while you have already moved to another anime. Expected: Jimei's page navigates to your `animeId`, `ep` and `room`. Test in Task 4, step 5.
5. **Stray messages.** Oversized or garbage frames arrive, or a client connects with a bad room id. Expected: the server drops the frame or closes the socket and never crashes. Tested in Task 1.

---

## File Structure

| File | Responsibility |
|---|---|
| `together-server.js` (create) | `attachTogether(httpServer)`, which holds the room map, validation and relay |
| `together-server.test.js` (create) | Relay tests against a real server on an ephemeral port |
| `server.js` (modify, lines 21-48) | Keep the server in a variable and call `attachTogether` before `listen` |
| `src/lib/together.js` (create) | Pure helpers: room id, expected time, drift check, echo guard |
| `src/lib/together.test.js` (create) | `node:test` for the helpers |
| `src/lib/useWatchTogether.js` (create) | Socket lifecycle and the video-to-socket bridge |
| `src/components/VideoPlayer.jsx` (modify, line 141 signature) | New `onVideoReady` prop |
| `src/pages/Watch.jsx` (modify) | Read `?room`, start a room, show the indicator, apply remote media |
| `vite.config.js` (modify) | Dev proxy `/together` → `ws://localhost:3000` |

---

### Task 1: Room relay server

**Files:**
- Create: `together-server.js`, `together-server.test.js`
- Modify: `server.js:21-48`, `package.json` (via `npm i ws`)

**Interfaces:**
- Produces: `export function attachTogether(server: http.Server): WebSocketServer`.
- Wire protocol:
  - Clients connect to `/together?room=<id>`.
  - On connect, the server sends `{type:'hello', state: <last state or null>, peers: <n>}` to the joining client.
  - It then broadcasts `{type:'peers', peers:<n>}` to every client in the room. It does the same on each leave.
  - A `state` message is stored as `room.state` and relayed unchanged to the others.
  - A `buffering` message is relayed but not stored.
  - A `ping` message is ignored.
  - When the last client leaves, the room is deleted.
  - Expose `wss.rooms` (the `Map`) so tests can check cleanup.

- [ ] **Step 1: Install ws**

Run: `npm i ws`
Expected: `ws` appears under `dependencies` in `package.json`.

- [ ] **Step 2: Write failing tests in `together-server.test.js`**

Each test starts `http.createServer()`, calls `attachTogether`, and listens on port `0`. A helper `join(room)` opens a `ws` client and resolves with the first message.

```js
test('first joiner gets empty hello', async () => { const { msg } = await join('abcd1234'); assert.deepEqual(msg, { type: 'hello', state: null, peers: 1 }); });
test('state relays to peer and replays to late joiner', async () => {
  const a = await join('abcd1234'); const b = await join('abcd1234');
  const s = { type: 'state', animeId: '1', episode: 2, track: 'sub', playing: true, time: 10, rate: 1, sentAt: 1 };
  a.ws.send(JSON.stringify(s)); assert.deepEqual(await nextOfType(b.ws, 'state'), s);
  b.ws.close(); const c = await join('abcd1234'); assert.deepEqual(c.msg.state, s);
});
test('peers count broadcast on join and leave', ...);        // a sees {type:'peers',peers:2} then {peers:1}
test('bad room id closes 1008', ...);                         // join('BAD!') -> close code 1008
test('garbage and unknown types are dropped, server survives', ...); // send 'not json', {type:'evil'}, then a valid state still relays
test('oversized frame closes only that socket', ...);         // 2 KB string -> that socket closes, peer still connected
test('room deleted when last client leaves', ...);            // after both close, wss.rooms.has('abcd1234') === false
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `node --test together-server.test.js`
Expected: FAIL, because `together-server.js` doesn't exist yet.

- [ ] **Step 4: Implement `attachTogether` in `together-server.js`**

Use `new WebSocketServer({ server, path: '/together', maxPayload: 1024 })`. Parse `room` from `req.url`. Wrap `JSON.parse` in `try` and drop anything that fails.

- [ ] **Step 5: Wire it into `server.js`**

Change `createServer(...).listen(...)` to `const server = createServer(...); attachTogether(server); server.listen(...)`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `node --test together-server.test.js`
Expected: 7 pass, 0 fail.

- [ ] **Step 7: Commit**

```bash
git add together-server.js together-server.test.js server.js package.json package-lock.json
git commit -m "feat(together): websocket room relay on the node server"
```

---

### Task 2: Pure sync helpers

**Files:**
- Create: `src/lib/together.js`, `src/lib/together.test.js`

**Interfaces:**
- Produces:
  - `makeRoomId(): string`: 10 lowercase alphanumerics from `crypto.getRandomValues`.
  - `expectedTime(state, now = Date.now()): number`: `state.time + (state.playing ? (now - state.sentAt) / 1000 * state.rate : 0)`.
  - `needsSeek(localTime: number, state, now?): boolean`: true when `|localTime - expectedTime| > 1.5`.
  - `shouldSend(guardUntil: number, now = Date.now()): boolean`: false while an applied remote change is still firing events (`now < guardUntil`).
  - `GUARD_MS = 500`: how long after applying a remote change the hook ignores local events.

- [ ] **Step 1: Write failing tests**

```js
test('room id format', () => assert.match(makeRoomId(), /^[a-z0-9]{10}$/));
test('expected time advances only while playing', () => {
  assert.equal(expectedTime({ time: 10, playing: true, rate: 2, sentAt: 0 }, 1000), 12);
  assert.equal(expectedTime({ time: 10, playing: false, rate: 1, sentAt: 0 }, 5000), 10);
});
test('drift threshold is 1.5s', () => {
  const s = { time: 10, playing: false, rate: 1, sentAt: 0 };
  assert.equal(needsSeek(11.4, s, 0), false); assert.equal(needsSeek(11.6, s, 0), true);
});
test('echo guard blocks sends inside the window', () => {
  assert.equal(shouldSend(1000, 999), false); assert.equal(shouldSend(1000, 1000), true);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test src/lib/together.test.js`
Expected: FAIL, because the module doesn't exist yet.

- [ ] **Step 3: Implement the helpers in `src/lib/together.js`**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test src/lib/together.test.js`
Expected: 4 pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/together.js src/lib/together.test.js
git commit -m "feat(together): sync math and echo guard helpers"
```

---

### Task 3: `useWatchTogether` hook and `VideoPlayer` hookup

**Files:**
- Create: `src/lib/useWatchTogether.js`
- Modify: `src/components/VideoPlayer.jsx` (props at line 141, and one effect next to the other mount effects), `vite.config.js`

**Interfaces:**
- Consumes: `expectedTime`, `needsSeek`, `shouldSend` and `GUARD_MS` from Task 2, plus the Task 1 wire protocol.
- Produces:
  - `useWatchTogether({ room: string|null, media: {animeId, episode, track}, video: HTMLVideoElement|null, onRemoteMedia: (media) => void }) → { connected: boolean, peers: number, blocked: boolean }`. When `room` is null it returns `{connected:false, peers:0, blocked:false}` and opens no socket.
  - `VideoPlayer` prop `onVideoReady?: (el: HTMLVideoElement|null) => void`. It is called with `videoRef.current` after mount and with `null` on unmount.

- [ ] **Step 1: Add the `onVideoReady` prop to `VideoPlayer`**

Add `useEffect(() => { onVideoReady?.(videoRef.current); return () => onVideoReady?.(null); }, [])`. First confirm that the `<video ref={videoRef}>` at line 1435 is rendered unconditionally.

- [ ] **Step 2: Add the dev proxy**

In `vite.config.js`, add `server: { proxy: { '/together': { target: 'ws://localhost:3000', ws: true } } }`.

- [ ] **Step 3: Implement the hook. Behavior the implementer can't infer:**
- **URL:** `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/together?room=${room}`.
- **Reconnect:** back off 1s, 2s, 4s, capped at 10s. Ping every 25s.
- **On `hello`:**
  - If `state` is null and `video` exists, send the current state. This re-seeds the room after a restart.
  - If `state` differs in `animeId`, `episode` or `track`, call `onRemoteMedia`.
  - Otherwise, apply the state.
- **Applying a state:**
  - Set `guardUntil = Date.now() + GUARD_MS`.
  - Set `playbackRate`.
  - If `needsSeek`, set `currentTime = expectedTime(state)`.
  - Then call `play()` or `pause()`.
  - If `play()` rejects, set `blocked = true`. It clears on the next local `play`.
- **Local events:**
  - `play`, `pause`, `seeked` and `ratechange` send `state` only when `shouldSend(guardUntil)` passes.
  - `waiting` sends `{type:'buffering', on:true}`. `playing` sends `on:false`.
- **Peer buffering:** on `buffering on:true`, pause under the guard. On `on:false`, resume if the last room state was playing.
- **Media changes:** when `media` changes and differs from the last remote media, send `state` with `time:0, playing:false`.

- [ ] **Step 4: Lint**

Run: `npm run lint`
Expected: no new errors in `useWatchTogether.js` or `VideoPlayer.jsx`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/useWatchTogether.js src/components/VideoPlayer.jsx vite.config.js
git commit -m "feat(together): socket hook and video element hookup"
```

---

### Task 4: Watch page UI and end-to-end check

**Files:**
- Modify: `src/pages/Watch.jsx` (state near line 25, the `VideoPlayer` at line 221, and the area under the player before the episode nav at line 236)

**Interfaces:**
- Consumes: `useWatchTogether` and `onVideoReady` from Task 3, and `makeRoomId` from Task 2.

- [ ] **Step 1: Wire up the Watch page**
- Read `room` with `useSearchParams` and keep `const [videoEl, setVideoEl] = useState(null)`.
- Pass `onVideoReady={setVideoEl}` to `VideoPlayer`.
- Call `useWatchTogether({ room, media: { animeId: id, episode, track: effectiveTrack }, video: videoEl, onRemoteMedia })`.
- `onRemoteMedia`:
  - If `animeId !== id`, run `navigate(`/anime/${animeId}?ep=${episode}&room=${room}`)`.
  - Otherwise, call `setEpisode` and `setTrack`.
  - The existing `?ep` parsing on load handles the navigate case.

- [ ] **Step 2: Add the button and indicator under the player**
- **No room:** a `TextureButton` labeled `Watch together`. On click:
  - Create `makeRoomId()` and `setSearchParams({ ep: episode, room })`.
  - Then call `navigator.share({ url })`. If `share` is missing, fall back to `navigator.clipboard.writeText(url)` and show `Link copied`.
- **In a room:** a line in the pink accent (`#ffb6d5`) showing:
  - `Together · waiting for the other person` when `peers < 2`
  - `Together · both here` otherwise
  - `Tap play to catch up` while `blocked`
  - Tapping the line copies the link again.

- [ ] **Step 3: Build and lint**

Run: `npm run lint && npm run build`
Expected: both succeed.

- [ ] **Step 4: Start servers**

Run `node server.js` (port 3000) and `npm run dev`. Open the same Watch page in two browser tabs: tab A without `?room`, and tab B later with the shared link.

- [ ] **Step 5: Verify every Review Focus case in the browser**
- **Basic sync:** A starts a room and B opens the link. The indicator moves from "waiting" to "both here". Play, pause, seek and 1.5× on A show up on B, and the same works the other way. Check that there's no ping-pong: the console must not log repeating sends.
- **Episode change:** A clicks Next Episode, and B moves to the same episode.
- **Different show:** A navigates to another anime with `?room` kept. B opens the old link and lands on A's show and episode.
- **Restart:** kill and restart `node server.js` mid-play. Both tabs reconnect within about 10s and stay in sync.
- **Autoplay block:** reload B without clicking it, then press play on A. B shows `Tap play to catch up` instead of an error.
- **Solo path:** without `?room`, the network panel shows no `/together` request.

- [ ] **Step 6: Commit**

```bash
git add src/pages/Watch.jsx
git commit -m "feat(together): watch together button and presence line"
```
