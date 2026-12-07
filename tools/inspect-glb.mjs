// Generic GLB inspector: dumps the JSON chunk summary (meshes, materials,
// skins, bones, animations with real durations) without needing a browser.
// Usage: node tools/inspect-glb.mjs <file.glb> [...more]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node tools/inspect-glb.mjs <a.glb> [b.glb ...]');
  process.exit(1);
}

function readGlb(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB: ' + path);
  const total = buf.readUInt32LE(8);
  let off = 12;
  let json = null;
  let bin = null;
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === 0x004e4942) bin = body;
    off += 8 + len + ((4 - (len % 4)) % 4 === 4 ? 0 : 0);
    if (len % 4) off += 4 - (len % 4);
  }
  return { json, bin };
}

// Max value of an accessor's scalar channel (min/max lived in the JSON, so no
// need to touch the BIN chunk for durations).
function accessorMax(gltf, index) {
  const a = gltf.accessors?.[index];
  if (!a) return 0;
  if (a.max) return a.max[0];
  return 0;
}

for (const path of files) {
  const { json: g } = readGlb(path);
  console.log(`\n=== ${basename(path)} ===`);
  console.log(`nodes=${g.nodes?.length ?? 0} meshes=${g.meshes?.length ?? 0} materials=${g.materials?.length ?? 0} skins=${g.skins?.length ?? 0} anims=${g.animations?.length ?? 0}`);

  if (g.materials?.length) {
    console.log('materials:');
    for (const m of g.materials) {
      const pbr = m.pbrMetallicRoughness ?? {};
      const tex = pbr.baseColorTexture ? `tex#${pbr.baseColorTexture.index}` : (pbr.baseColorFactor ? `rgba(${pbr.baseColorFactor.map((v) => v.toFixed(2)).join(',')})` : 'none');
      console.log(`  - ${m.name} alphaMode=${m.alphaMode ?? 'OPAQUE'} doubleSided=${!!m.doubleSided} base=${tex}`);
    }
  }

  if (g.meshes?.length) {
    console.log('meshes:');
    for (const m of g.meshes) {
      const parts = (m.primitives ?? []).map((p) => `mat#${p.material}(${g.materials?.[p.material]?.name ?? '?'}) attrs=${Object.keys(p.attributes).join(',')} idx=${p.indices !== undefined}`);
      console.log(`  - ${m.name} prims=${m.primitives?.length} :: ${parts.join(' | ')}`);
    }
  }

  if (g.skins?.length) {
    console.log('skins:');
    for (const s of g.skins) console.log(`  - ${s.name ?? '(unnamed)'} joints=${s.joints.length}`);
  }

  const bones = (g.nodes ?? []).filter((n) => n.name && /bone|joint|hips|spine|arm|leg|head/i.test(n.name)).map((n) => n.name);
  console.log(`bone-ish nodes=${bones.length} sample=${bones.slice(0, 8).join(',')}`);

  if (g.animations?.length) {
    console.log('animations:');
    for (const a of g.animations) {
      let dur = 0;
      const targets = new Set();
      for (const ch of a.channels) {
        const smp = a.samplers[ch.sampler];
        dur = Math.max(dur, accessorMax(g, smp.input));
        if (ch.target?.node !== undefined) targets.add(g.nodes[ch.target.node]?.name ?? ch.target.node);
      }
      const bonesHit = [...targets].filter((t) => /bone|joint|hips|spine|arm|leg|head/i.test(String(t)));
      console.log(`  - "${a.name}" dur=${dur.toFixed(4)}s ch=${a.channels.length} nodes=${targets.size} boneNodes=${bonesHit.length}`);
    }
  }
}
