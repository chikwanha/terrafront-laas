/**
 * P424 — "布娃娃落地后鬼畜" (corpse buzzes/vibrates after it lands).
 *
 * `probe-ragdoll.mjs` never ran `stabilize()` — it stepped a bare joint chain and
 * declared "comes to rest". The client runs the SAME chain plus a per-frame
 * torque impulse pulling every joint back to the pose the body died in. That
 * spring is a P-only controller with no inertia scaling, so this probe exists to
 * measure it:
 *
 *   bone step   mm a bone origin moves per 1/60 s frame, after the body should
 *               have settled. < 1 mm is invisible; > 3 mm is the buzz the owner
 *               reported.
 *   vel / spin  RMS linear and angular velocity over the same window.
 *   flips       sleeping <-> awake transitions. A corpse that keeps waking up
 *               never stops paying solver iterations and never stops twitching.
 *
 * Variants (same fixture, same drop, separate worlds):
 *   A client     K=14 P-only, applied to sleeping bodies too, variable dt (as
 *                shipped in P423)
 *   B no-spring  K=0, the floor: what the solver alone does
 *   C fixed-dt   A but with a fixed 1/60 timestep
 *   D skip-sleep A but bodies that are asleep are not pushed
 *   E inertia-PD inertia-scaled critically damped spring, sleeping skipped
 *   F E + fixed  E with a fixed timestep
 *
 * Run with `node tools/run-probe.mjs 300 node tools/probe-ragdoll-jitter.mjs`.
 */
import {
  RAGDOLL_ANGULAR_DAMP, RAGDOLL_GRAVITY, RAGDOLL_LINEAR_DAMP,
  RAGDOLL_MASS, RAGDOLL_POSE_OMEGA, RAGDOLL_SETTLE_ANG, RAGDOLL_SETTLE_HOLD,
  RAGDOLL_SETTLE_LIN, RAGDOLL_SOLVER_ITERS, RAGDOLL_STEP, buildRagdollRig, mul4,
  poseTorque, quatInv, quatMul,
} from '../src/shared/ragdollRig.js';

let pass = 0; let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

