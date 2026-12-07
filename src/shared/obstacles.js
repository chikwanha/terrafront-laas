/**
 * Collision volumes for the derivative's GPU-scattered world.
 *
 * The upstream module derived trunks/rocks from `scatter.js` + `trunkTable.js`
 * + `stone.js` — pure CPU generators that both the renderer and the server
 * could replay. This port renders a DIFFERENT world (LAAS `Scatter.ts` places
 * vegetation on the GPU: instance data never touches the CPU), so there is
 * nothing to replay. Instead the browser bakes the accepted instances once
 * (tools/bake-obstacles.mjs → public/terrain/laas-obstacles.bin) and both
 * sides load that table, exactly like the baked heightfield:
 *
 *   magic 8B 'LAASOB01', version u32, count u32, reserved u32   (32B header)
 *   count records of 9 f32 (36 B):
 *     [0] x        [1] y0 (ground / trunk base)        [2] z
 *     [3] kind 1: trunk base radius, kind 2: rock horizontal semi-axis rx
 *     [4] kind 1: trunk top Y,        kind 2: rock centre Y
 *     [5] kind 1: trunk top radius,   kind 2: rock vertical semi-axis ry
 *     [6] kind (1 = trunk, 2 = rock)
 *     [7] kind 2: body push-out radius (unused for trunks)
 *     [8] reserved
 *
 * Shapes: a trunk is ONE tapered vertical capsule from (x,y0,z) to (x,y1,z) —
 * the LAAS trees are near-vertical (lean ≤ 0.07 rad), so a second spine
 * segment would cost memory without changing a single hit. A rock is an
 * analytic ELLIPSOID (P329): the mesh is a squat metaball blob, and its own
 * silhouette is an ellipsoid whose top is the mesh's top, so a round stops on
 * the stone the player can see instead of in the air above it. (The old
 * version fitted a sphere to the class bounds — it stood up to 0.87 m proud of
 * the visible rock.)

 *
 * The algorithms (capsule closest point, grid broadphase, relaxation passes,
 * hull/back-off logic) are the upstream ones, kept verbatim so behaviour on
 * the parts that already worked does not move.
 */

import { terrainHeight } from './terrain.js';

const MAGIC = 'LAASOB01';
const HEADER_BYTES = 32;
const REC_FLOATS = 9;
const REC_BYTES = REC_FLOATS * 4;

/** Half-width of a player capsule for push-out. */
export const PLAYER_RADIUS = 0.35;
/** Walking pad around trunk capsules — the bark mesh shares these radii, so a
 *  larger pad would be an invisible ring of air around every tree. */
const TRUNK_WALK_PAD = 0.12;
/** Rocks with a walking radius below this are pebbles: rounds still stop on
 *  them, but they must not block footsteps. */
const ROCK_WALK_MIN = 0.25;

/** Parsed table (null until installObstacles). */
let data = null;
let cached = null;
let warned = false;

// ---- P217: static xz broadphase grid --------------------------------------
// The grid is sized from the BAKED TABLE's own bounding box, not from the
// legacy `WORLD_HALF` constant: that one still carries the original 572 m map
// while the LAAS world is 4096 m across, and a grid derived from it silently
// indexes nothing outside the old square (every tree becomes walk-through).
const GRID_CELL = 16;
let GRID_ORIGIN = 0;
let GRID_N = 1;
const cellT = new Map();
const cellR = new Map();
let visit = new Uint32Array(0);
let stamp = 0;
const candT = [];
const candR = [];

function cellKey(gx, gz) {
  return gz * GRID_N + gx;
}

/** Insert an obstacle's index into every xz cell its inflated radius covers.
 *  The +1 m slack absorbs cell-boundary rounding so a grazing ray can never
 *  miss a volume whose circle crosses its cell. */
