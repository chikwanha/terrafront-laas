/**
 * P422 — the D pass: turn a posed skeleton into a Rapier ragdoll rig.
 *
 * Owner: "行，按你说的做D".
 *
 * What C did and why it was not enough: `P420` built ONE rigid body out of a
 * prone contact ring and moved the corpse as a whole; the skeleton stayed frozen
 * on the last frame of the authored death clip. The owner saw exactly that —
 * "还是在播放死亡动画，没有布娃娃效果". D replaces the authored collapse with a
 * joint chain: one capsule per bone (the 18 capsules `bake-hit-capsules` already
 * ships), spherical joints between them, and the skeleton re-posed from the
 * solver every frame. Arms swing after the torso stops, the body folds at the
 * waist where it was shot, a second blast spins the limb it hit.
 *
 * The construction is lifted from the two reference implementations rather than
 * invented (three.js `physics_ammo_ragdoll`, Rapier's own `ragdoll` demo):
 *
 *   1. read the bone world matrices of the pose the body dies in;
 *   2. each capsule bone becomes a rigid body whose local +Y is the capsule axis;
 *   3. each capsule gets a spherical joint to its nearest ancestor capsule,
 *      anchored at the child's proximal joint (shoulder / hip / knee / neck);
 *   4. every bone — including the ones with no capsule (fingers, toes, clavicles)
 *      — is rigidly attached to its nearest ancestor capsule, so the hand keeps
 *      the shape it died with and follows the forearm.
 *
 * Why the offsets are captured at the DEATH POSE and not at the T-pose: the
 * capsule is rigidly attached to its bone, so the bone→body offset is constant
 * in the bone's own frame whatever pose it was measured in. Measuring it at the
 * pose the ragdoll starts from means the first solver step is a no-op instead of
 * a snap.
 *
 * No three.js import and no Rapier import: pure matrix arithmetic, so the offline
 * probe can build the exact same rig the browser builds.
 */

/** P431: master switch. OFF by default — the owner asked to go back to the
 *  authored death animation after the ragdoll system failed to meet the
 *  expected feel (no weight, "one skin", no fall). With this off, no Rapier
 *  world is created, no per-corpse mesh is built, and `EnemyFleet` draws every
 *  corpse with the baked death clip (its complete fallback path). Set true and
 *  rebuild to bring the near tier back; the whole P420–P430 chain is kept
 *  intact for that reason. */
export const RAGDOLL_ENABLED = false;

/** How many corpses may own a physics rig at once. Each rig is 18 bodies + 17
 *  joints; 12 of them is the budget the frame can pay for (measured, see
 *  `tools/probe-ragdoll.mjs`). */
export const RAGDOLL_MAX = 12;

/** Corpse lifetime, seconds. Matches the authority's `ENEMY_CORPSE_SECONDS`. */
export const RAGDOLL_CORPSE_SECONDS = 15;

/** Gravity for corpses, m/s². Slightly heavier than 9.81 so a 1.75 m body does
 *  not read as slow motion, but P423 pulled it back from −19: at −19 the limbs
 *  out-ran the 8-iteration solver and the corpse curled into a 1 m ball instead
 *  of sprawling (measured chain span 1.05 m on a 1.83 m body). */
export const RAGDOLL_GRAVITY = -12;

/** Linear / angular damping, 1/s. Flesh, not a steel mannequin — and high enough
 *  that the chain SETTLES: at 0.35/0.9 no corpse ever went to sleep (asleep 0
 *  for the whole 15 s), so every rig kept paying solver iterations and kept
 *  twitching in place. */
export const RAGDOLL_LINEAR_DAMP = 0.6;
export const RAGDOLL_ANGULAR_DAMP = 2.2;

/** Mass of an adult corpse, kg, before `bodyScale`. Distribution is by capsule
 *  volume, so the legs carry the legs and the head carries the head. */
export const RAGDOLL_MASS = 72;

/** Physics solver iterations. Rapier's default is 4; a joint chain with 17
 *  links needs more before the limbs stop stretching (they visibly pull apart
 *  at 4 when a body lands on an arm). */
export const RAGDOLL_SOLVER_ITERS = 8;

