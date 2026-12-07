/**
 * P372 unit probe: the zombie's capsule hit boxes against the rendered body.
 *
 * Pure Node — no browser, no GPU. Every case fires a real `castSegment` sweep at
 * a floating body so the result is the authority's own decision, and prints the
 * distance in metres along the round, the zone it resolved to, and the damage
 * multiplier.
 *
 * The point of the probe is the pair of columns: a shot that grazes the DRAWN
 * silhouette must hit, and a shot 30 cm off it must miss. The old sphere table
 * failed the second half (a 0.72 m chest ball covered half a metre of air).
 *
 *   node tools/probe-enemy-zones.mjs
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { castSegment } from '../src/shared/combat.js';
import { makeEnemy, ENEMY_HEIGHT, ENEMY_BODIES,
  ENEMY_HIT_TIERS, ENEMY_HIT_TIERS_WOMAN } from '../src/shared/enemies.js';
import { installHeightmap } from '../src/shared/heightmap.js';

const ROOT = process.cwd();
const hm = readFileSync(join(ROOT, 'public', 'terrain', 'laas-heightmap.bin'));
installHeightmap(hm.buffer.slice(hm.byteOffset, hm.byteOffset + hm.byteLength));

const mkOut = () => ({ dist: 0, target: 0, head: false, zone: 1, mult: 1, kind: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 });
// P389: `enemyKindOf(id) = id % 3 + 1`, so 0/3/6 are the man, 1/4/7 the small
// woman, 2/5/8 the tall one. The man cases below are in HIS 1.834 m bind space.
const e = makeEnemy(3, 0, 20);
e.y = 1000; // float it so the ground march never decides the test

/**
 * Fire along +Z at a lateral offset `offX`, at height `offY` above the feet.
 * `from` is the z the round starts at (default 0, i.e. 20 m in front of him).
 */
// P387: cases are ABSOLUTE metres in the table's own space — BIND space with the
// soles at 0 — the same space the baked capsules live in. `shoot` applies only
// the per-body roll, exactly as `castSegment` does. P386 kept the cases in a
// 1.359 m reference frame and rescaled them per rig; regenerating the tables from
// each model's own silhouette (tools/derive-hit-tiers.mjs) makes that indirection
// pointless and one more thing that can drift.
function shoot(offX, offY, from = 0, body = e) {
  const out = mkOut();
  const k = body.bodyScale ?? 1;
  // The tables are in MODEL space, and the renderer draws the rig rotated by PI
  // (`x' = -x`), exactly like the baked capsules. A case written with the
  // table's own x therefore has to be fired at the OPPOSITE world x — the same
  // mirror that made the P385 hitbox bug invisible on a symmetric body.
  const wx = -offX * k;
  const hit = castSegment(wx, body.y + offY * k, from,
    wx, body.y + offY * k, 40, [body], out, 0, 2);
  return { hit, out };
}

const cases = [
  // name                    offX    offY   want
  ['head centre',         -0.148, 1.633, { zone: 0, mult: 5.0 }],
  ['head off-centre +8cm', -0.068, 1.633, { zone: 0, mult: 5.0 }],
  ['chest',               -0.043, 1.200, { zone: 1, mult: 1.0 }],
  ['belly',               -0.043, 1.000, { zone: 1, mult: 1.0 }],
  ['pelvis',              -0.043, 0.950, { zone: 1, mult: 1.0 }],
  ['right thigh',         -0.198, 0.500, { zone: 2, mult: 0.65 }],
  ['left thigh',           0.184, 0.500, { zone: 2, mult: 0.65 }],
  ['right shin',          -0.198, 0.200, { zone: 2, mult: 0.65 }],
  ['left arm',             0.446, 0.900, { zone: 2, mult: 0.75 }],
  // A stooped body's arm and leg AABBs overlap around the hip (her hand hangs
  // to knee height, her leg box is as wide as the pelvis). Either limb reading is
  // correct there, so this one asserts the ZONE only.
  ['right arm',           -0.393, 0.900, { zone: 2, limb: true }],
  ['MISS above crown',    -0.148, 1.800, null],
  ['MISS above head +20cm', -0.148, 1.950, null],
  ['MISS beside chest',    0.850, 1.450, null],
  ['MISS beside arm +60cm', 1.000, 0.900, null],
  ['MISS beside leg',      -1.000, 0.500, null],
  ['MISS under feet',      0.000, -0.300, null],
];

let pass = 0;
for (const [name, offX, offY, want] of cases) {
  const { hit, out } = shoot(offX, offY);
  const miss = want === null;
  const ok = miss
    ? hit < 0
    : hit >= 0 && out.zone === want.zone
      && (want.limb ? out.mult === 0.65 || out.mult === 0.75 : Math.abs(out.mult - want.mult) < 1e-6);
  if (ok) pass++;
  console.log(`[hitbox] ${name.padEnd(24)} hit=${hit.toFixed(2).padStart(6)} zone=${out.zone} mult=${out.mult} ${ok ? 'PASS' : 'FAIL'}`);
}

