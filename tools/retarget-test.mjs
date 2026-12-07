// Question this answers: can the shared motion clips drive the MAN's rig, and if
// so by which construction?
//
// Two candidates are measured side by side on the same clip:
//   naive  — rename the tracks to the man's bone names and let AnimationMixer
//            copy each node's LOCAL rotation. Exact only if both rigs' bind
//            local frames agree (they do not: Mixamo and the UE-style woman rig
//            roll bones differently).
//   world  — take the source's WORLD rotation delta per bone
//            (pose · bind⁻¹) and apply it to the target bone around the target's
//            own joint position. This is frame-agnostic and is what the runtime
//            bake can write straight into the bone texture.
//
// Numbers printed: skinned bbox, feet height, and a per-bone joint error against
// the woman's own pose (the reference the clip was authored for).
//
// Usage: node tools/retarget-test.mjs <char.glb> <motion.glb> [man|woman]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { AnimationMixer, Matrix4, Quaternion, Vector3, Box3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

function readGlb(path) {
  const buf = readFileSync(path);
  const total = buf.readUInt32LE(8);
  let off = 12; let json = null; let bin = null;
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(buf.subarray(off + 8, off + 8 + len)));
    else if (type === 0x004e4942) bin = buf.subarray(off + 8, off + 8 + len);
    off += 8 + len + ((len % 4) ? 4 - (len % 4) : 0);
  }
  return { json, bin };
}
function sanitize(path) {
  const { json, bin } = readGlb(path);
  if (!json.textures && !json.images) return readFileSync(path);
  delete json.images; delete json.textures; delete json.samplers;
  for (const m of json.materials ?? []) {
    delete m.pbrMetallicRoughness?.baseColorTexture;
    delete m.pbrMetallicRoughness?.metallicRoughnessTexture;
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  const jb = new TextEncoder().encode(JSON.stringify(json));
  const jp = (4 - (jb.length % 4)) % 4;
  const bp = bin ? (4 - (bin.length % 4)) % 4 : 0;
  const total = 12 + 8 + jb.length + jp + (bin ? 8 + bin.length + bp : 0);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jb.length + jp, 12); out.writeUInt32LE(0x4e4f534a, 16);
  jb.forEach((b, i) => { out[20 + i] = b; });
  for (let i = 0; i < jp; i++) out[20 + jb.length + i] = 0x20;
  if (bin) {
    const o = 20 + jb.length + jp;
    out.writeUInt32LE(bin.length + bp, o); out.writeUInt32LE(0x004e4942, o + 4);
    bin.forEach((b, i) => { out[o + 8 + i] = b; });
    for (let i = 0; i < bp; i++) out[o + 8 + bin.length + i] = 0;
  }
  return out;
}

const loader = new GLTFLoader();
const load = async (p) => {
  const buf = sanitize(p);
  return loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
};

// woman (UE-style) -> man (mixamorig) bone names
const MAN_MAP = {
  root: null, pelvis: 'mixamorig:Hips_Armature',
  spine_01: 'mixamorig:Spine_Armature', spine_02: 'mixamorig:Spine1_Armature',
  spine_03: 'mixamorig:Spine2_Armature', neck_01: 'mixamorig:Neck_Armature', Head: 'mixamorig:Head_Armature',
  clavicle_l: 'mixamorig:LeftShoulder_Armature', upperarm_l: 'mixamorig:LeftArm_Armature',
  lowerarm_l: 'mixamorig:LeftForeArm_Armature', hand_l: 'mixamorig:LeftHand_Armature',
  clavicle_r: 'mixamorig:RightShoulder_Armature', upperarm_r: 'mixamorig:RightArm_Armature',
  lowerarm_r: 'mixamorig:RightForeArm_Armature', hand_r: 'mixamorig:RightHand_Armature',
  thigh_l: 'mixamorig:LeftUpLeg_Armature', calf_l: 'mixamorig:LeftLeg_Armature',
  foot_l: 'mixamorig:LeftFoot_Armature', ball_l: 'mixamorig:LeftToeBase_Armature',
  thigh_r: 'mixamorig:RightUpLeg_Armature', calf_r: 'mixamorig:RightLeg_Armature',
  foot_r: 'mixamorig:RightFoot_Armature', ball_r: 'mixamorig:RightToeBase_Armature',
};

