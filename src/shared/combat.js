/**
 * Ballistics, shared by the server (authority) and the client (visual flight).
 *
 * Every round is a real projectile. It leaves the muzzle at `MUZZLE_SPEED`,
 * falls under `GRAVITY`, and is resolved by sweeping the segment it covered
 * since the last step — no hitscan anywhere. A shot at a running target needs
 * lead, a shot at 300 m needs elevation, and a ridge really does stop the round
 * mid-flight instead of ending the ray at the ridge and calling it a miss.
 *
 * Physics alone would make the reticle lie, though. In third person the muzzle
 * sits 24 cm right and 24 cm below the eye, so a round fired along the view axis
 * sprays to the side of the crosshair at close range. The fix is unchanged from
 * the hitscan version but now only applies to the *launch*: trace the camera's
 * centre line once to find what the crosshair covers (`viewPoint`), then aim the
 * round from the rifle at that point (`aimPoint`). Past that point physics owns
 * the shot, so aiming at a head at 200 m and getting a body hit is a real
 * consequence of drop, not a bug.
 *
 * Bodies are vertical capsules swept across the tick (a capsule per tick). A
 * 780 m/s round moves 26 m per tick, so a point test would tunnel through
 * everyone; sweeping both the round and the body also means a strafing target
 * cannot slide out of its own hitbox between ticks.
 *
 * P372: a body is a LIST of capsules in its own frame — head, chest, two arms,
 * two legs for a zombie (see `ENEMY_HIT_TIERS`) — not one fat sphere per part.
 * A sphere is as wide front-to-back as it is side-to-side, which put 25 cm of
 * empty air off each flank; the capsule is the shape CS:GO moved to in 2015 for
 * exactly the "hitbox must not poke out of the skin" reason.
 */
import { terrainHeight } from './terrain.js';
import { obstacleHit, pointObstacle, rayObstacles } from './obstacles.js';

/** Furthest the crosshair trace looks, metres. Not a range limit: the round's
 *  own flight time is. Sky shots are the only ones that walk this far.
 *  P321 (owner: "准星能瞄1000米") — raised 420 → 1000 so the sight ray (and the
 *  solver's target plane) reaches a kilometre. Drag stays the same model: past
 *  ~500 m it is optimistic on retained speed, which only makes drop slightly
 *  shallower than a real round would (see DRAG_K). */
export const SHOT_RANGE = 1000;
/** Ray origin height above the feet. Slightly under the eye, so the muzzle
 *  line and the sight line agree at the ranges that matter. */
export const SHOT_ORIGIN = 1.58;
/** Damage multiplier for the head sphere. */
export const HEAD_MULT = 2;
/**
 * P209: how far past the PLAYER'S OWN POSITION the third-person sight ray
 * starts caring about terrain and trunks/rocks, in metres. The camera sits a
 * boom-length BEHIND the player, so whatever the player is leaning against
 * (a trunk at the back, a wall corner) lies between camera and player and used
 * to latch the crosshair — `aimPoint` landed on that scenery and the round
 * flew backwards into the tree at the shooter's back. Ground/obstacle hits
 * inside camera→player gap + this margin are skipped; body spheres are NOT
 * (a body hugging the player's back is real contact, and the full segment
 * keeps close-range face shots alive). The margin covers the trunk radius the
 * player leans on plus the shoulder offset that keeps the sight ray off the
 * body axis. Bullets themselves launch from the muzzle with their own sweep,
 * so scenery genuinely in FRONT of the player is still hit by the round.
 */
export const AIM_BACK_MARGIN = 0.5;

/** Downward acceleration for every round, m/s². Shared so the client's visual
 *  arc lands where the server's damage lands. */
export const GRAVITY = 9.81;
/**
 * Muzzle velocity, m/s. A real 5.56 leaves at ~900 (M855 from a 20" barrel:
 * 922); 780 matches a ~240 mm barrel and keeps drops readable — with air drag
 * 9 cm at 100 m, 38 cm at 200 m, 91 cm at 300 m — without making lead
 * mandatory inside 50 m, where most of this map's fights happen.
 */
export const MUZZLE_SPEED = 780;
/**
 * Quadratic air-drag coefficient, 1/m: a_drag = -DRAG_K * |v| * v.
 *
 * Derived, not guessed, from the 5.56×45 M855: 62 gr = 4.02 g, diameter
 * 5.56 mm → cross-section 2.428e-5 m², sea-level ρ = 1.225 kg/m³, Cd ≈ 0.28
 * for a spitzer boat-tail (consistent with the G7 BC = 0.151 measured by the
 * US Army Ballistics Research Laboratory). k = ρ·Cd·A/(2m) ≈ 0.00104 /m.
 *
 * Checked against published 20" M855 velocities (922 m/s muzzle):
 *   100 m → 831 m/s (published 844), 300 m → 676 (published 658).
 * Within ~3% across the supersonic band. The transonic drag peak is NOT
 * modelled by a pure v² law, so past ~500 m the model is optimistic on speed
 * — acceptable here, where SHOT_RANGE is 1000 m and only the sight solve cares.
 * This is the "简易" part.
 */
export const DRAG_K = 0.00104;
/** Seconds a round stays in the air. With quadratic drag a level shot covers
 *  ≈ 1.5 km (a steep sky shot ≈ 1.5 km of climb) — still well past the island,
 *  so a clean miss is eventually dropped. Note the server's MAX_ROUNDS cap must
 *  cover the worst-case burst over this whole window. */
export const BULLET_FLIGHT = 5;

/**
 * Third-person rig, mirrored here so the server can reproduce the client's
 * camera. Everything is metres and measured from the player's feet. The camera
 * only matters for the launch now: it decides where the crosshair points.
 *
 * These two are the framing offsets the debug panel exposes ("肩部右移 / 肩部高度").
 * They are NOT display-only: the shoulder is where the crosshair ray starts, so
 * a local-only change would leave the client's crosshair on a line parallel to,
 * but offset from, the authoritative one — at 100 m a 20 cm shoulder shift is
 * already 11 cm of lateral aim error. Hence the mutable object + setter + the
 * `{t:'shoulder'}` mirror the muzzle offset already uses.
 */
export const DEFAULT_SHOULDER = { right: 0.52, up: 0.08 };
export const shoulderOffset = { ...DEFAULT_SHOULDER };

