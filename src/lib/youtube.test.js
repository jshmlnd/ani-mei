import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeLink, validYt, youtubeErrorMessage } from './youtube.js';

const V = '7JUTF_faWKE';
const L = 'PLwLSw1_eDZl10YPPR7qDsVf10wZfYnIMK';

test('parses a watch link with a playlist', () => {
  assert.deepEqual(
    parseYouTubeLink(`https://www.youtube.com/watch?v=${V}&list=${L}&index=1`),
    { v: V, list: L },
  );
});

test('parses short, embed, shorts and playlist-only links', () => {
  assert.deepEqual(parseYouTubeLink(`https://youtu.be/${V}`), { v: V, list: null });
  assert.deepEqual(parseYouTubeLink(`https://www.youtube.com/embed/${V}`), { v: V, list: null });
  assert.deepEqual(parseYouTubeLink(`https://www.youtube.com/shorts/${V}`), { v: V, list: null });
  assert.deepEqual(parseYouTubeLink(`https://www.youtube.com/playlist?list=${L}`), { v: null, list: L });
});

test('rejects hostile, foreign and malformed links', () => {
  for (const bad of [
    'javascript:alert(1)',
    `https://evil.com/watch?v=${V}`,
    `https://www.youtube.com.evil.com/watch?v=${V}`,
    'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/watch?v=${V}x`,
    '',
    'not a link',
  ]) assert.equal(parseYouTubeLink(bad), null, bad);
});

test('validYt keeps valid parts and drops invalid ones', () => {
  assert.deepEqual(validYt({ v: V, list: 'bad' }), { v: V, list: null });
  assert.deepEqual(validYt({ v: null, list: L }), { v: null, list: L });
  assert.equal(validYt({ v: null, list: null }), null);
  assert.equal(validYt({ v: '<script>', list: 'x' }), null);
  assert.equal(validYt('x'), null);
  assert.equal(validYt(null), null);
});

test('embed errors get plain messages', () => {
  assert.equal(youtubeErrorMessage(101), "This video can't be embedded here");
  assert.equal(youtubeErrorMessage(150), "This video can't be embedded here");
  assert.equal(youtubeErrorMessage(100), "This video can't be embedded here");
  assert.equal(youtubeErrorMessage(2), "That YouTube link isn't valid");
  assert.equal(youtubeErrorMessage(5), "YouTube couldn't play this video in the embedded player");
  assert.equal(youtubeErrorMessage(999), "YouTube couldn't play this video");
});
