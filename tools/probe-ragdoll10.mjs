/**
 * P429 DIAGNOSTIC — death-frame swap to the reference repo's 10-body ragdoll.
 *
 * PROBE ONLY: no product code is touched. It captures the death-frame bone
 * worlds from the running game (the exact pose the owner sees on the kill
 * frame), then builds the reference topology OFFLINE in Node:
 *
 *   10 cuboids + 9 JointData.spherical joints, all Dynamic from frame 0,
 *   no clip drive, no kinematic carry.
 *
 * The question is narrow: does this topology, seeded from OUR death pose plus
 * one hit impulse / small tilt, actually topple and settle? If yes, a real
 * death-frame rig swap is viable. If it stays a tripod, even the reference
 * topology cannot fix a standing zombie on flat ground.
 *
 *   node tools/run-probe.mjs 200 node tools/probe-ragdoll10.mjs
 */
import { chromium } from 'playwright';
import RAPIER from '@dimforge/rapier3d-compat';
import { Matrix4, Quaternion, Vector3 } from 'three';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const KIND = Number(process.env.KIND ?? 1);
const CLIP = Number(process.env.CLIP ?? 9);
const SECONDS = Number(process.env.SECONDS ?? 5);
const SELF = process.env.SELF === '1';
const DETAIL = process.env.DETAIL === '1';
const LIFT = Number(process.env.LIFT ?? 0);
const GAP = Number(process.env.GAP ?? 0.42);
const FRICTION = Number(process.env.FRICTION ?? -1);
const SPIN = Number(process.env.SPIN ?? 0);
const MASS = 72;
const GRAVITY = -12;

const canon = (s) => String(s).toLowerCase().replace(/[^a-z0-9_]/g, '');
const V = (x, y, z) => new Vector3(x, y, z);

