/**
 * P362b: offline reproduction of the enemyFleet bake, to diagnose the T-pose
 * in the synthesized walk+attack clip. Pure CPU — textures are stripped from
 * the GLBs so GLTFLoader can parse in Node, and the bone matrices are compared
 * against bind pose per clip.
 */
import fs from 'node:fs';
import path from 'node:path';

const ENEMY_HEIGHT = 1.75;

const MODEL_URL = 'public/models/zombie/zombie_lod.glb';
const EXTRA_URL = 'public/models/zombie/zombie_anim.glb';
const BONES = 54;
const BAKING_FPS = 15;

/** Rewrite a GLB with images/textures removed so Node can parse it. */
function stripTextures(src) {
  const buf = fs.readFileSync(src);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8').replace(/\0+$/, ''));
  const bin = buf.slice(20 + jsonLen);
  for (const mat of json.materials ?? []) {
    const pbr = mat.pbrMetallicRoughness ?? {};
    delete pbr.baseColorTexture; delete pbr.metallicRoughnessTexture;
    delete mat.normalTexture; delete mat.occlusionTexture; delete mat.emissiveTexture;
    if (mat.extensions) delete mat.extensions.KHR_texture_transform;
  }
  delete json.images; delete json.textures; delete json.samplers;
  let jsBuf = Buffer.from(JSON.stringify(json), 'utf8');
  while (jsBuf.length % 4) jsBuf = Buffer.concat([jsBuf, Buffer.from(' ')]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546C67, 0); header.writeUInt32LE(2, 4);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsBuf.length, 0); jsonHead.write('JSON', 4);
  const total = 12 + 8 + jsBuf.length + bin.length;
  header.writeUInt32LE(total, 8);
  return Buffer.concat([header, jsonHead, jsBuf, bin]);
}

const tmp = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '.tmp_bake');
fs.mkdirSync(tmp, { recursive: true });
const modelPath = path.join(tmp, 'model_notex.glb');
const extraPath = path.join(tmp, 'anim_notex.glb');
fs.writeFileSync(modelPath, stripTextures(MODEL_URL));
fs.writeFileSync(extraPath, stripTextures(EXTRA_URL));

const THREE = await import('three/webgpu');
const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
const { clone: cloneSkeleton } = await import('three/addons/utils/SkeletonUtils.js');

const loader = new GLTFLoader();
const parse = (p) => {
  const ab = fs.readFileSync(p);
  return loader.parseAsync(ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength), '');
};
const [model, extra] = await Promise.all([
  parse(modelPath),
  parse(extraPath).catch(() => null),
]);

const clips = new Map();
for (const c of [...model.animations, ...(extra?.animations ?? [])]) clips.set(c.name, c);

// ---- production copy: regexes + synthesis ---------------------------------
const LOWER_BONE = /^(?:Armature_rootJoint|mixamorig:(?:Hips|LeftUpLeg|LeftLeg|LeftFoot|LeftToeBase|RightUpLeg|RightLeg|RightFoot|RightToeBase))(?:\.|$)/;
const UPPER_BONE = /^mixamorig:(?:Head|Neck|Spine\d*|LeftShoulder|LeftArm|LeftForeArm|LeftHand\w*|RightShoulder|RightArm|RightForeArm|RightHand\w*)(?:\.|$)/;

function makeWalkAttackClip(walk, attack) {
  const cycles = Math.max(1, Math.ceil(attack.duration / walk.duration));
  const duration = cycles * walk.duration;
  const tracks = [];
  for (const t of walk.tracks) {
    if (!LOWER_BONE.test(t.name)) continue;
    for (let k = 0; k < cycles; k++) {
      const copy = t.clone();
      if (k) copy.shift(k * walk.duration);
      tracks.push(copy);
    }
  }
  for (const t of attack.tracks) if (UPPER_BONE.test(t.name)) tracks.push(t.clone());
  return new THREE.AnimationClip('__zombie_walk_attack_fit', duration, tracks);
}

const walkSrc = clips.get('zombie_walk_fwd_loop_fit');
const attackSrc = clips.get('zombie attack_fit');
const combined = makeWalkAttackClip(walkSrc, attackSrc);
clips.set(combined.name, combined);
console.log('[diag] combined tracks:', combined.tracks.length,
  '->', combined.tracks.slice(0, 10).map((t) => t.name).join(', '));
const walkLower = walkSrc.tracks.filter((t) => LOWER_BONE.test(t.name)).length;
const atkUpper = attackSrc.tracks.filter((t) => UPPER_BONE.test(t.name)).length;
console.log('[diag] walk lower-matched:', walkLower, '/', walkSrc.tracks.length,
  '; attack upper-matched:', atkUpper, '/', attackSrc.tracks.length);

// ---- production copy: bake loop -------------------------------------------
model.scene.updateMatrixWorld(true);
const rootInv = model.scene.matrixWorld.clone().invert();
const meshes = [];
model.scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
const rig = cloneSkeleton(model.scene);
rig.updateMatrixWorld(true);
let rigMesh = null;
rig.traverse((o) => { if (o.isSkinnedMesh && !rigMesh) rigMesh = o; });
const bones = rigMesh.skeleton.bones;
const boneCount = Math.min(BONES, bones.length);
const bindInv = [];
const reference = meshes[0].skeleton.bones;
for (let i = 0; i < boneCount; i++) {
  bindInv.push(new THREE.Matrix4().multiplyMatrices(rootInv, reference[i].matrixWorld).invert());
}

const CLIP_SPECS = [
  'zombie_idle_loop_fit', 'zombie_walk_fwd_loop_fit', 'zombie attack_fit',
  'zombie death_fit', 'zombie scream_fit', 'zombie walk_fit', '__zombie_walk_attack_fit',
];
const ONESHOT = new Set(['zombie attack_fit', 'zombie death_fit', 'zombie scream_fit']);

