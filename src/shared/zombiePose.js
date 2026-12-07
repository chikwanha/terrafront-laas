/**
 * P389 — shared motion library: one set of animation GLBs, any body rig.
 *
 * Owner: "我把丧尸模型和动画分开了，现在各个动画都可以通用到不同丧尸上".
 *
 * The motion files are authored on a 71-bone UE-style rig (pelvis / spine_01 /
 * upperarm_l ...) standing 1.7324 m tall. The bodies are NOT all that rig: the
 * man is a 54-bone Mixamo rig with `mixamorig` names, the two women are the
 * UE-style rig at two very different file scales (0.688 m and 1.967 m tall).
 *
 * You cannot just play a motion clip on a foreign rig:
 *   - node-local rotation channels are expressed in the SOURCE's local frames.
 *     Mixamo and the UE rig roll their bones differently (measured 82-170° apart
 *     on the arm chain), so copying locals splays the body to a 3.37 m starfish
 *     (measured, `tools/retarget-test.mjs`).
 *   - the clips also animate bone TRANSLATIONS in source units, so a 0.688 m
 *     body driven directly by them is displaced by 2.5x its own scale.
 *
 * So every (body, clip) pair is resampled here through a rotation retarget:
 *
 *   Rd_b = rot3( M_pose_src(b) · M_bind_src(b)⁻¹ )     world delta, pure rotation
 *   p_b  = p_parent + Rd_parent · (p_bind_b − p_bind_parent)   FK joint positions
 *   skin = [Rd_b · R_bind_t(b) | p_b] · IBM_t(b)
 *
 * `Rd` is frame-agnostic (a world rotation is a world rotation), the FK step
 * keeps the target's own proportions and joint positions, and the skin matrix
 * is exactly what the vertex shader multiplies — the same expression
 * `enemyFleet` and `tools/bake-hit-capsules.mjs` already use, so the drawn body
 * and the hit capsules are the same pose by construction.
 *
 * The pelvis is the one bone that also carries the source's TRANSLATION delta
 * (scaled by the two rigs' height ratio): it is where a clip's vertical bob and
 * hip sway live, and a rotation-only retarget would turn a walk into a glide.
 *
 * This module is imported by the client AND by the offline capsule bake, so
 * there is exactly one retarget implementation.
 */
import { AnimationMixer, Matrix4, Vector3 } from 'three/webgpu';
import { MOTIONS, MOTION_KEYS, SLOT_CLIPS, motionKeyOf } from './motions.js';

/** Directory the motion GLBs are served from. */
export const MOTION_DIR = '/models/zombie/motions';

/**
 * P390: the library itself lives in `motions.js` (no three.js import), so the
 * authority can read the pool order without pulling a renderer into the server.
 * Re-exported here because every retarget caller already imports this module.
 */
export { MOTIONS, MOTION_KEYS, SLOT_CLIPS, motionKeyOf };

/** source bone name -> man rig bone name. Canonicalised on lookup, because
 *  GLTFLoader strips the ':' out of `mixamorig:Hips_Armature`. */
