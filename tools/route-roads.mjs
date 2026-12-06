/**
 * route-roads.mjs — re-route roads by slope-constrained grid pathfinding.
 *
 * Why not nudge control points: #12 measures the grade ALONG the road, so a
 * steep stretch means the path is too short for the climb, not that it clips a
 * bump. Local bypasses cannot fix that, and on short roads whose endpoints are
 * junctions sitting on a slope (karst, millspur, east) they cannot even start.
 *
 * This does what a road engineer would: for each stretch between two fixed
 * waypoints, find the CHEAPEST path on a coarse height grid whose every step
 * stays under the grade limit — which naturally produces traverses and
 * switchbacks. Fixed waypoints (endpoints, sites, junctions) are never moved,
 * so the network topology is preserved exactly.
 *
 * Usage: node tools/route-roads.mjs [roadId ...]
 * Prints control points to paste into src/shared/island.js. Writes nothing to
 * src/ — the result is reviewed first.
 */
import fs from 'node:fs';
import {
  ROADS, SITES, ISLAND, ISLAND_HEIGHTMAP, resampleSpline,
} from '../src/shared/island.js';

const LIMIT = Number(process.env.LIMIT ?? 25);
const CELL = Number(process.env.CELL ?? 6);        // m per routing grid cell
const STEP = 4;                                    // resample step, matches verify
// The routing grid averages the terrain over CELL metres while verify samples
// the full-resolution heightmap every 4 m, so a path that is exactly at the
// limit on the grid measures a couple of degrees over it in verify. Aim below.
const MARGIN = Number(process.env.MARGIN ?? 2);
// Turning costs money: a real road does not zig-zag on the 8-connected grid, and
// a zig-zag path collapses into closely spaced control points whose Catmull-Rom
// overshoot invents fresh steepness. Dijkstra state therefore carries the
// heading, and a turn pays a penalty.
const TURN_COST = Number(process.env.TURN_COST ?? 1.2);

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

// ------------------------------------------------------- routing grid ------
const GN = Math.floor(worldSize / CELL);
const gh = new Float32Array(GN * GN);
const gw = new Float32Array(GN * GN);
for (let j = 0; j < GN; j++) {
  for (let i = 0; i < GN; i++) {
    const x = (i + 0.5) * CELL - worldSize / 2;
    const z = (j + 0.5) * CELL - worldSize / 2;
    gh[j * GN + i] = heightAt(x, z);
    gw[j * GN + i] = Math.max(0, depthAt(x, z));
  }
}
const cellOf = (x, z) => [
  Math.min(GN - 1, Math.max(0, Math.floor((x + worldSize / 2) / CELL))),
  Math.min(GN - 1, Math.max(0, Math.floor((z + worldSize / 2) / CELL))),
];
const centreOf = (i, j) => [(i + 0.5) * CELL - worldSize / 2, (j + 0.5) * CELL - worldSize / 2];

const TAN_LIMIT = Math.tan(((LIMIT - MARGIN) * Math.PI) / 180);

/**
 * Dijkstra over (cell, heading) with a hard per-step grade cap, a soft penalty
 * for water, and a turn penalty that keeps the result road-shaped.
 */
function route(ax, az, bx, bz, allowWet) {
  const [si, sj] = cellOf(ax, az);
  const [ti, tj] = cellOf(bx, bz);
  const N = GN * GN;
  const ND = 8;
  const dist = new Float32Array(N * ND).fill(Infinity);
  const prev = new Int32Array(N * ND).fill(-1);
  const done = new Uint8Array(N * ND);
  const heap = [];
  const push = (c, n) => {
    heap.push([c, n]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };

  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const start = sj * GN + si;
  const goal = tj * GN + ti;
  // seed every heading so the start is not biased
  for (let d = 0; d < ND; d++) {
    dist[start * ND + d] = 0;
    push(0, start * ND + d);
  }

  let goalState = -1;
  while (heap.length) {
    const [c, s] = pop();
    if (done[s]) continue;
    done[s] = 1;
    const n = (s / ND) | 0;
    const hd = s % ND;
    if (n === goal) { goalState = s; break; }
    const ni = n % GN;
    const nj = (n / GN) | 0;
    for (let d2 = 0; d2 < ND; d2++) {
      const [di, dj] = NB[d2];
      const i2 = ni + di;
      const j2 = nj + dj;
      if (i2 < 0 || j2 < 0 || i2 >= GN || j2 >= GN) continue;
      const m = j2 * GN + i2;
      const ms = m * ND + d2;
      if (done[ms]) continue;
      const mul = di && dj ? Math.SQRT2 : 1;
      const dh = Math.abs(gh[m] - gh[n]);
      const d = mul * CELL;
      if (dh / d > TAN_LIMIT) continue;                 // hard grade cap
      if (!allowWet && gw[m] > 0.05) continue;          // dry routes only
      const grade = dh / d;
      // heading change: 0 = straight on, 1 = right angle, 2 = reversal
      const [h1x, h1z] = NB[hd];
      const [h2x, h2z] = NB[d2];
      const turn = (1 - (h1x * h2x + h1z * h2z) / (Math.hypot(h1x, h1z) * Math.hypot(h2x, h2z))) / 2;
      const cost = d * (1 + 2.5 * grade + 6 * gw[m]) + TURN_COST * turn * CELL;
      if (c + cost < dist[ms]) {
        dist[ms] = c + cost;
        prev[ms] = s;
        push(c + cost, ms);
      }
    }
  }
  if (goalState < 0) return null;
  const cells = [];
  for (let s = goalState; s !== -1; s = prev[s]) cells.push((s / ND) | 0);
  cells.reverse();
  return cells.map((n) => centreOf(n % GN, (n / GN) | 0));
}

/** Douglas-Peucker — collapse the grid path into a handful of control points. */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  let maxD = 0;
  let idx = 0;
  const [ax, az] = pts[0];
  const [bx, bz] = pts[pts.length - 1];
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz || 1;
  for (let k = 1; k < pts.length - 1; k++) {
    const [px, pz] = pts[k];
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
    const d = Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
    if (d > maxD) { maxD = d; idx = k; }
  }
  if (maxD <= tol) return [pts[0], pts[pts.length - 1]];
  const left = simplify(pts.slice(0, idx + 1), tol);
  const right = simplify(pts.slice(idx), tol);
  return [...left.slice(0, -1), ...right];
}

