/** Diagnostic: list bone index -> name for both zombie GLBs, so hit-capsule
 *  socket indices can be checked against the actual skeleton. */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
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

for (const cfg of [
  { file: 'zombie_lod.glb', joints: [27, 8, 50, 46, 3, 6] },
  { file: 'zombie_woman.glb', joints: [34, 10, 64, 59, 8, 58] },
]) {
  const model = await load(join(ROOT, 'public', 'models', 'zombie', cfg.file));
  let mesh = null;
  model.scene.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  const bones = mesh.skeleton.bones;
  console.log(`\n=== ${cfg.file} (${bones.length} bones) ===`);
  bones.forEach((b, i) => {
    const mark = cfg.joints.includes(i) ? ' <== SOCKET' : '';
    console.log(`${String(i).padStart(2)} ${b.name}${mark}`);
  });
}