function gridInsert(map, x, z, radius, idx) {
  const x0 = Math.floor((x - radius - GRID_ORIGIN) / GRID_CELL);
  const x1 = Math.floor((x + radius - GRID_ORIGIN) / GRID_CELL);
  const z0 = Math.floor((z - radius - GRID_ORIGIN) / GRID_CELL);
  const z1 = Math.floor((z + radius - GRID_ORIGIN) / GRID_CELL);
  for (let gz = z0; gz <= z1; gz++) {
    for (let gx = x0; gx <= x1; gx++) {
      if (gx < 0 || gx >= GRID_N || gz < 0 || gz >= GRID_N) continue;
      const key = cellKey(gx, gz);
      let list = map.get(key);
      if (!list) { list = []; map.set(key, list); }
      list.push(idx);
    }
  }
}

function buildGrid(trunks, rocks) {
  cellT.clear();
  cellR.clear();
  // Grid frame from the data: half-cell padding so a volume sitting exactly on
  // the border still lands inside a valid cell.
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < trunks.length; i++) {
    const t = trunks[i];
    if (t.x < minX) minX = t.x;
    if (t.x > maxX) maxX = t.x;
    if (t.z < minZ) minZ = t.z;
    if (t.z > maxZ) maxZ = t.z;
  }
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    if (r.x < minX) minX = r.x;
    if (r.x > maxX) maxX = r.x;
    if (r.z < minZ) minZ = r.z;
    if (r.z > maxZ) maxZ = r.z;
  }
  if (!isFinite(minX)) { minX = 0; maxX = 0; minZ = 0; maxZ = 0; }
  GRID_ORIGIN = Math.floor((Math.min(minX, minZ) - GRID_CELL) / GRID_CELL) * GRID_CELL;
  const span = Math.max(maxX - GRID_ORIGIN, maxZ - GRID_ORIGIN) + GRID_CELL * 2;
  GRID_N = Math.max(1, Math.ceil(span / GRID_CELL));

  visit = new Uint32Array(trunks.length + rocks.length);
  stamp = 0;
  for (let i = 0; i < trunks.length; i++) {
    gridInsert(cellT, trunks[i].x, trunks[i].z, trunks[i].rBound + 1, i);
  }
  for (let i = 0; i < rocks.length; i++) {
    gridInsert(cellR, rocks[i].x, rocks[i].z, rocks[i].rb + 1, i);
  }
}

/**
 * Install a baked obstacle table. Idempotent; throws on a bad header.
 * Node: `installObstacles(fs.readFileSync(path))`
 * Browser: `installObstacles(await fetch(url).then((r) => r.arrayBuffer()))`
 */
/**
 * Parse one obstacle binary into record lists. No grid side effects, so the
 * same parser serves the initial install and the editor's append.
 */
function parseObstacles(buffer) {
  const ab = buffer instanceof ArrayBuffer
    ? buffer
    : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  if (ab.byteLength < HEADER_BYTES) throw new Error('obstacles: buffer too short');
  const dv = new DataView(ab);
  for (let i = 0; i < MAGIC.length; i++) {
    if (dv.getUint8(i) !== MAGIC.charCodeAt(i)) throw new Error('obstacles: bad magic');
  }
  const version = dv.getUint32(8, true);
  if (version !== 2) throw new Error(`obstacles: unsupported version ${version}`);
  const count = dv.getUint32(12, true);
  const need = HEADER_BYTES + count * REC_BYTES;
  if (ab.byteLength < need) {
    throw new Error(`obstacles: size mismatch ${ab.byteLength} < ${need}`);
  }

  const f = new Float32Array(ab, HEADER_BYTES, count * REC_FLOATS);
  const trunks = [];
  const rocks = [];
  for (let i = 0; i < count; i++) {
    const o = i * REC_FLOATS;
    const kind = f[o + 6];
    const x = f[o];
    const y0 = f[o + 1];
    const z = f[o + 2];
    const r0 = f[o + 3];
    const y1 = f[o + 4];
    const r1 = f[o + 5];
    if (kind === 1) {
      // one tapered capsule, laid out exactly like the upstream multi-segment
      // spines so `segSeg` + radius lerp need no changes
      const segs = new Float64Array(8);
      segs[0] = x; segs[1] = y0; segs[2] = z;
      segs[3] = x; segs[4] = y1; segs[5] = z;
      segs[6] = r0; segs[7] = r1;
      trunks.push({
        x, z,
        y: y0,
        top: y1,
        rBound: Math.max(r0, r1),
        segs,
        n: 1,
      });
    } else if (kind === 2) {
      const rx = r0;
      const ry = r1;
      const wr = f[o + 7];
      rocks.push({
        x, z,
        gy: y0,
        cy: y1,
        rx,
        ry,
        rz: rx, // yaw only, and the blobs are near-round in plan
        rb: Math.max(rx, ry),
        wr,
        walk: wr >= ROCK_WALK_MIN,
        planes: EMPTY_PLANES,
        sx: 1, sy: 1, sz: 1, cos: 1, sin: 0, variant: 0,
      });
    }
  }

  return { count, trunks, rocks };
}

