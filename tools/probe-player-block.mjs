/**
 * P391 — end-to-end: does a zombie actually STOP the player?
 *
 * The maths are covered by `probe-player-hitbox.mjs`; what this probe proves is
 * the WIRING. A shared helper that nobody passes a list to looks perfect in a
 * unit test and changes nothing in game — exactly the failure P390.1 shipped
 * (`animScratch` was referenced but never declared, and every offline check was
 * green). So this drives the REAL `stepPlayer` for 4 simulated seconds straight
 * into a stationary mob and measures where the body ends up.
 *
 *   walk into a mob      -> stops at PLAYER_BODY_RADIUS + MOB_BODY_RADIUS
 *   same walk, no mobs   -> passes the spot (the player IS free to move)
 *   walk into a corpse   -> passes (corpses are walked over)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepPlayer } from '../src/shared/movement.js';
import {
  MOB_BODY_RADIUS, PLAYER_BODY_RADIUS, blockOutOfMobs,
} from '../src/shared/playerHitbox.js';
import { installHeightmap } from '../src/shared/heightmap.js';
import { terrainHeight } from '../src/shared/terrain.js';

const ROOT = process.cwd();
const hm = readFileSync(join(ROOT, 'public', 'terrain', 'laas-heightmap.bin'));
installHeightmap(hm.buffer.slice(hm.byteOffset, hm.byteOffset + hm.byteLength));

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, info = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; failures.push(name); console.log(`  FAIL  ${name}${info ? `  (${info})` : ''}`); }
}

const DT = 1 / 30;
const STEPS = 120; // 4 s at 1.8 m/s = 7.2 m of walking

/** Fresh body at `(x, z)` on the ground, walking toward -z. */
function makeWalker(x, z, y) {
  return { x, y, z, vx: 0, vz: 0, yaw: 0, pitch: 0, torch: false };
}

function walkInto(startZ, mobs) {
  const p = makeWalker(0, startZ, terrainHeight(0, startZ));
  for (let i = 0; i < STEPS; i++) stepPlayer(p, { mx: 0, mz: -1 }, DT, mobs);
  return p;
}

const mobZ = -3;
// The mob stands on the SAME ground the walker does. Leaving it at y = 0 put it
// 20 m below the terrain, which the vertical gate correctly ignored — the first
// run of this probe "passed" while the walker strolled straight through.
const mob = { x: 0, z: mobZ, y: terrainHeight(0, mobZ), dead: false };
const minD = PLAYER_BODY_RADIUS + MOB_BODY_RADIUS;

// --- 1. walking into a living body ----------------------------------------
const blocked = walkInto(0, [mob]);
const dBlocked = Math.hypot(blocked.x - mob.x, blocked.z - mob.z);
console.log(`  walker ended at z=${blocked.z.toFixed(3)}, distance ${dBlocked.toFixed(3)} m`);
check('the walker is stopped by the body', dBlocked <= minD + 0.05,
  `dist ${dBlocked.toFixed(3)} > ${minD}`);
check('the walker did not pass through the body', blocked.z > mobZ,
  `z ${blocked.z.toFixed(3)} vs mob ${mobZ}`);
check('the stop distance is radius + radius', Math.abs(dBlocked - minD) <= 0.05,
  `dist ${dBlocked.toFixed(3)} want ${minD}`);

// --- 2. the same walk with no bodies --------------------------------------
const free = walkInto(0, []);
const dFree = Math.hypot(free.x - mob.x, free.z - mob.z);
console.log(`  unblocked walker ended at z=${free.z.toFixed(3)}, distance ${dFree.toFixed(3)} m`);
check('without bodies the same walk passes the spot (movement still works)',
  free.z < mobZ - 1.5, `z ${free.z.toFixed(3)}`);

// --- 3. corpses do not block ---------------------------------------------
const corpse = { x: 0, z: mobZ, y: terrainHeight(0, mobZ), dead: true };
const overCorpse = walkInto(0, [corpse]);
check('a corpse is walked over', overCorpse.z < mobZ - 1.5,
  `z ${overCorpse.z.toFixed(3)}`);

// --- 4. the push-out is idempotent (no jitter when already clear) ---------
const clearZ = mobZ - 3;
const [ox, oz] = blockOutOfMobs(0, clearZ, 0, [mob]);
check('a body already clear of every mob is not moved', ox === 0 && oz === clearZ,
  `(${ox}, ${oz})`);

// --- 5. sliding: walking diagonally past a body still makes progress ------
const p2 = makeWalker(0, 0, terrainHeight(0, 0));
let progressed = false;
for (let i = 0; i < STEPS; i++) {
  stepPlayer(p2, { mx: 0.8, mz: -1 }, DT, [mob]);
  if (p2.z < mobZ - 1) { progressed = true; break; }
}
check('a diagonal walk squeezes past the body instead of sticking', progressed,
  `ended (${p2.x.toFixed(3)}, ${p2.z.toFixed(3)})`);

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed`);
if (fail) {
  console.log(`failed: ${failures.join(', ')}`);
  process.exit(1);
}
