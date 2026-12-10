// Offline continuity audit for the PLAYER fire path (P433 candidate): does the
// hand pose jump at the fire crossfade boundaries, or inside the clips?
//
// The runtime crossfades (FIRE_FADE = 0.05 s ≈ 3 frames):
//   shot start : aim -> firing rifle_fit        (standing)
//   shot end   : firing rifle_fit -> aim/idle   (standing, window 0.32 s,
//                                                 clip 0.27 s, clamped tail)
//   P415 move  : fireUpper = upper half of Firing Rifle_fit, LoopRepeat,
//                fade in/out 0.05 s over the aimWalk legs base.
// Any big pose gap across those boundaries reads on screen as the reported
// "hand twitches once after firing".
//
// Usage: node tools/diag-fire-clip-continuity.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { Vector3, Quaternion, AnimationMixer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MODEL = 'public/models/soldier_v2/soldier.glb';
const ANIM = 'public/models/soldier_v2/anim.glb';
const FPS = 120;
const HAND = /^mixamorigRightHand_\d+$/;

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
  }
  return out;
}
const loader = new GLTFLoader();
async function loadRig(path) {
  const buf = sanitize(path);
  // Self-check + file roundtrip: the in-memory ArrayBuffer path hit a flaky
  // JSON.parse inside GLTFBinaryExtension once (identical bytes parsed fine
  // standalone), so pin it down through a temp file instead of guessing.
  const tmp = new URL(`file://${process.env.TEMP ?? '/tmp'}/tf-clip-audit-${path.replaceAll(/[\\/]/g, '_')}.glb`);
  writeFileSync(tmp, buf);
  const reread = readFileSync(tmp);
  const chunkLen = reread.readUInt32LE(12);
  const text = new TextDecoder().decode(reread.subarray(20, 20 + chunkLen));
  try { JSON.parse(text); } catch (e) {
    throw new Error(`sanitized ${path}: own self-check failed: ${e.message} (chunkLen=${chunkLen}, jsonLen=${Buffer.byteLength(text)})`);
  }
  const ab = reread.buffer.slice(reread.byteOffset, reread.byteOffset + reread.byteLength);
  return loader.parseAsync(ab, '');
}

const model = await loadRig(MODEL);
const anim = await loadRig(ANIM);
const root = model.scene;
root.updateMatrixWorld(true);
const bones = [];
root.traverse((o) => { if (o.isBone) bones.push(o); });
const hand = bones.find((b) => HAND.test(b.name)) ?? null;
console.log(`bones=${bones.length} hand=${hand ? hand.name : 'MISSING'}`);
console.log('clips:', anim.animations.map((c) => `${c.name} (${c.duration.toFixed(3)}s, ${c.tracks.length} tracks)`).join('\n  '));

const mixer = new AnimationMixer(root);
const pick = (name) => {
  const c = anim.animations.find((x) => x.name === name)
    ?? anim.animations.find((x) => x.name.toLowerCase().includes(name.toLowerCase()));
  return c ? mixer.clipAction(c) : null;
};

/** Sample a clip at time t: return [handPos, handQuat, ...allBonePos]. */
const wp = new Vector3(); const wq = new Quaternion();
function sample(action, t) {
  mixer.stopAllAction();
  action.reset().play();
  mixer.setTime(t);
  root.updateMatrixWorld(true);
  hand.getWorldPosition(wp); hand.getWorldQuaternion(wq);
  const out = [wp.x, wp.y, wp.z, wq.x, wq.y, wq.z, wq.w];
  for (const b of bones) {
    b.getWorldPosition(wp);
    out.push(wp.x, wp.y, wp.z);
  }
  return out;
}
function poseGap(a, b) {
  // hand pos (m) + hand angle (deg) + mean bone pos error (cm) + max bone pos error (cm)
  const hp = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const dq = Math.abs(a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6]) * 2;
  const ang = Math.min(1, Math.max(-1, dq));
  let sum = 0; let max = 0; let n = 0;
  for (let i = 7; i < a.length; i += 3) {
    const d = Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]);
    sum += d; max = Math.max(max, d); n++;
  }
  return { handPos: hp, handAngDeg: (Math.acos(ang) * 180) / Math.PI, meanCm: (sum / n) * 100, maxCm: max * 100 };
}
function fmt(g) {
  return `hand ${g.handPos.toFixed(3)}m / ${g.handAngDeg.toFixed(1)}deg | mean ${g.meanCm.toFixed(2)}cm max ${g.maxCm.toFixed(2)}cm`;
}

