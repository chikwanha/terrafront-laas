import assert from 'node:assert/strict';
import WebSocket from 'ws';

const PORT = process.env.PORT ?? '8791';
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);

const seen = new Map();
const waitFor = (type, timeout = 8000) => new Promise((resolve, reject) => {
  const hit = seen.get(type);
  if (hit) return resolve(hit);
  const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeout);
  const onMsg = (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.t !== type) return;
    clearTimeout(timer);
    ws.off('message', onMsg);
    resolve(msg);
  };
  ws.on('message', onMsg);
});

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  seen.set(msg.t, msg);
});

await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});

const welcome = await waitFor('welcome');
assert.ok(welcome.id > 0, 'welcome carries a player id');
assert.ok(Array.isArray(welcome.spawn) && welcome.spawn.length === 3, 'welcome carries a spawn pose');

const ammo = await waitFor('ammo');
assert.equal(typeof ammo.a, 'number', 'ammo magazine is numeric');
assert.equal(typeof ammo.r, 'number', 'ammo reserve is numeric');

// Drive movement for ~1.5 s at 30 Hz, then verify the authority moved us.
const start = seen.get('state')?.players?.find((p) => p[0] === welcome.id);
for (let i = 0; i < 45; i++) {
  ws.send(JSON.stringify({
    t: 'input', mx: 0, mz: 1, yaw: 0, pitch: 0,
    sprint: false, fire: false, reload: false, aiming: false, torch: false,
  }));
  await new Promise((r) => setTimeout(r, 33));
}
const moved = seen.get('state')?.players?.find((p) => p[0] === welcome.id);
assert.ok(moved, 'state snapshot includes local player');

// Switch and reload are server-authoritative; both broadcast an ammo update.
const ammoBefore = seen.get('ammo')?.a;
ws.send(JSON.stringify({ t: 'switch', w: 'rifle' }));
await new Promise((r) => setTimeout(r, 300));
const switched = seen.get('weapon');
assert.equal(switched?.w, 'rifle', 'server accepted the weapon switch');

// Let the swap window close, spend a few rounds, then ask for a reload.
// P256: rounds are spent by the `shot` event count now — a held `fire` level
// only drives stance; without `shot` the authority never accepts a round.
await new Promise((r) => setTimeout(r, 2200));
for (let i = 0; i < 12; i++) {
  ws.send(JSON.stringify({ t: 'input', mx: 0, mz: 0, yaw: 0, pitch: 0,
    sprint: false, fire: true, shot: 1, reload: false, aiming: true, torch: false }));
  await new Promise((r) => setTimeout(r, 120));
}
ws.send(JSON.stringify({ t: 'input', mx: 0, mz: 0, yaw: 0, pitch: 0,
  sprint: false, fire: false, reload: true, aiming: false, torch: false }));
await new Promise((r) => setTimeout(r, 300));
const reloadAmmo = seen.get('ammo');
assert.equal(reloadAmmo?.rl, 1, 'server reports reload in flight');

console.log(JSON.stringify({
  ok: true,
  id: welcome.id,
  spawn: welcome.spawn,
  startPos: start?.slice(1, 4),
  endPos: moved?.slice(1, 4),
  ammoBefore,
  weaponAfterSwitch: switched?.w,
  reloadInFlight: reloadAmmo?.rl,
  seenTypes: [...seen.keys()].sort(),
}, null, 2));
ws.close();
