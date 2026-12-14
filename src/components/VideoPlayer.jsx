import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import Hls from 'hls.js';
import { AlertTriangle, Play, Pause, SkipBack, SkipForward, VolumeX, Volume1, Volume2, Minimize2, Maximize2, Subtitles, Gauge, PictureInPicture, PictureInPicture2 } from '@/components/icons';
import SubtitleOverlay from './SubtitleOverlay';
import { parseVtt } from '../utils/vtt';
import { mediaErrorMessage, streamErrorMessage } from '../utils/helpers';
import { getExternalSubtitleIndex, findSubtitleOption, pickInitialSubtitle, preferredAudioIndex, englishOnly, sameLanguageIndexes, pickFullestIndex } from '../utils/videoTracks';

const hlsDescribe = (s) => ({ lang: s.lang, label: s.name });

const MAX_HLS_RETRIES = 2;

// Parsed-VTT cache keyed by subtitle URL (module-level so it survives
// episode remounts; capped inside ensureParsedCues).
const cueCache = new Map();

// Map a subtitle label to a BCP-47 language code for the <track> srclang attribute
const LANG_CODE_MAP = {
  english: 'en', spanish: 'es', indonesian: 'id', thai: 'th', portuguese: 'pt',
  french: 'fr', german: 'de', italian: 'it', arabic: 'ar', russian: 'ru',
  hindi: 'hi', malay: 'ms', vietnamese: 'vi', turkish: 'tr', japanese: 'ja',
  korean: 'ko', chinese: 'zh', dutch: 'nl', polish: 'pl', ukrainian: 'uk',
};

function langCodeFor(sub) {
  if (!sub) return 'en';
  if (sub.lang && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(sub.lang)) return sub.lang;
  const fromLabel = LANG_CODE_MAP[String(sub.label || '').toLowerCase().trim()];
  if (fromLabel) return fromLabel;
  return 'en';
}

const escapeCueText = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Parsed cue -> VTTCue payload text (keeps italic/bold/underline).
function cueToVttText(cue) {
  return cue.lines
    .map((segs) => segs.map((g) => {
      let t = escapeCueText(g.text);
      if (g.underline) t = `<u>${t}</u>`;
      if (g.bold) t = `<b>${t}</b>`;
      if (g.italic) t = `<i>${t}</i>`;
      return t;
    }).join(''))
    .join('\n');
}

// iOS / iPadOS (iPadOS reports a Mac UA but has touch). Every iOS browser
// is WebKit, so this covers Chrome/Firefox on iPhone too.
const IS_IOS = typeof navigator !== 'undefined' && (
  /iP(hone|od|ad)/.test(navigator.userAgent || '') ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
);

// Show parsed cues through a script-created TextTrack, so the browser itself
// draws them (iOS inline + native fullscreen, picture-in-picture). One track
// per subtitle file, reused; every other one is disabled. Returns false when
// the browser can't build cues, so the caller can fall back to the <track>.
// On-screen subtitle diagnostics: open any page with `subdebug` in the URL
// (remembered for the tab; `subdebug=0` turns it off). For debugging devices
// without a console, e.g. an iPhone in an in-app browser.
const SUB_DEBUG = (() => {
  if (typeof window === 'undefined') return false;
  try {
    const href = window.location.href;
    if (/subdebug=0/i.test(href)) { window.sessionStorage.removeItem('subdebug'); return false; }
    if (/subdebug/i.test(href)) window.sessionStorage.setItem('subdebug', '1');
    return window.sessionStorage.getItem('subdebug') === '1';
  } catch {
    return /subdebug/i.test(window.location.href);
  }
})();
const shortUrl = (u) => {
  try {
    const x = new URL(u, window.location.href);
    return x.host + x.pathname.slice(0, 24);
  } catch {
    return String(u).slice(0, 40);
  }
};

// Set once Safari's own HLS player fails to load a stream here, so later
// episodes go straight to hls.js instead of waiting on another failure.
let nativeHlsBroken = false;
const NATIVE_HLS_TIMEOUT_MS = 12000;

function showNativeCues(video, tracksRef, sub, cues) {
  const track = fillCueTrack(video, tracksRef, sub, cues);
  if (!track) return false;
  tracksRef.current.forEach((e) => {
    if (e.track !== track && e.track.mode !== 'disabled') e.track.mode = 'disabled';
  });
  track.mode = 'showing';
  return true;
}

// Create/refill the script track for `sub` without changing which track shows.
function fillCueTrack(video, tracksRef, sub, cues) {
  if (typeof VTTCue === 'undefined' || !video.addTextTrack) return null;
  try {
    const key = sub?.proxiedUrl || sub?.url || 'default';
    let entry = tracksRef.current.get(key);
    if (!entry) {
      const track = video.addTextTrack('subtitles', sub?.label || 'Subtitles', langCodeFor(sub || {}));
      entry = { track, cues: null };
      tracksRef.current.set(key, entry);
    }
    const { track } = entry;
    // hls.js clears the cues of every text track on the element when it
    // attaches/loads, so refill whenever the track no longer holds them all.
    if (entry.cues !== cues || !track.cues || track.cues.length !== cues.length) {
      track.mode = 'hidden';
      if (track.cues) {
        for (let i = track.cues.length - 1; i >= 0; i--) track.removeCue(track.cues[i]);
      }
      for (const c of cues) track.addCue(new VTTCue(c.start, c.end, cueToVttText(c)));
      entry.cues = cues;
      if (track.mode === 'hidden') track.mode = 'disabled';
    }
    return track;
  } catch {
    return null;
  }
}

function hideNativeCues(tracksRef) {
  tracksRef.current.forEach((e) => {
    try { if (e.track.mode !== 'disabled') e.track.mode = 'disabled'; } catch { /* ignore */ }
  });
}

// Native (<track>) cue lift in px from the bottom of the video.
// Controls hidden -> bottom-28 (112px); controls visible -> above the control bar.
const CUE_LIFT_CONTROLS_VISIBLE = 128;
const CUE_LIFT_CONTROLS_HIDDEN = 112;
// iOS draws cues natively over the video itself (no overlay), so only clear
// the phone-sized control bar while it is showing.
const CUE_LIFT_IOS_CONTROLS_VISIBLE = 72;