function boneList(scene) {
  const out = [];
  scene.traverse((o) => { if (o.isBone) out.push(o); });
  return out;
}

const [charPath, motionPath, kindArg] = process.argv.slice(2);
const kind = kindArg ?? (/man/.test(basename(charPath)) ? 'man' : 'woman');

const char = await load(charPath);
const motion = await load(motionPath);
const clip = motion.animations[0];

char.scene.updateMatrixWorld(true);
const rootInv = char.scene.matrixWorld.clone().invert();

// Target bones + bind data, in the same space the runtime bake uses.
// GLTFLoader strips the ':' out of node names ("mixamorig:Hips_Armature" ->
// "mixamorigHips_Armature"), so every lookup here is by a canon form.
const canon = (n) => String(n).toLowerCase().replace(/[^a-z0-9_]/g, '');
const tBones = boneList(char.scene);
const tName = new Map(tBones.map((b) => [canon(b.name), b]));
const bindPos = tBones.map((b) => new Vector3().setFromMatrixPosition(b.matrixWorld));
const bindWorld = tBones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld));
const ibm = bindWorld.map((m) => m.clone().invert());

// Source rig: a separate skeleton instance, driven by the clip.
const srcRoot = motion.scene;
const sBones = boneList(srcRoot);
const sName = new Map(sBones.map((b) => [canon(b.name), b]));
srcRoot.updateMatrixWorld(true);
const sBind = sBones.map((b) => b.matrixWorld.clone());

// Skinned mesh (all parts) for bbox measurement.
const meshes = [];
char.scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
const geo = [];
for (const mesh of meshes) {
  const g = mesh.geometry.clone();
  const w = mesh.matrixWorld.clone();
  const p = new Vector3(); const q = new Quaternion(); const s = new Vector3();
  w.decompose(p, q, s);
  g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p, q, new Vector3(1, 1, 1))));
  geo.push({ g, skeleton: mesh.skeleton });
}

function bboxOf(matsByBoneName) {
  let resolved = 0;
  const box = new Box3();
  const v = new Vector3();
  for (const { g, skeleton } of geo) {
    // Per-mesh bone order differs (4 skeletons), so resolve by name.
    const mats = skeleton.bones.map((b) => { const m = matsByBoneName.get(b.name); if (m) resolved++; return m ?? new Matrix4(); });
    const pos = g.getAttribute('position');
    const si = g.getAttribute('skinIndex'); const sw = g.getAttribute('skinWeight');
    for (let i = 0; i < pos.count; i++) {
      v.set(0, 0, 0);
      for (let k = 0; k < 4; k++) {
        const w = k === 0 ? sw.getX(i) : k === 1 ? sw.getY(i) : k === 2 ? sw.getZ(i) : sw.getW(i);
        if (w <= 0) continue;
        const bi = k === 0 ? si.getX(i) : k === 1 ? si.getY(i) : k === 2 ? si.getZ(i) : si.getW(i);
        const e = mats[bi].elements;
        const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
        v.x += (e[0] * px + e[4] * py + e[8] * pz + e[12]) * w;
        v.y += (e[1] * px + e[5] * py + e[9] * pz + e[13]) * w;
        v.z += (e[2] * px + e[6] * py + e[10] * pz + e[14]) * w;
      }
      box.expandByPoint(v);
    }
  }
  if (process.env.DBG) console.log(`  bboxOf: ${matsByBoneName.size} entries, ${resolved} bone slots resolved`);
  return box;
}