const MAN_BONES = {
  pelvis: 'mixamorigHips_Armature',
  spine_01: 'mixamorigSpine_Armature',
  spine_02: 'mixamorigSpine1_Armature',
  spine_03: 'mixamorigSpine2_Armature',
  neck_01: 'mixamorigNeck_Armature',
  Head: 'mixamorigHead_Armature',
  clavicle_l: 'mixamorigLeftShoulder_Armature',
  upperarm_l: 'mixamorigLeftArm_Armature',
  lowerarm_l: 'mixamorigLeftForeArm_Armature',
  hand_l: 'mixamorigLeftHand_Armature',
  clavicle_r: 'mixamorigRightShoulder_Armature',
  upperarm_r: 'mixamorigRightArm_Armature',
  lowerarm_r: 'mixamorigRightForeArm_Armature',
  hand_r: 'mixamorigRightHand_Armature',
  thigh_l: 'mixamorigLeftUpLeg_Armature',
  calf_l: 'mixamorigLeftLeg_Armature',
  foot_l: 'mixamorigLeftFoot_Armature',
  ball_l: 'mixamorigLeftToeBase_Armature',
  thigh_r: 'mixamorigRightUpLeg_Armature',
  calf_r: 'mixamorigRightLeg_Armature',
  foot_r: 'mixamorigRightFoot_Armature',
  ball_r: 'mixamorigRightToeBase_Armature',
  // Fingers. The source has 3 phalanges + a leaf; the man has exactly 3.
  thumb_01_l: 'mixamorigLeftHandThumb1_Armature',
  thumb_02_l: 'mixamorigLeftHandThumb2_Armature',
  thumb_03_l: 'mixamorigLeftHandThumb3_Armature',
  index_01_l: 'mixamorigLeftHandIndex1_Armature',
  index_02_l: 'mixamorigLeftHandIndex2_Armature',
  index_03_l: 'mixamorigLeftHandIndex3_Armature',
  middle_01_l: 'mixamorigLeftHandMiddle1_Armature',
  middle_02_l: 'mixamorigLeftHandMiddle2_Armature',
  middle_03_l: 'mixamorigLeftHandMiddle3_Armature',
  ring_01_l: 'mixamorigLeftHandRing1_Armature',
  ring_02_l: 'mixamorigLeftHandRing2_Armature',
  ring_03_l: 'mixamorigLeftHandRing3_Armature',
  pinky_01_l: 'mixamorigLeftHandPinky1_Armature',
  pinky_02_l: 'mixamorigLeftHandPinky2_Armature',
  pinky_03_l: 'mixamorigLeftHandPinky3_Armature',
  thumb_01_r: 'mixamorigRightHandThumb1_Armature',
  thumb_02_r: 'mixamorigRightHandThumb2_Armature',
  thumb_03_r: 'mixamorigRightHandThumb3_Armature',
  index_01_r: 'mixamorigRightHandIndex1_Armature',
  index_02_r: 'mixamorigRightHandIndex2_Armature',
  index_03_r: 'mixamorigRightHandIndex3_Armature',
  middle_01_r: 'mixamorigRightHandMiddle1_Armature',
  middle_02_r: 'mixamorigRightHandMiddle2_Armature',
  middle_03_r: 'mixamorigRightHandMiddle3_Armature',
  ring_01_r: 'mixamorigRightHandRing1_Armature',
  ring_02_r: 'mixamorigRightHandRing2_Armature',
  ring_03_r: 'mixamorigRightHandRing3_Armature',
  pinky_01_r: 'mixamorigRightHandPinky1_Armature',
  pinky_02_r: 'mixamorigRightHandPinky2_Armature',
  pinky_03_r: 'mixamorigRightHandPinky3_Armature',
};

export const canonBone = (name) => String(name).toLowerCase().replace(/[^a-z0-9_]/g, '');

/** The bone the pelvis translation delta is applied to, per rig family. */
const PELVIS = { man: 'mixamorigHips_Armature', woman: 'pelvis' };

// --- source rigs -----------------------------------------------------------

/**
 * Load every motion GLB once and evaluate each on ITS OWN rig.
 *
 * `fetchGltf` is `(url) => Promise<GLTF>` — the browser passes
 * `GLTFLoader.loadAsync`, the offline tools pass a filesystem reader, so this
 * module stays usable from both sides of the build.
 *
 * The clip is never applied to a body directly; it is only used to pose the
 * source skeleton, which is then sampled by `framePose`. That keeps the source
 * rig untouched by each body's proportions.
 */
export async function loadMotionRigs(fetchGltf, base = MOTION_DIR) {
  const entries = Object.entries(MOTIONS);
  const out = new Map();
  await Promise.all(entries.map(async ([key, def]) => {
    const gltf = await fetchGltf(`${base}/${def.file}`);
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);
    const bones = [];
    scene.traverse((o) => { if (o.isBone) bones.push(o); });
    // P390: `clip` may be omitted — these exports hold exactly one animation, and
    // naming it by hand is a typo waiting to happen (a wrong name silently falls
    // back to animations[0] today, which hides the mistake).
    const clip = def.clip
      ? gltf.animations.find((c) => c.name === def.clip)
      : gltf.animations[0];
    if (!clip) throw new Error(`motion ${def.file}: no animation named "${def.clip}"`);
    const bindWorld = bones.map((b) => b.matrixWorld.clone());
    const bindPos = bones.map((b) => new Vector3().setFromMatrixPosition(b.matrixWorld));
    let lo = Infinity; let hi = -Infinity;
    for (const p of bindPos) { lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); }
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(clip).play();
    out.set(key, {
      scene, bones, bindWorld, bindPos,
      clip, mixer,
      duration: clip.duration,
      loop: def.loop,
      height: Math.max(1e-3, hi - lo),
      byName: new Map(bones.map((b, i) => [canonBone(b.name), i])),
      pelvis: Math.max(0, bones.findIndex((b) => canonBone(b.name) === 'pelvis')),
    });
  }));
  return out;
}

// --- body rigs -------------------------------------------------------------

/**
 * Capture a body's bind pose in the space the fleet works in (`rootInv * bone`).
 * Call this on a freshly loaded body, before any clip touches it.
 */
