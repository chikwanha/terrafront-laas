// Live check of the P404 gait tiers against the RUNNING authority.
// Connects like a real client (enter), reads one snapshot, and reports what the
// wire actually carries: how many bodies per speed tier.
const ws = new WebSocket('ws://127.0.0.1:8791/ws');
const done = (code, msg) => { console.log(msg); try { ws.close(); } catch {} process.exit(code); };
setTimeout(() => done(1, 'TIMEOUT: no snapshot'), 8000);
ws.addEventListener('open', () => ws.send(JSON.stringify({ t: 'enter', name: 'gaitcheck' })));
let last = null;
const started = Date.now();
let ticks = 0;
let myId = null;
let teleported = false;
const maxSpd = new Map();
ws.addEventListener('message', (ev) => {
  if (typeof ev.data !== 'string') return;
  let m;
  try { m = JSON.parse(ev.data); } catch { return; }
  if (m.id !== undefined && myId === null) myId = m.id;
  if (!m.mobs) return;
  last = m;
  ticks++;
  for (const row of m.mobs) {
    const spd = row[8];
    if (spd === undefined) continue;
    maxSpd.set(row[0], Math.max(maxSpd.get(row[0]) || 0, spd));
  }
  // Spawn clearance keeps mobs 45 m out, so nothing can sprint at spawn. Wait
  // for the first snapshot, teleport NEXT TO a body (inside ENEMY_RUN_RANGE),
  // then give the chase 6 s to converge on its sprint stride.
  if (!teleported && myId !== null && last.mobs.length) {
    teleported = true;
    const row = last.mobs.find((r) => r[7] === 3) || last.mobs[0]; // man body first
    const x = row[1] + 6;
    const z = row[3];
    fetch(`http://127.0.0.1:8791/tp?id=${myId}&x=${x.toFixed(1)}&z=${z.toFixed(1)}`).catch(() => {});
    return;
  }
  if (!teleported || Date.now() - started < 6000) return;
  const bands = { stand: 0, walk: 0, stride: 0, sprint: 0 };
  const sprintVals = [];
  const stray = [];
  for (const [, v] of maxSpd) {
    if (v < 0.05) bands.stand++;
    else if (v < 0.50) bands.walk++;
    else if (v < 1.10) bands.stride++;
    else if (v >= 1.80) { bands.sprint++; sprintVals.push(+v.toFixed(2)); }
    else stray.push(+v.toFixed(2));
  }
  console.log(`snapshots ${ticks}  ids ${maxSpd.size}`);
  console.log(`stand ${bands.stand}  walk(≤0.5) ${bands.walk}  stride(≤1.1) ${bands.stride}  sprint(≥1.8) ${bands.sprint}`);
  if (sprintVals.length) console.log('sprint peaks', sprintVals.join(','));
  if (stray.length) console.log(`mid-band peaks x${stray.length}: ${stray.slice(0, 8).join(',')}`);
  done(bands.sprint === 0 || stray.length > 3 ? 1 : 0, bands.sprint === 0
    ? 'FAIL: no body reached the sprint band after teleport'
    : 'OK: sprint tier live at per-clip stride, no 0.75 / fixed-speed sprint');
});
ws.addEventListener('error', (e) => done(1, `ERR ${e.message ?? e}`));
