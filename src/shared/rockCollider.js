/**
 * P329: the collision volume for ONE rock instance, derived from the mesh the
 * player actually sees.
 *
 * The old bake fitted a SPHERE to the rock: radius = 0.78 x the *class maximum*
 * bounds, centre 0.6r above the base. Two errors stacked up — a class maximum
 * is not the instance's own variant, and a sphere whose top sits at 1.6r is
 * taller than a squat blob whose top is at h — so the collider poked out of the
 * visible stone by 0.28 m on average (p90 0.45, max 0.87, measured over 2181
 * rocks by tools/probe-rock-collider.mjs). Rounds stopped in mid-air over low
 * stones and the impact decal hung there.
 *
 * A squat rock is an ellipsoid, not a ball: half-height ry = h/2 with the
 * centre at h/2 puts the collider's top EXACTLY on the mesh's top, and the
 * horizontal semi-axis comes from the mesh's own bounding radius (measured
 * from the instance origin at the base, so the farthest vertex of a blob whose
 * equator is its widest ring sits at sqrt(rxz^2 + (h/2)^2)).
 *
 * `height` and `radius` are the pool's per-VARIANT bounds at scale 1 (metres);
 * `y` is the instance origin, already sunk into the ground by the scatterer.
 */
export function rockCollider(y, scale, height, radius) {
  const ry = height * 0.5 * scale;
  const flat = Math.max(0.0025, radius * radius - (height * 0.5) * (height * 0.5));
  const rx = Math.sqrt(flat) * scale;
  return { rx, ry, cy: y + ry };
}

/** Ratios of the upstream walk radius — kept verbatim, see below. */
export const ROCK_VISUAL_K = 0.78;
export const ROCK_WALK_K = 0.82;
const ROCK_WALK_CAP_K = 0.9;

/**
 * Body push-out radius for a rock.
 *
 * Deliberately still the upstream formula on the CLASS bounds, not the
 * ellipsoid: the walk solver is a 2D circle test with no height term, so a
 * flat slab must keep its height-capped radius or it silently turns into a
 * wall you cannot step over. P142 (tree/rock scattering + push-out) is a
 * documented minefield; this fix is scoped to what a ROUND can hit. Changing
 * this number is a separate, separately-verified job.
 */
export function rockWalkRadius(scale, clsHeight, clsRadius) {
  const base = Math.min(clsRadius, clsHeight * ROCK_WALK_CAP_K);
  return base * scale * ROCK_VISUAL_K * ROCK_WALK_K;
}