// --- naive: rename tracks, drive the target's own nodes --------------------
const naiveClip = clip.clone();
for (const tr of naiveClip.tracks) {
  const dot = tr.name.lastIndexOf('.');
  const boneName = tr.name.slice(0, dot);
  const prop = tr.name.slice(dot);
  const target = kind === 'man' ? (MAN_MAP[boneName] ?? null) : boneName;
  tr.name = target ? target + prop : 'IGNORE' + prop;
}
const naiveMixer = new AnimationMixer(char.scene);
naiveMixer.clipAction(naiveClip).play();

// --- world-delta retarget ---------------------------------------------------
// Source world delta per bone: pose · bind⁻¹. Applied to the target bone's bind
// world matrix (rotation replaced), so the target rotates its own geometry by
// the same world rotation about its own joint.
const srcMixer = new AnimationMixer(srcRoot);
srcMixer.clipAction(clip).play();

// Matrix-only retarget. No quaternion decompose anywhere: a decompose on a
// matrix that carries scale is the usual source of NaN in this kind of code.
//
//   Rd_b = rot3( M_pose_src(b) · M_bind_src(b)⁻¹ )        world delta, pure rotation
//   p_b  = p_parent + Rd_parent · (p_bind_b − p_bind_parent)     FK joint positions
//   skin = T(p_b) · Rd_b · T(−p_bind_b) · IBM_b
//
// The FK step is what an earlier version missed: keeping every joint at its bind
// position and only rotating each bone's own skin left arms pointing straight
// out while shoulders twisted.
const tParent = new Array(tBones.length).fill(-1);
tBones.forEach((b, i) => {
  let up = b.parent;
  while (up && !tBones.includes(up)) up = up.parent;
  if (up) tParent[i] = tBones.indexOf(up);
});
const pBind = tBones.map((b) => new Vector3().setFromMatrixPosition(b.matrixWorld));

const rot3 = (m, out) => {
  const x = new Vector3().setFromMatrixColumn(m, 0);
  const y = new Vector3().setFromMatrixColumn(m, 1);
  const z = new Vector3().setFromMatrixColumn(m, 2);
  x.normalize(); y.normalize(); z.normalize();
  out.identity();
  out.makeBasis(x, y, z);
  return out;
};

function worldRetargetMats() {
  srcRoot.updateMatrixWorld(true);
  const Rd = tBones.map(() => new Matrix4());
  for (let i = 0; i < tBones.length; i++) {
    const tc = canon(tBones[i].name);
    const srcName = kind === 'man'
      ? Object.keys(MAN_MAP).find((k) => MAN_MAP[k] && canon(MAN_MAP[k]) === tc)
      : tc;
    const sb = srcName ? sName.get(canon(srcName)) : null;
    if (!sb) { Rd[i].identity(); continue; }
    const si = sBones.indexOf(sb);
    const m = new Matrix4().multiplyMatrices(sb.matrixWorld, sBind[si].clone().invert());
    rot3(m, Rd[i]);
  }
  const pPose = new Array(tBones.length);
  const solving = new Array(tBones.length).fill(false);
  const solve = (i) => {
    if (pPose[i]) return pPose[i];
    if (solving[i]) throw new Error('joint hierarchy cycle at ' + tBones[i].name);
    solving[i] = true;
    const par = tParent[i];
    if (par < 0) {
      pPose[i] = pBind[i].clone();
    } else {
      const off = pBind[i].clone().sub(pBind[par]).applyMatrix4(Rd[par]);
      pPose[i] = solve(par).clone().add(off);
    }
    solving[i] = false;
    return pPose[i];
  };
  for (let i = 0; i < tBones.length; i++) solve(i);
  // Pose world matrix = [Rd · R_bind | p_b]; the shader multiplies it by IBM.
  // (Writing `T(p)·Rd·T(−p_bind)` and THEN multiplying by IBM double-translates:
  // IBM already carries the −p_bind term.)
  const out = new Map();
  for (let i = 0; i < tBones.length; i++) {
    const m = new Matrix4().multiplyMatrices(Rd[i], bindWorld[i]);
    m.setPosition(pPose[i]);
    out.set(tBones[i].name, m.multiply(ibm[i]));
  }
  return out;
}

