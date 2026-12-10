/**
 * P391: the player's own hit volume — and the mob cylinder that blocks it.
 *
 * Until now the player was a POINT as far as the world was concerned: every
 * claw test was `hypot(dx, dz) > range` against the body's origin, and nothing
 * stopped a player from walking straight through a zombie. Both are the same
 * omission: the player had no volume. This module gives it one, in the form
 * the rest of the game already uses for everything else (vertical cylinders
 * with a radius), so the authority and the client can share one definition.
 *
 * Deliberately dependency-free: no terrain, no obstacle table, no enemy list.
 * `movement.js` imports it for the blocking pass, `enemies.js` for the claw
 * reach, and both the server and the client run the identical code.
 */

/**
 * Body radius for hit purposes, metres. Same value as `obstacles.PLAYER_RADIUS`
 * on purpose — a body that is blocked 0.35 m from a trunk must also be hittable
 * 0.35 m from its centre, or the player gets "I am touching it and nothing
 * happens". Kept as a separate constant because the two may legitimately
 * diverge later (a crouch should shrink the hit radius but not the walk pad).
 */
export const PLAYER_BODY_RADIUS = 0.35;

/**
 * Standing height, metres, heel to crown. `movement.EYE_HEIGHT` is the camera
 * at 1.6, so 1.78 is that plus a head — the number is only used to decide
 * whether a claw at some height can touch this body at all.
 */
export const PLAYER_STAND_HEIGHT = 1.78;

/** Torso height used as the body's own probe point (same 0.9 as the obstacle
 *  pass, which tests trunks at `terrainHeight + 0.9`). */
export const PLAYER_TORSO_HEIGHT = 0.9;

/**
 * Authored radius of a mob's body as a physical obstacle, metres. Matches the
 * `0.4` that `stepEnemy` already passes to `resolveObstacles` for trunks — one
 * zombie must not be a wider obstacle than a tree trunk to the player walking
 * into it. The F1 slider overrides the live value below; this is the reset point.
 */
export const MOB_BODY_RADIUS_DEFAULT = 0.4;

/**
 * Live radius, tuned from the F1 panel (`mob.radius`). `export let` keeps the
 * ESM binding live: `blockOutOfMobs` reads the current number every tick, while
 * every other module that imports `MOB_BODY_RADIUS` sees the same value without
 * a re-import. The setter is the only way in, so a bad packet cannot make the
 * body negative or wide enough to fill the map.
 */
export let MOB_BODY_RADIUS = MOB_BODY_RADIUS_DEFAULT;
const MOB_RADIUS_MIN = 0.05;
const MOB_RADIUS_MAX = 1.2;

/** @param {number} v @returns {number} the clamped value now in force */
export function setMobBodyRadius(v) {
  MOB_BODY_RADIUS = Number.isFinite(v)
    ? Math.min(MOB_RADIUS_MAX, Math.max(MOB_RADIUS_MIN, v))
    : MOB_BODY_RADIUS_DEFAULT;
  return MOB_BODY_RADIUS;
}

/** @returns {number} back to the authored 0.4 */
export function resetMobBodyRadius() {
  return setMobBodyRadius(MOB_BODY_RADIUS_DEFAULT);
}

/**
 * Height above a mob's feet where its claw passes, metres. Chest height of a
 * 1.7–1.8 m body: the swing comes down and in, so the contact point is below
 * the shoulders. This is what makes "arm through a ledge" stop connecting.
 */
export const CLAW_CONTACT_HEIGHT = 1.12;

/**
 * Vertical slack on that claw test, metres. A body standing on a 0.3 m rise
 * with the mob below must still be hittable (its knees are at claw height), and
 * floating-point terrain heights must never flip a hit on a flat field. 0.45 is
 * the point where a waist-high ledge reads as "out of reach".
 */
export const CLAW_VERTICAL_SLACK = 0.45;

/**
 * The player's standing capsule: `{ x, z, y0, y1, r }`, `y0` at the feet.
 * Allocated per call — every caller uses it a handful of times per tick, and a
 * shared scratch object here would be a trap the first time two systems hold
 * one at the same time.
 *
 * @param {{ x: number, y: number, z: number }} p
 * @returns {{ x: number, z: number, y0: number, y1: number, r: number }}
 */
