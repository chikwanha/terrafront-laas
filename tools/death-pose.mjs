/**
 * P420 — where a corpse actually ends up.
 *
 * The ragdoll's contact layout and its centre of mass have to come from the
 * DEATH POSE, not from a standing body: once the clip has played, the mesh is a
 * prone silhouette, and a rigid body whose contact points assume "standing on
 * two feet" would either sink the torso or hover it. This tool evaluates the
 * last frame of every death clip on every body and prints the geometry the
 * client needs:
 *
 *   - centroid: the height of the body's mass centre above the mesh origin;
 *   - head / hands / feet offsets, in that centre-of-mass space;
 *   - the prone axis (pelvis -> head), so the solver can be told which way the
 *     body is lying.
 *
 * Usage: node tools/death-pose.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Vector3 } from 'three';
import { ENEMY_BODIES } from '../src/shared/enemies.js';
import {
  MOTIONS, MOTION_KEYS, framePose, linkRig, makeSampler, makeTarget,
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

const canon = (n) => String(n).toLowerCase().replace(/[^a-z0-9_]/g, '');

const motions = new Map();
for (const [key, def] of Object.entries(MOTIONS)) {
  const gltf = await load(join(ROOT, 'public/models/zombie/motions', def.file));
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const bones = [];
  scene.traverse((o) => { if (o.isBone) bones.push(o); });
  const clip = gltf.animations.find((c) => c.name === def.clip) ?? gltf.animations[0];
  const bindWorld = bones.map((b) => b.matrixWorld.clone());
  const bindPos = bones.map((b) => new Vector3().setFromMatrixPosition(b.matrixWorld));
  const lo = Math.min(...bindPos.map((p) => p.y));
  const hi = Math.max(...bindPos.map((p) => p.y));
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(clip).play();
  motions.set(key, {
    scene, bones, bindWorld, bindPos, clip, mixer, duration: clip.duration, loop: def.loop,
    height: Math.max(1e-3, hi - lo),
    byName: new Map(bones.map((b, i) => [canon(b.name), i])),
    pelvis: Math.max(0, bones.findIndex((b) => canon(b.name) === 'pelvis')),
  });
}

const JOINT_ALIAS = {
  head: ['head'],
  handL: ['hand_l', 'mixamoriglefthand_armature'],
  handR: ['hand_r', 'mixamorigrighthand_armature'],
  footL: ['foot_l', 'mixamorigleftfoot_armature'],
  footR: ['foot_r', 'mixamorigrightfoot_armature'],
  pelvis: ['pelvis', 'mixamorighips_armature'],
  chest: ['spine_03', 'mixamorigspine2_armature'],
};

const findJoint = (target, names) => {
  for (const n of names) {
    const i = target.byName.get(canon(n));
    if (i !== undefined) return i;
  }
  return -1;
};

const deathKeys = MOTION_KEYS.filter((k) => MOTIONS[k].slot === 'death');
const report = [];

for (let bi = 0; bi < ENEMY_BODIES.length; bi++) {
  const body = ENEMY_BODIES[bi];
  const gltf = await load(join(ROOT, 'public/models/zombie', BODY_URLS[bi]));
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const rootInv = scene.matrixWorld.clone().invert();
  const meshes = [];
  scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
  const target = makeTarget(scene, rootInv, meshes[0].skeleton.bones,
    { rig: BODY_RIGS[bi], height: body.bindHeight });
  const out = new Float32Array(target.boneCount * 16);

  console.log(`\n=== ${body.label} — bind ${body.bindHeight} m, ${target.boneCount} bones ===`);
  for (const key of deathKeys) {
    const src = motions.get(key);
    const links = linkRig(target, src, BODY_RIGS[bi]);
    const sampler = makeSampler(target, src, links);
    // One frame before the end: an one-shot clamps, and the very last sample is
    // where the authored pose sits.
    const t = Math.max(0, src.duration - 1e-3);
    framePose(src, target, links, sampler, t, out);

    const pos = sampler.pos;
    let minY = Infinity; let maxY = -Infinity;
    let minZ = Infinity; let maxZ = -Infinity;
    let minX = Infinity; let maxX = -Infinity;
    for (const p of pos) {
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    }
    const at = (i) => (i >= 0 ? pos[i] : new Vector3());
    const head = at(findJoint(target, JOINT_ALIAS.head));
    const chest = at(findJoint(target, JOINT_ALIAS.chest));
    const pelvis = at(findJoint(target, JOINT_ALIAS.pelvis));
    const handL = at(findJoint(target, JOINT_ALIAS.handL));
    const handR = at(findJoint(target, JOINT_ALIAS.handR));
    const footL = at(findJoint(target, JOINT_ALIAS.footL));
    const footR = at(findJoint(target, JOINT_ALIAS.footR));

    // Prone axis in the horizontal plane: pelvis -> head. Its length tells the
    // tool how flat the body really ended up.
    const axis = new Vector3().subVectors(head, footL).setY(0);
    const axisLen = axis.length();
    const axisDir = axisLen > 1e-4 ? axis.clone().normalize() : new Vector3(0, 0, 1);

    const row = {
      body: body.label, clip: key,
      bboxY: [minY, maxY], bboxZ: [minZ, maxZ], bboxX: [minX, maxX],
      head: head.toArray(), chest: chest.toArray(), pelvis: pelvis.toArray(),
      handL: handL.toArray(), handR: handR.toArray(),
      footL: footL.toArray(), footR: footR.toArray(),
      proneAxis: axisDir.toArray(), proneLength: axisLen,
    };
    report.push(row);
    console.log(`  ${key.padEnd(8)} y ${minY.toFixed(2)}..${maxY.toFixed(2)}  `
      + `z ${minZ.toFixed(2)}..${maxZ.toFixed(2)}  x ${minX.toFixed(2)}..${maxX.toFixed(2)}`);
    console.log(`           head y=${head.y.toFixed(2)} z=${head.z.toFixed(2)}  `
      + `pelvis y=${pelvis.y.toFixed(2)} z=${pelvis.z.toFixed(2)}  `
      + `footL y=${footL.y.toFixed(2)} z=${footL.z.toFixed(2)}  `
      + `axis ${axisDir.toArray().map((v) => v.toFixed(2)).join(',')} len ${axisLen.toFixed(2)}`);
  }
}

// Machine-readable copy for the constants in `client/ragdoll.ts`.
console.log('\n--- JSON ---');
console.log(JSON.stringify(report, null, 1));