/** Clamp to "a person's shoulder", not a camera rail. */
export function setShoulderOffset(right, up) {
  const clamp = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
  shoulderOffset.right = clamp(right, -0.4, 1.2);
  shoulderOffset.up = clamp(up, -0.2, 1.0);
  return shoulderOffset;
}

/** ADS camera boom. REWARD goes 4.55 -> 2.35 (~0.52x); our hip boom is 6.4,
 *  so 3.3 keeps the same feel. Both sides feed this to viewPoint, so the
 *  crosshair ray and the authoritative launch stay the same definition. */
export const ADS_BOOM = 3.3;

/**
 * Fallback muzzle point for a skeleton-free server. Since P218 the client
 * sends its live hand-bone crown on the 30 Hz uplink and the authority fires
 * from that when it passes a drift check; these numbers only seed the fallback
 * and the centre of that check (old clients, stale packets, respawn).
 */
// P196: baked from the user's tuned export (terrafront_settings_20261129_175759.json).
// The launch point now starts where they dragged it on the F1 panel; a fresh
// client no longer needs a debug-settings.json override to hit that spot.
export const MUZZLE_RIGHT = -0.16;
export const MUZZLE_FWD = 0.75;
export const MUZZLE_UP = 1.55;

/**
 * Live copy of the three numbers above. The debug panel drags them to line the
 * launch point up with the rifle on screen; the client then posts the result as
 * `{t:'muzzle'}` so the authoritative spawn moves with it. One mutable object
 * means there is exactly one definition of "where the round comes out".
 */
export const muzzleOffset = { right: MUZZLE_RIGHT, fwd: MUZZLE_FWD, up: MUZZLE_UP };

/** Clamp to a range where the offset still describes a gun, not a cannon. */
export function setMuzzleOffset(right, fwd, up) {
  const clamp = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
  muzzleOffset.right = clamp(right, -1.5, 1.5);
  muzzleOffset.fwd = clamp(fwd, -0.8, 2.5);
  muzzleOffset.up = clamp(up, 0.2, 2.6);
  return muzzleOffset;
}

/**
 * P401: inside this range a round leaves the SHOULDER, not the rifle crown.
 *
 * Owner: "丧尸贴身玩家时…开火总是 miss". Measured cause: the skinned crown sits
 * 0.75–1.3 m in front of the body (arms + barrel) while body collision holds a
 * zombie at ~0.75 m, so a hugging target is level with or BEHIND the muzzle.
 * `muzzle → aimPoint` then points backwards (measured: the chest sat −1.3 m
 * along that axis) and the round leaves away from the reticle — the crosshair
 * says "locked", the body takes no damage. Both ends must agree or the client's
 * tracers and the authority's rounds disagree.
 *
 * At this distance the parallax the crown exists to cancel is a few
 * millimetres, so the shoulder is both more correct and stable. Threshold is
 * the crown reach plus a margin, NOT the 0.75 m offset: the bound pose reaches
 * further than the fixed offset it was tuned against.
 */
export const CLOSE_LAUNCH_DIST = 1.6;

/**
 * P401: boom used for a sight line solved from the CURSOR (the top-down rig).
 *
 * The top-down camera sits ~14 m up, so the third-person camera point
 * (shoulder − 6.4 m along the aim) is a fiction. With the 30–45° depression the
 * cursor solve produces, that fictional point lands inside the slope BEHIND the
 * player; `viewPoint` then hits terrain within its first metre and the
 * convergence point becomes "the ground next to the target" instead of the body
 * under the crosshair — the authority fires at that ground and every point-blank
 * shot misses while the client's reticle sits on a chest. Measured on a slope:
 * `viewTarget = 0`, aim 2.5 m short of a 0.8 m target.
 *
 * A boom of ~0 starts the sight line at the shoulder, which is the exact line
 * `aimAt` solved, so aim / reticle / launch agree again. Both ends must use it:
 * the client sends `td` on the input packet and the authority picks the same
 * boom. Kept small but non-zero so `gap` stays a real distance.
 */
export const CURSOR_SIGHT_BOOM = 0.02;



/** Stacked body spheres, `y` is above the feet. Last one is the head. */
export const HIT_TIERS = [
  { y: 0.52, r: 0.36, head: false }, // hips / thighs
  { y: 1.02, r: 0.42, head: false }, // chest, the widest target
  { y: 1.42, r: 0.34, head: false }, // shoulders
  { y: 1.70, r: 0.24, head: true }, // head
];

/**
 * P372: horizontal reach of the widest body volume (a zombie's hanging arms at
 * ±0.515 m, plus the round's own sweep), squared. It backs the one-dot-product
 * reject that runs before the per-tier capsules, so a 1000-mob island does not
 * pay eight closest-approach solves for every body on the far side of the
 * ridge. The test measures the distance to the INFINITE sight line, which is
 * never larger than the distance to the segment — so it can only be generous,
 * never reject a real hit.
 */
const BODY_BROAD_R = 0.78;
const BODY_BROAD_R2 = BODY_BROAD_R * BODY_BROAD_R;
// P381: a lunging arm/head moves up to ~1.1 m from the idle centre. A target
// with a baked per-frame offset needs a wider reject radius or the cheap
// one-dot-product test throws away the exact hit it was meant to protect.
// Static bodies (players, tools) keep the tight 0.78 m reject.
const BODY_ANIM_BROAD_R = 2.1;
const BODY_ANIM_BROAD_R2 = BODY_ANIM_BROAD_R * BODY_ANIM_BROAD_R;

/**
 * Nearest ray-sphere intersection distance, or -1.
 * `d` must be unit length.
 */
export function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const ex = ox - cx;
  const ey = oy - cy;
  const ez = oz - cz;
  const b = ex * dx + ey * dy + ez * dz;
  const c = ex * ex + ey * ey + ez * ez - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const sq = Math.sqrt(disc);
  const near = -b - sq;
  if (near >= 0) return near;
  const far = -b + sq;
  return far >= 0 ? far : -1;
}

/**
 * Distance along the ray at which it enters the heightfield, or `maxT` if it
 * never does. Marches and then bisects, because the terrain is a pure function
 * and an exact analytic solve would need the noise gradient.
 *
 * `step` is the march length: 0.9 m for a sight line (where a thin ridge must
 * not be stepped over), wider for a round that only spans one tick.
 */