/** P424: fixed physics step, seconds. Rapier is a fixed-step solver — feeding it
 *  the render frame's `dt` meant every step solved a different timestep, and the
 *  same resting chain jittered 6x more than at a constant step (13.8 vs 2.3 mm
 *  of bone travel per frame). The field accumulates and steps whole 60 Hz ticks. */
export const RAGDOLL_STEP = 1 / 60;

/**
 * P424: pose spring, now a TARGET ANGULAR FREQUENCY instead of a torque per
 * radian. `RAGDOLL_POSE_STIFFNESS = 14` (P423) applied the same torque impulse
 * to every joint regardless of how light the limb was: a 0.4 kg hand and a 20 kg
 * torso got the same N·m, so the hand's angular velocity exploded every frame
 * and the corpse buzzed on the ground — measured 368 mm of bone travel per
 * frame and 78 rad/s of spin, i.e. "鬼畜". Scaling the torque by the body's own
 * inertia makes the *acceleration* uniform: every joint settles at the same
 * frequency no matter its size. `null`/0 disables the spring.
 */
export const RAGDOLL_POSE_OMEGA = 4.0;

/* ── P426: PLAY THE CLIP'S COLLAPSE, THEN LET GO ─────────────────────────────
 *
 *  Replaces P425's four-rule stack (kinematic clip → velocity hand-over →
 *  post-landing shape latch → driven topple) — and then replaces P426's own
 *  first answer, which was a damped angular spring on all 18 capsules.
 *
 *  What the measurements said, in order:
 *
 *  - A plain ragdoll from the death pose NEVER falls over. `probe-corpse-view`
 *    with the drive off: still standing at 6 s, chest axis `up 0.99`, `top`
 *    1.18 m. Limp is not the same as falling — a body whose feet are planted
 *    with friction 1.2 and whose joints are free folds into a squat and stays.
 *  - A real kill with the drive off lands in the same place: `0.72 m above
 *    ground, span 0.78 m` — a heap, not a corpse lying down.
 *  - Springs on every capsule cannot fix it (`driveRoot` carries the numbers),
 *    and neither can a velocity servo on the pelvis, because a ragdoll standing
 *    in a death pose is a TRIPOD: the legs are a near-straight column from hip
 *    to pinned foot, and every newton-metre of toppling torque is answered back
 *    through that column into the contact.
 *
 *  So the clip's collapse is played ON the chain as a kinematic pose and the
 *  whole chain is handed to the physics at once — animation→physics blend, in
 *  its plainest form:
 *
 *    1. the death clip is never played as a SKELETON; each frame it is read as a
 *       target pose (world transform per bone → per capsule), so the bodies stay
 *       the source of truth for the mesh;
 *    2. every capsule is KinematicPositionBased while `clipFloor`'s collapse
 *       section plays, chasing that pose under a speed cap;
 *    3. one frame after the clip's lowest frame, every capsule becomes Dynamic
 *       and `wakeUp`s, and the rest — the settle, the sprawl, the limbs coming to
 *       rest on whatever they landed on — is the solver's.
 *
 *  What makes the hand-over safe is `clipFloor`: the section ends where the body
 *  is LOWEST, so physics inherits a corpse already on the ground. P425 played the
 *  whole clip, handed over on its stand-up frame, and got a body that pushed
 *  itself back up — the section, not the mechanism, was the bug. A kinematic
 *  root with dynamic limbs was also tried and is worse than either: the pinned
 *  feet cannot follow, the joints tear (`jointGap 0.131`) and a foot leaves at
 *  16 m/s.
 */

/** P426: how fast a capsule may chase the clip's collapse pose, m/s and rad/s.
 *
 *  Not a taste knob — a blown joint. A straight follow moves a body 0.7 m in a
 *  frame or two, and `probe-corpse-view` caught the result immediately:
 *  `[ragdoll] blow-up {"age":0.15,"speed":15.92}`, a foot flung at 16 m/s,
 *  `freeze` locking the whole corpse solid in mid-air. Capped, the same 0.7 m
 *  becomes a third of a second of slide and nothing downstream notices.
 *
 *  The cap IS the collapse's timing, because the chain cannot move faster than
 *  its own pose: 1.5 m/s over the 0.7 m drop plus 2.4 rad/s over the 90° turn
 *  gives a ~0.7 s fall, which is what a person's legs giving out looks like. At
 *  2.2 / 3.5 the same body was flat 0.4 s after the death frame and read as a
 *  snap rather than a fall. */
