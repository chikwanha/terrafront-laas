/**
 * P422 — the D-pass ragdoll, offline.
 *
 * Two layers, because the failure modes live at different heights:
 *
 *   A. `shared/ragdollRig.js` pure math. The whole render path is the invariant
 *      `boneWorld_i = bodyWorld_{attach(i)} · offset_i`; if that drifts, the
 *      skeleton tears off the capsule it rides on and the corpse turns into
 *      confetti. Also: capsule axes must reproduce the authored bone segment,
 *      and every joint anchor must coincide in world space at build time.
 *
 *   B. the REAL solver. `@dimforge/rapier3d-compat` runs in Node (compat build,
 *      wasm inlined), so the exact body/joint construction `client/ragdoll.ts`
 *      performs is stepped here: a standing rig dropped onto a flat collider
 *      must collapse, keep its joints within 5 cm, never NaN, never sink, and
 *      end lying down instead of balanced on its feet. Twelve rigs are also
 *      timed, because RAGDOLL_MAX=12 is the budget the frame pays for.
 *
 * Run with `node tools/run-probe.mjs 240 node tools/probe-ragdoll.mjs`.
 */
import {
  RAGDOLL_ANGULAR_DAMP, RAGDOLL_GRAVITY, RAGDOLL_LINEAR_DAMP,
  RAGDOLL_MASS, RAGDOLL_SOLVER_ITERS, buildRagdollRig, composeRigid, mul4,
} from '../src/shared/ragdollRig.js';

let pass = 0; let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

// --- synthetic rig: 17 bones, one armature-scale joint, a pose with attitude --
// 0 pelvis → 1 spine → 2 chest → 3 neck → 4 head
//   2 → 11 upperArmL → 12 foreArmL → 13 handL ; 2 → 14..16 right
//   0 → 5 thighL → 6 calfL → 7 footL ; 0 → 8..10 right
const parent = new Int32Array(17).fill(-1);
for (const [c, p] of [[1, 0], [2, 1], [3, 2], [4, 3], [11, 2], [12, 11], [13, 12],
  [14, 2], [15, 14], [16, 15], [5, 0], [6, 5], [7, 6], [8, 0], [9, 8], [10, 9]]) {
  parent[c] = p;
}