export function makeTarget(scene, rootInv, boneList = null, opts = {}) {
  // `boneList` must be the SKELETON's bone array: `skinIndex` in the mesh
  // addresses THAT order, and traversal order is not guaranteed to match it.
  const bones = boneList ?? (() => {
    const out = [];
    scene.traverse((o) => { if (o.isBone) out.push(o); });
    return out;
  })();
  const bindWorld = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld));
  const bindPos = bindWorld.map((m) => new Vector3().setFromMatrixPosition(m));
  const ibm = bindWorld.map((m) => m.clone().invert());
  const parent = new Int32Array(bones.length).fill(-1);
  bones.forEach((b, i) => {
    let up = b.parent;
    while (up && !bones.includes(up)) up = up.parent;
    if (up) parent[i] = bones.indexOf(up);
  });
  // Parents first: joint positions are FK, so an order that never visits a child
  // before its parent makes the per-frame loop a single pass.
  const order = [];
  const seen = new Uint8Array(bones.length);
  const visit = (i) => {
    if (seen[i]) return;
    if (parent[i] >= 0) visit(parent[i]);
    seen[i] = 1;
    order.push(i);
  };
  bones.forEach((_, i) => visit(i));
  const byName = new Map(bones.map((b, i) => [canonBone(b.name), i]));
  return {
    bones, bindWorld, bindPos, ibm, parent,
    /** 'man' | 'woman' — which name map and which pelvis joint to use. */
    rig: opts.rig ?? 'woman',
    /** Bind-pose (T-pose) height in the SAME space as bindWorld, metres. */
    height: opts.height ?? Math.max(1e-3, bones.reduce((m, b, i) => Math.max(m, bindPos[i].y), 0)),
    order: Int32Array.from(order),
    byName,
    footL: byName.get('foot_l') ?? byName.get('mixamorigleftfoot_armature') ?? -1,
    footR: byName.get('foot_r') ?? byName.get('mixamorigrightfoot_armature') ?? -1,
    boneCount: bones.length,
  };
}

/**
 * Resolve `target bone -> source bone` once, for one (body, rig family) pair.
 * -1 means "this joint has no counterpart in the motion set"; it then holds its
 * bind pose, which is what fingers/IK helpers should do.
 */
export function linkRig(target, source, rig) {
  const links = new Int32Array(target.boneCount).fill(-1);
  for (let i = 0; i < target.boneCount; i++) {
    const tName = canonBone(target.bones[i].name);
    if (rig === 'man') {
      const known = Object.keys(MAN_BONES).find((k) => canonBone(MAN_BONES[k]) === tName);
      if (!known) continue;
      const s = source.byName.get(canonBone(known));
      links[i] = s === undefined ? -1 : s;
    } else {
      const s = source.byName.get(tName);
      links[i] = s === undefined ? -1 : s;
    }
  }
  return links;
}

/** Per-body cached scratch for `framePose`. */
export function makeSampler(target, source, links) {
  const n = target.boneCount;
  const rd = new Array(n);
  for (let i = 0; i < n; i++) rd[i] = new Matrix4();
  const pos = new Array(n);
  for (let i = 0; i < n; i++) pos[i] = new Vector3();
  const pelvisSrc = source.pelvis;
  return {
    rd, pos,
    // Ratio that turns a source translation (metres in the source's space) into
    // the target's own bind units: the same walk must bob the same FRACTION of
    // the body, not the same number of metres.
    transScale: target.height / source.height,
    pelvisSrc,
    // Target joint that receives the source's pelvis translation, per rig.
    pelvisTarget: target.byName.get(canonBone(PELVIS[target.rig])) ?? -1,
  };
}

/**
 * Evaluate one frame and write the skin matrices the vertex shader expects.
 *
 * `out` is a Float32Array of boneCount * 16, laid out per bone in
 * Matrix4.elements order (column-major). `feet` (optional, 6 floats) receives
 * the two foot joint positions so callers can measure ground travel.
 */
