import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaErrorMessage } from './helpers.js';

test('ignores transient video error events without a MediaError', () => {
  assert.equal(mediaErrorMessage(null), null);
  assert.equal(mediaErrorMessage(undefined), null);
  assert.equal(
    mediaErrorMessage({ code: 4, message: 'DEMUXER_ERROR_COULD_NOT_OPEN' }),
    'Video cannot be played (error code 4: DEMUXER_ERROR_COULD_NOT_OPEN)',
  );
});