export const RAGDOLL_DRIVE_ROOT_SPEED = 1.5;
export const RAGDOLL_DRIVE_ROOT_TURN = 2.4;

/** P426: the drive's authority at a given age, 1 → 0. No longer scales any
 *  force — it is the gate that says "the root is still being driven", which
 *  `settle` needs: a body whose pelvis is kinematic must never be put to sleep,
 *  or the pelvis would freeze mid-fall. */
export const RAGDOLL_DRIVE_HOLD = 0.16;
export const RAGDOLL_DRIVE_TAU = 1.15;
/** Weight below which the drive counts as finished (1e-2 of a degree). */
export const RAGDOLL_DRIVE_FLOOR = 0.02;

/** P426: how far above its own landing height a body has to still be for
 *  `clipFloor` to call it "standing". These clips stagger for 1.6-2.0 s first,
 *  and following that section holds the corpse upright exactly when the owner
 *  wants it limp. A 1.7 m body measures ~1.5 m standing and ~0.2 m lying down,
 *  so 0.9 is the middle of the only range that means anything — and it is
 *  capped by the clip's own range (`clipFloor`) because a short body's whole
 *  profile only spans a metre. */
export const RAGDOLL_DRIVE_DROP = 0.9;


/** P424: settle latch. A resting 18-capsule chain on a trimesh never reaches
 *  Rapier's own sleep threshold (measured 0/18 asleep after 12 s, 2.3 mm of bone
 *  shimmer per frame forever). When every body has been below these for
 *  `RAGDOLL_SETTLE_HOLD` seconds the field puts them to sleep by hand: the
 *  corpse freezes solid and stops costing solver time. Any later shot wakes it.
 *  The angular limit is deliberately loose: a capsule spinning about its own
 *  long axis is invisible (it is rotationally symmetric) and measured 13 rad/s
 *  on a corpse that was otherwise still. Linear speed is what the eye tracks.
 *  Units: m/s, rad/s, seconds. */
/** P424: no corpse is allowed to be declared settled while a spring is still
 *  pulling on it. P426: the spring is the joint drive, so this is no longer an
 *  age constant — `settle` simply refuses to sleep a body whose drive weight is
 *  above the drive floor. (P424 used `RAGDOLL_SETTLE_MIN_AGE = 1` for this, and
 *  one second is far too early for a 2.8 s death clip.) */

export const RAGDOLL_SETTLE_LIN = 0.10;
export const RAGDOLL_SETTLE_ANG = 16;
export const RAGDOLL_SETTLE_HOLD = 0.45;

/** P424: the backstop. A corpse on real terrain keeps creeping at 5-8 cm/s for
 *  its whole 15 s life — measured 1.1-1.3 mm of bone travel per frame with the
 *  pose spring ON *and* OFF, so it is the contact solver, not the spring. It is
 *  not a fall any more (a falling limb moves metres per second), it is the body
 *  never quite letting go of the ground. Once a corpse is `RAGDOLL_FREEZE_AGE`
 *  seconds old and nothing is moving faster than `RAGDOLL_FREEZE_LIN`, it is put
 *  to sleep on the spot: from that frame on the bone travel is exactly 0 and the
 *  corpse costs no solver time. A later shot wakes it again.
 *  Seconds, m/s. */
export const RAGDOLL_FREEZE_AGE = 6;
export const RAGDOLL_FREEZE_LIN = 0.35;

/** P424: physics capsule radius = this × the hit-detection radius.
 *
 *  The 18 capsules come from `hitcaps.bin`, which is deliberately generous —
 *  a shot that grazes a shoulder should count. Built at full width the arms are
 *  born *inside* the torso capsule (an arm anchor sits 0.28 m from the chest
 *  centre with a 0.30 m torso radius), so the solver spends every step blasting
 *  them apart: measured a corpse whose shins were 79.8 m from its pelvis eleven
 *  seconds after death. Slimmer physics shapes still cannot pass through each
 *  other, and a corpse only has to *look* right, not block bullets. */
export const RAGDOLL_PHYS_RADIUS = 1;

