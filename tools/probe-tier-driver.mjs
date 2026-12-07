/** For each static tier centre, find the nearest skinned vertices (bind pose)
 *  and report which bones actually drive that region. The current hardcoded
 *  JOINTS are name-guessed; several are empty bones with zero skin weight. */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Matrix4, Vector3 } from 'three/webgpu';
import { ENEMY_HIT_TIERS, ENEMY_HIT_TIERS_WOMAN } from '../src/shared/enemies.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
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

for (let vi = 0; vi < 2; vi++) {
  const cfg = vi === 0
    ? { file: 'zombie_lod.glb', extra: 'zombie_anim.glb', tiers: ENEMY_HIT_TIERS, names: ['armR', 'armL', 'legR', 'legL', 'torso', 'head'], joints: [27, 8, 50, 46, 3, 6] }
    : { file: 'zombie_woman.glb', extra: null, tiers: ENEMY_HIT_TIERS_WOMAN, names: ['armR', 'armL', 'legR', 'legL', 'torso', 'head'], joints: [34, 10, 64, 59, 8, 58] };
  const model = await load(join(ROOT, 'public', 'models', 'zombie', cfg.file));
  let mesh = null;
  model.scene.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  const bones = mesh.skeleton.bones;
  model.scene.updateMatrixWorld(true);
  const rootInv = model.scene.matrixWorld.clone().invert();
  const g = mesh.geometry.clone();
  const w = mesh.matrixWorld.clone(); const p0 = new Vector3(), q = mesh.quaternion.clone(), s = new Vector3();
  w.decompose(p0, q, s);
  g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p0, q, new Vector3(1, 1, 1))));
  const pos = g.getAttribute('position'); const si = g.getAttribute('skinIndex'); const sw = g.getAttribute('skinWeight');

  console.log(`\n=== ${cfg.file} (${bones.length} bones) ===`);
  // Bind-space bounds -> map static drawn centre back to bind space roughly.
  // Static centre y is authored in DRAWN space; we only need region selection,
  // so use relative height fraction against bind bounds.
  let loY = Infinity, hiY = -Infinity;
  for (let i = 0; i < pos.count; i++) { loY = Math.min(loY, pos.getY(i)); hiY = Math.max(hiY, pos.getY(i)); }
  for (let ti = 0; ti < 6; ti++) {
    const tier = cfg.tiers[ti];
    const yc = ((tier.y0 ?? tier.y) + (tier.y1 ?? tier.y)) * 0.5;
    const targetY = loY + (hiY - loY) * (yc / (vi === 0 ? 2.274 : 1.733));
    const targetX = tier.x ?? 0;
    // Collect nearest ~200 verts by distance in (x,y) to the tier centre.
    const cand = [];
    for (let i = 0; i < pos.count; i++) {
      const dx = pos.getX(i) - targetX; const dy = pos.getY(i) - targetY;
      const d2 = dx * dx + dy * dy;
      if (d2 > 0.09) continue;
      const dom = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
      const wgt = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
      for (let k = 0; k < 4; k++) if (wgt[k] > 0.25) cand.push({ b: dom[k], w: wgt[k], d2 });
    }
    const score = new Map();
    let bestD2 = 0;
    for (const c of cand) {
      bestD2 = Math.max(bestD2, c.d2);
      score.set(c.b, (score.get(c.b) ?? 0) + c.w);
    }
    const topBones = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([b, wsum]) => `${b}(${bones[b]?.name ?? '?'},${wsum.toFixed(0)})`);
    console.log(`  ${cfg.names[ti].padEnd(6)} cur=${String(cfg.joints[ti]).padStart(2)} targetY=${targetY.toFixed(2)} verts=${cand.length} top=${topBones.join(' ')}`);
  }
}