export function framePose(source, target, links, sampler, time, out, feet) {
  source.mixer.setTime(time);
  source.scene.updateMatrixWorld(true);
  const { rd, pos } = sampler;

  // Wheel 1: world rotation delta per joint.
  for (let i = 0; i < target.boneCount; i++) {
    const s = links[i];
    if (s < 0) { rd[i].identity(); continue; }
    const m = new Matrix4().multiplyMatrices(source.bones[s].matrixWorld, source.bindWorld[s].clone().invert());
    rot3(m, rd[i]);
  }

  // Wheel 2: joint positions by FK, parents first.
  const order = target.order;
  for (let k = 0; k < order.length; k++) {
    const i = order[k];
    const par = target.parent[i];
    const p = pos[i];
    if (par < 0) {
      p.copy(target.bindPos[i]);
    } else {
      p.copy(target.bindPos[i]).sub(target.bindPos[par]).applyMatrix4(rd[par]).add(pos[par]);
    }
    if (i === sampler.pelvisTarget && sampler.pelvisSrc >= 0) {
      // Vertical bob + hip sway live in the pelvis TRANSLATION channel; a
      // rotation-only retarget turns a walk into a glide.
      const s = links[i];
      if (s >= 0) {
        const dp = new Vector3().setFromMatrixPosition(source.bones[s].matrixWorld).sub(source.bindPos[s]);
        p.add(dp.multiplyScalar(sampler.transScale));
      }
    }
  }

  // Wheel 3: skin = [Rd · R_bind | p] · IBM, straight into the texture layout.
  for (let i = 0; i < target.boneCount; i++) {
    const m = new Matrix4().multiplyMatrices(rd[i], target.bindWorld[i]);
    m.setPosition(pos[i]);
    m.multiply(target.ibm[i]);
    out.set(m.elements, i * 16);
  }

  if (feet) {
    const a = target.footL; const b = target.footR;
    feet[0] = a >= 0 ? pos[a].x : 0; feet[1] = a >= 0 ? pos[a].y : 0; feet[2] = a >= 0 ? pos[a].z : 0;
    feet[3] = b >= 0 ? pos[b].x : 0; feet[4] = b >= 0 ? pos[b].y : 0; feet[5] = b >= 0 ? pos[b].z : 0;
  }
  return out;
}

/** Rotation-only copy of a 4x4 (columns normalised). No quaternion decompose:
 *  a decompose on a matrix that carries the Armature's 1.12 scale is where NaN
 *  crept into the first version of this retarget. */
const _x = new Vector3(); const _y = new Vector3(); const _z = new Vector3();
function rot3(m, out) {
  _x.setFromMatrixColumn(m, 0).normalize();
  _y.setFromMatrixColumn(m, 1).normalize();
  _z.setFromMatrixColumn(m, 2).normalize();
  out.identity();
  out.makeBasis(_x, _y, _z);
  return out;
}

/**
 * Ground speed a locomotion clip actually implies, in the target's bind units.
 *
 * Measured by following the feet: a planted foot slides backwards through the
 * body by exactly one step, so the clip advances `2 * step` per cycle (two
 * steps per gait cycle). Sampling the per-frame foot velocity instead gives a
 * wrong answer on clips where both feet drag (measured 1.83 m/s for a walk that
 * really covers 1.11 m/s) because the stance windows overlap.
 *
 * Returns metres per SECOND in the target's bind space; divide the authority's
 * move speed by it (times the drawn scale) to get a playback rate that plants
 * the feet.
 */
export function measureGroundSpeed(source, target, links, sampler, hz = 120) {
  const n = Math.max(4, Math.round(source.duration * hz));
  const dt = source.duration / n;
  const out = new Float32Array(target.boneCount * 16);
  const feet = new Float32Array(6);
  const trail = [[], []];
  for (let f = 0; f <= n; f++) {
    framePose(source, target, links, sampler, f * dt, out, feet);
    trail[0].push([feet[0], feet[1], feet[2]]);
    trail[1].push([feet[3], feet[4], feet[5]]);
  }
  let lo = Infinity; let hi = -Infinity;
  for (const t of trail) for (const p of t) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
  const band = lo + Math.max(0.01 * target.height, (hi - lo) * 0.15);

  let best = 0;
  for (const t of trail) {
    // Longest run of frames where this foot stays on the ground.
    let runStart = -1;
    for (let i = 0; i <= t.length; i++) {
      const planted = i < t.length && t[i][1] <= band;
      if (planted && runStart < 0) runStart = i;
      if (!planted && runStart >= 0) {
        const a = t[runStart]; const b = t[i - 1];
        const travel = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const secs = (i - 1 - runStart) * dt;
        if (secs > 1e-4) best = Math.max(best, travel / secs);
        runStart = -1;
      }
    }
  }
  // `best` is the speed the planted foot moves through the body, i.e. exactly
  // the body speed this clip is authored for.
  return { speed: best, low: lo, high: hi, duration: source.duration };
}

/** Role order of the state machine (idle / walk / attack / death). NOT a clip
 *  index any more: P390 each mob stores a POOL index per role, picked by
 *  `enemyMotion(id)` from `motions.js`. Kept because the four roles are the
 *  vocabulary every caller still speaks. */
export const CLIP_SLOTS = ['idle', 'walk', 'attack', 'death'];