export default function VideoPlayer({
  src,
  poster,
  title,
  extSubtitles = [],
  intro = null,
  outro = null,
  onStreamRefresh = null,
  // 'sub' | 'dub' — which audio language to play when the stream has several
  audioTrack = null,
  // Watch-together reaches the <video> element through this.
  onVideoReady = null,
}) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [quality, setQuality] = useState(-1);
  const [availableLevels, setAvailableLevels] = useState([]);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isPip, setIsPip] = useState(false);
  const [subtitles, setSubtitles] = useState([]);
  // Selected subtitle as { kind: 'hls' | 'ext', index } (null = off). Stored
  // by identity, not list position: HLS manifest tracks are discovered after
  // mount and are listed first, which used to shift a positional selection
  // onto the wrong (unselected) HLS track and leave the screen blank.
  // Initial external track = API `default` flag, else English, else first.
  const [selectedSub, setSelectedSub] = useState(() => {
    const i = pickInitialSubtitle(extSubtitles);
    return i >= 0 ? { kind: 'ext', index: i } : null;
  });
  // True while the platform player owns the video (iOS native fullscreen,
  // picture-in-picture) — the DOM overlay is invisible there, so the
  // selected external <track> is rendered natively instead.
  const [nativePresentation, setNativePresentation] = useState(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showSubtitleMenu, setShowSubtitleMenu] = useState(false);
  // Popup menus open upward inside the player, which clips overflow: cap them
  // at the room above the clicked button and let them scroll.
  const [menuMaxH, setMenuMaxH] = useState(undefined);
  const fitMenu = (e) => {
    const box = containerRef.current?.getBoundingClientRect();
    if (box) setMenuMaxH(Math.max(120, e.currentTarget.getBoundingClientRect().top - box.top - 16));
  };
  // ext index -> true when both proxied + raw URLs failed to load
  const [failedSubs, setFailedSubs] = useState({});
  // ext index -> { status: 'loading' | 'ready' | 'error', cues: [] } for the custom renderer
  const [parsedTracks, setParsedTracks] = useState({});
  const parsedTracksRef = useRef(parsedTracks);
  const extSubtitlesRef = useRef(extSubtitles);
  useEffect(() => {
    onVideoReady?.(videoRef.current);
    return () => onVideoReady?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount/unmount only
  }, []);

  useEffect(() => {
    parsedTracksRef.current = parsedTracks;
    extSubtitlesRef.current = extSubtitles;
  }, [parsedTracks, extSubtitles]);
  // Script-created TextTracks fed from our parsed cues (subtitle url -> entry),
  // drawn by the browser itself. Don't depend on the <track> element's load.
  const nativeCueTracksRef = useRef(new Map());
  // Native HLS failed on this device: use hls.js (remembered for the session)
  const [nativeFailed, setNativeFailed] = useState(nativeHlsBroken);
  const nativeCleanupRef = useRef(null);
  const engineRef = useRef('');
  const dbgLogRef = useRef([]);
  const [dbgSnap, setDbgSnap] = useState([]);
  const dbg = useCallback((msg) => {
    if (!SUB_DEBUG) return;
    const t = new Date().toTimeString().slice(3, 8);
    dbgLogRef.current = [...dbgLogRef.current.slice(-11), `${t} ${msg}`];
  }, []);
  const lastSubtitleRef = useRef(null);
  const activeExternalSubtitleRef = useRef(-1);
  const nativeFullscreenSubtitleRef = useRef(-1);
  const retriedRef = useRef({});
  // Initial subtitle choice: some providers mark a signs-only track as
  // default, so once same-language tracks are parsed we may upgrade it.
  // A manual pick always wins.
  const autoPickedSubRef = useRef(false);
  const userPickedSubRef = useRef(false);
  const initialExtRef = useRef(pickInitialSubtitle(extSubtitles));
  const [doubleTapSide, setDoubleTapSide] = useState(null);
  const hideControlsTimer = useRef(null);
  const containerRef = useRef(null);
  const hlsStartedRef = useRef(false);
  const hlsTimeoutRef = useRef(null);
  const hlsRetryRef = useRef(0);
  const streamRefreshRef = useRef(false);
  const doubleTapTimerRef = useRef(null);
  const doubleTapCountRef = useRef(0);
  const lastTapTimeRef = useRef(0);
  // Timestamp of the last touch on the video area — used to suppress the
  // synthetic mouse `click` that mobile browsers fire after touchend, so a
  // tap toggles controls instead of also toggling playback.
  const lastVideoTouchRef = useRef(0);
  const isPlayingRef = useRef(false);
  const showControlsRef = useRef(true);

  // Unified subtitle list: HLS manifest tracks first, then external VTT tracks.
  // selectedSubtitle is the selection's index in this list (-1 = off), so
  // exactly one language ever shows instead of all of them at once.
  const subOptions = useMemo(() => {
    const opts = [];
    englishOnly(subtitles, hlsDescribe).forEach((s) => opts.push({
      key: `hls-${s.index}`,
      label: s.name || s.lang || `Track ${s.index + 1}`,
      kind: 'hls',
      index: s.index,
    }));
    extSubtitles.forEach((s, i) => opts.push({
      key: `ext-${s.url}-${i}`,
      label: s.label || (s.lang ? String(s.lang).toUpperCase() : `Subtitle ${i + 1}`),
      kind: 'ext',
      index: i,
    }));
    const seen = {};
    return opts.map((o) => {
      const n = (seen[o.label] = (seen[o.label] || 0) + 1);
      return n > 1 ? { ...o, label: `${o.label} ${n}` } : o;
    });
  }, [subtitles, extSubtitles]);
  const selectedSubtitle = findSubtitleOption(selectedSub, subOptions);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    showControlsRef.current = showControls;
  }, [showControls]);

  // HLS source contract: `src` is a TryEmbed proxy URL
  // (ANIME_API/hls/<base64url of the upstream m3u8>), from the stream's
  // `proxyUrl` or built with hlsProxyUrl when it has none. The proxy rewrites
  // playlist and segment URLs itself, so the browser loads `src` as-is.
  // Embed pages are never passed here.

  // Show only our own <track> element at activeExtIndex (-1 = hide all).
  // Uses el.track so HLS-managed TextTracks are never touched by index.
  const setExtVisible = useCallback((activeExt) => {
    const video = videoRef.current;
    if (!video) return;
    video.querySelectorAll('track').forEach((el, i) => {
      if (el.track) el.track.mode = i === activeExt ? 'showing' : 'hidden';
    });
  }, []);

  // Verify an external track actually loaded; on ERROR retry once with the
  // alternate URL (raw <-> proxied), then mark it failed so the menu shows it.
  const verifyTrack = useCallback((extIdx) => {
    const video = videoRef.current;
    if (!video) return;
    const check = (attempt) => {
      const el = video.querySelectorAll('track')[extIdx];
      const track = el?.track;
      if (!track || track.readyState !== 3) return; // 3 = ERROR
      const sub = extSubtitles[extIdx];
      const currentSrc = el.getAttribute('src') || '';
      const alt = attempt === 0 && sub ? (currentSrc === sub.proxiedUrl ? sub.rawUrl : sub.proxiedUrl) : '';
      if (alt && alt !== currentSrc && !retriedRef.current[extIdx]) {
        retriedRef.current[extIdx] = true;
        console.warn(`[subs] "${sub?.label}" failed to load, retrying with alternate URL`);
        el.setAttribute('src', alt);
        // Keep native hidden — the overlay renders cues — unless this <track>
        // is the one being shown (iOS fallback).
        track.mode = track.mode === 'showing' ? 'showing' : 'hidden';
        setTimeout(() => check(1), 4000);
      } else {
        console.warn(`[subs] "${sub?.label}" failed to load from ${currentSrc}`);
        setFailedSubs((p) => (p[extIdx] ? p : { ...p, [extIdx]: true }));
      }
    };
    check(0);
  }, [extSubtitles]);

  // Fetch + parse an external VTT track for the custom overlay renderer.
  // Tries the <track> element's current src first (verifyTrack may have
  // swapped it to the working alternate), then proxied, then raw URL.
  // Results are cached by URL; total failure marks the track failed (menu ⚠).
  const ensureParsedCues = useCallback((extIdx) => {
    const sub = extSubtitles[extIdx];
    if (!sub || failedSubs[extIdx]) return;
    const cacheKey = sub.proxiedUrl || sub.url;
    const cached = cacheKey ? cueCache.get(cacheKey) : null;
    if (cached) {
      setParsedTracks((p) => (p[extIdx]?.status === 'ready' ? p : { ...p, [extIdx]: cached }));
      return;
    }
    setParsedTracks((p) => (p[extIdx] ? p : { ...p, [extIdx]: { status: 'loading', cues: [] } }));
    const tryUrls = [];
    const elSrc = videoRef.current?.querySelectorAll('track')?.[extIdx]?.getAttribute('src');
    if (elSrc) tryUrls.push(elSrc);
    for (const u of [sub.proxiedUrl, sub.rawUrl, sub.url]) {
      if (u && !tryUrls.includes(u)) tryUrls.push(u);
    }
    (async () => {
      for (const u of tryUrls) {
        try {
          const res = await fetch(u);
          if (!res.ok) {
            dbg(`sub fetch HTTP ${res.status} ${shortUrl(u)}`);
            continue;
          }
          const body = await res.text();
          const cues = parseVtt(body);
          dbg(`sub fetched ${body.length}B -> ${cues.length} cues (${shortUrl(u)})`);
          // Unparseable payload: let the browser's own renderer try instead
          if (!cues.length) console.warn(`[subs] "${sub?.label}" had no cues our parser understood — using native rendering`);
          const entry = { status: cues.length ? 'ready' : 'empty', cues };
          if (cacheKey) {
            cueCache.set(cacheKey, entry);
            if (cueCache.size > 24) {
              cueCache.delete(cueCache.keys().next().value);
            }
          }
          setParsedTracks((p) => ({ ...p, [extIdx]: entry }));
          return;
        } catch (e) {
          dbg(`sub fetch failed: ${e?.message || e} ${shortUrl(u)}`);
        }
      }
      console.warn(`[subs] "${sub?.label}" could not be parsed from any URL`);
      setFailedSubs((p) => (p[extIdx] ? p : { ...p, [extIdx]: true }));
      setParsedTracks((p) => ({ ...p, [extIdx]: { status: 'error', cues: [] } }));
    })();
  }, [extSubtitles, failedSubs, dbg]);

  // On load, keep ALL native external cues hidden (the custom overlay renders
  // them instead) and kick off fetching+parsing for the initial track.
  // HLS manifest tracks are untouched and keep rendering natively.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || extSubtitles.length === 0) return;
    const initial = initialExtRef.current;
    let timer = null;
    autoPickedSubRef.current = false;
    // Parse every track in the initial track's language so a signs-only
    // default can be compared against the full dialogue track.
    for (const i of sameLanguageIndexes(extSubtitles, initial)) ensureParsedCues(i);
    const apply = () => {
      // iOS draws subtitles natively; its sync effect owns the track modes
      if (!IS_IOS) {
        video.querySelectorAll('track').forEach((el) => {
          if (el.track) el.track.mode = 'hidden';
        });
      }
      // Confirm the underlying track loaded; auto-retry with alternate URL on failure
      timer = setTimeout(() => verifyTrack(initial), 4000);
    };
    if (video.readyState >= 1) {
      apply();
    } else {
      video.addEventListener('loadedmetadata', apply, { once: true });
    }
    return () => {
      video.removeEventListener('loadedmetadata', apply);
      if (timer) clearTimeout(timer);
    };
  }, [src, extSubtitles, verifyTrack, ensureParsedCues]);

  // Some providers flag a signs-only track as default while the full
  // dialogue track sits beside it. Once the same-language tracks are parsed,
  // upgrade the initial choice unless the user picked one or the other track
  // is only marginally fuller.
  useEffect(() => {
    if (autoPickedSubRef.current || userPickedSubRef.current) return;
    if (selectedSub?.kind !== 'ext') return;
    const indexes = sameLanguageIndexes(extSubtitles, selectedSub.index);
    if (indexes.length < 2) return;
    const settled = (i) => parsedTracks[i] && parsedTracks[i].status !== 'loading';
    if (!indexes.every(settled)) return;
    const counts = {};
    for (const i of indexes) counts[i] = parsedTracks[i].cues.length;
    const best = pickFullestIndex(indexes, counts, selectedSub.index);
    if (best === selectedSub.index) return;
    autoPickedSubRef.current = true;
    dbg(`subs auto-pick #${best} (${counts[best]} cues) over #${selectedSub.index} (${counts[selectedSub.index]} cues)`);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- upgrade after the async parse settles
    setSelectedSub({ kind: 'ext', index: best });
  }, [parsedTracks, selectedSub, extSubtitles, dbg]);

