import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { expectedTime, needsSeek, shouldSend, GUARD_MS } from './together';

const PING_MS = 25000; // Heroku drops idle sockets after 55s
const sameMedia = (a, b) => !!a && !!b
  && String(a.animeId) === String(b.animeId) && a.episode === b.episode && a.track === b.track;

/**
 * Keeps this tab's <video> in step with the other person in `room`.
 * media: { animeId, episode, track } currently shown; onRemoteMedia(media) asks
 * the page to switch to what the room is watching. No room = no socket.
 */
export function useWatchTogether({ room, media, video, onRemoteMedia }) {
  const [connected, setConnected] = useState(false);
  const [peers, setPeers] = useState(0);
  const [blocked, setBlocked] = useState(false);

  const live = useRef({ media, video, onRemoteMedia });
  useLayoutEffect(() => { live.current = { media, video, onRemoteMedia }; });
  const wsRef = useRef(null);
  const roomState = useRef(null);   // last state the room agreed on
  const guardUntil = useRef(0);     // ignore our own video events until then
  const pendingRemote = useRef(false); // asked the page to switch media, not there yet

  const send = (msg) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const snapshot = () => {
    const { media: m, video: v } = live.current;
    return {
      type: 'state', ...m,
      playing: !!v && !v.paused, time: v?.currentTime || 0, rate: v?.playbackRate || 1,
      sentAt: Date.now(),
    };
  };
  const play = (v) => v.play().catch(() => setBlocked(true)); // autoplay can refuse a remote play

  const apply = (state) => {
    roomState.current = state;
    const { media: m, video: v, onRemoteMedia: switchTo } = live.current;
    if (!sameMedia(state, m)) {
      pendingRemote.current = true;
      switchTo?.(state);
      return;
    }
    pendingRemote.current = false;
    if (!v) return; // applied once the player mounts
    guardUntil.current = Date.now() + GUARD_MS;
    if (v.playbackRate !== state.rate) v.playbackRate = state.rate;
    if (needsSeek(v.currentTime, state)) v.currentTime = expectedTime(state);
    if (state.playing && v.paused) play(v);
    else if (!state.playing && !v.paused) v.pause();
  };

  // Socket: connect, reconnect with backoff, keep alive.
  useEffect(() => {
    if (!room) return undefined;
    let ws; let retry; let ping; let delay = 1000; let disposed = false;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${window.location.host}/together?room=${encodeURIComponent(room)}`);
      wsRef.current = ws;
      ws.onopen = () => {
        delay = 1000;
        setConnected(true);
        ping = setInterval(() => send({ type: 'ping' }), PING_MS);
      };
      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.type === 'hello') {
          setPeers(msg.peers);
          // Empty room (new, or the server restarted): our state seeds it.
          if (msg.state) apply(msg.state);
          else if (live.current.video) send((roomState.current = snapshot()));
        } else if (msg.type === 'peers') {
          setPeers(msg.peers);
        } else if (msg.type === 'state') {
          apply(msg);
        } else if (msg.type === 'buffering') {
          const v = live.current.video;
          if (!v) return;
          guardUntil.current = Date.now() + GUARD_MS;
          if (msg.on) v.pause();
          else if (roomState.current?.playing) play(v);
        }
      };
      ws.onclose = () => {
        clearInterval(ping);
        setConnected(false);
        setPeers(0);
        if (!disposed) retry = setTimeout(connect, (delay = Math.min(delay * 2, 10000)) / 2);
      };
    };
    connect();
    return () => {
      disposed = true;
      clearTimeout(retry);
      clearInterval(ping);
      ws?.close();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- helpers read live refs
  }, [room]);

  // Player: catch up when it mounts, then report local actions.
  useEffect(() => {
    if (!room || !video) return undefined;
    const rs = roomState.current;
    if (rs && sameMedia(rs, live.current.media)) {
      apply(rs);
    } else if (rs && pendingRemote.current) {
      // Page reset part of the media while switching (e.g. track); ask once more.
      pendingRemote.current = false;
      live.current.onRemoteMedia?.(rs);
    } else {
      // We changed episode/track/show ourselves, or are seeding the room.
      const s = { ...snapshot(), playing: false, time: 0 };
      roomState.current = s;
      send(s);
    }

    const report = () => { if (shouldSend(guardUntil.current)) send((roomState.current = snapshot())); };
    const onPlay = () => { setBlocked(false); report(); };
    const onWaiting = () => send({ type: 'buffering', on: true });
    const onPlaying = () => send({ type: 'buffering', on: false });
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', report);
    video.addEventListener('seeked', report);
    video.addEventListener('ratechange', report);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', report);
      video.removeEventListener('seeked', report);
      video.removeEventListener('ratechange', report);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- helpers read live refs
  }, [room, video]);

  return { connected, peers, blocked };
}
