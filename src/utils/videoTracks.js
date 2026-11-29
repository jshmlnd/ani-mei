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
