/**
 * P368 regression check — the damage ladder and the penetration path.
 *
 * Pure Node (no GPU, no server): imports the SAME shared modules the authority
 * runs, so it can assert both halves of the change without booting the room:
 *
 *   1. shots-to-kill on a 100 HP zombie, worst and best roll of the ±6 % jitter;
 *   2. the real `castSegment` + ignore-set loop that `resolveRound` performs,
 *      fired down a line of three bodies, per cartridge.
 *
 * Run: node tools/verify-weapon-damage.mjs   (exit 1 on any failed assertion)
 */
import { WEAPONS, rollDamage, DAMAGE_JITTER } from '../src/shared/weapons.js';
import { ENEMY_HP, ENEMY_HIT_TIERS } from '../src/shared/enemies.js';
import { castSegment, shotOut } from '../src/shared/combat.js';
import { terrainHeight } from '../src/shared/terrain.js';

const HEAD_MULT = ENEMY_HIT_TIERS.find((t) => t.head).mult;
let fails = 0;
const ok = (cond, msg) => {
  if (!cond) { fails++; console.log(`  FAIL  ${msg}`); } else console.log(`  ok    ${msg}`);
};

/** Damage range over a large sample of the deterministic roll. */
function rollRange(base, spread) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let s = 1; s < 20000; s++) {
    const d = rollDamage(base, s, spread);
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}
/** Shots needed, given a per-shot damage figure. */
function shots(dmg) {
  let hp = ENEMY_HP;
  let n = 0;
  while (hp > 0 && n < 99) { n++; hp -= dmg; }
  return n;
}
/** Distribution of shots-to-kill over the real deterministic roll. */
function shotHist(w, mult = 1) {
  const hist = new Map();
  const N = 40000;
  for (let s = 1; s <= N; s++) {
    let hp = ENEMY_HP;
    let n = 0;
    while (hp > 0 && n < 99) { n++; hp -= rollDamage(w.damage, s * 7919 + n * 131, w.damageSpread) * mult; }
    hist.set(n, (hist.get(n) || 0) + 1);
  }
  return hist;
}
function shotDistribution(w, mult = 1) {
  const hist = shotHist(w, mult);
  return [...hist.entries()].sort((a, b) => a[0] - b[0])
    .map(([n, c]) => `${n}:${((c / 40000) * 100).toFixed(0)}%`).join(' ');
}

console.log(`\n=== 1. damage ladder (HP ${ENEMY_HP}, per-gun roll, head ×${HEAD_MULT}) ===`);
const expect = {
  carbine: { torso: [2, 3], head: [1, 1] },
  rifle: { torso: [1, 2], head: [1, 1] },
  smg: { torso: [4, 5], head: [1, 1] },
  shotgun: { head: [2, 2] },
};
for (const [k, w] of Object.entries(WEAPONS)) {
  const [lo, hi] = rollRange(w.damage, w.damageSpread);
  const e = expect[k];
  const torso = [shots(lo), shots(hi)];
  const span = [Math.min(...torso), Math.max(...torso)];
  const head = [shots(lo * HEAD_MULT), shots(hi * HEAD_MULT)];
  console.log(`  ${k.padEnd(8)} base ${String(w.damage).padEnd(3)} ±${(w.damageSpread * 100).toFixed(0)}%`
    + ` (${lo.toFixed(2)}-${hi.toFixed(2)})  torso ${torso[0]}-${torso[1]}  head ${head[0]}-${head[1]}`
    + `  pierce ${w.pierce} × ${w.pierceFalloff}`);
  console.log(`           torso distribution: ${shotDistribution(w)}`);
  if (e.torso) ok(span[0] === e.torso[0] && span[1] === e.torso[1], `${k}: torso ${e.torso.join('-')} shots`);
  ok(head[0] === e.head[0] && head[1] === e.head[1], `${k}: head ${e.head.join('-')} shot(s)`);
}
// The owner's hard constraints, stated as numbers.
ok(shots(rollRange(WEAPONS.carbine.damage, WEAPONS.carbine.damageSpread)[1]) === 2,
  'carbine CAN kill in 2 (2-3 枪死)');
