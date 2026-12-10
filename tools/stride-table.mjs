// Offline stride table: the natural ground speed each BODY walks at when the
// slow-walk clip plays at rate 1. This is the number the authority's top speed
// must equal, per body kind, so the feet land where the body travels instead of
// the clock being sped up to fake a shared speed.
//
// Mirrors `enemyFleet.bake`: same sanitize -> parse -> makeTarget -> linkRig ->
// makeSampler -> measureGroundSpeed chain, so these are the numbers the browser
// computes for the same GLBs.
//
// Usage: node tools/stride-table.mjs [motionKey=walkSlow]
import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ENEMY_BODIES } from '../src/shared/enemies.js';
import { MOTIONS, MOTION_KEYS } from '../src/shared/motions.js';
import {
  linkRig, loadMotionRigs, makeSampler, makeTarget, measureGroundSpeed,
} from '../src/shared/zombiePose.js';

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

/** Drop albedos: GLTFLoader in Node has no ImageBitmap. */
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
const fetchGltf = async (url) => {
  const buf = sanitize(`public${url}`);
  return loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
};

const key = process.argv[2] ?? 'walkSlow';
const motions = await loadMotionRigs(fetchGltf);
const src = motions.get(key);
if (!src) throw new Error(`motion "${key}" not loaded; known: ${MOTION_KEYS.join(',')}`);

const BODY_FILES = ['body_man.glb', 'body_woman_1.glb', 'body_woman_2.glb'];
const BODY_RIGS = ['man', 'woman', 'woman'];

console.log(`[stride] clip ${key} "${src.clip.name}" ${src.duration.toFixed(2)}s`);
const table = [];
for (let kind = 1; kind <= BODY_FILES.length; kind++) {
  const body = ENEMY_BODIES[kind - 1];
  const gltf = await fetchGltf(`/models/zombie/${BODY_FILES[kind - 1]}`);
  gltf.scene.updateMatrixWorld(true);
  let mesh = null;
  gltf.scene.traverse((o) => { if (!mesh && o.isSkinnedMesh) mesh = o; });
  if (!mesh) throw new Error(`no skinned mesh in ${BODY_FILES[kind - 1]}`);
  const rootInv = gltf.scene.matrixWorld.clone().invert();
  const target = makeTarget(gltf.scene, rootInv, mesh.skeleton.bones,
    { rig: BODY_RIGS[kind - 1], height: body.bindHeight });
  const links = linkRig(target, src, BODY_RIGS[kind - 1]);
  const sampler = makeSampler(target, src, links);
  const g = measureGroundSpeed(src, target, links, sampler);
  const midScale = (body.heightMin + body.heightMax) / 2 / body.bindHeight;
  const world = g.speed * midScale;
  table.push(world);
  console.log(`[stride] kind ${kind} ${body.label.padEnd(8)} ground ${g.speed.toFixed(4)} (bind)  midScale ${midScale.toFixed(3)}  world ${world.toFixed(3)} m/s`);
}
console.log(`[stride] ENEMY_STRIDE_SPEED = [${table.map((v) => v.toFixed(2)).join(', ')}];`);
