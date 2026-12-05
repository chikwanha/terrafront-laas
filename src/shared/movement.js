/**
 * Movement and combat numbers, plus the one step function the client predicts
 * with and the server simulates with. Keeping it shared is what makes the
 * prediction match the authority.
 */
import { clampToWorld, terrainHeight } from './terrain.js';
import { PLAYER_RADIUS, resolveObstacles } from './obstacles.js';

/**
 * Top ground speed with the move stick fully pushed, m/s. Went 2 -> 3 for the
 * jog gait (P125) and back to 2 when the jog was shelved (P127): the plain
 * walk clip is authored at 1.13 m/s and 3 m/s asked 2.79x of it, a scurry of
 * ~4 steps/s. At 2 the same clip plays 1.77x — brisk, still readable. The
 * sprint multiplier absorbs the change so the sprint stays at 4 m/s.
 */
export const PLAYER_SPEED = 1.8;
export const SPRINT_MULT = 3;
/**
 * Top speed while aiming down sights, m/s (P158, user call): ADS walking is a
 * deliberate crouch-step, capped at 1 m/s — about 55% of the walk. This is the
 * classic ADS tax (CS/PUBG style) and it feeds the animation automatically:
 * the aim-walk clip's stride constant is 1.00, so at exactly this speed the
 * clip plays at 1.0x with no foot sliding.
 *
 * A held trigger (hip fire) keeps its own cap, RIFLE_UP_SPEED below — the two
 * states are separate inputs (right mouse vs left mouse) and can coexist, in
 * which case the aiming cap wins because `aiming` is checked first.
 *
 * The clamp lives in `stepPlayer`, so the client's prediction and the server's
 * authority apply it identically. It keys off INPUT flags, never off
 * server-owned state (cooldown, ammo), because any predicate that can differ by
 * one tick between the two sides shows up as a position snap.
 */
export const AIM_SPEED = 1;
/**
 * Top speed while holding the trigger (hip fire), m/s. No longer covers ADS —
 * P158 gave aiming its own, tighter AIM_SPEED cap above. Equal to PLAYER_SPEED
 * right now, so the clamp is a no-op — it is kept because the two numbers move
 * independently: raise the walk again and the rifle-up cap immediately bites
 * (it kept 3 -> 2 honest while it lasted).
 *
 * The clamp lives in `stepPlayer`, so the client's prediction and the server's
 * authority apply it identically. It keys off INPUT flags, never off
 * server-owned state (cooldown, ammo), because any predicate that can differ by
 * one tick between the two sides shows up as a position snap.
 */
export const RIFLE_UP_SPEED = 1.8;
export const EYE_HEIGHT = 1.6;
export const CAMERA_DISTANCE = 6.4;

/**
 * P326: how far UP the crosshair may go, degrees above the horizon — and the
 * hard ceiling on firing elevation, because the aim ray cannot leave the
 * crosshair: if the view cannot point higher, neither can the round.
 *
 * Set just past the spine layer's own travel (`spinePitchMaxDeg()`, default
 * 35°): a couple of degrees of slack reads as "he is stretching", any
 * more and the arms stop following the camera while the gun keeps shooting —
 * the barrel visually pinned to chest height while the crosshair is 20° above
 * it. Past that point the pose is a lie, so the trigger stops working too.
 *
 * The engine's pitch is NEGATIVE looking up (camera convention), so this value
 * is compared against `-pitch`.
 */
export const MAX_ELEVATION_DEG = 38;
/**
 * P336: the limit is a LIVE value now (F1 panel), so everything that reads it
 * must go through `elevationLimitRad()` / `depressionLimitRad()` — importing
 * the old `MAX_ELEVATION_RAD` snapshot would silently freeze a caller at the
 * code default while the panel moved the other side. The constants above stay
 * as the defaults and as the values the panel shows after a reset.
 */
let elevLimitDeg = MAX_ELEVATION_DEG;
let depLimitDeg = 60;

