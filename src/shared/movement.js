/**
 * Movement and combat numbers, plus the one step function the client predicts
 * with and the server simulates with. Keeping it shared is what makes the
 * prediction match the authority.
 */
import { clampToWorld, terrainHeight, waterLevel } from './terrain.js';
import { PLAYER_RADIUS, resolveObstacles } from './obstacles.js';
import { blockOutOfMobs, sweepBlockMobs } from './playerHitbox.js';

/**
 * Top ground speed with the move stick fully pushed, m/s.
 *
 * P416 (user call): plain locomotion went back to the tactical walk clip
 * `rifle aiming walking_fit` (the `Walk Forward_fit` retarget read badly), and
 * that clip is authored at 1.00 m/s. 1.8 is the pace the rest of the game was
 * balanced around and it plays the clip at 1.8x — 2.6 steps/s, brisk but with
 * the planted foot still landing where the ground passes (the stride constant
 * is what prevents skating, not the speed). SPRINT_MULT is back to 3 in the same
 * change so the sprint top speed stays exactly where it always was (5.4 m/s):
 * walk and sprint are 1.8 / 5.4.
 *
 * History: 2 -> 3 for the jog gait (P125), back to 2 when the jog was shelved
 * (P127), then 1.8, then 2.4 while the walk clip was a 2.4 m/s stride (P414),
 * now 1.8 again with the tactical clip at 1.0.
 */
export const PLAYER_SPEED = 1.8;
export const SPRINT_MULT = 3;
/**
 * P392: retreat costs half the pace (user call: "玩家后退速度减慢一半").
 *
 * Backpedal is already a separate stride clip on the client (`BACK_STRIDE`), so
 * this is a movement-number change, not an animation one: `stepPlayer` scales the
 * top speed by the FORWARD component of the move input, and the gait picks the
 * back clip from the measured speed as before — at 0.9 m/s that clip plays at
 * 0.81x, above its 0.8 floor, so the feet still land where the ground passes.
 *
 * The factor ramps linearly with the dot product instead of switching on at
 * "pure backwards", so a diagonal (S+A) is taxed by its backward share (0.65)
 * and a pure side-step is not taxed at all — no speed step at any heading, and
 * no way for the ramp to disagree between prediction and authority, since both
 * read the same `input.mx/mz/yaw`.
 *
 * P417 (owner: "玩家后退时移动速度减半的设定暂时取消"): shelved — the factor is
 * back to 1, the whole mechanism is left in place so re-enabling is one number.
 * The gait side needs nothing: with no tax, a backpedal walks at PLAYER_SPEED
 * and the walk clip plays at its own rate exactly like any other heading.
 */
export const BACKPEDAL_FACTOR = 1;
/** 1 when moving forward/sideways, BACKPEDAL_FACTOR straight back. */
export function backpedalFactor(mx, mz, yaw) {
  const len = Math.hypot(mx, mz);
  if (!(len > 1e-6)) return 1;
  // forwardOf(yaw) is (-sin, -cos); dot > 0 means the stick points forward.
  const fdot = (-Math.sin(yaw) * mx - Math.cos(yaw) * mz) / len;
  const back = Math.max(0, -fdot);
  return 1 + (BACKPEDAL_FACTOR - 1) * back;
}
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
 * P158 gave aiming its own, tighter AIM_SPEED cap above. Tracked PLAYER_SPEED
 * through every walk-speed change (P414 1.8 -> 2.4, P416 back to 1.8) so hip
 * fire still costs nothing: the clamp stays a no-op, and the two constants still
 * move independently if a hip-fire tax is ever wanted.
 *
 * The clamp lives in `stepPlayer`, so the client's prediction and the server's
 * authority apply it identically. It keys off INPUT flags, never off
 * server-owned state (cooldown, ammo), because any predicate that can differ by
 * one tick between the two sides shows up as a position snap.
 */
export const RIFLE_UP_SPEED = 1.8;
/**
 * P352 wading drag. Water is a pure function of position (`waterLevel` is the
 * same baked lookup on both ends), so the tax can live in `stepPlayer` without
 * the client's prediction and the server's authority ever disagreeing — the
 * same argument that keeps the slope curve and the AIM_SPEED cap in here.
 *
 * Real wading falls off roughly linearly with depth: shin-deep (0.3 m) costs
 * about a fifth of your pace, knee-deep (0.5 m) about a third, and past the
 * waist (1.0 m) you are doing well to keep a third of it.
 */
