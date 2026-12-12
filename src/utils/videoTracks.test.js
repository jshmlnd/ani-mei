import test from 'node:test';
import assert from 'node:assert/strict';
import { getExternalSubtitleIndex, findSubtitleOption, pickInitialSubtitle, preferredAudioIndex, englishOnly, sameLanguageIndexes, pickFullestIndex } from './videoTracks.js';

test('identifies the selected external subtitle for native fullscreen', () => {
  const options = [
    { kind: 'hls', index: 0 },
    { kind: 'ext', index: 2 },
  ];

  assert.equal(getExternalSubtitleIndex(1, options), 2);
  assert.equal(getExternalSubtitleIndex(0, options), -1);
  assert.equal(getExternalSubtitleIndex(-1, options), -1);
});

test('external selection survives HLS tracks being prepended', () => {
  const sel = { kind: 'ext', index: 0 };
  const before = [{ kind: 'ext', index: 0 }];
  const after = [{ kind: 'hls', index: 0 }, { kind: 'hls', index: 1 }, { kind: 'ext', index: 0 }];
  assert.equal(findSubtitleOption(sel, before), 0);
  assert.equal(findSubtitleOption(sel, after), 2);
  assert.equal(findSubtitleOption(null, after), -1);
});

test('initial subtitle prefers default, then English, then first', () => {
  assert.equal(pickInitialSubtitle([]), -1);
  assert.equal(pickInitialSubtitle([{ label: 'Arabic' }, { label: 'English' }]), 1);
  assert.equal(pickInitialSubtitle([{ label: 'Arabic' }, { lang: 'en' }]), 1);
  assert.equal(pickInitialSubtitle([{ label: 'English' }, { label: 'Spanish', isDefault: true }]), 1);
  assert.equal(pickInitialSubtitle([{ label: 'Arabic' }, { label: 'Spanish' }]), 0);
});

test('englishOnly keeps English tracks, or everything when none is English', () => {
  const tracks = [{ label: 'Arabic (Dialogue)' }, { label: 'English (Signs & Songs)' }, { label: 'English (Dialogue)' }, { lang: 'eng', label: 'x' }];
  assert.deepEqual(englishOnly(tracks).map((t) => t.label), ['English (Signs & Songs)', 'English (Dialogue)', 'x']);
  assert.deepEqual(englishOnly([{ label: 'Subtitles' }]), [{ label: 'Subtitles' }]);
  assert.deepEqual(englishOnly([{ name: 'English' }, { name: 'French' }], (s) => ({ label: s.name })), [{ name: 'English' }]);
  assert.deepEqual(englishOnly(undefined), []);
});

test('initial subtitle skips a default Signs & Songs track for real dialogue', () => {
  const tracks = [
    { label: 'Japanese (Dialogue (SDH))' },
    { label: 'English (Signs & Songs)', isDefault: true },
    { label: 'English (Dialogue)' },
  ];
  assert.equal(pickInitialSubtitle(tracks), 2);
  assert.equal(pickInitialSubtitle([{ label: 'X', url: '/track_3_Signs___Songs_eng.vtt', isDefault: true }, { label: 'English' }]), 1);
  // only signs-only tracks: still pick one rather than none
  assert.equal(pickInitialSubtitle([{ label: 'English (Signs & Songs)', isDefault: true }]), 0);
});

test('sameLanguageIndexes groups tracks by primary language', () => {
  const tracks = [{ lang: 'en' }, { lang: 'en-US' }, { lang: 'es' }, {}];
  assert.deepEqual(sameLanguageIndexes(tracks, 0), [0, 1]);
  assert.deepEqual(sameLanguageIndexes(tracks, 2), [2]);
  assert.deepEqual(sameLanguageIndexes(tracks, 3), [3]);
});

test('pickFullestIndex upgrades only when another track is clearly fuller', () => {
  const counts = { 0: 14, 1: 333, 2: 20 };
  assert.equal(pickFullestIndex([0, 1, 2], counts, 0), 1); // signs-only default -> dialogue
  assert.equal(pickFullestIndex([0, 2], counts, 2), 2); // +6 cues is not clear enough
  assert.equal(pickFullestIndex([0], counts, 0), 0);
  assert.equal(pickFullestIndex([0, 1], counts, 1), 1);
});

test('preferredAudioIndex picks Japanese for sub and English for dub', () => {
  const tracks = [{ lang: 'en', name: 'English' }, { lang: 'ja', name: 'Japanese' }];
  assert.equal(preferredAudioIndex(tracks, 'sub'), 1);
  assert.equal(preferredAudioIndex(tracks, 'dub'), 0);
  assert.equal(preferredAudioIndex([{ lang: 'eng' }, { lang: 'jpn' }], 'sub'), 1);
  // untagged sub: anything not marked English
  assert.equal(preferredAudioIndex([{ name: 'English' }, { name: 'Original' }], 'sub'), 1);
  // single track or unknown mode: leave it alone
  assert.equal(preferredAudioIndex([{ lang: 'en' }], 'sub'), -1);
  assert.equal(preferredAudioIndex(tracks, null), -1);
});