/**
 * P328: how far DOWN the crosshair may go.
 *
 * The only limit that matters here is geometric, not anatomical: where does the
 * aim ray meet flat ground? A standing eye at EYE_HEIGHT = 1.6 m, looking down
 * θ, lands at 1.6 / tan θ ahead of the player. The body's footprint (boots and
 * legs) is about 0.6 m, so the crosshair is off his own feet as long as
 *
 *     1.6 / tan θ > 0.6   ->   θ < 69.4°
 *
 * 60° puts it at 0.92 m ahead — close enough that a crawler at arm's length is
 * centrable, with ~0.3 m of clearance past the boot. Do NOT read this as "the
 * spine can follow": the spine travel stays 35° by default, so from ~35° down
 * the gun is
 * visibly ahead of the camera and the pose is a deliberate lie in exchange for
 * close-range aiming. Past 69° the crosshair would rest on the boots again.
 */
export const MAX_DEPRESSION_DEG = 60;

/** Live aim window, degrees (positive numbers; see the sign note above). */
export function elevationLimitDeg() { return elevLimitDeg; }
export function depressionLimitDeg() { return depLimitDeg; }
export function elevationLimitRad() { return (elevLimitDeg * Math.PI) / 180; }
export function depressionLimitRad() { return (depLimitDeg * Math.PI) / 180; }
/** 1..89 deg. 90 would make the aim ray parallel to the ground (tan blows up),
 *  so the panel cannot ask for it — and neither can a malformed packet. */
export function setElevationLimitDeg(v) {
  const n = Number(v);
  if (Number.isFinite(n)) elevLimitDeg = Math.min(89, Math.max(1, n));
  return elevLimitDeg;
}
export function setDepressionLimitDeg(v) {
  const n = Number(v);
  if (Number.isFinite(n)) depLimitDeg = Math.min(89, Math.max(1, n));
  return depLimitDeg;
}

/**
 * P337: how far the upper body (spine chain + head) can actually pitch, in
 * degrees, either way. This is the anatomical floor under the whole aim system,
 * so it is a THIRD live value, not a constant baked into two files.
 *
 * Everything downstream leans on it:
 *  - `player.ts` clamps the aim pitch to ±this, then splits it down the chain
 *    (spine 14%, spine1 31%, spine2 37%, head 18%);
 *  - the trigger gate charges only the OVERHANG past it (P336), so raising this
 *    narrows `pitchErr` and can silently unblock shots the panel had gated;
 *  - once the spine stops, the gun visually stops too while the crosshair keeps
 *    going — that gap is the lie P328 accepted on purpose.
 *
 * Default 35° comes from human trunk flexion/extension in an upright stance
 * (~30-40° before the pelvis starts to tip). Past ~45° the pose reads as a
 * broken back unless the legs join in, which this rig does not do.
 */
export const SPINE_PITCH_DEG = 35;
let spinePitchDeg = SPINE_PITCH_DEG;
/** Live spine travel, degrees / radians. Read it through the functions — a
 *  cached copy silently freezes at the default while the panel moves on. */
export function spinePitchMaxDeg() { return spinePitchDeg; }
export function spinePitchMaxRad() { return (spinePitchDeg * Math.PI) / 180; }
/** 5..80 deg. Above 60 the spine chain folds the chest skin in on itself and
 *  the arms pass through the torso, so the panel stops there; below 5 the
 *  upper body is a plank and aiming at all reads as broken. */
export function setSpinePitchMaxDeg(v) {
  const n = Number(v);
  if (Number.isFinite(n)) spinePitchDeg = Math.min(80, Math.max(5, n));
  return spinePitchDeg;
}

export const MAX_HP = 100;
export const FIRE_COOLDOWN = 0.16;
/**
 * Stationary-fire gate: a shot is only allowed with no movement input and
 * (nearly) no residual velocity. Shared so the client's local prediction and
 * the server's authority reject exactly the same trigger presses.
 */
export const FIRE_STILL_SPEED = 0.12;
export function canFireStanding(p, input) {
  const mx = input?.mx || 0;
  const mz = input?.mz || 0;
  return Math.hypot(mx, mz) <= 0.05 && Math.hypot(p.vx || 0, p.vz || 0) <= FIRE_STILL_SPEED;
}
/**
 * REWARD-style run-and-gun: firing NO LONGER plants the shooter. The old
 * `fireStop` (edge-triggered velocity zero + suppressed move axes) is kept as a
 * pure function for backwards compatibility but the client and server now call
 * `passInput` so movement and fire are independent. `firePrev` is still latched
 * for the one-shot edge effects in main.ts.
 */