export const WADE_DRAG_START = 0.05;
export const WADE_DRAG_FULL = 1.0;
/** Speed multiplier once the water is `WADE_DRAG_FULL` deep or deeper. */
export const WADE_MIN_FACTOR = 0.35;
/** Sprint is gone by the time the water reaches the knee. */
export const WADE_SPRINT_START = 0.15;
export const WADE_SPRINT_END = 0.6;
/**
 * P353: the deepest water a body may WALK into, metres. There is no swim
 * state in this game, so past this the rule has to be "you stop" — at 1.4 m
 * (chest, on a 1.83 m body) the head is still clear of the surface and the
 * wading read stays honest. The map itself has water down to 5.2 m and
 * `WALK_MIN_HEIGHT` is referenced nowhere in laas, so before this the body
 * simply walked along the bottom of a lake with its head under.
 *
 * Two mechanisms, because neither alone is enough:
 *  - a SOFT ramp below (`WADE_DEEP_FLOOR`) that takes the pace from 35 % to
 *    ~12 % over the last 0.4 m, so the stop reads as the water winning rather
 *    than as an invisible wall;
 *  - a HARD position gate (`wadeBlocked`) that refuses any step ending deeper
 *    than this. The soft ramp alone cannot hold: residual velocity and the
 *    slope slide would keep carrying the body in.
 */
export const WADE_MAX_DEPTH = 1.4;
/** Extra multiplier from `WADE_DRAG_FULL` down to `WADE_MAX_DEPTH`. */
export const WADE_DEEP_FLOOR = 0.35;
/**
 * P353b: the slope slide fades out over this depth range. A body wading
 * chest-deep does not skate down a 42 deg bank — buoyancy and drag hold it —
 * and an involuntary downhill drift is exactly what used to fight the gate:
 * the slide (up to 3.5 m/s) outran the uphill input (0.2 m/s at that depth),
 * pointed straight at the limit, and every axis of the step was refused, so the
 * body could not move in ANY direction. Fading the slide is the root fix; the
 * gate alone cannot be made safe while an external force pushes into it.
 */
export const WADE_SLIDE_FADE_START = 0.6;
export const WADE_SLIDE_FADE_END = 1.0;
/**
 * P353b: last-resort escape. Past this depth, if every other option for this
 * tick is refused and the player is pushing toward SHALLOWER water, the body
 * still hauls itself up the bank along the depth gradient — ignoring the
 * SLOPE_CLIMB_MAX wall rule, which would otherwise make a >=50 deg trench
 * wall unclimbable exactly where the slide no longer helps. Only fires in
 * water at least this deep, so it can never be used to climb a dry cliff.
 */
export const WADE_SCRAMBLE_MIN = 1.0;
export const WADE_SCRAMBLE_SPEED = 0.4;
/**
 * A step shorter than this is not a step. Without it the per-axis fallbacks
 * happily accept float noise (1e-11 m from the slide's rounding) as "moved",
 * which zeroes the uphill velocity every tick and pins the body — the actual
 * mechanism behind the P353b trap.
 */
const STEP_EPS = 1e-4;

/** 1 on dry ground; falls to WADE_MIN_FACTOR at WADE_DRAG_FULL and below. */
export function wadeFactor(depth) {
  if (!(depth > WADE_DRAG_START)) return 1;
  const t = Math.min(1, (depth - WADE_DRAG_START) / (WADE_DRAG_FULL - WADE_DRAG_START));
  const base = 1 - (1 - WADE_MIN_FACTOR) * t;
  if (!(depth > WADE_DRAG_FULL)) return base;
  // P353: the last stretch before the hard stop. It floors at WADE_DEEP_FLOOR
  // rather than 0 — the factor is read from the depth at the START of the
  // tick, so a 0 here would freeze a body that is already too deep and it
  // could never walk back out.
  const u = Math.min(1, (depth - WADE_DRAG_FULL) / (WADE_MAX_DEPTH - WADE_DRAG_FULL));
  return base * (1 - (1 - WADE_DEEP_FLOOR) * u);
}

/** Water depth at a position, metres; negative on dry ground. */
export function wadeDepthAt(x, z) {
  return waterLevel(x, z) - terrainHeight(x, z);
}

/**
 * P353: may the body NOT take this step? `d0` is the depth where it stands,
 * `d1` where the step would end.
 *
 * The rule is deliberately asymmetric so it can never trap anyone — a body
 * that is somehow already too deep (a QA teleport, an obstacle push-out, an
 * older save) may still move anywhere that is NOT deeper, and a body within
 * the limit may go anywhere that stays within it:
 *
 *   d1 <= WADE_MAX_DEPTH          -> allowed (shallow enough)
 *   d0 >  WADE_MAX_DEPTH          -> allowed only if d1 <= d0 (never deeper)
 *   otherwise                     -> blocked
 */
