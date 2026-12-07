/** Data-driven bone selection: for each tier, pick the bone whose rigid motion
 *  best matches the ACTUAL skinned motion of the geometry near that tier.
 *  Prints candidate bones ranked by average error over walk + attack. */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationClip, AnimationMixer, LoopOnce, Matrix4, Vector3 } from 'three/webgpu';
import { ENEMY_HIT_TIERS, ENEMY_HIT_TIERS_WOMAN } from '../src/shared/enemies.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIP_NAMES = ['zombie_idle_loop_fit', 'zombie_walk_fwd_loop_fit', 'zombie attack_fit', 'zombie death_fit', 'zombie scream_fit', 'zombie walk_fit'];
const ONE_SHOT = [false, false, true, true, true, false];
const CURRENT = [[27, 8, 50, 46, 3, 6], [34, 10, 64, 59, 8, 58]];
function strip(buf) {
  const dv = new DataView(buf); const jl = dv.getUint32(12, true);
  const j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
  delete j.images; delete j.textures; delete j.samplers;
  for (const m of j.materials ?? []) {
    if (m.pbrMetallicRoughness) { delete m.pbrMetallicRoughness.baseColorTexture; delete m.pbrMetallicRoughness.metallicRoughnessTexture; }
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  let s = JSON.stringify(j); while (s.length % 4) s += ' ';
  const bytes = new TextEncoder().encode(s); const rest = new Uint8Array(buf, 20 + jl);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length); const o = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0); o.setUint32(8, out.length, true);
  o.setUint32(12, bytes.length, true); o.setUint32(16, 0x4e4f534a, true);
  out.set(bytes, 20); out.set(rest, 20 + bytes.length); return out.buffer;
}
const load = (f) => new Promise((res, rej) => new GLTFLoader().parse(strip(readFileSync(f).buffer.slice(0)), '', res, rej));
function freeze(src, name) {
  return new AnimationClip(name, 1 / 15, src.tracks.map((tr) => {
    const c = tr.clone(); const n = tr.getValueSize();
    const v = new Float32Array(n * 2);
    v.set(tr.values.subarray(0, n), 0); v.set(tr.values.subarray(0, n), n);
    c.values = v; c.times = new Float32Array([0, 1 / 15]); return c;
  }));
}