// --- the exact fixture probe-ragdoll.mjs drops (17 bones, standing pose) -----
const parent = new Int32Array(17).fill(-1);
for (const [c, p] of [[1, 0], [2, 1], [3, 2], [4, 3], [11, 2], [12, 11], [13, 12],
  [14, 2], [15, 14], [16, 15], [5, 0], [6, 5], [7, 6], [8, 0], [9, 8], [10, 9]]) {
  parent[c] = p;
}
function local(px, py, pz, rx, ry, rz, s = 1) {
  const m = new Float32Array(16);
  const cx = Math.cos(rx / 2); const sx = Math.sin(rx / 2);
  const cy = Math.cos(ry / 2); const sy = Math.sin(ry / 2);
  const cz = Math.cos(rz / 2); const sz = Math.sin(rz / 2);
  const q = [
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
  m[0] = (1 - 2 * (q[1] * q[1] + q[2] * q[2])) * s;
  m[1] = 2 * (q[0] * q[1] + q[2] * q[3]) * s;
  m[2] = 2 * (q[0] * q[2] - q[1] * q[3]) * s;
  m[4] = 2 * (q[0] * q[1] - q[2] * q[3]) * s;
  m[5] = (1 - 2 * (q[0] * q[0] + q[2] * q[2])) * s;
  m[6] = 2 * (q[1] * q[2] + q[0] * q[3]) * s;
  m[8] = 2 * (q[0] * q[2] + q[1] * q[3]) * s;
  m[9] = 2 * (q[1] * q[2] - q[0] * q[3]) * s;
  m[10] = (1 - 2 * (q[0] * q[0] + q[1] * q[1])) * s;
  m[12] = px; m[13] = py; m[14] = pz; m[15] = 1;
  return m;
}
const LOCALS = [
  local(0, 1.02, 0, 0.06, 0.2, 0),
  local(0, 0.30, 0, -0.04, -0.1, 0.05, 1.12),
  local(0, 0.30, 0, 0.03, 0.15, 0),
  local(0, 0.25, 0, 0.15, 0, 0),
  local(0, 0.18, 0.02, 0.2, 0, 0),
  local(-0.12, -0.06, 0, 0.1, 0, 0.12),
  local(0, -0.42, 0, -0.25, 0, 0),
  local(0, -0.40, 0, 0.3, 0, 0),
  local(0.12, -0.06, 0, -0.08, 0, -0.1),
  local(0, -0.42, 0, 0.18, 0, 0),
  local(0, -0.40, 0, -0.2, 0, 0),
  local(-0.28, 0.18, 0, 0, 0, 0.5),
  local(0, -0.26, 0, 0, 0, -0.35),
  local(0, -0.24, 0, 0, 0, 0.1),
  local(0.28, 0.18, 0, 0, 0, -0.4),
  local(0, -0.26, 0, 0, 0, 0.3),
  local(0, -0.24, 0, 0, 0, -0.1),
];
const world = new Float32Array(17 * 16);
{
  const t = new Float32Array(16);
  for (let i = 0; i < 17; i++) {
    if (parent[i] < 0) world.set(LOCALS[i], i * 16);
    else mul4(t, world.subarray(parent[i] * 16, parent[i] * 16 + 16), LOCALS[i]),
      world.set(t, i * 16);
  }
}
const SPEC = [
  { from: 0, to: 1, radius: 0.15 },
  { from: 1, to: 2, radius: 0.14 },
  { from: 2, to: 3, radius: 0.15 },
  { from: 3, to: 4, radius: 0.07 },
  { from: 4, to: -1, radius: 0.11 },
  { from: 11, to: 12, radius: 0.06 },
  { from: 12, to: 13, radius: 0.05 },
  { from: 14, to: 15, radius: 0.06 },
  { from: 15, to: 16, radius: 0.05 },
  { from: 5, to: 6, radius: 0.10 },
  { from: 6, to: 7, radius: 0.08 },
  { from: 8, to: 9, radius: 0.10 },
  { from: 9, to: 10, radius: 0.08 },
];

const RAPIER = (await import('@dimforge/rapier3d-compat')).default;
await RAPIER.init();

/** Fixed vs "real" frame time: the client feeds whatever the render loop got. */
const variableDt = (s) => 1 / 60 + (s % 3 === 0 ? 1 / 240 : s % 3 === 1 ? -1 / 240 : 0);

/** One corpse on a flat trimesh patch, exactly like `makeGround` builds (the
 *  client uses a trimesh patch of the heightmap, not a cuboid — a trimesh has
 *  edges, and edges are where resting contacts buzz). */
function setup() {
  const w = new RAPIER.World({ x: 0, y: RAGDOLL_GRAVITY, z: 0 });
  w.integrationParameters.numSolverIterations = RAGDOLL_SOLVER_ITERS;
  // 33x33 trimesh, 0.45 m step: the client's patch, flat.
  const n = 33; const half = 7; const step = (half * 2) / (n - 1);
  const verts = new Float32Array(n * n * 3);
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const o = (iz * n + ix) * 3;
      verts[o] = -half + ix * step; verts[o + 1] = 0; verts[o + 2] = -half + iz * step;
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let p = 0;
  for (let iz = 0; iz < n - 1; iz++) {
    for (let ix = 0; ix < n - 1; ix++) {
      const a = iz * n + ix; const b = a + 1; const c2 = a + n; const d = c2 + 1;
      idx[p++] = a; idx[p++] = c2; idx[p++] = b;
      idx[p++] = b; idx[p++] = c2; idx[p++] = d;
    }
  }
  w.createCollider(
    RAPIER.ColliderDesc.trimesh(verts, idx).setFriction(1).setRestitution(0),
    w.createRigidBody(RAPIER.RigidBodyDesc.fixed()),
  );
  const rig = buildRagdollRig({ world, parent, spec: SPEC, mass: RAGDOLL_MASS });
  const bodies = [];
  for (const b of rig.bodies) {
    const rb = w.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(b.p[0], b.p[1] + 0.4, b.p[2])
        .setRotation({ x: b.q[0], y: b.q[1], z: b.q[2], w: b.q[3] })
        .setLinearDamping(RAGDOLL_LINEAR_DAMP)
        .setAngularDamping(RAGDOLL_ANGULAR_DAMP),
    );
    const desc = b.ball
      ? RAPIER.ColliderDesc.ball(b.radius)
      : RAPIER.ColliderDesc.capsule(Math.max(1e-3, b.halfHeight), b.radius);
    desc.setDensity(rig.density).setFriction(0.85).setRestitution(0.05);
    w.createCollider(desc, rb);
    bodies.push(rb);
  }
  const joints = rig.joints.map((j) => {
    const joint = w.createImpulseJoint(
      RAPIER.JointData.spherical(
        { x: j.a[0], y: j.a[1], z: j.a[2] },
        { x: j.b[0], y: j.b[1], z: j.b[2] },
      ), bodies[j.parent], bodies[j.child], true);
    joint.setContactsEnabled(false);
    return joint;
  });
  // qRel0 measured the instant the rig is built, like `spawn()` does.
  const qRel0 = rig.joints.map((j) => {
    const pa = bodies[j.parent].rotation(); const ch = bodies[j.child].rotation();
    return quatMul(quatInv([pa.x, pa.y, pa.z, pa.w]), [ch.x, ch.y, ch.z, ch.w]);
  });
  return { w, rig, bodies, joints, qRel0 };
}

