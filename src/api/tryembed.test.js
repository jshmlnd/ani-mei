import test from 'node:test';
import assert from 'node:assert/strict';
import { b64url, hlsProxyUrl, tryEmbedUrl, captionToSubtitle, normalizeProviders, solvePow, leadingZeroBits } from './tryembed.js';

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
  assert.equal(tryEmbedUrl({ base, anilistId: 172463, episode: 12.5, audio: 'dub' }), 'https://api.example/tryembed/172463/12.5/dub?challenge=1');
  assert.equal(tryEmbedUrl({ base, anilistId: 1, episode: 2, server: 'tango', fresh: true }), 'https://api.example/tryembed/1/2/sub?challenge=1&server=tango&fresh=1');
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

test('leadingZeroBits counts leading zero bits of a digest', () => {
  assert.equal(leadingZeroBits(new Uint8Array([0xff])), 0);
  assert.equal(leadingZeroBits(new Uint8Array([0x0f])), 4);
  assert.equal(leadingZeroBits(new Uint8Array([0, 0x01])), 15);
  assert.equal(leadingZeroBits(new Uint8Array([0, 0])), 16);
});

test('solvePow finds the first nonce meeting the target', async () => {
  const pre = 'function(n){var x=n>>>0;x=Math.imul(x,54680993)>>>0;x=Math.imul(x,4002603551)>>>0;x=(x^(x>>>3))>>>0;x=(x^708761018)>>>0;x=(x^(x>>>13))>>>0;return "59a9bca6f40ed9c5"+"|"+x+":"+n}';
  // 154439 is the nonce the API's own solver finds for this challenge
  assert.equal(await solvePow({ pre, bits: 16 }), 154439);
});
