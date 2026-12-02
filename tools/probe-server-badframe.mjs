/**
 * P275: can any client kill the room with one malformed frame?
 *
 * `ws` routes protocol violations to `websocket.emit('error', err)`
 * (node_modules/ws/lib/websocket.js, receiverOnError). An EventEmitter with no
 * 'error' listener THROWS, and the throw lands inside the socket's 'data'
 * handler — so it is an uncaught exception in the event loop, not a promise
 * rejection: the process exits and every connected player is dropped.
 *
 * This probe does the handshake by hand (no ws client, so nothing cleans up
 * after us) and then sends a text frame with RSV1 set, which is illegal
 * without permessage-deflate.
 *
 * Usage: node tools/probe-server-badframe.mjs [port]
 *   before the fix -> "SERVER DOWN"
 *   after  the fix -> "server alive"
 */
import net from 'node:net';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.argv[2] ?? 8791);

async function health() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

const before = await health();
console.log('before:', before ? `alive, tick=${before.tick}` : 'ALREADY DOWN');
if (!before) process.exit(1);

const key = randomBytes(16).toString('base64');
const sock = net.connect(PORT, '127.0.0.1');
await new Promise((resolve, reject) => {
  sock.once('connect', resolve);
  sock.once('error', reject);
});
sock.write(
  `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
);

const ok = await new Promise((resolve) => {
  let buf = '';
  sock.on('data', (d) => {
    buf += d.toString('latin1');
    if (buf.includes('\r\n\r\n')) resolve(buf.startsWith('HTTP/1.1 101'));
  });
  setTimeout(() => resolve(false), 4000);
});
console.log('handshake 101:', ok);
if (!ok) { sock.destroy(); process.exit(1); }

// FIN=1, RSV1=1, opcode=1 (text). RSV1 without a negotiated extension must be
// rejected by the receiver.
const mask = randomBytes(4);
const payload = Buffer.from('hi', 'latin1');
const frame = Buffer.concat([
  Buffer.from([0xc1, 0x80 | payload.length]),
  mask,
  Buffer.from(payload.map((b, i) => b ^ mask[i % 4])),
]);
sock.write(frame);
console.log('sent RSV1 frame');

await new Promise((r) => setTimeout(r, 1200));
const after = await health();
if (after) {
  console.log(`server alive  tick=${after.tick}`);
  console.log('PASS');
} else {
  console.log('SERVER DOWN — one bad frame killed the room');
  console.log('FAIL');
}
sock.destroy();
process.exit(after ? 0 : 2);
