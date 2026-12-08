import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createSync } from './together';

const PING_MS = 25000; // Heroku drops idle sockets after 55s

/**
 * Keeps this tab's <video> in step with the other person in `room`.
 * media: { animeId, episode, track } currently shown; onRemoteMedia(media) asks
 * the page to switch to what the room is watching. No room = no socket.
 * The decisions live in createSync (tested); this wires it to React and the socket.
 */
export function useWatchTogether({ room, media, video, onRemoteMedia }) {
  const [connected, setConnected] = useState(false);
  const [peers, setPeers] = useState(0);
  const [blocked, setBlocked] = useState(false);

  const live = useRef({ media, onRemoteMedia });
  useLayoutEffect(() => { live.current = { media, onRemoteMedia }; });
  const wsRef = useRef(null);
  const [sync, setSync] = useState(null);

  // Socket and sync controller: one per room.
  useEffect(() => {
    if (!room) return undefined;
    const s = createSync({
      send: (msg) => { if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(msg)); },
      getMedia: () => live.current.media,
      onRemoteMedia: (m) => live.current.onRemoteMedia?.(m),
      onBlocked: setBlocked,
    });
    setSync(s);
    let ws; let retry; let ping; let delay = 1000; let disposed = false;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${window.location.host}/together?room=${encodeURIComponent(room)}`);
      wsRef.current = ws;
      ws.onopen = () => {
        delay = 1000;
        setConnected(true);
        ping = setInterval(() => ws.send('{"type":"ping"}'), PING_MS);
      };
      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.type === 'hello' || msg.type === 'peers') setPeers(msg.peers);
        s.receive(msg);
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
      setSync(null);
    };
  }, [room]);

  // Player: hand each mounted <video> to the controller with the media it plays.
  useEffect(() => {
    if (!sync || !video) return undefined;
    return sync.attach(video, live.current.media);
  }, [sync, video]);

  return { connected, peers, blocked };
}
