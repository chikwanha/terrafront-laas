/**
 * Third-person camera feel: framing settings plus the two motion layers that
 * make the view read as a camera rather than a tripod.
 *
 *   1. RECOIL  — a per-shot impulse against a damped spring, not an exponential
 *      decay. One vertical bump that leaks away reads as "the camera is being
 *      pushed up"; a spring overshoots once on the way back, which is what the
 *      eye recognises as a kick.
 *   2. BOB     — locomotion sway locked to the STRIDE PHASE of the clip the legs
 *      are actually playing (the avatar exports it), so the dips land on the
 *      footfalls instead of drifting against them.
 *
 * Why plain JS in `shared/`: the verify scripts must import the exact maths the
 * client runs. A copy of the formula in the test would pass while the client
 * regressed.
 *
 * Coordinate contract — the part that keeps the crosshair honest:
 * every offset here is in the camera's OWN basis (right / up / forward) and is
 * applied to the camera POSITION, never to its aim. `main.ts` rebuilds `lookAt`
 * from the shaken position, so the view axis is still exactly `aim` and the
 * screen centre still lies on the authoritative ray. Roll is applied about the
 * view axis for the same reason: it spins the frame AROUND the crosshair rather
 * than tilting it off target. Pitch/yaw shake is deliberately absent — that is
 * the one kind of camera motion that would make the reticle lie for the ~150 ms
 * the kick lasts.
 */

import { ADS_GAINS } from './weapons.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Live camera settings, mutated by the debug panel. Defaults are the baked
 * export (terrafront_settings_20261129_234322.json, P208): hip boom 3.4 /
 * ADS 1.9 / fov 56/36, kick 0.8 @ rate 2, bob 0.5 @ 0.85 — so deleting
 * `debug-settings.json` lands back on the tuned baseline.
 */
export const DEFAULT_CAMERA = {
  /** Hip-fire boom (m): how far behind the shoulder the camera hangs. */
  hipBoom: 3.4,
  /** ADS boom (m). The server traces from the SAME constant, and since the boom
   *  only slides the camera along the aim axis, a different value cannot move
   *  the crosshair on screen — it changes framing and near-field occlusion only. */
  adsBoom: 1.9,
  /** NOTE: the shoulder offsets are NOT here. They define where the crosshair
   *  ray starts, so they live in `combat.js` (`shoulderOffset`) where the server
   *  can read the same numbers. A display-only copy would drift from the truth. */
  /** Vertical field of view, degrees. */
  fov: 56,
  adsFov: 36,
  /** Extra FOV at full sprint (degrees). Widening the lens is most of what
   *  makes a sprint read as fast; it is free compared to more bob. */
  sprintFov: 7,
  /** Recoil strength multiplier (1 = calibrated). */
  kick: 0.8,
  /** Recoil spring rate multiplier: >1 snaps back faster, <1 wallows. */
  kickRate: 2,
  /** Roll wobble multiplier (the Dutch-angle part of the kick). */
  kickRoll: 1,
  /** Stride bob strength multiplier. */
  bob: 0.5,
  /** Stride bob frequency multiplier. 1 = locked to the clip's own cadence. */
  bobRate: 0.85,
  /** How much the bob rolls the horizon. */
  bobRoll: 1,
};

export const cameraSettings = { ...DEFAULT_CAMERA };

/** Restore every camera knob (panel "复位相机"). */
export function resetCameraSettings() {
  Object.assign(cameraSettings, DEFAULT_CAMERA);
  return cameraSettings;
}

/** Metres of extra boom at full sprint: a touch more room makes the legs read. */
export const SPRINT_PULL = 0.45;

const SUBSTEP = 1 / 240;
/** Spring constants before the rate multiplier. Fast enough to settle between
 *  shots at the carbine's 6.25 Hz, slow enough to be visible. */
const W_POS = 30;
const W_ROLL = 19;
const ZETA_POS = 0.55;
const ZETA_ROLL = 0.5;

export function makeCameraShake() {
  return {
    // Camera-local offsets: x = right, y = up, z = forward (metres).
    x: 0, y: 0, z: 0,
    vx: 0, vy: 0, vz: 0,
    /** Roll about the view axis (radians). */
    roll: 0, rollV: 0,
    /** FOV punch (degrees): added on the shot, decays exponentially. */
    fov: 0,
  };
}

/**
 * Per-shot impulse. `scale` folds in weapon weight and the ADS damp:
 * use `recoilScale(cooldown, aiming)` for it.
 *
 * The impulses are velocities, so the spring turns them into a displacement
 * peak ~v/w later — a shot at t=0 is at its highest around 55 ms, then crosses
 * back through neutral with a small overshoot. That is the whole difference
 * from the old `min(0.18, r + 0.045)` + `exp(-11dt)` version, which rose
 * instantly and sagged away without ever crossing zero.
 *
 * `rand` is injectable so the verifier can run it deterministically.
 */
