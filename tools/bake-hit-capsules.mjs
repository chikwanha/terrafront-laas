/**
 * P385 — hit capsules: ONE CAPSULE PER BONE, posed by the bone itself.
 *
 * This is the standard construction, copied rather than invented:
 *   - Valve (CS:GO / HL2 StudioMdl): a hitbox is `{bone, bbox, radius}` stored
 *     in BONE space; the world box is the bone's animated matrix applied to it.
 *   - Unreal (PhysicsAsset): one capsule/box per bone of the physics body.
 * Both rely on the same two facts: (a) the skin is driven by the bone
 * matrices, so a shape rigidly attached to a bone cannot drift from the drawn
 * limb; (b) the hit test is a capsule sweep — distance between the ray segment
 * and the capsule's AXIS segment, compared with the radius.
 *
 * What P381-P384 did wrong, in one line each:
 *   P381  moved a centre.                            (no rotation)
 *   P382  attached to hand-picked bones, some of which deform nothing.
 *   P383  moved the geometry's centre.               (still no rotation)
 *   P384  fitted a Kabsch rotation + clamped scale per TIER (6 coarse regions).
 *         Measuring a rotation per coarse region is a workaround: the region
 *         spans two joints, so one rigid transform cannot describe an elbow.
 *         It also forced a canonical frame + per-axis division in the solver,
 *         i.e. an ellipsoid pretending to be a capsule.
 *
 * Per BONE there is no such compromise: the joint is the capsule's endpoint,
 * so a bent elbow is two capsules with a shared endpoint, and the radius is a
 * single scalar — a real capsule, which is what every shipped shooter uses.
 *
 * File (HBC6):
 *   'HBC6' | u16 fps | u16 variants | u16 clips | u16 caps
 *   per variant:
 *     u16 capCount, then capCount * 7 f32  [ax,ay,az, bx,by,bz, r]  (idle f0)
 *     per clip: f32 ground | u16 frameCount | u8 oneShot | u8 reserved
 *               then frameCount * capCount * 6 f32 [ax..bz]
 *
 * P390: `clips` is the WHOLE motion pool (`MOTION_KEYS`), in pool order, for
 * every variant. A mob picks a different idle / attack / death by id, so the
 * authority needs every clip baked, not four role slots — and the index it
 * indexes with is the pool index the client puts in `zAnim.x`.
 *
 * Output: public/data/hitcaps.bin
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Matrix4, Vector3 } from 'three/webgpu';
import {
  ENEMY_BODIES, ENEMY_HIT_CAPSULE_SPEC,
} from '../src/shared/enemies.js';
import { MOTIONS, MOTION_KEYS, MOTION_INDEX, SLOT_CLIPS } from '../src/shared/motions.js';
import {
  framePose, linkRig, loadMotionRigs, makeSampler, makeTarget, measureGroundSpeed,
} from '../src/shared/zombiePose.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'data', 'hitcaps.bin');
const FPS = 15;

/** Bodies, in kind order. `rig` picks the bone-name map used by both the
 *  retarget and `ENEMY_HIT_CAPSULE_SPEC`. */
const VARIANTS = ENEMY_BODIES.map((b, i) => ({
  file: ['body_man.glb', 'body_woman_1.glb', 'body_woman_2.glb'][i],
  rig: ['man', 'woman', 'woman'][i],
  target: b.bindHeight,
  label: b.label,
  kind: i,
}));

function strip(buf) {
  const dv = new DataView(buf);
  const jl = dv.getUint32(12, true);
  const j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
  delete j.images; delete j.textures; delete j.samplers;
  for (const m of j.materials ?? []) {
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  let s = JSON.stringify(j);
  while (s.length % 4) s += ' ';
  const bytes = new TextEncoder().encode(s);
  const rest = new Uint8Array(buf, 20 + jl);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length);
  const o = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0);
  o.setUint32(8, out.length, true);
  o.setUint32(12, bytes.length, true);
  o.setUint32(16, 0x4e4f534a, true);
  out.set(bytes, 20);
  out.set(rest, 20 + bytes.length);
  return out.buffer;
}