const aim = pick('rifle aiming idle_fit');
const idle = pick('Rifle Idle_fit');
const fire = pick('firing rifle_fit');
const fireMove = pick('Firing Rifle_fit');
const aimWalk = pick('rifle aiming walking_fit');

const fireDur = fire.getClip().duration;
const moveDur = fireMove.getClip().duration;

// --- 1. shot start: aim(t=0) -> fire(t=0)
console.log('\n[shot start] aim(t0) -> fire(t0):');
console.log(' ', fmt(poseGap(sample(aim, 0), sample(fire, 0))));

// --- 2. shot end: window closes at 0.32 s; clip clamps its end pose
console.log(`[shot end] fire(${fireDur.toFixed(3)} clamped) -> aim(t0):`);
console.log(' ', fmt(poseGap(sample(fire, fireDur), sample(aim, 0))));
console.log('[shot end] fire(end) -> idle(t0):  (weapon not aimed)');
console.log(' ', fmt(poseGap(sample(fire, fireDur), sample(idle, 0))));

// --- 3. internal continuity of the fire clip: biggest per-1/120s hand jump
let worst = { t: 0, d: 0 }; let prev = sample(fire, 0);
for (let i = 1; i <= Math.round(fireDur * FPS); i++) {
  const cur = sample(fire, i / FPS);
  const g = poseGap(prev, cur);
  if (g.handPos > worst.d) worst = { t: i / FPS, d: g.handPos };
  prev = cur;
}
console.log(`[fire clip internal] max per-frame hand jump = ${worst.d.toFixed(4)}m @ t=${worst.t.toFixed(3)}s`);

// --- 4. P415 layer: fireMove(t0) vs aimWalk upper body. The layer rides the
// aimWalk legs, so compare only upper-half bones (same split as layerClip:
// everything NOT pelvis/leg tracks). Approximate here: compare hand + spine.
let worstU = { t: 0, d: 0 }; let prevU = sample(fireMove, 0);
for (let i = 1; i <= Math.round(moveDur * FPS); i++) {
  const cur = sample(fireMove, i / FPS);
  const g = poseGap(prevU, cur);
  if (g.handPos > worstU.d) worstU = { t: i / FPS, d: g.handPos };
  prevU = cur;
}
console.log(`[fireMove internal] max per-frame hand jump = ${worstU.d.toFixed(4)}m @ t=${worstU.t.toFixed(3)}s`);
console.log('[P415 layer] fireMove(t0) vs aimWalk(t0):');
console.log(' ', fmt(poseGap(sample(fireMove, 0), sample(aimWalk, 0))));

// --- 5. mid-recoil restart snap: each auto shot does fire.reset() -> frame 0.
// Quantify |fire(t) - fire(0)| across the clip (right AND left hand).
const lhand = bones.find((b) => /^mixamorigLeftHand_\d+$/.test(b.name));
function sampleHands(action, t) {
  mixer.stopAllAction();
  action.reset().play();
  mixer.setTime(t);
  root.updateMatrixWorld(true);
  hand.getWorldPosition(wp); lhand.getWorldPosition(new Vector3());
  const lp = new Vector3(); lhand.getWorldPosition(lp);
  return [wp.x, wp.y, wp.z, lp.x, lp.y, lp.z];
}
const f0 = sampleHands(fire, 0);
console.log('\n[mid-recoil restart snap] |fire(t) - fire(0)|, right/left hand, units(cm):');
const rows = [];
for (let i = 1; i <= Math.round(fireDur * FPS); i++) {
  const t = i / FPS;
  const c = sampleHands(fire, t);
  const dr = Math.hypot(c[0] - f0[0], c[1] - f0[1], c[2] - f0[2]);
  const dl = Math.hypot(c[3] - f0[3], c[4] - f0[4], c[5] - f0[5]);
  rows.push({ t, dr, dl });
}
for (const r of rows.filter((_, i) => i % 6 === 0)) {
  console.log(`  t=${r.t.toFixed(3)}  right ${r.dr.toFixed(2)}  left ${r.dl.toFixed(2)}`);
}
const worstSnap = rows.reduce((a, b) => (b.dr > a.dr ? b : a));
console.log(`  worst: t=${worstSnap.t.toFixed(3)} right ${worstSnap.dr.toFixed(2)} left ${worstSnap.dl.toFixed(2)}`);