/** Install the world's baked table (`tools/bake-obstacles.mjs` output). */
export function installObstacles(buffer) {
  const parsed = parseObstacles(buffer);
  data = parsed;
  cached = { trunks: parsed.trunks, rocks: parsed.rocks };
  buildGrid(parsed.trunks, parsed.rocks);
  return { count: parsed.count, trunks: parsed.trunks.length, rocks: parsed.rocks.length };
}

/**
 * Merge a SECOND table into the installed one — the map editor's baked props
 * (`public/terrain/fixed-props-obstacles.bin`). Call after `installObstacles`:
 * the broadphase grid is rebuilt from the union, so the walker, the round
 * resolver and the picker all read one table instead of two that disagree.
 */
export function appendObstacles(buffer) {
  if (!data) return installObstacles(buffer);
  const parsed = parseObstacles(buffer);
  for (const t of parsed.trunks) data.trunks.push(t);
  for (const r of parsed.rocks) data.rocks.push(r);
  data.count += parsed.count;
  cached = { trunks: data.trunks, rocks: data.rocks };
  buildGrid(data.trunks, data.rocks);
  return { count: parsed.count, trunks: data.trunks.length, rocks: data.rocks.length };
}

const EMPTY_PLANES = new Float64Array(0);

/** True once a table is installed. */
export function obstaclesReady() {
  return data !== null;
}

/** Raw counts (for the F1 panel / boot log). */
export function obstaclesInfo() {
  return data ? { count: data.count, trunks: data.trunks.length, rocks: data.rocks.length } : null;
}

/** The frozen volume table. Empty (with one warning) before install. */
export function obstacles() {
  if (cached) return cached;
  if (!warned) {
    warned = true;
    console.warn('obstacles: queried before install — no collision. Call installObstacles() at boot.');
  }
  cached = { trunks: [], rocks: [] };
  visit = new Uint32Array(0);
  return cached;
}

function visitCell(gx, gz, trunks, rocks) {
  if (gx < 0 || gx >= GRID_N || gz < 0 || gz >= GRID_N) return;
  const key = cellKey(gx, gz);
  const ts = cellT.get(key);
  if (ts) {
    for (let k = 0; k < ts.length; k++) {
      const i = ts[k];
      if (visit[i] === stamp) continue;
      visit[i] = stamp;
      candT.push(trunks[i]);
    }
  }
  const rs = cellR.get(key);
  if (rs) {
    for (let k = 0; k < rs.length; k++) {
      const j = trunks.length + rs[k];
      if (visit[j] === stamp) continue;
      visit[j] = stamp;
      candR.push(rocks[rs[k]]);
    }
  }
}

/** Walk the xz projection of o->p cell by cell (Amanatides–Woo DDA). Only
 *  cells the segment actually crosses are visited; a volume can be missed
 *  only if its inflated circle contains a segment point yet none of the cells
 *  around that point hold it — impossible after gridInsert's inflation. */