const load = (f) => new Promise((res, rej) =>
  new GLTFLoader().parse(strip(readFileSync(f).buffer.slice(0)), '', res, rej));

function freeze(src, name) {
  const tracks = src.tracks.map((tr) => {
    const c = tr.clone();
    const size = tr.getValueSize();
    const vals = new Float32Array(size * 2);
    vals.set(tr.values.subarray(0, size), 0);
    vals.set(tr.values.subarray(0, size), size);
    c.values = vals;
    c.times = new Float32Array([0, 1 / FPS]);
    return c;
  });
  return new AnimationClip(name, 1 / FPS, tracks);
}

/** Full 4-influence skinning — matches the vertex shader exactly (P362). */
function skinPoint(mats, p, si, sw, i, v) {
  const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
  const w = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
  const j = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
  v.set(0, 0, 0);
  for (let k = 0; k < 4; k++) {
    if (w[k] <= 0.0001) continue;
    const e = mats[j[k]].elements;
    v.x += (e[0] * px + e[4] * py + e[8] * pz + e[12]) * w[k];
    v.y += (e[1] * px + e[5] * py + e[9] * pz + e[13]) * w[k];
    v.z += (e[2] * px + e[6] * py + e[10] * pz + e[14]) * w[k];
  }
  return v;
}

function mergeParts(scene, rootInv) {
  const out = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const g = o.geometry.clone();
    const w = o.matrixWorld.clone();
    const p = new Vector3(), q = o.quaternion.clone(), s = new Vector3();
    w.decompose(p, q, s);
    const noScale = new Matrix4().compose(p, q, new Vector3(1, 1, 1));
    g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, noScale));
    out.push(g);
  });
  return out;
}

function skeletonOf(scene) {
  let mesh = null;
  scene.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  if (!mesh) throw new Error('no skinned mesh');
  return mesh.skeleton.bones;
}

/**
 * Radius quantile. This single number is the whole trade-off: too low leaves
 * skin outside the box (a limb you can see but cannot hit), too high makes the
 * box fatter than the limb (a phantom hit beside it). Measured with
 * tools/probe-hit-capsules.mjs at 0.90 / 0.93 / 0.95 / 0.97, not guessed.
 */
const RQ = Number(process.env.RQ ?? 0.95);
/**
 * Radius statistic. `q` takes the RQ-th percentile of the distances from the
 * bone's skin to the capsule axis; `med` takes the MEDIAN times a margin. The
 * median is the honest "half width of the limb" (a limb's surface samples all
 * sit at ~r), while a percentile chases whatever outlier the bone happens to
 * drag — the man's `Head` bone also owns the hood and collar, which turned a
 * 0.11 m skull into a 0.21 m ball.
 */
const RSTAT = process.env.RSTAT ?? 'q';
const radiusOf = (arr, q) => (RSTAT === 'med'
  ? quantile(arr, 0.5) * Number(process.env.RMED ?? 1.25)
  : quantile(arr, q));
const quantile = (arr, q) => {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  const i = Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * q)));
  return a[i];
};

/** Exact name, else the `name + '_suffix'` form both rigs use
 *  (`mixamorigSpine_Armature`), never a loose substring: `Spine` is a prefix of
 *  `Spine1` and a substring match would silently bind the wrong joint. */
function boneByName(bones, pattern) {
  for (const b of bones) if (b.name === pattern) return b;
  for (const b of bones) if (b.name.startsWith(`${pattern}_`)) return b;
  return null;
}

