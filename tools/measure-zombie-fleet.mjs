/**
 * Reproduces enemyFleet.loadAssets() + the skinning shader in pure Node and
 * prints the silhouette the GAME ACTUALLY DRAWS.
 *
 * Why: the fleet normalises the geometry from the BIND pose bbox, then the
 * vertex shader skins the already-scaled vertices (`boneMat * positionLocal`).
 * Those two steps do not commute, and the bind pose is a T-pose — so the drawn
 * body is neither 1.75 m tall nor centred where the authority's hit tiers
 * assume. This prints both the "as drawn" and the "skinned-then-normalised"
 * silhouette so the hit boxes can be laid out against the truth.
 *
 *   node tools/measure-zombie-fleet.mjs
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Quaternion, Vector3 } from 'three/webgpu';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const MODEL = join(ROOT, 'public', 'models', 'zombie', 'zombie_lod.glb');
const ANIMS = join(ROOT, 'public', 'models', 'zombie', 'zombie_anim.glb');
const ENEMY_HEIGHT = 1.75;

function stripTextures(buf) {
  const dv = new DataView(buf);
  const jsonLen = dv.getUint32(12, true);
  let json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  delete json.images; delete json.textures; delete json.samplers;
  for (const m of json.materials ?? []) {
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  let str = JSON.stringify(json);
  while (str.length % 4 !== 0) str += ' ';
  const bytes = new TextEncoder().encode(str);
  const rest = new Uint8Array(buf, 20 + jsonLen);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length);
  const odv = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0);
  odv.setUint32(8, out.length, true);
  odv.setUint32(12, bytes.length, true);
  odv.setUint32(16, 0x4e4f534a, true);
  out.set(bytes, 20);
  out.set(rest, 20 + bytes.length);
  return out.buffer;
}
const load = (file) => {
  const raw = readFileSync(file);
  const l = new GLTFLoader();
  return new Promise((res, rej) => l.parse(stripTextures(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), '', res, rej));
};

const gltf = await load(MODEL);
const animGltf = await load(ANIMS);
const clips = new Map();
for (const c of [...gltf.animations, ...animGltf.animations]) clips.set(c.name, c);

const scene = gltf.scene;
scene.updateMatrixWorld(true);
const rootInv = scene.matrixWorld.clone().invert();

// ---- bake every mesh into root space, exactly like the fleet ----------------
const meshes = [];
scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
const verts = [];  // {x,y,z, j:[4], w:[4]}
for (const mesh of meshes) {
  const g = mesh.geometry;
  // P373: match enemyFleet.offlineNodeTransform() — the skinned-mesh node's own
  // scale is IGNORED (glTF spec), only rotation+translation are baked. Using the
  // raw matrixWorld here inflated every vertex by that 1.24 and made the printed
  // silhouette 24 % wider than what the game draws.
  const t = new Matrix4().compose(
    new Vector3().setFromMatrixPosition(mesh.matrixWorld),
    new Quaternion().setFromRotationMatrix(mesh.matrixWorld),
    new Vector3(1, 1, 1),
  );
  const m = new Matrix4().multiplyMatrices(rootInv, t);
  const p = g.getAttribute('position');
  const si = g.getAttribute('skinIndex');
  const sw = g.getAttribute('skinWeight');
  const v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).applyMatrix4(m);
    verts.push({
      x: v.x, y: v.y, z: v.z,
      j: [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)],
      w: [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)],
    });
  }
}
let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
for (const v of verts) {
  bMinX = Math.min(bMinX, v.x); bMaxX = Math.max(bMaxX, v.x);
  bMinY = Math.min(bMinY, v.y); bMaxY = Math.max(bMaxY, v.y);
  bMinZ = Math.min(bMinZ, v.z); bMaxZ = Math.max(bMaxZ, v.z);
}
const scale = ENEMY_HEIGHT / (bMaxY - bMinY);
const cx = (bMinX + bMaxX) / 2;
const cz = (bMinZ + bMaxZ) / 2;
console.log(`[bind] verts=${verts.length} bbox y ${bMinY.toFixed(3)}..${bMaxY.toFixed(3)} (h=${(bMaxY - bMinY).toFixed(3)}) x[${bMinX.toFixed(2)},${bMaxX.toFixed(2)}] z[${bMinZ.toFixed(2)},${bMaxZ.toFixed(2)}]`);
console.log(`[bind] fleet normalisation: scale=${scale.toFixed(4)} centre=(${cx.toFixed(3)}, ${bMinY.toFixed(3)}, ${cz.toFixed(3)})`);

// ---- skeleton: fleet-style bind inverses from the reference silhouette -----
const bones = meshes[0].skeleton.bones;
const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());

const armature = meshes[0];
function poseAt(name, t) {
  const mixer = new AnimationMixer(scene);
  const clip = clips.get(name);
  if (!clip) throw new Error(`clip ${name} missing`);
  mixer.clipAction(clip).play();
  mixer.setTime(t);
  scene.updateMatrixWorld(true);
  const out = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[bones.indexOf(b)]));
  for (const m of meshes) m.skeleton.update();
  return out;
}
// boneMatrices straight from the skeleton (same thing the bake loop builds)
function boneMats() {
  const list = [];
  for (let i = 0; i < bones.length; i++) {
    list.push(new Matrix4().multiplyMatrices(rootInv, bones[i].matrixWorld).multiply(bindInv[i]));
  }
  return list;
}

const tmp = new Matrix4();
const acc = new Vector4Lite();
function Vector4Lite() {
  return { x: 0, y: 0, z: 0, w: 0,
    clear() { this.x = 0; this.y = 0; this.z = 0; this.w = 0; return this; },
    addScaled(m, v, w) {
      const e = m.elements;
      this.x += (e[0] * v.x + e[4] * v.y + e[8] * v.z + e[12]) * w;
      this.y += (e[1] * v.x + e[5] * v.y + e[9] * v.z + e[13]) * w;
      this.z += (e[2] * v.x + e[6] * v.y + e[10] * v.z + e[14]) * w;
      this.w += w;
      return this;
    } };
}

/**
 * @param mode 'fleet'   = skin(normalise(v_bind)) with the OLD bind-bbox
 *                        normalisation — what the game drew before P372
 *             'correct' = normalise-by-bind(skin(v_bind)) — physical order, old
 *                        scale
 *             'posed'   = normalise-by-POSED-bbox(skin(v_bind)) — P372, i.e.
 *                        what the game draws now (feet at 0, 1.75 m tall)
 */
