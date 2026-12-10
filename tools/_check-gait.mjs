// Sanity check for the P404/P405 gait: two walk tiers + the P405 sprint tier,
// every body walking a clip whose own measured stride is within a readable
// clock of the speed the authority steps at.
import {
  ENEMY_BODIES, ENEMY_SPEED, ENEMY_STRIDE_SPEED, ENEMY_RUN_RANGE, ENEMY_SPRINT_MIN,
  ENEMY_BORN_SPRINT_SHARE, enemyIsQuick, enemyBornSprinting, enemyGaitSpeed,
  enemyKindOf, enemyBodyScale, makeEnemy, stepEnemy,
} from '../src/shared/enemies.js';
import { MOTION_KEYS, MOTIONS, SLOT_CLIPS, enemyMotion, enemySprintSpeed } from '../src/shared/motions.js';

console.log('pools', Object.fromEntries(Object.entries(SLOT_CLIPS).map(([k, v]) => [k, v.map((i) => MOTION_KEYS[i])])));
console.log('speeds', { walk: ENEMY_SPEED, stride: ENEMY_STRIDE_SPEED, sprintMin: ENEMY_SPRINT_MIN, runRange: ENEMY_RUN_RANGE });

// Measured bind ground speeds (tools/stride-table.mjs).
const BIND = {
  walkSlow: [0.4420, 0.1280, 0.8008],
  walkSlow2: [0.5971, 0.2629, 0.9099],
  walkMid: [0.9604, 0.3797, 1.1353],
  walkMid2: [0.8824, 0.4009, 0.9990],
  walkMid3: [1.1901, 0.4758, 1.3985],
  running1: [3.8520, 1.4613, 4.4196],
  running2: [2.2222, 0.8125, 2.5601],
};

const tally = {};
const rates = {};
for (let id = 1; id <= 4000; id++) {
  const m = enemyMotion(id);
  const kind = enemyKindOf(id);
  const scale = enemyBodyScale(id);
  const want = enemyGaitSpeed(enemyIsQuick(id));
  const walkKey = MOTION_KEYS[m.walk];
  {
    const ground = BIND[walkKey][kind - 1] * scale;
    (rates.walk = rates.walk || []).push(want / ground);
    tally.walk = (tally.walk || 0) + 1;
    if (id <= 6) {
      console.log(`id ${id} kind ${kind} tier walk    clip ${walkKey.padEnd(9)} speed ${want.toFixed(2)} ground ${ground.toFixed(3)} rate ${(want / ground).toFixed(2)}`);
    }
  }
  if (enemyBornSprinting(id) || enemyIsQuick(id)) {
    const sprintKey = MOTION_KEYS[m.sprint];
    if (!SLOT_CLIPS.sprint.includes(m.sprint)) throw new Error(`id ${id}: sprinter has no sprint clip (${sprintKey})`);
    const want2 = enemySprintSpeed(id);
    const ground = BIND[sprintKey][kind - 1] * scale;
    (rates.sprint = rates.sprint || []).push(want2 / ground);
    tally.sprint = (tally.sprint || 0) + 1;
    if (id <= 6) {
      console.log(`id ${id} kind ${kind} tier sprint  clip ${sprintKey.padEnd(9)} speed ${want2.toFixed(2)} ground ${ground.toFixed(3)} rate ${(want2 / ground).toFixed(2)}`);
    }
  }
}
for (const t of ['walk', 'sprint']) {
  const r = rates[t].slice().sort((a, b) => a - b);
  console.log(`${t}: n=${tally[t]} rate p05 ${r[Math.floor(r.length * 0.05)].toFixed(2)} med ${r[Math.floor(r.length / 2)].toFixed(2)} p95 ${r[Math.floor(r.length * 0.95)].toFixed(2)}`);
}

// stepEnemy: sprint inside ENEMY_RUN_RANGE, stride outside it. The mob is kept
// 10 m out and the sim short, so it cannot reach the 1.05 m stop line and the
// final speed is the converged tier speed, not a decay tail.
const player = { x: 10, z: 0, dead: false };
const e = makeEnemy(3, 0, 0, 0); // quickGait
for (let i = 0; i < 60; i++) stepEnemy(e, player, null, 1 / 30);
console.log(`quick mob 10 m from target: spd ${Math.hypot(e.vx, e.vz).toFixed(2)} (sprint band)`);
const far = makeEnemy(3, 0, 0, 0);
const player2 = { x: 30, z: 0, dead: false };
for (let i = 0; i < 180; i++) stepEnemy(far, player2, null, 1 / 30);
console.log(`mob at 30 m: spd ${Math.hypot(far.vx, far.vz).toFixed(2)} (stride band)`);
const slow = makeEnemy(2, 0, 0, 0); // shambler
for (let i = 0; i < 60; i++) stepEnemy(slow, player, null, 1 / 30);
console.log(`shambler 10 m from target: spd ${Math.hypot(slow.vx, slow.vz).toFixed(2)} (walk band, never sprints)`);
console.log('bodies', ENEMY_BODIES.map((b) => b.label).join(','));

// P408: 12% of ids are born sprinting, independent of the quickGait roll, and
// a born sprinter ignores the 12 m trigger — it is at sprint stride 30 m out.
const born = [];
for (let id = 1; id <= 4000; id++) if (enemyBornSprinting(id)) born.push(id);
const bornNotQuick = born.filter((id) => !enemyIsQuick(id));
console.log(`born sprinters ${born.length}/4000 (${(100 * born.length / 4000).toFixed(1)}%), `
  + `of which ${bornNotQuick.length} are NOT quickGait`);
if (Math.abs(born.length / 4000 - ENEMY_BORN_SPRINT_SHARE) > 0.02) throw new Error('born share off');
if (!bornNotQuick.length) throw new Error('born roll is correlated with quickGait');
const runner = makeEnemy(bornNotQuick[0], 0, 0, 0);
if (!runner.bornSprint || runner.quickGait) throw new Error('runner flags wrong');
for (let i = 0; i < 180; i++) stepEnemy(runner, player2, null, 1 / 30);
const runSpd = Math.hypot(runner.vx, runner.vz);
console.log(`born sprinter #${bornNotQuick[0]} at 30 m: spd ${runSpd.toFixed(2)} (sprint), `
  + `clip ${MOTION_KEYS[enemyMotion(bornNotQuick[0]).sprint]}`);
if (runSpd < ENEMY_SPRINT_MIN) throw new Error('born sprinter is not sprinting at 30 m');

