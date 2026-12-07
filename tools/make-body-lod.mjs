// Body LOD: decimate a character GLB's meshes with meshoptimizer, keeping the
// skeleton, skins, node graph and materials untouched.
//
// Why this shape of tool: simplification only DROPS vertices and rewrites the
// index buffer, so JOINTS_0 / WEIGHTS_0 stay valid without touching the skin.
// The fleet bakes node transforms into vertices at load, so the vertex subset
// here is all the decimation needs to touch.
//
// Usage: node tools/make-body-lod.mjs <in.glb> <out.glb> [ratio=0.16] [err=0.02]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';

const COMPONENT = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NUM = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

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

const [inPath, outPath, ratioArg, errArg] = process.argv.slice(2);
if (!inPath || !outPath) {
  console.error('usage: node tools/make-body-lod.mjs <in.glb> <out.glb> [ratio] [err]');
  process.exit(1);
}
const RATIO = Number(ratioArg ?? 0.16);
const MAXERR = Number(errArg ?? 0.02);

const { json: g, bin } = readGlb(inPath);
await MeshoptSimplifier.ready;

// --- read every accessor we need, as typed arrays over the BIN chunk ---------
function readAccessor(index) {
  const a = g.accessors[index];
  const v = g.bufferViews[a.bufferView];
  const Ctor = COMPONENT[a.componentType];
  const n = NUM[a.type];
  const base = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = v.byteStride ?? n * Ctor.BYTES_PER_ELEMENT;
  if (stride === n * Ctor.BYTES_PER_ELEMENT) {
    return new Ctor(bin.buffer.slice(bin.byteOffset + base, bin.byteOffset + base + a.count * stride));
  }
  // Interleaved: copy element by element (glTF allows byteStride on vertex views).
  const out = new Ctor(a.count * n);
  for (let i = 0; i < a.count; i++) {
    const src = new Ctor(bin.buffer, bin.byteOffset + base + i * stride, n);
    out.set(src, i * n);
  }
  return out;
}

