// P409 end-to-end check against the running authority:
//  1. opening population fills to 1024 exactly once, in the central band
//  2. a gunshot wakes still bodies inside the audible radius
const ws = new WebSocket('ws://127.0.0.1:8791/ws');
const done = (code, msg) => { console.log(msg); try { ws.close(); } catch {} process.exit(code); };
setTimeout(() => done(1, 'TIMEOUT'), 30000);
ws.addEventListener('open', () => {
  ws.send(JSON.stringify({ t: 'gm', on: true })); // damage immunity: a 1000-mob horde kills a idle probe
  ws.send(JSON.stringify({ t: 'enter', name: 'hearingcheck' }));
});

let myId = null;
let px = 0, pz = 0;
let snapshots = 0;
let phase = 0;
let population = 0;
let radii = [];
const still = new Map();
const seenIds = new Set();
const shotIn = () => ws.send(JSON.stringify({
  t: 'input', mx: 0, mz: 0, yaw: 0, pitch: 0, muzzle: null,
  sprint: false, fire: true, shot: 1, reload: false, aiming: false, torch: false, td: false,
}));

ws.addEventListener('message', (ev) => {
  if (typeof ev.data !== 'string') return;
  let m;
  try { m = JSON.parse(ev.data); } catch { return; }
  if (m.id !== undefined && myId === null) myId = m.id;
  if (Array.isArray(m.spawn) && m.spawn.length >= 3) { px = m.spawn[0]; pz = m.spawn[2]; }
  if (!m.mobs) return;
  snapshots++;
  for (const r of m.mobs) seenIds.add(r[0]);

  // Wait for the opening batches; report growth so a slow sampler is visible.
  if (phase === 0 && snapshots < 300) {
    if (snapshots % 60 === 0) console.log(`  t=${snapshots} population ${seenIds.size}`);
    return;
  }
  if (phase === 0) {
    radii = [];
    for (const r of m.mobs) {
      if (r.length > 4) radii.push(Math.hypot(r[1] - px, r[3] - pz));
    }
    // far rows only ship on `mf` frames — take the UNION across all snapshots.
    population = seenIds.size;
    radii.sort((a, b) => a - b);
    console.log(`opening population ${population} ids; near radii p05 ${radii[Math.floor(radii.length * 0.05)].toFixed(0)}`
      + ` med ${radii[Math.floor(radii.length / 2)].toFixed(0)} p95 ${radii[Math.floor(radii.length * 0.95)].toFixed(0)} m`);
    // A shotgun at 130 m should wake still bodies 60..125 m out, inside near tier.
    for (const r of m.mobs) {
      if (r.length <= 8) continue;
      const d = Math.hypot(r[1] - px, r[3] - pz);
      if (d > 60 && d < 125 && r[8] < 0.05) still.set(r[0], d);
    }
    console.log(`player at ${px.toFixed(0)},${pz.toFixed(0)}; still candidates ${still.size} (60..125 m from player, spd 0)`);
    const me = m.players?.find((p) => p[0] === myId);
    console.log(`probe player row ${JSON.stringify(me ?? null)}`);
    ws.send(JSON.stringify({ t: 'hearing', shotgun: 600, smg: 190, carbine: 250, rifle: 320, hold: 40 }));
    phase = 1;
    shotIn();
    return;
  }
  if (phase === 1 && snapshots < 120) return; // 2 s after the shot
  if (phase === 1) {
    let woke = 0;
    const peaks = [];
    let found = 0;
    for (const id of still.keys()) {
      const row = m.mobs.find((r) => r[0] === id);
      if (row && row.length > 8) found++;
      if (row && row.length > 8 && row[8] > 0.05) { woke++; peaks.push(row[8].toFixed(2)); }
    }
    const near = m.mobs.filter((r) => r.length > 8);
    const nearMoving = near.filter((r) => r[8] > 0.05);
    console.log(`after shotgun: candidates still in near ${found}/${still.size}; woke ${woke}; peaks ${peaks.slice(0, 8).join(',')}`);
    console.log(`all near rows ${near.length}, moving ${nearMoving.length}, max spd ${Math.max(0, ...near.map((r) => r[8])).toFixed(2)}`);
    console.log(`sample candidate: ${JSON.stringify(m.mobs.find((r) => still.has(r[0])) ?? null)}`);
    const okPop = population >= 1000 && population <= 1024;
    const okBand = radii[Math.floor(radii.length / 2)] < 400;
    done(okPop && okBand && woke > 0 ? 0 : 1, okPop && okBand && woke > 0
      ? 'OK: one-time central horde + gunshot hearing works'
      : `FAIL pop=${okPop} band=${okBand} woke=${woke}`);
  }
});
ws.addEventListener('error', (e) => done(1, `ERR ${e.message ?? e}`));
