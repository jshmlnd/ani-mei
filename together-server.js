import { WebSocketServer } from 'ws';

const ROOM_ID = /^[a-z0-9]{8,32}$/;
const RELAYED = new Set(['state', 'buffering']);

// Watch-together relay: two browsers share a room id from the link; the room
// keeps the last playback state so a late joiner (or a reconnect) catches up.
// shortcut: rooms live in memory on one dyno, lost on restart; clients re-seed
// the room when they reconnect. Move to a shared store if Heroku ever scales out.
export function attachTogether(server) {
  const wss = new WebSocketServer({ server, path: '/together', maxPayload: 1024 });
  const rooms = new Map();
  wss.rooms = rooms;

  const send = (ws, msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };
  const broadcastPeers = (room) => room.clients.forEach((c) => send(c, { type: 'peers', peers: room.clients.size }));

  wss.on('connection', (ws, req) => {
    const id = new URL(req.url, 'http://localhost').searchParams.get('room') || '';
    if (!ROOM_ID.test(id)) {
      ws.close(1008, 'bad room');
      return;
    }
    let room = rooms.get(id);
    if (!room) rooms.set(id, (room = { state: null, clients: new Set() }));
    room.clients.add(ws);
    const hello = { type: 'hello', state: room.state, peers: room.clients.size };
    // Age on the server's clock, so the joiner never compares two device clocks.
    if (room.state) hello.age = (Date.now() - room.storedAt) / 1000;
    send(ws, hello);
    broadcastPeers(room);

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!msg || !RELAYED.has(msg.type)) return; // drops pings and anything unknown
      if (msg.type === 'state') { room.state = msg; room.storedAt = Date.now(); }
      room.clients.forEach((c) => { if (c !== ws) send(c, msg); });
    });

    ws.on('error', () => {}); // oversized frames etc. close the socket; never crash the server
    ws.on('close', () => {
      room.clients.delete(ws);
      if (room.clients.size === 0) rooms.delete(id);
      else broadcastPeers(room);
    });
  });

  return wss;
}