/** T·R·S local matrix, column-major. Deterministic "pose with attitude". */
function local(px, py, pz, rx, ry, rz, s = 1) {
  const m = new Float32Array(16);
  // quaternion from euler YXZ-ish, kept simple: axis-angle composition
  const cx = Math.cos(rx / 2); const sx = Math.sin(rx / 2);
  const cy = Math.cos(ry / 2); const sy = Math.sin(ry / 2);
  const cz = Math.cos(rz / 2); const sz = Math.sin(rz / 2);
  const q = [
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
  composeRigid(m, [px, py, pz], q);
  for (let c = 0; c < 3; c++) { m[c * 4] *= s; m[c * 4 + 1] *= s; m[c * 4 + 2] *= s; }
  return m;
}

// The woman rigs carry an Armature scale; bone 1 (spine) gets 1.12 to make sure
// `quatOf`'s column normalisation is load-bearing, not decorative.
const LOCALS = [
  local(0, 1.02, 0, 0.06, 0.2, 0),            // 0 pelvis (slight lean/twist)
  local(0, 0.30, 0, -0.04, -0.1, 0.05, 1.12), // 1 spine
  local(0, 0.30, 0, 0.03, 0.15, 0),           // 2 chest
  local(0, 0.25, 0, 0.15, 0, 0),              // 3 neck
  local(0, 0.18, 0.02, 0.2, 0, 0),            // 4 head
  local(-0.12, -0.06, 0, 0.1, 0, 0.12),       // 5 thighL (forward+out)
  local(0, -0.42, 0, -0.25, 0, 0),            // 6 calfL
  local(0, -0.40, 0, 0.3, 0, 0),              // 7 footL
  local(0.12, -0.06, 0, -0.08, 0, -0.1),      // 8 thighR
  local(0, -0.42, 0, 0.18, 0, 0),             // 9 calfR
  local(0, -0.40, 0, -0.2, 0, 0),             // 10 footR
  local(-0.28, 0.18, 0, 0, 0, 0.5),           // 11 upperArmL (raised out)
  local(0, -0.26, 0, 0, 0, -0.35),            // 12 foreArmL
  local(0, -0.24, 0, 0, 0, 0.1),              // 13 handL
  local(0.28, 0.18, 0, 0, 0, -0.4),           // 14 upperArmR
  local(0, -0.26, 0, 0, 0, 0.3),              // 15 foreArmR
  local(0, -0.24, 0, 0, 0, -0.1),             // 16 handR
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

// Mirrors `ENEMY_HIT_CAPSULE_SPEC` (torso chain, head ball, arms, legs).
const SPEC = [
  { from: 0, to: 1, radius: 0.15 },
  { from: 1, to: 2, radius: 0.14 },
  { from: 2, to: 3, radius: 0.15 },
  { from: 3, to: 4, radius: 0.07 },
  { from: 4, to: -1, radius: 0.11 }, // head ball
  { from: 11, to: 12, radius: 0.06 },
  { from: 12, to: 13, radius: 0.05 },
  { from: 14, to: 15, radius: 0.06 },
  { from: 15, to: 16, radius: 0.05 },
  { from: 5, to: 6, radius: 0.10 },
  { from: 6, to: 7, radius: 0.08 },
  { from: 8, to: 9, radius: 0.10 },
  { from: 9, to: 10, radius: 0.08 },
];

const posOf = (m, i) => [m[i * 16 + 12], m[i * 16 + 13], m[i * 16 + 14]];
const bodyMat = (b) => { const m = new Float32Array(16); composeRigid(m, b.p, b.q); return m; };
const xform = (m, v) => [
  m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
  m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
  m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
];
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// ============================================================================
console.log('A. ragdollRig.js — pure math');
const rig = buildRagdollRig({ world, parent, spec: SPEC, mass: RAGDOLL_MASS });
{
  check('one body per capsule, all finite', rig.bodies.length === SPEC.length
    && rig.bodies.every((b) => [b.p[0], b.p[1], b.p[2]].every(Number.isFinite)
      && b.q.every(Number.isFinite)),
    `${rig.bodies.length} bodies`);
  const unit = Math.min(...rig.bodies.map((b) => Math.hypot(...b.q)));
  check('quaternions unit length (scaled Armature handled)', unit > 0.9999,
    `min |q| = ${unit.toFixed(6)}`);

  // Capsule endpoints reproduce the authored bone segment.
  let worst = 0;
  for (const b of rig.bodies) {
    if (b.ball) continue;
    const m = bodyMat(b);
    worst = Math.max(worst,
      dist3(xform(m, [0, -b.halfHeight, 0]), posOf(world, b.bone)),
      dist3(xform(m, [0, b.halfHeight, 0]), posOf(world, SPEC.find(
        (s) => s.from === b.bone).to)));
  }
  check('capsule axes reproduce the bone segment', worst < 1e-5,
    `worst endpoint err ${ (worst * 1000).toFixed(4)} mm`);

  // THE invariant the render path lives on: boneWorld = bodyWorld · offset.
  // Column-major element (row r, col c) lives at index c*4+r.
  let wAttach = 0;
  for (let i = 0; i < 17; i++) {
    const bm = bodyMat(rig.bodies[rig.attach[i].body]);
    const off = rig.attach[i].offset;
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        const got = bm[0 * 4 + r] * off[c * 4 + 0] + bm[1 * 4 + r] * off[c * 4 + 1]
          + bm[2 * 4 + r] * off[c * 4 + 2] + bm[3 * 4 + r] * off[c * 4 + 3];
        wAttach = Math.max(wAttach, Math.abs(got - world[i * 16 + c * 4 + r]));
      }
    }
  }
  check('boneWorld = bodyWorld · offset for EVERY bone', wAttach < 1e-5,
    `worst ${ (wAttach * 1000).toFixed(4)} mm`);

  // Joint anchors coincide in world space, at the child's proximal joint.
  let wJoint = 0; let wAnchor = 0;
  for (const j of rig.joints) {
    const pm = bodyMat(rig.bodies[j.parent]);
    const cm = bodyMat(rig.bodies[j.child]);
    const a = xform(pm, j.a); const b = xform(cm, j.b);
    wJoint = Math.max(wJoint, dist3(a, b));
    wAnchor = Math.max(wAnchor, dist3(a, posOf(world, rig.bodies[j.child].bone)));
  }
  check('joint anchors coincide in world space', wJoint < 1e-5,
    `worst gap ${ (wJoint * 1000).toFixed(4)} mm`);
  check('joint anchors sit at the child joint', wAnchor < 1e-5,
    `worst ${ (wAnchor * 1000).toFixed(4)} mm`);
  const rooted = rig.bodies.filter((b) => !b.ball && parent[b.bone] >= 0
    && parent[b.bone] !== 0).length;
  const childed = new Set(rig.joints.map((j) => j.child)).size;
  check('every non-root capsule hangs off a joint', childed >= rooted,
    `${childed} jointed of ${rooted} non-root`);
  check('density positive and finite', rig.density > 0 && Number.isFinite(rig.density),
    `${rig.density.toFixed(1)} kg/m³`);
}