function collectCandidates(ox, oz, px, pz, trunks, rocks) {
  candT.length = 0;
  candR.length = 0;
  stamp++;
  if (stamp === 0xffffffff) { visit.fill(0); stamp = 1; }
  const dx = px - ox;
  const dz = pz - oz;
  let gx = Math.floor((ox - GRID_ORIGIN) / GRID_CELL);
  let gz = Math.floor((oz - GRID_ORIGIN) / GRID_CELL);
  const stepX = dx > 0 ? 1 : (dx < 0 ? -1 : 0);
  const stepZ = dz > 0 ? 1 : (dz < 0 ? -1 : 0);
  const invDx = dx !== 0 ? 1 / dx : Infinity;
  const invDz = dz !== 0 ? 1 / dz : Infinity;
  const bx = GRID_ORIGIN + (gx + (stepX > 0 ? 1 : 0)) * GRID_CELL;
  const bz = GRID_ORIGIN + (gz + (stepZ > 0 ? 1 : 0)) * GRID_CELL;
  let tMaxX = stepX !== 0 ? (bx - ox) * invDx : Infinity;
  let tMaxZ = stepZ !== 0 ? (bz - oz) * invDz : Infinity;
  const tDeltaX = stepX !== 0 ? Math.abs(GRID_CELL * invDx) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(GRID_CELL * invDz) : Infinity;
  const maxSteps = 512;
  for (let s = 0; s < maxSteps; s++) {
    visitCell(gx, gz, trunks, rocks);
    const tNext = tMaxX < tMaxZ ? tMaxX : tMaxZ;
    if (tNext > 1 || !isFinite(tNext)) break;
    if (tMaxX < tMaxZ) { tMaxX += tDeltaX; gx += stepX; }
    else { tMaxZ += tDeltaZ; gz += stepZ; }
  }
}

/** 3×3 neighbourhood of the cell holding (x,z). The grid inflates every
 *  volume by 1 m on insert, and the query radius is a body half-width, so the
 *  player's own cell alone would already be sufficient — the ring costs
 *  nothing and removes any doubt at cell borders. */
function collectNear(x, z, radius, trunks, rocks) {
  candT.length = 0;
  candR.length = 0;
  stamp++;
  if (stamp === 0xffffffff) { visit.fill(0); stamp = 1; }
  const gx = Math.floor((x - GRID_ORIGIN) / GRID_CELL);
  const gz = Math.floor((z - GRID_ORIGIN) / GRID_CELL);
  const pad = radius > GRID_CELL ? Math.ceil(radius / GRID_CELL) : 1;
  for (let dz = -pad; dz <= pad; dz++) {
    for (let dx = -pad; dx <= pad; dx++) visitCell(gx + dx, gz + dz, trunks, rocks);
  }
}

/** Closest points between segments `o->p` and `a->b` (Ericson 5.1.5).
 *  Writes `s` (0..1 on o->p) and `t` (0..1 on a->b) into the out object. */
function segSeg(o, p, a, b, out) {
  const d1x = p[0] - o[0], d1y = p[1] - o[1], d1z = p[2] - o[2];
  const d2x = b[0] - a[0], d2y = b[1] - a[1], d2z = b[2] - a[2];
  const rx = o[0] - a[0], ry = o[1] - a[1], rz = o[2] - a[2];
  const a11 = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  const c = d1x * rx + d1y * ry + d1z * rz;
  const bb = d1x * d2x + d1y * d2y + d1z * d2z;
  const denom = a11 * e - bb * bb;
  let s = denom !== 0 ? (bb * f - c * e) / denom : 0;
  s = s < 0 ? 0 : s > 1 ? 1 : s;
  let t = e !== 0 ? (bb * s + f) / e : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  if (a11 > 0) {
    s = (bb * t - c) / a11;
    s = s < 0 ? 0 : s > 1 ? 1 : s;
  }
  out.s = s;
  out.t = t;
  out.qx = a[0] + d2x * t;
  out.qy = a[1] + d2y * t;
  out.qz = a[2] + d2z * t;
  return s;
}

const _o = [0, 0, 0];
const _p = [0, 0, 0];
const _a = [0, 0, 0];
const _b = [0, 0, 0];
const _ss = { s: 0, t: 0, qx: 0, qy: 0, qz: 0 };

/**
 * Push a circle (the player) out of every blocking volume. Returns the
 * corrected [x, z]; input untouched when clear. Two relaxation passes so a
 * wedged corner (trunk beside a rock) resolves instead of vibrating.
 */
