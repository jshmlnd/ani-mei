# TryEmbed streaming integration

Date: 2026-12-12
Status: design, awaiting approval

## Intent

Anime playback in Animei currently goes through aniko-backend's Miruro-style
`/api/stream/...` endpoints, plus megaplay CDN self-healing. Those streaming
endpoints are dead. Streams now come from a single TryEmbed-backed endpoint on
the self-hosted animeiapi service:

```
GET {ANIME_API}/tryembed/{anilistId}/{episode}/{audio}
  audio  = sub | dub (default sub)
  server = provider id from a previous response (optional)
  fresh  = 1 bypasses the 120 s server cache (optional)
```

The frontend should play `proxyUrl` through hls.js (never the raw `url`), route
caption files through the same `/hls/{base64url(url)}` proxy, and expose the
providers and qualities the endpoint returns. Episode lists still come from
AniList metadata.

## Goals

- Play any anime episode through TryEmbed, with working HLS and subtitles.
- Resolve MAL/catalog titles to an AniList media id, because the endpoint only
  accepts AniList ids.
- Keep sub/dub switching, and add provider and quality pickers fed by the
  response.
- Retry once with `fresh=1` when a stream fails.
- Delete the old streaming path and the megaplay repair code it needed.
- Leave listings, search, metadata and episode lists unchanged.

## Non-goals

- Episode lists from TryEmbed (the endpoint returns none).
- Seek-bar thumbnails from `thumbnails` (the player has no such UI today).
- Intro/outro skipping (the endpoint returns none; both become null).
- Sharing provider/quality choices through watch-together (rooms sync episode
  and sub/dub only, as today).
- Keeping aniko streaming as a fallback.
- Migrating catalog *listing* endpoints to animeiapi (they are metadata, not
  streaming, and the new API has no catalog).

## Anti-goals

Things that would make this technically working but a failure:

- Feeding raw `url` to hls.js (it 403s without the TryEmbed referer).
- Offering a DUB button that silently plays sub audio.
- Breaking watch-together, which reads the `<video>` element and syncs
  `{ animeId, episode, track }`.
- Regressing catalog-backed metadata that listings still depend on.

## Constraints

- API base is configurable: `VITE_ANIME_API_BASE`, default
  `https://animeiapi.jshmlnd.space` (local Express: `http://localhost:3000`).
- `VITE_STREAM_API_BASE` (aniko) stays for catalog listing/detail metadata.
- Server responses are cached 120 s; `fresh=1` is used on retry.
- CORS is confirmed: the JSON API and the `/hls` proxy both answer with
  `Access-Control-Allow-Origin: *` (checked 2026-12-12).
- The existing `VideoPlayer` contract is kept: `src`, `extSubtitles`,
  `intro`, `outro`, `onStreamRefresh`.

## Approaches considered

- **A. In-place rewrite of `getEpisodeStream`.** Smallest diff, but only
  first-provider/auto-quality; no provider or quality picker.
- **B. Full TryEmbed model (chosen).** Keep the response's provider/stream
  model in `Watch`, add provider and quality selection, extend
  `ServerSelector`.
- **C. Separate `tryembed.js` service module.** Same UI work as B, one more
  indirection around the existing streaming code.

B was chosen: the endpoint already returns providers and multiple qualities,
and the spec describes switching between them. Pure helpers still live in a
small leaf module so they can be unit-tested without a bundler.

## Design

### 1. Pure TryEmbed helpers — `src/api/tryembed.js` (new)

No imports, so Node tests can load it directly.

- `b64url(value)` — UTF-8 safe base64url, used for `/hls/` URLs.
- `hlsProxyUrl(base, url)` → `${base}/hls/${b64url(url)}`.
- `tryEmbedUrl({ base, anilistId, episode, audio, server, fresh })` →
  `/tryembed/{id}/{episode}/{audio}` with `server` / `fresh=1` query params.
- `captionToSubtitle(base, caption)` → the shape `VideoPlayer` already
  consumes: `{ url, rawUrl, proxiedUrl, label, lang, kind: 'subtitles',
  isDefault }`, where `proxiedUrl` is the `/hls/` URL and `url`/`rawUrl` stay the
  upstream URL for the player's existing proxied↔raw retry.
- `normalizeProviders(base, data)` → `[{ id, name, type, status, streams:
  [{ quality, height, url, proxyUrl, fallbackUrl }], captions, thumbnails }]`,
  dropping providers with no playable stream.

### 2. API layer — `src/api/apiService.js`

- Add `const ANIME_API = (import.meta.env && import.meta.env.VITE_ANIME_API_BASE)
  || 'https://animeiapi.jshmlnd.space'` (guarded so Node tests can import the
  leaf helpers; `STREAM_API` stays for catalog listings).
- Add `idMal` to `MEDIA_FIELDS` and map it in `normalizeAniListMedia` as
  `malId`, so AniList-routed titles carry both ids.
- New `getTryEmbedStream({ anilistId, episode, audio = 'sub', server = null,
  fresh = false })`:
  - fetch the URL from `tryEmbedUrl` with a 30 s timeout;
  - on `success: false`, throw `details || error`;
  - return `normalizeProviders(ANIME_API, data)`, throwing when empty.
  - No internal retry: the caller owns `fresh`.