// --- depth: his back is not a second chest -----------------------------------
{
  const out = mkOut();
  const hit = castSegment(-0.043, e.y + 1.20, 20.90, -0.043, e.y + 1.20, 40, [e], out, 0, 2);
  const ok = hit < 0;
  if (ok) pass++;
  console.log(`[hitbox] ${'MISS 45cm behind chest'.padEnd(24)} hit=${hit.toFixed(2).padStart(6)} zone=${out.zone} mult=${out.mult} ${ok ? 'PASS' : 'FAIL'}`);
}

// --- facing: the chest offset must follow yaw --------------------------------
for (const yaw of [0, Math.PI / 2, Math.PI]) {
  const body = makeEnemy(2, 0, 20);
  body.y = 1000;
  body.yaw = yaw;
  // His front is -Z rotated by yaw; stand 6 m out along that vector.
  const fx = -Math.sin(yaw);   // his facing, game convention (yaw 0 -> -Z)
  const fz = -Math.cos(yaw);
  const ox = fx * 6;           // stand six metres in front of him
  const oz = 20 + fz * 6;
  const out = mkOut();
  // Fire back at his CHEST down his own facing line. P387: his head sits 15 cm
  // off the centre line in the regenerated table, so a shot straight down the
  // facing axis proves nothing about yaw — the chest tier straddles x = 0.
  const chestTier = (body.hitTiers ?? []).find((t) => t.zone === 1);
  const hy = body.y + ((chestTier.y0 + chestTier.y1) * 0.5) * (body.bodyScale ?? 1);
  const hit = castSegment(ox, hy, oz, ox - fx * 12, hy, oz - fz * 12, [body], out, 0, 2);
  const ok = hit >= 0 && out.zone === 1;
  if (ok) pass++;
  console.log(`[hitbox] ${`chest-on, yaw ${(yaw * 180 / Math.PI).toFixed(0)}deg`.padEnd(24)} hit=${hit.toFixed(2).padStart(6)} zone=${out.zone} mult=${out.mult} ${ok ? 'PASS' : 'FAIL'}`);
}

// --- sweep: a sprinting body must not slip out of its own hit box ------------
{
  const runner = makeEnemy(3, 0, 20);
  runner.y = 1000;
  runner.vz = -8; // 8 m/s towards the shooter
  const out = mkOut();
  // The round covers z 0..21 in one 30 Hz tick; the body sweeps from z=20 to
  // 20 - 8*(1/30) = 19.73. Neither the round nor the body may tunnel past the
  // other inside that window.
  const hit = castSegment(-0.043, runner.y + 1.20, 0, -0.043, runner.y + 1.20, 21, [runner], out, 1 / 30, 2);
  const ok = hit >= 0 && out.target === 3;
  if (ok) pass++;
  console.log(`[hitbox] ${'sweep, body closing 8m/s'.padEnd(24)} hit=${hit.toFixed(2).padStart(6)} zone=${out.zone} mult=${out.mult} ${ok ? 'PASS' : 'FAIL'}`);
}

// --- P377: the woman rig is taller; her own table must fit her own crown ----
{
  // P389: `enemyKindOf(id) = id % 3 + 1`, so id 1 is the small woman rig
  // (`zombie_woman_1`, 0.688 m bind). It used to be id 6 under the two-body
  // rule; that id is the MAN now and every case below measured his shins.
  const woman = makeEnemy(1, 0, 20);
  woman.y = 1000;
  // Absolute metres in HER table's bind space (0.688 m T-pose, arms out).
  const map = [['head', -0.015, 0.625, { zone: 0, mult: 5.0 }], ['chest', 0.015, 0.450, { zone: 1, mult: 1.0 }],
    ['arm', 0.100, 0.450, { zone: 2, mult: 0.75 }], ['MISS above crown', -0.015, 0.700, null]];
  for (const [name, ox, oy, want] of map) {
    const { hit, out } = shoot(ox, oy, 0, woman);
    const ok = want === null ? hit < 0 : hit >= 0 && out.zone === want.zone && Math.abs(out.mult - want.mult) < 1e-6;
    if (ok) pass++;
    console.log(`[hitbox] ${`woman ${name}`.padEnd(24)} hit=${hit.toFixed(2).padStart(6)} zone=${out.zone} mult=${out.mult} ${ok ? 'PASS' : 'FAIL'}`);
  }
}

const top = Math.max(...ENEMY_HIT_TIERS.map((t) => (t.y1 ?? t.y) + (t.ry ?? Math.max(t.rx ?? t.r, t.rz ?? t.r))));
const topWoman = Math.max(...ENEMY_HIT_TIERS_WOMAN.map((t) => (t.y1 ?? t.y) + (t.ry ?? Math.max(t.rx ?? t.r, t.rz ?? t.r))));
console.log(`[hitbox] P389 body binds ${ENEMY_BODIES.map((b) => `${b.label} ${b.bindHeight.toFixed(3)} m `
  + `(drawn ${b.heightMin}-${b.heightMax})`).join(', ')}; max frame ${ENEMY_HEIGHT} m`);
console.log(`[hitbox] tier stack top man ${top.toFixed(3)} m, woman ${topWoman.toFixed(3)} m, tiers ${ENEMY_HIT_TIERS.length}`);
console.log(`[hitbox] VERDICT ${pass}/${cases.length + 9} PASS`);
process.exitCode = pass === cases.length + 9 ? 0 : 1;
