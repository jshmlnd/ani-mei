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
  /^en(g)?(-|$)/i.test(String(s?.lang || '')) || /^english\b/i.test(String(s?.label || '').trim());

// Only English subtitles are offered. If none can be identified as English
// (e.g. one unlabeled track), keep the list rather than leave the show bare.
export function englishOnly(tracks, describe = (s) => s) {
  const en = (tracks || []).filter((s) => isEnglish(describe(s)));
  return en.length ? en : tracks || [];
}

// Signs & Songs / forced tracks only cover on-screen text and lyrics, yet
// providers often flag them `default` — picking one shows no dialogue at all.
const isSignsOnly = (s) => /signs?\s*(&|and)?\s*songs?|\bforced\b/i.test(`${s?.label || ''} ${s?.url || ''}`.replace(/_+/g, ' '));

// Initial external track: the API's `default` flag, else English, else the
// first — among full dialogue tracks first, signs-only ones as a last resort.
export function pickInitialSubtitle(extSubtitles) {
  if (!extSubtitles?.length) return -1;
  const pick = (ok) => {
    const d = extSubtitles.findIndex((s) => ok(s) && s.isDefault);
    if (d >= 0) return d;
    const en = extSubtitles.findIndex((s) => ok(s) && isEnglish(s));
    return en >= 0 ? en : extSubtitles.findIndex(ok);
  };
  const full = pick((s) => !isSignsOnly(s));
  return full >= 0 ? full : pick(() => true);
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

// Caption files often ship several tracks for one language (full dialogue plus
// a signs-only track). Group the indexes that share a primary language code.
export function sameLanguageIndexes(tracks, index) {
  const lang = String(tracks?.[index]?.lang || '').slice(0, 2).toLowerCase();
  return (tracks || [])
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => String(t.lang || '').slice(0, 2).toLowerCase() === lang)
    .map(({ i }) => i);
}

// Some providers flag a signs-only track as default. Once the candidates are
// parsed, prefer another track only when it is clearly fuller (minGain cues),
// so two dialogue tracks with small differences keep the current selection.
export function pickFullestIndex(indexes, cueCounts, currentIndex, minGain = 20) {
  let best = currentIndex;
  for (const i of indexes || []) {
    if ((cueCounts?.[i] ?? 0) > (cueCounts?.[best] ?? 0)) best = i;
  }
  if (best === currentIndex) return currentIndex;
  return (cueCounts?.[best] ?? 0) >= (cueCounts?.[currentIndex] ?? 0) + minGain ? best : currentIndex;
}