export function rayGround(ox, oy, oz, dx, dy, dz, maxT, step = 0.9) {
  if (oy <= terrainHeight(ox, oz)) return 0;
  let t = 0;
  while (t < maxT) {
    const nt = Math.min(t + step, maxT);
    const x = ox + dx * nt;
    const z = oz + dz * nt;
    if (oy + dy * nt <= terrainHeight(x, z)) {
      let lo = t;
      let hi = nt;
      for (let i = 0; i < 7; i++) {
        const m = (lo + hi) * 0.5;
        if (oy + dy * m <= terrainHeight(ox + dx * m, oz + dz * m)) hi = m;
        else lo = m;
      }
      return (lo + hi) * 0.5;
    }
    t = nt;
  }
  return maxT;
}

/** Reused result object: a shot allocates nothing on the server's hot path.
 *  `hx/hy/hz` is the centre of the sphere that was hit, which is what the round
 *  is aimed at — see `aimPoint`. Meaningless when `target` is 0.
 *  `kind` is what stopped the round: 0 terrain/sky, 1 body, 2 trunk, 3 rock —
 *  the client turns 2/3 into a bullet-hole decal (P142). `nx/ny/nz` is the
 *  surface normal for kind 2/3, zeros otherwise. */
export const shotOut = { dist: 0, target: 0, head: false, zone: 1, mult: 1, kind: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 };

const segOut = { t: 0, s: 0, d2: 0 };

/**
 * Closest approach between two segments, returned as a parameter on each plus
 * the squared distance (Ericson, Real-Time Collision Detection 5.1.9).
 *
 * This is what makes a body hit honest while it is moving: the body segment
 * spans its travel over the tick, so the test is round-sweep vs body-sweep and
 * neither side can tunnel or slip out.
 */
