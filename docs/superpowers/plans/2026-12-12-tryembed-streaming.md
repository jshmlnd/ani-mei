# TryEmbed Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the dead Miruro streaming path with TryEmbed, including provider/quality selection, AniList id resolution and proxied subtitles.

**Architecture:** A pure `tryembed.js` module normalizes the API response and builds proxy URLs; `apiService` resolves AniList ids and fetches providers; `Watch` owns audio/provider/quality state and derives the selected stream; `ServerSelector` renders the three pickers; the megaplay repair path is deleted.

**Tech Stack:** React 19, Vite 8, hls.js, react-router-dom 7, Node's `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-12-tryembed-streaming-design.md`

## Global Constraints

- TryEmbed API base: `https://animeiapi.jshmlnd.space`, overridable with `VITE_ANIME_API_BASE` (local Express: `http://localhost:3000`). `VITE_STREAM_API_BASE` stays for catalog listing metadata.
- Endpoint: `GET /tryembed/:anilistId/:episode/:audio` with optional `server=<id>` and `fresh=1`; server responses are cached 120 s.
- Play only `proxyUrl`. If it is missing, wrap the raw `url` as `${ANIME_API}/hls/{base64url(url)}`; never hand a raw upstream URL to hls.js.
- Caption files go through the same `/hls/{base64url(url)}` proxy.
- Retry a failed stream exactly once with `fresh=1`, then show the error.
- Episode lists come from AniList metadata, not TryEmbed.
- Keep AniList metadata and catalog listing/detail endpoints unchanged.
- No calls to `/watch`, `/api/stream` or `/episodes` remain in `src`.
- Remove the megaplay `streamRepair` code and its tests.
- Existing behavior kept: sub/dub toggle, watch-together (episode + track), prev/next, resume via `?ep=`.

## Review Focus

1. A stream entry without `proxyUrl`: it must still play through `/hls`, never the raw URL.
2. A MAL/catalog title with no `aniId`: it resolves through `idMal`; an unreachable AniList shows the error state instead of crashing.
3. Rapid episode/audio switches: a slow old response must never overwrite the newer selection.
4. A failing stream: exactly one `fresh=1` retry, then a visible error (no retry loop).
5. A provider with several qualities, then a provider switch: quality index resets, so no out-of-range stream is selected.

---

### Task 1: TryEmbed pure helpers

**Files:**
- Create: `src/api/tryembed.js`
- Test: `src/api/tryembed.test.js`

**Interfaces:**
- Produces:
  - `b64url(value: string): string`
  - `hlsProxyUrl(base: string, url: string): string` (returns `''` for an empty url)
  - `tryEmbedUrl({ base, anilistId, episode, audio = 'sub', server = null, fresh = false }): string`
  - `captionToSubtitle(base: string, caption: object): { url, rawUrl, proxiedUrl, label, lang, kind: 'subtitles', isDefault }`
  - `normalizeProviders(base: string, data: unknown): Array<{ id, name, type, status, streams: Array<{ quality, height, url, proxyUrl, fallbackUrl }>, captions, thumbnails }>`

- [ ] **Step 1: Write the failing test**

```js
// src/api/tryembed.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { b64url, hlsProxyUrl, tryEmbedUrl, captionToSubtitle, normalizeProviders } from './tryembed.js';

test('b64url encodes UTF-8 and strips padding', () => {
  assert.equal(b64url('a/b?c=d'), 'YS9iP2M9ZA');
  assert.equal(b64url('é'), 'w6k');
});

test('hlsProxyUrl wraps a URL in the hls proxy', () => {
  assert.equal(hlsProxyUrl('https://api.example/', 'https://cdn.example/a.vtt'), `https://api.example/hls/${b64url('https://cdn.example/a.vtt')}`);
  assert.equal(hlsProxyUrl('https://api.example', ''), '');
});

test('tryEmbedUrl builds the episode path and optional query', () => {
  const base = 'https://api.example';
  assert.equal(tryEmbedUrl({ base, anilistId: 172463, episode: 12.5, audio: 'dub' }), 'https://api.example/tryembed/172463/12.5/dub');
  assert.equal(tryEmbedUrl({ base, anilistId: 1, episode: 2, server: 'tango', fresh: true }), 'https://api.example/tryembed/1/2/sub?server=tango&fresh=1');
});

test('captionToSubtitle proxies the caption and keeps the raw URL', () => {
  const base = 'https://api.example';
  const sub = captionToSubtitle(base, { label: 'English', lang: 'en', url: 'https://cdn.example/a.vtt', default: true });
  assert.equal(sub.proxiedUrl, hlsProxyUrl(base, 'https://cdn.example/a.vtt'));
  assert.equal(sub.rawUrl, 'https://cdn.example/a.vtt');
  assert.equal(sub.lang, 'en');
  assert.equal(sub.isDefault, true);
  assert.equal(sub.kind, 'subtitles');
});