export function resolveObstacles(x, z, radius) {
  const { trunks, rocks } = obstacles();
  if (trunks.length === 0 && rocks.length === 0) return [x, z];
  const bodyY = terrainHeight(x, z) + 0.9;
  for (let pass = 0; pass < 2; pass++) {
    collectNear(x, z, radius, trunks, rocks);
    let moved = false;
    for (let ci = 0; ci < candT.length; ci++) {
      const tr = candT[ci];
      const dx = x - tr.x;
      const dz = z - tr.z;
      // Broad reject must use the SAME reach as the narrow phase: with the body
      // radius folded into R, `rBound + radius` is narrower than the push
      // distance and bodies stopped ~10 cm short of the bark (a soft invisible
      // ring in front of every trunk).
      if (Math.hypot(dx, dz) - tr.rBound - TRUNK_WALK_PAD - radius > 0) continue;
      if (bodyY < tr.y - 0.4 || bodyY > tr.top) continue;
      for (let i = 0; i < tr.n; i++) {
        const o = i * 8;
        _a[0] = tr.segs[o]; _a[1] = tr.segs[o + 1]; _a[2] = tr.segs[o + 2];
        _b[0] = tr.segs[o + 3]; _b[1] = tr.segs[o + 4]; _b[2] = tr.segs[o + 5];
        _o[0] = x; _o[1] = bodyY; _o[2] = z;
        _p[0] = x; _p[1] = bodyY; _p[2] = z; // point test: zero-length segment
        segSeg(_o, _p, _a, _b, _ss);
        const qx = _ss.qx;
        const qz = _ss.qz;
        const rad = tr.segs[o + 6] * (1 - _ss.t) + tr.segs[o + 7] * _ss.t;
        const dxq = x - qx;
        const dyq = bodyY - _ss.qy;
        const dzq = z - qz;
        // full 3D distance (chest-point sphere), not xz-only: low branches must
        // not push a body standing in a visible gap underneath them
        const d = Math.sqrt(dxq * dxq + dyq * dyq + dzq * dzq);
        // Upstream used `rad + TRUNK_WALK_PAD` and no body radius: a 0.12 m pad
        // let the capsule stand 0.23 m inside the bark, which is invisible in
        // first person but reads as a shoulder sunk into the trunk from the
        // third-person camera. Same 0.35 m half-width the rock branch already
        // used, so the body stops with its surface on the bark.
        const R = rad + TRUNK_WALK_PAD + radius;
        if (d >= R || d < 1e-9) continue;
        const dl = Math.hypot(dxq, dzq);
        if (dl < 1e-6) continue;
        const push = (R - d) / dl;
        x += dxq * push;
        z += dzq * push;
        moved = true;
      }
    }
    for (let ci = 0; ci < candR.length; ci++) {
      const r = candR[ci];
      if (!r.walk) continue;
      const dx = x - r.x;
      const dz = z - r.z;
      const R = r.wr + radius;
      const d = Math.hypot(dx, dz);
      if (d >= R || d < 1e-6) continue;
      const push = (R - d) / d;
      x += dx * push;
      z += dz * push;
      moved = true;
    }
    if (!moved) break;
  }
  return [x, z];
}

/** Scratch result for `rayObstacles` — no allocation on the hot path. */
export const obstacleHit = { kind: 0, nx: 0, ny: 0, nz: 0 };