async function bakeVariant(cfg, motions) {
  const model = await load(join(ROOT, 'public', 'models', 'zombie', cfg.file));

  // P389: the body carries no clips. Every pose comes from the shared motion
  // library through the same retarget the client bakes with — that is the only
  // way the authority's capsules can sit on the frame the GPU is drawing.
  const bones = skeletonOf(model.scene);
  model.scene.updateMatrixWorld(true);
  const rootInv = model.scene.matrixWorld.clone().invert();
  const parts = mergeParts(model.scene, rootInv);
  const target = makeTarget(model.scene, rootInv, bones, { rig: cfg.rig, height: cfg.target });

  // P390: bake the WHOLE pool onto this body, in pool order. Slot roles only
  // decide which clips a mob may pick and where the ground speed is measured —
  // the table itself is indexed by pool index, so `hitcaps.bin` and the client's
  // bone texture agree by construction.
  const clips = MOTION_KEYS.map((key) => {
    const src = motions.get(key);
    if (!src) throw new Error(`motion "${key}" was not loaded`);
    const links = linkRig(target, src, cfg.rig);
    const entry = { key, src, links, sampler: makeSampler(target, src, links), ground: 0 };
    // P404/P405: every locomotion slot carries a measured ground speed. The
    // `stride` clips used to be the sprint pool and their HBC6 row held 0,
    // which is why the authority clocked them at rate 1 while the body moved
    // 2.4 m/s — the skating this table exists to prevent.
    if (MOTIONS[key].slot === 'walk' || MOTIONS[key].slot === 'stride' || MOTIONS[key].slot === 'sprint') {
      entry.ground = measureGroundSpeed(src, target, links, entry.sampler).speed;
    }
    return entry;
  });

  const scratch = new Float32Array(bones.length * 16);
  const posed = bones.map(() => new Matrix4());
  /** Pose at `time` seconds of clip `slot`; returns skin matrices. */
  const poseAt = (slot, time) => {
    framePose(slot.src, target, slot.links, slot.sampler, time, scratch);
    for (let i = 0; i < bones.length; i++) posed[i].fromArray(scratch, i * 16);
    return posed;
  };

  const v = new Vector3();
  /**
   * Skinned vertices of one pose, plus which bone owns each one.
   *
   * P390: this has to be done PER IDLE, not once. A capsule radius is fitted
   * from "how far does the skin this bone owns sit from the joint-to-joint
   * axis", and that set changes with the pose — fitting on one idle produced a
   * 0.28 m upper-arm capsule on the man (vs 0.09 m on another idle), i.e. an arm
   * hitbox three times the width of the arm, which reads in game as a phantom
   * hit beside the torso. Because the pool now hands different mobs different
   * idles, one pose is no longer representative of what the player sees.
   */
  const collect = (mats, sampler) => {
    const vs = [];
    const touched = bones.map(() => []);
    let lY = Infinity; let hY = -Infinity;
    let lX = Infinity; let hX = -Infinity; let lZ = Infinity; let hZ = -Infinity;
    for (const g of parts) {
      const p = g.getAttribute('position');
      const si = g.getAttribute('skinIndex'); const sw = g.getAttribute('skinWeight');
      for (let i = 0; i < p.count; i++) {
        skinPoint(mats, p, si, sw, i, v);
        lY = Math.min(lY, v.y); hY = Math.max(hY, v.y);
        lX = Math.min(lX, v.x); hX = Math.max(hX, v.x);
        lZ = Math.min(lZ, v.z); hZ = Math.max(hZ, v.z);
        const k = vs.length;
        vs.push({ p, si, sw, i, x: v.x, y: v.y, z: v.z, dx: 0, dy: 0, dz: 0 });
        for (let n = 0; n < 4; n++) {
          const w = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)][n];
          const bi = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)][n];
          if (w >= 0.5 && bones[bi]) touched[bi].push(k);
        }
      }
    }
    // The joints of THIS pose, not the last one evaluated: each idle is fitted
    // against its own axis (see the radius loop) and the FK result is a shared,
    // mutable buffer, so it has to be copied out here.
    return { verts: vs, boneTouched: touched, pos: sampler.pos.map((q) => q.clone()),
      loX: lX, hiX: hX, loY: lY, hiY: hY, loZ: lZ, hiZ: hZ };
  };

  // P390: the capsule RADII are fitted in the BIND pose (T-pose), which is what
  // shipped hitboxes are defined in (Valve's `{bone, bbox, radius}`, UE's
  // PhysicsAsset) — and, decisively here, it is the one pose that belongs to the
  // SKELETON rather than to a clip. Fitting on an idle was tried twice and both
  // were wrong: on one idle the man's upper arm came out 0.28 m, and fitting
  // each idle separately and taking the median gave 0.23 m, because the two
  // scratch idles raise the arm and stretch the armpit skin. A limb's width does
  // not change when the zombie scratches its head.
  //
  // uScale/uOffset stay in the RENDER pose (pool-head idle frame 0) because they
  // must match the client's shader, which draws that pose by default.
  const bindMats = bones.map(() => new Matrix4());
  const bindFit = collect(bindMats, { pos: target.bindPos });
  const renderFit = collect(poseAt(clips[SLOT_CLIPS.idle[0]], 0),
    clips[SLOT_CLIPS.idle[0]].sampler);
  const verts = bindFit.verts;
  const boneTouched = bindFit.boneTouched;
  const { loX, hiX, loY, hiY, loZ, hiZ } = renderFit;
  /** Joint position in BIND space — the space the capsules are authored in. */
  const bonePos = (index, out) => out.copy(bindFit.pos[index]);

  // P386: the DENOMINATOR is the BIND bbox, exactly as enemyFleet computes it.
  // Dividing by the idle frame (what P378 did) made "target height" mean the
  // crouched height, so the drawn T-pose was 1.3x the target.
  let bindLoY = Infinity, bindHiY = -Infinity;
  for (const g of parts) {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y < bindLoY) bindLoY = y;
      if (y > bindHiY) bindHiY = y;
    }
  }
  const uScale = cfg.target / Math.max(1e-3, bindHiY - bindLoY);
  // Must equal enemyFleet's `nOffset`, horizontal centring included.
  const off = new Vector3(
    -(loX + hiX) * 0.5 * uScale,
    -loY * uScale,
    -(loZ + hiZ) * 0.5 * uScale,
  );
  const toDraw = (p) => new Vector3(p.x * uScale + off.x, p.y * uScale + off.y, p.z * uScale + off.z);

  // Drawn positions for every fit pose — the radius of each capsule is fitted in
  // the same (scaled, offset) space the shader draws in.
  for (const vv of verts) {
    vv.dx = vv.x * uScale + off.x;
    vv.dy = vv.y * uScale + off.y;
    vv.dz = vv.z * uScale + off.z;
  }

  // Resolve every capsule slot onto this rig.
  const specs = ENEMY_HIT_CAPSULE_SPEC;
  const boneA = [], boneB = [];
  const staticCaps = [];
  const tmp = new Vector3();
  const sid = new Matrix4();
  for (const s of specs) {
    const names = s[cfg.rig];
    const a = boneByName(bones, names[0]);
    if (!a) throw new Error(`${cfg.label}: no bone "${names[0]}" for capsule ${s.id}`);
    boneA.push(bones.indexOf(a));
    const b = names[1] ? boneByName(bones, names[1]) : null;
    if (names[1] && !b) throw new Error(`${cfg.label}: no bone "${names[1]}" for capsule ${s.id}`);
    boneB.push(b ? bones.indexOf(b) : -1);

    // Static reference (idle f0): the two joints of the capsule.
    bonePos(bones.indexOf(a), tmp);
    const A = toDraw(tmp);
    let B = A.clone();
    if (b) { bonePos(bones.indexOf(b), tmp); B = toDraw(tmp); }

    // A sphere capsule (head, hands): the joint is not the centre, so the ball
    // is placed on the centroid of the skin this bone deforms and its radius is
    // the 3-D spread of that skin. For a head the upper half only — the man's
    // Head bone also drags the collar, and a centroid over that made a ball
    // wider than his skull, i.e. a collar shot read as a headshot.
    let sphere = null;
    if ((s.kind ?? 'seg') === 'sphere') {
      const ai = bones.indexOf(a);
      const idx = boneTouched[ai] ?? [];
      let set = idx;
      if (s.head && idx.length >= 16) {
        // Skull only: everything within 0.32 m of the highest point this bone
        // touches. A median-Y cut still kept the collar (the man's Head bone
        // owns 690 vertices including the hood), so the ball was both wider
        // and lower than his skull — a collar shot read as a headshot.
        let top = -Infinity;
        for (const k of idx) top = Math.max(top, verts[k].dy);
        const up = idx.filter((k) => verts[k].dy >= top - 0.32);
        if (up.length >= 8) set = up;
      }
      if (set.length >= 8) {
        let cx = 0, cy = 0, cz = 0;
        for (const k of set) { cx += verts[k].dx; cy += verts[k].dy; cz += verts[k].dz; }
        cx /= set.length; cy /= set.length; cz /= set.length;
        // A head is a BALL on the skull centroid. A vertical capsule looked
        // tighter on paper but measured 30 points worse: the skull set is
        // already the top 0.32 m of what the head bone owns, and a ball around
        // its centroid is what encloses it (a thin cylinder runs through it).
        const d = set.map((k) => Math.hypot(verts[k].dx - cx, verts[k].dy - cy, verts[k].dz - cz));
        const r = Math.max(radiusOf(d, RQ), 0.04);
        A.set(cx, cy, cz);
        B.copy(A);
        sphere = { r, centre: A.clone(), n: set.length };
      }
    }

    // A foot capsule stops at the toe JOINT, but the shoe/toe geometry runs past
    // it. Extend the tip to where the toe bone's skin actually ends, otherwise
    // the front of every foot is permanently outside its own hitbox. The same
    // applies to a hand (wrist -> middle finger): the fingertip lives beyond
    // the distal joint, so a claw would stick out of its own hitbox.
    if ((s.foot || s.hand) && b) {
      const ab = B.clone().sub(A);
      const L = ab.length();
      if (L > 1e-4) {
        const dir = ab.clone().multiplyScalar(1 / L);
        // Only the TOE bone's own vertices say where the shoe ends; mixing in
        // the ankle's vertices (many times more of them) left the 98th
        // percentile at ~1.0 and the front of the foot uncovered.
        const toeBi = bones.indexOf(b);
        const proj = [];
        for (const k of boneTouched[toeBi] ?? []) {
          const vv = verts[k];
          const t = (vv.dx - A.x) * dir.x + (vv.dy - A.y) * dir.y + (vv.dz - A.z) * dir.z;
          proj.push(t / L);
        }
        const tip = proj.length >= 8 ? Math.min(1.8, Math.max(1, quantile(proj, 0.97))) : 1.4;
        B.copy(A).add(dir.multiplyScalar(L * tip));
      }
    }
    const caps_ = { id: s.id, A: A.clone(), B: B.clone(), r: 0.06, used: 0, kind: s.kind ?? 'seg', ver: [] };
    staticCaps.push(caps_);
    if (sphere) {
      // Bone-local anchor: the per-frame pose matrix carries it, so the ball
      // rotates with the skull instead of being recomputed per frame.
      // Capsule centres are stored in BIND space, so the bone-local anchor is
      // just the bind-space point (the bind matrix is identity here).
      const inv = new Matrix4();
      const raw = new Vector3(
        (sphere.centre.x - off.x) / uScale,
        (sphere.centre.y - off.y) / uScale,
        (sphere.centre.z - off.z) / uScale,
      );
      caps_.local = raw.applyMatrix4(inv);
      caps_.sphereR = sphere.r;
      caps_.used = sphere.n;
    }
  }

  // Radius per capsule. 0.93 of the spread (not 1.0): a hitbox that pokes out
  // of the skin reads as a phantom hit, and the last 7 % of a limb's radius is
  // sleeve/hair fringe. A capsule whose bone deforms too little skin to
  // measure (the man's `Spine` owns 9 vertices) borrows from its neighbours in
  // the chain instead of guessing a number.
  // Radii are fitted once, in the bind pose (see `bindFit`). The two variants
  // that were tried and rejected are documented there.
  for (let i = 0; i < staticCaps.length; i++) {
    const c = staticCaps[i];
    if (c.kind === 'sphere') { c.r = Math.min(Math.max(c.sphereR ?? 0.06, 0.04), 0.30); continue; }
    // RQ is the whole trade-off in one number: too low leaves skin outside the
    // box (a visible limb you cannot hit), too high makes the box fatter than
    // the limb (a phantom hit beside it). Measured, not guessed — see
    // tools/probe-hit-capsules.mjs.
    const A2 = c.A;
    const B2 = c.B;
    const ab = B2.clone().sub(A2);
    const len2 = ab.lengthSq();
    const dist = [];
    for (const bi of [boneA[i], boneB[i]]) {
      if (bi < 0) continue;
      for (const k of boneTouched[bi] ?? []) {
        const vv = verts[k];
        const rx = vv.dx - A2.x, ry = vv.dy - A2.y, rz = vv.dz - A2.z;
        const t = len2 > 1e-9 ? (rx * ab.x + ry * ab.y + rz * ab.z) / len2 : 0;
        if (t < -0.1 || t > 1.1) continue;
        dist.push(Math.hypot(rx - ab.x * t, ry - ab.y * t, rz - ab.z * t));
      }
    }
    c.used = dist.length;
    c.ver = dist;
    c.r = dist.length >= 24 ? radiusOf(dist, RQ) : 0;
  }
  for (let i = 0; i < staticCaps.length; i++) {
    const c = staticCaps[i];
    if (c.r > 0.02) { c.r = Math.min(Math.max(c.r, 0.035), 0.30); continue; }
    const prev = staticCaps[i - 1];
    const next = staticCaps[i + 1];
    const nb = Math.max(prev?.kind === 'seg' ? (prev.r > 0.02 ? prev.r : 0) : 0,
      next?.kind === 'seg' ? (next.r > 0.02 ? next.r : 0) : 0);
    c.r = nb > 0.02 ? nb * 0.95 : specs[i].fallbackR;
    c.r = Math.min(Math.max(c.r, 0.035), 0.30);
    c.borrowed = true;
  }
  for (const c of staticCaps) {
    const A2 = c.A;
    const B2 = c.B;
    console.log(`  ${(c.id ?? '').padEnd(11)} ${c.kind} A=(${A2.x.toFixed(2)},${A2.y.toFixed(2)},${A2.z.toFixed(2)}) ` +
      `B=(${B2.x.toFixed(2)},${B2.y.toFixed(2)},${B2.z.toFixed(2)}) r=${c.r.toFixed(3)} ` +
      `verts=${c.used}${c.borrowed ? ' (borrowed)' : ''}${c.capped ? ' [capped]' : ''}`);
  }

  const caps = specs.length;
  const frames = [];
  const clipMeta = [];
  const pa = new Vector3(), pb = new Vector3();
  for (let ci = 0; ci < clips.length; ci++) {
    const s = clips[ci];
    const count = Math.ceil(s.src.duration * FPS) + 1;
    const out = new Float32Array(count * caps * 6);
    for (let f = 0; f < count; f++) {
      const mats = poseAt(s, f / FPS);
      for (let i = 0; i < caps; i++) {
        const sc = staticCaps[i];
        if (sc.kind === 'sphere') {
          // Skin matrix of the bone applied to the stored bone-local centre.
          const m = mats[boneA[i]];
          const l = sc.local;
          pa.set(
            m.elements[0] * l.x + m.elements[4] * l.y + m.elements[8] * l.z + m.elements[12],
            m.elements[1] * l.x + m.elements[5] * l.y + m.elements[9] * l.z + m.elements[13],
            m.elements[2] * l.x + m.elements[6] * l.y + m.elements[10] * l.z + m.elements[14],
          );
          pa.multiplyScalar(uScale).add(off);
          pb.copy(pa);
        } else {
          // Joint positions come from the retarget's FK pass, not from the
          // node graph: the body's nodes are never animated any more.
          bonePos(boneA[i], pa);
          pa.multiplyScalar(uScale).add(off);
          bonePos(boneB[i], pb);
          pb.multiplyScalar(uScale).add(off);
        }
        const o = (f * caps + i) * 6;
        out[o] = pa.x; out[o + 1] = pa.y; out[o + 2] = pa.z;
        out[o + 3] = pb.x; out[o + 4] = pb.y; out[o + 5] = pb.z;
      }
    }
    frames.push(out);
    clipMeta.push({ count, ground: s.ground, oneShot: !MOTIONS[s.key].loop });
    console.log(`  ${String(MOTION_INDEX[s.key]).padStart(2)} ${(MOTIONS[s.key].slot ?? '-').padEnd(7)} `
      + `${s.key.padEnd(9)} ${count} frames ${MOTIONS[s.key].loop ? 'loop' : 'once'}`
      + (s.ground > 0 ? ` ground=${s.ground.toFixed(3)}` : ''));
  }

  // Coverage check: how much of the drawn skin actually lies inside SOME
  // capsule. This is the number that says whether the boxes hug the body.
  let inside = 0;
  for (const vv of verts) {
    let best = Infinity;
    for (const sc of staticCaps) {
      const ab = sc.B.clone().sub(sc.A);
      const rel = new Vector3(vv.dx - sc.A.x, vv.dy - sc.A.y, vv.dz - sc.A.z);
      const l2 = ab.lengthSq();
      const t = l2 > 1e-9 ? Math.min(1, Math.max(0, rel.dot(ab) / l2)) : 0;
      const px = rel.x - ab.x * t, py = rel.y - ab.y * t, pz = rel.z - ab.z * t;
      const dd = Math.hypot(px, py, pz) - sc.r;
      if (dd < best) best = dd;
      if (best <= 0) break;
    }
    if (best <= 0) inside++;
  }
  console.log(`  ${cfg.label}: uScale=${uScale.toFixed(6)} verts=${verts.length} ` +
    `skin-inside-any-capsule=${(100 * inside / verts.length).toFixed(1)}%`);
  return { staticCaps, frames, clipMeta, caps, uScale };
}