/** P425: how far above the ground the rig is born, metres. Small on purpose:
 *  the height is now fitted to the body's own capsule footprint (see
 *  `RagdollField.fitHeight`), so this is only the clearance that keeps the
 *  solver from answering a touching contact with an impulse. It used to be 0.15
 *  *on top of* an uphill sample, which is what made a death pop upwards. */
export const RAGDOLL_SPAWN_LIFT = 0.05;

/** P425: how long the drawn corpse takes to move from the height the far tier
 *  was drawing it at to the height its own capsules rest at, seconds.
 *
 *  Those two heights differ by the capsule overshoot (a foot capsule reaches
 *  ~0.1 m below the model's sole) plus whatever the hillside does under the two
 *  feet — measured 0.19 m on a dune. Placing the BODY at the far tier's height
 *  instead lets the foot capsules start inside the ground, and a capped fit was
 *  measured to sink the corpse through the terrain patch (span 0.73 m, the whole
 *  body 0.4 m under the surface). So the body is fitted properly and only the
 *  DRAWING is eased: the mesh starts at the far tier's height and slides to the
 *  physics height while the body collapses, which hides the pop completely. */
export const RAGDOLL_HANDOVER_SECONDS = 0.3;

/** P424: the sanity brake. Any capsule faster than this means the solve has
 *  already gone wrong (a real fall tops out near 6 m/s); the corpse is frozen
 *  where it is instead of being flung across the island. 8, not 25: the one
 *  blow-up caught live had a shin 79.8 m from the pelvis by t=11 s, and the
 *  earlier frames were already past 8 m/s, so a brake at 25 never fired. */
export const RAGDOLL_MAX_SPEED = 8;

