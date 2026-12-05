// Self-healing for megaplay HLS streams whose pinned CDN host has rotated.
//
// Why this exists: the backend resolves each episode to an m3u8 URL pinned to a
// specific CDN host (e.g. https://ncdn.imgnex.top/anime/<data>/<hash>/master.m3u8
// with proxy_url = .../api/proxy/m3u8?token=...). When megaplay rotates its CDN
// fleet (e.g. ncdn.imgnex.top -> xdw5v.qeltrix.top), every previously-fine URL
// starts returning "Upstream m3u8 error: 404" through the proxy even though the
// file is alive on the new host at the SAME path. Verified 2026-09-30:
//   - old host with provider Referer -> openresty "404 Not Found" (file gone)
//   - new host (from megaplay's /lib/check_domain.json "fallback" field) -> 200
//   - worker proxy supports ?url= directly (no token needed) for m3u8 and vtt
//
// The health list is served with Access-Control-Allow-Origin: *, so the browser
// can fetch it directly. Flow per URL: HEAD-probe via the Worker proxy -> on
// failure fetch check_domain.json -> rebuild the URL on the healthy host ->
// probe again -> return the first URL that verifies.

const STREAM_REPAIR_TIMEOUT_MS = 8000;
// The healthy host changes only when megaplay rotates its fleet — cache it so
// healing one episode's m3u8 + several subtitle URLs shares a single lookup.
const HEALTH_TTL_MS = 5 * 60 * 1000;
let healthCache = { host: null, expires: 0 };

function withTimeout(ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, done: () => clearTimeout(t) };
}

// Head request through the Worker's proxy — it fetches the upstream file with
// the Referer headers the CDN requires, so 200 = the file is alive upstream.
async function probeUpstream(url) {
  if (!url) return false;
  const { signal, done } = withTimeout(STREAM_REPAIR_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'HEAD', signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    done();
  }
}

// First non-comment line of an m3u8 — the variant playlist on a master, a
// segment on a child playlist. The Worker rewrites every URI to an absolute
// proxied URL, so no URL resolution is needed.
export function firstUriLine(text) {
  for (const line of String(text).split('\n')) {
    const t = line.trim();
    if (t && !t.startsWith('#')) return t;
  }
  return '';
}

// Walk the manifest chain exactly as the player will: master -> variant ->
// first segment (HEAD). A dying CDN often still serves manifests while its
// SEGMENT host 403s — probing only the manifest calls that stream "healthy"
// and the player then hits a wall of ts 403s. Verifying the last hop makes
// healing actually detect and repair the broken state.
export async function probeHlsStream(url) {
  let current = url;
  for (let hop = 0; hop < 3; hop++) {
    if (!current) return false;
    const { signal, done } = withTimeout(STREAM_REPAIR_TIMEOUT_MS);
    try {
      const res = await fetch(current, { method: hop === 2 ? 'HEAD' : 'GET', signal });
      if (!res.ok) return false;
      if (hop === 2) return true; // segment head 200 — chain is healthy
      current = firstUriLine(await res.text());
    } catch {
      return false;
    } finally {
      done();
    }
  }
  return false;
}

// Megaplay's live CDN-fleet health list: { fallback: "host", failed: [], ... }.
// Served with permissive CORS so this works straight from the browser.
export async function fetchCdnHealth() {
  if (healthCache.expires > Date.now()) return healthCache.host;
  const { signal, done } = withTimeout(STREAM_REPAIR_TIMEOUT_MS);
  try {
    const res = await fetch(`https://megaplay.buzz/lib/check_domain.json?cache_burst=${Date.now()}`, { signal });
    if (!res.ok) return null;
    const data = await res.json();
    const fallback = typeof data?.fallback === 'string' ? data.fallback : '';
    const host = fallback && /^[a-z0-9.-]+$/i.test(fallback) ? fallback : null;
    healthCache = { host, expires: Date.now() + HEALTH_TTL_MS };
    return host;
  } catch {
    return null; // don't cache failures — the next call may succeed
  } finally {
    done();
  }
}

// Swap only the origin of an absolute URL; path/search/hash are preserved.
export function swapHost(url, newHost) {
  try {
    const u = new URL(url);
    u.host = newHost;
    return u.toString();
  } catch {
    return url;
  }
}

function decodeToken(token) {
  const base64 = token.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
  return Array.from(binary, (c, i) => String.fromCharCode(c.charCodeAt(0) ^ (0x5a + i % 31))).join('');
}

function encodeToken(raw) {
  const binary = Array.from(raw, (c, i) => String.fromCharCode(c.charCodeAt(0) ^ (0x5a + i % 31))).join('');
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// A repaired manifest can still contain a cached, dead segment host. The same
// segment path is available on the healthy manifest host; retain the Worker's
// token so its media processing stays intact.
export function repairSegmentUrl(segmentUrl, manifestUrl) {
  try {
    const rawManifest = new URL(manifestUrl).searchParams.get('url');
    if (!rawManifest) return segmentUrl;
    const healthyHost = new URL(rawManifest).host;
    const segment = new URL(segmentUrl);
    const token = segment.searchParams.get('token');
    if (!segment.pathname.endsWith('/api/proxy/ts') || !token) return segmentUrl;
    const rawSegment = decodeToken(token);
    if (new URL(rawSegment).host === healthyHost) return segmentUrl;
    segment.searchParams.set('token', encodeToken(swapHost(rawSegment, healthyHost)));
    return segment.toString();
  } catch {
    return segmentUrl;
  }
}

// Verify `probeUrl` (the backend's token-proxied URL); if the upstream file is
// gone, rebuild the URL on megaplay's currently-healthy CDN host using
// `rebuild(healthyHost)` and verify that too. `probe` defaults to a HEAD on
// the manifest; video streams pass probeHlsStream to also verify segments.
// Returns the first working URL. If the manifest is live but its cached segment
// host is dead, keep the repaired manifest so the player can repair that host.
export async function repairProxiedUrl({ probeUrl, probe = probeUpstream, rebuild }) {
  if (!probeUrl) return null;
  if (await probe(probeUrl)) return probeUrl;

  const healthyHost = await fetchCdnHealth();
  if (!healthyHost) return null;

  try {
    const candidate = rebuild(healthyHost);
    if (candidate && candidate !== probeUrl) {
      if (await probe(candidate)) return candidate;
      if (probe !== probeUpstream && (await probeUpstream(candidate))) return candidate;
    }
  } catch {
    return null;
  }
  return null;
}
