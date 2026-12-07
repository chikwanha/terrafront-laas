// Bind-pose metrics for a character GLB, computed the SAME way enemyFleet does:
// node transform baked into vertices with the node's scale dropped, everything
// expressed relative to the scene root. That space is what uScale/uOffset and the
// hit capsules live in, so a number measured any other way is not comparable.
//
// Usage: node tools/body-metrics.mjs <body.glb> [more...]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { Matrix4, Quaternion, Vector3 } from 'three';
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

function sanitize(path) {
  const { json, bin } = readGlb(path);
  if (!json.textures && !json.images) return readFileSync(path);
  delete json.images; delete json.textures; delete json.samplers;
  for (const m of json.materials ?? []) {
    delete m.pbrMetallicRoughness?.baseColorTexture;
    delete m.pbrMetallicRoughness?.metallicRoughnessTexture;
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  const jb = new TextEncoder().encode(JSON.stringify(json));
  const jp = (4 - (jb.length % 4)) % 4;
  const bp = bin ? (4 - (bin.length % 4)) % 4 : 0;
  const total = 12 + 8 + jb.length + jp + (bin ? 8 + bin.length + bp : 0);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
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
for (const path of process.argv.slice(2)) {
  const buf = sanitize(path);
  const gltf = await loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const rootInv = scene.matrixWorld.clone().invert();
  const meshes = [];
  scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });

  const byMat = new Map();
  let verts = 0;
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const mesh of meshes) {
    const g = mesh.geometry;
    const p = new Vector3(); const q = new Quaternion(); const s = new Vector3();
    mesh.matrixWorld.decompose(p, q, s);
    const m = new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p, q, new Vector3(1, 1, 1)));
    const pos = g.getAttribute('position');
    verts += pos.count;
    const v = new Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m);
      if (v.x < box.minX) box.minX = v.x; if (v.x > box.maxX) box.maxX = v.x;
      if (v.y < box.minY) box.minY = v.y; if (v.y > box.maxY) box.maxY = v.y;
      if (v.z < box.minZ) box.minZ = v.z; if (v.z > box.maxZ) box.maxZ = v.z;
    }
    const key = mesh.material?.name ?? mesh.material?.uuid;
    byMat.set(key, (byMat.get(key) ?? 0) + 1);
  }
  const bones = meshes[0].skeleton.bones;
  console.log(`\n=== ${basename(path)} ===`);
  console.log(`parts=${meshes.length} materials=${byMat.size} verts=${verts} bones=${bones.length} clips=${gltf.animations.length}`);
  console.log(`bind bbox: x ${box.minX.toFixed(3)}..${box.maxX.toFixed(3)}  y ${box.minY.toFixed(3)}..${box.maxY.toFixed(3)}  z ${box.minZ.toFixed(3)}..${box.maxZ.toFixed(3)}`);
  console.log(`BIND HEIGHT = ${(box.maxY - box.minY).toFixed(6)} m   (arms out to ±${Math.max(-box.minX, box.maxX).toFixed(3)})`);
  console.log(`(root node "${scene.children[0]?.name ?? '?'}")`);
}
