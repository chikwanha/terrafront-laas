/**
 * P387: derive the static hit-tier fallback table from a body's SILHOUETTE.
 *
 * The baked capsule table (HBC4) is the real hit geometry; `ENEMY_HIT_TIERS*`
 * is only the fallback used when a body has no baked table. It used to be
 * measured by hand, so replacing a body silently left it pointing at the
 * previous model's proportions — which is what happened when the woman became
 * `zombie_woman_hard.glb` (a 0.688 m T-pose with arms straight out, nothing like
 * the 1.733 m body it replaced).
 *
 * Prints a ready-to-paste table in the SAME space the capsules live in:
 * root-relative, node scale dropped, normalised so the body is `--target` tall
 * with the soles at y = 0 and the pose centred on x/z — i.e. the space the
 * client multiplies `bodyScale` into.
 *
 * Vertices are grouped by DOMINANT BONE, not by height band: at shoulder height
 * the arms and the chest occupy the same band, so a band histogram cannot tell
 * a sleeve from a ribcage.
 *
 * Usage:
 *   node tools/derive-hit-tiers.mjs <glb> <targetHeight> [idleClipName]
 * Example:
 *   node tools/derive-hit-tiers.mjs public/models/zombie/zombie_woman_hard.glb 0.687754 "zombie scream_fit"
 */
import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Quaternion, Vector3 } from 'three/webgpu';

const file = process.argv[2];
const target = Number(process.argv[3]);
const idleName = process.argv[4] ?? null;
// Optional second GLB: the man's idle lives in `zombie_anim.glb`, not in his
// body file. Same merge enemyFleet does.
const extraFile = process.argv[5] ?? null;
if (!file || !target) throw new Error('usage: file target [idleClip] [extraGlb]');

function stripTextures(buf) {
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
  let str = JSON.stringify(j); while (str.length % 4) str += ' ';
  const bytes = new TextEncoder().encode(str);
  const rest = new Uint8Array(buf, 20 + jl);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length);
  const odv = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0);
  odv.setUint32(8, out.length, true); odv.setUint32(12, bytes.length, true);
  odv.setUint32(16, 0x4e4f534a, true); out.set(bytes, 20); out.set(rest, 20 + bytes.length);
  return out.buffer;
}

const raw = readFileSync(file);
const gltf = await new Promise((res, rej) => new GLTFLoader()
  .parse(stripTextures(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), '', res, rej));
if (extraFile) {
  const eraw = readFileSync(extraFile);
  const extra = await new Promise((res, rej) => new GLTFLoader()
    .parse(stripTextures(eraw.buffer.slice(eraw.byteOffset, eraw.byteOffset + eraw.byteLength)), '', res, rej));
  gltf.animations = [...gltf.animations, ...extra.animations];
}
const scene = gltf.scene;
scene.updateMatrixWorld(true);
const rootInv = scene.matrixWorld.clone().invert();

const meshes = [];
scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
const bones = meshes[0].skeleton.bones;

/** bone name -> group: 0 head, 1 torso, 2 arm_r, 3 arm_l, 4 leg_r, 5 leg_l */
const RULES = [
  // Mixamo rig (the man)
  // three sanitises node names (the `:` goes away) but keeps `_Armature`, and a
  // rig may carry several Skeleton instances, so match the suffix optionally.
  [/^mixamorigHead(_Armature)?$/, 0],
  [/^mixamorig(Hips|Spine|Spine1|Spine2|Neck)(_Armature)?$/, 1],
  [/^mixamorigRight(Shoulder|Arm|ForeArm|Hand\w*)(_Armature)?$/, 2],
  [/^mixamorigLeft(Shoulder|Arm|ForeArm|Hand\w*)(_Armature)?$/, 3],
  [/^mixamorigRight(UpLeg|Leg|Foot|ToeBase)(_Armature)?$/, 4],
  [/^mixamorigLeft(UpLeg|Leg|Foot|ToeBase)(_Armature)?$/, 5],
  // UE mannequin rig (the woman)
  [/^Head$/, 0],
  [/^(pelvis|spine_\d+|neck_\d+)$/, 1],
  [/^(upperarm|lowerarm|hand|index_\d+|middle_\d+|pinky_\d+|ring_\d+|thumb_\d+)_r$/, 2],
  [/^(upperarm|lowerarm|hand|index_\d+|middle_\d+|pinky_\d+|ring_\d+|thumb_\d+)_l$/, 3],
  [/^(thigh|calf|foot|ball)_r$/, 4],
  [/^(thigh|calf|foot|ball)_l$/, 5],
];
// Keyed by NAME, not by index: each mesh may carry its own Skeleton with its own
// joint order, so an index from one skeleton means nothing inside another.
const groupOfBone = new Map();
for (const mesh of meshes) {
  for (const b of mesh.skeleton.bones) {
    if (groupOfBone.has(b.name)) continue;
    for (const [re, g] of RULES) if (re.test(b.name)) { groupOfBone.set(b.name, g); break; }
  }
}
const unmapped = [...new Set(meshes.flatMap((m) => m.skeleton.bones.map((b) => b.name)))]
  .filter((n) => !groupOfBone.has(n));
if (unmapped.length) console.log('unmapped bones:', unmapped.join(', '));

// Vertices live in root-relative space with the node scale dropped (P372).
// Skinning goes through `applyBoneTransform`, which honours EACH mesh's own
// Skeleton: a GLB may ship one Skeleton per part (the man has four), and reading
// part 1's indices through part 0's joint list puts its limbs at the bind pose.
const verts = [];
for (const mesh of meshes) {
  const p = new Vector3(), q = new Quaternion(), sc = new Vector3();
  mesh.matrixWorld.decompose(p, q, sc);
  const m = new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p, q, new Vector3(1, 1, 1)));
  const pos = mesh.geometry.getAttribute('position');
  const si = mesh.geometry.getAttribute('skinIndex');
  const sw = mesh.geometry.getAttribute('skinWeight');
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    let a = 0;
    for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, a)) a = k;
    const joint = si.getComponent(i, a);
    verts.push({ mesh, i, g: groupOfBone.get(mesh.skeleton.bones[joint]?.name) ?? -1 });
  }
}