export function wadeBlocked(d0, d1) {
  if (d1 <= WADE_MAX_DEPTH) return false;
  if (d0 > WADE_MAX_DEPTH) return d1 > d0;
  return true;
}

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

/**
 * One movement step. Called by BOTH the client's prediction and the server's
 * authority, with the same numbers — that is the whole contract.
 *
 * `blockers` (P391) is the set of live mobs the body must not walk through.
 * The caller supplies only what is near; `null` means "no bodies here" and
 * costs nothing. It is resolved AFTER the obstacle pass and BEFORE the water
 * gate, so a push-out that lands in deep water still cancels the move.
 *
 * @param {any} p player record (mutated in place)
 * @param {any} input
 * @param {number} dt seconds
 * @param {ReadonlyArray<{ x: number, z: number, y: number, dead?: boolean }> | null} [blockers]
 */
export function stepPlayer(p, input, dt, blockers = null) {
  // P352: how much of the legs is under water HERE, before the move. Both the
  // drag and the loss of sprint come off the top speed, so the AIM_SPEED and
  // RIFLE_UP_SPEED caps below still apply on top of it.
  const wadeDepth = wadeDepthAt(p.x, p.z);
  const wade = wadeFactor(wadeDepth);
  const sprintLeft = 1 - Math.min(1, Math.max(0,
    (wadeDepth - WADE_SPRINT_START) / (WADE_SPRINT_END - WADE_SPRINT_START)));
  const top = PLAYER_SPEED * (input.sprint ? 1 + (SPRINT_MULT - 1) * sprintLeft : 1) * wade;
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

  // P392: backpedal tax. Keyed off the input vector and the aim yaw, both of
  // which travel in the same packet, so prediction and authority always agree;
  // it multiplies the top speed (so the ADS / rifle-up caps still win, they are
  // upper bounds) and leaves the slope curve below untouched.
  //
  // P405: sprint is exempt while neither aiming nor firing. The tax measures
  // "stepping backwards relative to the aim yaw", but a sprinting body faces
  // its TRAVEL direction (same rule the remote avatars use), so sprinting away
  // from the crosshair (S held, camera swung around) reads as pure backpedal
  // against the yaw and was halved 5.4 -> 2.7 m/s. Aiming / firing still tax:
  // with those held the body IS in the shoot-and-step stance the tax was
  // written for, sprint flag or not.
  const backMul = (input.sprint && !input.aiming && !input.fire)
    ? 1
    : backpedalFactor(input.mx || 0, input.mz || 0,
      typeof input.yaw === 'number' ? input.yaw : p.yaw);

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
  const walkSpeed = speed * slopeMul * backMul;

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
    // P353b: no downhill drift in deep water (see WADE_SLIDE_FADE_START).
    const wade = wadeDepthAt(p.x, p.z);
    const fade = 1 - smooth01((wade - WADE_SLIDE_FADE_START) /
      (WADE_SLIDE_FADE_END - WADE_SLIDE_FADE_START));
    slideVx = -gx / gmag * v * fade;
    slideVz = -gz / gmag * v * fade;
  }

  const startX = p.x;
  const startZ = p.z;
  const d0 = wadeDepthAt(startX, startZ);
  const k = 1 - Math.exp(-dt * (len > 0.05 ? MOVE_ACCEL : MOVE_BRAKE));
  const moved = (x, z) => Math.abs(x - startX) + Math.abs(z - startZ) > STEP_EPS;
  const STAY = { x: startX, z: startZ, vx: 0, vz: 0 };

  // P353: one candidate step, gated by the deep-water limit. Each axis the gate
  // (or the world clamp) refuses loses its velocity too, exactly like
  // clampToWorld has always done — otherwise the body keeps pressing into the
  // limit and jitters on the boundary. Every fallback must produce a real
  // displacement (STEP_EPS) or it is not a fallback at all.
  const tryStep = (vx, vz) => {
    if (Math.hypot(vx, vz) * dt <= STEP_EPS) return STAY;
    let x = startX + vx * dt;
    let z = startZ + vz * dt;
    const [wx, wz] = clampToWorld(x, z, 10);
    let nvx = vx;
    let nvz = vz;
    if (wx !== x) { x = wx; nvx = 0; }
    if (wz !== z) { z = wz; nvz = 0; }
    if (!wadeBlocked(d0, wadeDepthAt(x, z))) return { x, z, vx: nvx, vz: nvz };

    // per-axis: this is what makes the body SLIDE along the shoreline instead
    // of sticking to it (the same reason the obstacle push-out is position-only)
    if (Math.abs(x - startX) > STEP_EPS && !wadeBlocked(d0, wadeDepthAt(x, startZ))) {
      return { x, z: startZ, vx: nvx, vz: 0 };
    }
    if (Math.abs(z - startZ) > STEP_EPS && !wadeBlocked(d0, wadeDepthAt(startX, z))) {
      return { x: startX, z, vx: 0, vz: nvz };
    }

    const e = 0.25;
    const dgx = (wadeDepthAt(startX + e, startZ) - wadeDepthAt(startX - e, startZ)) / (2 * e);
    const dgz = (wadeDepthAt(startX, startZ + e) - wadeDepthAt(startX, startZ - e)) / (2 * e);
    const gm = Math.hypot(dgx, dgz);
    if (gm <= 1e-4) return STAY;
    const refX = len > 0.05 ? mx : vx;
    const refZ = len > 0.05 ? mz : vz;
    const sp = Math.hypot(vx, vz);

    // P353b: neither axis survives — walk the CONTOUR, i.e. keep only the
    // component perpendicular to the depth gradient. Without this a body on a
    // diagonal bank has no legal move at all and the stop reads as a wall.
    let tx = -dgz / gm;
    let tz = dgx / gm;
    if (tx * refX + tz * refZ < 0) { tx = -tx; tz = -tz; }
    {
      const [ux, uz] = clampToWorld(startX + tx * sp * dt, startZ + tz * sp * dt, 10);
      if (moved(ux, uz) && !wadeBlocked(d0, wadeDepthAt(ux, uz))) {
        return { x: ux, z: uz, vx: tx * sp, vz: tz * sp };
      }
    }

    // P353b: last resort — haul out toward shallower water, ignoring the climb
    // wall rule. Only in water at least WADE_SCRAMBLE_MIN deep, and only when
    // the player is actually pushing that way.
    if (d0 > WADE_SCRAMBLE_MIN && refX * -dgx + refZ * -dgz > 0) {
      const sx = -dgx / gm;
      const sz = -dgz / gm;
      const [ux, uz] = clampToWorld(
        startX + sx * WADE_SCRAMBLE_SPEED * dt,
        startZ + sz * WADE_SCRAMBLE_SPEED * dt, 10);
      if (moved(ux, uz) && !wadeBlocked(d0, wadeDepthAt(ux, uz))) {
        return { x: ux, z: uz, vx: sx * WADE_SCRAMBLE_SPEED, vz: sz * WADE_SCRAMBLE_SPEED };
      }
    }
    return STAY;
  };

  const step = tryStep(
    p.vx + (mx * walkSpeed + slideVx - p.vx) * k,
    p.vz + (mz * walkSpeed + slideVz - p.vz) * k,
  );

  // P419: sweep the MOVE against live mobs before it is committed. The old
  // push-out only looked at the endpoint, so a step that crossed a body (or a
  // gap narrower than two body radii) could land on the far side and escape a
  // surround. This clamps at the first contact and slides along it, so a closed
  // ring stays closed while a single body is still walked around smoothly.
  let sx = step.x;
  let sz = step.z;
  if (blockers && blockers.length) {
    [sx, sz] = sweepBlockMobs(p.x, p.z, step.x, step.z, p.y, blockers);
  }
  // P142: trunks and rocks block the body. Position-only push-out — the
  // velocity keeps pointing into the obstacle, so the next tick's push-out
  // makes the body SLIDE along the trunk instead of sticking to it. Both the
  // server's authority and the client's prediction run this identical code.
  const [ox, oz] = resolveObstacles(sx, sz, PLAYER_RADIUS);
  // P391: living mobs are solid too. Same position-only push-out as the trunks
  // above, so the body slides along a zombie instead of sticking to it, and the
  // same code runs on the server and in the client's prediction — otherwise the
  // player is pushed back a tick later and the block feels like rubber-banding.
  let bx = ox;
  let bz = oz;
  if (blockers && blockers.length) {
    const [mxo, mzo] = blockOutOfMobs(ox, oz, terrainHeight(ox, oz), blockers);
    bx = mxo;
    bz = mzo;
  }
  // P353: a push-out may itself land in too-deep water, so the gate runs again
  // on the FINAL position. There is no axis fallback here — (startX, startZ)
  // was a valid post-obstacle position on the previous tick, so falling back to
  // it can never put the body inside a trunk.
  const out = wadeBlocked(d0, wadeDepthAt(bx, bz)) ? STAY : { x: bx, z: bz, vx: step.vx, vz: step.vz };
  p.x = out.x;
  p.z = out.z;
  p.vx = out.vx;
  p.vz = out.vz;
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