/** P423's impulse, verbatim (P-only, no inertia). */
function springPOnly(s, dt) {
  const { bodies, joints, qRel0 } = s;
  for (let j = 0; j < joints.length; j++) {
    const jd = s.rig.joints[j];
    const pa = bodies[jd.parent]; const ch = bodies[jd.child];
    const ra = pa.rotation(); const rc = ch.rotation();
    const rel = quatMul(quatInv([ra.x, ra.y, ra.z, ra.w]), [rc.x, rc.y, rc.z, rc.w]);
    let err = quatMul(qRel0[j], quatInv(rel));
    if (err[3] < 0) err = [-err[0], -err[1], -err[2], -err[3]];
    const ang = 2 * Math.acos(Math.max(-1, Math.min(1, err[3])));
    if (ang < 2e-3) continue;
    const sn = Math.sqrt(Math.max(1e-9, 1 - err[3] * err[3]));
    const t = (ang * 14 * dt) / sn;
    ch.applyTorqueImpulse({ x: err[0] * t, y: err[1] * t, z: err[2] * t }, false);
  }
}

/** Inertia-scaled, critically damped. The math itself comes from
 *  `shared/ragdollRig.js` — the exact function the client calls — so this probe
 *  cannot drift away from what ships. */
function springPD(s, dt, opts = {}) {
  const { bodies, joints, qRel0 } = s;
  for (let j = 0; j < joints.length; j++) {
    const jd = s.rig.joints[j];
    const pa = bodies[jd.parent]; const ch = bodies[jd.child];
    const paSleep = pa.isSleeping(); const chSleep = ch.isSleeping();
    if (paSleep && chSleep) continue;
    const ra = pa.rotation(); const rc = ch.rotation();
    const va = pa.angvel(); const vc = ch.angvel();
    const I = ch.principalInertia();
    const imp = poseTorque(
      qRel0[j],
      [ra.x, ra.y, ra.z, ra.w], [rc.x, rc.y, rc.z, rc.w],
      [va.x, va.y, va.z], [vc.x, vc.y, vc.z],
      Math.min(I.x, Math.min(I.y, I.z)), opts.omega ?? RAGDOLL_POSE_OMEGA, dt,
    );
    if (!imp) continue;
    // Equal and opposite: a spring that only spins the child injects net angular
    // momentum into the body and keeps it rolling.
    ch.applyTorqueImpulse({ x: imp[0], y: imp[1], z: imp[2] }, false);
    if (!paSleep) pa.applyTorqueImpulse({ x: -imp[0], y: -imp[1], z: -imp[2] }, false);
  }
}