// ============================================================================
console.log('B. Rapier solver — the real thing, stepped in Node');
const RAPIER = (await import('@dimforge/rapier3d-compat')).default;
await RAPIER.init();
{
  const makeStanding = (ox, oz) => {
    const w = new Float32Array(world);
    for (let i = 0; i < 17; i++) w[i * 16 + 12] += ox, w[i * 16 + 14] += oz;
    return buildRagdollRig({ world: w, parent, spec: SPEC, mass: RAGDOLL_MASS });
  };

  const world2 = new RAPIER.World({ x: 0, y: RAGDOLL_GRAVITY, z: 0 });
  world2.integrationParameters.numSolverIterations = RAGDOLL_SOLVER_ITERS;
  world2.createCollider(
    RAPIER.ColliderDesc.cuboid(30, 0.1, 30)
      .setTranslation(0, -0.1, 0).setFriction(1).setRestitution(0),
    world2.createRigidBody(RAPIER.RigidBodyDesc.fixed()),
  );

  const build = (rig2) => {
    const bodies = [];
    for (const b of rig2.bodies) {
      const rb = world2.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(b.p[0], b.p[1], b.p[2])
          .setRotation({ x: b.q[0], y: b.q[1], z: b.q[2], w: b.q[3] })
          .setLinearDamping(RAGDOLL_LINEAR_DAMP)
          .setAngularDamping(RAGDOLL_ANGULAR_DAMP),
      );
      const desc = b.ball
        ? RAPIER.ColliderDesc.ball(b.radius)
        : RAPIER.ColliderDesc.capsule(Math.max(1e-3, b.halfHeight), b.radius);
      desc.setDensity(rig2.density).setFriction(0.85).setRestitution(0.05);
      world2.createCollider(desc, rb);
      bodies.push(rb);
    }
    const joints = rig2.joints.map((j) => {
      const joint = world2.createImpulseJoint(
        RAPIER.JointData.spherical(
          { x: j.a[0], y: j.a[1], z: j.a[2] },
          { x: j.b[0], y: j.b[1], z: j.b[2] },
        ), bodies[j.parent], bodies[j.child], true);
      joint.setContactsEnabled(false);
      return joint;
    });
    return { bodies, joints, rig: rig2 };
  };

  const one = build(makeStanding(0, 0));
  let nan = false;
  let maxStretch = 0;
  const dt = 1 / 60;
  for (let s = 0; s < 420; s++) {
    world2.timestep = dt;
    world2.step();
    for (const b of one.bodies) {
      const t = b.translation();
      if (!Number.isFinite(t.x + t.y + t.z)) { nan = true; break; }
    }
    if (nan) break;
    // joint stretch, sampled every 10 steps
    if (s % 10 === 0) {
      for (const j of one.rig.joints) {
        const pm = one.bodies[j.parent]; const cm = one.bodies[j.child];
        const pt = pm.translation(); const pq = pm.rotation();
        const ct = cm.translation(); const cq = cm.rotation();
        const f = (t, q, v) => {
          // rotate v by q (column-major compose inline)
          const x2 = q.x + q.x; const y2 = q.y + q.y; const z2 = q.z + q.z;
          const xx = q.x * x2; const xy = q.x * y2; const xz = q.x * z2;
          const yy = q.y * y2; const yz = q.y * z2; const zz = q.z * z2;
          const wx = q.w * x2; const wy = q.w * y2; const wz = q.w * z2;
          return [
            (1 - (yy + zz)) * v[0] + (xy - wz) * v[1] + (xz + wy) * v[2] + t.x,
            (xy + wz) * v[0] + (1 - (xx + zz)) * v[1] + (yz - wx) * v[2] + t.y,
            (xz - wy) * v[0] + (yz + wx) * v[1] + (1 - (xx + yy)) * v[2] + t.z,
          ];
        };
        maxStretch = Math.max(maxStretch,
          Math.hypot(...((([ax, ay, az]) => { const b2 = f(ct, cq, j.b); return [ax - b2[0], ay - b2[1], az - b2[2]]; })(f(pt, pq, j.a)))));
      }
    }
  }
  check('no NaN in 7 s of solving', !nan);
  check('joints hold within 5 cm', maxStretch < 0.05,
    `max stretch ${(maxStretch * 1000).toFixed(1)} mm`);

  const chest = one.bodies[2]; // spine chain: 0 pelvis, 1 spine, 2 chest
  const cq = chest.rotation();
  const upY = Math.abs(1 - 2 * (cq.x * cq.x + cq.z * cq.z));
  check('ends lying down, not standing', upY < 0.6, `|up.y| = ${upY.toFixed(2)}`);
  const lowest = Math.min(...one.bodies.map((b) => b.translation().y));
  check('nothing sinks below the ground', lowest > -0.25, `lowest y ${lowest.toFixed(3)}`);
  const still = one.bodies.filter((b) => b.isSleeping()
    || Math.hypot(b.linvel().x, b.linvel().y, b.linvel().z) < 0.15).length;
  check('comes to rest', still === one.bodies.length, `${still}/${one.bodies.length} still`);

  // A shove must move it and must not explode it.
  const p0 = chest.translation();
  chest.applyImpulseAtPoint({ x: 60, y: 0, z: 0 }, { x: p0.x, y: p0.y + 0.3, z: p0.z }, true);
  for (let s = 0; s < 120; s++) { world2.timestep = dt; world2.step(); }
  const p1 = chest.translation();
  check('a 60 kg·m/s shove displaces the corpse', Math.hypot(p1.x - p0.x, p1.z - p0.z) > 0.1,
    `Δ ${(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toFixed(3)} m`);
  const postShove = one.bodies.every((b) => {
    const t = b.translation();
    return Number.isFinite(t.x + t.y + t.z) && t.y > -0.3 && t.y < 6;
  });
  check('shove does not explode the chain', postShove);

  // 12 rigs is the live budget: build and step them, time it.
  const t0 = performance.now();
  const many = [];
  for (let i = 0; i < 12; i++) many.push(build(makeStanding(3 + i * 1.4, 0)));
  for (let s = 0; s < 240; s++) { world2.timestep = dt; world2.step(); }
  const ms = (performance.now() - t0) / 240;
  const allFinite = many.every((r) => r.bodies.every((b) => {
    const t = b.translation();
    return Number.isFinite(t.x + t.y + t.z);
  }));
  check('12 rigs stay finite and affordable', allFinite && ms < 1.5,
    `${ms.toFixed(3)} ms/frame`);
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
