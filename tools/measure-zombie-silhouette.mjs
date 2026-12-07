/**
 * Measures the ACTUAL rendered zombie silhouette so the authority's hit boxes
 * can be laid out against the model instead of against guesswork.
 *
 * Pure Node — no browser, no GPU. The GLB is parsed twice:
 *   1. raw pass: strip image/texture references out of the JSON chunk (the
 *      loader would need a DOM Image to decode the atlas, and we only want
 *      geometry) and hand the patched buffer to GLTFLoader.parse;
 *   2. skin pass: pose the bind skeleton with the idle clip at t = 0 and 0.6 s,
 *      apply bone transforms to every vertex, and histogram the result.
 *
 * Output, per 5 cm height band: the horizontal half-extents (|x| width, z depth)
 * of the posed mesh. NOTE the space: these numbers still include the GLB's own
 * mesh-node scale (1.24) — the renderer drops it (P372), so the drawn body is
 * these values divided by 1.24. Use measure-zombie-fleet.mjs for the silhouette
 * the player actually sees.
 *
 *   node tools/measure-zombie-silhouette.mjs
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Vector3 } from 'three/webgpu';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const MODEL = join(ROOT, 'public', 'models', 'zombie', 'zombie_lod.glb');
const ANIMS = join(ROOT, 'public', 'models', 'zombie', 'zombie_anim.glb');

/** Drop images / textures / samplers so the loader never touches an <img>. */
function stripTextures(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
  const jsonLen = dv.getUint32(12, true);
  const jsonType = dv.getUint32(16, true);
  if (jsonType !== 0x4e4f534a) throw new Error('first chunk is not JSON');
  let json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  delete json.images;
  delete json.textures;
  delete json.samplers;
  for (const m of json.materials ?? []) {
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
    delete m.normalTexture;
    delete m.occlusionTexture;
    delete m.emissiveTexture;
  }
  let str = JSON.stringify(json);
  while (str.length % 4 !== 0) str += ' ';
  const bytes = new TextEncoder().encode(str);
  const rest = new Uint8Array(buf, 20 + jsonLen);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length);
  const odv = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0);
  odv.setUint32(8, out.length, true); // total file length in the GLB header
  odv.setUint32(12, bytes.length, true);
  odv.setUint32(16, 0x4e4f534a, true);
  out.set(bytes, 20);
  out.set(rest, 20 + bytes.length);
  return out.buffer;
}