function report(label, name, t, mode) {
  poseAt(name, t);
  const mats = boneMats();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const pts = [];
  // Pass 1 for 'posed': skin in bind space, find the posed bbox, then normalise.
  let ps = 1; let pcx = 0; let pcz = 0; let pminY = 0;
  if (mode === 'posed') {
    let a0X = Infinity, a1X = -Infinity, a0Y = Infinity, a1Y = -Infinity, a0Z = Infinity, a1Z = -Infinity;
    for (const v of verts) {
      acc.clear();
      for (let k = 0; k < 4; k++) {
        const w = v.w[k];
        if (w <= 0.0001) continue;
        acc.addScaled(mats[v.j[k]], v, w);
      }
      a0X = Math.min(a0X, acc.x); a1X = Math.max(a1X, acc.x);
      a0Y = Math.min(a0Y, acc.y); a1Y = Math.max(a1Y, acc.y);
      a0Z = Math.min(a0Z, acc.z); a1Z = Math.max(a1Z, acc.z);
    }
    ps = ENEMY_HEIGHT / (a1Y - a0Y);
    pcx = (a0X + a1X) * 0.5;
    pcz = (a0Z + a1Z) * 0.5;
    pminY = a0Y;
  }
  for (const v of verts) {
    // normalised bind-space vertex (what lives in the GPU buffer)
    const nx = (v.x - cx) * scale;
    const ny = (v.y - bMinY) * scale;
    const nz = (v.z - cz) * scale;
    acc.clear();
    for (let k = 0; k < 4; k++) {
      const w = v.w[k];
      if (w <= 0.0001) continue;
      acc.addScaled(mats[v.j[k]], { x: mode === 'fleet' ? nx : v.x, y: mode === 'fleet' ? ny : v.y, z: mode === 'fleet' ? nz : v.z }, w);
    }
    let X = acc.x, Y = acc.y, Z = acc.z;
    if (mode === 'correct') { X = (acc.x - cx) * scale; Y = (acc.y - bMinY) * scale; Z = (acc.z - cz) * scale; }
    if (mode === 'posed') { X = (acc.x - pcx) * ps; Y = (acc.y - pminY) * ps; Z = (acc.z - pcz) * ps; }
    pts.push([X, Y, Z]);
    minX = Math.min(minX, X); maxX = Math.max(maxX, X);
    minY = Math.min(minY, Y); maxY = Math.max(maxY, Y);
    minZ = Math.min(minZ, Z); maxZ = Math.max(maxZ, Z);
  }
  const band = new Map();
  for (const [X, Y, Z] of pts) {
    const key = Math.max(0, Math.min(Math.floor(Y / 0.05), Math.floor(ENEMY_HEIGHT / 0.05) - 1));
    const b = band.get(key) ?? { hw: 0, zb: 0, zf: 0, n: 0 };
    b.hw = Math.max(b.hw, Math.abs(X));
    b.zb = Math.min(b.zb, Z);
    b.zf = Math.max(b.zf, Z);
    b.n++;
    band.set(key, b);
  }
  console.log(`\n=== ${label} : ${mode} — drawn height ${(maxY - minY).toFixed(3)} m, feet y=${minY.toFixed(3)}, `
    + `x[${minX.toFixed(2)},${maxX.toFixed(2)}] z[${minZ.toFixed(2)},${maxZ.toFixed(2)}] ===`);
  console.log('   y(m)  halfW   depth   back   front  verts');
  for (const key of [...band.keys()].sort((a, b) => a - b)) {
    const b = band.get(key);
    console.log(`  ${((key + 0.5) * 0.05).toFixed(2).padStart(5)}  ${b.hw.toFixed(3).padStart(6)}  `
      + `${(b.zf - b.zb).toFixed(3).padStart(6)}  ${b.zb.toFixed(3).padStart(6)}  ${b.zf.toFixed(3).padStart(6)}  ${String(b.n).padStart(5)}`);
  }
  void tmp; void armature;
}

report('idle t=0 (old, bind-scaled)', 'zombie_idle_loop_fit', 0, 'fleet');
report('idle t=0 (P372 as drawn)', 'zombie_idle_loop_fit', 0, 'posed');
report('walk t=0.4 (P372 as drawn)', 'zombie_walk_fwd_loop_fit', 0.4, 'posed');
report('attack hit-frame (P372 as drawn)', 'zombie attack_fit', 2.53 * 0.32, 'posed');