// pose at idle t = 0 (the frame the client normalises against)
const clip = (idleName && gltf.animations.find((c) => c.name === idleName)) ?? gltf.animations[0];
if (!clip) throw new Error('no clips');
const mixer = new AnimationMixer(scene);
mixer.clipAction(clip).play();
mixer.setTime(0);
scene.updateMatrixWorld(true);

for (const mesh of meshes) mesh.skeleton.update();
const nodeMat = new Map();
for (const mesh of meshes) {
  const p = new Vector3(), q = new Quaternion(), sc = new Vector3();
  mesh.matrixWorld.decompose(p, q, sc);
  nodeMat.set(mesh, new Matrix4().multiplyMatrices(rootInv,
    new Matrix4().compose(p, q, new Vector3(1, 1, 1))));
}
const posed = verts.map((v) => {
  // applyBoneTransform takes the vertex IN and writes the skinned position back,
  // so it must start from the geometry position, not from a zero vector.
  const out = new Vector3().fromBufferAttribute(v.mesh.geometry.attributes.position, v.i);
  v.mesh.applyBoneTransform(v.i, out);
  out.applyMatrix4(nodeMat.get(v.mesh));
  return { x: out.x, y: out.y, z: out.z, g: v.g };
});

// the client's normalisation: feet to 0, x/z bbox centre to 0, scale to target
let mnX = Infinity, mxX = -Infinity, mnY = Infinity, mxY = -Infinity, mnZ = Infinity, mxZ = -Infinity;
for (const p of posed) {
  if (p.x < mnX) mnX = p.x; if (p.x > mxX) mxX = p.x;
  if (p.y < mnY) mnY = p.y; if (p.y > mxY) mxY = p.y;
  if (p.z < mnZ) mnZ = p.z; if (p.z > mxZ) mxZ = p.z;
}
const k = target / Math.max(1e-3, mxY - mnY);
const cx = (mnX + mxX) * 0.5;
const cz = (mnZ + mxZ) * 0.5;
const N = (p) => ({ x: (p.x - cx) * k, y: (p.y - mnY) * k, z: (p.z - cz) * k });

const boxes = new Map();
for (const p of posed) {
  if (p.g < 0) continue;
  const q = N(p);
  const b = boxes.get(p.g) ?? { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity, n: 0 };
  b.x0 = Math.min(b.x0, q.x); b.x1 = Math.max(b.x1, q.x);
  b.y0 = Math.min(b.y0, q.y); b.y1 = Math.max(b.y1, q.y);
  b.z0 = Math.min(b.z0, q.z); b.z1 = Math.max(b.z1, q.z);
  b.n++;
  boxes.set(p.g, b);
}

const NAMES = ['head', 'torso', 'arm_r', 'arm_l', 'leg_r', 'leg_l'];
console.log(`clip "${clip.name}"  target ${target}  scale ${k.toFixed(6)}`);
for (const [g, b] of [...boxes].sort((a, c) => a[0] - c[0])) {
  console.log(`${NAMES[g].padEnd(6)} verts ${String(b.n).padStart(5)}  `
    + `x[${b.x0.toFixed(3)},${b.x1.toFixed(3)}] y[${b.y0.toFixed(3)},${b.y1.toFixed(3)}] `
    + `z[${b.z0.toFixed(3)},${b.z1.toFixed(3)}]  halfW ${((b.x1 - b.x0) / 2).toFixed(3)} depth ${((b.z1 - b.z0) / 2).toFixed(3)}`);
}

const f = (n) => Number(n.toFixed(3));
// `ry` is the END-CAP radius, not half the box height: combat's default is
// max(rx, rz), and for a stooped body's AABB (rz often > 0.4 m) that cap rounds
// far past the box ends and swallows the neighbouring part. The cross-section
// radius is the smaller of the two horizontal extents.
const box = (b) => ({
  cx: f((b.x0 + b.x1) / 2), cy: f((b.y0 + b.y1) / 2), cz: f((b.z0 + b.z1) / 2),
  rx: f((b.x1 - b.x0) / 2), rz: f((b.z1 - b.z0) / 2),
  ry: f(Math.min((b.x1 - b.x0) / 2, (b.z1 - b.z0) / 2)),
});
const out = ['export const ENEMY_HIT_TIERS_WOMAN = ['];
const push = (g, zone, mult, head) => {
  const b = boxes.get(g);
  if (!b) return;
  const q = box(b);
  if (head) {
    out.push(`  { x: ${q.cx}, z: ${q.cz}, y0: ${q.cy}, y1: ${q.cy}, `
      + `rx: ${q.ry}, ry: ${q.ry}, rz: ${q.ry}, head: true, zone: ${zone}, mult: ${mult} }, // head`);
  } else {
    out.push(`  { x: ${q.cx}, z: ${q.cz}, y0: ${f(b.y0)}, y1: ${f(b.y1)}, `
      + `rx: ${q.rx}, ry: ${q.ry}, rz: ${q.rz}, head: false, zone: ${zone}, mult: ${mult} }, // ${NAMES[g]}`);
  }
};
push(2, 2, 0.75, false);
push(3, 2, 0.75, false);
push(4, 2, 0.65, false);
push(5, 2, 0.65, false);
push(1, 1, 1, false);
push(0, 0, 5, true);
out.push('];');
console.log('\n' + out.join('\n'));