function segSeg(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z, out) {
  const d1x = q1x - p1x;
  const d1y = q1y - p1y;
  const d1z = q1z - p1z;
  const d2x = q2x - p2x;
  const d2y = q2y - p2y;
  const d2z = q2z - p2z;
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  const EPS = 1e-9;
  let s = 0;
  let t = 0;

  if (a <= EPS && e <= EPS) {
    // Both degenerate to points.
  } else if (a <= EPS) {
    t = Math.min(1, Math.max(0, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = Math.min(1, Math.max(0, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.min(1, Math.max(0, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.min(1, Math.max(0, (b - c) / a));
      }
    }
  }

  const cx = p1x + d1x * s - (p2x + d2x * t);
  const cy = p1y + d1y * s - (p2y + d2y * t);
  const cz = p1z + d1z * s - (p2z + d2z * t);
  out.t = s;
  out.s = t;
  out.d2 = cx * cx + cy * cy + cz * cz;
  return out;
}

/**
 * Sweep the segment `o -> p` against the ground and every live body.
 *
 * Returns the distance to the first blocker, or -1 when the whole segment is
 * clear. `targetDt` stretches each body from where it stood at the start of the
 * step to where it stands at the end, so a target running at 8 m/s is a 27 cm
 * capsule instead of a sphere it can outrun.
 *
 * `step` is the ground march length: keep it tight (0.9 m) for a sight line, and
 * widen it for a round that only spans one tick — a bullet loses nothing, the
 * terrain is smooth at that scale, and it halves the noise evaluations.
 */
export function castSegment(ox, oy, oz, px, py, pz, targets, out = shotOut, targetDt = 0, step = 0.9, minT = 0, bodyMinT = 0, ignore = null) {
  let dx = px - ox;
  let dy = py - oy;
  let dz = pz - oz;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return -1;
  dx /= len;
  dy /= len;
  dz /= len;

  // One tick of flight is short and nearly straight, so a 2 m march plus the
  // bisection is enough; the sight line uses the tighter default.
  let ground = rayGround(ox, oy, oz, dx, dy, dz, len, step);
  let best = ground < len - 1e-4 ? ground : len;
  let kind = 0; // terrain (or sky/max range)
  let onx = 0;
  let ony = 0;
  let onz = 0;
  // P142: trunks and rocks stop rounds too. The obstacle test is cheap (2D
  // reject per volume) and competes by distance with the ground below.
  let obDist = rayObstacles(ox, oy, oz, px, py, pz);
  // P209: with `minT` (the third-person sight ray's camera→player gap), hits
  // closer than that are in the space BEHIND the player — whatever he leans
  // against. Restart the terrain/obstacle probes just past the player instead
  // of latching the crosshair onto his own backdrop. One restart suffices:
  // minT is only a boom length, and a second blocker beyond it is a legitimate
  // hit.
  //
  // P325 (owner: "瞄准前方开火，敌人在身后经过准星时弹着点却打到后方"): body
  // spheres are gated by `bodyMinT`, which `viewPoint` sets to the camera→player
  // distance. Anything a body could be hit at closer than that is BETWEEN the
  // boom camera and the player — i.e. behind him — and the crosshair must ignore
  // it: the convergence point it produced sat behind the muzzle, so the solver
  // obediently aimed the barrel backwards. Round FLIGHT passes bodyMinT = 0
  // (a projectile only ever covers its own tick), so this gate is sight-line
  // only and cannot drop a real hit.
  if (minT > 0 && len > minT
    && ((ground > 0 && ground < minT) || (obDist >= 0 && obDist < minT))) {
    const sx = ox + dx * minT;
    const sy = oy + dy * minT;
    const sz = oz + dz * minT;
    ground = rayGround(sx, sy, sz, dx, dy, dz, len - minT, step) + minT;
    obDist = rayObstacles(sx, sy, sz, px, py, pz);
    obDist = obDist >= 0 ? obDist + minT : -1;
    best = ground < len - 1e-4 ? ground : len;
  }
  if (obDist >= 0 && obDist < best) {
    best = obDist;
    kind = obstacleHit.kind;
    onx = obstacleHit.nx;
    ony = obstacleHit.ny;
    onz = obstacleHit.nz;
  }
  let target = 0;
  let head = false;
  // P362: mobs carry their own body-part tiers; players keep HIT_TIERS. Both
  // write the same zone/mult so the authority stays the only place damage is
  // decided — a client cannot pick a favourable hitbox by editing a packet.
  //
  // P372: a tier is a VERTICAL CAPSULE in the body's own frame (`y0/y1` axis,
  // `rx/rz` horizontal radii, optional `x/z` offset). A bare sphere is the
  // degenerate case (`y0 === y1`, `rx === rz`) — that is how the player table
  // keeps working untouched.
  let zone = 1;
  let mult = 1;
  out.hx = 0;
  out.hy = 0;
  out.hz = 0;

  // Tier choice is by PRIORITY, not by entry order. The volumes overlap — the
  // chest capsule reaches the clavicle and the head sits inside that overlap —
  // so a close-range head shot arrives from below and can clip the chest on the
  // way in. Calling that a body hit is what made headshots a coin flip. Any
  // contact with the head volume wins; otherwise the LAST hit tier wins (the
  // tables are ordered low -> high priority). Distance still comes from the
  // nearest contact of any tier, so a near body always beats a far one.
  for (const t of targets) {
    if (t.dead) continue;
    // P368: a round that is still travelling after passing through a body must
    // not be caught by that same body again. The authority keeps a per-round
    // Set of ids it has already damaged and hands it in here; `null` (every
    // sight-line caller) keeps the old behaviour untouched.
    if (ignore && ignore.has(t.id)) continue;
    const mvx = (t.vx || 0) * targetDt;
    const mvz = (t.vz || 0) * targetDt;

    // Cheap 2D reject before any closest-approach maths. A body is at most
    // ~1.2 m across including the hanging arms; anything whose horizontal
    // distance to the sight line exceeds that cannot be touched, and this is
    // one dot product instead of eight segment tests. With ~1000 mobs on the
    // island this is the difference between a 9x cost and a 1.2x cost.
    const vx0 = t.x - ox;
    const vz0 = t.z - oz;
    const hLen = Math.hypot(dx, dz);
    if (hLen > 1e-6) {
      const along = (vx0 * dx + vz0 * dz) / hLen;
      const perp2 = vx0 * vx0 + vz0 * vz0 - along * along;
      const broad2 = t.animOff ? BODY_ANIM_BROAD_R2 : BODY_BROAD_R2;
      if (perp2 > broad2) continue;
    }
    // P384: the vertical reject used to assume a ~2 m body standing on the
    // ray, so a shot aimed at the head of a standing/lunging frame (the drawn
    // crown reaches 2.93 m; canonical head centre measured at 2.51 m) was
    // skipped outright — the round passed through a head the player could see.
    // Reject only when the ray is entirely above the tallest possible body or
    // entirely below its feet.
    const rayLoY = Math.min(oy, py);
    const rayHiY = Math.max(oy, py);
    if (t.y - 0.5 > rayHiY || t.y + 3.0 < rayLoY) continue;

    // Rotate the round (and the body's travel) into the body's own frame: +X is
    // his right, +Z is the way he faces. `t.yaw` follows the game convention
    // yaw 0 -> -Z, so right = (cos, sin) and forward = (sin, -cos) after the PI
    // turn below. Everything is measured FROM the body, so the ray origin uses
    // (o - t).
    //
    // P385: the capsule table is in the RIG's own space (Mixamo: +X is his
    // LEFT, +Z is the way the mesh faces). The renderer aligns that to the game
    // by rotating PI (`enemyFleet`: yaw + PI), which maps (x, z) -> (-x, -z).
    // The old code applied (x, z) -> (x, -z) instead — a REFLECTION, det = -1,
    // not a rotation. It is its own inverse, so hit maths stayed self-consistent
    // and every offline probe passed, but the tested capsule set was the body
    // MIRRORED left-for-right: idle hid it, and the owner rightly saw a hitbox
    // that "doesn't match the facing" the moment the body lunged or walked.
    const cy = Math.cos(t.yaw || 0);
    const sy = Math.sin(t.yaw || 0);
    const wx0 = ox - t.x;
    const wz0 = oz - t.z;
    // body <- world: transpose of the renderer's rotation by yaw + PI.
    const oLx = -wx0 * cy + wz0 * sy;
    const oLz = -wx0 * sy - wz0 * cy;
    const pLx = -(px - t.x) * cy + (pz - t.z) * sy;
    const pLz = -(px - t.x) * sy - (pz - t.z) * cy;
    const mvLx = -mvx * cy + mvz * sy;
    const mvLz = -mvx * sy - mvz * cy;

    let entry = Infinity;
    let pickS = 0;
    let pickTier = null;
    // Common result fields, filled by whichever construction this body uses.
    let hitHead = false;
    let hitZone = 1;
    let hitMult = 1;
    let hitAx = 0; let hitAy = 0; let hitAz = 0;
    let hitBx = 0; let hitBy = 0; let hitBz = 0;
    const anim = t.animOff ?? null;
    const caps = t.hitCaps ?? null;
    if (caps && anim) {
      // P386: the table is baked in BIND space, i.e. at the variant's authored
      // T-pose size (scale 1). Every mob rolls its own height, and its capsules
      // are that same baked set times the same factor — axis endpoints and
      // radius both. Scaling one and not the other would move the skin and the
      // box apart by exactly the roll.
      const bs = t.bodyScale ?? 1;
      // P385: capsule sweep, one capsule per bone. A capsule is an AXIS segment
      // plus a scalar radius (UE PhysicsAsset puts one on every bone; Valve's
      // hitbox sets are `{bone, box, radius}` carried by the bone matrix), so
      // the whole test is "distance between the round segment and that axis".
      // No canonical frame, no per-axis division, no fitted transform: the bake
      // already applied the bone pose, and a joint is just the shared endpoint
      // of two capsules, which is why a bent elbow finally reads correctly.
      let headCi = -1;
      let headD = Infinity;
      let headS = 0;
      let pickCi = -1;
      for (let ci = 0; ci < caps.length; ci++) {
        const cap = caps[ci];
        const b = ci * 6;
        // Body travel moves the capsule: the stored axis is where the body was
        // at the start of the step, so both endpoints shift with it.
        const a0x = anim[b] * bs + mvLx;
        const a0y = anim[b + 1] * bs;
        const a0z = anim[b + 2] * bs + mvLz;
        const b0x = anim[b + 3] * bs + mvLx;
        const b0y = anim[b + 4] * bs;
        const b0z = anim[b + 5] * bs + mvLz;
        segSeg(oLx, oy - t.y, oLz, pLx, py - t.y, pLz, a0x, a0y, a0z, b0x, b0y, b0z, segOut);
        const rr = cap.r * bs;
        if (segOut.d2 > rr * rr) continue;
        // FIRST CONTACT, not closest approach: the round enters the capsule
        // where the chord begins, so subtracting the half-chord keeps the
        // reported distance honest (a graze behind a wall must not win).
        const d = Math.max(0, segOut.t * len - Math.sqrt(rr * rr - segOut.d2));
        if (cap.head && d < headD) { headD = d; headCi = ci; headS = segOut.s; }
        if (d < entry) { entry = d; pickCi = ci; pickS = segOut.s; }
      }
      // A skull hit is never reported as a body hit. The torso column's end
      // hemisphere reaches into the skull (a capsule's cap is as wide as its
      // shaft), so from the front the chest can be a few centimetres CLOSER to
      // the camera than the skull it overlaps. A 0.6 m tolerance covers a whole
      // body thickness: shoot through the chest into the head and the head wins,
      // which is both the generous read and the one players expect.
      if (headCi >= 0 && headD <= entry + 0.6) { pickCi = headCi; pickS = headS; entry = headD; }
      if (pickCi < 0) continue;
      const cap = caps[pickCi];
      const b = pickCi * 6;
      hitHead = !!cap.head;
      hitZone = cap.zone ?? (hitHead ? 0 : 1);
      hitMult = cap.mult ?? 1;
      hitAx = anim[b] * bs + mvLx; hitAy = anim[b + 1] * bs; hitAz = anim[b + 2] * bs + mvLz;
      hitBx = anim[b + 3] * bs + mvLx; hitBy = anim[b + 4] * bs; hitBz = anim[b + 5] * bs + mvLz;
      if (entry >= best) continue;
      if (entry < bodyMinT) continue;
      best = entry;
      target = t.id;
      head = hitHead;
      zone = hitZone;
      mult = hitMult;
      kind = 1;
      onx = 0; ony = 0; onz = 0;
      // Report the AXIS point of the part that was hit (inside the body), never
      // a point on the skin: the solver converges the barrel on it, and a
      // surface point would bias the pattern outward.
      const hx = hitAx + (hitBx - hitAx) * pickS;
      const hy = hitAy + (hitBy - hitAy) * pickS;
      const hz = hitAz + (hitBz - hitAz) * pickS;
      // world <- body, the same rotation the renderer applies.
      out.hx = t.x - hx * cy - hz * sy;
      out.hy = t.y + hy;
      out.hz = t.z - hz * cy + hx * sy;
      continue;
    }

    // Static construction: players and tools keep the hand-authored vertical
    // capsules in HIT_TIERS (they have no baked table).
    const tiers = t.hitTiers ?? HIT_TIERS;
    // P386: the static tables are in DRAWN space at the body's roll of 1, so a
    // rolled body uses the same multiplier its capsules use. Players have no
    // roll and keep the hand-authored boxes untouched.
    const bs = t.bodyScale ?? 1;
    for (let ti = 0; ti < tiers.length; ti++) {
      const tier = tiers[ti];
      const ty0 = (tier.y0 ?? tier.y) * bs;
      const ty1 = (tier.y1 ?? tier.y) * bs;
      const rx = (tier.rx ?? tier.r ?? 0.2) * bs;
      const rz = (tier.rz ?? tier.r ?? 0.2) * bs;
      // The vertical radius is what rounds the end caps, and it has to scale Y
      // too: an unscaled Y would let a shell passing 23 cm above an 11.5 cm head
      // still read as a hit.
      const ry = tier.ry ? tier.ry * bs : Math.max(rx, rz);
      // Divide each axis by its radius: the capsule becomes unit-radius, so one
      // closest-approach solve decides the hit and `segOut.t` stays the distance
      // along the round.
      const cxL = (tier.x ?? 0) * bs;
      const czL = (tier.z ?? 0) * bs;
      const ax = oLx / rx - cxL / rx;
      const ay = (oy - t.y) / ry;
      const az = oLz / rz - czL / rz;
      const bx = pLx / rx - cxL / rx;
      const by = (py - t.y) / ry;
      const bz = pLz / rz - czL / rz;
      const mx = mvLx / rx;
      const mz = mvLz / rz;
      segSeg(ax, ay, az, bx, by, bz, mx, ty0 / ry, mz, mx, ty1 / ry, mz, segOut);
      if (segOut.d2 > 1) continue;
      const d = segOut.t * len;
      if (d < entry) entry = d;
      // P387: LAST MATCH WINS, which is what the tables' order documents
      // ("ordered by PRIORITY — the torso must beat the arm capsule"). Taking
      // the nearest match instead let a stooped body's leg box, whose AABB juts
      // forward of the chest, claim shots through the belly: the leg is nearer
      // to the muzzle even when the round is passing through the torso.
      pickTier = tier;
      pickS = segOut.s;
    }
    if (!pickTier || entry >= best) continue;
    if (entry < bodyMinT) continue;
    best = entry;
    target = t.id;
    head = pickTier.head;
    zone = pickTier.zone ?? (head ? 0 : 1);
    mult = pickTier.mult ?? 1;
    kind = 1;
    onx = 0; ony = 0; onz = 0;
    const hx = (pickTier.x ?? 0) * bs;
    const hy = ((pickTier.y0 ?? pickTier.y) + (pickTier.y1 ?? pickTier.y)) * 0.5 * bs;
    const hz = (pickTier.z ?? 0) * bs;
    out.hx = t.x - hx * cy - hz * sy + mvx * pickS;
    out.hy = t.y + hy;
    out.hz = t.z - hz * cy + hx * sy + mvz * pickS;
  }

  if (target === 0 && best >= len - 1e-4) return -1;

  out.dist = best;
  out.target = target;
  out.head = head;
  out.zone = zone;
  out.mult = mult;
  out.kind = kind;
  out.nx = onx;
  out.ny = ony;
  out.nz = onz;
  out.x = ox + dx * best;
  out.y = oy + dy * best;
  out.z = oz + dz * best;
  return best;
}

/**
 * P324 (owner: "超过最大归零距离后只能按最大归零上抬弹道") — where the BARREL is
 * allowed to be elevated for, given the point the crosshair is actually on.
 *
 * `zero` is the weapon's zero range in metres. Inside it the returned point IS
 * the aim point, so the round lands where the sights look. Past it the point is
 * pulled back along the sight line to `zero` metres: the solver elevates the
 * barrel only as much as that nearer zero needs, the direction stays the same,
 * and the round falls progressively below the reticle at longer ranges — the
 * holdover a real shooter has to add. Returns the distance the spread offsets
 * must be scaled by (the angular cone is unchanged, since |offset| = s·d).
 */
export function zeroedAimPoint(ox, oy, oz, ax, ay, az, zero, out) {
  const dx = ax - ox;
  const dy = ay - oy;
  const dz = az - oz;
  const dist = Math.hypot(dx, dy, dz);
  if (!(dist > 1e-3) || !(zero > 0)) {
    out[0] = ax; out[1] = ay; out[2] = az;
    return dist;
  }
  const d = Math.min(dist, zero);
  const k = d / dist;
  out[0] = ox + dx * k;
  out[1] = oy + dy * k;
  out[2] = oz + dz * k;
  return d;
}

/**
 * Trace a ray against the terrain and a list of players.
 *
 * `targets` are player records with `{ id, x, y, z, dead }`; the shooter must
 * already be filtered out. Returns `shotOut`, whose `target` is 0 on a miss.
 */
export function castShot(ox, oy, oz, dx, dy, dz, targets, out = shotOut, maxT = SHOT_RANGE, minT = 0, bodyMinT = 0) {
  // P321: with a 1 km sight ray the old 0.9 m march would cost ~1100 terrain
  // samples every frame. Widen the step with reach so the cost stays flat
  // (~400 bilinear lookups ≈ 20 µs) while staying fine enough not to tunnel
  // through a ridge crest; the bisection still refines the crossing.
  const step = Math.min(2.5, Math.max(0.9, maxT / 400));
  const hit = castSegment(ox, oy, oz, ox + dx * maxT, oy + dy * maxT, oz + dz * maxT, targets, out, 0, step, minT, bodyMinT);
  if (hit >= 0) return out;
  out.dist = maxT;
  out.target = 0;
  out.head = false;
  out.kind = 0;
  out.nx = 0;
  out.ny = 0;
  out.nz = 0;
  out.x = ox + dx * maxT;
  out.y = oy + dy * maxT;
  out.z = oz + dz * maxT;
  out.hx = 0;
  out.hy = 0;
  out.hz = 0;
  return out;
}

/** The point the camera boom hangs off: the right shoulder, not the spine. */
export function shoulderPoint(px, py, pz, yaw, out) {
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  out[0] = px + rx * shoulderOffset.right;
  out[1] = py + SHOT_ORIGIN + shoulderOffset.up;
  out[2] = pz + rz * shoulderOffset.right;
  return out;
}

/**
 * Camera position for a given yaw/pitch: shoulder, minus `boom` along aim.
 * `main.ts` computes the same thing (then pulls in on terrain hits), so the
 * screen's centre line and the authoritative launch start from one definition.
 */
export function cameraPoint(px, py, pz, yaw, pitch, boom, out) {
  shoulderPoint(px, py, pz, yaw, out);
  const cp = Math.cos(pitch);
  out[0] -= -Math.sin(yaw) * cp * boom;
  out[1] -= -Math.sin(pitch) * boom;
  out[2] -= -Math.cos(yaw) * cp * boom;
  return out;
}

/** Where the rifle points from, mirrored by the server (see MUZZLE_* above). */
export function muzzlePoint(px, py, pz, yaw, out) {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  out[0] = px + rx * muzzleOffset.right + fx * muzzleOffset.fwd;
  out[1] = py + muzzleOffset.up;
  out[2] = pz + rz * muzzleOffset.right + fz * muzzleOffset.fwd;
  return out;
}

/**
 * P235: how far along the ACTUAL barrel→crosshair line the first cover lies,
 * or -1. The old P219 probe was a horizontal ray born at the body's lateral
 * muzzle offset: it ignored pitch (a barrel pointed at the ground looked
 * clear), and it started 0.75 m BEHIND the real crown (F1 `muzzle.fwd`), so
 * grazing trunks were judged from the wrong place. This one starts at the
 * crown and follows the same convergence direction the round will take.
 *
 * Bodies are deliberately NOT targets here: an enemy in the reticle is a
 * target, not cover. The sight trace is capped at CLIP_VIEW_RANGE because only
 * its DIRECTION is needed — no need to march 420 m of terrain every frame.
 *
 * P235b: the sight line alone misses a wall that lies ALONGSIDE the runner —
 * strafing hugging cover never crosses the barrel→crosshair ray. The body band
 * is probed left/right/forward as well, at knee-plus height so low rocks are
 * still stepped over while a waist-high boulder or trunk does holster.
 */
const NO_TARGETS = [];
const clipViewScratch = { ...shotOut };
const clipMuzzle = [0, 0, 0];
const CLIP_VIEW_RANGE = 24;
/** Fine enough to catch ground right under a down-angled barrel. */
const CLIP_GROUND_STEP = 0.2;
/** Above a low rock, below the chest — the band a runner actually brushes. */
const CLIP_BODY_HEIGHT = 0.75;

export function weaponClipDistance(px, py, pz, yaw, pitch, boom, reach) {
  muzzlePoint(px, py, pz, yaw, clipMuzzle);
  const mx = clipMuzzle[0];
  const my = clipMuzzle[1];
  const mz = clipMuzzle[2];
  // A crown already buried in a trunk/rock has no entry plane ahead of it;
  // rayObstacles would report the exit (or miss a rock entirely).
  if (pointObstacle(mx, my, mz)) return 0;

  let best = -1;
  viewPoint(px, py, pz, yaw, pitch, boom, NO_TARGETS, clipViewScratch, CLIP_VIEW_RANGE);
  let dx = clipViewScratch.x - mx;
  let dy = clipViewScratch.y - my;
  let dz = clipViewScratch.z - mz;
  const len = Math.hypot(dx, dy, dz);
  if (len >= 1e-6) {
    dx /= len;
    dy /= len;
    dz /= len;
    // A convergence point behind the crown (a near surface snapping the sight
    // line back past the muzzle) must not turn the probe around.
    const cp = Math.cos(pitch);
    const sx = -Math.sin(yaw) * cp;
    const sy = -Math.sin(pitch);
    const sz = -Math.cos(yaw) * cp;
    if (dx * sx + dy * sy + dz * sz <= 0) {
      dx = sx;
      dy = sy;
      dz = sz;
    }

    const ob = rayObstacles(mx, my, mz, mx + dx * reach, my + dy * reach, mz + dz * reach);
    const ground = rayGround(mx, my, mz, dx, dy, dz, reach, CLIP_GROUND_STEP);
    best = ground < reach && (ob < 0 || ground < ob) ? ground : ob;
  }

  // Hugging cover from the side: the wall is 0.35 m from the body but a whole
  // metre off the sight line. Three horizontal bands around the runner catch
  // that without depending on where the barrel happens to point.
  const by = py + CLIP_BODY_HEIGHT;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  for (let i = 0; i < 3; i++) {
    const ax = i === 0 ? fx : i === 1 ? rx : -rx;
    const az = i === 0 ? fz : i === 1 ? rz : -rz;
    const d = rayObstacles(px, by, pz, px + ax * reach, by, pz + az * reach);
    if (d >= 0 && (best < 0 || d < best)) best = d;
  }
  return best;
}

/** Enter/leave the auto-holster at different reaches so a grazing silhouette
 *  cannot strobe the stance on and off at one frame. */
export const HOLSTER_CLIP_IN = 1.0;
export const HOLSTER_CLIP_OUT = 1.3;

/**
 * P239: the distance band alone was not enough. Standing against cover puts the
 * probe exactly ON a surface, and the crown crosses that entry plane between
 * frames — `pointObstacle` answers 0 on one frame and -1 (or a metre of rock)
 * on the next. A raw per-frame comparison then re-triggers the stowed-carry
 * cross-fade every few frames and the arms visibly judder. The gate below works
 * on a SMOOTHED reading instead: a short exponential average turns a 60 Hz
 * 0 / clear square wave into a steady value on the near side, while a real walk
 * away still clears in about a fifth of a second.
 */
export const HOLSTER_SMOOTH_TAU = 0.09;
/** A clear reading folds to this distance, so the average can cross OUT. */
const HOLSTER_CLEAR = HOLSTER_CLIP_OUT + 0.2;

export function createHolsterGate() {
  return { on: false, smooth: HOLSTER_CLEAR };
}

/** Feed one raw probe reading (-1 = nothing within reach); returns the state. */
export function stepHolsterGate(gate, rawDist, dt) {
  const target = rawDist < 0 ? HOLSTER_CLEAR : rawDist;
  // Exponential blend: dt is the real frame time, so a dropped frame simply
  // catches up instead of needing a fixed-step loop.
  const k = dt > 0 ? 1 - Math.exp(-dt / HOLSTER_SMOOTH_TAU) : 1;
  gate.smooth += (target - gate.smooth) * k;
  gate.on = gate.smooth <= (gate.on ? HOLSTER_CLIP_OUT : HOLSTER_CLIP_IN);
  return gate.on;
}

/** Forget the history (death, swap): the next reading starts from clear. */
export function resetHolsterGate(gate) {
  gate.on = false;
  gate.smooth = HOLSTER_CLEAR;
}

const camScratch = [0, 0, 0];

/**
 * What the crosshair is on: the camera's centre line, traced.
 *
 * Its `target` decides the body part the player was aiming at, and its centre
 * (`hx/hy/hz`) is where the round is launched towards — see `aimPoint`.
 */
export function viewPoint(px, py, pz, yaw, pitch, boom, targets, out = shotOut, maxT = SHOT_RANGE) {
  cameraPoint(px, py, pz, yaw, pitch, boom, camScratch);
  // Pitching up pulls the boom origin BELOW grade (camera.y = shoulder −
  // boom·sin(elevation); past ~18° at the 6.4 m boom the origin is under the
  // terrain). A sight ray born underground trips rayGround's origin-below-
  // grade rule (t=0 hit), so every shot "aimed" at the sky converged on a
  // point at the player's feet and died instantly — bullets appeared not to
  // fire at all. Lift the origin just above grade so the sight line stays
  // usable at any elevation; the visual camera's own terrain pull-in is
  // separate and unaffected.
  const gy = terrainHeight(camScratch[0], camScratch[2]);
  if (camScratch[1] < gy + 0.5) camScratch[1] = gy + 0.5;
  const cp = Math.cos(pitch);
  // P209: the sight ray is born a boom-length behind the player — terrain and
  // trunks/rocks inside that gap (what the player leans against) must not
  // latch the crosshair, or `aimPoint` lands behind him and the round flies
  // backwards into his own backdrop.
  // P325: bodies get the same treatment, at the exact camera→player distance
  // (no margin): the whole gap is behind the shooter, so a body crossing the
  // crosshair there is not something the gun can point at. Without this the
  // convergence point was that body's chest, and the round left the muzzle
  // travelling BACKWARDS.
  const gap = Math.hypot(camScratch[0] - px, camScratch[1] - py, camScratch[2] - pz);
  return castShot(
    camScratch[0],
    camScratch[1],
    camScratch[2],
    -Math.sin(yaw) * cp,
    -Math.sin(pitch),
    -Math.cos(yaw) * cp,
    targets,
    out,
    Math.max(maxT, gap + AIM_BACK_MARGIN + 1),
    gap + AIM_BACK_MARGIN,
    gap,
  );
}

/**
 * The convergence point for a launch: the CENTRE of the sphere the crosshair
 * covered, or the plain end point for ground / sky / max range.
 *
 * Aiming the centre rather than the surface point is what keeps the tier the
 * player saw: a round pointed at the skin can shave the skull and come out the
 * back as a miss, while a round pointed through the centre is guaranteed to
 * enter that sphere.
 */
export function aimPoint(view, out) {
  out[0] = view.target ? view.hx : view.x;
  out[1] = view.target ? view.hy : view.y;
  out[2] = view.target ? view.hz : view.z;
  return out;
}

/**
 * Advance one round by `dt`: gravity, then a sweep over the segment it covered.
 *
 * Exact constant-acceleration step rather than semi-implicit Euler:
 * `p += v*dt - g*dt²/2` and then `v -= g*dt`. Euler's drop scales with dt, so the
 * server at 30 Hz and a client at 144 Hz would disagree by a few centimetres at
 * 200 m; this form is dt-independent, so both sides trace the same parabola no
 * matter their frame rate.
 *
 * The body part is reconciled with the reticle here, not thrown away: `r.target0`
 * / `r.head0` record what the crosshair covered at launch, and the same target
 * means the reticle wins in both directions — the crosshair was on a head, so it
 * is a headshot even if the round physically arrived at a shoulder.
 *
 * Returns true when the round is spent; `out` then holds where it stopped and
 * on whom (`target` 0 = terrain or nothing within the step).
 */
/**
 * One ballistics step: gravity + quadratic drag, written so the server (fixed
 * 30 Hz) and every client (variable frame rate) land on the same arc.
 *
 * Plain Euler with a velocity-dependent force drifts with dt: a 30 Hz server
 * and a 60/144 Hz client would disagree by centimetres at 300 m. Instead this
 * is Strang splitting — half a gravity kick, a full EXACT drag step, then the
 * other half kick. The drag-only ODE dv/dt = -k|v|v has a closed form: speed
 * v0/(1+k·v0·t) along a fixed direction, displacement ln(1+k·v0·t)/k. At
 * k→0 the two half-kicks plus the straight drift reduce exactly to the old
 * constant-acceleration parabola, so this is a strict generalisation.
 *
 * Mutates `p.{x,y,z,vx,vy,vz}` in place; shared by stepRound (authority) and
 * Tracers.update (visual prediction).
 */
export function stepBallistics(p, dt) {
  const halfGravity = GRAVITY * dt * 0.5;
  p.vy -= halfGravity;

  const speed = Math.hypot(p.vx, p.vy, p.vz);
  // P136: the cartridge owns its drag (7.62 keeps speed better than 9 mm).
  // Rounds created before a weapon was stored on them fall back to the 5.56
  // default, so old saved states and verifiers keep their exact old arc.
  const k = p.drag ?? DRAG_K;
  if (k > 0 && speed > 1e-6) {
    const kvh = k * speed * dt;
    // log1p avoids cancellation when kvh is tiny (slow/short steps).
    const drift = Math.log1p(kvh) / k / speed;
    p.x += p.vx * drift;
    p.y += p.vy * drift;
    p.z += p.vz * drift;
    const decay = 1 / (1 + kvh);
    p.vx *= decay;
    p.vy *= decay;
    p.vz *= decay;
  } else {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
  }
  p.vy -= halfGravity;
}

/**
 * Time for a round to travel `dist` metres at muzzle speed `v0` with quadratic
 * drag `k`. Closed form of the drag-only ODE (speed v0/(1+k·v0·t),
 * displacement ln(1+k·v0·t)/k) inverted for t.
 */
export function flightTimeFor(dist, v0, k = DRAG_K) {
  if (!(v0 > 0)) return 0;
  if (!(k > 0)) return dist / v0;
  return Math.expm1(k * dist) / (k * v0);
}

/**
 * P314g (owner: "子弹要按准星圈的范围命中，算好抛物线和空气阻力") — the launch
 * direction that puts the round ON the aim point, gravity and drag included.
 *
 * Before this the barrel was pointed straight at the crosshair, so the arc
 * always fell short of it: at 500 m a carbine's round drops ~2.7 m (≈8× the
 * whole reticle circle), and every impact sat below the circle the player was
 * told to trust. Now the barrel is elevated by the ballistic solution, so the
 * centre of the pattern lands exactly where the crosshair points.
 *
 * Solved by fixed-point iteration on the launch direction: start from the
 * analytic drop guess (½·g·t² over the slant range), integrate with the SAME
 * `stepBallistics` the server and clients replay, measure the miss, and add the
 * miss/distance angle back. Two refinements are enough to converge below a
 * centimetre at 500 m (the map's whole range).
 *
 * `out` receives the unit direction. Returns `out`.
 */
export function solveLaunchDir(ox, oy, oz, tx, ty, tz, speed, drag, out, iters = 3) {
  let dx = tx - ox;
  let dy = ty - oy;
  let dz = tz - oz;
  const dist = Math.hypot(dx, dy, dz);
  if (!(dist > 1e-3) || !(speed > 0)) {
    out[0] = 0; out[1] = 0; out[2] = -1;
    return out;
  }
  dx /= dist; dy /= dist; dz /= dist;
  // The crossing plane must contain the TARGET, so it is measured along the
  // straight origin→target line (fixed), not along the current barrel
  // direction — otherwise the plane tilts with every correction and the
  // residual never fully closes.
  const ax = dx, ay = dy, az = dz;
  // analytic first guess: raise the barrel by the drop the arc will accumulate
  const t0 = flightTimeFor(dist, speed, drag);
  dy += (0.5 * GRAVITY * t0 * t0) / dist;
  let l = Math.hypot(dx, dy, dz) || 1;
  dx /= l; dy /= l; dz /= l;

  const p = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, drag };
  for (let it = 0; it < iters; it++) {
    p.x = ox; p.y = oy; p.z = oz;
    p.vx = dx * speed; p.vy = dy * speed; p.vz = dz * speed;
    const t = flightTimeFor(dist, speed, drag);
    const steps = 48;
    const dt = Math.max(1e-3, (t * 1.15) / steps);
    let px = p.x, py = p.y, pz = p.z;
    let prevAlong = 0;
    for (let i = 0; i < steps * 4; i++) {
      px = p.x; py = p.y; pz = p.z;
      stepBallistics(p, dt);
      // arc length along the current aim is what "reaching the target" means
      const along = (p.x - ox) * ax + (p.y - oy) * ay + (p.z - oz) * az;
      if (along >= dist) {
        // Interpolate back to the plane crossing. Without this the measured
        // "miss" is the position one whole step PAST the target (31 m at 500 m
        // with the coarse solve step), and the corrector chases its own
        // overshoot — the solved barrel ended up metres off at long range.
        const span = along - prevAlong;
        const f = span > 1e-9 ? (dist - prevAlong) / span : 1;
        p.x = px + (p.x - px) * f;
        p.y = py + (p.y - py) * f;
        p.z = pz + (p.z - pz) * f;
        break;
      }
      prevAlong = along;
    }
    const mx = (tx - p.x) / dist;
    const my = (ty - p.y) / dist;
    const mz = (tz - p.z) / dist;
    dx += mx; dy += my; dz += mz;
    l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
  }
  out[0] = dx; out[1] = dy; out[2] = dz;
  return out;
}

export function stepRound(r, dt, targets, out = shotOut) {
  const ox = r.x;
  const oy = r.y;
  const oz = r.z;
  stepBallistics(r, dt);
  if (castSegment(ox, oy, oz, r.x, r.y, r.z, targets, out, dt, 2) < 0) return false;
  if (out.target !== 0 && out.target === r.target0) out.head = r.head0 === 1;
  return true;
}