const motions = await loadMotionRigs((url) => load(join(ROOT, 'public', url.replace(/^\//, ''))));
const tables = [];
for (const cfg of VARIANTS) tables.push(await bakeVariant(cfg, motions));

const bytes = [];
const u16 = (n) => { bytes.push(n & 255, (n >> 8) & 255); };
const f32 = (n) => {
  const b = new ArrayBuffer(4);
  new DataView(b).setFloat32(0, n, true);
  bytes.push(...new Uint8Array(b));
};
for (const ch of 'HBC6') bytes.push(ch.charCodeAt(0));
u16(FPS); u16(VARIANTS.length); u16(MOTION_KEYS.length); u16(ENEMY_HIT_CAPSULE_SPEC.length);
for (const t of tables) {
  u16(t.caps);
  for (const c of t.staticCaps) {
    f32(c.A.x); f32(c.A.y); f32(c.A.z); f32(c.B.x); f32(c.B.y); f32(c.B.z); f32(c.r);
  }
  for (let ci = 0; ci < t.frames.length; ci++) {
    const frame = t.frames[ci];
    const meta = t.clipMeta[ci];
    f32(meta.ground);
    u16(meta.count);
    bytes.push(meta.oneShot ? 1 : 0, 0);
    for (let i = 0; i < frame.length; i++) f32(frame[i]);
  }
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, new Uint8Array(bytes));
console.log(`wrote ${OUT} (${bytes.length} bytes)`);
