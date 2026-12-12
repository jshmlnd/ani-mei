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