const load = (file) => {
  const raw = readFileSync(file);
  const patched = stripTextures(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const loader = new GLTFLoader();
  return new Promise((res, rej) => loader.parse(patched, '', res, rej));
};
const gltf = await load(MODEL);
const animGltf = await load(ANIMS);
gltf.animations = [...gltf.animations, ...animGltf.animations];

const scene = gltf.scene;
scene.updateMatrixWorld(true);
const meshes = [];
let skinned = null;
scene.traverse((o) => {
  if (o.isSkinnedMesh) { meshes.push(o); if (!skinned) skinned = o; }
});
if (!skinned) throw new Error('no skinned mesh');
console.log(`[mesh] skinned meshes=${meshes.length} verts=${skinned.geometry.getAttribute('position').count} clips=${gltf.animations.map((a) => `${a.name}@${a.duration.toFixed(2)}`).join(', ')}`);

// Normalise exactly like enemyFleet.loadAssets(): shift feet to y=0, centre x/z,
// scale so the total height is ENEMY_HEIGHT (1.75).
const ENEMY_HEIGHT = 1.75;
const bb = skinned.geometry.boundingBox ?? (skinned.geometry.computeBoundingBox(), skinned.geometry.boundingBox);
const pre = { minY: bb.min.y, maxY: bb.max.y, height: bb.max.y - bb.min.y };
console.log(`[mesh] bind bbox y ${pre.minY.toFixed(3)}..${pre.maxY.toFixed(3)} height ${pre.height.toFixed(3)}`);

function pose(timeSec, clipName) {
  if (timeSec < 0) {
    // Bind pose.
    scene.updateMatrixWorld(true);
    for (const m of meshes) m.skeleton.update();
    return;
  }
  // ONE clip at a time — the fleet's bake does the same. Playing every clip
  // together (the first version of this tool) makes the last writer win per
  // bone, which produced a 2.09 m "idle" that never existed on screen.
  const clip = gltf.animations.find((c) => c.name === clipName) ?? gltf.animations.find((c) => /idle/i.test(c.name));
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(clip).play();
  mixer.setTime(0);
  mixer.setTime(timeSec);
  scene.updateMatrixWorld(true);
  for (const m of meshes) m.skeleton.update();
}

function measure(label, timeSec, clipName = '') {
  pose(timeSec, clipName);
  const v = new Vector3();
  const px = [];
  const py = [];
  const pz = [];
  for (const m of meshes) {
    const p = m.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      m.applyBoneTransform(i, v);
      v.applyMatrix4(m.matrixWorld);
      px.push(v.x); py.push(v.y); pz.push(v.z);
    }
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < py.length; i++) {
    if (px[i] < minX) minX = px[i];
    if (px[i] > maxX) maxX = px[i];
    if (py[i] < minY) minY = py[i];
    if (py[i] > maxY) maxY = py[i];
    if (pz[i] < minZ) minZ = pz[i];
    if (pz[i] > maxZ) maxZ = pz[i];
  }
  const k = ENEMY_HEIGHT / (maxY - minY);
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const band = new Map();
  for (let i = 0; i < py.length; i++) {
    // Same normalisation the renderer applies: centre x/z on the bbox, feet at 0,
    // scale so the posed silhouette is exactly ENEMY_HEIGHT.
    const X = (px[i] - cx) * k;
    const Y = (py[i] - minY) * k;
    const Z = (pz[i] - cz) * k;
    const key = Math.min(Math.floor(Y / 0.05), Math.floor(ENEMY_HEIGHT / 0.05));
    const b = band.get(key) ?? { hw: 0, zf: 0, zb: 0, xl: 0, xr: 0, n: 0 };
    b.hw = Math.max(b.hw, Math.abs(X));
    b.zf = Math.max(b.zf, Z);   // forward (+Z is the rig's facing before the PI flip)
    b.zb = Math.min(b.zb, Z);
    b.xr = Math.max(b.xr, X);
    b.xl = Math.min(b.xl, X);
    b.n++;
    band.set(key, b);
  }
  console.log(`\n=== ${label} verts=${py.length} posed height ${(maxY - minY).toFixed(3)} m (x${k.toFixed(3)}), `
    + `bbox x[${minX.toFixed(2)},${maxX.toFixed(2)}] z[${minZ.toFixed(2)},${maxZ.toFixed(2)}] ===`);
  console.log('   y(m)  halfW   depth   back    front  verts');
  for (const key of [...band.keys()].sort((a, b) => a - b)) {
    const b = band.get(key);
    console.log(`  ${((key + 0.5) * 0.05).toFixed(2).padStart(5)}  ${b.hw.toFixed(3).padStart(6)}  `
      + `${(b.zf - b.zb).toFixed(3).padStart(6)}  ${b.zb.toFixed(3).padStart(6)}  ${b.zf.toFixed(3).padStart(6)}  ${String(b.n).padStart(5)}`);
  }
}

const idle = gltf.animations.find((a) => /idle/i.test(a.name)) ?? gltf.animations[0];
console.log(`[pose] using clip "${idle?.name}"`);
measure('BIND POSE (T-pose, NOT what is drawn)', -1);
measure('idle t=0', 0, 'zombie_idle_loop_fit');
measure('idle t=0.6', 0.6, 'zombie_idle_loop_fit');
const atk = gltf.animations.find((a) => /attack/i.test(a.name));
if (atk) measure('attack @ hit frame', atk.duration * 0.32, atk.name);
const walk = gltf.animations.find((a) => /walk_fwd/i.test(a.name));
if (walk) measure('walk @ 0.4 s', 0.4, walk.name);
console.log('\nNOTE: enemyFleet normalises the POSED idle frame — see '
  + 'measure-zombie-fleet.mjs for the silhouette actually drawn after P372.');
void Matrix4;
