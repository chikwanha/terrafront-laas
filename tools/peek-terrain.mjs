import fs from 'node:fs';
import { ISLAND, ISLAND_HEIGHTMAP } from '../src/shared/island.js';

const bin = fs.readFileSync(`public/terrain/${ISLAND_HEIGHTMAP}`);
const res = bin.readUInt32LE(12);
const sim = bin.readUInt32LE(16);
const ws = bin.readFloatLE(20);
const H = new Float32Array(bin.buffer, bin.byteOffset + 40, res * res);
const W = new Float32Array(bin.buffer, bin.byteOffset + 40 + res * res * 4, sim * sim);
const hAt = (x, z) => {
  const gx = Math.min(Math.max((x / ws + 0.5) * res - 0.5, 0), res - 1.001);
  const gz = Math.min(Math.max((z / ws + 0.5) * res - 0.5, 0), res - 1.001);
  const x0 = Math.floor(gx); const z0 = Math.floor(gz);
  const fx = gx - x0; const fz = gz - z0;
  const i = (a, b) => H[Math.min(b, res - 1) * res + Math.min(a, res - 1)] ?? 0;
  return (i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx) * (1 - fz)
    + (i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx) * fz;
};
const wAt = (x, z) => {
  const gx = Math.min(Math.max((x / ws + 0.5) * sim - 0.5, 0), sim - 1.001);
  const gz = Math.min(Math.max((z / ws + 0.5) * sim - 0.5, 0), sim - 1.001);
  const x0 = Math.floor(gx); const z0 = Math.floor(gz);
  const fx = gx - x0; const fz = gz - z0;
  const i = (a, b) => W[Math.min(b, sim - 1) * sim + Math.min(a, sim - 1)] ?? -1e4;
  return (i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx) * (1 - fz)
    + (i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx) * fz;
};

// args: x0 x1 dx z0 z1 dz
const [x0, x1, dx, z0, z1, dz] = process.argv.slice(2).map(Number);
const xs = [];
for (let x = x0; x <= x1; x += dx) xs.push(x);
console.log('wet cells marked *   (row = z, col = x)');
console.log('     z'.padEnd(8) + xs.map((x) => String(x).padStart(6)).join(''));
for (let z = z0; z <= z1; z += dz) {
  let row = String(z).padStart(8);
  for (const x of xs) {
    const h = hAt(x, z);
    const w = wAt(x, z);
    row += (w > h + 0.02 ? '*' : ' ') + h.toFixed(0).padStart(5);
  }
  console.log(row);
}