test('normalizeProviders drops empty providers and fills a missing proxyUrl', () => {
  const base = 'https://api.example';
  const out = normalizeProviders(base, [
    { id: 'tango', name: 'Tango', type: 'hls', streams: [{ quality: 'Auto', url: 'https://cdn.example/a.m3u8' }], captions: [] },
    { id: 'dead', name: 'Dead', streams: [] },
    { id: 'empty', name: 'Empty', streams: [{ quality: 'Auto' }] },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'tango');
  assert.equal(out[0].streams[0].proxyUrl, hlsProxyUrl(base, 'https://cdn.example/a.m3u8'));
  assert.equal(out[0].captions.length, 0);
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `node --test src/api/tryembed.test.js`
Expected: FAIL — cannot find module `./tryembed.js` (or missing exports).

- [ ] **Step 3: Implement `src/api/tryembed.js`**

Rules:
- `b64url` must encode UTF-8 bytes, not UTF-16 code units, and strip `=` padding:

```js
export function b64url(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
```

- `hlsProxyUrl` strips a trailing slash from `base` and returns `${base}/hls/${b64url(url)}`.
- `tryEmbedUrl` strips a trailing slash, builds `/tryembed/{anilistId}/{episode}/{audio}`, and appends `server` then `fresh=1` via `URLSearchParams` (no `?` when both are absent).
- `captionToSubtitle` keeps the upstream `url` as `url` and `rawUrl`, sets `proxiedUrl` with `hlsProxyUrl`, labels with `caption.label || caption.lang || 'Subtitles'`, and sets `isDefault: !!caption.default`.
- `normalizeProviders` maps `data` (a provider array; non-arrays become `[]`), builds a stream's `proxyUrl` from its `url` when absent, drops streams with no `proxyUrl`, maps captions through `captionToSubtitle` and drops caption-less-URL entries, and drops providers with no id or no streams. `height` defaults to `null`, `quality` to `'Auto'`, `type` to `'hls'`.

- [ ] **Step 4: Run the test and verify it passes**

Run: `node --test src/api/tryembed.test.js`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add src/api/tryembed.js src/api/tryembed.test.js
git commit -m "feat(api): add TryEmbed response helpers"
```

---

### Task 2: API layer and config

**Files:**
- Modify: `src/api/apiService.js` (imports/consts at 1-12, `MEDIA_FIELDS` at 329, `normalizeAniListMedia` at 410, Streaming section at 798-889)
- Modify: `.env`

**Interfaces:**
- Consumes: `tryEmbedUrl`, `normalizeProviders` from Task 1.
- Produces:
  - `ANIME_API: string` (module-local)
  - `getTryEmbedStream({ anilistId, episode, audio = 'sub', server = null, fresh = false }): Promise<Provider[]>`
  - `resolveAniListId(anime): Promise<number>`
  - `normalizeAniListMedia(m).malId: string | null`

- [ ] **Step 1: Add the API base to `.env`**

Append below the existing line:

```
# TryEmbed streaming API base
VITE_ANIME_API_BASE=https://animeiapi.jshmlnd.space
```

- [ ] **Step 2: Update `apiService.js` imports and constants**

- Remove `import { repairProxiedUrl, probeHlsStream, swapHost } from './streamRepair';`
- Remove `import { collectSubtitleEntries } from '../utils/subtitleSources';`
- Remove the `../utils/videoTracks` import (only `englishOnly` was used here).
- Add `import { tryEmbedUrl, normalizeProviders } from './tryembed';`
- Add after `STREAM_API`:

```js
const ANIME_API = (import.meta.env && import.meta.env.VITE_ANIME_API_BASE) || 'https://animeiapi.jshmlnd.space';
```

- [ ] **Step 3: Carry `idMal` through AniList metadata**

Add `idMal` to `MEDIA_FIELDS` next to `id`, and in `normalizeAniListMedia` replace `malId: null` with:

```js
malId: m.idMal ? String(m.idMal) : null,
```

- [ ] **Step 4: Replace the old streaming functions**

In the Streaming section, delete `getTracksForEpisode` and `getEpisodeStream` entirely, and add:

```js
export async function resolveAniListId(anime) { ... }

export async function getTryEmbedStream({ anilistId, episode, audio = 'sub', server = null, fresh = false }) { ... }
```

Rules:
- `resolveAniListId`: return `parseInt(anime.aniId, 10)` when valid; else, when `anime.malId` is valid, run
  `post('query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { id } }', { idMal })` and return `data.Media.id`; otherwise throw `new Error('No AniList id for this title')`. No title-based guessing.
- `getTryEmbedStream`: throw the same error when `anilistId` is missing; build the URL with `tryEmbedUrl({ base: ANIME_API, ... })`; fetch with `fetchJSON(url, { timeout: 30000 })`; when `data.success` is false throw `data.details || data.error || 'No stream found'`; return `normalizeProviders(ANIME_API, data.data)` and throw `new Error('No playable stream found')` when it is empty. Do not retry inside this function.
- Update the file-header comment (lines 6-11) so it no longer advertises `/api/stream`.

- [ ] **Step 5: Verify**

Run each:
- `npm run lint` → no errors (unused imports would fail here).
- `npm run build` → succeeds.
- `grep -rn "api/stream\|getEpisodeStream" src` → no output.

- [ ] **Step 6: Commit**

```bash
git add .env src/api/apiService.js
git commit -m "feat(api): fetch streams from TryEmbed"
```

---

### Task 3: Remove the megaplay repair path

**Files:**
- Modify: `src/components/VideoPlayer.jsx:7,508`
- Delete: `src/api/streamRepair.js`, `src/api/streamRepair.test.js`, `test_streamRepair.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: nothing; the player keeps its existing `src`/`extSubtitles` contract.

- [ ] **Step 1: Remove the repair call from the player**

Delete `import { repairSegmentUrl } from '../api/streamRepair';` and the single line `context.url = repairSegmentUrl(context.url, src);` inside the xhr loader. Leave the surrounding loader logic untouched.

- [ ] **Step 2: Delete the module and its tests**

Run: `git rm src/api/streamRepair.js src/api/streamRepair.test.js test_streamRepair.mjs`

- [ ] **Step 3: Verify**

Run each:
- `node --test` → all remaining tests pass.
- `npm run lint` → no errors.
- `npm run build` → succeeds.

- [ ] **Step 4: Commit**

```bash
git commit -m "refactor: drop megaplay stream repair"
```

---

### Task 4: Provider and quality pickers in `ServerSelector`

**Files:**
- Modify: `src/components/ServerSelector.jsx`

**Interfaces:**
- Produces (new optional props on the default export):
  - `providers?: Array<{ id: string, name: string, type?: string }>`
  - `selectedProviderId?: string | null`
  - `onProviderSelect?: (provider) => void`
  - `qualities?: Array<{ index: number, label: string }>`
  - `selectedQualityIndex?: number`
  - `onQualitySelect?: (index: number) => void`

- [ ] **Step 1: Add the props with safe defaults**

`providers = []`, `selectedProviderId = null`, `onProviderSelect = null`, `qualities = []`, `selectedQualityIndex = 0`, `onQualitySelect = null`.

- [ ] **Step 2: Render the two new groups**

Inside the existing outer `space-y-3` container, after the SUB/DUB groups:

- Providers group (only when `providers.length`): header `Providers` with the existing `Server` icon; one button per provider showing `p.name`, active when `p.id === selectedProviderId`, `onClick={() => onProviderSelect?.(p)}`.
- Quality group (only when `qualities.length`): header `Quality` with the `Film` icon; one button per quality showing `q.label`, active when `q.index === selectedQualityIndex`, `onClick={() => onQualitySelect?.(q.index)}`.

Copy the existing group/button markup and classNames (lines 84-111) instead of refactoring the SUB/DUB block. Keep the `hasServers` early return: SUB/DUB are always supplied by the caller.

- [ ] **Step 3: Verify**

Run: `npm run lint`, then `npm run build`. Both must succeed. (The repo has no React test setup.)

- [ ] **Step 4: Commit**

```bash
git add src/components/ServerSelector.jsx
git commit -m "feat(ui): add provider and quality pickers"
```

---

### Task 5: Wire the TryEmbed model into `Watch`

**Files:**
- Modify: `src/pages/Watch.jsx`

**Interfaces:**
- Consumes: `getTryEmbedStream`, `resolveAniListId` (Task 2); `ServerSelector` props (Task 4).
- Produces: the player receives `src = selectedStream.proxyUrl` and `extSubtitles = provider.captions`.

- [ ] **Step 1: Update imports and remove the catalog-stream plumbing**

- Import `getTryEmbedStream` and `resolveAniListId`; stop importing `getEpisodeStream` and `getTracksForEpisode`.
- Delete the `currentEpEntry` memo and its comment. Keep `episodesList` for prev/next.
- Delete the `stream` state (`const [stream, setStream] = useState(null)`) and every `setStream(...)` call; `stream` becomes derived in Step 3.

- [ ] **Step 2: Replace track/audio state**

- Keep `track`. Replace the `availableTracks`/`effectiveTrack` memos with:
  `const effectiveTrack = track === 'dub' ? 'dub' : 'sub';`
- Add: `const [providers, setProviders] = useState([]);`, `const [providerId, setProviderId] = useState(null);`, `const [qualityIndex, setQualityIndex] = useState(0);`
- Replace the `servers` memo with a constant-shaped memo:

```js
const servers = useMemo(() => ({
  sub: [{ id: 'sub', linkId: 'sub', name: 'TryEmbed', type: 'sub', track: 'sub' }],
  dub: [{ id: 'dub', linkId: 'dub', name: 'TryEmbed', type: 'dub', track: 'dub' }],
}), []);
```

`selectedServer` stays `servers[effectiveTrack]?.[0] || null`.

- [ ] **Step 3: Derive the selected stream**

```js
const provider = providers.find((p) => p.id === providerId) || providers[0] || null;
const qualities = provider?.streams || [];
const selectedStream = qualities[qualityIndex] || qualities[0] || null;
const stream = selectedStream
  ? { m3u8: selectedStream.proxyUrl, subtitles: provider.captions, intro: null, outro: null }
  : null;
```

`hasStream` stays `!!stream?.m3u8`.

- [ ] **Step 4: Rewrite `fetchStream`**

Signature: `fetchStream({ fresh = false, server = null } = {})`.

- Keep the `streamReqRef` sequence guard. At the start: set loading, clear error, `setProviders([])`, `setQualityIndex(0)`, `setProviderId(server)`.
- Resolve the AniList id once per anime with a ref cache `{ key, id }`: reuse when `key === anime.id`, otherwise `await resolveAniListId(anime)` and store.
- Run at most two attempts: attempt 0 with `fresh` as passed, attempt 1 with `fresh: true`; `server` is passed through both. On success store the list, and select `server` if it is in the list, else keep the current provider if still present, else the first provider. Re-throw the last error when both attempts fail.
- Only the latest request may update state (guard every setter with the existing `req === streamReqRef.current` check).
- Dependencies: `[anime, episode, effectiveTrack]`.

- [ ] **Step 5: Update effect and handlers**

- Fetch effect: keep the `setTimeout(fetchStream, 0)` pattern, deps `[anime, episode, effectiveTrack, fetchStream]` (drop `currentEpEntry`).
- Add `handleProviderSelect(p)`: `setProviderId(p.id); setQualityIndex(0);`
- Add `handleQualitySelect(i)`: `setQualityIndex(i);`

- [ ] **Step 6: Update `ServerSelector` and `VideoPlayer` props**

`ServerSelector` gets, alongside the existing props:

```jsx
providers={providers.map((p) => ({ id: p.id, name: p.name, type: p.type }))}
selectedProviderId={provider?.id || null}
onProviderSelect={handleProviderSelect}
qualities={qualities.map((s, i) => ({ index: i, label: s.quality || (s.height ? `${s.height}p` : `Stream ${i + 1}`) }))}
selectedQualityIndex={qualityIndex}
onQualitySelect={handleQualitySelect}
```

`VideoPlayer`:

- `key={`${anime.id}-${episode}-${effectiveTrack}-${provider?.id || 'none'}-${qualityIndex}`}`
- drop `intro` and `outro`
- `onStreamRefresh={() => fetchStream({ fresh: true, server: provider?.id || null })}`

- [ ] **Step 7: Verify**

Run: `npm run lint`, `npm run build`, `node --test`. All must pass.

Manual check (dev server, human): open an AniList title, play an episode (video + English subtitles), toggle DUB, switch provider and quality, switch to a provider with several qualities and confirm the quality selection resets, switch episodes rapidly while loading and confirm the newest episode wins, open a MAL-routed title, and confirm a failed stream retries once and then shows the error.

- [ ] **Step 8: Commit**

```bash
git add src/pages/Watch.jsx
git commit -m "feat(watch): play streams through TryEmbed"
```

---

### Task 6: Deploy docs and final verification

**Files:**
- Modify: `README.md:27`

- [ ] **Step 1: Document the new env var**

Keep the Heroku block, adding one line:

```bash
heroku config:set VITE_ANIME_API_BASE=https://animeiapi.jshmlnd.space
```

- [ ] **Step 2: Final verification**

Run each:
- `node --test` → all tests pass, including `src/api/tryembed.test.js`.
- `npm run lint` → no errors.
- `npm run build` → succeeds.
- `grep -rn "api/stream\|streamRepair\|getEpisodeStream" src` → no output.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: note the TryEmbed API base"
```
