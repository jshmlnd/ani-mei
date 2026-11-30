import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVtt, findActiveCues } from './vtt.js';
import { collectSubtitleEntries } from './subtitleSources.js';

test('parses standard WebVTT with class/voice tags stripped', () => {
  const cues = parseVtt('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500 align:start\n<c.yellow>Hello</c> <v Hiraku>there</v>\n');
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, 1);
  assert.equal(cues[0].align, 'left');
  assert.equal(cues[0].lines[0].map((s) => s.text).join(''), 'Hello there');
});

test('parses header-less SRT payloads', () => {
  const cues = parseVtt('1\r\n00:00:01,000 --> 00:00:02,000\r\n{\\an8}<font color="#fff">Hi</font>\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n<i>Bye</i>\r\n');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].lines[0][0].text, 'Hi');
  assert.equal(cues[1].lines[0][0].italic, true);
  assert.equal(findActiveCues(cues, 3.5).length, 1);
});

test('rejects non-subtitle text', () => {
  assert.deepEqual(parseVtt('<html>error</html>'), []);
});

test('collects subtitles from any provider shape, skipping thumbnails', () => {
  const data = {
    tracks: [
      { file: 'https://x/eng.vtt', label: 'English', kind: 'captions' },
      { file: 'https://x/thumbnails.vtt', kind: 'thumbnails' },
    ],
  };
  assert.deepEqual(collectSubtitleEntries(data, null).map((s) => s.file), ['https://x/eng.vtt']);
  assert.equal(collectSubtitleEntries({ subtitles: { English: 'https://x/a.vtt' } }, null)[0].label, 'English');
  assert.equal(collectSubtitleEntries({ subtitles: [] }, { subtitles: ['https://x/b.vtt'] })[0].url, 'https://x/b.vtt');
  assert.equal(collectSubtitleEntries({ subtitles: [{ url: 'u' }], tracks: [{ url: 'u' }] }, null).length, 1);
});
