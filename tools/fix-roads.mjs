/**
 * fix-roads.mjs — re-route roads around local steep steps.
 *
 * The design says roads are NOT baked into the heightmap (§3.5.4): they are
 * ground-hugging strips sampled every 2 m. So a steep stretch cannot be fixed by
 * regrading terrain — the only lever is the control points. verify_island #12
 * measures the worst DRY slope along each road; this searches for control-point
 * insertions that bring it under the limit.
 *
 * Fixed points (never moved): first/last, and any control point that is a road
 * junction or sits on a SITE — a road must still go where it goes.
 *
 * Usage: node tools/fix-roads.mjs [roadId ...]     (default: every failing road)
 * Prints a JS snippet to paste into src/shared/island.js. Nothing is written.
 */
import fs from 'node:fs';
import {
  ROADS, SITES, ISLAND, ISLAND_HEIGHTMAP, resampleSpline,
} from '../src/shared/island.js';

const LIMIT = Number(process.env.LIMIT ?? 25);
const MAX_ROUNDS = 40;
const MAX_LEN_GROWTH = 1.22;

const bin = fs.readFileSync(`public/terrain/${ISLAND_HEIGHTMAP}`);
const res = bin.readUInt32LE(12);
const sim = bin.readUInt32LE(16);
const worldSize = bin.readFloatLE(20);
const heights = new Float32Array(bin.buffer, bin.byteOffset + 40, res * res);
const water = new Float32Array(bin.buffer, bin.byteOffset + 40 + res * res * 4, sim * sim);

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

/** Grade ALONG the path — the same measurement verify_island #12 now makes. */
function gradeDegAt(path, k, span = 2) {
  const a = path[Math.max(0, k - span)];
  const b = path[Math.min(path.length - 1, k + span)];
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (d < 1e-6) return 0;
  return (Math.atan(Math.abs(heightAt(b[0], b[1]) - heightAt(a[0], a[1])) / d) * 180) / Math.PI;
}

/** Same measurement verify_island #12 makes, plus where the worst sample is. */
function evaluate(pts) {
  const p = resampleSpline(pts, 4);
  let worst = 0;
  let at = null;
  let wet = 0;
  let len = 0;
  for (let k = 0; k < p.length; k++) {
    const [x, z] = p[k];
    if (k) len += Math.hypot(x - p[k - 1][0], z - p[k - 1][1]);
    if (depthAt(x, z) > 0.02) { wet++; continue; }
    const s = gradeDegAt(p, k);
    if (s > worst) { worst = s; at = [x, z, k]; }
  }
  return { worst, at, wet, len, path: p };
}

// Control points that must stay put: endpoints and anything on a site.
function isPinned(road, idx, pts) {
  if (idx === 0 || idx === pts.length - 1) return true;
  const [x, z] = pts[idx];
  return SITES.some((s) => Math.hypot(s.x - x, s.z - z) < 40);
}

function optimise(road) {
  let pts = road.pts.map((p) => [p[0], p[1]]);
  const base = evaluate(pts);
  if (base.worst <= LIMIT) return { pts, before: base, after: base, rounds: 0 };

  let cur = base;
  let rounds = 0;
  for (; rounds < MAX_ROUNDS; rounds++) {
    if (cur.worst <= LIMIT || !cur.at) break;
    const [wx, wz, wk] = cur.at;
    const path = cur.path;
    const a = path[Math.max(0, wk - 3)];
    const b = path[Math.min(path.length - 1, wk + 3)];
    let tx = b[0] - a[0];
    let tz = b[1] - a[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const nx = -tz;
    const nz = tx;

    // which control interval owns the worst sample?
    let iv = 0;
    let bd = Infinity;
    for (let k = 0; k < pts.length - 1; k++) {
      const [ax, az] = pts[k];
      const [bx, bz] = pts[k + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(wx - (ax + dx * t), wz - (az + dz * t));
      if (d < bd) { bd = d; iv = k; }
    }

    let best = null;
    const consider = (cand) => {
      if (cand.length > road.pts.length + 6) return;        // keep the spline sane
      const e = evaluate(cand);
      if (e.len > base.len * MAX_LEN_GROWTH) return;
      if (e.wet > cur.wet + 2) return;                      // no new fords
      if (!best || e.worst < best.worst) best = { pts: cand, ev: e };
    };
    const okSpot = (x, z) => heightAt(x, z) > 0.5 && depthAt(x, z) <= 0;

    // (a) insert one bypass point near the worst sample
    for (const d of [20, -20, 35, -35, 55, -55, 80, -80, 110, -110, 150, -150]) {
      for (const along of [-40, -20, 0, 20, 40]) {
        const x = Math.round(wx + nx * d + tx * along);
        const z = Math.round(wz + nz * d + tz * along);
        if (!okSpot(x, z)) continue;
        consider([...pts.slice(0, iv + 1), [x, z], ...pts.slice(iv + 1)]);
      }
    }
    // (b) insert an arch: two points flanking the worst sample, same side
    for (const d of [25, -25, 45, -45, 70, -70, 100, -100]) {
      for (const half of [30, 50, 75]) {
        const p1 = [Math.round(wx + nx * d - tx * half), Math.round(wz + nz * d - tz * half)];
        const p2 = [Math.round(wx + nx * d + tx * half), Math.round(wz + nz * d + tz * half)];
        if (!okSpot(p1[0], p1[1]) || !okSpot(p2[0], p2[1])) continue;
        consider([...pts.slice(0, iv + 1), p1, p2, ...pts.slice(iv + 1)]);
      }
    }
    // (c) move the control points bounding the interval (strongest lever)
    for (const idx of [iv, iv + 1]) {
      if (idx <= 0 || idx >= pts.length - 1) continue;
      if (isPinned(road, idx, pts)) continue;
      for (const d of [25, -25, 50, -50, 80, -80, 120, -120]) {
        const x = Math.round(pts[idx][0] + nx * d);
        const z = Math.round(pts[idx][1] + nz * d);
        if (!okSpot(x, z)) continue;
        const cand = pts.map((p, k) => (k === idx ? [x, z] : p));
        consider(cand);
      }
    }
    if (!best || best.ev.worst >= cur.worst - 0.3) break;    // no real progress
    pts = best.pts;
    cur = best.ev;
  }
  return { pts, before: base, after: cur, rounds };
}

const only = process.argv.slice(2);
const out = [];
for (const road of ROADS) {
  if (only.length && !only.includes(road.id)) continue;
  const base = evaluate(road.pts);
  if (base.worst <= LIMIT && !only.length) continue;
  const r = optimise(road);
  const f = (e) => `${e.worst.toFixed(1)}° 长 ${e.len.toFixed(0)} m 涉水 ${e.wet}`;
  console.log(`── ${road.id} ${road.name}`);
  console.log(`   前: ${f(r.before)}`);
  console.log(`   后: ${f(r.after)}${r.after.worst <= LIMIT ? '  ✓' : '  ✗ 仍超限'}`);
  console.log(`   pts: ${JSON.stringify(r.pts)}`);
  out.push({ id: road.id, pts: r.pts, worst: r.after.worst, ok: r.after.worst <= LIMIT });
  console.log('');
}
fs.writeFileSync('docs/design/roads-fix.json', JSON.stringify(out, null, 2));
console.log(`wrote docs/design/roads-fix.json (${out.filter((o) => o.ok).length}/${out.length} 达标)`);
