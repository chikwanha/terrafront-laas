/**
 * P275: can a client poison its own body (or throw the room) with junk packets?
 *
 * Two failure modes this checks:
 *  1. `mx: "abc"` used to reach `player.x` as NaN, because `Math.min(1, 'abc')`
 *     is NaN and `Math.max(-1, NaN)` keeps it. That body never recovers and the
 *     30 Hz snapshot ships `null` for its position to EVERY client.
 *  2. A packet that is not an object (`null`, `123`, `"str"`) throws inside the
 *     message handler. That used to be an uncaught exception.
 *
 * Usage: node tools/probe-input-poison.mjs [port]
 */
import { WebSocket } from 'ws';

const PORT = Number(process.argv[2] ?? 8791);
const BASE = `http://127.0.0.1:${PORT}`;
const health = async () => {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
};

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
await new Promise((res, rej) => {
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === 'welcome') { console.log('seat', m.id); res(); }
  });
  ws.on('error', rej);
  setTimeout(() => rej(new Error('no welcome')), 8000);
});

const junk = [
  { t: 'input', mx: 'abc', mz: 'abc', yaw: 'abc', pitch: 'abc' },
  { t: 'input', mx: null, mz: {}, yaw: [], pitch: 'Infinity' },
  { t: 'input', mx: 1e999, mz: -1e999, yaw: 1e999, pitch: 1e999 },
  { t: 'input', mx: 1, mz: 0, yaw: 0, pitch: 0, shot: 'NaN' },
  { t: 'input', mx: 1, mz: 0, yaw: 0, pitch: 0, shot: -99 },
  { t: 'switch', w: '__proto__' },
  { t: 'switch', w: 'constructor' },
  { t: 'muzzle', r: 'x', f: null, u: [] },
  { t: 'shoulder', r: {}, u: 'y' },
  { t: 'bloom', v: 'z' },
  { t: 'timeSet', h: 'noon', s: {}, a: 'yes' },
  { t: 'ping', c: 'x' },
  null,
  123,
  'a string',
  [],
];
for (const p of junk) ws.send(JSON.stringify(p));
// Not even JSON — the parse guard's job.
ws.send('not json at all {{{');

await new Promise((r) => setTimeout(r, 600));

const h = await health();
if (!h) { console.log('SERVER DOWN'); process.exit(2); }
const me = h.roster?.find((r) => r.pos);
const pos = me?.pos ?? [];
const finite = pos.length === 3 && pos.every((v) => v !== null && Number.isFinite(Number(v)));
console.log('server alive, roster size', h.players);
console.log('authoritative pos', JSON.stringify(pos), finite ? '(finite)' : '(NOT FINITE)');

ws.close();
const pass = finite && h.players >= 1;
console.log(pass ? 'PASS' : 'FAIL');
process.exit(pass ? 0 : 2);
