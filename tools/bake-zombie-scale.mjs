/**
 * Bake a uniform vertex scale into the zombie GLB.
 *
 * Why this exists: the zombie's skeleton lives at ~1.60 m while its mesh is
 * authored at ~2.27 m (the body nodes carry a 1.24 scale on top). Every bone
 * matrix therefore displaces geometry authored in a larger space than the bones
 * assume, and the surplus shows up as a body that inflates sideways the moment
 * the arms come down — measured 1.49 m wide at 1.75 m tall, which reads as a
 * giant. Shrinking the vertices to the skeleton's own units removes the excess;
 * after that the only remaining knob is the skeleton's own scale, which is a
 * rigid transform and cannot distort anything.
 *
 * Used instead of a runtime `geometry.scale()` so the asset is correct for every
 * consumer — the game, the silhouette probes, any viewer.
 *
 *   node tools/bake-zombie-scale.mjs --k 0.80 [--out <file>]
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const K = Number(argOf('--k', '1'));
// `--file` lets the high-poly zombie.glb go through the same bake.
const SRC = argOf('--file', join(ROOT, 'public', 'models', 'zombie', 'zombie_lod.glb'));
const BAK = join(ROOT, 'backup', `${basename(SRC, '.glb')}.orig.glb`);
const OUT = argOf('--out', SRC);
if (!(K > 0.1 && K < 2)) throw new Error(`bad --k ${K}`);

// Always scale the pristine file so repeated runs never compound.
const input = existsSync(BAK) ? BAK : SRC;
if (!existsSync(BAK)) copyFileSync(SRC, BAK);

const buf = readFileSync(input);
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const magic = dv.getUint32(0, true);
if (magic !== 0x46546c67) throw new Error('not a GLB');
const total = dv.getUint32(8, true);
const jsonLen = dv.getUint32(12, true);
const json = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8'));
const binHead = 20 + jsonLen;
const binLen = dv.getUint32(binHead, true);
const binType = dv.getUint32(binHead + 4, true);
if (binType !== 0x004e4942) throw new Error('second chunk is not BIN');
const bin = Buffer.from(buf.slice(binHead + 8, binHead + 8 + binLen));

const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

const positions = new Set();
for (const mesh of json.meshes ?? []) {
  for (const prim of mesh.primitives ?? []) {
    if (prim.attributes?.POSITION !== undefined) positions.add(prim.attributes.POSITION);
  }
}

let touched = 0;
for (const ai of positions) {
  const acc = json.accessors[ai];
  if (acc.componentType !== 5126 || NCOMP[acc.type] !== 3) throw new Error(`accessor ${ai} is not float VEC3`);
  const bv = json.bufferViews[acc.bufferView];
  const stride = bv.byteStride ?? 12;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  for (let i = 0; i < acc.count; i++) {
    const o = base + i * stride;
    bin.writeFloatLE(bin.readFloatLE(o) * K, o);
    bin.writeFloatLE(bin.readFloatLE(o + 4) * K, o + 4);
    bin.writeFloatLE(bin.readFloatLE(o + 8) * K, o + 8);
  }
  if (acc.min) acc.min = acc.min.map((n) => n * K);
  if (acc.max) acc.max = acc.max.map((n) => n * K);
  touched++;
}

let jsonStr = JSON.stringify(json);
while (jsonStr.length % 4 !== 0) jsonStr += ' ';
const jsonBytes = Buffer.from(jsonStr, 'utf8');
const binPad = (4 - (binLen % 4)) % 4;
const binBytes = Buffer.concat([bin, Buffer.alloc(binPad)]);

const head = Buffer.alloc(12);
head.writeUInt32LE(0x46546c67, 0);
head.writeUInt32LE(2, 4);
head.writeUInt32LE(12 + 8 + jsonBytes.length + 8 + binBytes.length, 8);
const jc = Buffer.alloc(8);
jc.writeUInt32LE(jsonBytes.length, 0);
jc.writeUInt32LE(0x4e4f534a, 4);
const bc = Buffer.alloc(8);
bc.writeUInt32LE(binBytes.length, 0);
bc.writeUInt32LE(0x004e4942, 4);

const out = Buffer.concat([head, jc, jsonBytes, bc, binBytes]);
writeFileSync(OUT, out);

console.log(`[bake] k=${K}  vertex accessors=${touched}  ${input.endsWith('.orig.glb') ? '(from backup)' : '(from source)'}`);
console.log(`[bake] wrote ${OUT}  ${buf.length} -> ${out.length} bytes  (${total} declared)`);