function raySweep(ox, oy, oz, px, py, pz, trunks, rocks) {
  const dx = px - ox;
  const dy = py - oy;
  const dz = pz - oz;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-9) return -1;

  let best = -1;
  let kind = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  const inv = 1 / len;
  const ux = dx * inv;
  const uy = dy * inv;
  const uz = dz * inv;

  // ---- trunks: per-tree bound, then segment-vs-capsule --------------------
  _o[0] = ox; _o[1] = oy; _o[2] = oz;
  _p[0] = px; _p[1] = py; _p[2] = pz;
  for (let ci = 0; ci < trunks.length; ci++) {
    const tr = trunks[ci];
    const wx = tr.x - ox;
    const wz = tr.z - oz;
    const proj = wx * ux + wz * uz;
    if (proj + tr.rBound < 0 || proj - tr.rBound > len) continue;
    const cx = ox + ux * proj;
    const cz = oz + uz * proj;
    const d2 = (cx - tr.x) * (cx - tr.x) + (cz - tr.z) * (cz - tr.z);
    if (d2 > (tr.rBound + 0.5) * (tr.rBound + 0.5)) continue;
    const yLo = Math.min(oy, py);
    const yHi = Math.max(oy, py);
    if (yHi < tr.y || yLo > tr.top) continue;

    for (let i = 0; i < tr.n; i++) {
      const o = i * 8;
      _a[0] = tr.segs[o]; _a[1] = tr.segs[o + 1]; _a[2] = tr.segs[o + 2];
      _b[0] = tr.segs[o + 3]; _b[1] = tr.segs[o + 4]; _b[2] = tr.segs[o + 5];
      segSeg(_o, _p, _a, _b, _ss);
      const rad = tr.segs[o + 6] * (1 - _ss.t) + tr.segs[o + 7] * _ss.t;
      const qx = _ss.qx, qy = _ss.qy, qz = _ss.qz;
      const px2 = ox + ux * _ss.s * len;
      const py2 = oy + uy * _ss.s * len;
      const pz2 = oz + uz * _ss.s * len;
      const ddx = px2 - qx;
      const ddy = py2 - qy;
      const ddz = pz2 - qz;
      const dist = Math.hypot(ddx, ddy, ddz);
      if (dist >= rad) continue;
      // Back the hit off by the chord half-width: the closest point is the
      // deepest penetration; the true entry lies ~sqrt(r^2 - d^2) earlier.
      const back = Math.sqrt(Math.max(0, rad * rad - dist * dist));
      const tHit = Math.max(0, _ss.s * len - back);
      if (best >= 0 && tHit >= best) continue;
      best = tHit;
      kind = 2;
      const hx = ox + ux * tHit;
      const hy = oy + uy * tHit;
      const hz = oz + uz * tHit;
      // Normal: radial from the closest spine point, made perpendicular to the
      // spine direction (the bark is a tube, not a wall).
      let nvx = hx - qx;
      let nvy = hy - qy;
      let nvz = hz - qz;
      const sdx = _b[0] - _a[0];
      const sdy = _b[1] - _a[1];
      const sdz = _b[2] - _a[2];
      const sdm = Math.hypot(sdx, sdy, sdz) || 1;
      const dot = (nvx * sdx + nvy * sdy + nvz * sdz) / (sdm * sdm);
      nvx -= sdx * dot;
      nvy -= sdy * dot;
      nvz -= sdz * dot;
      let nm = Math.hypot(nvx, nvy, nvz);
      if (nm < 1e-6) {
        // degenerate (shot straight down the spine): fall back to a horizontal
        // radial from the trunk base axis.
        nvx = hx - tr.x;
        nvz = hz - tr.z;
        nvy = 0;
        nm = Math.hypot(nvx, nvz) || 1;
        nx = nvx / nm;
        ny = 0;
        nz = nvz / nm;
      } else {
        nx = nvx / nm;
        ny = nvy / nm;
        nz = nvz / nm;
      }
    }
  }

  // ---- rocks: analytic ellipsoid -----------------------------------------
  // P329: solve in unit-sphere space (divide the offset and the direction by
  // the three semi-axes). With a unit direction this quadratic's parameter is
  // already metres along the ray, so no rescale is needed on the way out.
  for (let ci = 0; ci < rocks.length; ci++) {
    const r = rocks[ci];
    const cx = r.x - ox;
    const cy = r.cy - oy;
    const cz = r.z - oz;
    // broadphase on the bounding sphere
    const proj = cx * ux + cy * uy + cz * uz;
    if (proj + r.rb < 0 || proj - r.rb > len) continue;
    const perp2 = cx * cx + cy * cy + cz * cz - proj * proj;
    if (perp2 > r.rb * r.rb) continue;

    // Solve |a + t*b| = 1 with a = (origin - centre)/semi-axes and b = u/axes.
    // `a` must run ORIGIN-minus-CENTRE: the opposite sign puts both roots in
    // the past and every rock reads as a clean miss.
    const ax = (ox - r.x) / r.rx;
    const ay = (oy - r.cy) / r.ry;
    const az = (oz - r.z) / r.rz;
    const bx = ux / r.rx;
    const by = uy / r.ry;
    const bz = uz / r.rz;
    const A = bx * bx + by * by + bz * bz;
    const B = 2 * (ax * bx + ay * by + az * bz);
    const C = ax * ax + ay * ay + az * az - 1;
    const disc = B * B - 4 * A * C;
    if (disc < 0) continue;
    const sq = Math.sqrt(disc);
    let tEntry = (-B - sq) / (2 * A);
    if (tEntry < 0) tEntry = (-B + sq) / (2 * A); // born inside: report the exit
    if (tEntry < 0 || tEntry > len) continue;
    if (best >= 0 && tEntry >= best) continue;
    const hx = ox + ux * tEntry - r.x;
    const hy = oy + uy * tEntry - r.cy;
    const hz = oz + uz * tEntry - r.z;
    // Surface normal = gradient of (x/rx)^2 + (y/ry)^2 + (z/rz)^2
    const gx = hx / (r.rx * r.rx);
    const gy = hy / (r.ry * r.ry);
    const gz = hz / (r.rz * r.rz);
    const gn = Math.hypot(gx, gy, gz) || 1;
    best = tEntry;
    kind = 3;
    nx = gx / gn;
    ny = gy / gn;
    nz = gz / gn;
  }

  if (best < 0) return -1;
  obstacleHit.kind = kind;
  obstacleHit.nx = nx;
  obstacleHit.ny = ny;
  obstacleHit.nz = nz;
  return best;
}

