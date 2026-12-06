/**
 * Enemy (zombie) numbers and the authority-owned step. Mirrors `movement.js`:
 * the ground, obstacles and world clamp are shared pure functions, so a mob
 * walks the same island as the players without pulling in three.js.
 *
 * P223: the first playable wave. Enemy ids live in a SEPARATE space from player
 * ids (see `ENEMY_ID_BASE` on the server) so a projectile hit can never be
 * mistaken for a player. Death leaves a corpse marker for the moment; the
 * ragdoll hook (`onEnemyDown`) is intentionally left as a pure event so a later
 * pass can attach Rapier bodies without touching the AI or the wire format.
 *
 * P360 (owner: "同屏 100+ 常驻、全图再高一个数量级、非常远的敌人也要能命中"):
 * the old 12-mob cap was a single flat pool simulated at 30 Hz with every pair
 * distance-tested. Scaling that to a thousand bodies is a CPU cliff, so the
 * population is now TIERED by distance from the nearest living player:
 *
 *   near (< 150 m)  every tick, full steering + separation + obstacle resolve
 *   mid  (150–340)  every 3rd tick, steering + obstacle resolve, no separation
 *   far  (>= 340)   every 8th tick, steering only
 *
 * Population is uniform over the 470 m play disc at ~1.5 mobs / 1000 m², which
 * is what puts ~105 bodies inside 150 m without any special-casing: "100 on
 * screen" is a consequence of density, not a second spawner.
 */

import { clampToWorld, ISLAND_RADIUS, terrainHeight, waterLevel } from './terrain.js';
import { slopeDegAt, SLOPE_SLIDE_MIN_DEG } from './movement.js';
import { resolveObstacles } from './obstacles.js';

export const ENEMY_KIND = 1;
/** Walk speed, m/s. Slower than a player's 1.8 walk so kiting works. */
export const ENEMY_SPEED = 1.15;
export const ENEMY_HP = 80;
/** P362: rendered zombie height. The GLB is normalized to this in the client,
 *  and the hit tiers below are laid out against the same number — changing one
 *  without the other silently makes the crosshair disagree with the model. */
export const ENEMY_HEIGHT = 1.75;
/**
 * P362: per-body-part hit tiers, stacked bottom to top like HIT_TIERS for
 * players. `zone`: 0 head, 1 torso, 2 limb; `mult` is the damage multiplier.
 * The shoulders tier is intentionally wider than the torso's upper edge so a
 * swing at an outstretched arm reads as a limb hit, not a whiff.
 */
export const ENEMY_HIT_TIERS = [
  // Ordered by PRIORITY (last touched wins), not by height: the torso must
  // beat the arm sphere at clavicle height, and the head must beat both when
  // the round grazes the top of the shoulders.
  { y: 1.36, r: 0.30, head: false, zone: 2, mult: 0.75 }, // arms
  { y: 0.49, r: 0.34, head: false, zone: 2, mult: 0.65 }, // legs
  { y: 1.02, r: 0.36, head: false, zone: 1, mult: 1 },    // torso
  { y: 1.62, r: 0.13, head: true, zone: 0, mult: 2 },     // head (top = 1.75 m)
];
/** Centre-to-centre distance at which the mob starts clawing. */
export const ENEMY_ATTACK_RANGE = 1.7;
/**
 * P275: vertical tolerance for the claw. `ENEMY_ATTACK_RANGE` is a PLANAR test
 * (x/z only) and enemies are pinned to `terrainHeight`, so a mob in the riverbed
 * or at the foot of a cliff used to claw a player standing metres above it —
 * damage arriving from a body the victim cannot see or reach. One body height
 * covers every slope a mob can actually stand on and nothing else.
 */
export const ENEMY_ATTACK_HEIGHT = 1.8;
/**
 * P360: 12 -> 6. Seven bodies fit around one capsule, so a 100-mob crowd still
 * lands 7 claws at once; at 12 damage that was 84 HP per second against a
 * 100 HP player and the wave was unplayable. Six keeps a surrounded player on
 * ~7 s of life, which is long enough to shoot a hole and leave.
 */
export const ENEMY_ATTACK_DAMAGE = 6;
export const ENEMY_ATTACK_COOLDOWN = 1.2;
/**
 * P362c: duration of the client's standing attack clip (`zombie attack_fit`).
 * The authority locks a swinging body in place for exactly this long and holds
 * the next swing until it elapses, so the animation is always fully visible.
 * Keep in sync with CLIP_SECONDS[attack] in client/enemyFleet.ts.
 */
export const ENEMY_ATTACK_ANIM_SECONDS = 2.533;
/**
 * P362d: seconds into the swing at which the claw actually connects. Damage is
 * no longer applied when the wind-up starts — the authority schedules it for
 * this frame, so the swing has a real dodge window and the hurt feedback lands
 * when the animation shows contact. Keep < ENEMY_ATTACK_ANIM_SECONDS.
 */