export function kickCamera(st, scale = 1, rand = Math.random) {
  const s = cameraSettings;
  if (s.kick <= 0 || scale <= 0) return st;
  const k = s.kick * scale;
  // P213h (2026-11-30, user call "镜头 kick 改成往后位移"): the kick is
  // PURELY POSITIONAL again — the P213f rotational climb (aim-walking pitch/
  // yaw) is removed, so the statistical cone is the ONLY ballistics channel
  // and the recoil is felt, not fought. The backward shove is the dominant
  // term now: a carbine shot peaks ~7 cm into the boom, BREACH ~12 cm — the
  // camera is shoved away from the muzzle and the spring pulls it back.
  // Backwards: pushed off the shoulder by muzzle energy / gun mass.
  st.vz -= 4.5 * k * (0.85 + 0.3 * rand());
  // Up: a small rise, subordinate to the shove.
  st.vy += 2.0 * k * (0.9 + 0.2 * rand());
  // Sideways: alternating isn't stored, random reads as rattle at auto-fire rates.
  st.vx += 1.15 * k * (rand() * 2 - 1);
  // Roll: same sign convention as the sideways shove, so the frame leans the way
  // the camera was pushed.
  st.rollV += 1.1 * k * s.kickRoll * (rand() * 2 - 1 + 0.2);
  // FOV punch: instant, then decays (a spring here would be too slow to read).
  st.fov = Math.min(4, st.fov + 1.0 * k);
  return st;
}

/** One damped spring, integrated with fixed substeps so a 30 fps hitch cannot
 *  blow it up (explicit Euler at w*dt > 2 diverges). */
function spring(x, v, w, zeta, dt) {
  let px = x;
  let pv = v;
  const steps = Math.max(1, Math.ceil(dt / SUBSTEP));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const a = -w * w * px - 2 * zeta * w * pv;
    pv += a * h;
    px += pv * h;
  }
  return [px, pv];
}

/** Advance the recoil springs one frame and clamp the result to a sane envelope
 *  (a 20-shot burst must not walk the camera off the shoulder). */
export function stepCameraShake(st, dt) {
  const s = cameraSettings;
  const wp = W_POS * s.kickRate;
  const wr = W_ROLL * s.kickRate;
  [st.x, st.vx] = spring(st.x, st.vx, wp, ZETA_POS, dt);
  [st.y, st.vy] = spring(st.y, st.vy, wp, ZETA_POS, dt);
  [st.z, st.vz] = spring(st.z, st.vz, wp, ZETA_POS, dt);
  [st.roll, st.rollV] = spring(st.roll, st.rollV, wr, ZETA_ROLL, dt);
  // Below 1 mm / 0.02° just park it: a spring never reaches exactly zero and the
  // residual would keep `camera.position` dirty forever.
  if (Math.abs(st.x) < 1e-4 && Math.abs(st.vx) < 1e-4) { st.x = 0; st.vx = 0; }
  if (Math.abs(st.y) < 1e-4 && Math.abs(st.vy) < 1e-4) { st.y = 0; st.vy = 0; }
  if (Math.abs(st.z) < 1e-4 && Math.abs(st.vz) < 1e-4) { st.z = 0; st.vz = 0; }
  if (Math.abs(st.roll) < 2e-4 && Math.abs(st.rollV) < 2e-4) { st.roll = 0; st.rollV = 0; }
  st.x = clamp(st.x, -0.18, 0.18);
  st.y = clamp(st.y, -0.12, 0.22);
  st.z = clamp(st.z, -0.2, 0.2);
  st.roll = clamp(st.roll, -0.07, 0.07);
  st.fov *= Math.exp(-dt * 9);
  if (st.fov < 1e-3) st.fov = 0;
  return st;
}

/**
 * Locomotion sway. `cycles` is the avatar's unwrapped stride phase (1 = one
 * full gait cycle = two steps), `speedNorm` is the SPRINT weight — 0 at walking
 * pace (the walk is deliberately still), 1 at a full sprint — and `aiming`
 * damps it to a quarter.
 *
 * Vertical dips twice per cycle (one per footfall), lateral sway once per cycle,
 * roll a quarter-behind the lateral sway so the horizon leans into the step.
 */
export function cameraBob(cycles, speedNorm, aiming, out = { x: 0, y: 0, roll: 0 }) {
  const s = cameraSettings;
  const amp = s.bob * (aiming ? 0.25 : 1) * clamp(speedNorm, 0, 1.2);
  const p = cycles * Math.PI * 2 * s.bobRate;
  out.y = -amp * 0.045 * (0.5 - 0.5 * Math.cos(p * 2));
  out.x = amp * 0.030 * Math.sin(p);
  out.roll = amp * s.bobRoll * 0.014 * Math.sin(p);
  return out;
}

/**
 * Per-shot recoil impulse. P136 replaces the old `cooldown^0.7` guess with the
 * cartridge's actual muzzle energy divided by gun mass (carbine 1.0, marksman
 * 1.45, SMG 0.60, shotgun 1.70) — a slow-handling gun is no longer assumed to
 * kick hard just because its cycle is long. Moving adds a little sway.
 *
 * A numeric first argument keeps the legacy scale for old verifiers and any
 * caller that only has a cooldown.
 */
export function recoilScale(weapon, aiming, speed = 0) {
  const per = typeof weapon === 'number'
    ? clamp(Math.pow((weapon || 0.16) / 0.16, 0.7), 0.5, 1.9)
    : clamp((weapon?.recoil ?? 1) * (1 + Math.min(speed / 4.5, 1) * 0.06), 0.5, 1.9);
  // P212: the aimed-shot damp is one of the suspended ADS gains — see the
  // ADS_GAINS note in weapons.js. Off while the suspension is active.
  return per * (ADS_GAINS && aiming ? 0.55 : 1);
}