export function passInput(p, input) {
  p.firePrev = !!input.fire;
  return input;
}
export function fireStop(p, input) {
  p.firePrev = !!input.fire;
  return input;
}
/**
 * Damage per body hit. 26 = four shots to down at 100 hp (26/52/78/104), which
 * is the TTK the projectile model needs: a real round with drop and lead costs
 * the shooter more than a hitscan did, so nine hits (the old 12) made a fight
 * feel unwinnable. Head still doubles it, so two headshots down a target.
 */
export const BULLET_DAMAGE = 26;
/** Rounds in a magazine. 30 at 0.16 s = 4.8 s of held trigger — one engagement
 *  plus a bit, so the reload lands in a lull rather than mid-fight. */
export const MAG_SIZE = 30;
/** Spare rounds. Three magazines total; a respawn refills both, so running dry
 *  is a consequence inside one life, not a permanent handicap. */
export const RESERVE_AMMO = 360;
/** Seconds from "trigger on the mag" to "rounds available". Long enough that
 *  firing dry in the open is a mistake, short enough not to feel like a cutscene. */
export const RELOAD_SECONDS = 2.1;
/** Respawn delay in SECONDS. The server must multiply by TICK_RATE when it
 *  converts to ticks — P140: adding the raw 2.5 respawned a body in 2.5 TICKS
 *  (~83 ms), which is why nobody ever saw the death animation. */
export const RESPAWN_SECONDS = 10;
/** Minimum distance (m) between a spawn/respawn point and any LIVING player.
 *  P145: the old ring (6-22 m around the origin) dropped bodies next to the
 *  people who had just killed them. Rejection sampling relaxes this only when
 *  the island cannot honour it. */
export const SPAWN_CLEARANCE = 100;
export const REGEN_DELAY = 4.5;
export const REGEN_RATE = 10;
export const TICK_RATE = 30;

/** A fresh player record. */
export function makePlayer(id, name, x, z) {
  return {
    id,
    name,
    x,
    z,
    /** P146: chest flashlight level, echoed into the snapshot. Cosmetic. */
    torch: false,
    y: terrainHeight(x, z),
    vx: 0,
    vz: 0,
    yaw: 0,
    pitch: 0,
    hp: MAX_HP,
    dead: false,
    respawnAt: 0,
    /** Trigger edge latch (main.ts uses it for one-shot effects). */
    firePrev: false,
    /** Current loadout weapon (shared/weapons.js). Authority-owned. */
    weapon: 'carbine',
    lastFire: 0,
    /** Quick-fire count feeding the shot cone (P136). P332: it is now a MIRROR
     *  of `spread.shots` — the round count of the current burst, kept for the
     *  snapshot/serpentine/probe readers; the cone itself comes from `spread`. */
    burst: 0,
    /** P332: the burst clock (`shared/weapons.js` — { shots, moa, last }).
     *  Literal here rather than `newSpreadState()` because weapons.js imports
     *  PLAYER_SPEED from this file; the shape is the contract. */
    spread: { shots: 0, moa: 0, last: -1e9 },
    lastHit: 0,
    /** Rounds in the magazine, spare rounds, and the tick the reload finishes.
     *  `reloadUntil === 0` means "not reloading"; the server owns all three. */
    ammo: MAG_SIZE,
    reserve: RESERVE_AMMO,
    reloadUntil: 0,
    /** P153: per-weapon ammo pools — each weapon's own {ammo, reserve} seen
     *  last. Keyed by weapon type; a type absent here starts full. Cleared on
     *  respawn so a fresh life refills the whole loadout. */
    pools: {},
  };
}

/**
 * Integrate one player. `input.mx/mz` is the desired world-space direction,
 * `input.yaw` the aim direction in radians (0 looks down -z).
 */
