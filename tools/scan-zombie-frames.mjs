/**
 * 复现 enemyFleet 的 15fps 烘焙，扫描每一帧的 posed 高度，找出最高帧。
 * 游戏按单一帧归一化，所以"画多高"完全取决于拿哪一帧当基准。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Quaternion, Vector3 } from 'three/webgpu';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const MODEL = join(ROOT, 'public', 'models', 'zombie', 'zombie_lod.glb');
const ANIMS = join(ROOT, 'public', 'models', 'zombie', 'zombie_anim.glb');
const FPS = 15;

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
const load = (f) => {
  const raw = readFileSync(f);
  return new Promise((res, rej) =>
    new GLTFLoader().parse(stripTextures(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), '', res, rej));
};
const gltf = await load(MODEL);
const anims = await load(ANIMS);
const clips = new Map();
for (const c of [...gltf.animations, ...anims.animations]) clips.set(c.name, c);
const scene = gltf.scene;
scene.updateMatrixWorld(true);
const rootInv = scene.matrixWorld.clone().invert();
const meshes = [];
scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
const bones = meshes[0].skeleton.bones;
const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());
const verts = [];
for (const mesh of meshes) {
  const t = new Matrix4().compose(
    new Vector3().setFromMatrixPosition(mesh.matrixWorld),
    new Quaternion().setFromRotationMatrix(mesh.matrixWorld),
    new Vector3(1, 1, 1));
  const m = new Matrix4().multiplyMatrices(rootInv, t);
  const p = mesh.geometry.getAttribute('position');
  const si = mesh.geometry.getAttribute('skinIndex');
  const sw = mesh.geometry.getAttribute('skinWeight');
  const v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).applyMatrix4(m);
    verts.push({ x: v.x, y: v.y, z: v.z, j: [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)],
      w: [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)] });
  }
}

const mixer = new AnimationMixer(scene);
function posedBBox(mats) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const v of verts) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) {
      const w = v.w[k]; if (w <= 0) continue;
      const e = mats[v.j[k]].elements;
      x += (e[0]*v.x + e[4]*v.y + e[8]*v.z + e[12]) * w;
      y += (e[1]*v.x + e[5]*v.y + e[9]*v.z + e[13]) * w;
      z += (e[2]*v.x + e[6]*v.y + e[10]*v.z + e[14]) * w;
    }
    minX=Math.min(minX,x); maxX=Math.max(maxX,x);
    minY=Math.min(minY,y); maxY=Math.max(maxY,y);
    minZ=Math.min(minZ,z); maxZ=Math.max(maxZ,z);
  }
  return { minX, maxX, minY, maxY, minZ, maxZ, h: maxY-minY };
}
function matsAt(t) {
  scene.updateMatrixWorld(true);
  return bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[bones.indexOf(b)]));
}

const SPECS = [
  ['idle', 'zombie_idle_loop_fit'], ['walk', 'zombie_walk_fwd_loop_fit'],
  ['attack', 'zombie attack_fit'], ['death', 'zombie death_fit'],
  ['scream', 'zombie scream_fit'], ['walkAlt', 'zombie walk_fit'],
];
const frames = [];
for (const [key, name] of SPECS) {
  const clip = clips.get(name);
  if (!clip) continue;
  const count = Math.ceil(clip.duration * FPS) + 1;
  mixer.stopAllAction();
  const action = mixer.clipAction(clip);
  action.play();
  for (let f = 0; f < count; f++) {
    mixer.setTime(f / FPS);
    const b = posedBBox(matsAt(f / FPS));
    frames.push({ key, f, t: f / FPS, ...b });
  }
}
frames.sort((a, b) => b.h - a.h);
console.log('=== 最高的 8 帧 (raw posed height) ===');
for (const fr of frames.slice(0, 8)) {
  console.log(`  ${fr.key.padEnd(7)} f=${String(fr.f).padStart(2)} t=${fr.t.toFixed(2)}  h=${fr.h.toFixed(3)}  y ${fr.minY.toFixed(3)}..${fr.maxY.toFixed(3)}  x ${fr.minX.toFixed(2)}..${fr.maxX.toFixed(2)}`);
}
const maxH = frames[0].h;
const maxFrame = frames[0];
console.log(`\n=== 以最高帧 h=${maxH.toFixed(3)} 归一化到 1.75 ===`);
const nScale = 1.75 / maxH;
console.log(`  nScale=${nScale.toFixed(4)}`);
console.log(`  以最高帧脚贴地(offset.y=-${maxFrame.minY.toFixed(3)}*nScale)时:`);
for (const key of ['idle', 'walk', 'attack']) {
  const fs = frames.filter((x) => x.key === key);
  const lo = fs.reduce((a, x) => Math.min(a, x.minY), Infinity);
  const hi = fs.reduce((a, x) => Math.max(a, x.maxY), -Infinity);
  const feet = (lo - maxFrame.minY) * nScale;
  const crown = (hi - maxFrame.minY) * nScale;
  console.log(`  ${key.padEnd(7)} feet ${feet.toFixed(3)} -> crown ${crown.toFixed(3)}  (max span ${(crown - Math.min(feet,0)).toFixed(3)} m)`);
}
// idle first frame (what the game currently uses as row0) under the new scale
const idle0 = frames.find((x) => x.key === 'idle' && x.f === 0);
const idleCrown = (idle0.maxY - maxFrame.minY) * nScale;
const idleFeet = (idle0.minY - maxFrame.minY) * nScale;
console.log(`\n  idle t=0 (row0): feet ${idleFeet.toFixed(3)} -> crown ${idleCrown.toFixed(3)}  h=${(idleCrown-idleFeet).toFixed(3)} m`);
console.log(`  命中盒缩放系数 (站立) = ${((idleCrown-idleFeet)/1.75).toFixed(4)}`);