export const ENEMY_ATTACK_HIT_FRAME = 0.8;
/**
 * P360: hard cap on how many mobs may damage ONE player in the same tick. Nine
 * bodies can physically ring a capsule; without this the per-tick damage was
 * 9 × 6 = 54 and any crowd was an instant kill regardless of the per-mob value.
 * Three is the "you are genuinely surrounded" number and still survivable.
 */
export const ENEMY_ATTACK_CONCURRENT = 3;
/**
 * Keep mobs from stacking into one super-zombie (the upstream Z3D repulse).
 */
export const ENEMY_SEPARATION = 1.6;
export const ENEMY_SEPARATION_FORCE = 1.4;
/**
 * P360b: per-victim claw throttle, seconds. `ENEMY_ATTACK_CONCURRENT` alone is
 * not enough at this population: it caps each TICK, but every body owns its own
 * `nextAttack`, so 30 ticks × 3 bodies is up to 90 hits a second from a crowd.
 * A single victim-side gate makes incoming melee damage a fixed ~8 DPS no
 * matter whether three bodies or three hundred are touching, which is the only
 * way a 100+ crowd stays survivable. Bodies still play their attack animation;
 * only the damage is gated.
 */
export const ENEMY_HIT_INTERVAL = 0.75;
/**
 * P360: mobs now populate the whole play disc instead of a fringe ring. The
 * ring was fine for 12 bodies arriving from the forest; a standing population
 * has to already be where the player is, otherwise "100 on screen" only becomes
 * true after several minutes of walking towards the noise.
 */
export const ENEMY_SPAWN_INNER = Math.round(ISLAND_RADIUS * 0.08);
export const ENEMY_SPAWN_OUTER = Math.round(ISLAND_RADIUS * 0.98);
/** Standing population the spawner refills towards, corpses included. */
export const ENEMY_MAX_TOTAL = 1024;
/**
 * P360: refill budget. Refilling one body per tick from 0 would take 34 s, and
 * a simultaneous wipe would leave the island empty for that whole window. Eight
 * per tick fills the disc in ~4 s and restores a wipe in under a second.
 */
export const ENEMY_SPAWN_BATCH = 8;
/** Distance tiers. See the header comment for the per-tier simulation stride. */
export const ENEMY_NEAR_RADIUS = 150;
export const ENEMY_MID_RADIUS = 340;
export const ENEMY_NEAR_STRIDE = 1;
export const ENEMY_MID_STRIDE = 3;
export const ENEMY_FAR_STRIDE = 8;
/** Corpses fade out after this many seconds. P360: 6 -> 2.5, a 100-mob wipe at
 *  6 s left 100 extra bodies in the near tier, which is 100 more matrices and
 *  100 more snapshot rows for no visual gain. */
export const ENEMY_CORPSE_SECONDS = 2.5;
/** How close a wave may spawn to a living player. */
export const ENEMY_SPAWN_CLEARANCE = 45;

export function makeEnemy(id, x, z, tick = 0) {
  return {
    id,
    kind: ENEMY_KIND,
    x,
    z,
    y: terrainHeight(x, z),
    vx: 0,
    vz: 0,
    yaw: 0,
    hp: ENEMY_HP,
    /** P362: body-part hitboxes travel with the authority body, so a client
     *  cannot choose its own headshot geometry. */
    hitTiers: ENEMY_HIT_TIERS,
    dead: false,
    downAt: 0,
    nextAttack: tick + Math.round(ENEMY_ATTACK_COOLDOWN * 30),
    /** P362c: movement lock. While `tick < attackUntil` the body stands its
     *  ground so the claw animation reads — it may turn to face the target,
     *  but it may not walk, and it may not start another swing until this
     *  passes. Mirrors the client attack clip duration. */
    attackUntil: 0,
    spawnTick: tick,
    /** P360: staggered far/mid simulation phase, so the 8-tick tier does not
     *  move the entire population on the same tick. */
    phase: id & 7,
  };
}

/**
 * Pick a dry point anywhere on the play disc, away from every living player.
 * Returns null when this draw cannot honour the constraints — the caller simply
 * skips the spawn, no fallback into the player's face.
 */
export function sampleEnemySpawn(players, radiusFn = Math.random) {
  for (let i = 0; i < 12; i++) {
    const a = radiusFn() * Math.PI * 2;
    // sqrt keeps the samples area-uniform; a linear radius piles every mob into
    // the middle of the island.
    const r = Math.sqrt(radiusFn()) * (ENEMY_SPAWN_OUTER - ENEMY_SPAWN_INNER) + ENEMY_SPAWN_INNER;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (terrainHeight(x, z) < waterLevel(x, z) + 0.6) continue; // not in the water
    if (slopeDegAt(x, z) > SLOPE_SLIDE_MIN_DEG) continue; // would slide on spawn
    let clear = true;
    for (const p of players) {
      if (p.dead) continue;
      if (Math.hypot(p.x - x, p.z - z) < ENEMY_SPAWN_CLEARANCE) { clear = false; break; }
    }
    if (!clear) continue;
    const [ox, oz] = resolveObstacles(x, z, 0.4);
    return [ox, oz];
  }
  return null;
}

