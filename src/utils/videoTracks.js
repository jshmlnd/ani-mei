export function getExternalSubtitleIndex(selectedSubtitle, subOptions) {
  const option = selectedSubtitle >= 0 ? subOptions[selectedSubtitle] : null;
  return option?.kind === 'ext' ? option.index : -1;
}

// Position of a { kind, index } selection inside the unified option list
// (HLS manifest tracks first, then external tracks). Selections are stored
// by identity rather than by list position because HLS tracks can appear
// after the player mounts and would otherwise shift every external index.
export function findSubtitleOption(selection, subOptions) {
  if (!selection) return -1;
  return subOptions.findIndex((o) => o.kind === selection.kind && o.index === selection.index);
}

const isEnglish = (s) =>
  /^en(-|$)/i.test(String(s?.lang || '')) || /^english\b/i.test(String(s?.label || '').trim());

// Initial external track: the API's `default` flag, else English, else the first.
export function pickInitialSubtitle(extSubtitles) {
  if (!extSubtitles?.length) return -1;
  const d = extSubtitles.findIndex((s) => s.isDefault);
  if (d >= 0) return d;
  const en = extSubtitles.findIndex(isEnglish);
  return en >= 0 ? en : 0;
}

// A SUB stream can carry both the Japanese and the English (dub) audio.
// hls.js honours the playlist's DEFAULT rendition, but Safari's own player
// picks the one matching the phone's language — English on most phones, so
// SUB played the dub. Pick the audio for the selected track explicitly.
const JA_AUDIO = (lang, name) => /^(ja|jpn)\b/i.test(lang || '') || /japan|日本/i.test(name || '');
const EN_AUDIO = (lang, name) => /^(en|eng)\b/i.test(lang || '') || /english|dub/i.test(name || '');
export function preferredAudioIndex(tracks, audioTrack) {
  if (!tracks?.length || tracks.length < 2) return -1;
  const want = audioTrack === 'dub' ? EN_AUDIO : audioTrack === 'sub' ? JA_AUDIO : null;
  if (!want) return -1;
  const i = tracks.findIndex((t) => want(t.lang, t.name));
  if (i >= 0) return i;
  // SUB with no language tags: anything that isn't marked English
  if (audioTrack === 'sub') return tracks.findIndex((t) => !EN_AUDIO(t.lang, t.name));
  return -1;
}