// ---------------------------------------------------------------- 1. capture
const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-rag10`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 640, height: 360 },
  args: ['--no-sandbox', '--no-first-run', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined, { timeout: 300000, polling: 300 });
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
  undefined, { timeout: 60000, polling: 200 });
await page.waitForTimeout(1200);
await page.evaluate(() => {
  window.__laas.onTimePacket = () => {};
  window.terrafront.topDown.enabled = false;
  document.getElementById('overlay').style.display = 'none';
});

const shot = await page.evaluate(async ({ kind, clip }) => {
  const f = window.__tf.ragdolls.field;
  const cam = window.__tf.camera;
  const e = cam.matrixWorld.elements;
  const dir = { x: -e[8], z: -e[10] };
  const len = Math.hypot(dir.x, dir.z) || 1;
  const x = cam.position.x + (dir.x / len) * 6;
  const z = cam.position.z + (dir.z / len) * 6;
  const y = f.terrainY(x, z);
  const yaw = Math.atan2(-(dir.x / len), -(dir.z / len));
  f.spawn(90060, kind, x, y, z, yaw, 1, clip);
  const c = f.corpses.find((q) => q.mobId === 90060);
  if (!c || !c.bones.length) return { ok: false };
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  return {
    ok: true,
    bones: c.bones.map((b) => ({ name: b.name, m: Array.from(b.matrixWorld.elements) })),
    origin: { x, y, z }, yaw,
    dir: { x: dir.x / len, z: dir.z / len },
    bodyCount: c.bodies.length,
  };
}, { kind: KIND, clip: CLIP });
await ctx.close();
if (!shot?.ok) { console.error('[capture] FAILED', shot); process.exit(1); }
console.log('[capture]', JSON.stringify({
  bones: shot.bones.length, bodies: shot.bodyCount, kind: KIND, clip: CLIP,
  dir: shot.dir, names: shot.bones.slice(0, 24).map((b) => b.name),
}));

// ---------------------------------------------------------------- 2. topology
const byName = new Map();
for (const b of shot.bones) byName.set(canon(b.name), b);
const find = (...names) => {
  for (const n of names) {
    const c = canon(n);
    const b = byName.get(c) ?? byName.get(`${c}armature`) ?? byName.get(`${c}_armature`);
    if (b) return b;
  }
  return null;
};
const poseOf = (b) => {
  const m = new Matrix4().fromArray(b.m);
  const p = new Vector3(); const q = new Quaternion(); const s = new Vector3();
  m.decompose(p, q, s);
  return { p, q };
};

const head = find('mixamorigHead', 'Head');
const pelvis = find('mixamorigHips', 'pelvis');
const spine2 = find('mixamorigSpine2', 'spine_03');
const neck = find('mixamorigNeck', 'neck_01');
const armL = find('mixamorigLeftArm', 'upperarm_l');
const foreL = find('mixamorigLeftForeArm', 'lowerarm_l');
const handL = find('mixamorigLeftHand', 'hand_l');
const armR = find('mixamorigRightArm', 'upperarm_r');
const foreR = find('mixamorigRightForeArm', 'lowerarm_r');
const handR = find('mixamorigRightHand', 'hand_r');
const thighL = find('mixamorigLeftUpLeg', 'thigh_l');
const calfL = find('mixamorigLeftLeg', 'calf_l');
const footL = find('mixamorigLeftFoot', 'foot_l');
const thighR = find('mixamorigRightUpLeg', 'thigh_r');
const calfR = find('mixamorigRightLeg', 'calf_r');
const footR = find('mixamorigRightFoot', 'foot_r');
const need = { head, pelvis, spine2, neck, armL, foreL, handL, armR, foreR, handR,
  thighL, calfL, footL, thighR, calfR, footR };
const missing = Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) { console.error('[topology] missing bones:', missing.join(',')); process.exit(1); }

const Y = V(0, 1, 0);
/** One cuboid segment: proximal bone -> distal bone. `r` is its half-width. */
const segment = (prox, dist, r, parent = -1) => {
  const a = poseOf(prox).p; const b = poseOf(dist).p;
  const dir = b.clone().sub(a);
  const len = Math.max(0.08, dir.length());
  dir.normalize();
  const q = new Quaternion().setFromUnitVectors(Y, dir);
  return {
    r, half: len * GAP, // reference subtracts stiffness gap from the bone length
    p: a.clone().add(b).multiplyScalar(0.5), q, prox: a, parent,
  };
};
const segs = [
  segment(pelvis, spine2, 0.15, -1),                       // 0 torso
  { ...(() => {
      const h = poseOf(head);
      return { r: 0.11, half: 0.11, p: h.p.clone().add(Y.clone().applyQuaternion(h.q).multiplyScalar(0.08)),
        q: h.q, prox: h.p };
    })(), parent: 0 },                                      // 1 head
  segment(armL, foreL, 0.065, 0),                          // 2 upper arm L
  segment(foreL, handL, 0.05, 2),                          // 3 forearm L
  segment(armR, foreR, 0.065, 0),                          // 4 upper arm R
  segment(foreR, handR, 0.05, 4),                          // 5 forearm R
  segment(thighL, calfL, 0.095, 0),                        // 6 thigh L
  segment(calfL, footL, 0.075, 6),                         // 7 shin L
  segment(thighR, calfR, 0.095, 0),                        // 8 thigh R
  segment(calfR, footR, 0.075, 8),                         // 9 shin R
];
const volume = segs.reduce((s, g) => s + 8 * g.r * g.r * g.half, 0);
const density = MASS / volume;

// ---------------------------------------------------------------- 3. simulate
async function run({ label, impulse, tilt }) {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: GRAVITY, z: 0 });
  world.integrationParameters.numSolverIterations = 8;
  // Flat ground at the death spot; the real terrain patch is ~7 m and flat
  // enough for this feasibility question.
  const ground = world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.1, 0));
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(10, 0.1, 10).setCollisionGroups(0x00020001), ground);

  const pivot = segs[0].p.clone();
  const rad = (tilt * Math.PI) / 180;
  const tiltQ = new Quaternion().setFromAxisAngle(V(1, 0, 0), rad);
  const bodies = [];
  for (const g of segs) {
    const p = g.p.clone().sub(pivot).applyQuaternion(tiltQ).add(pivot).add(V(0, LIFT, 0));
    const q = tiltQ.clone().multiply(g.q);
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(p.x, p.y, p.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.6).setAngularDamping(2.2));
    const cd = RAPIER.ColliderDesc.cuboid(g.r, g.half, g.r)
      .setDensity(density).setCollisionGroups(SELF ? 0x00010003 : 0x00010002);
    if (FRICTION >= 0) cd.setFriction(FRICTION);
    world.createCollider(cd, rb);
    bodies.push(rb);
  }
  // 9 spherical joints, anchored at each child's proximal end.
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i];
    if (g.parent < 0) continue;
    const par = segs[g.parent];
    const inParent = g.prox.clone().sub(par.p).applyQuaternion(par.q.clone().invert());
    const jd = RAPIER.JointData.spherical(
      { x: inParent.x, y: inParent.y, z: inParent.z },
      { x: 0, y: -g.half, z: 0 });
    world.createImpulseJoint(jd, bodies[g.parent], bodies[i], true);
  }
  if (impulse > 0) {
    const p = bodies[0].translation();
    bodies[0].applyImpulseAtPoint(
      { x: shot.dir.x * impulse, y: impulse * 0.25, z: shot.dir.z * impulse },
      { x: p.x, y: p.y + 0.4, z: p.z }, true);
  }
  if (SPIN > 0) {
    // The reference's 10 m fall randomises orientation. A deterministic stand-in
    // is one shared angular velocity about the axis perpendicular to the shot:
    // every body gets the SAME value, so the joints never see two motions.
    const axis = V(shot.dir.z, 0, -shot.dir.x).normalize().multiplyScalar(SPIN);
    for (const b of bodies) b.setAngvel({ x: axis.x, y: axis.y, z: axis.z }, true);
  }
  const rows = [];
  const frames = Math.round(SECONDS * 60);
  for (let f = 0; f < frames; f++) {
    world.timestep = 1 / 60;
    world.step();
    if (f % 6) continue;
    let span = 0; let maxV = 0; let maxW = 0; let minY = Infinity; let maxY = -Infinity;
    const ps = bodies.map((b) => b.translation());
    for (let i = 0; i < ps.length; i++) {
      minY = Math.min(minY, ps[i].y); maxY = Math.max(maxY, ps[i].y);
      for (let j = i + 1; j < ps.length; j++) {
        span = Math.max(span, Math.hypot(ps[i].x - ps[j].x, ps[i].y - ps[j].y, ps[i].z - ps[j].z));
      }
      const v = bodies[i].linvel(); const w = bodies[i].angvel();
      maxV = Math.max(maxV, Math.hypot(v.x, v.y, v.z));
      maxW = Math.max(maxW, Math.hypot(w.x, w.y, w.z));
    }
    const q = bodies[0].rotation();
    const upQ = new Quaternion(q.x, q.y, q.z, q.w);
    const up = Y.clone().applyQuaternion(upQ).y;
    const pv = bodies[0].linvel();
    rows.push({ t: +((f + 1) / 60).toFixed(2), up: +up.toFixed(2), span: +span.toFixed(2),
      minY: +minY.toFixed(2), maxY: +maxY.toFixed(2), pvy: +pv.y.toFixed(2),
      maxV: +maxV.toFixed(2), maxW: +maxW.toFixed(2) });
  }
  world.free();
  const last = rows[rows.length - 1];
  const fall = rows.find((r) => r.t >= 0.15);
  return { label, impulse, tilt, last, rows, fallPvy: fall?.pvy ?? null,
    toppled: last.up < 0.4 && last.span > 1.0 && last.maxV < 0.5 && last.maxW < 16 };
}

const configs = (process.env.CONFIGS ? JSON.parse(process.env.CONFIGS)
  : [
    { label: 'control', impulse: 0, tilt: 0 },
    { label: 'imp120', impulse: 120, tilt: 0 },
    { label: 'imp240', impulse: 240, tilt: 0 },
    { label: 'tilt25', impulse: 0, tilt: 25 },
    { label: 'imp120+tilt15', impulse: 120, tilt: 15 },
  ]);
console.log('  label            imp tilt | end.up end.span end.maxV end.maxW | fallPvy verdict');
let first = null;
for (const cfg of configs) {
  const r = await run(cfg);
  if (!first) first = r;
  console.log(`${r.label.padEnd(16)} ${String(r.impulse).padStart(3)} ${String(r.tilt).padStart(4)} | `
    + `${String(r.last.up).padStart(7)} ${String(r.last.span).padStart(9)} `
    + `${String(r.last.maxV).padStart(9)} ${String(r.last.maxW).padStart(9)} | `
    + `${String(r.fallPvy).padStart(7)} ${r.toppled ? 'TOPPLED' : 'tripod/other'}`);
}
console.log('[density]', +density.toFixed(1), 'kg/m3',
  '[segments]', segs.map((g) => +g.half.toFixed(2)).join(','),
  '[selfCollision]', SELF ? 'on' : 'off', '[lift]', LIFT, '[gap]', GAP, '[friction]', FRICTION);
if (DETAIL && first) {
  console.log('  t    up  span  minY  maxY   pvy  maxV  maxW');
  for (const r of first.rows) {
    console.log(`${String(r.t).padStart(5)} ${String(r.up).padStart(5)} ${String(r.span).padStart(5)} `
      + `${String(r.minY).padStart(5)} ${String(r.maxY).padStart(5)} ${String(r.pvy).padStart(5)} `
      + `${String(r.maxV).padStart(5)} ${String(r.maxW).padStart(5)}`);
  }
}