/**
 * Velocity smoothing rates, in 1/s (one exponential time constant each).
 *
 * They used to be a single 14 for both directions of the ramp, and that rate
 * stopped the body almost as hard as it accelerated: a 6 m/s sprint reached a
 * standstill in 0.28 s, with the run and walk stages lasting 0.07 s and 0.08 s
 * each — shorter than one 0.16 s cross-fade, so all three clips blended on top of
 * each other and the character melted upright mid-stride instead of braking.
 * Braking gets its own rate, chosen by input (so client prediction and server
 * authority cannot disagree). P122 picked 5/s so the legs had time to come out
 * of the stride; the user then read the resulting crawl as slow motion, and
 * P122b raised it to 9/s: a walk stop now reaches the 0.25 m/s idle gate in
 * ~0.30 s and a sprint stop in ~0.42 s — each gait stage still outlives the
 * 0.16 s cross-fade, but nothing crawls.
 *
 * The split is by INPUT, not by measured speed, so the client's prediction and
 * the server's authority pick the same rate for the same tick — a speed-based
 * test would disagree by one frame at every release and desync the two.
 */
export const MOVE_ACCEL = 14;
export const MOVE_BRAKE = 9;

/**
 * P227: slope-aware locomotion, ported from the two mature character controllers:
 *  - Rapier `KinematicCharacterController` (src/control/character_controller.rs)
 *    classifies a contact by `up.angle_between(normal)`: >= max_slope_climb_angle
 *    is a wall (uphill motion is cancelled), <= min_slope_slide_angle is a
 *    non-slip slope. Between/above those, `handle_slopes` keeps the tangential
 *    slide and reports `is_sliding_down_slope`.
 *  - UE5 `HandleSlopeBoosting` adds speed on the way down; mirrored here into
 *    an uphill tax via the same smooth slope curve.
 *
 * Rapier ships an entire physics engine and deterministic network prediction
 * on the server cannot use its solve loop, so only the classification and the
 * slide policy are copied — the heightfield gradient replaces its hit normal.
 * Degrees are the terrain normal's tilt from world-up, i.e. atan(|gradient|).
 */
export const SLOPE_CLIMB_MAX_DEG = 50;
export const SLOPE_SLIDE_MIN_DEG = 32;
/** Central-difference probe for d(height)/d(x,z), metres. */
export const SLOPE_PROBE_E = 0.6;
/** Speed multiplier at the climb limit: uphill crawl / downhill boost. */
export const SLOPE_UP_FACTOR = 0.45;
export const SLOPE_DOWN_FACTOR = 1.4;
/** Peak down-slope drift on a face steeper than SLIDE_MIN, m/s. */
export const SLOPE_SLIDE_SPEED = 3.5;

const smooth01 = (t) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/** Ground gradient [gx, gz]. `atan(hypot(gx,gz))` is the slope angle. */
export function terrainGradient(x, z) {
  const e = SLOPE_PROBE_E;
  return [
    (terrainHeight(x + e, z) - terrainHeight(x - e, z)) / (2 * e),
    (terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e),
  ];
}

/** Terrain tilt in degrees. Spawners use it to avoid dropping a body on a
 *  face it would immediately slide down. */
export function slopeDegAt(x, z) {
  const [gx, gz] = terrainGradient(x, z);
  return Math.atan(Math.hypot(gx, gz)) * 180 / Math.PI;
}

