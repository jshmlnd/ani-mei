import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaErrorMessage, streamErrorMessage } from './helpers.js';

test('ignores transient video error events without a MediaError', () => {
  assert.equal(mediaErrorMessage(null), null);
  assert.equal(mediaErrorMessage(undefined), null);
  assert.equal(
    mediaErrorMessage({ code: 4, message: 'DEMUXER_ERROR_COULD_NOT_OPEN' }),
    'Video cannot be played (error code 4: DEMUXER_ERROR_COULD_NOT_OPEN)',
  );
});

test('stream error message reports what the video host actually answered', () => {
  assert.equal(streamErrorMessage(429, 'fragLoadError'), 'The video host is busy (HTTP 429) — wait a few minutes, then try again');
  assert.equal(streamErrorMessage(403, 'fragLoadError'), 'Stream blocked by the video host (HTTP 403) — try a different server or episode');
  assert.equal(streamErrorMessage(0, 'fragLoadError'), 'Network error: fragLoadError');
  assert.equal(streamErrorMessage(0), 'Network error: connection failed');
});