export function playerCapsuleOf(p) {
  return {
    x: p.x,
    z: p.z,
    y0: p.y,
    y1: p.y + PLAYER_STAND_HEIGHT,
    r: PLAYER_BODY_RADIUS,
  };
}

/**
 * Does this mob's claw touch the player's capsule?
 *
 * `centreRange` is the classic centre-to-centre range the caller already had
 * (`ENEMY_ATTACK_HIT_RANGE`); the horizontal test converts it to a SURFACE
 * distance by subtracting the body radius, so a bigger player body is reached
 * from further away WITHOUT changing the authored number. The vertical test is
 * new: the claw point must fall inside the capsule (plus slack) instead of the
 * old `|dy| < ENEMY_ATTACK_HEIGHT`, which let a mob under a ledge damage a
 * player standing a body-height and a half above it.
 *
 * @param {{ x: number, y: number, z: number }} mob
 * @param {{ x: number, y: number, z: number }} victim
 * @param {number} centreRange
 * @returns {boolean}
 */
export function clawConnects(mob, victim, centreRange) {
  const dx = victim.x - mob.x;
  const dz = victim.z - mob.z;
  const planar = Math.hypot(dx, dz);
  if (planar - PLAYER_BODY_RADIUS > centreRange) return false;
  const clawY = mob.y + CLAW_CONTACT_HEIGHT;
  const y0 = victim.y;
  const y1 = victim.y + PLAYER_STAND_HEIGHT;
  return clawY >= y0 - CLAW_VERTICAL_SLACK && clawY <= y1 + CLAW_VERTICAL_SLACK;
}

/** Does mob `m` occupy the same vertical slab as a body standing at `y`? */
function sharesBodySlab(m, y) {
  const bodyY = y + PLAYER_TORSO_HEIGHT;
  return !m.dead
    && bodyY >= m.y - 0.2 && bodyY <= m.y + PLAYER_STAND_HEIGHT + 0.2;
}

/**
 * Sweep the player's MOVEMENT against the mob cylinders, before committing it.
 *
 * `blockOutOfMobs` is a position-only push-out: it can only see where the body
 * ended up. If a step lands on the far side of a body (or of a pair with a gap
 * narrower than 2 x minD), the push-out happily places the player on that far
 * side — the body "clips through" the ring and escapes. This pass closes that
 * hole: for every live mob it solves the first intersection of the segment
 * start -> end with the expanded circle, moves to that contact, and slides the
 * remaining displacement along the tangent. The caller still runs
 * `blockOutOfMobs` afterwards for the touch case (start already overlapping).
 *
 * @param {number} x0 @param {number} z0 start
 * @param {number} x1 @param {number} z1 desired end
 * @param {number} y ground height of the player
 * @param {ReadonlyArray<{ x: number, z: number, y: number, dead?: boolean }>} mobs
 * @returns {[number, number]} clamped/slid `[x, z]`
 */
export function sweepBlockMobs(x0, z0, x1, z1, y, mobs) {
  if (!mobs || !mobs.length) return [x1, z1];
  const minD = PLAYER_BODY_RADIUS + MOB_BODY_RADIUS;
  const minD2 = minD * minD;
  let px = x0;
  let pz = z0;
  let tx = x1;
  let tz = z1;
  // Three contacts is enough for a single body plus the two sides of a wedge;
  // more only costs time, and the final push-out is the backstop.
  for (let iter = 0; iter < 3; iter++) {
    const dx = tx - px;
    const dz = tz - pz;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-10) break;
    let bestT = 2;
    let bestM = null;
    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      if (!sharesBodySlab(m, y)) continue;
      const fx = px - m.x;
      const fz = pz - m.z;
      const c = fx * fx + fz * fz - minD2;
      let t;
      if (c <= 0) {
        t = 0; // already touching/inside: resolve this contact first
      } else {
        const b = 2 * (fx * dx + fz * dz);
        const disc = b * b - 4 * len2 * c;
        if (disc <= 0) continue;
        t = (-b - Math.sqrt(disc)) / (2 * len2);
        if (t < 0 || t > 1) continue;
      }
      if (t < bestT) {
        bestT = t;
        bestM = m;
      }
    }
    if (!bestM) break;
    let nx = px + dx * bestT - bestM.x;
    let nz = pz + dz * bestT - bestM.z;
    let nl = Math.hypot(nx, nz);
    if (nl < 1e-6) {
      nx = dx;
      nz = dz;
      nl = Math.hypot(nx, nz) || 1;
    }
    nx /= nl;
    nz /= nl;
    // Contact point exactly on the expanded circle, then keep only the part of
    // the remaining displacement that is TANGENTIAL — walking into a body
    // slides around it instead of sticking (the P142 rule, applied earlier).
    const cx = bestM.x + nx * minD;
    const cz = bestM.z + nz * minD;
    let rx = tx - cx;
    let rz = tz - cz;
    const inward = rx * nx + rz * nz;
    if (inward < 0) {
      rx -= nx * inward;
      rz -= nz * inward;
    }
    px = cx;
    pz = cz;
    tx = cx + rx;
    tz = cz + rz;
  }
  return [tx, tz];
}