/** q⁻¹ for a unit quaternion, as `[x,y,z,w]`. */
export function quatInv(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

/** a·b for unit quaternions, `[x,y,z,w]`. */
export function quatMul(a, b) {
  const ax = a[0]; const ay = a[1]; const az = a[2]; const aw = a[3];
  const bx = b[0]; const by = b[1]; const bz = b[2]; const bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/**
 * Critically damped torque impulse that pulls one joint back to `qRel0`.
 *
 * `qa/qc` are the parent/child world rotations and `wa/wc` their world angular
 * velocities, both `[x,y,z]`/`[x,y,z,w]`. `inertia` is the child's mean
 * principal inertia (kg·m²). Returns `[ix,iy,iz]` — a world-space torque impulse
 * to apply to the child (and negated to the parent) — or `null` when the joint
 * is already where it should be.
 *
 * Pure math on purpose: the client and `tools/probe-ragdoll-jitter.mjs` call
 * this same function, so the spring that gets measured is the spring that ships.
 */
export function poseTorque(qRel0, qa, qc, wa, wc, inertia, omega, dt) {
  if (!(omega > 0) || !(dt > 0)) return null;
  const rel = quatMul(quatInv(qa), qc);
  let err = quatMul(qRel0, quatInv(rel));
  // Shortest arc, or the torque fights itself on the far side.
  if (err[3] < 0) err = [-err[0], -err[1], -err[2], -err[3]];
  const w = Math.max(-1, Math.min(1, err[3]));
  const ang = 2 * Math.acos(w);
  let ax = 0; let ay = 0; let az = 0;
  if (ang >= 2e-3) {
    const s = Math.sqrt(Math.max(1e-9, 1 - w * w));
    const k = ang / s;
    ax = err[0] * k; ay = err[1] * k; az = err[2] * k;
  }
  const wx = wc[0] - wa[0]; const wy = wc[1] - wa[1]; const wz = wc[2] - wa[2];
  const ip = Math.max(1e-4, inertia);
  const tx = ip * (omega * omega * ax - 2 * omega * wx);
  const ty = ip * (omega * omega * ay - 2 * omega * wy);
  const tz = ip * (omega * omega * az - 2 * omega * wz);
  if (Math.abs(tx) + Math.abs(ty) + Math.abs(tz) < 1e-9) return null;
  return [tx * dt, ty * dt, tz * dt];
}

/**
 * P426: the drive's authority at a given age, 1 → 0. Shared so that the client,
 * the probes and any future tuning all read the same curve.
 */
export function driveWeight(age, hold = RAGDOLL_DRIVE_HOLD, tau = RAGDOLL_DRIVE_TAU) {
  if (!(age > hold)) return 1;
  return Math.exp(-(age - hold) / Math.max(1e-6, tau));
}

/**
 * P426: the rotation vector (axis × angle, rad) that turns unit `cur` onto unit
 * `tgt`, shortest arc. This is the error shape a CAPSULE needs, and the reason
 * is the twist.
 *
 * A capsule is rotationally symmetric about its own long axis, so two thirds of
 * its orientation — the twist — carries no information at all. A quaternion
 * error mixes "turn over" with "spin about yourself", and the twist half is pure
 * waste: it produces no visible motion and it fights the joints, which hold the
 * relative twist. Measured with a quaternion error (`probe-drive-trace`): the
 * drive asked for a 97° tilt and got 2-3 rad/s of spin for eight seconds while
 * the tilt never moved — `up` stayed 0.99 the whole way, `err` stayed at ~110°.
 *
 * Handing back a vector instead of a quaternion also avoids the 2π-identity
 * problem: a vector error just grows, where a quaternion has to pick a direction.
 */
export function axisError(cur, tgt, out) {
  const c = cur[0] * tgt[0] + cur[1] * tgt[1] + cur[2] * tgt[2];
  let ax = cur[1] * tgt[2] - cur[2] * tgt[1];
  let ay = cur[2] * tgt[0] - cur[0] * tgt[2];
  let az = cur[0] * tgt[1] - cur[1] * tgt[0];
  const s = Math.hypot(ax, ay, az);
  if (s > 1e-5) {
    const k = Math.atan2(s, c) / s;
    out[0] = ax * k; out[1] = ay * k; out[2] = az * k;
    return out;
  }
  if (c >= 0) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
  // Antiparallel: the cross product has no direction left, so any perpendicular
  // will do. A capsule turned exactly 180° is a valid (if unlikely) target, and
  // without this branch the body would sit there at 180° forever.
  const ref = Math.abs(cur[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  ax = cur[1] * ref[2] - cur[2] * ref[1];
  ay = cur[2] * ref[0] - cur[0] * ref[2];
  az = cur[0] * ref[1] - cur[1] * ref[0];
  const l = Math.hypot(ax, ay, az) || 1;
  out[0] = (ax / l) * Math.PI; out[1] = (ay / l) * Math.PI; out[2] = (az / l) * Math.PI;
  return out;
}

/** The Y (long) axis of the rotation a unit quaternion encodes — i.e. the
 *  direction a capsule built along +Y points after that rotation.
 *  Same layout as `composeRigid`, and the same quantity `up` measures. */
export function axisOfQuat(q, out) {
  const x = q[0]; const y = q[1]; const z = q[2]; const w = q[3];
  out[0] = 2 * (x * y - w * z);
  out[1] = 1 - 2 * (x * x + z * z);
  out[2] = 2 * (y * z + w * x);
  return out;
}

/**
 * P426: angular acceleration (rad/s², WORLD space) that a damped drive wants in
 * order to rotate `qCur` onto `qTgt`, given the body's world angular velocity.
 *
 * Kept only as the P423 reference spring: `probe-ragdoll-jitter` measures it to
 * show what the old torque-per-radian design did (367 mm/frame of buzz against
 * 2.25 for a limp chain). The shipped corpse no longer uses it.
 */
export function driveAccel(qTgt, qCur, wx, wy, wz, omega, zeta, out) {
  const cx = -qCur[0]; const cy = -qCur[1]; const cz = -qCur[2]; const cw = qCur[3];
  let ex = qTgt[3] * cx + qTgt[0] * cw + qTgt[1] * cz - qTgt[2] * cy;
  let ey = qTgt[3] * cy - qTgt[0] * cz + qTgt[1] * cw + qTgt[2] * cx;
  let ez = qTgt[3] * cz + qTgt[0] * cy - qTgt[1] * cx + qTgt[2] * cw;
  let ew = qTgt[3] * cw - qTgt[0] * cx - qTgt[1] * cy - qTgt[2] * cz;
  if (ew < 0) { ex = -ex; ey = -ey; ez = -ez; ew = -ew; } // shortest arc
  let ax = 0; let ay = 0; let az = 0;
  if (ew < 0.99999999) {
    const s = Math.sqrt(Math.max(1e-12, 1 - ew * ew));
    const k = (2 * Math.atan2(s, ew)) / s;
    ax = ex * k; ay = ey * k; az = ez * k;
  }
  const w2 = omega * omega;
  const d = 2 * zeta * omega;
  out[0] = w2 * ax - d * wx;
  out[1] = w2 * ay - d * wy;
  out[2] = w2 * az - d * wz;
  return out;
}

const Y_UP = [0, 1, 0];

// --- 4x4 column-major helpers (three's layout; no allocation in the builders) -

/** out = a * b. */
export function mul4(out, a, b) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]; const b1 = b[c * 4 + 1]; const b2 = b[c * 4 + 2]; const b3 = b[c * 4 + 3];
    out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

/** Inverse of a RIGID transform (rotation + translation, no scale). */
export function invRigid(m, out) {
  const r00 = m[0]; const r10 = m[1]; const r20 = m[2];
  const r01 = m[4]; const r11 = m[5]; const r21 = m[6];
  const r02 = m[8]; const r12 = m[9]; const r22 = m[10];
  out[0] = r00; out[4] = r10; out[8] = r20; out[12] = 0;
  out[1] = r01; out[5] = r11; out[9] = r21; out[13] = 0;
  out[2] = r02; out[6] = r12; out[10] = r22; out[14] = 0;
  out[3] = 0; out[7] = 0; out[11] = 0; out[15] = 1;
  const tx = m[12]; const ty = m[13]; const tz = m[14];
  out[12] = -(r00 * tx + r10 * ty + r20 * tz);
  out[13] = -(r01 * tx + r11 * ty + r21 * tz);
  out[14] = -(r02 * tx + r12 * ty + r22 * tz);
  return out;
}

/** Position columns of a column-major matrix at element index `i*16`. */
function posOf(m, i) {
  const o = i * 16;
  return [m[o + 12], m[o + 13], m[o + 14]];
}

/**
 * Rotation quaternion of a column-major matrix, columns normalised.
 *
 * Normalising is not optional: the woman rigs carry a 1.12 Armature scale and
 * the man's `_Armature` nodes carry more; feeding a scaled basis into the quat
 * conversion gives a subtly wrong (non-unit) rotation, and Rapier renormalises
 * it into a different orientation than the capsule needs.
 */
function quatOf(m, i) {
  const o = i * 16;
  const sx = Math.hypot(m[o], m[o + 1], m[o + 2]) || 1;
  const sy = Math.hypot(m[o + 4], m[o + 5], m[o + 6]) || 1;
  const sz = Math.hypot(m[o + 8], m[o + 9], m[o + 10]) || 1;
  const m00 = m[o] / sx; const m10 = m[o + 1] / sx; const m20 = m[o + 2] / sx;
  const m01 = m[o + 4] / sy; const m11 = m[o + 5] / sy; const m21 = m[o + 6] / sy;
  const m02 = m[o + 8] / sz; const m12 = m[o + 9] / sz; const m22 = m[o + 10] / sz;
  const tr = m00 + m11 + m22;
  let x; let y; let z; let w;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const l = Math.hypot(x, y, z, w) || 1;
  return [x / l, y / l, z / l, w / l];
}

/** Shortest-arc rotation taking unit vector `a` to unit vector `b`. */
export function quatFromUnitVectors(a, b) {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (d > 0.9999995) return [0, 0, 0, 1];
  if (d < -0.9999995) {
    // 180°: any perpendicular axis will do; pick the one least aligned with `a`.
    const ax = Math.abs(a[0]) < Math.abs(a[1]) ? [1, 0, 0] : [0, 1, 0];
    const cx = [a[1] * ax[2] - a[2] * ax[1], a[2] * ax[0] - a[0] * ax[2], a[0] * ax[1] - a[1] * ax[0]];
    const l = Math.hypot(cx[0], cx[1], cx[2]) || 1;
    return [cx[0] / l, cx[1] / l, cx[2] / l, 0];
  }
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  const q = [cx, cy, cz, 1 + d];
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Column-major rigid matrix from position + quaternion (no scale). */
export function composeRigid(out, p, q) {
  const x = q[0]; const y = q[1]; const z = q[2]; const w = q[3];
  const x2 = x + x; const y2 = y + y; const z2 = z + z;
  const xx = x * x2; const xy = x * y2; const xz = x * z2;
  const yy = y * y2; const yz = y * z2; const zz = z * z2;
  const wx = w * x2; const wy = w * y2; const wz = w * z2;
  out[0] = 1 - (yy + zz); out[1] = xy + wz; out[2] = xz - wy; out[3] = 0;
  out[4] = xy - wz; out[5] = 1 - (xx + zz); out[6] = yz + wx; out[7] = 0;
  out[8] = xz + wy; out[9] = yz - wx; out[10] = 1 - (xx + yy); out[11] = 0;
  out[12] = p[0]; out[13] = p[1]; out[14] = p[2]; out[15] = 1;
  return out;
}

/**
 * P425: capsule transforms of ONE pose, without building a rig.
 *
 * The animation phase needs the 18 capsule positions of the clip's current frame
 * every frame; `buildRagdollRig` would also compute joints and 300 bone attaches
 * (and allocate a Float32Array for each of them) 60 times a second per corpse.
 * This writes straight into two flat arrays instead: `pOut` is `M*3`, `qOut` is
 * `M*4`, in `spec` order — the same order the corpse's rigid bodies were made in.
 */
export function poseCapsules(world, spec, pOut, qOut) {
  for (let i = 0; i < spec.length; i++) {
    const s = spec[i];
    const a = posOf(world, s.from);
    if (s.to < 0) {
      pOut[i * 3] = a[0]; pOut[i * 3 + 1] = a[1]; pOut[i * 3 + 2] = a[2];
      qOut[i * 4] = 0; qOut[i * 4 + 1] = 0; qOut[i * 4 + 2] = 0; qOut[i * 4 + 3] = 1;
      continue;
    }
    const b = posOf(world, s.to);
    const dx = b[0] - a[0]; const dy = b[1] - a[1]; const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    pOut[i * 3] = (a[0] + b[0]) * 0.5;
    pOut[i * 3 + 1] = (a[1] + b[1]) * 0.5;
    pOut[i * 3 + 2] = (a[2] + b[2]) * 0.5;
    const q = len > 1e-6
      ? quatFromUnitVectors(Y_UP, [dx / len, dy / len, dz / len])
      : [0, 0, 0, 1];
    qOut[i * 4] = q[0]; qOut[i * 4 + 1] = q[1];
    qOut[i * 4 + 2] = q[2]; qOut[i * 4 + 3] = q[3];
  }
}

/**
 * Build the joint chain.
 *
 * @param {object} opts
 *   - `world`   Float32Array, `boneCount * 16`, column-major bone world matrices
 *               of the pose the ragdoll starts from.
 *   - `parent`  Int32Array, bone parent index (-1 for roots).
 *   - `spec`    capsule list, in `ENEMY_HIT_CAPSULE_SPEC` order:
 *               `{ from, to, radius }` with BONE INDICES (`to < 0` = ball).
 *   - `mass`    total corpse mass, kg. Split by capsule volume.
 *
 * @returns {{bodies: object[], joints: object[], attach: object[], density: number}}
 *   - `bodies[i] = {bone, ball, p:[3], q:[4], halfHeight, radius, volume}`
 *   - `joints[k] = {parent, child, a:[3], b:[3]}` anchors in each body's frame
 *   - `attach[i] = {body, offset: Float32Array(16)}` for EVERY bone; `body < 0`
 *     means "no ancestor capsule, hold the bind pose".
 */
export function buildRagdollRig(opts) {
  const world = opts.world;
  const parent = opts.parent;
  const spec = opts.spec;
  const mass = opts.mass ?? RAGDOLL_MASS;
  const boneCount = parent.length;

  const bodies = [];
  const bodyOfBone = new Int32Array(boneCount).fill(-1);

  let volume = 0;
  for (let i = 0; i < spec.length; i++) {
    const s = spec[i];
    const a = posOf(world, s.from);
    const ball = s.to < 0;
    const radius = Math.max(0.01, s.radius ?? 0.1);
    let p; let q; let halfHeight; let vol;
    if (ball) {
      p = a; q = [0, 0, 0, 1]; halfHeight = 0;
      vol = (4 / 3) * Math.PI * radius * radius * radius;
    } else {
      const b = posOf(world, s.to);
      const dx = b[0] - a[0]; const dy = b[1] - a[1]; const dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      halfHeight = len * 0.5;
      p = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
      q = len > 1e-6
        ? quatFromUnitVectors(Y_UP, [dx / len, dy / len, dz / len])
        : [0, 0, 0, 1];
      // Cylinder + the two hemispherical caps Rapier adds.
      vol = Math.PI * radius * radius * Math.max(len, 0) + (4 / 3) * Math.PI * radius ** 3;
    }
    volume += vol;
    bodyOfBone[s.from] = bodies.length;
    bodies.push({ bone: s.from, ball, p, q, halfHeight, radius, volume: vol });
  }

  // --- joints: each capsule to its nearest ANCESTOR capsule -------------------
  const joints = [];
  for (let i = 0; i < bodies.length; i++) {
    const child = bodies[i];
    if (child.ball) continue; // a head ball hangs off the neck capsule; see below
    let a = parent[child.bone];
    while (a >= 0 && bodyOfBone[a] < 0) a = parent[a];
    if (a < 0) continue;
    const pi = bodyOfBone[a];
    // Anchor at the CHILD's proximal joint (its capsule start), expressed in
    // both bodies' frames. Rapier wants anchors in the body's own space.
    const at = posOf(world, child.bone);
    const anchor = (b) => {
      const m = new Float32Array(16);
      const bm = new Float32Array(16);
      composeRigid(bm, b.p, b.q);
      invRigid(bm, m);
      const out = new Float32Array(3);
      const v = [at[0], at[1], at[2], 1];
      out[0] = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12];
      out[1] = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13];
      out[2] = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14];
      return out;
    };
    joints.push({
      parent: pi,
      child: i,
      a: anchor(bodies[pi]),
      b: anchor(child),
    });
  }
  // The head is a BALL (the spec has no child bone for it), so it needs its own
  // joint to the neck capsule's distal end — skipping it in the loop above would
  // leave the head floating independently.
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!b.ball) continue;
    let a = parent[b.bone];
    while (a >= 0 && bodyOfBone[a] < 0) a = parent[a];
    if (a < 0) continue;
    const pi = bodyOfBone[a];
    const at = posOf(world, b.bone);
    const anchorOf = (bb) => {
      const m = new Float32Array(16);
      const bm = new Float32Array(16);
      composeRigid(bm, bb.p, bb.q);
      invRigid(bm, m);
      return [
        m[0] * at[0] + m[4] * at[1] + m[8] * at[2] + m[12],
        m[1] * at[0] + m[5] * at[1] + m[9] * at[2] + m[13],
        m[2] * at[0] + m[6] * at[1] + m[10] * at[2] + m[14],
      ];
    };
    joints.push({ parent: pi, child: i, a: anchorOf(bodies[pi]), b: anchorOf(b) });
  }

  // --- per-bone rigid attach to the nearest ancestor capsule -----------------
  // Includes the driven bones themselves (offset = their own body frame), so the
  // render path has exactly one rule to apply for every bone.
  const attach = new Array(boneCount);
  const bodyMatrix = (b) => {
    const m = new Float32Array(16);
    composeRigid(m, b.p, b.q);
    return m;
  };
  const bodyMats = bodies.map(bodyMatrix);
  for (let i = 0; i < boneCount; i++) {
    let a = i;
    while (a >= 0 && bodyOfBone[a] < 0) a = parent[a];
    const offset = new Float32Array(16);
    if (a < 0) {
      // Nothing above it: it holds its own world transform. Identity offset
      // against a body that does not exist — the renderer keeps the bind pose.
      offset[0] = 1; offset[5] = 1; offset[10] = 1; offset[15] = 1;
      attach[i] = { body: -1, offset };
      continue;
    }
    const inv = new Float32Array(16);
    invRigid(bodyMats[bodyOfBone[a]], inv);
    const boneWorld = new Float32Array(16);
    for (let k = 0; k < 16; k++) boneWorld[k] = world[i * 16 + k];
    mul4(offset, inv, boneWorld);
    attach[i] = { body: bodyOfBone[a], offset };
  }

  return { bodies, joints, attach, density: mass / Math.max(1e-6, volume) };
}