const initHls = useCallback(() => {
    const video = videoRef.current;

    // Safari's own HLS player. `onFail` (if given) takes over when it can't
    // load the stream — e.g. the backend refusing Safari's media client — so
    // a failure falls back to hls.js in place instead of refetching the
    // stream (which would remount the player and fail again, forever).
    const playNatively = (v, onFail) => {
      engineRef.current = 'native';
      dbg('engine: native HLS');
      let settled = false;
      const cleanup = () => {
        settled = true;
        clearTimeout(timer);
        v.removeEventListener('loadedmetadata', onMeta);
        v.removeEventListener('error', onErr);
      };
      const onMeta = () => {
        if (settled) return;
        cleanup();
        hlsStartedRef.current = true;
        setIsLoading(false);
        v.play().catch(() => {});
      };
      const fail = () => {
        if (settled) return;
        cleanup();
        if (!onFail) return; // no fallback: the generic error handler reports it
        console.warn('[VideoPlayer] native HLS failed — falling back to hls.js');
        dbg(`native HLS failed (${v.error ? `code ${v.error.code}` : 'timeout'}) -> hls.js`);
        v.removeAttribute('src');
        v.load();
        onFail();
      };
      const onErr = () => fail();
      const timer = setTimeout(fail, NATIVE_HLS_TIMEOUT_MS);
      v.addEventListener('loadedmetadata', onMeta);
      v.addEventListener('error', onErr);
      // Safari exposes the HLS audio renditions as video.audioTracks
      const list = v.audioTracks;
      const pickNativeAudio = () => {
        if (!list) return;
        const tracks = [...list].map((t) => ({ lang: t.language, name: t.label }));
        const i = preferredAudioIndex(tracks, audioTrack);
        if (i < 0 || list[i].enabled) return;
        dbg(`audio -> #${i} ${tracks[i].name || ''} [${tracks[i].lang || '?'}]`);
        for (let k = 0; k < list.length; k++) list[k].enabled = k === i;
      };
      if (list?.addEventListener) {
        list.addEventListener('addtrack', pickNativeAudio);
        list.addEventListener('change', pickNativeAudio);
      }
      v.addEventListener('loadedmetadata', pickNativeAudio);
      const cleanupMeta = cleanup;
      nativeCleanupRef.current = () => {
        cleanupMeta();
        v.removeEventListener('loadedmetadata', pickNativeAudio);
        if (list?.removeEventListener) {
          list.removeEventListener('addtrack', pickNativeAudio);
          list.removeEventListener('change', pickNativeAudio);
        }
      };
      v.src = src;
    };

    if (!video) return;

    if (!src) {
      setError('No HLS stream available for this server — try a different server');
      setIsLoading(false);
      return;
    }

    if (hlsRef.current) {
      hlsRef.current.destroy();
    }
    hlsStartedRef.current = false;

    const isHlsSrc = src.includes('.m3u8') || src.includes('/m3u8') || src.includes('hls');

    if (!isHlsSrc) {
      setError('Stream format not supported on this server — try a different server');
      setIsLoading(false);
      return;
    }

    // iOS: let Safari play HLS itself. Its native fullscreen player (the only
    // real fullscreen on iPhone) reliably draws subtitle tracks for native
    // playback, unlike hls.js on ManagedMediaSource.
    if (IS_IOS && !nativeFailed && video.canPlayType('application/vnd.apple.mpegurl')) {
      playNatively(video, Hls.isSupported() ? () => {
        nativeHlsBroken = true;
        setError(null);
        setIsLoading(true);
        setNativeFailed(true); // re-runs initHls on the hls.js path
      } : null);
      return;
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        maxBufferLength: 15,
        maxMaxBufferLength: 60,
        startLevel: -1,
        startFragPrefetch: true,
        lowLatencyMode: false,
        backBufferLength: 0,
        highBufferWatchdogPeriod: 1,
        nudgeOffset: 0.1,
        nudgeMaxRetry: 3,
        enableWorker: true,
        enableSoftwareAES: true,
        handlePartialData: true,
        // Upstream CDN files 404/403 permanently when removed — don't
        // retry those internally (each retry is another 403 in the console).
        manifestLoadingMaxRetry: 1,
        levelLoadingMaxRetry: 2,
        fragLoadingMaxRetry: 1,
        subtitles: { enabled: true, default: false },
        renditionReport: { playlistType: 'EVENT' },
      });
      hlsRef.current = hls;
      engineRef.current = 'hls.js';
      dbg('engine: hls.js');

      const playUrl = src; // TryEmbed /hls proxy URL (see the source contract above)
      hls.loadSource(playUrl);
      try {
        hls.attachMedia(video);
      } catch (err) {
        console.error('[VideoPlayer] attachMedia failed:', err);
        setError('Failed to attach stream — try a different server');
        setIsLoading(false);
        return;
      }

      hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
        hlsStartedRef.current = true;
        hlsRetryRef.current = 0;
        if (hlsTimeoutRef.current) {
          clearTimeout(hlsTimeoutRef.current);
          hlsTimeoutRef.current = null;
        }
        const levels = data.levels.map((level, index) => ({
          index,
          height: level.height,
          width: level.width,
          bitrate: level.bitrate,
          label: level.height ? `${level.height}p` : `${Math.round(level.bitrate / 1000)}kbps`,
        }));
        setAvailableLevels(levels);
        // Parse subtitle tracks from manifest
        if (data.subtitleTracks?.length) {
          const subs = data.subtitleTracks.map((track, index) => ({
            index,
            lang: track.lang || 'und',
            name: track.name || track.lang || `Track ${index + 1}`,
            default: !!track.default,
          }));
          setSubtitles(subs);
          const defaultIdx = englishOnly(subs, hlsDescribe).find(s => s.default)?.index ?? -1;
          if (defaultIdx >= 0) {
            const sel = { kind: 'hls', index: defaultIdx };
            setSelectedSub(sel);
            lastSubtitleRef.current = sel;
            hls.subtitleTrack = defaultIdx;
            // Only the HLS default may show — hide any external VTT tracks
            video.querySelectorAll('track').forEach((el) => {
              if (el.track) el.track.mode = 'hidden';
            });
          }
        }
        setIsLoading(false);
        hls.currentLevel = -1;
        video.play().catch((err) => {
          if (err.name === 'AbortError' || err.name === 'NotAllowedError') return;
          console.error('[VideoPlayer] play() failed:', err);
          if (err.name === 'NotSupportedError') {
            setError('Stream format not supported — try a different server');
            setIsLoading(false);
          }
        });
      });

      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_, data) => {
        if (data.subtitleTracks?.length) {
          const subs = data.subtitleTracks.map((track, index) => ({
            index,
            lang: track.lang || 'und',
            name: track.name || track.lang || `Track ${index + 1}`,
            default: !!track.default,
          }));
          setSubtitles(subs);
        }
      });

      hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, (_, data) => {
        if (data.id >= 0) {
          const sel = { kind: 'hls', index: data.id };
          setSelectedSub(sel);
          lastSubtitleRef.current = sel;
        } else {
          // HLS subs turned off (e.g. because an external track was picked)
          // must not clear an external selection.
          setSelectedSub((prev) => (prev?.kind === 'hls' ? null : prev));
        }
      });

      const pickHlsAudio = () => {
        const tracks = (hls.audioTracks || []).map((t) => ({ lang: t.lang, name: t.name }));
        const i = preferredAudioIndex(tracks, audioTrack);
        if (i >= 0 && hls.audioTrack !== i) {
          dbg(`audio -> #${i} ${tracks[i].name || ''} [${tracks[i].lang || '?'}]`);
          hls.audioTrack = i;
        }
      };
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, pickHlsAudio);
      hls.on(Hls.Events.MANIFEST_PARSED, pickHlsAudio);

      hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
        setQuality(data.level);
      });

      hls.on(Hls.Events.ERROR, (_, data) => {
        const httpCode = data.response?.code ?? data.networkDetails?.status ?? 0;
        const isGone = httpCode === 403 || httpCode === 404 || httpCode === 410;
        if (isGone && onStreamRefresh && !streamRefreshRef.current) {
          streamRefreshRef.current = true;
          setError('Refreshing stream source...');
          setIsLoading(true);
          hls.destroy();
          onStreamRefresh();
          return;
        }

        if (data.fatal) {
          dbg(`hls fatal: ${data.type} ${data.details}`);
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR: {
              const isPlaylist = data.details === 'manifestLoadError' || data.details === 'levelLoadError';
              if (isGone) {
                // Removed/expired upstream file — retrying can't help, fail fast
                // so one error shows instead of a storm of ts 403s.
                setIsLoading(false);
                setError(
                  isPlaylist
                    ? `This episode's source was removed upstream (HTTP ${httpCode}) — try another episode`
                    : streamErrorMessage(httpCode)
                );
                hls.destroy();
                break;
              }
              if (data.details === 'manifestLoadError' || data.details === 'fragLoadError') {
                if (hlsRetryRef.current < MAX_HLS_RETRIES) {
                  hlsRetryRef.current++;
                  hls.startLoad();
                } else {
                  setIsLoading(false);
                  setError(streamErrorMessage(httpCode, data.details));
                  hls.destroy();
                }
              } else if (hlsRetryRef.current < MAX_HLS_RETRIES) {
                hlsRetryRef.current++;
                hls.startLoad();
              } else {
                setIsLoading(false);
                setError(streamErrorMessage(httpCode, data.details));
                hls.destroy();
              }
              break;
            }
            case Hls.ErrorTypes.MEDIA_ERROR:
              if (hlsRetryRef.current < MAX_HLS_RETRIES) {
                hlsRetryRef.current++;
                const wasPlaying = !video.paused;
                hls.recoverMediaError();
                // Reattaching the media pauses the element; resume if the error interrupted playback.
                if (wasPlaying) video.play().catch(() => {});
              } else {
                setError('Video decode error — try a different quality or server');
                hls.destroy();
              }
              break;
            default:
              setError(`Playback error: ${data.details || 'unknown'}`);
              hls.destroy();
              break;
          }
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // No MSE (older Safari, some in-app browsers): Safari plays HLS itself.
      playNatively(video, null);
    } else {
      setError('Your browser does not support HLS video playback');
      setIsLoading(false);
    }
  }, [onStreamRefresh, src, nativeFailed, dbg, audioTrack]);

  useEffect(() => {
    const t = setTimeout(initHls, 0);
    return () => {
      clearTimeout(t);
      if (nativeCleanupRef.current) {
        nativeCleanupRef.current();
        nativeCleanupRef.current = null;
      }
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (hlsTimeoutRef.current) {
        clearTimeout(hlsTimeoutRef.current);
        hlsTimeoutRef.current = null;
      }
    };
  }, [initHls]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    // Speed can change from outside (watch-together); keep the menu label honest.
    const onRateChange = () => setPlaybackRate(video.playbackRate);
    const onTimeUpdate = () => {
      setCurrentTime(video.currentTime);
      if (video.buffered.length > 0) {
        setBuffered(video.buffered.end(video.buffered.length - 1));
      }
    };
    const onDurationChange = () => setDuration(video.duration);
    const onWaiting = () => setIsLoading(true);
    const onCanPlay = () => setIsLoading(false);
    const onLoadedMetadata = () => {
      if (!hlsStartedRef.current) {
        hlsStartedRef.current = true;
        if (hlsTimeoutRef.current) {
          clearTimeout(hlsTimeoutRef.current);
          hlsTimeoutRef.current = null;
        }
      }
    };
    const onError = () => {
      const message = mediaErrorMessage(video.error);
      if (message) setError(message);
    };

    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ratechange', onRateChange);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('durationchange', onDurationChange);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('error', onError);

    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ratechange', onRateChange);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('durationchange', onDurationChange);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('error', onError);
    };
  }, [src]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onFullscreenChange = () => setIsFullscreen(!!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    document.addEventListener('mozfullscreenchange', onFullscreenChange);
    document.addEventListener('MSFullscreenChange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      document.removeEventListener('mozfullscreenchange', onFullscreenChange);
      document.removeEventListener('MSFullscreenChange', onFullscreenChange);
    };
  }, []);

  // Platform-owned presentation (iOS native fullscreen — entered by our button,
  // by rotation, or by an in-app browser that forbids inline playback — and
  // picture-in-picture) hides the DOM overlay, so render the selected
  // external track natively for as long as it lasts.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const enter = () => {
      setNativePresentation(true);
      dbg(`native presentation: ${video.webkitPresentationMode || 'fullscreen/pip'}`);
      if (IS_IOS) return; // the iOS track-sync effect keeps subtitles on
      const extIdx = activeExternalSubtitleRef.current;
      const parsed = extIdx >= 0 ? parsedTracksRef.current[extIdx] : null;
      if (parsed?.status === 'ready' && showNativeCues(video, nativeCueTracksRef, extSubtitlesRef.current[extIdx], parsed.cues)) {
        setExtVisible(-1);
      } else {
        setExtVisible(extIdx);
      }
      nativeFullscreenSubtitleRef.current = extIdx;
    };
    const exit = () => {
      setNativePresentation(false);
      dbg('native presentation ended');
      if (IS_IOS) return;
      setExtVisible(-1);
      hideNativeCues(nativeCueTracksRef);
      nativeFullscreenSubtitleRef.current = -1;
    };
    const onPresentationMode = () => {
      if (video.webkitPresentationMode === 'inline') exit(); else enter();
    };
    video.addEventListener('webkitbeginfullscreen', enter);
    video.addEventListener('webkitendfullscreen', exit);
    video.addEventListener('enterpictureinpicture', enter);
    video.addEventListener('leavepictureinpicture', exit);
    video.addEventListener('webkitpresentationmodechanged', onPresentationMode);
    return () => {
      video.removeEventListener('webkitbeginfullscreen', enter);
      video.removeEventListener('webkitendfullscreen', exit);
      video.removeEventListener('enterpictureinpicture', enter);
      video.removeEventListener('leavepictureinpicture', exit);
      video.removeEventListener('webkitpresentationmodechanged', onPresentationMode);
    };
  }, [setExtVisible, dbg]);

  // Diagnostics snapshot (only with `subdebug` in the URL)
  useEffect(() => {
    if (!SUB_DEBUG) return;
    const video = videoRef.current;
    if (!video) return;
    const onChange = () => dbg(`track modes: ${[...video.textTracks].map((t) => `${t.label || '?'}=${t.mode}`).join(', ')}`);
    video.textTracks.addEventListener('change', onChange);
    const tick = () => {
      const els = [...video.querySelectorAll('track')];
      const lines = [
        `ios=${IS_IOS} mse=${Hls.isSupported()} nativeHls=${video.canPlayType('application/vnd.apple.mpegurl') || 'no'} engine=${engineRef.current || '-'}`,
        `mode=${video.webkitPresentationMode || '-'} t=${video.currentTime.toFixed(1)} ready=${video.readyState}`,
        `ext subs: ${extSubtitlesRef.current.length} | selected ext #${activeExternalSubtitleRef.current}`,
        ...extSubtitlesRef.current.map((sub, i) => {
          const p = parsedTracksRef.current[i];
          return `  #${i} ${sub.label} [${sub.lang}] ${p ? `${p.status} ${p.cues.length} cues` : 'not fetched'} <track> ready=${els[i]?.track ? els[i].readyState : '-'} ${shortUrl(sub.proxiedUrl || sub.url)}`;
        }),
        `audio: ${video.audioTracks ? [...video.audioTracks].map((t) => `${t.label || '?'}[${t.language || '?'}]${t.enabled ? '*' : ''}`).join(', ') || 'none' : 'n/a'}${hlsRef.current ? ` | hls.js ${(hlsRef.current.audioTracks || []).map((t, i) => `${t.name}[${t.lang || '?'}]${i === hlsRef.current.audioTrack ? '*' : ''}`).join(', ')}` : ''}`,
        'textTracks:',
        ...[...video.textTracks].map((t) => `  ${t.kind}/${t.label || '?'} ${t.mode} cues=${t.cues ? t.cues.length : '-'} active=${t.activeCues ? t.activeCues.length : '-'}`),
        'log:',
        ...dbgLogRef.current.slice(-6),
      ];
      setDbgSnap(lines);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => {
      clearInterval(id);
      video.textTracks.removeEventListener('change', onChange);
    };
  }, [dbg]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play(); else video.pause();
  }, []);

  const seek = useCallback((e) => {
    const video = videoRef.current;
    if (!video) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / rect.width;
    video.currentTime = pos * video.duration;
  }, []);

  const handleVolumeChange = useCallback((e) => {
    const video = videoRef.current;
    if (!video) return;
    const vol = parseFloat(e.target.value);
    video.volume = vol;
    setVolume(vol);
    setIsMuted(vol === 0);
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container && !video) return;

    const isFs = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement;

    if (isFs) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
      if (exit) {
        try {
          const p = exit.call(document);
          if (p && typeof p.catch === 'function') await p.catch(() => {});
        } catch {
          // ignore exit errors
        }
      }
      return;
    }

    // Prefer fullscreen on the CONTAINER so custom controls stay visible.
    // Fullscreening only the <video> hides all custom UI (the reported bug).
    if (container) {
      const req =
        container.requestFullscreen ||
        container.webkitRequestFullscreen ||
        container.mozRequestFullScreen ||
        container.msRequestFullscreen;
      if (req) {
        try {
          const p = req.call(container);
          if (p && typeof p.catch === 'function') await p.catch(() => {});
        } catch {
          // ignore request errors (e.g. not triggered by user gesture)
        }
        return;
      }
    }

    // iPhone: no element fullscreen, only the native player (true fullscreen,
    // rotates to landscape). Subtitles are already native tracks on iOS.
    if (video && video.webkitEnterFullscreen) {
      try {
        video.webkitEnterFullscreen();
      } catch {
        // ignore (e.g. metadata not loaded yet)
      }
    }
  }, []);

  const changeQuality = useCallback((levelIndex) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
      setQuality(levelIndex);
    }
    setShowQualityMenu(false);
  }, []);

  const skip = useCallback((seconds) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + seconds));
  }, []);

  const changePlaybackRate = useCallback((rate) => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = rate;
    setPlaybackRate(rate);
    setShowSpeedMenu(false);
  }, []);

  const cyclePlaybackRate = useCallback(() => {
    const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const currentIdx = speeds.indexOf(playbackRate);
    const nextIdx = (currentIdx + 1) % speeds.length;
    changePlaybackRate(speeds[nextIdx]);
  }, [playbackRate, changePlaybackRate]);

  useEffect(() => {
    activeExternalSubtitleRef.current = getExternalSubtitleIndex(selectedSubtitle, subOptions);
  }, [selectedSubtitle, subOptions]);

  // If our parser came up empty for the selected external track, fall back
  // to the browser's native cue renderer rather than showing nothing.
  const activeExtIdx = getExternalSubtitleIndex(selectedSubtitle, subOptions);
  const activeExtStatus = activeExtIdx >= 0 ? parsedTracks[activeExtIdx]?.status : null;
  useEffect(() => {
    if (IS_IOS || nativePresentation || activeExtIdx < 0) return;
    if (activeExtStatus === 'empty') setExtVisible(activeExtIdx);
  }, [nativePresentation, activeExtIdx, activeExtStatus, setExtVisible]);

  // iOS: the browser draws the selected external track itself — inline, in
  // native fullscreen and in picture-in-picture alike. Safari also exposes an
  // in-band captions track from the stream (usually empty) and its automatic
  // caption selection switches that one on and ours off, leaving the screen
  // blank. So keep re-asserting: ours showing, any other showing one off.
  // Our <track> element is preferred once loaded; until then (or if it
  // fails) a script track built from our parsed cues.
  const activeExtEntry = activeExtIdx >= 0 ? parsedTracks[activeExtIdx] : null;
  // Inline on iOS our DOM overlay paints the cues (Safari's native track
  // rendering proved unreliable), so native captions stay off until Safari's
  // own fullscreen / picture-in-picture takes the video, where only they can show.
  const overlayInline = !nativePresentation && activeExtEntry?.status === 'ready' && activeExtEntry.cues.length > 0;
  useEffect(() => {
    if (!IS_IOS) return;
    const video = videoRef.current;
    if (!video) return;
    const els = () => [...video.querySelectorAll('track')];
    let budget = 60; // stop fighting the platform if it insists
    let alive = true; // delayed re-checks from a superseded run must not act
    const pickTrack = () => {
      if (activeExtIdx < 0 || overlayInline) return null;
      const el = els()[activeExtIdx];
      if (el?.track && el.readyState === 2 && el.track.cues?.length) return el.track;
      if (activeExtEntry?.status === 'ready') {
        const t = fillCueTrack(video, nativeCueTracksRef, extSubtitles[activeExtIdx], activeExtEntry.cues);
        if (t) return t;
      }
      return el?.track || null;
    };
    const enforce = (why) => {
      if (!alive || budget <= 0) return;
      const ours = new Set(els().map((el) => el.track).filter(Boolean));
      const scripted = new Set([...nativeCueTracksRef.current.values()].map((e) => e.track));
      const want = pickTrack();
      const changes = [];
      for (const t of video.textTracks) {
        if (t === want) {
          if (t.mode !== 'showing') { t.mode = 'showing'; changes.push(`${t.label || '?'}:on`); }
        } else if (ours.has(t)) {
          // keep our other <track>s loaded but invisible
          if (t.mode !== 'hidden') { t.mode = 'hidden'; changes.push(`${t.label || '?'}:hidden`); }
        } else if (scripted.has(t)) {
          if (t.mode !== 'disabled') { t.mode = 'disabled'; changes.push(`script/${t.label || '?'}:off`); }
        } else if (t.mode === 'showing' && t.kind !== 'metadata' && (want || overlayInline)) {
          t.mode = 'disabled';
          changes.push(`${t.kind}/${t.label || '?'}:off`);
        }
      }
      if (changes.length) {
        budget -= 1;
        dbg(`subs ${why}: ${changes.join(' ')}${budget <= 0 ? ' (giving up)' : ''}`);
      }
    };
    const onChange = () => enforce('change');
    const onAdd = () => enforce('addtrack');
    const onMeta = () => enforce('loadedmetadata');
    const onFs = () => {
      enforce('fullscreen');
      setTimeout(() => enforce('fullscreen+0.3s'), 300);
      setTimeout(() => enforce('fullscreen+1.5s'), 1500);
    };
    const onTrackLoad = () => enforce('track loaded');
    enforce('select');
    video.textTracks.addEventListener('change', onChange);
    video.textTracks.addEventListener('addtrack', onAdd);
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('webkitbeginfullscreen', onFs);
    video.addEventListener('webkitpresentationmodechanged', onFs);
    const trackEls = els();
    trackEls.forEach((el) => el.addEventListener('load', onTrackLoad));
    return () => {
      alive = false;
      video.textTracks.removeEventListener('change', onChange);
      video.textTracks.removeEventListener('addtrack', onAdd);
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('webkitbeginfullscreen', onFs);
      video.removeEventListener('webkitpresentationmodechanged', onFs);
      trackEls.forEach((el) => el.removeEventListener('load', onTrackLoad));
    };
  }, [activeExtIdx, activeExtEntry, overlayInline, extSubtitles, dbg]);

  const selectSubtitle = useCallback((optIdx) => {
    userPickedSubRef.current = true;
    if (optIdx === -1) {
      if (hlsRef.current && subtitles.length) {
        hlsRef.current.subtitleTrack = -1;
        hlsRef.current.subtitleDisplay = false;
      }
      setExtVisible(-1);
      setSelectedSub(null);
    } else {
      const opt = subOptions[optIdx];
      if (!opt) return;
      if (opt.kind === 'hls' && hlsRef.current) {
        hlsRef.current.subtitleTrack = opt.index;
        hlsRef.current.subtitleDisplay = true;
        setExtVisible(-1);
      } else if (opt.kind === 'ext') {
        if (hlsRef.current && subtitles.length) {
          hlsRef.current.subtitleTrack = -1;
          hlsRef.current.subtitleDisplay = false;
        }
        // Native stays hidden — the custom overlay renders the parsed cues
        // (unless our parser couldn't read this file: then native renders it)
        setExtVisible(parsedTracks[opt.index]?.status === 'empty' ? opt.index : -1);
        ensureParsedCues(opt.index);
        // Confirm it actually loaded; auto-retry with the alternate URL on failure
        setTimeout(() => verifyTrack(opt.index), 4000);
      } else {
        return;
      }
      const sel = { kind: opt.kind, index: opt.index };
      lastSubtitleRef.current = sel;
      setSelectedSub(sel);
    }
    setShowSubtitleMenu(false);
  }, [subOptions, subtitles, parsedTracks, setExtVisible, verifyTrack, ensureParsedCues]);

  // Quick toggle (CC button long-press behavior / 'C' key): off <-> last language
  const toggleSubtitlesQuick = useCallback(() => {
    if (!subOptions.length) return;
    if (selectedSubtitle === -1) {
      const backTo = findSubtitleOption(lastSubtitleRef.current, subOptions);
      selectSubtitle(backTo >= 0 ? backTo : 0);
    } else {
      selectSubtitle(-1);
    }
  }, [selectedSubtitle, selectSubtitle, subOptions]);

  const togglePip = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await video.requestPictureInPicture();
      }
    } catch (err) {
      void err;
    }
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnterPip = () => setIsPip(true);
    const onLeavePip = () => setIsPip(false);
    video.addEventListener('enterpictureinpicture', onEnterPip);
    video.addEventListener('leavepictureinpicture', onLeavePip);
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnterPip);
      video.removeEventListener('leavepictureinpicture', onLeavePip);
    };
  }, []);

  // Keep native cues above the custom control bar.
  // Chromium/Safari: handled purely by CSS
  // (::-webkit-media-text-track-display + --cue-lift, see index.css).
  // Firefox (Gecko) has no CSS hook for cue position, so shift
  // default-positioned VTTCues via `line` instead.
  const [shiftedCues] = useState(() => new WeakSet());
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (typeof VTTCue === 'undefined') return;
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const isGecko = /\bFirefox\/\d/i.test(ua);
    if (!isGecko) return; // CSS handles it — avoid a double offset
    const shifted = shiftedCues;

    const liftPx = showControls ? CUE_LIFT_CONTROLS_VISIBLE : CUE_LIFT_CONTROLS_HIDDEN;
    const applyToTrack = (track) => {
      if (!track || track.mode !== 'showing') return;
      let lines = 4;
      try {
        const h = video.clientHeight || 0;
        if (h > 0) lines = Math.max(2, Math.round(liftPx / (h * 0.055)));
      } catch { /* ignore */ }
      let cues = null;
      try {
        cues = track.cues;
      } catch { /* ignore */ }
      if (!cues) return;
      for (let i = 0; i < cues.length; i++) {
        const cue = cues[i];
        // Only move default-positioned cues; leave explicitly placed ones
        // (e.g. CEA-608 rows, top-positioned titles) alone.
        if (cue instanceof VTTCue && cue.snapToLines && (cue.line === 'auto' || shifted.has(cue))) {
          if (cue.line !== -lines) {
            try {
              cue.line = -lines;
            } catch { /* ignore */ }
          }
          shifted.add(cue);
        }
      }
    };
    const applyAll = () => {
      try {
        for (let i = 0; i < video.textTracks.length; i++) applyToTrack(video.textTracks[i]);
      } catch { /* ignore */ }
    };
    applyAll();

    const watched = [];
    const watch = (t) => {
      if (!t || watched.includes(t)) return;
      watched.push(t);
      try {
        t.addEventListener('cuechange', applyAll);
      } catch { /* ignore */ }
    };
    try {
      for (let i = 0; i < video.textTracks.length; i++) watch(video.textTracks[i]);
    } catch { /* ignore */ }
    const onAddTrack = (e) => {
      if (e?.track) watch(e.track);
      applyAll();
    };
    let trackList = null;
    try {
      trackList = video.textTracks;
      trackList.addEventListener('addtrack', onAddTrack);
    } catch { /* ignore */ }
    return () => {
      watched.forEach((t) => {
        try {
          t.removeEventListener('cuechange', applyAll);
        } catch { /* ignore */ }
      });
      if (trackList) {
        try {
          trackList.removeEventListener('addtrack', onAddTrack);
        } catch { /* ignore */ }
      }
    };
  }, [showControls, selectedSubtitle, subtitles, extSubtitles.length, shiftedCues]);

  // Single source of truth for auto-hiding: (re)starts the 3s timer that
  // hides the controls while playing. Works on both desktop (no mousemove)
  // and mobile (no touch), e.g. right after entering fullscreen + play.
  const scheduleAutoHide = useCallback(() => {
    if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    hideControlsTimer.current = null;
    if (!isPlayingRef.current) return;
    hideControlsTimer.current = setTimeout(() => {
      if (isPlayingRef.current) setShowControls(false);
    }, 3000);
  }, []);

  // While paused the controls always stay visible; while playing (or when
  // entering/leaving fullscreen mid-playback) (re)arm the auto-hide timer
  // so controls can never get stuck on screen on mobile.
  useEffect(() => {
    if (!isPlaying) {
      if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShowControls(true);
    } else {
      setShowControls(true);
      scheduleAutoHide();
    }
  }, [isPlaying, isFullscreen, scheduleAutoHide]);

  useEffect(() => () => {
    if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
    if (doubleTapTimerRef.current) clearTimeout(doubleTapTimerRef.current);
  }, []);

  const toggleControls = useCallback(() => {
    if (showControlsRef.current) {
      if (doubleTapTimerRef.current) clearTimeout(doubleTapTimerRef.current);
      doubleTapTimerRef.current = null;
      doubleTapCountRef.current = 0;
      if (hideControlsTimer.current) clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
      setShowControls(false);
    } else {
      setShowControls(true);
      scheduleAutoHide();
    }
  }, [scheduleAutoHide]);

  const handleVideoTouchEnd = useCallback((e) => {
    // Don't let this touch also toggle playback via the synthetic click.
    lastVideoTouchRef.current = Date.now();
    const touch = e.changedTouches?.[0];
    if (!touch) return;

    const video = videoRef.current;
    if (!video) return;
    const rect = video.getBoundingClientRect();
    const relX = touch.clientX - rect.left;
    const thirdWidth = rect.width / 3;
    const side = relX < thirdWidth ? 'left' : relX > rect.width - thirdWidth ? 'right' : 'middle';

    if (side === 'middle') {
      // Single tap in the middle toggles the controls (never playback).
      toggleControls();
      return;
    }

    // Left/right thirds: single tap toggles controls (deferred so a second
    // tap can still become a double-tap seek), double tap seeks ±10s.
    const now = Date.now();
    const timeSince = now - lastTapTimeRef.current;
    doubleTapCountRef.current += 1;

    if (timeSince < 350 && doubleTapCountRef.current >= 2) {
      // Double-tap detected — cancel the pending single-tap toggle.
      doubleTapCountRef.current = 0;
      if (doubleTapTimerRef.current) clearTimeout(doubleTapTimerRef.current);
      doubleTapTimerRef.current = null;

      if (side === 'left') {
        video.currentTime = Math.max(0, video.currentTime - 10);
      } else {
        video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
      }
      setDoubleTapSide(side);
      setTimeout(() => setDoubleTapSide(null), 400);
      // Keep feedback visible briefly, then auto-hide again.
      setShowControls(true);
      scheduleAutoHide();
    } else {
      lastTapTimeRef.current = now;
      if (doubleTapTimerRef.current) clearTimeout(doubleTapTimerRef.current);
      doubleTapTimerRef.current = setTimeout(() => {
        doubleTapCountRef.current = 0;
        doubleTapTimerRef.current = null;
        toggleControls();
      }, 350);
    }
  }, [toggleControls, scheduleAutoHide]);

  // Taps on the letterboxed container area outside the <video> (visible in
  // fullscreen with object-contain) should behave like middle taps.
  const handleContainerTouchEnd = useCallback((e) => {
    if (e.target.closest('button, input, a, [role="menu"], video')) return;
    lastVideoTouchRef.current = Date.now();
    toggleControls();
  }, [toggleControls]);

  const handleVideoClick = useCallback((e) => {
    // Ignore the synthetic click that follows a touch — that gesture
    // already toggled controls / seeked in handleVideoTouchEnd.
    if (Date.now() - lastVideoTouchRef.current < 600) {
      e.preventDefault();
      return;
    }
    togglePlay();
  }, [togglePlay]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.target.tagName === 'INPUT') return;
      switch (e.key) {
        case ' ': case 'k': e.preventDefault(); togglePlay(); break;
        case 'f': e.preventDefault(); toggleFullscreen(); break;
        case 'm': e.preventDefault(); toggleMute(); break;
        case 'ArrowLeft': e.preventDefault(); skip(-10); break;
        case 'ArrowRight': e.preventDefault(); skip(10); break;
        case '<': case ',': e.preventDefault(); cyclePlaybackRate(); break;
        case '>': case '.': e.preventDefault(); cyclePlaybackRate(); break;
        case 'p': e.preventDefault(); togglePip(); break;
        case 'c': e.preventDefault(); if (subOptions.length) toggleSubtitlesQuick(); break;
        case 'Escape': setShowSpeedMenu(false); setShowSubtitleMenu(false); break;
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [togglePlay, toggleFullscreen, toggleMute, skip, cyclePlaybackRate, togglePip, subtitles, extSubtitles, toggleSubtitlesQuick, subOptions]);

  // Close speed menu on outside click
  useEffect(() => {
    if (!showSpeedMenu) return;
    const close = () => setShowSpeedMenu(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [showSpeedMenu]);

  useEffect(() => {
    if (!showQualityMenu) return;
    const close = () => setShowQualityMenu(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [showQualityMenu]);

  // Close subtitle menu on outside click
  useEffect(() => {
    if (!showSubtitleMenu) return;
    const close = () => setShowSubtitleMenu(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [showSubtitleMenu]);

  const handleMouseMove = useCallback(() => {
    setShowControls(true);
    scheduleAutoHide();
  }, [scheduleAutoHide]);

  // Keep the auto-hide timer alive while the user interacts with the
  // control bar (its touches/clicks stop propagation and would otherwise
  // let the bar disappear mid-interaction on mobile).
  const pokeControls = useCallback((e) => {
    if (e) e.stopPropagation();
    setShowControls(true);
    scheduleAutoHide();
  }, [scheduleAutoHide]);

  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];

  const formatTime = (seconds) => {
    if (!seconds || isNaN(seconds)) return '0:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const progressPercent = duration ? (currentTime / duration) * 100 : 0;
  const bufferedPercent = duration ? (buffered / duration) * 100 : 0;

  // Custom subtitle overlay: parsed cues for the selected external track.
  // HLS-manifest tracks keep rendering natively (untouched, per design).
  const activeSubOpt = selectedSubtitle >= 0 ? subOptions[selectedSubtitle] : null;
  const overlayEntry = activeSubOpt?.kind === 'ext' ? parsedTracks[activeSubOpt.index] : null;
  // Hidden only while the platform player owns the video (iOS native
  // fullscreen, picture-in-picture); native cues take over there.
  const showOverlay = !nativePresentation && !!overlayEntry && overlayEntry.status === 'ready' && overlayEntry.cues.length > 0;

  return (
    <div
      ref={containerRef}
      className={`relative bg-black  overflow-hidden group select-none w-full video-player ${
        showControls ? 'vp-controls-visible' : 'vp-controls-hidden'
      } ${nativePresentation ? 'vp-native' : ''} ${
        isFullscreen ? '!rounded-none border-0' : ''
      } ${isFullscreen && !showControls ? 'cursor-none' : ''} fullscreen:w-screen fullscreen:h-screen fullscreen:max-w-none fullscreen:border-0 fullscreen:flex fullscreen:items-center fullscreen:justify-center fullscreen:bg-black`}
      style={{ '--cue-lift': nativePresentation ? '0px' : IS_IOS ? `${showControls ? -CUE_LIFT_IOS_CONTROLS_VISIBLE : 0}px` : `${showControls ? -CUE_LIFT_CONTROLS_VISIBLE : -CUE_LIFT_CONTROLS_HIDDEN}px` }}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => isPlaying && setShowControls(false)}
      onTouchEnd={handleContainerTouchEnd}
      onDoubleClick={(e) => {
        // Double-click toggles fullscreen (single click still toggles play on video)
        if (e.target.closest('button, input, a, [role="menu"]')) return;
        toggleFullscreen();
      }}
    >
      <video
        ref={videoRef}
        className={`w-full aspect-video cursor-pointer bg-black object-contain ${
          isFullscreen ? '!aspect-auto !h-screen !max-h-screen' : ''
        } fullscreen:w-full fullscreen:h-full fullscreen:max-h-screen fullscreen:aspect-auto fullscreen:object-contain`}
        poster={poster}
        onClick={handleVideoClick}
        onDoubleClick={(e) => { e.stopPropagation(); toggleFullscreen(); }}
        onTouchEnd={handleVideoTouchEnd}
        playsInline
        crossOrigin="anonymous"
        webkit-playsinline="true"
        x-webkit-airplay="allow"
        style={{ touchAction: 'manipulation' }}
      >
        {extSubtitles.map((sub, i) => (
          <track
            key={`${sub.url}-${i}`}
            kind={sub.kind === 'captions' ? 'captions' : 'subtitles'}
            src={sub.proxiedUrl || sub.url}
            srcLang={langCodeFor(sub)}
            label={sub.label || `Subtitle ${i + 1}`}
          />
        ))}
      </video>

      {/* Custom-rendered subtitles (parsed VTT). Native <track> cues stay
          hidden — this overlay is the only thing that paints ext tracks. */}
      {showOverlay && (
        <SubtitleOverlay cues={overlayEntry.cues} currentTime={currentTime} />
      )}

      {SUB_DEBUG && (
        <pre className="pointer-events-none absolute left-1 top-1 z-30 max-h-[85%] max-w-[95%] overflow-hidden whitespace-pre-wrap break-all bg-[var(--r0)]/85 p-1.5 font-mono text-[9px] leading-tight text-lime-300">
          {dbgSnap.join('\n')}
        </pre>
      )}

      {/* Skip intro / outro */}
      {intro && currentTime >= intro.start && currentTime < intro.end && (
        <button
          className="absolute bottom-28 right-4 z-20 cursor-pointer px-4 py-2 text-xs text-[var(--r0)] bg-[var(--accent)] hover:bg-[var(--accent-deep)] transition-all duration-200"
          onClick={() => { const v = videoRef.current; if (v) v.currentTime = intro.end; }}
        >
          Skip Intro
        </button>
      )}
      {outro && currentTime >= outro.start && currentTime < outro.end && (
        <button
          className="absolute bottom-28 right-4 z-20 cursor-pointer px-4 py-2 text-xs text-[var(--r0)] bg-[var(--accent)] hover:bg-[var(--accent-deep)] transition-all duration-200"
          onClick={() => { const v = videoRef.current; if (v) v.currentTime = outro.end; }}
        >
          Skip Outro
        </button>
      )}

      {isLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-[var(--r0)]">
          <div className="flex items-end gap-1.5 h-5" aria-hidden="true">{[0, 1, 2, 3].map((i) => <span key={i} className="bead bead-drop" style={{ animationDelay: `${i * 0.16}s` }} />)}</div>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 flex items-center justify-center bg-[var(--r0)]">
          <div className="text-center max-w-md px-4">
            <AlertTriangle className="w-16 h-16 mx-auto text-[var(--error)] mb-4" />
            <p className="text-[var(--r7)] text-lg mb-2">Video Unavailable</p>
            <p className="text-gray-400 text-sm mb-4">{error}</p>
            <div className="flex flex-col gap-2 items-center">
              <div className="flex gap-2 justify-center">
                <button className="px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-deep)] text-[var(--r0)] text-sm transition-all" onClick={() => { setError(null); setIsLoading(true); initHls(); }}>
                  Try Again
                </button>
                <button className="px-4 py-2 text-gray-400 hover:text-[var(--r7)] text-sm border border-[var(--r4)] hover:border-[var(--r4)] transition-all" onClick={() => window.location.reload()}>
                  Reload Page
                </button>
              </div>
              {(error.includes('403') || error.includes('blocked') || error.includes('CDN')) && (
                <p className="text-gray-500 text-xs mt-1">Tip: Select a different server below, or try another episode</p>
              )}
            </div>
          </div>
        </div>
      )}

      {!isPlaying && !isLoading && !error && (
        <button className="absolute inset-0 flex items-center justify-center" onClick={togglePlay}>
          <div className="w-20 h-20 bg-[var(--accent)] border-2 border-[var(--r0)] shadow-[inset_0_-6px_0_var(--accent-deep)] cursor-pointer flex items-center justify-center hover:bg-[var(--accent-deep)] transition-colors duration-100">
            <Play className="w-10 h-10 text-[var(--r0)]" />
          </div>
        </button>
      )}

      {doubleTapSide && (
        <div className={`absolute inset-y-0 ${doubleTapSide === 'left' ? 'left-0 right-auto' : 'right-0 left-auto'} flex items-center justify-center pointer-events-none`}>
          <div className="bg-[var(--r0)] px-4 py-2 flex items-center gap-2 animate-pulse">
            {doubleTapSide === 'left' ? <SkipBack className="w-5 h-5 text-[var(--r7)]" /> : <SkipForward className="w-5 h-5 text-[var(--r7)]" />}
            <span className="text-[var(--r7)] text-sm">10s</span>
          </div>
        </div>
      )}

      <div
        className={`absolute bottom-0 left-0 right-0 bg-gradient-to-t from-[var(--r0)] via-transparent to-transparent transition-opacity duration-300 ${
          showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
        onTouchStart={pokeControls}
        onTouchEnd={pokeControls}
        onTouchMove={pokeControls}
        onMouseMove={pokeControls}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 pb-3">
          <div className="relative h-1.5 bg-[var(--r4)] cursor-pointer mb-3 group/progress hover:h-2.5 transition-all" onClick={seek}>
            <div className="absolute h-full bg-[var(--r4)]" style={{ width: `${bufferedPercent}%` }} />
            <div className="absolute h-full bg-[var(--accent)]" style={{ width: `${progressPercent}%` }} />
            <div className="absolute w-3 h-3 bg-[var(--accent)] top-1/2 -translate-y-1/2 opacity-0 group-hover/progress:opacity-100 transition-opacity" style={{ left: `calc(${progressPercent}% - 6px)` }} />
          </div>

          {/* Phones: skip buttons (double-tap skips instead), the volume
              slider (hardware keys) and PiP are hidden so fullscreen fits. */}
          <div className="flex items-center gap-1 sm:gap-3 [&>*]:shrink-0">
            <button className="p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors" onClick={togglePlay}>
              {isPlaying ? <Pause className="w-5 h-5" fill="currentColor" /> : <Play className="w-5 h-5" fill="currentColor" />}
            </button>

            <button className="hidden sm:inline-flex items-center gap-0.5 p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors" aria-label="Back 10 seconds" onClick={() => skip(-10)}>
              <span className="text-xs ml-0.5">10</span>
              <SkipBack className="w-4 h-4" />
            </button>

            <button className="hidden sm:inline-flex items-center gap-0.5 p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors" aria-label="Forward 10 seconds" onClick={() => skip(10)}>
              <span className="text-xs mr-0.5">10</span>
              <SkipForward className="w-4 h-4" />
            </button>

            <span className="text-[var(--r7)] text-xs sm:text-xs tabular whitespace-nowrap">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>

            <div className="flex-1" />

            {/* Phones use the hardware volume keys; the bar keeps its room for 44px controls. */}
            <div className="hidden sm:flex items-center gap-1">
              <button className="p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors" aria-label="Mute" onClick={toggleMute}>
                {isMuted || volume === 0 ? <VolumeX className="w-4 h-4" /> : volume < 0.5 ? <Volume1 className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                className="hidden sm:block w-16 h-1 accent-[var(--accent)] cursor-pointer"
              />
            </div>

            {/* Subtitle control */}
            {subOptions.length > 0 && (
              <div className="relative">
                <button
                  className={`p-1.5  cursor-pointer transition-colors ${selectedSubtitle >= 0 ? 'text-[var(--accent)]' : 'text-[var(--r7)] hover:text-[var(--accent)]'}`}
                  onClick={(e) => { e.stopPropagation(); fitMenu(e); setShowSubtitleMenu(v => !v); }}
                  title="Subtitles (C)"
                >
                  <Subtitles className="w-4 h-4" />
                </button>
                {showSubtitleMenu && (
                  <div className="absolute bottom-full right-0 mb-2 glass-panel cursor-pointer z-50 p-2 min-w-[140px] max-w-[220px] overflow-y-auto overscroll-contain" style={{ maxHeight: menuMaxH }} onClick={(e) => e.stopPropagation()}>
                    <div className="text-xs text-[var(--text-muted)] uppercase tracking-wide px-2 pb-1">Subtitles</div>
                    <button
                      className={`block w-full text-left px-3 py-1.5 text-sm  transition-colors ${selectedSubtitle === -1 ? 'bg-[var(--accent)] text-[var(--r0)] ' : 'text-[var(--text-secondary)] hover:bg-[var(--r3)]'}`}
                      onClick={() => selectSubtitle(-1)}
                    >
                      Off
                    </button>
                    {subOptions.map((opt, i) => {
                      const failed = opt.kind === 'ext' && failedSubs[opt.index];
                      return (
                        <button
                          key={opt.key}
                          className={`block w-full text-left px-3 py-1.5 text-sm  transition-colors truncate ${selectedSubtitle === i ? 'bg-[var(--accent)] text-[var(--r0)] ' : 'text-[var(--text-secondary)] hover:bg-[var(--r3)]'}`}
                          onClick={() => selectSubtitle(i)}
                          title={failed ? `${opt.label} (failed to load)` : opt.label}
                        >
                          {opt.label}
                          {failed && <span className="ml-1 text-red-400">⚠</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Speed control */}
            <div className="relative">
              <button
                className="p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors gap-0.5"
                onClick={(e) => { e.stopPropagation(); fitMenu(e); setShowSpeedMenu(v => !v); }}
                title="Playback speed (< >)"
              >
                <Gauge className="w-4 h-4" />
                {playbackRate !== 1 && <span className="text-xs ml-0.5">{playbackRate}x</span>}
              </button>
              {showSpeedMenu && (
                <div className="absolute bottom-full right-0 mb-2 glass-panel z-50 p-2 min-w-[80px] overflow-y-auto overscroll-contain" style={{ maxHeight: menuMaxH }} onClick={(e) => e.stopPropagation()}>
                  <div className="text-xs text-[var(--text-muted)] uppercase tracking-wide px-2 pb-1">Speed</div>
                  {speeds.map(s => (
                    <button
                      key={s}
                      className={`block w-full text-left px-3 py-1.5 text-sm  transition-colors ${playbackRate === s ? 'bg-[var(--accent)] text-[var(--r0)] ' : 'text-[var(--text-secondary)] hover:bg-[var(--r3)]'}`}
                      onClick={() => changePlaybackRate(s)}
                    >
                      {s === 1 ? 'Normal' : `${s}x`}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {availableLevels.length > 1 && (
              <div className="relative">
                <button
                  className="p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors text-xs"
                  onClick={(e) => { e.stopPropagation(); fitMenu(e); setShowQualityMenu(v => !v); }}
                  title="Quality"
                >
                  {quality === -1 ? 'Auto' : `${availableLevels[quality]?.height || '?'}p`}
                </button>
                {showQualityMenu && (
                  <div className="absolute bottom-full right-0 mb-2 glass-panel z-50 p-2 w-32 overflow-y-auto overscroll-contain" style={{ maxHeight: menuMaxH }} onClick={(e) => e.stopPropagation()}>
                    <div className="text-xs text-[var(--text-muted)] uppercase tracking-wide px-2 pb-1">Quality</div>
                    {[{ index: -1, label: 'Auto' }, ...availableLevels.map((l) => ({ index: l.index, label: `${l.height}p` }))].map((opt) => (
                      <button
                        key={opt.index}
                        className={`block w-full text-left px-3 py-1.5 text-sm  transition-colors ${quality === opt.index ? 'bg-[var(--accent)] text-[var(--r0)] ' : 'text-[var(--text-secondary)] hover:bg-[var(--r3)]'}`}
                        onClick={() => changeQuality(opt.index)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* PiP toggle */}
            <button
              className="hidden sm:block p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors"
              onClick={togglePip}
              title="Picture in Picture (P)"
            >
              {isPip ? <PictureInPicture2 className="w-4 h-4" /> : <PictureInPicture className="w-4 h-4" />}
            </button>

            <button className="p-1.5 text-[var(--r7)] hover:text-[var(--accent)] cursor-pointer transition-colors" onClick={toggleFullscreen} title="Fullscreen (F)">
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>

      {title && (
        <div className={`hidden sm:block absolute top-0 left-0 right-0 p-4 bg-gradient-to-b from-[var(--r0)] to-transparent transition-opacity duration-300 ${
          showControls ? 'opacity-100' : 'opacity-0'
        }`}>
          <h2 className="text-[var(--r7)] text-lg line-clamp-1">{title}</h2>
        </div>
      )}
    </div>
  );
}
