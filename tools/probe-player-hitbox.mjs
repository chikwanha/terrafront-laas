/**
 * P391 — the player's hit volume.
 *
 * Two contracts, both pure maths, both shared by the authority and the client's
 * prediction, so they can be tested without a browser:
 *
 *   clawConnects   a mob's claw reaches the player's CAPSULE (surface distance
 *                  horizontally, contact height vertically)
 *   blockOutOfMobs a player body cannot end a step inside a living mob
 *
 * The numbers asserted here are the authored ones, not copies: if someone
 * retunes `ENEMY_ATTACK_HIT_RANGE` or the body radius, the effective range check
 * below follows automatically and only a genuine regression fails.
 */
import {
  CLAW_CONTACT_HEIGHT, CLAW_VERTICAL_SLACK, MOB_BODY_RADIUS, PLAYER_BODY_RADIUS,
  PLAYER_STAND_HEIGHT, blockOutOfMobs, clawConnects, playerCapsuleOf,
} from '../src/shared/playerHitbox.js';
import { ENEMY_ATTACK_HIT_RANGE, ENEMY_CLAW_REACH } from '../src/shared/enemies.js';

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, info = '') {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    failures.push(name);
    console.log(`  FAIL  ${name}${info ? `  (${info})` : ''}`);
  }
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

const mob = (x, y, z, dead = false) => ({ x, y, z, dead });
const player = (x, y, z) => ({ x, y, z });

console.log('\n=== 1. claw reach: surface distance, effective centre distance ===');
// The authored centre range must survive the switch to a surface test. This is
// the whole reason ENEMY_CLAW_REACH exists instead of passing the centre range.
const effective = ENEMY_CLAW_REACH + PLAYER_BODY_RADIUS;
check('effective centre range equals ENEMY_ATTACK_HIT_RANGE',
  near(effective, ENEMY_ATTACK_HIT_RANGE),
  `reach ${ENEMY_CLAW_REACH} + r ${PLAYER_BODY_RADIUS} = ${effective}`);

const m0 = mob(0, 0, 0);
check('1.40 m away connects', clawConnects(m0, player(1.40, 0, 0), ENEMY_CLAW_REACH));
check('1.44 m away connects (just inside 1.45)', clawConnects(m0, player(1.44, 0, 0), ENEMY_CLAW_REACH));
check('1.46 m away misses (just outside 1.45)', !clawConnects(m0, player(1.46, 0, 0), ENEMY_CLAW_REACH));
check('0.80 m away connects (body to body)',
  clawConnects(m0, player(0.80, 0, 0), ENEMY_CLAW_REACH));

console.log('\n=== 2. claw height: the capsule decides, not |dy| ===');
// Claw contact point sits at CLAW_CONTACT_HEIGHT above the mob's feet.
const topOfBody = PLAYER_STAND_HEIGHT + CLAW_VERTICAL_SLACK;
console.log(`  claw height ${CLAW_CONTACT_HEIGHT} m, body ${PLAYER_STAND_HEIGHT} m,`
  + ` slack ${CLAW_VERTICAL_SLACK} m`);
check('same ground connects', clawConnects(m0, player(1.0, 0, 0), ENEMY_CLAW_REACH));
check('player 1.5 m up a ledge still connects (knees at claw height)',
  clawConnects(m0, player(1.0, 1.5, 0), ENEMY_CLAW_REACH));
check('player 1.7 m up a ledge is out of reach',
  !clawConnects(m0, player(1.0, 1.7, 0), ENEMY_CLAW_REACH));
check('player 1.0 m down a bank still connects',
  clawConnects(m0, player(1.0, -1.0, 0), ENEMY_CLAW_REACH));
check('player 1.3 m down a bank is out of reach',
  !clawConnects(m0, player(1.0, -1.3, 0), ENEMY_CLAW_REACH));
// The old rule was |dy| < 1.8 in BOTH directions, so a mob under a ledge hit a
// player standing 1.7 m above it. That is the case this change kills.
check('1.7 m vertical gap would have passed the old |dy| < 1.8 rule',
  Math.abs(1.7) < 1.8);

console.log('\n=== 3. capsule geometry ===');
const cap = playerCapsuleOf(player(2, 5, -3));
check('capsule starts at the feet', near(cap.y0, 5));
check('capsule ends one body height up', near(cap.y1, 5 + PLAYER_STAND_HEIGHT));
check('capsule radius is the body radius', near(cap.r, PLAYER_BODY_RADIUS));
check('capsule is where the player is', near(cap.x, 2) && near(cap.z, -3));

console.log('\n=== 4. blocking: a body cannot end a step inside a mob ===');
const minD = PLAYER_BODY_RADIUS + MOB_BODY_RADIUS;
const [bx, bz] = blockOutOfMobs(0.1, 0.05, 0, [mob(0, 0, 0)]);
const bd = Math.hypot(bx - 0, bz - 0);
check('pushed out to radius + radius', near(bd, minD, 1e-6), `got ${bd.toFixed(4)} want ${minD}`);

const [cx2, cz2] = blockOutOfMobs(0, 0, 0, [mob(0, 0, 0)]);
const cd = Math.hypot(cx2, cz2);
check('exactly co-located body is pushed out, not NaN', Number.isFinite(cd) && near(cd, minD, 1e-6),
  `got ${cd}`);

const [fx, fz] = blockOutOfMobs(2.0, 0, 0, [mob(0, 0, 0)]);
check('a body outside the radius is not moved', near(fx, 2.0) && near(fz, 0));

const [dx2, dz2] = blockOutOfMobs(0.1, 0.05, 0, [mob(0, 0, 0, true)]);
check('a corpse does not block (walked over)', near(dx2, 0.1) && near(dz2, 0.05));

const [hx, hz] = blockOutOfMobs(0.1, 0.05, 0, [mob(0, 3, 0)]);
check('a mob 3 m up a cliff does not block the player below',
  near(hx, 0.1) && near(hz, 0.05));

// Two mobs 0.9 m apart: less than 2 * minD (1.5), so no position satisfies both.
// The contract is "the pair push is applied and the result is not worse than the
// start" — a player who wedges themselves into a wall of bodies must not be
// teleported or frozen.
const pair = [mob(-0.45, 0, 0), mob(0.45, 0, 0)];
const [px, pz] = blockOutOfMobs(0, 0, 0, pair);
const freeGap = Math.min(Math.hypot(px + 0.45, pz), Math.hypot(px - 0.45, pz));
check('wedged between two bodies stays finite', Number.isFinite(px) && Number.isFinite(pz));
check('wedged push does not end deeper inside than it started',
  freeGap >= Math.min(Math.hypot(0 + 0.45, 0), Math.hypot(0 - 0.45, 0)) - 1e-6,
  `gap ${freeGap.toFixed(4)}`);
check('a body with no legal gap stands still instead of oscillating',
  near(px, 0) && near(pz, 0), `got (${px.toFixed(3)}, ${pz.toFixed(3)})`);

console.log('\n=== 5. no-op cost when nothing is near ===');
const [nx, nz] = blockOutOfMobs(7, 8, 0, []);
check('empty blocker list returns the input untouched', near(nx, 7) && near(nz, 8));

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed`);
if (fail) {
  console.log(`failed: ${failures.join(', ')}`);
  process.exit(1);
}