// matrices[clip][frame] = Float32Array(boneCount*16)
function bake(specs, mixer, rigOverride) {
  const out = [];
  for (const name of specs) {
    const clip = clips.get(name);
    if (!clip) { out.push(null); continue; }
    const count = Math.ceil(clip.duration * BAKING_FPS) + 1;
    const frames = [];
    mixer.stopAllAction();
    const action = mixer.clipAction(clip);
    if (ONESHOT.has(name)) { action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; }
    action.play();
    const m = new THREE.Matrix4();
    for (let f = 0; f < count; f++) {
      mixer.setTime(f / BAKING_FPS);
      rigOverride.updateMatrixWorld(true);
      const arr = new Float32Array(boneCount * 16);
      for (let b = 0; b < boneCount; b++) {
        m.multiplyMatrices(rootInv, bones[b].matrixWorld).multiply(bindInv[b]);
        arr.set(m.elements, b * 16);
      }
      frames.push(arr);
    }
    out.push(frames);
  }
  return out;
}

const warn = console.warn;
const warnings = [];
console.warn = (...a) => { warnings.push(a.join(' ')); };

const mixer = new THREE.AnimationMixer(rig);
const baked = bake(CLIP_SPECS, mixer, rig);
console.warn = warn;

// ---- analysis ---------------------------------------------------------------
const ID = new THREE.Matrix4();
function devOf(arr) {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += Math.abs(arr[i] - ID.elements[i]);
  return s;
}
function boneIndex(substr) {
  return bones.slice(0, boneCount).findIndex((b) => b.name.includes(substr));
}
function report(label, frames) {
  if (!frames) { console.log(`[diag] ${label}: MISSING`); return; }
  const picks = [0, Math.floor(frames.length / 2), frames.length - 1];
  for (const f of picks) {
    const arr = frames[f];
    let dev = 0, moved = 0;
    for (let b = 0; b < boneCount; b++) {
      const d = devOf(arr.subarray(b * 16, b * 16 + 16));
      dev += d;
      if (d > 0.05) moved++;
    }
    const arm = devOf(arr.subarray(boneIndex('LeftArm') * 16, boneIndex('LeftArm') * 16 + 16));
    const leg = devOf(arr.subarray(boneIndex('LeftUpLeg') * 16, boneIndex('LeftUpLeg') * 16 + 16));
    console.log(`[diag] ${label} f=${f}/${frames.length} meanDev=${(dev / boneCount).toFixed(3)} movedBones=${moved}/${boneCount} LeftArm=${arm.toFixed(3)} LeftUpLeg=${leg.toFixed(3)}`);
  }
}
for (let c = 0; c < CLIP_SPECS.length; c++) report(`clip${c} ${CLIP_SPECS[c]}`, baked[c]);
console.log('[diag] bind warnings:', warnings.length ? warnings.slice(0, 5) : '(none)');
console.log('[diag] ENEMY_HEIGHT =', ENEMY_HEIGHT);

// ---- P362b fix candidate: two-rig compose bake ----------------------------
const LOWER_TEST = /rootJoint|Hips|UpLeg|Leg_Armature|Foot|ToeBase/;
const rigUpper = cloneSkeleton(model.scene);
rigUpper.updateMatrixWorld(true);
let upperMesh = null;
rigUpper.traverse((o) => { if (o.isSkinnedMesh && !upperMesh) upperMesh = o; });
const upperByName = new Map(upperMesh.skeleton.bones.map((b) => [b.name, b]));

const mixerA = new THREE.AnimationMixer(rig);
const mixerB = new THREE.AnimationMixer(rigUpper);
const cyclesF = Math.max(1, Math.ceil(attackSrc.duration / walkSrc.duration));
const durationF = cyclesF * walkSrc.duration;
const countF = Math.ceil(durationF * BAKING_FPS) + 1;
const framesF = [];
mixerA.stopAllAction(); mixerB.stopAllAction();
const walkAction = mixerA.clipAction(walkSrc);
const atkAction = mixerB.clipAction(attackSrc);
atkAction.setLoop(THREE.LoopOnce, 1); atkAction.clampWhenFinished = true;
walkAction.play(); atkAction.play();
const mF = new THREE.Matrix4();
for (let f = 0; f < countF; f++) {
  const t = f / BAKING_FPS;
  mixerA.setTime(t);
  mixerB.setTime(Math.min(t, attackSrc.duration));
  rig.updateMatrixWorld(true);
  rigUpper.updateMatrixWorld(true);
  const arr = new Float32Array(boneCount * 16);
  for (let b = 0; b < boneCount; b++) {
    const src = LOWER_TEST.test(bones[b].name)
      ? bones[b]
      : (upperByName.get(bones[b].name) ?? bones[b]);
    mF.multiplyMatrices(rootInv, src.matrixWorld).multiply(bindInv[b]);
    arr.set(mF.elements, b * 16);
  }
  framesF.push(arr);
}
report(`FIXED walk+attack (${durationF.toFixed(3)}s)`, framesF);
// claw must differ from the walk pose: compare arms between fixed-clip and clip1(walk)
const armB = boneIndex('RightArm');
let diff = 0;
for (let f = 0; f < Math.min(framesF.length, baked[1].length); f++) {
  const a = framesF[f], w = baked[1][f];
  for (let i = 0; i < 16; i++) diff += Math.abs(a[armB * 16 + i] - w[armB * 16 + i]);
}
console.log(`[diag] FIXED RightArm vs walk RightArm total diff = ${diff.toFixed(2)} (>0 means claw is real)`);
