/**
 * diag-roads.mjs — where exactly do the roads get too steep?
 *
 * verify_island #12 reports one worst sample per road, which is not enough to
 * re-route: a single 71° sample could be one bad texel or a 200 m cliff walk.
 * This prints every CONTIGUOUS over-limit run per road, mapped back to the
 * control-point interval it falls in, plus the terrain profile there.
 *
 * Usage: node tools/diag-roads.mjs [limitDeg]
 */
import fs from 'node:fs';
import {
  ROADS, SITES, ISLAND, ISLAND_HEIGHTMAP, resampleSpline,
} from '../src/shared/island.js';

const LIMIT = Number(process.argv[2] ?? 25);
const bin = fs.readFileSync(`public/terrain/${ISLAND_HEIGHTMAP}`);
const res = bin.readUInt32LE(12);
const sim = bin.readUInt32LE(16);
const worldSize = bin.readFloatLE(20);
const heights = new Float32Array(bin.buffer, bin.byteOffset + 40, res * res);
const water = new Float32Array(bin.buffer, bin.byteOffset + 40 + res * res * 4, sim * sim);
const SEA = ISLAND.seaLevel;
const TEXEL = worldSize / res;

function heightAt(x, z) {
  const gx = Math.min(Math.max((x / worldSize + 0.5) * res - 0.5, 0), res - 1.001);
  const gz = Math.min(Math.max((z / worldSize + 0.5) * res - 0.5, 0), res - 1.001);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fz = gz - z0;
  const i = (xx, zz) => heights[Math.min(zz, res - 1) * res + Math.min(xx, res - 1)] ?? 0;
  const a = i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx;
  const b = i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx;
  return a * (1 - fz) + b * fz;
}
function waterAt(x, z) {
  const gx = Math.min(Math.max((x / worldSize + 0.5) * sim - 0.5, 0), sim - 1.001);
  const gz = Math.min(Math.max((z / worldSize + 0.5) * sim - 0.5, 0), sim - 1.001);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fz = gz - z0;
  const i = (xx, zz) => water[Math.min(zz, sim - 1) * sim + Math.min(xx, sim - 1)] ?? -1e4;
  const a = i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx;
  const b = i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx;
  return a * (1 - fz) + b * fz;
}
const depthAt = (x, z) => waterAt(x, z) - heightAt(x, z);
function slopeDegAt(x, z, h = 4) {
  const sx = (heightAt(x + h, z) - heightAt(x - h, z)) / (2 * h);
  const sz = (heightAt(x, z + h) - heightAt(x, z - h)) / (2 * h);
  return (Math.atan(Math.hypot(sx, sz)) * 180) / Math.PI;
}

// which control-point interval does a world point belong to?
function intervalOf(road, p, pts) {
  let best = 0;
  let bd = Infinity;
  for (let k = 0; k < pts.length - 1; k++) {
    const [ax, az] = pts[k];
    const [bx, bz] = pts[k + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(p[0] - (ax + dx * t), p[1] - (az + dz * t));
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}

const siteNear = (x, z) => {
  let best = null;
  let bd = 120;
  for (const s of SITES) {
    const d = Math.hypot(s.x - x, s.z - z);
    if (d < bd) { bd = d; best = s.id; }
  }
  return best ? `${best}(${bd.toFixed(0)}m)` : '';
};

console.log(`limit ${LIMIT}°  texel ${TEXEL.toFixed(2)} m\n`);
for (const r of ROADS) {
  const pts = resampleSpline(r.pts, 4);
  const runs = [];
  let cur = null;
  for (let k = 0; k < pts.length; k++) {
    const [x, z] = pts[k];
    const wet = depthAt(x, z) > 0.02;
    const s = wet ? null : slopeDegAt(x, z, 4);
    const over = s !== null && s > LIMIT;
    if (over) {
      if (!cur) cur = { k0: k, k1: k, worst: s, at: [x, z], wet: 0 };
      cur.k1 = k;
      if (s > cur.worst) { cur.worst = s; cur.at = [x, z]; }
    } else if (cur) {
      runs.push(cur);
      cur = null;
    }
  }
  if (cur) runs.push(cur);
  if (!runs.length) continue;

  const total = pts.reduce((a, p, k) => (k ? a + Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]) : 0), 0);
  console.log(`── ${r.id}  ${r.name}  (${r.kind}, 全长 ${total.toFixed(0)} m, ${runs.length} 段超限)`);
  for (const run of runs) {
    const a = pts[run.k0];
    const b = pts[run.k1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const iv = intervalOf(r, run.at, r.pts);
    const h0 = heightAt(a[0], a[1]);
    const h1 = heightAt(b[0], b[1]);
    console.log(
      `   区间#${iv} [${r.pts[iv].join(',')}]→[${r.pts[iv + 1].join(',')}]`
      + `  长 ${len.toFixed(0)} m  最陡 ${run.worst.toFixed(1)}° @(${run.at[0].toFixed(0)},${run.at[1].toFixed(0)})`
      + `  高程 ${h0.toFixed(1)}→${h1.toFixed(1)}  ${siteNear(run.at[0], run.at[1])}`,
    );
  }
  console.log('');
}
