/** Which pose was the STATIC tier table measured in — bind or idle f0?
 *  Skins with the exact 4->2 influence reduction the bake tool uses, measures
 *  the head-bone-dominated verts in final drawn body space, and compares with
 *  the hand-authored head centre (man 2.106 / woman 1.605). */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationClip, AnimationMixer, Matrix4, Vector3 } from 'three/webgpu';
import { ENEMY_HIT_TIERS, ENEMY_HIT_TIERS_WOMAN } from '../src/shared/enemies.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIP_NAMES = ['zombie_idle_loop_fit', 'zombie_walk_fwd_loop_fit', 'zombie attack_fit', 'zombie death_fit', 'zombie scream_fit', 'zombie walk_fit'];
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

for (const cfg of [
  { file: 'zombie_lod.glb', extra: 'zombie_anim.glb', target: 2.274, headBone: 6, tier: ENEMY_HIT_TIERS[5] },
  { file: 'zombie_woman.glb', extra: null, target: 1.733, headBone: 58, tier: ENEMY_HIT_TIERS_WOMAN[5] },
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
  const w = mesh.matrixWorld.clone(); const p0 = new Vector3(), q = mesh.quaternion.clone(), s = new Vector3();
  w.decompose(p0, q, s);
  g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p0, q, new Vector3(1, 1, 1))));

  const clips = new Map();
  for (const c of [...model.animations, ...(extra?.animations ?? [])]) clips.set(c.name, c);
  if (!clips.has(CLIP_NAMES[0])) {
    const src = clips.get(CLIP_NAMES[5]) ?? clips.get(CLIP_NAMES[1]) ?? clips.get(CLIP_NAMES[2]);
    clips.set(CLIP_NAMES[0], freeze(src, CLIP_NAMES[0]));
  }

  const measure = (clip, t) => {
    // Fresh mixer each time: clipAction() caches by clip object, and a stale
    // action silently keeps the previous pose (the P381 trap).
    const mixer = new AnimationMixer(model.scene);
    if (clip) { const a = mixer.clipAction(clip); a.play(); mixer.setTime(t); }
    model.scene.updateMatrixWorld(true);
    const skin = bones.map((b, i) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[i]));
    const p = g.getAttribute('position'); const si = g.getAttribute('skinIndex'); const sw = g.getAttribute('skinWeight');
    let lo = Infinity, hi = -Infinity, hLo = Infinity, hHi = -Infinity;
    const v = new Vector3(); const m = new Matrix4();
    for (let i = 0; i < p.count; i++) {
      const w4 = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
      const j4 = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
      let a = 0; for (let k = 1; k < 4; k++) if (w4[k] > w4[a]) a = k;
      let b = (a + 1) % 4; for (let k = 0; k < 4; k++) if (k !== a && w4[k] > w4[b]) b = k;
      const sum = w4[a] + w4[b] || 1;
      v.set(0, 0, 0);
      for (const [k, wt] of [[a, w4[a] / sum], [b, w4[b] / sum]]) {
        if (wt <= 0) continue;
        const e = skin[j4[k]].elements;
        const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
        v.x += (e[0] * px + e[4] * py + e[8] * pz + e[12]) * wt;
        v.y += (e[1] * px + e[5] * py + e[9] * pz + e[13]) * wt;
        v.z += (e[2] * px + e[6] * py + e[10] * pz + e[14]) * wt;
      }
      lo = Math.min(lo, v.y); hi = Math.max(hi, v.y);
      let hw = 0; for (let k = 0; k < 4; k++) if (j4[k] === cfg.headBone) hw += w4[k];
      if (hw > 0.5) { hLo = Math.min(hLo, v.y); hHi = Math.max(hHi, v.y); }
    }
    return { lo, hi, headLo: hLo, headHi: hHi };
  };

  const idle = measure(clips.get(CLIP_NAMES[0]), 0);
  const rawStanding = idle.hi - idle.lo;
  const uScale = cfg.target / rawStanding;
  const offY = -idle.lo * uScale;
  const bind = measure(null, 0);
  const draw = (r) => ({
    top: (r.hi * uScale + offY).toFixed(3),
    head: r.headLo < Infinity ? (((r.headLo + r.headHi) * 0.5) * uScale + offY).toFixed(3) : 'N/A',
    fullHeight: ((r.hi - r.lo) * uScale).toFixed(3),
  });
  console.log(`\n=== ${cfg.file} ===  rawStanding=${rawStanding.toFixed(3)} uScale=${uScale.toFixed(4)} offY=${offY.toFixed(3)}`);
  console.log(`idle f0  drawn: top=${draw(idle).top} headCentre=${draw(idle).head} height=${draw(idle).fullHeight}`);
  console.log(`bind pose drawn: top=${draw(bind).top} headCentre=${draw(bind).head} height=${draw(bind).fullHeight}`);
  console.log(`STATIC head y=${cfg.tier.y0.toFixed(3)}  (crown ${(cfg.tier.y0 + 0.147).toFixed(3)})`);
}