// ------------------------------------------------------------ measuring ---
function gradeDegAt(path, k, span = 2) {
  const a = path[Math.max(0, k - span)];
  const b = path[Math.min(path.length - 1, k + span)];
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (d < 1e-6) return 0;
  return (Math.atan(Math.abs(heightAt(b[0], b[1]) - heightAt(a[0], a[1])) / d) * 180) / Math.PI;
}
function evaluate(pts) {
  const p = resampleSpline(pts, STEP);
  let worst = 0;
  let wet = 0;
  let len = 0;
  for (let k = 0; k < p.length; k++) {
    const [x, z] = p[k];
    if (k) len += Math.hypot(x - p[k - 1][0], z - p[k - 1][1]);
    if (depthAt(x, z) > 0.02) { wet++; continue; }
    worst = Math.max(worst, gradeDegAt(p, k));
  }
  return { worst, wet, len };
}

// --------------------------------------------------- fixed waypoints -------
// A control point is fixed if it is an endpoint, sits on a SITE, or is shared
// with another road (a junction). Everything else is free.
const shared = new Map();
for (const r of ROADS) {
  for (const p of r.pts) {
    const key = `${Math.round(p[0] / 5)},${Math.round(p[1] / 5)}`;
    shared.set(key, (shared.get(key) ?? 0) + 1);
  }
}
function isFixed(road, idx, pts) {
  if (idx === 0 || idx === pts.length - 1) return true;
  const [x, z] = pts[idx];
  if (SITES.some((s) => Math.hypot(s.x - x, s.z - z) < 40)) return true;
  const key = `${Math.round(x / 5)},${Math.round(z / 5)}`;
  if ((shared.get(key) ?? 0) > 1) return true;
  // this road's own repeated point (a loop) counts as a junction too
  return pts.some((p, k) => k !== idx && Math.hypot(p[0] - x, p[1] - z) < 5);
}

const only = process.argv.slice(2);
const out = [];
for (const road of ROADS) {
  if (only.length && !only.includes(road.id)) continue;
  const base = evaluate(road.pts);
  if (base.worst <= LIMIT && !only.length) continue;

  const pts = road.pts;
  const next = [pts[0]];
  let failed = 0;
  for (let k = 0; k < pts.length - 1; k++) {
    const [ax, az] = pts[k];
    const [bx, bz] = pts[k + 1];
    const seg = evaluate([pts[k], pts[k + 1]]);
    if (seg.worst <= LIMIT) {
      if (k > 0) next.push(pts[k + 1]);
      continue;
    }
    // Fixed endpoints do NOT block re-routing: pathfinding keeps both ends and
    // only changes what lies between them. Only a stretch with no feasible path
    // at all is a real dead end.
    // route it; keep the original crossing if the route would ford water the
    // straight line did not
    const straightWet = depthAt((ax + bx) / 2, (az + bz) / 2) > 0.02;
    let cells = route(ax, az, bx, bz, straightWet);
    if (!cells) cells = route(ax, az, bx, bz, true);
    if (!cells) {
      console.log(`   ! 区间 ${k}→${k + 1} 无可行路径（地形整体过陡）`);
      failed++;
      if (k > 0) next.push(pts[k + 1]);
      continue;
    }
    const simp = simplify(cells, 4);
    for (let q = 1; q < simp.length; q++) {
      next.push([Math.round(simp[q][0]), Math.round(simp[q][1])]);
    }
  }
  const after = evaluate(next);
  const f = (e) => `${e.worst.toFixed(1)}° 长 ${e.len.toFixed(0)} m 涉水 ${e.wet}`;
  console.log(`── ${road.id} ${road.name}`);
  console.log(`   前: ${f(base)}`);
  console.log(`   后: ${f(after)}${after.worst <= LIMIT ? '  ✓' : '  ✗'}${failed ? `  (${failed} 段无解)` : ''}`);
  console.log(`   pts: ${JSON.stringify(next)}`);
  out.push({ id: road.id, pts: next, worst: after.worst, len: after.len, ok: after.worst <= LIMIT });
  console.log('');
}
fs.writeFileSync('docs/design/roads-routed.json', JSON.stringify(out, null, 2));
console.log(`wrote docs/design/roads-routed.json (${out.filter((o) => o.ok).length}/${out.length} 达标)`);