- New `resolveAniListId(anime)`:
  - `aniId` present → return `Number(aniId)`;
  - else `malId` present → AniList GraphQL
    `Media(idMal: $idMal, type: ANIME) { id }`;
  - else throw `No AniList id for this title` (no title-based guessing: a
    wrong match is worse than no stream).
- Delete `getEpisodeStream` and the `streamRepair` import. Delete
  `getTracksForEpisode`: TryEmbed's audio is a parameter, so both tracks are
  always offered and a missing dub surfaces as an API error.

Live response checked on 2026-12-12:

```
{ success, cached, source, count, tookMs,
  data: [{ id, name, type, status,
           streams: [{ quality, height, url, fallbackUrl, proxyUrl, tokenUrl }],
           captions: [{ label, lang, url, format, default }],
           thumbnails }] }
```

`data` is the provider array, fields are camelCase, `proxyUrl` is absolute, and
captions are VTT.

### 3. Watch page — `src/pages/Watch.jsx`

State:

- `track` (`sub` | `dub`) stays; it becomes the `audio` parameter.
- `providers` (the response `data` array), `providerId`, `qualityIndex`.
- Existing `streamLoading` / `streamError` stay.

Derived selection:

- `provider = providers.find(p => p.id === providerId) || providers[0]`
- `qualities = provider?.streams || []`
- `stream = { m3u8: qualities[qualityIndex]?.proxyUrl ||
  hlsProxyUrl(ANIME_API, qualities[qualityIndex]?.url),
  subtitles: provider?.captions || [], intro: null, outro: null }`

`fetchStream({ fresh, server })`:

- Resolve the AniList id once per anime (cached in a ref) via
  `resolveAniListId`.
- First attempt normal; on failure a second attempt with `fresh=1` (and
  `server` when retrying a provider); then surface the error.
- Keep the existing request-sequence ref so a slow old episode cannot
  overwrite a newer one.
- On success store providers, select the requested/first provider, reset
  quality to 0.

Effects and handlers:

- Refetch on anime / episode / track change.
- Provider select: local switch when the provider is in the current
  response; reset quality.
- Quality select: local index switch; remount the player by adding
  provider/quality to its `key`.
- `onStreamRefresh` (fatal HLS error) → `fetchStream({ fresh: true,
  server: provider?.id })`.
- Remove the catalog-episode-id plumbing used only by the old stream call;
  keep `episodesList` for prev/next navigation.

### 4. Server selector — `src/components/ServerSelector.jsx`

Add optional sections alongside the existing sub/dub groups:

- `providers` + `selectedProviderId` + `onProviderSelect` (TryEmbed server
  names),
- `qualities` + `selectedQualityIndex` + `onQualitySelect` (stream labels from
  `quality` / `height`).

Same button styling and empty/error states. Sub/dub groups keep a single
entry named after the audio track.

### 5. Player cleanup — `src/components/VideoPlayer.jsx`

Remove the `repairSegmentUrl` import and its call in the xhr loader. Nothing
else changes: the new proxy rewrites playlist and segment URLs itself, and the
player already handles external subtitles through `proxiedUrl` first.

### 6. Deletions and config

- Delete `src/api/streamRepair.js`, `src/api/streamRepair.test.js`,
  `test_streamRepair.mjs`.
- `.env`: add `VITE_ANIME_API_BASE=https://animeiapi.jshmlnd.space`.
- README: replace the streaming-endpoint note with TryEmbed + the new env var.

### 7. Tests and verification

New `src/api/tryembed.test.js` (node:test, existing repo style):

- `b64url` encodes ASCII and non-ASCII and strips padding.
- `captionToSubtitle` builds `/hls/<base64url>` from a caption URL.
- `tryEmbedUrl` includes `server` and `fresh=1` only when asked.
- `normalizeProviders` drops providers without streams and keeps quality /
  caption metadata.

Then:

- `node --test src/api/tryembed.test.js`
- `npm run lint`
- `npm run build`
- Manual on the dev server: AniList title plays sub; dub toggle; provider and
  quality switches; subtitle renders; a forced failure retries once with
  `fresh=1`; a MAL-routed title resolves and plays; watch-together still
  syncs episode and track.

## Decisions made by the builder

- Captions keep the player's existing English-only filter.
- Quality defaults to index 0 (the API's order, usually Auto).
- `fallbackUrl` and the live response's extra `tokenUrl` are ignored.
  `proxyUrl` is always preferred; when it is missing the raw `url` is wrapped
  in `/hls/{base64url}` rather than handed to hls.js.
- The displayed episode number is passed to TryEmbed unchanged (1-based, the
  same number as `?ep=` and the episode selector). Catalog episode lists can
  have gaps, but inventing a second numbering would break resume links; a
  missing number surfaces as the API error instead.
- A title with neither AniList nor MAL id shows the existing "Stream
  unavailable" state instead of guessing by title.

## Risks

- DUB availability is unknown until requested; a missing dub shows the stream
  error while SUB stays available.
- MAL→AniList resolution depends on AniList GraphQL being reachable.
- The anixx edges can 403 under load; one `fresh=1` retry mitigates but cannot
  guarantee success.