ok(shots(rollRange(WEAPONS.carbine.damage, WEAPONS.carbine.damageSpread)[0]) === 3,
  'carbine never needs 4, never kills in 1');
const rifleLo = rollRange(WEAPONS.rifle.damage, WEAPONS.rifle.damageSpread)[0];
const rifleHi = rollRange(WEAPONS.rifle.damage, WEAPONS.rifle.damageSpread)[1];
// P371 (owner: "mk14 改成 1-2 枪死（2 枪几率更高）"): the torso kill is now a
// genuine 1-or-2, so the assertions flip from "always 2" to "both happen, 2
// dominates, 3 never does".
ok(rifleHi >= ENEMY_HP, `rifle best single ${rifleHi.toFixed(1)} >= ${ENEMY_HP} (can one-shot)`);
ok(rifleLo < ENEMY_HP, `rifle worst single ${rifleLo.toFixed(1)} < ${ENEMY_HP} (not always one-shot)`);
ok(rifleLo * 2 >= ENEMY_HP, `rifle worst pair ${(rifleLo * 2).toFixed(1)} >= ${ENEMY_HP} (never 3)`);
{
  const hist = shotHist(WEAPONS.rifle);
  const one = (hist.get(1) || 0) / 40000;
  const two = (hist.get(2) || 0) / 40000;
  ok(one > 0.10 && one < 0.45, `rifle one-shot share ${(one * 100).toFixed(0)}% in 10-45%`);
  ok(two > one, `rifle 2-shot ${(two * 100).toFixed(0)}% > 1-shot ${(one * 100).toFixed(0)}% (2 枪几率更高)`);
  ok((hist.get(3) || 0) === 0, 'rifle never needs 3');
}
// P370: the MK14 must read as a full-power battle rifle, not a fat carbine.
// Real M80 (3,296 J) vs M855 (1,620 J) is a 2.03x energy ratio; the ladder now
// carries 2.00x — the cartridge, not a feel number.
const RIFLE_J = 3296;
const CARBINE_J = 1620;
const rifleRatio = WEAPONS.rifle.damage / WEAPONS.carbine.damage;
ok(Math.abs(rifleRatio - RIFLE_J / CARBINE_J) < 0.15,
  `rifle/carbine damage ${rifleRatio.toFixed(2)} within 0.15 of real energy ratio ${(RIFLE_J / CARBINE_J).toFixed(2)}`);
// Every body behind the first must still drop in 2 rounds of what is left.
for (let d = 1; d <= WEAPONS.rifle.pierce; d++) {
  const left = rifleLo * Math.pow(WEAPONS.rifle.pierceFalloff, d);
  ok(shots(left) === 2, `rifle body ${d + 1} (${left.toFixed(1)} dmg) still 2 shots`);
}
const smgLo = rollRange(WEAPONS.smg.damage, WEAPONS.smg.damageSpread)[0];
const smgHi = rollRange(WEAPONS.smg.damage, WEAPONS.smg.damageSpread)[1];
ok(smgLo * HEAD_MULT >= ENEMY_HP, `SMG worst head ${(smgLo * HEAD_MULT).toFixed(1)} >= ${ENEMY_HP}`);
ok(smgHi * 3 < ENEMY_HP, `SMG best 3-shot ${(smgHi * 3).toFixed(1)} < ${ENEMY_HP} (never 3)`);
const pelletLo = rollRange(WEAPONS.shotgun.damage, WEAPONS.shotgun.damageSpread)[0];
ok(pelletLo * HEAD_MULT * 2 >= ENEMY_HP, `2 shotgun pellets worst head ${(pelletLo * HEAD_MULT * 2).toFixed(1)} >= ${ENEMY_HP}`);
ok(pelletLo * HEAD_MULT < ENEMY_HP, `1 shotgun pellet head ${(pelletLo * HEAD_MULT).toFixed(1)} < ${ENEMY_HP} (must not one-shot)`);