/**
 * One movement tick. `target` is the nearest living player record (or null);
 * `neighbors` is the local separation set — the caller supplies only the
 * 3 × 3 cells around this body (see `buildEnemyGrid` / `collectNeighbors`), so
 * a thousand mobs no longer cost a thousand squared distance tests.
 *
 * `solid` skips the obstacle pass for the far tier: those bodies are 340 m+
 * away, behind fog, and paying a two-pass trunk sweep for them is the single
 * most expensive thing the tiered AI would do.
 */
export function stepEnemy(e, target, neighbors, dt, solid = true) {
  if (e.dead) return e;
  let mx = 0;
  let mz = 0;
  if (target && !target.dead) {
    const dx = target.x - e.x;
    const dz = target.z - e.z;
    const d = Math.hypot(dx, dz) || 1;
    // Stop a hair short of the body so the attack range is reachable without
    // the two capsules occupying the same point.
    if (d > ENEMY_ATTACK_RANGE * 0.8) {
      mx = dx / d;
      mz = dz / d;
    }
    e.yaw = mx || mz ? Math.atan2(-mx, -mz) : Math.atan2(-dx, -dz);
  }
  if (neighbors) {
    let sx = 0;
    let sz = 0;
    for (const other of neighbors) {
      if (other.dead) continue;
      const dx = e.x - other.x;
      const dz = e.z - other.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 0.0001 && d2 < ENEMY_SEPARATION * ENEMY_SEPARATION) {
        const d = Math.sqrt(d2);
        sx += dx / d;
        sz += dz / d;
      }
    }
    mx += sx * ENEMY_SEPARATION_FORCE;
    mz += sz * ENEMY_SEPARATION_FORCE;
  }
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const k = 1 - Math.exp(-dt * (len > 0.05 ? 11 : 8));
  e.vx += (mx * ENEMY_SPEED - e.vx) * k;
  e.vz += (mz * ENEMY_SPEED - e.vz) * k;
  const [cx, cz] = clampToWorld(e.x + e.vx * dt, e.z + e.vz * dt, 10);
  if (cx !== e.x + e.vx * dt) e.vx = 0;
  if (cz !== e.z + e.vz * dt) e.vz = 0;
  e.x = cx;
  e.z = cz;
  if (solid) {
    const [ox, oz] = resolveObstacles(e.x, e.z, 0.4);
    e.x = ox;
    e.z = oz;
  }
  e.y = terrainHeight(e.x, e.z);
  return e;
}

/* ------------------------------------------------------------------ grid */

/** Cell side, metres. Equal to the separation diameter would be wrong: two
 *  bodies exactly `ENEMY_SEPARATION` apart land in adjacent cells, and we only
 *  scan 3 × 3, so the cell must be at least as large as the interaction radius.
 *  2 m covers it with margin and keeps the bucket count low. */
export const ENEMY_GRID_CELL = ENEMY_SEPARATION;

/**
 * Pack a cell coordinate pair into one integer key. Coordinates are clamped to
 * the play disc (± 470 m), so ± 300 cells at ~1.6 m — 641 values per axis, which
 * fits 1024 comfortably. No hashing: integer Map keys avoid string allocation
 * for every one of the thousand inserts per rebuild.
 */
const GRID_BIAS = 512;
const GRID_STRIDE = 1024;
export function gridKey(x, z) {
  const gx = Math.floor(x / ENEMY_GRID_CELL) + GRID_BIAS;
  const gz = Math.floor(z / ENEMY_GRID_CELL) + GRID_BIAS;
  return gx * GRID_STRIDE + gz;
}

/** Bucket every body in `list` by cell. One Map per batch per rebuild. */
export function buildEnemyGrid(list, grid = new Map()) {
  grid.clear();
  for (const e of list) {
    const key = gridKey(e.x, e.z);
    const bucket = grid.get(key);
    if (bucket) bucket.push(e);
    else grid.set(key, [e]);
  }
  return grid;
}

/**
 * Push the 3 × 3 neighbourhood of `e` into `out` (which is cleared first) and
 * return it. The returned array is a shared scratch owned by the caller — do
 * not hold it across a `stepEnemy` call if the caller reuses it.
 */
export function collectNeighbors(e, grid, out) {
  out.length = 0;
  const gx = Math.floor(e.x / ENEMY_GRID_CELL) + GRID_BIAS;
  const gz = Math.floor(e.z / ENEMY_GRID_CELL) + GRID_BIAS;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const bucket = grid.get((gx + dx) * GRID_STRIDE + (gz + dz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const other = bucket[i];
        if (other !== e && !other.dead) out.push(other);
      }
    }
  }
  return out;
}