/**
 * Sweep `o -> p` against obstacles. Returns the distance from `o` to the first
 * surface, or -1 when clear. `obstacleHit` carries the surface kind (2 trunk,
 * 3 rock) and the surface normal.
 */
export function rayObstacles(ox, oy, oz, px, py, pz) {
  const { trunks, rocks } = obstacles();
  const dx = px - ox;
  const dy = py - oy;
  const dz = pz - oz;
  if (Math.hypot(dx, dy, dz) < 1e-9) return -1;
  collectCandidates(ox, oz, px, pz, trunks, rocks);
  return raySweep(ox, oy, oz, px, py, pz, candT, candR);
}

/** Full-scan reference (no grid) kept for verification/fallback. */
export function rayObstaclesFull(ox, oy, oz, px, py, pz) {
  const { trunks, rocks } = obstacles();
  return raySweep(ox, oy, oz, px, py, pz, trunks, rocks);
}

/**
 * Is this point INSIDE a blocking trunk/rock? A ray born inside a trunk
 * reports its EXIT, so `rayObstacles` alone cannot see a muzzle already
 * buried in cover (the holster probe starts at the real barrel tip).
 */
export function pointObstacle(x, y, z) {
  const { trunks, rocks } = obstacles();
  if (trunks.length === 0 && rocks.length === 0) return false;
  collectNear(x, z, PLAYER_RADIUS, trunks, rocks);
  _o[0] = x; _o[1] = y; _o[2] = z;
  _p[0] = x; _p[1] = y; _p[2] = z;
  for (let ci = 0; ci < candT.length; ci++) {
    const tr = candT[ci];
    if (Math.abs(x - tr.x) > tr.rBound || Math.abs(z - tr.z) > tr.rBound) continue;
    if (y < tr.y || y > tr.top) continue;
    for (let i = 0; i < tr.n; i++) {
      const o = i * 8;
      _a[0] = tr.segs[o]; _a[1] = tr.segs[o + 1]; _a[2] = tr.segs[o + 2];
      _b[0] = tr.segs[o + 3]; _b[1] = tr.segs[o + 4]; _b[2] = tr.segs[o + 5];
      segSeg(_o, _p, _a, _b, _ss);
      const rad = tr.segs[o + 6] * (1 - _ss.t) + tr.segs[o + 7] * _ss.t;
      const ddx = x - _ss.qx;
      const ddy = y - _ss.qy;
      const ddz = z - _ss.qz;
      if (ddx * ddx + ddy * ddy + ddz * ddz < rad * rad) return true;
    }
  }
  for (let ci = 0; ci < candR.length; ci++) {
    const r = candR[ci];
    const dx = (x - r.x) / r.rx;
    const dy = (y - r.cy) / r.ry;
    const dz = (z - r.z) / r.rz;
    if (dx * dx + dy * dy + dz * dz < 1) return true;
  }
  return false;
}