function naiveMats() {
  char.scene.updateMatrixWorld(true);
  const out = new Map();
  for (const b of tBones) out.set(b.name, new Matrix4().multiplyMatrices(rootInv, b.matrixWorld));
  return out;
}

const dur = clip.duration;
const times = [0, dur * 0.25, dur * 0.5, dur * 0.75].map((t) => +t.toFixed(3));
console.log(`char=${basename(charPath)} kind=${kind} clip="${clip.name}" dur=${dur.toFixed(3)}`);
console.log(`bones target=${tBones.length} source=${sBones.length}`);
// Which target bones resolve, and how big the source's rotation delta is for
// each — a bone whose delta is 0 is either unmapped or not animated by the clip.
if (process.env.DBG) {
  srcMixer.setTime(0.33);
  srcRoot.updateMatrixWorld(true);
  const ang = (q) => 2 * Math.acos(Math.min(1, Math.abs(q.w))) * 180 / Math.PI;
  for (const b of tBones) {
    const tc = canon(b.name);
    const srcName = kind === 'man' ? Object.keys(MAN_MAP).find((k) => MAN_MAP[k] && canon(MAN_MAP[k]) === tc) : tc;
    const sb = srcName ? sName.get(canon(srcName)) : null;
    if (!sb) { console.log(`  MISS ${b.name}`); continue; }
    const si = sBones.indexOf(sb);
    sb.matrixWorld.decompose(tp, qa, ts); sBind[si].decompose(tp, qb, ts);
    qc.copy(qa).multiply(qb.invert());
    console.log(`  ${b.name.padEnd(38)} <- ${srcName.padEnd(16)} d=${ang(qc).toFixed(1)}deg`);
  }
}
for (const t of times) {
  // wound bone offsets are in bind space; bbox is in the same space, so report
  // the same measure for all three arms (target bind pose, naive, retarget).
  naiveMixer.setTime(t);
  const nb = bboxOf(naiveMats());
  srcMixer.setTime(t);
  const rb = bboxOf(worldRetargetMats());
  console.log(`t=${String(t).padEnd(6)} naive h=${(nb.max.y - nb.min.y).toFixed(3)} y0=${nb.min.y.toFixed(3)} x=[${nb.min.x.toFixed(2)},${nb.max.x.toFixed(2)}]`
    + `  | world h=${(rb.max.y - rb.min.y).toFixed(3)} y0=${rb.min.y.toFixed(3)} x=[${rb.min.x.toFixed(2)},${rb.max.x.toFixed(2)}]`);
}
// Landmarks: where a few joints END UP under the retarget, in the target's own
// bind space. Arms down a walk should put the hands near the hips (|x| ~0.2).
{
  srcMixer.setTime(0.33);
  const mats = worldRetargetMats();
  const probe = ['mixamorigLeftHand', 'mixamorigRightHand', 'mixamorigLeftFoot', 'mixamorigHead'];
  for (const key of probe) {
    const b = tBones.find((x) => canon(x.name).startsWith(canon(key)));
    if (!b) { console.log('  landmark missing', key); continue; }
    const i = tBones.indexOf(b);
    const m = mats.get(b.name);
    if (!m) { console.log('  landmark unmapped', key); continue; }
    const q = bindPos[i].clone().applyMatrix4(m);
    console.log(`  ${key.padEnd(20)} bind=(${bindPos[i].x.toFixed(2)},${bindPos[i].y.toFixed(2)},${bindPos[i].z.toFixed(2)})`
      + ` -> (${q.x.toFixed(2)},${q.y.toFixed(2)},${q.z.toFixed(2)})`);
  }
}
// Bind reference
const bb = bboxOf(new Map(tBones.map((b, i) => [b.name, new Matrix4().multiplyMatrices(bindWorld[i], ibm[i])])));
console.log(`bind  h=${(bb.max.y - bb.min.y).toFixed(3)} y0=${bb.min.y.toFixed(3)} x=[${bb.min.x.toFixed(2)},${bb.max.x.toFixed(2)}]`);
