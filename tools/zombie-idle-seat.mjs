/**
 * P390 — does a mob still stand on the ground when its idle is not the first
 * one in the pool?
 *
 * `uOffset` (which plants the sole at y = 0 and centres the body) is computed
 * from ONE idle frame per body — the pool head. A mob picks its idle by id, so
 * two thirds of the crowd stands in a pose that offset was not measured on.
 * This prints, per body, every idle clip's frame-0 sole height and pelvis
 * offset in the space `uOffset` is applied to. Anything within a couple of
 * centimetres is invisible; anything larger means the offset has to become
 * per-clip (a new instance lane, which the 8-attribute budget does not have).
 *
 * Usage: node tools/zombie-idle-seat.mjs
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Vector3 } from 'three';
import { ENEMY_BODIES } from '../src/shared/enemies.js';
import {
  MOTIONS, MOTION_KEYS, SLOT_CLIPS, framePose, linkRig, makeSampler, makeTarget,
} from '../src/shared/zombiePose.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BODY_URLS = ['body_man.glb', 'body_woman_1.glb', 'body_woman_2.glb'];
const BODY_RIGS = ['man', 'woman', 'woman'];

function stripTextures(path) {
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
  delete json.images; delete json.textures; delete json.samplers;
  for (const m of json.materials ?? []) {
    delete m.pbrMetallicRoughness?.baseColorTexture;
    delete m.pbrMetallicRoughness?.metallicRoughnessTexture;
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  const jb = new TextEncoder().encode(JSON.stringify(json));
  const jp = (4 - (jb.length % 4)) % 4;
  const bp = bin ? (4 - (bin.length % 4)) % 4 : 0;
  const total2 = 12 + 8 + jb.length + jp + (bin ? 8 + bin.length + bp : 0);
  const out = Buffer.alloc(total2);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total2, 8);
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
  const b = stripTextures(p);
  return loader.parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
};

const motions = new Map();
for (const [key, def] of Object.entries(MOTIONS)) {
  const gltf = await load(join(ROOT, 'public/models/zombie/motions', def.file));
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const bones = [];
  scene.traverse((o) => { if (o.isBone) bones.push(o); });
  const clip = def.clip
    ? gltf.animations.find((c) => c.name === def.clip)
    : gltf.animations[0];
  const bindWorld = bones.map((b) => b.matrixWorld.clone());
  const bindPos = bones.map((b) => new Vector3().setFromMatrixPosition(b.matrixWorld));
  let lo = Infinity; let hi = -Infinity;
  for (const p of bindPos) { lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); }
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(clip).play();
  motions.set(key, {
    scene, bones, bindWorld, bindPos, clip, mixer,
    duration: clip.duration, loop: def.loop,
    height: Math.max(1e-3, hi - lo),
    byName: new Map(bones.map((b, i) => [String(b.name).toLowerCase().replace(/[^a-z0-9_]/g, ''), i])),
    pelvis: Math.max(0, bones.findIndex((b) => String(b.name).toLowerCase() === 'pelvis')),
  });
}

const canon = (s) => String(s).toLowerCase().replace(/[^a-z0-9_]/g, '');
let k = 0;
for (const body of ENEMY_BODIES) {
  const gltf = await load(join(ROOT, 'public/models/zombie', BODY_URLS[k]));
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const rootInv = scene.matrixWorld.clone().invert();
  const meshes = [];
  scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
  const target = makeTarget(scene, rootInv, meshes[0].skeleton.bones,
    { rig: BODY_RIGS[k], height: body.bindHeight });
  const drawnScale = ((body.heightMin + body.heightMax) / 2) / body.bindHeight;
  // The two bones whose tips are the sole, and the pelvis whose x/z the offset
  // centres. Retargeted FK positions, in the same bind space uOffset works in.
  const soleIdx = target.bones
    .map((b, i) => (/(ball|toebase)/.test(canon(b.name)) ? i : -1))
    .filter((i) => i >= 0);
  const pelvisIdx = Math.max(0, target.bones.findIndex((b) => canon(b.name) === 'pelvis'));
  const headIdx = target.bones.findIndex((b) => /(head|neck)/.test(canon(b.name)));

  console.log(`\n=== ${body.label} bind=${body.bindHeight} drawnScale=${drawnScale.toFixed(2)} `
    + `soleBones=${soleIdx.map((i) => canon(target.bones[i].name)).join(',')} ===`);
  const out = new Float32Array(target.boneCount * 16);
  for (const ci of SLOT_CLIPS.idle) {
    const key = MOTION_KEYS[ci];
    const src = motions.get(key);
    const links = linkRig(target, src, BODY_RIGS[k]);
    const sampler = makeSampler(target, src, links);
    framePose(src, target, links, sampler, 0, out);
    const p = sampler.pos;
    const sole = soleIdx.length ? Math.min(...soleIdx.map((i) => p[i].y)) : 0;
    const head = headIdx >= 0 ? p[headIdx].y : 0;
    const pel = p[pelvisIdx];
    console.log(`  ${String(ci).padStart(2)} ${key.padEnd(8)} f0 sole=${(sole * drawnScale).toFixed(3)} `
      + `head=${(head * drawnScale).toFixed(3)} pelvis=(${(pel.x * drawnScale).toFixed(3)}, `
      + `${(pel.z * drawnScale).toFixed(3)})`);
  }
  k++;
}
console.log('\n`uOffset` is measured on the FIRST idle only; compare the sole column.');
