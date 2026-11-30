// Providers disagree on where subtitle tracks live in a stream response:
// `subtitles`, `tracks` (often mixed with a thumbnails sprite track),
// `captions`, or nested on the source object — as arrays of objects, bare URL
// strings, or a { label: url } map. Gather them all into one list of track
// objects so a shape change upstream doesn't silently drop every subtitle.

const NON_SUBTITLE_KINDS = new Set(['thumbnails', 'thumbnail', 'chapters', 'metadata']);

const urlOf = (s) => s.url || s.file || s.src || s.uri || s.proxy_url || s.proxyUrl || '';

function toList(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((s) => (typeof s === 'string' ? { url: s } : s)).filter((s) => s && typeof s === 'object');
  }
  if (typeof value === 'object') {
    // { English: "https://...vtt", ... }
    return Object.entries(value)
      .filter(([, v]) => typeof v === 'string')
      .map(([label, url]) => ({ url, label }));
  }
  return [];
}

export function collectSubtitleEntries(data, source) {
  const candidates = [data?.subtitles, data?.tracks, data?.captions, source?.subtitles, source?.tracks];
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    for (const s of toList(c)) {
      const kind = String(s.kind || '').toLowerCase();
      if (NON_SUBTITLE_KINDS.has(kind)) continue;
      const url = urlOf(s);
      if (!url || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(url) || /thumbnails?\.vtt/i.test(url)) continue;
      if (seen.has(url)) continue;
      seen.add(url);
      out.push(s);
    }
  }
  return out;
}