for (let vi = 0; vi < 2; vi++) {
  const cfg = vi === 0
    ? { file: 'zombie_lod.glb', extra: 'zombie_anim.glb', target: 2.274, tiers: ENEMY_HIT_TIERS, names: ['armR', 'armL', 'legR', 'legL', 'torso', 'head'] }
    : { file: 'zombie_woman.glb', extra: null, target: 1.733, tiers: ENEMY_HIT_TIERS_WOMAN, names: ['armR', 'armL', 'legR', 'legL', 'torso', 'head'] };
  const model = await load(join(ROOT, 'public', 'models', 'zombie', cfg.file));
  const extra = cfg.extra ? await load(join(ROOT, 'public', 'models', 'zombie', cfg.extra)) : null;
  let mesh = null;
  model.scene.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  const bones = mesh.skeleton.bones;
  model.scene.updateMatrixWorld(true);
  const rootInv = model.scene.matrixWorld.clone().invert();
  const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());
  const g = mesh.geometry.clone();
  const w = mesh.matrixWorld.clone(); const p0 = new Vector3(), q = mesh.quaternion.clone(), s = new Vector3();
  w.decompose(p0, q, s);
  g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p0, q, new Vector3(1, 1, 1))));

  const clips = new Map();
  for (const c of [...model.animations, ...(extra?.animations ?? [])]) clips.set(c.name, c);
  if (!clips.has(CLIP_NAMES[0])) {
    const src = clips.get(CLIP_NAMES[5]) ?? clips.get(CLIP_NAMES[1]) ?? clips.get(CLIP_NAMES[2]);
    clips.set(CLIP_NAMES[0], freeze(src, CLIP_NAMES[0]));
  }
  const mixer = new AnimationMixer(model.scene);
  const framePose = (ci, t) => {
    mixer.stopAllAction();
    const a = mixer.clipAction(clips.get(CLIP_NAMES[ci]));
    if (ONE_SHOT[ci]) { a.setLoop(LoopOnce, 1); a.clampWhenFinished = true; }
    a.play(); mixer.setTime(t);
    model.scene.updateMatrixWorld(true);
    return bones.map((b, i) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[i]));
  };
  const skinIdle = framePose(0, 0);
  const pos = g.getAttribute('position'); const si = g.getAttribute('skinIndex'); const sw = g.getAttribute('skinWeight');
  // Drawn-space Y of idle f0 (with the renderer's 4->2 reduction), to map static tier centres into bind space.
  let loY = Infinity, hiY = -Infinity;
  const tmp = new Vector3(); const m4 = new Matrix4();
  for (let i = 0; i < pos.count; i++) {
    const w4 = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
    const j4 = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
    let a = 0; for (let k = 1; k < 4; k++) if (w4[k] > w4[a]) a = k;
    let b = (a + 1) % 4; for (let k = 0; k < 4; k++) if (k !== a && w4[k] > w4[b]) b = k;
    const sum = w4[a] + w4[b] || 1;
    tmp.set(0, 0, 0);
    for (const [k, wt] of [[a, w4[a] / sum], [b, w4[b] / sum]]) {
      if (wt <= 0) continue;
      const e = skinIdle[j4[k]].elements;
      tmp.y += (e[1] * pos.getX(i) + e[5] * pos.getY(i) + e[9] * pos.getZ(i) + e[13]) * wt;
    }
    loY = Math.min(loY, tmp.y); hiY = Math.max(hiY, tmp.y);
  }
  const uScale = cfg.target / (hiY - loY); const offY = -loY * uScale;

  // For each tier: build a proxy point set near the centre in bind space.
  const regions = [];
  for (let ti = 0; ti < 6; ti++) {
    const tier = cfg.tiers[ti];
    const yc = ((tier.y0 ?? tier.y) + (tier.y1 ?? tier.y)) * 0.5;
    const bindY = loY + (yc / cfg.target) * (hiY - loY);
    const bindX = (tier.x ?? 0) / uScale;
    const idx = [];
    for (let i = 0; i < pos.count; i++) {
      const dx = pos.getX(i) - bindX; const dy = pos.getY(i) - bindY;
      if (dx * dx + dy * dy < 0.06) idx.push(i);
    }
    regions.push(idx);
  }

  const poses = [[1, 0.35], [2, 0.6], [2, 1.2]];
  const geoMotion = regions.map((idx) => poses.map(([ci, t]) => {
    const skin = framePose(ci, t);
    const c = new Vector3();
    for (const i of idx) {
      const e = skin[si.getX(i)].elements;
      c.x += (e[0] * pos.getX(i) + e[4] * pos.getY(i) + e[8] * pos.getZ(i) + e[12]) * sw.getX(i);
      c.y += (e[1] * pos.getX(i) + e[5] * pos.getY(i) + e[9] * pos.getZ(i) + e[13]) * sw.getX(i);
      c.z += (e[2] * pos.getX(i) + e[6] * pos.getY(i) + e[10] * pos.getZ(i) + e[14]) * sw.getX(i);
    }
    return c.multiplyScalar(1 / Math.max(1, idx.length));
  }));

  console.log(`\n=== ${cfg.file} === verts per region: ${regions.map((r) => r.length).join(',')}`);
  for (let ti = 0; ti < 6; ti++) {
    const tier = cfg.tiers[ti];
    const yc = ((tier.y0 ?? tier.y) + (tier.y1 ?? tier.y)) * 0.5;
    const bindY = loY + (yc / cfg.target) * (hiY - loY);
    const bindX = (tier.x ?? 0) / uScale;
    const bindZ = (tier.z ?? 0) / uScale;
    // Reference point in bind space for rigid bone transforms.
    const ref = new Vector3(bindX, bindY, bindZ);
    const scores = [];
    for (let b = 0; b < bones.length; b++) {
      let err = 0;
      for (let pi = 0; pi < poses.length; pi++) {
        const skin = framePose(poses[pi][0], poses[pi][1]);
        const e = skin[b].elements;
        const moved = new Vector3(
          e[0] * ref.x + e[4] * ref.y + e[8] * ref.z + e[12],
          e[1] * ref.x + e[5] * ref.y + e[9] * ref.z + e[13],
          e[2] * ref.x + e[6] * ref.y + e[10] * ref.z + e[14],
        ).sub(ref);
        // geoMotion is in unscaled bind space too (skin output), so compare directly.
        err += moved.distanceTo(geoMotion[ti][pi]);
      }
      scores.push({ b, err: err / poses.length });
    }
    scores.sort((a, b) => a.err - b.err);
    const cur = CURRENT[vi][ti];
    const curErr = scores.find((x) => x.b === cur)?.err ?? NaN;
    const top = scores.slice(0, 5).map((x) => `${x.b}:${bones[x.b].name}=${x.err.toFixed(3)}`).join(' | ');
    console.log(`  ${cfg.names[ti].padEnd(6)} curBone=${cur} err=${curErr.toFixed(3)}  BEST ${top}`);
  }
}