// Append-only writer for the new BIN chunk.
const chunks = [];
let offset = 0;
function writeBytes(bytes) {
  const pad = (4 - (offset % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
  const view = Buffer.from(bytes.buffer ? bytes.buffer : bytes, bytes.byteOffset ?? 0, bytes.byteLength);
  const at = offset;
  chunks.push(view);
  offset += view.byteLength;
  return at;
}

let accessorCount = g.accessors.length;
let bufferViewCount = g.bufferViews.length;
const addedAccessors = [];
const addedViews = [];

/** Copy a vertex attribute through `remap` (old vertex -> new vertex). */
function copyAttribute(srcIndex, remap, count) {
  const src = g.accessors[srcIndex];
  const n = NUM[src.type];
  const Ctor = COMPONENT[src.componentType];
  const data = readAccessor(srcIndex);
  const out = new Ctor(count * n);
  for (let i = 0; i < count; i++) {
    const from = remap[i] * n;
    for (let k = 0; k < n; k++) out[i * n + k] = data[from + k];
  }
  const at = writeBytes(out);
  const viewIndex = bufferViewCount++;
  g.bufferViews.push({ buffer: 0, byteOffset: at, byteLength: out.byteLength });
  void addedViews;
  const accIndex = accessorCount++;
  const acc = {
    bufferView: viewIndex, componentType: src.componentType, count, type: src.type,
  };
  if (src.normalized) acc.normalized = true;
  g.accessors.push(acc);
  addedAccessors.push(accIndex);
  return accIndex;
}

// --- copy every ORIGINAL bufferView that survives -------------------------
// The new BIN chunk is built from scratch, so anything the file still needs
// (inverse bind matrices, animation samplers, texture blobs) has to be carried
// over. Views used ONLY by the attribute/index accessors being replaced are
// dropped: that is where the megabytes go.
const replacedAccessors = new Set();
for (const mesh of g.meshes) {
  for (const prim of mesh.primitives) {
    for (const name of Object.keys(prim.attributes)) replacedAccessors.add(prim.attributes[name]);
    replacedAccessors.add(prim.indices);
  }
}
const keepView = new Set();
for (let i = 0; i < g.accessors.length; i++) {
  if (replacedAccessors.has(i)) continue;
  const bv = g.accessors[i].bufferView;
  if (bv !== undefined) keepView.add(bv);
}
for (const img of g.images ?? []) if (img.bufferView !== undefined) keepView.add(img.bufferView);
// An interleaved view shared with a replaced accessor must be kept whole.
for (let i = 0; i < g.accessors.length; i++) {
  if (!replacedAccessors.has(i)) continue;
  const bv = g.accessors[i].bufferView;
  if (bv === undefined) continue;
  for (let j = 0; j < g.accessors.length; j++) {
    if (j !== i && g.accessors[j].bufferView === bv) keepView.add(bv);
  }
}
const viewOffset = new Map();
for (const bv of [...keepView].sort((a, b) => a - b)) {
  const def = g.bufferViews[bv];
  const at = writeBytes(bin.subarray(def.byteOffset ?? 0, (def.byteOffset ?? 0) + def.byteLength));
  viewOffset.set(bv, at);
}
for (const [bv, at] of viewOffset) g.bufferViews[bv].byteOffset = at;

let beforeVerts = 0; let afterVerts = 0; let beforeTris = 0; let afterTris = 0;
for (const mesh of g.meshes) {
  for (const prim of mesh.primitives) {
    const posAcc = g.accessors[prim.attributes.POSITION];
    const indexAcc = g.accessors[prim.indices];
    beforeVerts += posAcc.count;
    beforeTris += indexAcc.count / 3;

    const srcPos = readAccessor(prim.attributes.POSITION);
    // meshoptimizer wants xyz triples; positions are already VEC3.
    const pos = new Float32Array(srcPos.length);
    pos.set(srcPos);
    let indices = readAccessor(prim.indices);
    if (indexAcc.componentType !== 5125) indices = new Uint32Array(indices);

    const target = Math.max(3, Math.floor((indices.length * RATIO) / 3) * 3);
    const [outIdx] = MeshoptSimplifier.simplify(indices, pos, 3, target, MAXERR, ['LockBorder']);

    // Compact: build the used-vertex list in first-use order.
    const remap = new Int32Array(posAcc.count).fill(-1);
    const newCount = [];
    for (let i = 0; i < outIdx.length; i++) {
      const v = outIdx[i];
      if (remap[v] < 0) { remap[v] = newCount.length; newCount.push(v); }
    }
    const compactIdx = new Uint32Array(outIdx.length);
    for (let i = 0; i < outIdx.length; i++) compactIdx[i] = remap[outIdx[i]];

    const count = newCount.length;
    for (const name of Object.keys(prim.attributes)) {
      prim.attributes[name] = copyAttribute(prim.attributes[name], newCount, count);
    }
    const at = writeBytes(compactIdx);
    const viewIndex = bufferViewCount++;
    g.bufferViews.push({ buffer: 0, byteOffset: at, byteLength: compactIdx.byteLength });
    prim.indices = accessorCount++;
    g.accessors.push({ bufferView: viewIndex, componentType: 5125, count: compactIdx.length, type: 'SCALAR' });

    // Bounds keep the glTF validators happy and give the loader a starting box.
    const posAttr = g.accessors[prim.attributes.POSITION];
    let mn = [Infinity, Infinity, Infinity]; let mx = [-Infinity, -Infinity, -Infinity];
    const pdata = readAccessor(prim.attributes.POSITION);
    for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) {
      const v = pdata[i * 3 + k];
      if (v < mn[k]) mn[k] = v;
      if (v > mx[k]) mx[k] = v;
    }
    posAttr.min = mn; posAttr.max = mx;

    afterVerts += count;
    afterTris += compactIdx.length / 3;
  }
}

// --- rebuild the GLB -------------------------------------------------------
const binBuf = Buffer.concat(chunks);
const jsonBytes = new TextEncoder().encode(JSON.stringify(g));
const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
const binPad = (4 - (binBuf.length % 4)) % 4;
const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + binBuf.length + binPad;
const out = Buffer.alloc(total);
out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
out.writeUInt32LE(jsonBytes.length + jsonPad, 12); out.writeUInt32LE(0x4e4f534a, 16);
jsonBytes.forEach((b, i) => { out[20 + i] = b; });
for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
let o = 20 + jsonBytes.length + jsonPad;
out.writeUInt32LE(binBuf.length + binPad, o); out.writeUInt32LE(0x004e4942, o + 4);
binBuf.copy(out, o + 8);
writeFileSync(outPath, out);

console.log(`${basename(inPath)} -> ${basename(outPath)}`);
console.log(`  verts ${beforeVerts} -> ${afterVerts} (${(100 * afterVerts / beforeVerts).toFixed(1)}%)`);
console.log(`  tris  ${beforeTris} -> ${afterTris} (${(100 * afterTris / beforeTris).toFixed(1)}%)`);
console.log(`  size  ${(readFileSync(inPath).length / 1e6).toFixed(2)} MB -> ${(total / 1e6).toFixed(2)} MB`);
