/** Diagnostic: which pose is the STATIC tier table authored against?
 *  Uses the exact idle clip / uScale / uOffset logic from the bake tool, then
 *  prints socket-bone positions in bind vs idle-f0 body space. */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationClip, AnimationMixer, Matrix4, Vector3 } from 'three/webgpu';
import { ENEMY_HIT_TIERS, ENEMY_HIT_TIERS_WOMAN } from '../src/shared/enemies.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIP_NAMES = [
  'zombie_idle_loop_fit', 'zombie_walk_fwd_loop_fit', 'zombie attack_fit',
  'zombie death_fit', 'zombie scream_fit', 'zombie walk_fit',
];
function strip(buf) {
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
  let s = JSON.stringify(j);
  while (s.length % 4) s += ' ';
  const bytes = new TextEncoder().encode(s);
  const rest = new Uint8Array(buf, 20 + jl);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length);
  const o = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0);
  o.setUint32(8, out.length, true);
  o.setUint32(12, bytes.length, true);
  o.setUint32(16, 0x4e4f534a, true);
  out.set(bytes, 20);
  out.set(rest, 20 + bytes.length);
  return out.buffer;
}
const load = (f) => new Promise((res, rej) =>
  new GLTFLoader().parse(strip(readFileSync(f).buffer.slice(0)), '', res, rej));
function freeze(src, name) {
  const tracks = src.tracks.map((tr) => {
    const c = tr.clone();
    const size = tr.getValueSize();
    const vals = new Float32Array(size * 2);
    vals.set(tr.values.subarray(0, size), 0);
    vals.set(tr.values.subarray(0, size), size);
    c.values = vals;
    c.times = new Float32Array([0, 1 / 15]);
    return c;
  });
  return new AnimationClip(name, 1 / 15, tracks);
}
function poseBounds(g, bones, bindInv, rootInv) {
  const p = g.getAttribute('position');
  const si = g.getAttribute('skinIndex');
  const sw = g.getAttribute('skinWeight');
  const v = new Vector3();
  const lo = new Vector3(Infinity, Infinity, Infinity);
  const hi = new Vector3(-Infinity, -Infinity, -Infinity);
  const m = new Matrix4();
  for (let i = 0; i < p.count; i++) {
    const w4 = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
    const j4 = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
    let a = 0;
    for (let k = 1; k < 4; k++) if (w4[k] > w4[a]) a = k;
    let b = (a + 1) % 4;
    for (let k = 0; k < 4; k++) if (k !== a && w4[k] > w4[b]) b = k;
    const sum = w4[a] + w4[b] || 1;
    v.set(0, 0, 0);
    for (const [k, wt] of [[a, w4[a] / sum], [b, w4[b] / sum]]) {
      if (wt <= 0) continue;
      m.multiplyMatrices(rootInv, bones[j4[k]].matrixWorld).multiply(bindInv[j4[k]]);
      const e = m.elements;
      const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
      v.x += (e[0] * px + e[4] * py + e[8] * pz + e[12]) * wt;
      v.y += (e[1] * px + e[5] * py + e[9] * pz + e[13]) * wt;
      v.z += (e[2] * px + e[6] * py + e[10] * pz + e[14]) * wt;
    }
    lo.min(v); hi.max(v);
  }
  return { lo, hi };
}

for (const cfg of [
  { file: 'zombie_lod.glb', extra: 'zombie_anim.glb', target: 2.274, joints: [27, 8, 50, 46, 3, 6], tiers: ENEMY_HIT_TIERS, names: ['armR', 'armL', 'legR', 'legL', 'torso', 'head'] },
  { file: 'zombie_woman.glb', extra: null, target: 1.733, joints: [34, 10, 64, 59, 8, 58], tiers: ENEMY_HIT_TIERS_WOMAN, names: ['armR', 'armL', 'legR', 'legL', 'torso', 'head'] },
]) {
  const model = await load(join(ROOT, 'public', 'models', 'zombie', cfg.file));
  const extra = cfg.extra ? await load(join(ROOT, 'public', 'models', 'zombie', cfg.extra)) : null;
  let mesh = null;
  model.scene.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  const bones = mesh.skeleton.bones;
  model.scene.updateMatrixWorld(true);
  const rootInv = model.scene.matrixWorld.clone().invert();
  const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());
  const g = mesh.geometry.clone();
  const w = mesh.matrixWorld.clone();
  const p0 = new Vector3(), q = mesh.quaternion.clone(), s = new Vector3();
  w.decompose(p0, q, s);
  g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv,
    new Matrix4().compose(p0, q, new Vector3(1, 1, 1))));

  const clips = new Map();
  for (const c of [...model.animations, ...(extra?.animations ?? [])]) clips.set(c.name, c);
  if (!clips.has(CLIP_NAMES[0])) {
    const src = clips.get(CLIP_NAMES[5]) ?? clips.get(CLIP_NAMES[1]) ?? clips.get(CLIP_NAMES[2]);
    clips.set(CLIP_NAMES[0], freeze(src, CLIP_NAMES[0]));
  }
  const mixer = new AnimationMixer(model.scene);
  mixer.stopAllAction();
  mixer.clipAction(clips.get(CLIP_NAMES[0])).play();
  mixer.setTime(0);
  model.scene.updateMatrixWorld(true);
  const idle = poseBounds(g, bones, bindInv, rootInv);
  const rawIdle = idle.hi.y - idle.lo.y;
  const uScale = cfg.target / rawIdle;
  const offset = new Vector3(
    -((idle.lo.x + idle.hi.x) * 0.5) * uScale,
    -idle.lo.y * uScale,
    -((idle.lo.z + idle.hi.z) * 0.5) * uScale,
  );
  console.log(`\n=== ${cfg.file} ===`);
  console.log(`rawIdle=${rawIdle.toFixed(3)} uScale=${uScale.toFixed(4)} offset=(${offset.x.toFixed(3)},${offset.y.toFixed(3)},${offset.z.toFixed(3)})`);
  for (let i = 0; i < cfg.joints.length; i++) {
    const bi = cfg.joints[i];
    const mIdle = new Matrix4().multiplyMatrices(rootInv, bones[bi].matrixWorld).multiply(bindInv[bi]);
    const v = new Vector3().setFromMatrixPosition(mIdle).multiplyScalar(uScale).add(offset);
    const t = cfg.tiers[i];
    const cy = ((t.y0 ?? t.y) + (t.y1 ?? t.y)) * 0.5;
    console.log(`${cfg.names[i].padEnd(6)} ${bones[bi].name.padEnd(32)} idleSocket=(${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}) staticTier=(${(t.x ?? 0).toFixed(3)},${cy.toFixed(3)},${(t.z ?? 0).toFixed(3)}) delta=${Math.hypot(v.x - (t.x ?? 0), v.y - cy, v.z - (t.z ?? 0)).toFixed(3)}`);
  }
}