export function stepPlayer(p, input, dt) {
  const top = PLAYER_SPEED * (input.sprint ? SPRINT_MULT : 1);
  // Speed taxes, most restrictive first: ADS walking crawls at AIM_SPEED
  // (P158), hip fire caps at RIFLE_UP_SPEED, sprint is excluded by `min` —
  // a cap can never make the sprint *faster* than a walk. Aiming + firing
  // together take the ADS cap: right mouse is the steadier stance.
  const speed = input.aiming ? Math.min(top, AIM_SPEED)
    : (input.fire ? Math.min(top, RIFLE_UP_SPEED) : top);
  let mx = input.mx || 0;
  let mz = input.mz || 0;
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }

  // P227: sample the ground BEFORE moving. gx/gz is the steepest-ascent
  // direction, its length is tan(slope), and the dot with the move input is
  // the signed climb rate — the heightfield equivalent of Rapier's normal.
  const [gx, gz] = terrainGradient(p.x, p.z);
  const gmag = Math.hypot(gx, gz);
  const slopeDeg = Math.atan(gmag) * 180 / Math.PI;
  const climb = gx * mx + gz * mz;

  // Smooth UE-style slope curve: uphill loses speed, downhill gains it.
  // The curve is continuous at zero slope so flat ground is bit-identical
  // to the old P125/P158 behaviour.
  const alongDeg = Math.atan(Math.abs(climb)) * 180 / Math.PI;
  const tSlope = smooth01(alongDeg / SLOPE_CLIMB_MAX_DEG);
  const slopeMul = climb >= 0
    ? 1 + (SLOPE_UP_FACTOR - 1) * tSlope
    : 1 + (SLOPE_DOWN_FACTOR - 1) * tSlope;
  const walkSpeed = speed * slopeMul;

  // Rapier `is_wall && climbing && !climbing_intent`: the face cannot be
  // climbed, so delete the uphill part of the input and keep only the
  // contour direction (the player can still sidestep or retreat down it).
  if (slopeDeg >= SLOPE_CLIMB_MAX_DEG && climb > 0 && gmag > 1e-4) {
    const nx = gx / gmag;
    const nz = gz / gmag;
    const into = mx * nx + mz * nz;
    if (into > 0) { mx -= into * nx; mz -= into * nz; }
  }

  // Rapier `min_slope_slide_angle`: past the slip angle the body drifts down
  // the steepest descent with no input. It is folded into the TARGET velocity,
  // never added to p.v directly — an additive impulse compounds every tick
  // through the exponential smoothing and accelerates without bound.
  let slideVx = 0;
  let slideVz = 0;
  if (slopeDeg > SLOPE_SLIDE_MIN_DEG && gmag > 1e-4) {
    const t = smooth01((slopeDeg - SLOPE_SLIDE_MIN_DEG) /
      (SLOPE_CLIMB_MAX_DEG - SLOPE_SLIDE_MIN_DEG));
    const v = SLOPE_SLIDE_SPEED * t;
    slideVx = -gx / gmag * v;
    slideVz = -gz / gmag * v;
  }

  const k = 1 - Math.exp(-dt * (len > 0.05 ? MOVE_ACCEL : MOVE_BRAKE));
  p.vx += (mx * walkSpeed + slideVx - p.vx) * k;
  p.vz += (mz * walkSpeed + slideVz - p.vz) * k;

  const [cx, cz] = clampToWorld(p.x + p.vx * dt, p.z + p.vz * dt, 10);
  if (cx !== p.x + p.vx * dt) p.vx = 0;
  if (cz !== p.z + p.vz * dt) p.vz = 0;
  p.x = cx;
  p.z = cz;
  // P142: trunks and rocks block the body. Position-only push-out — the
  // velocity keeps pointing into the obstacle, so the next tick's push-out
  // makes the body SLIDE along the trunk instead of sticking to it. Both the
  // server's authority and the client's prediction run this identical code.
  const [ox, oz] = resolveObstacles(p.x, p.z, PLAYER_RADIUS);
  p.x = ox;
  p.z = oz;
  p.y = terrainHeight(p.x, p.z);
  if (typeof input.yaw === 'number') p.yaw = input.yaw;
  if (typeof input.pitch === 'number') p.pitch = input.pitch;
  // P193: the client sends `torch` on every input frame and the server seeds
  // `input.torch` from it, but `stepPlayer` never copied it onto the player —
  // so the snapshot always encoded 0 and NOBODY could see another player's
  // torch (pool, cone or glare), even though their own looked fine. Keep the
  // typeof guard: the client calls this same function for prediction without
  // a torch field, and must not clear a state the server owns there.
  if (typeof input.torch === 'boolean') p.torch = input.torch;
  return p;
}

/** Unit forward vector for a yaw (0 looks down -z). Movement only: ignores pitch. */
export function forwardOf(yaw, out) {
  out[0] = -Math.sin(yaw);
  out[1] = 0;
  out[2] = -Math.cos(yaw);
  return out;
}

/**
 * Unit aim vector for a yaw + pitch pair, which is what a shot travels along.
 * Negative pitch looks up, matching the client's `Controls.pitch` convention —
 * the two used to disagree, so every shot flew level no matter where you aimed.
 */
export function aimOf(yaw, pitch, out) {
  const cp = Math.cos(pitch);
  out[0] = -Math.sin(yaw) * cp;
  out[1] = -Math.sin(pitch);
  out[2] = -Math.cos(yaw) * cp;
  return out;
}
