// Offline check of the shared retarget: for every body and every clip slot,
// print the retargeted silhouette and the measured ground speed. These are the
// numbers the client bakes into its bone texture and divides move speed by, so
// if this table looks right, the foot-planting contract is right.
//
// Usage: node tools/zombie-metrics.mjs
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Quaternion, Vector3 } from 'three';
import { ENEMY_BODIES, ENEMY_SPEED, ENEMY_STRIDE_SPEED } from '../src/shared/enemies.js';
import {
  MOTIONS, MOTION_KEYS, framePose, linkRig, makeSampler, makeTarget, measureGroundSpeed,
} from '../src/shared/zombiePose.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BODY_URLS = ['body_man.glb', 'body_woman_1.glb', 'body_woman_2.glb'];
const BODY_RIGS = ['man', 'woman', 'woman'];

// GLTFLoader has no ImageBitmap in node: strip the texture references. The
// bones and the geometry are untouched, which is all the retarget needs.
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
for (const [key, def] of Object.entries((await import('../src/shared/zombiePose.js')).MOTIONS)) {
  const gltf = await load(join(ROOT, 'public/models/zombie/motions', def.file));
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const bones = [];
  scene.traverse((o) => { if (o.isBone) bones.push(o); });
  const clip = gltf.animations.find((c) => c.name === def.clip) ?? gltf.animations[0];
  const bindWorld = bones.map((b) => b.matrixWorld.clone());
  const bindPos = bones.map((b) => new Vector3().setFromMatrixPosition(b.matrixWorld));
  let hi = 0;
  for (const p of bindPos) hi = Math.max(hi, p.y);
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(clip).play();
  motions.set(key, {
    scene, bones, bindWorld, bindPos, clip, mixer, duration: clip.duration, loop: def.loop,
    height: Math.max(1e-3, hi - Math.min(...bindPos.map((p) => p.y))),
    byName: new Map(bones.map((b, i) => [b.canon = String(b.name).toLowerCase().replace(/[^a-z0-9_]/g, ''), i])),
    pelvis: Math.max(0, bones.findIndex((b) => String(b.name).toLowerCase() === 'pelvis')),
  });
}
void Matrix4; void Quaternion;

let k = 0;
for (const body of ENEMY_BODIES) {
  const gltf = await load(join(ROOT, 'public/models/zombie', BODY_URLS[k]));
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const rootInv = scene.matrixWorld.clone().invert();
  const meshes = [];
  scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
  const target = makeTarget(scene, rootInv, meshes[0].skeleton.bones, { rig: BODY_RIGS[k], height: body.bindHeight });
  // The body is DRAWN at `heightMin..heightMax`; this is the mid roll the rate
  // columns below assume.
  const drawnScale = ((body.heightMin + body.heightMax) / 2) / body.bindHeight;
  console.log(`\n=== ${body.label} (${BODY_URLS[k]}) bones=${target.boneCount} `
    + `bind=${body.bindHeight} roll ${body.heightMin}-${body.heightMax} `
    + `drawnScale~${drawnScale.toFixed(2)} ===`);
  // P390: walk the POOL, not four role slots. A role is a pool now, so the
  // question this table answers is "what does this clip cost each body", for
  // every clip a mob could actually be handed.
  for (let ci = 0; ci < MOTION_KEYS.length; ci++) {
    const key = MOTION_KEYS[ci];
    const def = MOTIONS[key];
    const src = motions.get(key);
    const links = linkRig(target, src, BODY_RIGS[k]);
    const sampler = makeSampler(target, src, links);
    const gs = measureGroundSpeed(src, target, links, sampler);
    // silhouette of the pose the slot holds at t=0 and at its midpoint
    const out = new Float32Array(target.boneCount * 16);
    // Joint positions come from `sampler.pos` (the FK result), NOT from the skin
    // matrix's translation column: `skin = [Rd·R_bind | p]·IBM`, so its 4th
    // column is `p` pushed through an inverse bind pose and reads as nonsense for
    // any bone whose IBM is not identity — that is where the old "-2.2 m" and
    // "+3.4 m" extremes came from. What we want here is "where did the retarget
    // put this joint, in the body's own bind space".
    let lo = Infinity; let hi = -Infinity;
    let loBone = -1; let hiBone = -1;
    // IK controls and weapon sockets are carried along by FK but weight no
    // vertices, and their bind offset is a control offset (0.5 m from the hand,
    // pointing wherever) — including them turns this column into noise.
    const helper = target.bones.map((b) => {
      const n = String(b.name).toLowerCase();
      return n.startsWith('ik_') || n.startsWith('socket') ? 1 : 0;
    });
    const n = Math.max(2, Math.round(src.duration * 12));
    for (let f = 0; f <= n; f++) {
      framePose(src, target, links, sampler, (f / n) * src.duration, out);
      for (let i = 0; i < target.boneCount; i++) {
        if (helper[i]) continue;
        const y = sampler.pos[i].y;
        if (y < lo) { lo = y; loBone = i; }
        if (y > hi) { hi = y; hiBone = i; }
      }
    }
    // Which bone holds the extreme matters: an unweighted IK helper can sit
    // anywhere without moving a vertex, and reading its Y as "the body stretches"
    // sends the next person hunting a retarget bug that does not exist.
    const boneName = (i) => (i < 0 ? '?'
      : `${String(target.bones[i].name)}@bind${target.bindPos[i].y.toFixed(2)}`);
    // In-game rate is `speed / (ground * drawnScale)` — the clip's own ground
    // advance has to be scaled up with the drawn body. Printing `speed/ground`
    // alone (what this column used to do) overstates the small woman by 2.35×
    // and reads as "she is pinned at the clamp" when she is nowhere near it.
    // Only a locomotion clip has a meaningful ground speed; a one-shot's is foot
    // slide measured by accident and its rate column would be noise.
    const locomotion = def.slot === 'walk' || def.slot === 'stride' || def.slot === 'sprint';
    const rateAt = (v) => (locomotion && gs.speed > 1e-4 ? (v / (gs.speed * drawnScale)).toFixed(2) : '-');
    // P404: a `walk` (慢走) clip draws at ENEMY_SPEED, a `stride` (标准) clip at
    // ENEMY_STRIDE_SPEED. Both must land near 1 (and inside the 0.35..3.2 clamp)
    // or the feet slide by construction.
    const rateWalk = rateAt(ENEMY_SPEED);
    const rateStride = rateAt(ENEMY_STRIDE_SPEED);
    console.log(`  ${String(ci).padStart(2)} ${(def.slot ?? '-').padEnd(7)} ${key.padEnd(9)} dur=${src.duration.toFixed(3)}s loop=${src.loop ? 'y' : 'n'}`
      + `  feetY ${gs.low.toFixed(3)}..${gs.high.toFixed(3)}  ground=${gs.speed.toFixed(3)} u/s`
      + `  rate@${ENEMY_SPEED}=${rateWalk} rate@${ENEMY_STRIDE_SPEED}=${rateStride}  jointY ${lo.toFixed(3)}..${hi.toFixed(3)}`
      + ` (${boneName(loBone)} / ${boneName(hiBone)})`
      + `  links=${links.filter((v) => v >= 0).length}/${target.boneCount}`);
  }
  k++;
}
