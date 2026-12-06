/* Offline preview of the two planned terrain edits, applied to the CURRENT
 * baked heightmap. No files are written. Lets us check #8 and #10 before
 * committing to an 11-minute rebake. */
import fs from 'node:fs';
import {
  ISLAND, ISLAND_HEIGHTMAP, OVERFLOW_CREEK, SITES, resampleSpline,
} from '../src/shared/island.js';

const bin = fs.readFileSync(`public/terrain/${ISLAND_HEIGHTMAP}`);
const res = bin.readUInt32LE(12);
const sim = bin.readUInt32LE(16);
const ws = bin.readFloatLE(20);
const H = new Float32Array(bin.buffer, bin.byteOffset + 40, res * res);
const W = new Float32Array(bin.buffer, bin.byteOffset + 40 + res * res * 4, sim * sim);

const bilinear = (A, n, x, z) => {
  const gx = Math.min(Math.max((x / ws + 0.5) * n - 0.5, 0), n - 1.001);
  const gz = Math.min(Math.max((z / ws + 0.5) * n - 0.5, 0), n - 1.001);
  const x0 = Math.floor(gx); const z0 = Math.floor(gz);
  const fx = gx - x0; const fz = gz - z0;
  const i = (a, b) => A[Math.min(b, n - 1) * n + Math.min(a, n - 1)] ?? -1e4;
  return (i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx) * (1 - fz)
    + (i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx) * fz;
};
const hAt = (x, z) => bilinear(H, res, x, z);
const wAt = (x, z) => bilinear(W, sim, x, z);
const smoothstep = (e0, e1, x) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

/* #8: raise the sea-level flat west of the mill pond to a low accretion
 * terrace. Fill only, never cut; wide feather so the fill edge is not a new
 * scarp. */
function fillFlat(x, z, h) {
  const r = Math.hypot((x + 95) / 50, (z - 135) / 60);
  const w = smoothstep(1.25, 0.55, r);
  return h + Math.max(0, 7.0 - (h - ISLAND.seaLevel)) * w;
}

/* #10: grade the ground just outside the liuwan terrace along its own
 * footprint. Cut the east scarp fully; raise the lake side only gently. */
function gradeLiuwan(x, z, h) {
  const s = SITES.find((v) => v.id === 'liuwan');
  const th = (s.rot * Math.PI) / 180;
  const dx = x - s.x; const dz = z - s.z;
  const u = dx * Math.cos(th) + dz * Math.sin(th);
  const v = -dx * Math.sin(th) + dz * Math.cos(th);
  const d = Math.max(Math.max(Math.abs(u) - s.hw, Math.abs(v) - s.hh), 0);
  if (d <= 0) return h;
  const targetRel = ISLAND.seaLevel + 27.1 + Math.tan((10 * Math.PI) / 180) * d;
  const fade = smoothstep(0, 6, d) * (1 - smoothstep(35, 110, d));
  // asymmetric: full grading where terrain is higher than the target, gentle
  // fill where it is lower (protects the lake shore at x~276)
  const w = fade * (0.35 + 0.65 * smoothstep(targetRel - 1, targetRel + 1, h));
  return h * (1 - w) + targetRel * w;
}

/* Lake outlet: the lake rim sits at 162 while the creek bed is 156 only a few
 * metres away, which makes the two outer bank samples read 47/42 degrees.
 * Cut a graded sill through the rim instead of leaving a 4 m cliff. */
function cutOutlet(x, z, h) {
  const r = Math.hypot((x - 25) / 70, (z - 485) / 45);
  const w = smoothstep(1.0, 0.4, r);
  const target = ISLAND.seaLevel + 15.5;
  return h - Math.max(0, h - target) * w;
}

const mod = (x, z) => cutOutlet(x, z, gradeLiuwan(x, z, fillFlat(x, z, hAt(x, z))));
const slope = (fn, x, z, e = 3) => Math.atan(Math.hypot(
  (fn(x + e, z) - fn(x - e, z)) / (2 * e),
  (fn(x, z + e) - fn(x, z - e)) / (2 * e),
)) * 180 / Math.PI;

// #8 bank points (same as verify_island)
const creek = resampleSpline(OVERFLOW_CREEK, 6);
const banks = [];
for (let i = 1; i < creek.length - 1; i++) {
  const [x, z] = creek[i];
  const tx = creek[i + 1][0] - creek[i - 1][0];
  const tz = creek[i + 1][1] - creek[i - 1][1];
  const tl = Math.hypot(tx, tz) || 1;
  for (const side of [-30, 30]) {
    const sx = x - (tz / tl) * side; const sz = z + (tx / tl) * side;
    if (wAt(sx, sz) - hAt(sx, sz) > 0.02) continue;
    banks.push({ x: sx, z: sz, before: slope(hAt, sx, sz), after: slope(mod, sx, sz), h: mod(sx, sz) });
  }
}
const w8 = banks.reduce((a, b) => Math.max(a, b.after), 0);
console.log(`#8 bank slope: ${Math.max(...banks.map((b) => b.before)).toFixed(1)}° -> ${w8.toFixed(1)}°`);
banks.sort((a, b) => b.after - a.after).forEach((b) => {
  if (b.before > 20 || b.after > 18) console.log('  ', b.x.toFixed(0), b.z.toFixed(0), b.before.toFixed(1), '->', b.after.toFixed(1), 'h', b.h.toFixed(1));
});

// #10 liuwan edge points (same as verify_island)
const s = SITES.find((v) => v.id === 'liuwan');
const th = (s.rot * Math.PI) / 180;
const edges = [];
for (let a = 0; a < 16; a++) {
  const ang = (a / 16) * Math.PI * 2;
  for (const r of [10, 20, 30]) {
    const u = Math.cos(ang) * (s.hw + r);
    const v = Math.sin(ang) * (s.hh + r);
    const x = s.x + u * Math.cos(th) - v * Math.sin(th);
    const z = s.z + u * Math.sin(th) + v * Math.cos(th);
    if (wAt(x, z) - hAt(x, z) > 0.02) continue;
    edges.push({ x, z, before: slope(hAt, x, z), after: slope(mod, x, z), h: mod(x, z) });
  }
}
const w10 = edges.reduce((a, b) => Math.max(a, b.after), 0);
console.log(`#10 liuwan edge: ${Math.max(...edges.map((b) => b.before)).toFixed(1)}° -> ${w10.toFixed(1)}°`);
edges.sort((a, b) => b.after - a.after).slice(0, 5).forEach((b) => console.log('  ', b.x.toFixed(0), b.z.toFixed(0), b.before.toFixed(1), '->', b.after.toFixed(1), 'h', b.h.toFixed(1)));

// lake shore sanity — must not be raised into a wall
for (const x of [260, 270, 280, 290, 300]) {
  console.log(`lake side x=${x},z=637: ${hAt(x, 637).toFixed(1)} -> ${mod(x, 637).toFixed(1)}`);
}
