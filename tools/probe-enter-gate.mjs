/** P300 protocol check: no body in the room until `{t:'enter'}`.
 *
 * Headless, no GPU: opens a raw ws client to the LAN https port, and asserts
 *   1. connect  -> `hello` arrives, NO `welcome`, our id appears in NO snapshot
 *   2. input before enter is ignored (no error, still no body)
 *   3. `enter` -> `welcome` with a spawn, time + ammo seeds, and our id shows up
 *      in the next state snapshot (that is what "joined the room" means).
 */
import WebSocket from 'ws';

const PORT = process.env.HTTPS_PORT || 8444;
const url = `wss://127.0.0.1:${PORT}/ws`;
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ws = new WebSocket(url, { rejectUnauthorized: false });
let myId = 0;
const seen = { hello: 0, welcome: 0, time: 0, ammo: 0, stateSelf: 0 };
let spawn = null;
let phase = 'wait-hello';

ws.on('open', () => log('[probe] socket open'));
ws.on('error', (e) => { console.error('[probe] ws error', e.message); process.exit(3); });

ws.on('message', (raw) => {
  let m;
  try { m = JSON.parse(raw.toString()); } catch { return; }
  if (m.t === 'hello') {
    seen.hello++;
    myId = m.id;
    log(`[probe] hello id=${m.id} spawn=${JSON.stringify(m.spawn)} players=${m.players}`);
  } else if (m.t === 'welcome') {
    seen.welcome++;
    spawn = m.spawn;
    log(`[probe] welcome id=${m.id} spawn=${JSON.stringify(m.spawn)} players=${m.players}`);
  } else if (m.t === 'time') {
    seen.time++;
  } else if (m.t === 'ammo') {
    seen.ammo++;
  } else if (m.t === 'state' && myId) {
    const mine = (m.players || []).some((p) => Number(p[0]) === myId);
    if (mine) seen.stateSelf++;
  }
});

const fail = (why) => {
  console.error(`[probe] FAIL: ${why}`);
  console.error('[probe] counters', JSON.stringify(seen));
  try { ws.terminate(); } catch { /* ignore */ }
  process.exit(1);
};

await sleep(1200);
if (seen.hello !== 1) fail('expected exactly one hello on connect');
if (seen.welcome !== 0) fail('welcome must NOT arrive before enter (body leaked)');
if (seen.stateSelf !== 0) fail('our id appeared in a snapshot before enter');
log('[probe] ok: connected, pending, not in any snapshot');

// per-frame input from a client that has not entered must be dropped
for (let i = 0; i < 8; i++) ws.send(JSON.stringify({ t: 'input', mx: 1, mz: 0, yaw: 0, pitch: 0 }));
ws.send(JSON.stringify({ t: 'muzzle', r: 0, f: 0.75, u: 1.55 }));
await sleep(800);
if (seen.welcome !== 0 || seen.stateSelf !== 0) fail('input before enter promoted the seat');
log('[probe] ok: input before enter dropped, still no body');

ws.send(JSON.stringify({ t: 'enter' }));
await sleep(1200);
if (seen.welcome !== 1) fail('no welcome after enter');
if (!Array.isArray(spawn) || spawn.length !== 3) fail('welcome carried no spawn');
if (seen.time < 2) fail('clock not seeded on hello+enter');
if (seen.ammo < 1) fail('ammo not seeded on enter');
if (seen.stateSelf < 5) fail(`our id not in snapshots after enter (${seen.stateSelf})`);
log('[probe] ok: enter promoted the seat, snapshots include us');

// a second `enter` must not duplicate the body
ws.send(JSON.stringify({ t: 'enter' }));
await sleep(600);
if (seen.welcome !== 1) fail('duplicate enter re-created the player');

console.log('[probe] PASS', JSON.stringify({ ...seen, id: myId, spawn }));
ws.close();
process.exit(0);