/** World-space origin of every bone, via the render invariant. */
function boneOrigins(s) {
  const out = [];
  for (let i = 0; i < 17; i++) {
    const b = s.bodies[s.rig.attach[i].body];
    const t = b.translation(); const q = b.rotation();
    const o = s.rig.attach[i].offset;
    // rotate (o.x,o.y,o.z) by q, add t
    const x2 = q.x + q.x; const y2 = q.y + q.y; const z2 = q.z + q.z;
    const xx = q.x * x2; const xy = q.x * y2; const xz = q.x * z2;
    const yy = q.y * y2; const yz = q.y * z2; const zz = q.z * z2;
    const wx = q.w * x2; const wy = q.w * y2; const wz = q.w * z2;
    out.push([
      (1 - (yy + zz)) * o[0] + (xy - wz) * o[1] + (xz + wy) * o[2] + t.x,
      (xy + wz) * o[0] + (1 - (xx + zz)) * o[1] + (yz - wx) * o[2] + t.y,
      (xz - wy) * o[0] + (yz + wx) * o[1] + (1 - (xx + yy)) * o[2] + t.z,
    ]);
  }
  return out;
}

const SETTLE_S = 9;
const WINDOW_S = 3;

/** P424: the settle latch — when the whole chain has been quiet for `hold`
 *  seconds, put every body to sleep. A trimesh-resting 18-capsule chain keeps
 *  micro-jittering just above Rapier's own sleep threshold forever (measured:
 *  0/18 asleep after 12 s, velocities 0.05-0.1 m/s → a permanent 2 mm/frame
 *  shimmer), so the field decides for it. Sleeping is also what stops the
 *  solver cost. Any impulse from a later shot wakes the bodies again. */
function sleepLatch(s, state, dt, linEps, angEps, hold) {
  if (state.slept) return;
  let top = 0; let topW = 0;
  for (const b of s.bodies) {
    const v = b.linvel(); const w = b.angvel();
    top = Math.max(top, Math.hypot(v.x, v.y, v.z));
    topW = Math.max(topW, Math.hypot(w.x, w.y, w.z));
  }
  if (top < linEps && topW < angEps) {
    state.quiet += dt;
    if (state.quiet >= hold) {
      for (const b of s.bodies) b.sleep();
      state.slept = true;
    }
  } else state.quiet = 0;
}

