/**
 * P275: does `sweepSeats()` evict a silent peer without evicting a live one?
 *
 * Two seats at the same time:
 *   A. a real `ws` client — the library answers protocol pings for us, i.e. a
 *      browser with a hidden tab (JS throttled, network stack not).
 *   B. a raw TCP socket that finished the handshake and then answers nothing —
 *      a machine that was unplugged but never sent a FIN.
 *
 * Expected after two heartbeat intervals: A still in the roster, B gone from it
 * and its socket closed by the server.
 *
 * Usage: node tools/probe-seat-heartbeat.mjs [port] [waitSeconds]
 */
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';

const PORT = Number(process.argv[2] ?? 8791);
const WAIT = Number(process.argv[3] ?? 42);

async function roster() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return null;
    const j = await r.json();
    return j.players;
  } catch {
    return null;
  }
}

/** B: handshake by hand, then stay mute forever. */
const key = randomBytes(16).toString('base64');
const mute = net.connect(PORT, '127.0.0.1');
await new Promise((res, rej) => { mute.once('connect', res); mute.once('error', rej); });
mute.write(
  `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
);
let muteClosed = false;
mute.on('close', () => { muteClosed = true; });
await new Promise((res) => {
  let buf = '';
  mute.on('data', (d) => {
    // Read the 101, then drain (and deliberately ignore) any ping frames.
    if (buf.includes('\r\n\r\n')) return;
    buf += d.toString('latin1');
    if (buf.includes('\r\n\r\n')) res();
  });
  setTimeout(res, 4000);
});

/** A: a normal client. */
const live = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
await new Promise((res, rej) => {
  live.on('message', (raw) => { if (JSON.parse(raw.toString()).t === 'welcome') res(); });
  live.on('error', rej);
  setTimeout(() => rej(new Error('no welcome')), 8000);
});

const start = Date.now();
let seenAt = null;
const samples = [];
while ((Date.now() - start) / 1000 < WAIT) {
  await new Promise((r) => setTimeout(r, 1500));
  const n = await roster();
  samples.push(n);
  if (n === 1 && seenAt === null) seenAt = ((Date.now() - start) / 1000).toFixed(1);
}

const end = await roster();
console.log('players over time:', samples.join(' '));
console.log('mute socket closed by server:', muteClosed);
console.log('roster at end:', end, '(1 = only the live client)');
if (seenAt) console.log(`silent seat evicted after ~${seenAt}s`);

const pass = end === 1 && muteClosed;
console.log(pass ? 'PASS' : 'FAIL');
live.close();
mute.destroy();
process.exit(pass ? 0 : 2);
