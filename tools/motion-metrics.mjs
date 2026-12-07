// Offline metrics for one or more motion GLBs: for every clip, the natural
// ground speed its feet imply, the stride it covers per cycle, and the vertical
// travel of the pelvis. These numbers are what the runtime divides by to make
// playback rate match the authority's move speed (no foot sliding).
//
// The rig is evaluated with three's AnimationMixer on its own skeleton, so the
// numbers are exactly the ones a browser build would see.
//
// Usage: node tools/motion-metrics.mjs <motion.glb> [more...]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { Vector3, Matrix4, AnimationMixer } from 'three';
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

/** Re-pack the GLB after dropping `images`/`textures` and material texture
 *  references. GLTFLoader in Node has no ImageBitmap, so any character file
 *  (which carries albedos) must be sanitised before parse. Motion files have no
 *  textures and need no surgery. */
function sanitize(path) {
  const { json, bin } = readGlb(path);
  if (!json.textures && !json.images) return readFileSync(path);
  delete json.images; delete json.textures; delete json.samplers;
  for (const m of json.materials ?? []) {
    delete m.pbrMetallicRoughness?.baseColorTexture;
    delete m.pbrMetallicRoughness?.metallicRoughnessTexture;
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = bin ? (4 - (bin.length % 4)) % 4 : 0;
  const total = 12 + 8 + jsonBytes.length + jsonPad + (bin ? 8 + bin.length + binPad : 0);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length + jsonPad, 12); out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.forEach((b, i) => { out[20 + i] = b; });
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
  if (bin) {
    let o = 20 + jsonBytes.length + jsonPad;
    out.writeUInt32LE(bin.length + binPad, o); out.writeUInt32LE(0x004e4942, o + 4);
    bin.forEach((b, i) => { out[o + 8 + i] = b; });
    for (let i = 0; i < binPad; i++) out[o + 8 + bin.length + i] = 0;
  }
  return out;
}

const loader = new GLTFLoader();
async function loadRig(path) {
  const buf = sanitize(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return loader.parseAsync(ab, '');
}

function boneBy(scene, name) {
  let hit = null;
  scene.traverse((o) => { if (!hit && o.isBone && o.name === name) hit = o; });
  return hit;
}

const FPS = 120;

for (const path of process.argv.slice(2)) {
  const gltf = await loadRig(path);
  const clip = gltf.animations[0];
  const root = gltf.scene;
  root.updateMatrixWorld(true);

  // Bind pose (no clip), normalised to the root's own frame.
  const bones = [];
  root.traverse((o) => { if (o.isBone) bones.push(o); });

  const mixer = new AnimationMixer(root);
  const action = mixer.clipAction(clip);
  action.play();

  const dur = clip.duration;
  const count = Math.max(2, Math.round(dur * FPS));
  const dt = dur / count;

  const csv = { t: [], pel: [], y: [], fl: [], fr: [] };
  const p = new Vector3();
  const pelvis = boneBy(root, 'pelvis') ?? boneBy(root, 'mixamorig:Hips_Armature');
  const fl = boneBy(root, 'foot_l') ?? boneBy(root, 'mixamorig:LeftFoot_Armature');
  const fr = boneBy(root, 'foot_r') ?? boneBy(root, 'mixamorig:RightFoot_Armature');
  const bl = boneBy(root, 'ball_l') ?? boneBy(root, 'mixamorig:LeftToeBase_Armature');

  for (let i = 0; i <= count; i++) {
    mixer.setTime(i * dt);
    root.updateMatrixWorld(true);
    const t = i * dt;
    csv.t.push(t);
    for (const [key, bone] of [['pel', pelvis], ['fl', fl], ['fr', fr]]) {
      if (!bone) continue;
      bone.getWorldPosition(p);
      csv[key].push(+p.x.toFixed(4));
      csv[key].push(+p.y.toFixed(4));
      csv[key].push(+p.z.toFixed(4));
    }
  }

  // Smallest-of-two-feet height per frame, and the horizontal travel of the
  // foot that is planted. A foot counts as planted when it is within 1.5 cm of
  // the lowest height the clip ever reaches.
  const footY = (arr) => arr.filter((_, i) => i % 3 === 1);
  const yAll = [...footY(csv.fl), ...footY(csv.fr)];
  const low = Math.min(...yAll);
  const high = Math.max(...yAll);
  const plantedBand = low + Math.max(0.015, (high - low) * 0.12);

  let travelZ = 0; let travelX = 0; let plantedFrames = 0;
  for (const arr of [csv.fl, csv.fr]) {
    for (let i = 1; i < arr.length / 3; i++) {
      const y0 = arr[(i - 1) * 3 + 1];
      const y1 = arr[i * 3 + 1];
      if (y0 > plantedBand || y1 > plantedBand) continue;
      travelZ += arr[i * 3 + 2] - arr[(i - 1) * 3 + 2];
      travelX += arr[i * 3] - arr[(i - 1) * 3];
      plantedFrames++;
    }
  }
  // The planted foot travels backwards relative to the body; the body therefore
  // advances by the same amount, so the natural ground speed is |travel|/time.
  const pedalTime = (plantedFrames / 2) * dt; // two feet share the frames
  const groundSpeed = pedalTime > 0 ? Math.hypot(travelX, travelZ) / pedalTime : 0;
  const stride = groundSpeed * dur;

  const pelvisZ = csv.pel.filter((_, i) => i % 3 === 2);
  const pelvisY = csv.pel.filter((_, i) => i % 3 === 1);
  const pelvisDrift = pelvisZ.length ? (pelvisZ[pelvisZ.length - 1] - pelvisZ[0]) : 0;
  const bob = pelvisY.length ? Math.max(...pelvisY) - Math.min(...pelvisY) : 0;

  console.log(`\n=== ${basename(path)} ===`);
  console.log(`clip "${clip.name}" dur=${dur.toFixed(4)}s frames=${count} bones=${bones.length}`);
  console.log(`foot Y ${low.toFixed(3)}..${high.toFixed(3)}  planted frames ${plantedFrames}/${2 * count}`);
  console.log(`foot travel over cycle: z=${travelZ.toFixed(3)} x=${travelX.toFixed(3)}  -> ground speed ${groundSpeed.toFixed(3)} m/s  stride ${stride.toFixed(3)} m/cycle`);
  console.log(`pelvis bob ${bob.toFixed(3)} m  forward drift over clip ${pelvisDrift.toFixed(3)} m`);
}
