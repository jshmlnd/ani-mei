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
  const params = new URLSearchParams();
  if (server) params.set('server', server);
  if (fresh) params.set('fresh', '1');
  const query = params.toString();
  return query ? `${path}?${query}` : path;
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