console.log('\n=== 2. penetration through a line of bodies (real castSegment) ===');
const groundY = terrainHeight(0, 0);
const ZS = [-6, -12, -18];
function makeBody(id, z) {
  return { id, x: 0, y: groundY, z, vx: 0, vz: 0, dead: false, hp: ENEMY_HP, hitTiers: ENEMY_HIT_TIERS };
}

/** Replays `resolveRound`'s loop against a fresh line of three bodies. */
function fireLine(type, aimTier) {
  const w = WEAPONS[type];
  const bodies = ZS.map((z, i) => makeBody(900 + i, z));
  const ignore = new Set();
  const hits = [];
  const y = groundY + aimTier;
  let sx = 0;
  let sy = y;
  let sz = 0;
  const ex = 0;
  const ey = y;
  const ez = -30;
  let depth = 0;
  const dmg0 = rollDamage(w.damage, 4242, w.damageSpread);
  for (;;) {
    const hit = castSegment(sx, sy, sz, ex, ey, ez, bodies, shotOut, 0, 2, 0, 0, ignore);
    if (hit < 0) break;
    if (shotOut.target === 0) break;
    const body = bodies.find((b) => b.id === shotOut.target);
    const amount = dmg0 * Math.pow(w.pierceFalloff, depth);
    body.hp -= amount * shotOut.mult;
    hits.push({ id: shotOut.target, dmg: +(amount * shotOut.mult).toFixed(1), hp: +Math.max(0, body.hp).toFixed(1), head: shotOut.head });
    if (body.hp <= 0) body.dead = true;
    if (depth >= (w.pierce | 0)) break;
    ignore.add(shotOut.target);
    depth++;
    const dx = ex - sx;
    const dy = ey - sy;
    const dz = ez - sz;
    const len = Math.hypot(dx, dy, dz) || 1;
    const bump = Math.min(0.05, len * 0.5);
    sx = shotOut.x + (dx / len) * bump;
    sy = shotOut.y + (dy / len) * bump;
    sz = shotOut.z + (dz / len) * bump;
  }
  return { w, hits };
}

const torsoY = ENEMY_HIT_TIERS.find((t) => t.zone === 1).y;
for (const type of ['carbine', 'rifle', 'smg', 'shotgun']) {
  const { w, hits } = fireLine(type, torsoY);
  const bodies = hits.length;
  console.log(`  ${type.padEnd(8)} pierced ${bodies} of ${w.pierce + 1} allowed → `
    + hits.map((h) => `#${h.id - 900}:${h.dmg}dmg(→${h.hp}hp)`).join('  '));
  ok(bodies === Math.min(3, w.pierce + 1), `${type}: ${w.pierce + 1} body hit(s) in a line of 3`);
  for (let i = 1; i < hits.length; i++) {
    ok(Math.abs(hits[i].dmg - hits[i - 1].dmg * w.pierceFalloff) < 0.15,
      `${type}: body ${i + 1} keeps ×${w.pierceFalloff} of body ${i}`);
  }
}

// Head line: shotgun must need two pellets, the rest one.
const headY = ENEMY_HIT_TIERS.find((t) => t.head).y;
const pelletHead = rollDamage(WEAPONS.shotgun.damage, 4242, WEAPONS.shotgun.damageSpread) * HEAD_MULT;
ok(pelletHead < ENEMY_HP && pelletHead * 2 >= ENEMY_HP,
  `shotgun head line: one pellet ${pelletHead.toFixed(1)} hurts, two ${(pelletHead * 2).toFixed(1)} kills`);
const carbineHead = rollDamage(WEAPONS.carbine.damage, 4242, WEAPONS.carbine.damageSpread) * HEAD_MULT;
ok(carbineHead >= ENEMY_HP, `carbine head line: ${carbineHead.toFixed(1)} >= ${ENEMY_HP}`);
ok(headY > torsoY, 'head tier sits above the torso tier');

console.log(fails ? `\n${fails} FAILED\n` : '\nALL PASS\n');
process.exit(fails ? 1 : 0);
