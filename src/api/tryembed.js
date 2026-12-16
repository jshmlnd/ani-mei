// Pure helpers for the TryEmbed streaming API. No imports so node:test can
// load this module directly; the player only ever receives proxy URLs.

export function b64url(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function stripTrailingSlash(base) {
  return String(base || '').replace(/\/+$/, '');
}

export function hlsProxyUrl(base, url) {
  if (!url) return '';
  return `${stripTrailingSlash(base)}/hls/${b64url(url)}`;
}

export function tryEmbedUrl({ base, anilistId, episode, audio = 'sub', server = null, fresh = false }) {
  const path = `${stripTrailingSlash(base)}/tryembed/${anilistId}/${episode}/${audio}`;
  // challenge=1: the Worker hands us its proof-of-work instead of solving it
  // (solving there exceeds the Cloudflare CPU limit → 503 error 1102, no CORS).
  const params = new URLSearchParams({ challenge: '1' });
  if (server) params.set('server', server);
  if (fresh) params.set('fresh', '1');
  return `${path}?${params}`;
}

export function leadingZeroBits(bytes) {
  let zeros = 0;
  for (const b of bytes) {
    if (b) return zeros + Math.clz32(b) - 24;
    zeros += 8;
  }
  return zeros;
}

// Solve a /tryembed challenge { pre, bits }: find n with sha256(pre(n)) having
// `bits` leading zero bits. ~65k hashes for bits=16, batched to keep it fast.
export async function solvePow({ pre, bits }) {
  const fn = new Function(`return (${pre})`)();
  const enc = new TextEncoder();
  for (let n = 0; ; n += 512) {
    const hashes = await Promise.all(
      Array.from({ length: 512 }, (_, i) => crypto.subtle.digest('SHA-256', enc.encode(fn(n + i)))),
    );
    for (let i = 0; i < hashes.length; i++) {
      if (leadingZeroBits(new Uint8Array(hashes[i])) >= bits) return n + i;
    }
  }
}

export function captionToSubtitle(base, caption) {
  const url = caption?.url || '';
  return {
    url,
    rawUrl: url,
    proxiedUrl: hlsProxyUrl(base, url),
    label: caption?.label || caption?.lang || 'Subtitles',
    lang: caption?.lang || '',
    kind: 'subtitles',
    isDefault: !!caption?.default,
  };
}

export function normalizeProviders(base, data) {
  if (!Array.isArray(data)) return [];
  return data
    .map((provider) => {
      const streams = (Array.isArray(provider?.streams) ? provider.streams : [])
        .map((stream) => ({
          quality: stream?.quality || 'Auto',
          height: stream?.height ?? null,
          url: stream?.url || '',
          proxyUrl: stream?.proxyUrl || (stream?.url ? hlsProxyUrl(base, stream.url) : ''),
          fallbackUrl: stream?.fallbackUrl || null,
        }))
        .filter((stream) => stream.proxyUrl);
      const captions = (Array.isArray(provider?.captions) ? provider.captions : [])
        .filter((caption) => caption?.url)
        .map((caption) => captionToSubtitle(base, caption));
      return {
        id: provider?.id ?? null,
        name: provider?.name || provider?.id || '',
        type: provider?.type || 'hls',
        status: provider?.status ?? null,
        streams,
        captions,
        thumbnails: provider?.thumbnails ?? null,
      };
    })
    .filter((provider) => provider.id && provider.streams.length);
}
