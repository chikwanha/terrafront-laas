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
  MOB_BODY_RADIUS, MOB_BODY_RADIUS_DEFAULT, PLAYER_BODY_RADIUS, blockOutOfMobs,
  clawConnects, resetMobBodyRadius, setMobBodyRadius, sweepBlockMobs,
} from '../src/shared/playerHitbox.js';
import { ENEMY_CLAW_REACH, lungeEnemy, makeEnemy } from '../src/shared/enemies.js';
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

// --- 6. P418: the F1 knob really moves the stop distance ------------------
// The setter must be a LIVE binding: ESM importers hold MOB_BODY_RADIUS, not a
// snapshot. A copy-on-import would make the slider look right in the panel and
// do nothing in `blockOutOfMobs` — the same class of bug as P390.1.
setMobBodyRadius(0.2);
check('the imported binding sees the tuned radius', MOB_BODY_RADIUS === 0.2,
  `got ${MOB_BODY_RADIUS}`);
const tuned = walkInto(0, [mob]);
const dTuned = Math.hypot(tuned.x - mob.x, tuned.z - mob.z);
check('radius 0.2 stops at 0.55 m', Math.abs(dTuned - (PLAYER_BODY_RADIUS + 0.2)) <= 0.05,
  `dist ${dTuned.toFixed(3)}`);
check('the tuned radius stops closer than the default', dTuned < dBlocked - 0.1,
  `${dTuned.toFixed(3)} vs ${dBlocked.toFixed(3)}`);
setMobBodyRadius(99);
check('a hostile value is clamped to 1.2', MOB_BODY_RADIUS === 1.2, `got ${MOB_BODY_RADIUS}`);
setMobBodyRadius(-3);
check('a negative value is clamped to 0.05', MOB_BODY_RADIUS === 0.05, `got ${MOB_BODY_RADIUS}`);
resetMobBodyRadius();
check('reset restores the authored 0.4', MOB_BODY_RADIUS === MOB_BODY_RADIUS_DEFAULT,
  `got ${MOB_BODY_RADIUS}`);

// --- 7. P419: a closed ring cannot be walked out of -------------------------
// Eight bodies on a 1.2 m circle: neighbours are 0.92 m apart, less than the
// 1.5 m a body needs to pass, so the only legal position is inside. Position-
// only push-out used to let a diagonal step land outside; the sweep must keep
// the walker in the pocket no matter which way it pushes.
const ringY = terrainHeight(0, 0);
const ring = [];
for (let i = 0; i < 8; i++) {
  const a = (i / 8) * Math.PI * 2;
  ring.push({ x: Math.cos(a) * 1.2, z: Math.sin(a) * 1.2, y: ringY, dead: false });
}
const ringWalker = makeWalker(0, 0, ringY);
for (let i = 0; i < 120; i++) stepPlayer(ringWalker, { mx: 1, mz: 0 }, DT, ring);
const ringR = Math.hypot(ringWalker.x, ringWalker.z);
check('a closed 1.2 m ring keeps the walker inside', ringR < 0.6,
  `escaped to r=${ringR.toFixed(3)}`);
const swept = sweepBlockMobs(0, mobZ + 1.4, 0, mobZ - 1.2,
  terrainHeight(0, mobZ + 1.4), [mob]);
check('a closed ring is not tunnelled by a long step', swept[1] > mobZ + 0.7,
  `swept to z=${swept[1].toFixed(3)}`);

// --- 8. P419: the committed lunge catches a backpedalling target ------------
// Wind-up is the longest pool clip's 32 % (1.09 s). Walk speed is 1.8 m/s, so
// the old planted swing lost ~2 m; the lunge must close enough to connect.
const lungeMob = makeEnemy(1, 0, -3);
lungeMob.attackLungeX = 0;
lungeMob.attackLungeZ = 1;
lungeMob.attackLunged = 0;
const runner = { x: 0, z: -1.85, y: terrainHeight(0, -1.85), dead: false };
for (let i = 0; i < 33; i++) {
  runner.z += 1.8 * DT;
  lungeEnemy(lungeMob, runner, DT);
}
const lungeDist = Math.hypot(runner.x - lungeMob.x, runner.z - lungeMob.z);
check('lunge follows a walking target into claw range',
  clawConnects(lungeMob, runner, ENEMY_CLAW_REACH),
  `dist ${lungeDist.toFixed(3)}`);
check('the lunge is capped (body only moved 1.8 m)', lungeMob.attackLunged <= 1.8 + 1e-6,
  `lunged ${lungeMob.attackLunged.toFixed(3)}`);

// Sprinting (4 m/s) is still a valid escape: the committed direction cannot
// chase a target that is already 3.7 m ahead by the contact frame.
const sprinterMob = makeEnemy(1, 0, -3);
sprinterMob.attackLungeX = 0;
sprinterMob.attackLungeZ = 1;
sprinterMob.attackLunged = 0;
const sprinter = { x: 0, z: -1.85, y: terrainHeight(0, -1.85), dead: false };
for (let i = 0; i < 33; i++) {
  sprinter.z += 4.0 * DT;
  lungeEnemy(sprinterMob, sprinter, DT);
}
check('a sprint still outruns the lunge (dodge stays real)',
  !clawConnects(sprinterMob, sprinter, ENEMY_CLAW_REACH),
  `dist ${Math.hypot(sprinter.x - sprinterMob.x, sprinter.z - sprinterMob.z).toFixed(3)}`);

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed`);
if (fail) {
  console.log(`failed: ${failures.join(', ')}`);
  process.exit(1);
}
