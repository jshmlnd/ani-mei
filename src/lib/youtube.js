// YouTube link handling for watch-together. Ids reach an iframe, so they are
// validated strictly here and again wherever they arrive (URL, peer message).

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_ID = /^[A-Za-z0-9_-]{10,64}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

const cleanV = (v) => (typeof v === 'string' && VIDEO_ID.test(v) ? v : null);
const cleanList = (l) => (typeof l === 'string' && LIST_ID.test(l) ? l : null);

export function validYt(value) {
  if (!value || typeof value !== 'object') return null;
  const v = cleanV(value.v);
  const list = cleanList(value.list);
  return v || list ? { v, list } : null;
}

export function parseYouTubeLink(text) {
  let url;
  try { url = new URL(String(text).trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !HOSTS.has(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const fromPath = url.hostname === 'youtu.be' ? parts[0] : ['embed', 'shorts'].includes(parts[0]) ? parts[1] : null;
  return validYt({ v: url.searchParams.get('v') ?? fromPath, list: url.searchParams.get('list') });
}

export function youtubeErrorMessage(code) {
  if ([100, 101, 150].includes(code)) return "This video can't be embedded here";
  if (code === 2) return "That YouTube link isn't valid";
  if (code === 5) return "YouTube couldn't play this video in the embedded player";
  return "YouTube couldn't play this video";
}