/**
 * Push a player body out of the mobs it is standing inside.
 *
 * Position-only, deliberately the same shape as `resolveObstacles`: velocity is
 * left pointing into the body, so the next tick's push-out makes the player
 * SLIDE along the zombie instead of sticking to it (the P142 fix, reused).
 *
 * Two passes because a player wedged between two mobs is pushed by the second
 * one after the first one moves them; a single pass leaves them intersecting
 * whichever mob was visited last, which reads as "stuck inside a zombie".
 *
 * Dead bodies are skipped: they are lying on the ground and blocking on a
 * corpse's 0.4 m cylinder is an invisible wall the player cannot see the reason
 * for. Live bodies are the ones with weight.
 *
 * @param {number} x
 * @param {number} z
 * @param {number} y ground height of the player, for the vertical gate
 * @param {ReadonlyArray<{ x: number, z: number, y: number, dead?: boolean }>} mobs
 * @returns {[number, number]} resolved `[x, z]`
 */
export function blockOutOfMobs(x, z, y, mobs) {
  const minD = PLAYER_BODY_RADIUS + MOB_BODY_RADIUS;
  const minD2 = minD * minD;
  // A zombie standing on a 2 m cliff above must not block the player walking
  // underneath it; the same bodyY the obstacle pass uses decides that.
  const overlaps = (m) => sharesBodySlab(m, y);
  /**
   * DEEPEST single overlap, metres — the acceptance test. Summing the depths was
   * tried and is wrong: between two bodies it can stay constant while the player
   * is pushed from "0.30 m inside both" to "0.60 m inside one and clear of the
   * other", i.e. total unchanged, worst case doubled. A push is only accepted if
   * no individual body ends up deeper inside the player than it already was.
   */
  const penAt = (px, pz) => {
    let worst = 0;
    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      if (!overlaps(m)) continue;
      const d = Math.hypot(px - m.x, pz - m.z);
      if (d < minD && minD - d > worst) worst = minD - d;
    }
    return worst;
  };
  const startPen = penAt(x, z);
  // Fast exit: the overwhelmingly common case is "nothing within 0.75 m", and
  // that must stay two squared-distance tests, not a penetration scan.
  if (startPen <= 1e-9) return [x, z];
  const x0 = x;
  const z0 = z;

  for (let pass = 0; pass < 2; pass++) {
    let moved = false;
    for (let i = 0; i < mobs.length; i++) {
      const m = mobs[i];
      if (!overlaps(m)) continue;
      const dx = x - m.x;
      const dz = z - m.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= minD2) continue;
      const d = Math.sqrt(d2);
      if (d < 1e-4) {
        // Exactly co-located: push along +x rather than dividing by zero. The
        // direction is arbitrary but stable, and the next tick separates them.
        x = m.x + minD;
        z = m.z;
      } else {
        x = m.x + (dx / d) * minD;
        z = m.z + (dz / d) * minD;
      }
      moved = true;
    }
    if (!moved) break;
  }
  // Two bodies closer together than 2 x minD leave NO legal position between
  // them: each pass pushes the player out of one and into the other, and the
  // pair oscillates to a point deeper inside than where it started (measured:
  // 0.45 m -> 0.15 m between two mobs 0.9 m apart). Standing still inside the
  // wedge is the honest answer — the body is genuinely stuck, and a jitter is
  // far worse than being blocked. The player frees themselves by walking out.
  if (penAt(x, z) > startPen + 1e-9) return [x0, z0];
  return [x, z];
}
