/** For each hit tier, compare the capsule's baked motion with the motion of
 *  the vertices actually driven by its bound bone. If they diverge, the socket
 *  is bound to the wrong bone. Pure numbers, no screenshots. */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationClip, AnimationMixer, LoopOnce, Matrix4, Vector3 } from 'three/webgpu';
import { parseHitCaps, sampleHitCaps, HIT_CLIP_FIRST as HIT_CLIP } from '../src/shared/hitCaps.js';
import { ENEMY_HIT_TIERS, ENEMY_HIT_TIERS_WOMAN } from '../src/shared/enemies.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// P390 — SUPERSEDED. This probe compares capsules against the PRE-SPLIT bodies
// (`zombie_lod.glb` / `zombie_woman.glb`, both gone) and its slot indices are
// the P384 tier order, not the P390 clip pool. Run `zombie-metrics.mjs` for the
// retarget numbers and `probe-enemy-zones.mjs` for the damage table.
console.log('[probe-socket-motion] SUPERSEDED by probe-enemy-zones.mjs (P390) — exiting');
process.exit(0);
const CLIP_NAMES = ['zombie_idle_loop_fit', 'zombie_walk_fwd_loop_fit', 'zombie attack_fit', 'zombie death_fit', 'zombie scream_fit', 'zombie walk_fit'];
const ONE_SHOT = [false, false, true, true, true, false];
const JOINTS = [[27, 8, 50, 46, 3, 6], [34, 10, 64, 59, 8, 58]];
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
const table = parseHitCaps(readFileSync(join(ROOT, 'public', 'data', 'hitcaps.bin')));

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

  const framePose = (clipIdx, t) => {
    mixer.stopAllAction();
    const clip = clips.get(CLIP_NAMES[clipIdx]);
    const a = mixer.clipAction(clip);
    if (ONE_SHOT[clipIdx]) { a.setLoop(LoopOnce, 1); a.clampWhenFinished = true; }
    a.play(); mixer.setTime(t);
    model.scene.updateMatrixWorld(true);
    return bones.map((b, i) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[i]));
  };
  // Raw bind-space bounds of idle f0, to derive uScale/uOffset exactly.
  const skinIdle = framePose(0, 0);
  const p = g.getAttribute('position'); const si = g.getAttribute('skinIndex'); const sw = g.getAttribute('skinWeight');
  let lo = Infinity, hi = -Infinity;
  const v = new Vector3(); const m = new Matrix4();
  for (let i = 0; i < p.count; i++) {
    v.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const wt = sw.getComponent(i, k); if (wt <= 0) continue;
      const e = skinIdle[si.getComponent(i, k)].elements;
      const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
      v.y += (e[1] * px + e[5] * py + e[9] * pz + e[13]) * wt;
    }
    lo = Math.min(lo, v.y); hi = Math.max(hi, v.y);
  }
  const uScale = cfg.target / (hi - lo);
  const offY = -lo * uScale;

  // Centre of vertices whose dominant influence is bone b, in drawn space.
  const boneCentre = (skin, b) => {
    let sx = 0, sy = 0, sz = 0, n = 0;
    const v = new Vector3(); const m = new Matrix4();
    for (let i = 0; i < p.count; i++) {
      let dom = -1, dw = 0;
      for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > dw) { dw = w; dom = si.getComponent(i, k); } }
      if (dom !== b) continue;
      const e = skin[b].elements;
      const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
      v.set(e[0] * px + e[4] * py + e[8] * pz + e[12],
        e[1] * px + e[5] * py + e[9] * pz + e[13],
        e[2] * px + e[6] * py + e[10] * pz + e[14]);
      sx += v.x; sy += v.y; sz += v.z; n++;
    }
    return n ? new Vector3(sx / n * uScale, sy / n * uScale + offY, sz / n * uScale) : null;
  };

  const baseMats = sampleHitCaps(table, vi, HIT_CLIP.idle, 0);
  const baseBoneCentres = JOINTS[vi].map((b) => boneCentre(skinIdle, b));
  console.log(`\n=== ${cfg.file} === bone vertex counts: ${JOINTS[vi].map((b) => {
    let n = 0; for (let i = 0; i < p.count; i++) {
      let dom = -1, dw = 0;
      for (let k = 0; k < 4; k++) { const wk = sw.getComponent(i, k); if (wk > dw) { dw = wk; dom = si.getComponent(i, k); } }
      if (dom === b) n++;
    } return `${b}:${n}`;
  }).join(' ')}`);
  for (const [ci, t] of [[HIT_CLIP.walk, 0.35], [HIT_CLIP.attack, 0.6]]) {
    const skin = framePose(ci, t);
    const mats = sampleHitCaps(table, vi, ci, t);
    console.log(` clip ${ci} t=${t}`);
    for (let ti = 0; ti < 6; ti++) {
      const tier = cfg.tiers[ti];
      const c = new Vector3(tier.x ?? 0, ((tier.y0 ?? tier.y) + (tier.y1 ?? tier.y)) * 0.5, tier.z ?? 0);
      const box = applyHitMatrix(mats.subarray(ti * 24, ti * 24 + 12), c.x, c.y, c.z);
      const boxBase = applyHitMatrix(baseMats.subarray(ti * 24, ti * 24 + 12), c.x, c.y, c.z);
      const dBox = new Vector3(box[0] - boxBase[0], box[1] - boxBase[1], box[2] - boxBase[2]);
      const bc = boneCentre(skin, JOINTS[vi][ti]);
      const bc0 = baseBoneCentres[ti];
      const dBone = bc && bc0 ? new Vector3(bc.x - bc0.x, bc.y - bc0.y, bc.z - bc0.z) : null;
      const err = dBone ? dBox.distanceTo(dBone) : NaN;
      console.log(`  ${cfg.names[ti].padEnd(6)} boxΔ=${dBox.length().toFixed(3)} boneΔ=${dBone ? dBone.length().toFixed(3) : 'N/A'} err=${err.toFixed(3)} box=(${box.map((x) => x.toFixed(2)).join(',')})`);
    }
  }
}
