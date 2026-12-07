/**
 * P387: measure a zombie GLB before wiring it in.
 *
 * Prints, in the exact space `enemyFleet` bakes in (root-relative, node scale
 * dropped, 4-influence skinning):
 *   - the BIND bbox (what a modelling tool reports = the T-pose height)
 *   - every clip's frame heights, so we can see which clip starts standing
 *   - the tallest posed frame
 *   - after normalising to `--target`, what each clip actually draws at
 *
 * Usage: node tools/scan-body-frames.mjs public/models/zombie/zombie_woman_hard.glb [target]
 */
import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Quaternion, Vector3 } from 'three/webgpu';

const FPS = 15;
const file = process.argv[2] ?? 'public/models/zombie/zombie_woman_hard.glb';
const target = Number(process.argv[3] ?? 0) || 0;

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
const gltf = await new Promise((res, rej) =>
  new GLTFLoader().parse(stripTextures(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), '', res, rej));

const scene = gltf.scene;
scene.updateMatrixWorld(true);
const rootInv = scene.matrixWorld.clone().invert();

const meshes = [];
scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
if (!meshes.length) throw new Error('no skinned mesh');

// --- bind bbox: node transform minus scale, exactly like enemyFleet ---
let bl = [Infinity, -Infinity], bx = [Infinity, -Infinity], bz = [Infinity, -Infinity];
const verts = [];
for (const mesh of meshes) {
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  mesh.matrixWorld.decompose(p, q, s);
  const m = new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p, q, new Vector3(1, 1, 1)));
  const pos = mesh.geometry.getAttribute('position');
  const si = mesh.geometry.getAttribute('skinIndex');
  const sw = mesh.geometry.getAttribute('skinWeight');
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(m);
    bl[0] = Math.min(bl[0], v.y); bl[1] = Math.max(bl[1], v.y);
    bx[0] = Math.min(bx[0], v.x); bx[1] = Math.max(bx[1], v.x);
    bz[0] = Math.min(bz[0], v.z); bz[1] = Math.max(bz[1], v.z);
    verts.push({ x: v.x, y: v.y, z: v.z,
      j: [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)],
      w: [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)] });
  }
}
const bindH = bl[1] - bl[0];
console.log(`file            ${file}`);
console.log(`parts           ${meshes.length}  verts ${verts.length}  bones ${meshes[0].skeleton.bones.length}`);
console.log(`BIND bbox       y ${bl[0].toFixed(6)} .. ${bl[1].toFixed(6)}  height ${bindH.toFixed(6)}`);
console.log(`                x ${bx[0].toFixed(3)} .. ${bx[1].toFixed(3)}   z ${bz[0].toFixed(3)} .. ${bz[1].toFixed(3)}`);
console.log(`clips           ${gltf.animations.map((c) => c.name).join(' | ')}`);

const bones = meshes[0].skeleton.bones;
const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());
const mats = bones.map(() => new Matrix4());
const mixer = new AnimationMixer(scene);

function poseBounds() {
  scene.updateMatrixWorld(true);
  for (let b = 0; b < bones.length; b++) {
    mats[b].multiplyMatrices(rootInv, bones[b].matrixWorld).multiply(bindInv[b]);
  }
  let mnY = Infinity, mxY = -Infinity, mnX = Infinity, mxX = -Infinity, mnZ = Infinity, mxZ = -Infinity;
  for (const v of verts) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) {
      const w = v.w[k]; if (w <= 0) continue;
      const e = mats[v.j[k]].elements;
      x += (e[0] * v.x + e[4] * v.y + e[8] * v.z + e[12]) * w;
      y += (e[1] * v.x + e[5] * v.y + e[9] * v.z + e[13]) * w;
      z += (e[2] * v.x + e[6] * v.y + e[10] * v.z + e[14]) * w;
    }
    if (y < mnY) mnY = y; if (y > mxY) mxY = y;
    if (x < mnX) mnX = x; if (x > mxX) mxX = x;
    if (z < mnZ) mnZ = z; if (z > mxZ) mxZ = z;
  }
  return { mnY, mxY, mnX, mxX, mnZ, mxZ, h: mxY - mnY };
}

const rows = [];
for (const clip of gltf.animations) {
  const count = Math.ceil(clip.duration * FPS) + 1;
  mixer.stopAllAction();
  const action = mixer.clipAction(clip);
  action.setLoop(2200, 1); // LoopOnce
  action.clampWhenFinished = true;
  action.play();
  let first = null, top = null;
  for (let f = 0; f < count; f++) {
    mixer.setTime(f / FPS);
    const b = poseBounds();
    if (f === 0) first = b;
    if (!top || b.h > top.h) top = { ...b, f };
  }
  rows.push({ name: clip.name, dur: clip.duration, first, top });
  mixer.stopAllAction();
}

console.log(`\nclip                      dur   first-frame h   tallest frame h (idx)`);
for (const r of rows) {
  console.log(`  ${r.name.padEnd(24)} ${r.dur.toFixed(3)}   ${r.first.h.toFixed(4)}`
    + `   ${r.top.h.toFixed(4)} (f${r.top.f}, y ${r.top.mnY.toFixed(3)}..${r.top.mxY.toFixed(3)})`);
}

const tallest = rows.reduce((a, r) => (r.top.h > a.top.h ? r : a), rows[0]);
if (target > 0) {
  const k = target / bindH;
  console.log(`\nnormalised to target ${target} m (uScale = ${k.toFixed(6)}), then feet-pinned:`);
  for (const r of rows) {
    console.log(`  ${r.name.padEnd(24)} first ${((r.first.h) * k).toFixed(4)} m   tallest ${(r.top.h * k).toFixed(4)} m`);
  }
  console.log(`  tallest frame overall: ${(tallest.top.h * k).toFixed(4)} m  (${tallest.name})`);
}
