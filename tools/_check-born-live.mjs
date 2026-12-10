// P408 live check: teleport 30 m from a specific born sprinter. At 30 m the
// ordinary quickGait tier is still only standard walk (ENEMY_RUN_RANGE = 12),
// so a speed over ENEMY_SPRINT_MIN can ONLY come from the born flag.
import { enemyBornSprinting, enemyIsQuick } from '../src/shared/enemies.js';
const ws = new WebSocket('ws://127.0.0.1:8791/ws');
const done = (code, msg) => { console.log(msg); try { ws.close(); } catch {} process.exit(code); };
setTimeout(() => done(1, 'TIMEOUT: no snapshot'), 15000);
ws.addEventListener('open', () => ws.send(JSON.stringify({ t: 'enter', name: 'borncheck' })));
const maxSpd = new Map();
let snapshots = 0;
let myId = null;
let bornId = null;
let controlId = null;
let teleported = false;
let tpAt = 0;
ws.addEventListener('message', (ev) => {
  if (typeof ev.data !== 'string') return;
  let m;
  try { m = JSON.parse(ev.data); } catch { return; }
  if (m.id !== undefined && myId === null) myId = m.id;
  if (!m.mobs) return;
  snapshots++;
  for (const row of m.mobs) {
    const spd = row[8];
    if (spd === undefined) continue;
    maxSpd.set(row[0], Math.max(maxSpd.get(row[0]) || 0, spd));
  }
  // 30 m out: pick ONE born sprinter and ONE slow control body, then teleport
  // next to the pair rather than chasing whichever body happens to be closest.
  if (!teleported && myId !== null && m.mobs.length) {
    const bornRow = m.mobs.find((r) => enemyBornSprinting(r[0]));
    const controlRow = m.mobs.find((r) => !enemyBornSprinting(r[0]) && !enemyIsQuick(r[0]));
    if (bornRow && controlRow) {
      bornId = bornRow[0];
      controlId = controlRow[0];
      teleported = true;
      tpAt = Date.now();
      const x = bornRow[1] + 30;
      const z = bornRow[3];
      fetch(`http://127.0.0.1:8791/tp?id=${myId}&x=${x.toFixed(1)}&z=${z.toFixed(1)}`).catch(() => {});
    }
    return;
  }
  if (!teleported || Date.now() - tpAt < 8000) return;
  const bornSpd = maxSpd.get(bornId) || 0;
  const controlSpd = maxSpd.get(controlId) || 0;
  console.log(`snapshots ${snapshots}  born id ${bornId} peak ${bornSpd.toFixed(2)} m/s @30 m`
    + `  control id ${controlId} peak ${controlSpd.toFixed(2)} m/s @30 m`);
  done(bornSpd >= 1.5 && controlSpd < 1 ? 0 : 1, bornSpd >= 1.5 && controlSpd < 1
    ? 'OK: born tier sprints at 30 m while the shambler stays in the walk band'
    : 'FAIL: born flag did not reach the authority speed');
});
ws.addEventListener('error', (e) => done(1, `ERR ${e.message ?? e}`));