function run(name, opts) {
  const s = setup();
  const spring = opts.spring === springPD ? (st, dt2) => springPD(st, dt2, opts) : opts.spring;
  const dtF = opts.fixedDt ? () => RAGDOLL_STEP : variableDt;
  const state = { quiet: 0, slept: false };
  let prev = boneOrigins(s);
  let flips = 0;
  const awake = s.bodies.map(() => false);
  const steps = Math.round((SETTLE_S + WINDOW_S) / RAGDOLL_STEP);
  let boneStepSum = 0; let boneStepMax = 0; let samples = 0;
  let earlyMax = 0;
  let v2 = 0; let w2 = 0;
  for (let k = 0; k < steps; k++) {
    const dt = dtF(k);
    s.w.timestep = dt;
    if (opts.latch) sleepLatch(s, state, dt, RAGDOLL_SETTLE_LIN, RAGDOLL_SETTLE_ANG, RAGDOLL_SETTLE_HOLD);
    if (spring) spring(s, dt);
    s.w.step();
    for (let i = 0; i < s.bodies.length; i++) {
      const sl = s.bodies[i].isSleeping();
      if (sl !== awake[i]) { awake[i] = sl; flips++; }
    }
    const cur = boneOrigins(s);
    if (k > 0) {
      const t = k * dt;
      for (let i = 0; i < cur.length; i++) {
        const d = Math.hypot(cur[i][0] - prev[i][0], cur[i][1] - prev[i][1],
          cur[i][2] - prev[i][2]);
        if (t > 0.2 && t < 1.5) earlyMax = Math.max(earlyMax, d);
        if (t > SETTLE_S) {
          boneStepSum += d; boneStepMax = Math.max(boneStepMax, d); samples++;
        }
      }
      if (t > SETTLE_S) {
        for (const b of s.bodies) {
          const v = b.linvel(); const w = b.angvel();
          v2 += v.x * v.x + v.y * v.y + v.z * v.z;
          w2 += w.x * w.x + w.y * w.y + w.z * w.z;
        }
      }
    }
    prev = cur;
  }
  const asleep = s.bodies.filter((b) => b.isSleeping()).length;
  if (opts.debug) {
    for (let i = 0; i < s.bodies.length; i++) {
      const b = s.bodies[i];
      const v = b.linvel(); const w = b.angvel();
      if (!b.isSleeping()) {
        console.log(`      awake body ${i} lin ${Math.hypot(v.x, v.y, v.z).toFixed(4)} ang ${Math.hypot(w.x, w.y, w.z).toFixed(4)} y ${b.translation().y.toFixed(3)} mass ${b.mass().toFixed(1)}`);
      }
    }
  }
  const moving = s.bodies.filter((b) => {
    const v = b.linvel();
    return Math.hypot(v.x, v.y, v.z) > 0.1;
  }).length;
  // How open the chain still is: a corpse that folded into a ball reads as a
  // rock, so a quiet spring that also lets it curl is not a fix.
  let span = 0;
  for (let i = 0; i < s.bodies.length; i++) {
    for (let j = i + 1; j < s.bodies.length; j++) {
      const a = s.bodies[i].translation(); const b = s.bodies[j].translation();
      span = Math.max(span, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
  }
  const r = {
    name,
    span,
    boneStepMm: (boneStepSum / samples) * 1000,
    boneStepMaxMm: boneStepMax * 1000,
    earlyMaxMm: earlyMax * 1000,
    velRms: Math.sqrt(v2 / (samples / 17)),
    spinRms: Math.sqrt(w2 / (samples / 17)),
    flips,
    asleep,
    moving,
    total: s.bodies.length,
  };
  console.log(`  ${name.padEnd(12)} span ${r.span.toFixed(2)} m` +
    `  bone step ${r.boneStepMm.toFixed(2)} mm` +
    ` (max ${r.boneStepMaxMm.toFixed(1)})  vel ${r.velRms.toFixed(3)} m/s` +
    `  spin ${r.spinRms.toFixed(2)} rad/s  flips ${r.flips}  asleep ${r.asleep}/${r.total}  moving ${r.moving}/${r.total}`);
  return r;
}

console.log('A. jitter after landing — 9 s settle, then 3 s of measurement');
const A = run('p423-ship', { spring: springPOnly });
const B = run('limp', {});
const E = run('PD+var-dt', { spring: springPD });
const F = run('PD+fixed', { spring: springPD, fixedDt: true });
const D = run('SHIPPED', { spring: springPD, fixedDt: true, latch: true });
const G = run('PD w=6', { spring: springPD, fixedDt: true, latch: true, omega: 6 });
const H = run('PD w=8', { spring: springPD, fixedDt: true, latch: true, omega: 8 });

console.log('\nB. verdicts');
check('P423\'s spring is what buzzed (>> limp)', A.boneStepMm > 10 * B.boneStepMm,
  `${A.boneStepMm.toFixed(2)} vs limp ${B.boneStepMm.toFixed(2)} mm/frame`);
check('limp chain only shimmers', B.boneStepMm < 3,
  `${B.boneStepMm.toFixed(2)} mm/frame, peak ${B.boneStepMaxMm.toFixed(1)} mm`);
check('inertia-scaled PD removes the buzz', F.boneStepMm < B.boneStepMm * 3,
  `${F.boneStepMm.toFixed(2)} vs limp ${B.boneStepMm.toFixed(2)} mm/frame`);
check('PD wants the fixed step (var dt is worse)', F.boneStepMm < E.boneStepMm * 0.5,
  `fixed ${F.boneStepMm.toFixed(2)} vs var ${E.boneStepMm.toFixed(2)} mm/frame`);
check('SHIPPED config is completely still', D.boneStepMm < 0.05,
  `${D.boneStepMm.toFixed(3)} mm/frame, peak ${D.boneStepMaxMm.toFixed(2)} mm`);
check('latched chain is asleep, every body', D.asleep === D.total,
  `${D.asleep}/${D.total} asleep, ${D.flips} flips`);
check('latched chain still flopped on the way down', D.earlyMaxMm > B.earlyMaxMm * 0.5,
  `fall peak ${D.earlyMaxMm.toFixed(0)} vs limp ${B.earlyMaxMm.toFixed(0)} mm/frame`);
check('the spring keeps the body open, the limp chain curls', D.span > 1.3,
  `PD ${D.span.toFixed(2)} m vs limp ${B.span.toFixed(2)} m`);
check('a stiffer spring does not reintroduce the buzz', G.boneStepMm < 0.05 && H.boneStepMm < 0.05,
  `w6 ${G.boneStepMm.toFixed(3)}, w8 ${H.boneStepMm.toFixed(3)} mm/frame`);

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
