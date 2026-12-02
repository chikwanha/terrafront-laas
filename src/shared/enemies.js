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
 */
import { clampToWorld, ISLAND_RADIUS, terrainHeight, waterLevel } from './terrain.js';
import { slopeDegAt, SLOPE_SLIDE_MIN_DEG } from './movement.js';
import { resolveObstacles } from './obstacles.js';

export const ENEMY_KIND = 1;
/** Walk speed, m/s. Slower than a player's 1.8 walk so kiting works. */
export const ENEMY_SPEED = 1.15;
export const ENEMY_HP = 80;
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
export const ENEMY_ATTACK_DAMAGE = 12;
export const ENEMY_ATTACK_COOLDOWN = 1.2;
/** Keep mobs from stacking into one super-zombie (the upstream Z3D repulse). */
export const ENEMY_SEPARATION = 1.6;
export const ENEMY_SEPARATION_FORCE = 1.4;
/** Horizontal ring the spawner samples, relative to the island rather than
 *  the square world. The old 190-226 m ring sat in the middle of the expanded
 *  map; now waves arrive from the island's outer forest. */
export const ENEMY_SPAWN_INNER = Math.round(ISLAND_RADIUS * 0.66);
export const ENEMY_SPAWN_OUTER = Math.round(ISLAND_RADIUS * 0.88);
/** Cap and cadence, tick-independent where possible. */
export const ENEMY_MAX_ALIVE = 12;
export const ENEMY_SPAWN_INTERVAL = 3;
/** Corpses fade out after this many seconds; ragdolls will take over later. */
export const ENEMY_CORPSE_SECONDS = 6;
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
    dead: false,
    downAt: 0,
    nextAttack: tick + Math.round(ENEMY_ATTACK_COOLDOWN * 30),
    spawnTick: tick,
  };
}

/**
 * Pick a dry point on the outer ring, away from every living player. Returns
 * null when the island cannot honour the constraints this draw — the caller
 * simply skips the spawn, no fallback into the player's face.
 */
export function sampleEnemySpawn(players, radiusFn = Math.random) {
  for (let i = 0; i < 32; i++) {
    const a = radiusFn() * Math.PI * 2;
    const r = ENEMY_SPAWN_INNER + radiusFn() * (ENEMY_SPAWN_OUTER - ENEMY_SPAWN_INNER);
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
 * `mates` is the enemy Map/array for the separation steering. Position-only
 * push-out lets a mob slide around a trunk exactly like a player does.
 */
export function stepEnemy(e, target, mates, dt, tickRate = 30) {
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
    e.yaw = Math.atan2(-mx, -mz);
  }
  if (mates) {
    let sx = 0;
    let sz = 0;
    for (const other of mates) {
      if (other === e || other.dead) continue;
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
  const [ox, oz] = resolveObstacles(e.x, e.z, 0.4);
  e.x = ox;
  e.z = oz;
  e.y = terrainHeight(e.x, e.z);
  return e;
}
