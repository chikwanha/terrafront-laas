/**
 * make-coast-island.mjs — derive the island world from the DEFAULT map.
 *
 * The island keeps the default map's interior verbatim (valleys, karst towers,
 * ridges, ponds) and rebuilds everything the coast touches:
 *
 *  1. COAST — a fractal coastline (harmonics + bays/capes + 2D domain warp +
 *     offshore islets) rasterised to a land mask, then an exact Euclidean
 *     signed-distance field. No polar cookie-cutter: the old cut blended the
 *     default map into a flat 8 m sea bed over a 90 m feather, which left a
 *     uniform cliff ring, a razor waterline and land below sea level.
 *  2. SHORE PROFILE — beaches (face, berm, dunes) and cliff coasts (wall,
 *     ledges, wave-cut base) mixed per location by a `cliffness` field that
 *     follows the bays/capes, plus a continental shelf that starts wadeable
 *     and drops to −26 m. Headlands get cliffs, coves get sand.
 *  3. RIVERS — the default map's own river surfaces are traced downstream
 *     (water surface descends monotonically, so it is a reliable guide), the
 *     centre lines are smoothed, and the channels are re-cut at 2 m with a
 *     parabolic bed, banks that contain the water, and a valley wall that only
 *     ever LOWERS terrain. Each river is extended along the terrain's fall line
 *     until it reaches the sea, so every river has a real mouth: an estuary
 *     channel cut through the beach and continued as a bed channel offshore.
 *  4. LAKE — a widened, deepened, FLAT reach of the main river (a valley
 *     lake): the river flows in at the upstream end, the reach is graded level,
 *     and the outlet drops over a short cascade. Hydrologically consistent by
 *     construction — no closed basin, no invented inflow.
 *  5. WATER — the sim-res water buffer is rebuilt: sea = SEA, channels and
 *     lake = their own surface, everything else = 3×3 neighbourhood-min bed
 *     − 2 m (the rule the engine relies on so bilinear shorelines cut under
 *     the banks instead of standing up as walls).
 *
 * Usage: node tools/make-coast-island.mjs [--sea 175] [--core 560]
 */
import fs from 'node:fs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : fallback;
};
const SEA = arg('sea', 175);
const CORE_R = arg('core', 560);
const WORLD = 4096;
const SRC = 'public/terrain/laas-heightmap.bin';
const DST = 'public/terrain/island-heightmap.bin';

// ---------------------------------------------------------------------------
// small deterministic noise toolbox
// ---------------------------------------------------------------------------
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
const sstep = (a, b, x) => smooth((x - a) / (b - a));
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const bump = (a, centre, width) => {
  const d = angDiff(a, centre) / width;
  return Math.exp(-0.5 * d * d);
};
function hash2(ix, iz, s) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(s, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
/** value noise, 0..1 */
function vnoise(x, z, s) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, s), b = hash2(ix + 1, iz, s);
  const c = hash2(ix, iz + 1, s), d = hash2(ix + 1, iz + 1, s);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}
/** fractal value noise, 0..1 */
function fbm(x, z, s, oct = 4) {
  let a = 0.5, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += a * vnoise(x * f, z * f, s + i * 17);
    norm += a;
    a *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}
/** signed fractal noise, −1..1 */
const sfbm = (x, z, s, oct = 4) => fbm(x, z, s, oct) * 2 - 1;

// ---------------------------------------------------------------------------
// source heightmap
// ---------------------------------------------------------------------------
const srcBuf = fs.readFileSync(SRC);
if (srcBuf.toString('ascii', 0, 8) !== 'LAASHM01') throw new Error('bad source magic');
const SRC_RES = srcBuf.readUInt32LE(12);
const sim = srcBuf.readUInt32LE(16);
const worldSize = srcBuf.readFloatLE(20);
if (worldSize !== WORLD) throw new Error(`source world ${worldSize} != ${WORLD}`);
const expected = 40 + SRC_RES * SRC_RES * 4 + sim * sim * 4;
if (srcBuf.length !== expected) throw new Error(`source length ${srcBuf.length} != ${expected}`);

const Hsrc = new Float32Array(srcBuf.buffer, srcBuf.byteOffset + 40, SRC_RES * SRC_RES).slice();
const Wsrc = new Float32Array(
  srcBuf.buffer, srcBuf.byteOffset + 40 + SRC_RES * SRC_RES * 4, sim * sim,
).slice();

/**
 * OUTPUT GRID — the source is 2048² (2 m). The shore band is not resampled from
 * it: beachProfile / cliffProfile / seaBed are analytic functions of the shore
 * distance, so writing them on a 4096² grid (1 m) resolves them for real. On the
 * 2 m grid a 10 m bank got ~5 samples, which is why every streaked face was a
 * handspan of vertices; at 1 m it gets 10 and the SDF (also built at `res`) is
 * accurate to a metre. Only the inland mountain is bilinearly upsampled.
 */
const res = arg('res', 4096);
if (res % SRC_RES !== 0) throw new Error(`res ${res} must be a multiple of source ${SRC_RES}`);
const out = Buffer.alloc(40 + res * res * 4 + sim * sim * 4);
srcBuf.copy(out, 0, 0, 40);
out.writeUInt32LE(res, 12);
const H = new Float32Array(out.buffer, out.byteOffset + 40, res * res);
const W = new Float32Array(out.buffer, out.byteOffset + 40 + res * res * 4, sim * sim);
W.set(Wsrc);

const TEXEL = WORLD / res; // 1 m at 4096
const SIMTEXEL = WORLD / sim; // 4 m
const cellX = (i) => ((i + 0.5) / res) * WORLD - WORLD / 2;
const simX = (i) => ((i + 0.5) / sim) * WORLD - WORLD / 2;

function bil(A, n, x, z) {
  const gx = Math.min(Math.max((x / WORLD + 0.5) * n - 0.5, 0), n - 1.001);
  const gz = Math.min(Math.max((z / WORLD + 0.5) * n - 0.5, 0), n - 1.001);
  const x0 = Math.floor(gx), z0 = Math.floor(gz), fx = gx - x0, fz = gz - z0;
  const at = (a, c) => A[Math.min(c, n - 1) * n + Math.min(a, n - 1)];
  return (at(x0, z0) * (1 - fx) + at(x0 + 1, z0) * fx) * (1 - fz)
    + (at(x0, z0 + 1) * (1 - fx) + at(x0 + 1, z0 + 1) * fx) * fz;
}
const hAt = (x, z) => bil(H, res, x, z);
// inland elevation still lives on the 2 m source grid
const hSrcAt = (x, z) => bil(Hsrc, SRC_RES, x, z);
const wSrcAt = (x, z) => bil(Wsrc, sim, x, z);

// ---------------------------------------------------------------------------
// 1. coastline: fractal land mask + exact signed distance
// ---------------------------------------------------------------------------
/** Coast radius in metres for a bearing. Multi-scale harmonics + local features. */
const coastRadius = (a) => {
  let r = CORE_R
    + 95 * Math.sin(2 * a + 0.4)
    + 62 * Math.sin(3 * a - 1.0)
    + 38 * Math.sin(5 * a + 0.8)
    + 18 * Math.sin(9 * a - 0.6)
    + 9 * Math.sin(15 * a + 1.2)
    + 6 * Math.sin(23 * a + 2.1)
    + 4 * Math.sin(37 * a - 0.7);
  // Bays: deep, narrow cuts with a shallower shoulder.
  r -= 95 * bump(a, -0.70, 0.20);
  r -= 55 * bump(a, -0.70, 0.45);
  r -= 78 * bump(a, 2.15, 0.24);
  r -= 38 * bump(a, 2.15, 0.55);
  r -= 65 * bump(a, 3.80, 0.22);
  // Capes: long headlands, a little asymmetry so it is not star-shaped.
  r += 120 * bump(a, 2.75, 0.26);
  r += 85 * bump(a, -2.30, 0.30);
  r += 40 * bump(a, 0.95, 0.18);
  return Math.max(240, r);
};
const CAPES = [[2.75, 0.26, 1], [-2.30, 0.30, 0.9], [0.95, 0.18, 0.7]];
const BAYS = [[-0.70, 0.22, 1], [2.15, 0.26, 0.9], [3.80, 0.24, 0.85]];

/** Offshore islets / sea stacks: [bearing rad, coast offset m, radius m]. */
const ISLETS = [];
{
  // deterministic scatter: a few skerries off the headlands, two larger islets
  // in the lee of the bays. Kept within ~110 m of the shore so they read as
  // broken-off coast, not as a second island.
  const spots = [
    [2.75, 46, 26], [2.62, 70, 15], [2.90, 58, 12],
    [-2.30, 52, 22], [-2.18, 74, 13],
    [0.95, 44, 17], [0.80, 62, 11],
    [-0.55, 64, 19], [3.95, 60, 16], [1.55, 40, 12], [5.30, 52, 14],
  ];
  for (const [a, off, r] of spots) {
    const cr = coastRadius(a) + off;
    ISLETS.push([cr * Math.cos(a), cr * Math.sin(a), r]);
  }
}

const land = new Uint8Array(res * res);
for (let j = 0; j < res; j++) {
  const z = cellX(j);
  for (let i = 0; i < res; i++) {
    const x = cellX(i);
    // domain warp: breaks the polar-harmonic regularity at 25–200 m scales
    const wx = sfbm(x / 210, z / 210, 11, 3) * 30 + sfbm(x / 64, z / 64, 37, 2) * 9
      + sfbm(x / 23, z / 23, 43, 2) * 4.2;
    const wz = sfbm(x / 210, z / 210, 23, 3) * 30 + sfbm(x / 64, z / 64, 41, 2) * 9
      + sfbm(x / 23, z / 23, 47, 2) * 4.2;
    const px = x + wx, pz = z + wz;
    let isLand = Math.hypot(px, pz) < coastRadius(Math.atan2(pz, px));
    if (!isLand) {
      for (const [ix, iz, ir] of ISLETS) {
        const d = Math.hypot(x - ix, z - iz);
        if (d < ir * (0.72 + 0.56 * vnoise(x / 9, z / 9, 53))) { isLand = true; break; }
      }
    }
    land[j * res + i] = isLand ? 1 : 0;
  }
}

// exact squared EDT (Felzenszwalb & Huttenlocher), one 1D pass per axis
function dt1(f, n) {
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = 0;
  v[0] = 0; z[0] = -1e20; z[1] = 1e20;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q; z[k] = s; z[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
  }
  return d;
}
function edt(feature, n) {
  const INF = 1e12;
  const g = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) g[i] = feature[i] ? 0 : INF;
  const col = new Float64Array(n);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) col[y] = g[y * n + x];
    const d = dt1(col, n);
    for (let y = 0; y < n; y++) g[y * n + x] = d[y];
  }
  const row = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) row[x] = g[y * n + x];
    const d = dt1(row, n);
    for (let x = 0; x < n; x++) g[y * n + x] = d[x];
  }
  return g;
}
/** signed distance to the coast in metres: negative on land, positive at sea */
const sd = new Float32Array(res * res);
{
  const toSea = edt(land, res); // 0 on land, distance to land elsewhere
  const sea = new Uint8Array(res * res);
  for (let i = 0; i < res * res; i++) sea[i] = land[i] ? 0 : 1;
  const toLand = edt(sea, res);
  for (let i = 0; i < res * res; i++) {
    sd[i] = (land[i] ? -Math.sqrt(toLand[i]) : Math.sqrt(toSea[i])) * TEXEL;
  }
}
const sdAt = (x, z) => {
  const gx = Math.min(Math.max((x / WORLD + 0.5) * res - 0.5, 0), res - 1.001);
  const gz = Math.min(Math.max((z / WORLD + 0.5) * res - 0.5, 0), res - 1.001);
  const x0 = Math.floor(gx), z0 = Math.floor(gz), fx = gx - x0, fz = gz - z0;
  const at = (a, c) => sd[Math.min(c, res - 1) * res + Math.min(a, res - 1)];
  return (at(x0, z0) * (1 - fx) + at(x0 + 1, z0) * fx) * (1 - fz)
    + (at(x0, z0 + 1) * (1 - fx) + at(x0 + 1, z0 + 1) * fx) * fz;
};
/** seaward unit vector (direction the coast recedes to) */
function sdGrad(x, z) {
  const e = 6;
  const gx = sdAt(x + e, z) - sdAt(x - e, z);
  const gz = sdAt(x, z + e) - sdAt(x, z - e);
  const l = Math.hypot(gx, gz) || 1;
  return [gx / l, gz / l];
}

// ---------------------------------------------------------------------------
// 2. shore character: cliffness (0 = beach, 1 = cliff)
// ---------------------------------------------------------------------------
const CG = 96; // coarse grid cells per side for the cliffness field
const CGSPAN = 2048; // metres covered (±1024)
const cg = new Float32Array(CG * CG);
for (let j = 0; j < CG; j++) {
  for (let i = 0; i < CG; i++) {
    const x = ((i + 0.5) / CG) * CGSPAN - CGSPAN / 2;
    const z = ((j + 0.5) / CG) * CGSPAN - CGSPAN / 2;
    const a = Math.atan2(z, x);
    let cape = 0;
    for (const [ca, cw, cs] of CAPES) cape = Math.max(cape, cs * bump(a, ca, cw * 1.5));
    let bay = 0;
    for (const [ba, bw, bs] of BAYS) bay = Math.max(bay, bs * bump(a, ba, bw * 1.6));
    const n = fbm(x / 330, z / 330, 51, 3);
    const raw = 0.3 + 2.2 * (n - 0.45) + 0.9 * cape - 1.0 * bay;
    cg[j * CG + i] = sstep(0.3, 0.7, raw);
  }
}
// Blur the field. A hard beach↔cliff edge is a scarp: the two profiles differ
// by 25–40 m of height and `c` only ramps over one 21 m cell, which came out as
// a 50° pale wall with vertical streaks. Four 3×3 passes ≈ 45 m of blend.
for (let pass = 0; pass < 4; pass++) {
  const tmp = new Float32Array(cg.length);
  for (let j = 0; j < CG; j++) {
    for (let i = 0; i < CG; i++) {
      let s = 0;
      let w = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const a = Math.min(Math.max(i + di, 0), CG - 1);
          const b = Math.min(Math.max(j + dj, 0), CG - 1);
          const wt = (di === 0 ? 2 : 1) * (dj === 0 ? 2 : 1);
          s += cg[b * CG + a] * wt;
          w += wt;
        }
      }
      tmp[j * CG + i] = s / w;
    }
  }
  cg.set(tmp);
}
function cliffness(x, z) {
  const gx = Math.min(Math.max((x / CGSPAN + 0.5) * CG - 0.5, 0), CG - 1.001);
  const gz = Math.min(Math.max((z / CGSPAN + 0.5) * CG - 0.5, 0), CG - 1.001);
  const x0 = Math.floor(gx), z0 = Math.floor(gz), fx = gx - x0, fz = gz - z0;
  const at = (a, c) => cg[Math.min(c, CG - 1) * CG + Math.min(a, CG - 1)];
  return (at(x0, z0) * (1 - fx) + at(x0 + 1, z0) * fx) * (1 - fz)
    + (at(x0, z0 + 1) * (1 - fx) + at(x0 + 1, z0 + 1) * fx) * fz;
}

// ---------------------------------------------------------------------------
// 3. land elevation (shore band) + sea bed
// ---------------------------------------------------------------------------
const DEEP = 26;
function beachProfile(u, x, z) {
  const face = Math.min(u, 26) / 12; // 1:12 swash face → +2.2 m at the berm
  const berm = 0.75 * Math.exp(-(((u - 31) / 9) ** 2));
  const dune = (fbm(x / 34, z / 34, 71, 3) - 0.32) * 3.4
    * sstep(24, 58, u) * (1 - sstep(80, 130, u));
  // Backshore rise. A single smoothstep over 75 m is a PERFECT dome, and after
  // the relief squash that dome is only ~2 m tall over 30 m of run — smooth
  // enough that every 1 m terrain quad reads as a lit facet ("regular sawtooth
  // pleats" on the bank). Linear base + 19 m undulation + 6.5 m rubble instead.
  const backT = clamp01((u - 30) / 75);
  const back = backT * backT * 4.0
    + sfbm(x / 19, z / 19, 73, 3) * 1.2 * sstep(14, 44, u) * (1 - sstep(95, 150, u))
    + sfbm(x / 6.5, z / 6.5, 74, 2) * 0.5 * sstep(6, 20, u) * (1 - sstep(45, 95, u));
  return SEA + face + berm + dune + back;
}
/** cut-back run of a cliff: DERIVED from the height it has to climb.
 *  A fixed 26–60 m run turned a 150 m headland into an 80° sheer face, and
 *  every surface detail on it read as vertical cloth. ~45° average with
 *  benches is what a sea cliff actually looks like. */
function cliffRun(top, x, z) {
  const rise = Math.max(top - (SEA + 0.35), 5);
  // run = rise / slopeTan. The relief squash (below) halves the heights again,
  // so a slopeTan of 0.5–0.75 here lands at ~14–21° in the stored field: a
  // grassy coastal slope, not a rock face. Steeper values turn the whole skirt
  // into the pale "kaolin hill" class (measured: 43° true → rockW 1.0).
  const slopeTan = 0.5 + 0.25 * fbm(x / 90, z / 90, 91, 2);
  // plan-view headlands/coves: the face pushes in and out along the coast so
  // the shoreline has bays instead of one constant-radius ring
  const plan = (rise / slopeTan) * (0.86 + 0.28 * sfbm(x / 52, z / 52, 92, 2));
  return Math.max(plan, 12);
}
function cliffProfile(u, top, run, x, z) {
  const base = SEA + 0.35;
  const rise = Math.max(top - base, 5);
  const k = clamp01(u / run);
  // Smooth sea-cliff face: steeper at the waterline, easing into the crest
  // (k^1.35). No terracing — after the relief squash a stair section reads as
  // rice paddies, and the halved slopes are too gentle to need risers.
  const h = base + rise * Math.pow(k, 1.35);
  // mid-face wobble (zero at both ends, so the waterline and crest stay put)
  const wob = sfbm(x / 26, z / 26, 97, 3) * 1.8 * Math.sin(Math.PI * k);
  return h + wob;
}
function seaBed(d, x, z, c) {
  // A real shelf, not a glow: a wadeable nearshore, a shallow lagoon shelf whose
  // width varies along the coast, then a distinct break into deep water.
  const wob = 0.62 + 0.8 * fbm(x / 230, z / 230, 141, 2);
  const d1 = 26;
  const shelfW = lerp(62, 18, c) * wob;
  const near = lerp(0.055, 0.2, c) * Math.min(d, d1);
  const shelf = lerp(0.034, 0.06, c) * Math.max(0, Math.min(d, shelfW) - d1);
  const drop = Math.max(0, d - shelfW);
  let depth = near + shelf + drop * lerp(0.13, 0.2, c) + 6 * (1 - Math.exp(-drop / 55));
  depth = Math.min(DEEP, depth);
  // sand bars on the shelf, more relief down the slope
  const n = sfbm(x / 34, z / 34, 131, 3) * (0.32 + Math.min(d / 120, 1) * 1.3);
  depth = Math.max(0.22, depth + n * sstep(4, 30, d));
  return SEA - depth;
}

// seed with the upsampled source so no branch below can leave a hole
for (let j = 0; j < res; j++) {
  const z = cellX(j);
  for (let i = 0; i < res; i++) H[j * res + i] = hSrcAt(cellX(i), z);
}

for (let j = 0; j < res; j++) {
  const z = cellX(j);
  for (let i = 0; i < res; i++) {
    const x = cellX(i);
    const k = j * res + i;
    const d = sd[k];
    if (d > 0) {
      H[k] = seaBed(d, x, z, cliffness(x, z));
      continue;
    }
    const u = -d;
    const c = cliffness(x, z);
    const src = hSrcAt(x, z);
    const top = Math.max(src, SEA + 9 + 6 * fbm(x / 120, z / 120, 93, 2));
    const run = cliffRun(top, x, z);
    let prof = lerp(beachProfile(u, x, z), cliffProfile(u, top, run, x, z), c);
    // 2–5 m rubble across the whole shore band. The 1 m grid can actually carry
    // this, and it is what stops a squashed bank from being a smooth balloon
    // whose quads are the only visible structure.
    prof += sfbm(x / 3.6, z / 3.6, 151, 2) * 0.38
      * sstep(2, 9, u) * (1 - sstep(100, 145, u));
    // the blend band back to the untouched mountain has to follow the cliff
    // run, or a widened face is simply overwritten by `src` at a fixed 78 m
    const w = sstep(lerp(52, run * 0.8, c), lerp(128, run * 1.5, c), u);
    let h = lerp(prof, src, w);
    if (u > 8) h = Math.max(h, SEA + 0.45);
    H[k] = h;
  }
}

// ---------------------------------------------------------------------------
// 4. rivers: trace the default map's own channels, then re-cut them
// ---------------------------------------------------------------------------
const wetSrc = new Uint8Array(sim * sim);
for (let j = 0; j < sim; j++) {
  const z = simX(j);
  for (let i = 0; i < sim; i++) {
    const x = simX(i);
    if (sdAt(x, z) > -6) continue; // sea / shoreline
    if (Wsrc[j * sim + i] > hSrcAt(x, z) + 0.05) wetSrc[j * sim + i] = 1;
  }
}
// connected components of the source water, biggest first
const comp = new Int32Array(sim * sim).fill(-1);
const comps = [];
for (let s = 0; s < sim * sim; s++) {
  if (!wetSrc[s] || comp[s] >= 0) continue;
  const id = comps.length;
  const stack = [s];
  comp[s] = id;
  const cells = [];
  while (stack.length) {
    const c = stack.pop();
    cells.push(c);
    const i = c % sim, j = (c / sim) | 0;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= sim || b >= sim) continue;
      const k = b * sim + a;
      if (wetSrc[k] && comp[k] < 0) { comp[k] = id; stack.push(k); }
    }
  }
  comps.push({ id, cells });
}
comps.sort((a, b) => b.cells.length - a.cells.length);

/** cells already claimed by a traced river, holding its 1-based id (so a
 *  tributary stops at the junction, and a river never blocks itself) */
const claimed = new Uint8Array(sim * sim);
const RIVERS = [];
/** water bodies that were traced as rivers: their own water must NOT be kept
 *  verbatim outside the re-cut corridor (the terrain around it has changed) */
const riverComps = new Set();

function traceFrom(start) {
  const idx = [];
  const seen = new Set();
  let cur = start;
  while (cur >= 0 && !seen.has(cur)) {
    seen.add(cur);
    idx.push(cur);
    const i = cur % sim, j = (cur / sim) | 0;
    const w = Wsrc[cur];
    let best = -1, bestW = w - 1e-4;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= sim || b >= sim) continue;
      const k = b * sim + a;
      if (!wetSrc[k] || claimed[k]) continue;
      if (Wsrc[k] < bestW) { bestW = Wsrc[k]; best = k; }
    }
    cur = best;
  }
  return idx;
}

/** resample a polyline to `step` metres */
function resample(pts, step) {
  const outPts = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    let t = step - carry;
    while (t <= len) {
      outPts.push([ax + ((bx - ax) * t) / len, az + ((bz - az) * t) / len]);
      t += step;
    }
    carry = (carry + len) % step;
  }
  const last = pts[pts.length - 1];
  const tail = outPts[outPts.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > step * 0.35) outPts.push(last);
  return outPts;
}
/** Laplacian smoothing that keeps both ends pinned */
function smoothPath(pts, iters, lambda = 0.5) {
  let cur = pts.map((p) => [p[0], p[1]]);
  for (let it = 0; it < iters; it++) {
    const next = cur.map((p) => [p[0], p[1]]);
    for (let i = 1; i < cur.length - 1; i++) {
      next[i][0] = cur[i][0] + lambda * ((cur[i - 1][0] + cur[i + 1][0]) / 2 - cur[i][0]);
      next[i][1] = cur[i][1] + lambda * ((cur[i - 1][1] + cur[i + 1][1]) / 2 - cur[i][1]);
    }
    cur = next;
  }
  return cur;
}

function buildRiver(c, name, id, preferHigh = false) {
  // Upstream end = the free cell whose downstream trace is the LONGEST. Taking
  // the highest water surface is not enough: a flat pond joined to the channel
  // has no lower neighbour, so the walk would stop on the first cell.
  let idx = [];
  const traces = [];
  for (const k of c.cells) {
    if (claimed[k]) continue;
    const t = traceFrom(k);
    traces.push([k, t]);
    if (t.length > idx.length) idx = t;
  }
  // among the runs that are (nearly) the longest, prefer the one that starts
  // highest: the default map's main valley, not a side branch of similar length
  const longest = idx.length;
  if (preferHigh) {
    let bestW = -1e9;
    for (const [k, t] of traces) {
      if (t.length < longest * 0.7) continue;
      if (Wsrc[k] > bestW) { bestW = Wsrc[k]; idx = t; }
    }
  }
  if (idx.length < 12) return null;
  let pts = idx.map((k) => [simX(k % sim), simX((k / sim) | 0)]);
  // was the downstream end already claimed by a bigger river? (check BEFORE
  // this run claims its own corridor)
  const endWasClaimed = claimed[idx[idx.length - 1]] !== 0;
  // a pond cluster is not a river: require a real channel run
  let run = 0;
  for (let i = 1; i < pts.length; i++) run += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (run < 140) return null;
  // claim the corridor so tributaries stop at the junction
  for (const k of idx) {
    const i = k % sim, j = (k / sim) | 0;
    for (let dj = -4; dj <= 4; dj++) {
      for (let di = -4; di <= 4; di++) {
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= sim || b >= sim) continue;
        claimed[b * sim + a] = id;
      }
    }
  }
  const joinsExisting = endWasClaimed
    && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) > 40
    && sdAt(pts[pts.length - 1][0], pts[pts.length - 1][1]) < -6;
  pts = smoothPath(resample(pts, 4), 6, 0.5);
  pts = smoothPath(resample(pts, 2), 2, 0.5);

  // extend downstream unless this run ends at a junction with a bigger river
  const end = pts[pts.length - 1];
  let joined = joinsExisting;
  if (!joinsExisting && sdAt(end[0], end[1]) < 10) {
    // A tributary whose source channel dies out inland must join the nearest
    // river, NOT be marched across the island to whichever coast the fall line
    // happens to reach (that carved a second channel straight through the main
    // valley at the wrong level).
    let bestD = 1e9, bestPt = null;
    for (const other of RIVERS) {
      for (const q of other.pts) {
        const d = Math.hypot(q[0] - end[0], q[1] - end[1]);
        if (d < bestD) { bestD = d; bestPt = q; }
      }
    }
    if (bestPt && bestD < 220) {
      pts = smoothPath(resample(pts.concat([bestPt]), 2), 2, 0.5);
      joined = true;
    } else {
    let [x, z] = end;
    let dir = (() => {
      const a = pts[Math.max(0, pts.length - 6)], b = pts[pts.length - 1];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    })();
    const ext = [];
    for (let step = 0; step < 220; step++) {
      if (sdAt(x, z) > 16) break;
      const ci = Math.min(Math.max(Math.round((x / WORLD + 0.5) * sim - 0.5), 0), sim - 1);
      const cj = Math.min(Math.max(Math.round((z / WORLD + 0.5) * sim - 0.5), 0), sim - 1);
      if (step > 0 && claimed[cj * sim + ci] !== 0 && claimed[cj * sim + ci] !== id) { joined = true; break; }
      const e = 6;
      const gx = hAt(x + e, z) - hAt(x - e, z);
      const gz = hAt(x, z + e) - hAt(x, z - e);
      const gl = Math.hypot(gx, gz);
      let nx = dir[0] * 0.5, nz = dir[1] * 0.5;
      if (gl > 0.004) { nx += (-gx / gl) * 0.5; nz += (-gz / gl) * 0.5; }
      else { const [sx, sz] = sdGrad(x, z); nx += sx * 0.5; nz += sz * 0.5; }
      const nl = Math.hypot(nx, nz) || 1;
      dir = [nx / nl, nz / nl];
      x += dir[0] * 4; z += dir[1] * 4;
      ext.push([x, z]);
    }
    // the fall line may stall on a flat coastal plain: finish with a straight
    // run down the coast's own gradient so every river really reaches the sea
    if (sdAt(x, z) <= 16) {
      for (let step = 0; step < 140 && sdAt(x, z) <= 16; step++) {
        const [sx, sz] = sdGrad(x, z);
        x += sx * 4; z += sz * 4;
        ext.push([x, z]);
      }
    }
    if (ext.length) pts = pts.concat(ext);
    pts = smoothPath(resample(pts, 2), 3, 0.5);
    }
  }
  if (pts.length < 8) return null;
  if (process.env.DEBUG) {
    console.log(`[dbg] ${name}: trace ${idx.length} cells ending (${idx.length ? simX(idx[idx.length - 1] % sim).toFixed(0) : '-'},${idx.length ? simX((idx[idx.length - 1] / sim) | 0).toFixed(0) : '-'})`
      + ` sd ${sdAt(pts[pts.length - 1][0], pts[pts.length - 1][1]).toFixed(0)}  endWasClaimed ${endWasClaimed}  joined ${joined}  pts ${pts.length}`);
  }
  return { name, pts, joinsExisting: joined };
}

for (const c of comps) {
  if (c.cells.length < 90) break;
  // one run per branch: the main channel first, then every tributary of the
  // same water body, each stopping where it meets an already-claimed corridor
  for (let guard = 0; guard < 5; guard++) {
    const r = buildRiver(c, RIVERS.length === 0 ? 'main' : `river${RIVERS.length}`, RIVERS.length + 1, guard === 0);
    if (!r) break;
    RIVERS.push(r);
    riverComps.add(c.id);
  }
}

// --- per-river profile: water surface, bed, half width ------------------------
function profileRiver(r) {
  const pts = r.pts;
  const n = pts.length;
  const s = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  const total = s[n - 1];
  // source water surface along the line (NaN where the line leaves the channel)
  const ws = new Float32Array(n);
  const hw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [x, z] = pts[i];
    const w = wSrcAt(x, z);
    const wet = w > hSrcAt(x, z) + 0.03 && sdAt(x, z) < -6;
    ws[i] = wet ? w : NaN;
    // local half width of the SOURCE channel, measured across the line
    const a = pts[Math.max(0, i - 2)], b = pts[Math.min(n - 1, i + 2)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / l, nz = (b[0] - a[0]) / l;
    let half = 0;
    for (let t = 2; t <= 42; t += 2) {
      const wA = wSrcAt(x + nx * t, z + nz * t);
      const wB = wSrcAt(x - nx * t, z - nz * t);
      const wetA = wA > hSrcAt(x + nx * t, z + nz * t) + 0.03;
      const wetB = wB > hSrcAt(x - nx * t, z - nz * t) + 0.03;
      if (wetA) half = Math.max(half, t); else if (t > 6) break;
      if (wetB) half = Math.max(half, t); else if (t > 6) break;
    }
    hw[i] = half;
  }
  // fill the gaps: interior holes by interpolation, the seaward extension by a
  // ramp down to sea level
  const firstValid = ws.findIndex((v) => !Number.isNaN(v));
  let lastValid = n - 1;
  while (lastValid >= 0 && Number.isNaN(ws[lastValid])) lastValid--;
  if (firstValid < 0) {
    for (let i = 0; i < n; i++) ws[i] = SEA;
  } else {
    for (let i = 0; i < firstValid; i++) ws[i] = ws[firstValid];
    for (let i = firstValid + 1; i <= lastValid; i++) {
      if (!Number.isNaN(ws[i])) continue;
      let j = i;
      while (Number.isNaN(ws[j])) j++;
      const a = ws[i - 1], b = ws[j];
      for (let k2 = i; k2 < j; k2++) ws[k2] = lerp(a, b, (k2 - i + 1) / (j - i + 1));
      i = j;
    }
    if (lastValid < n - 1) {
      const tail = n - lastValid;
      for (let i = lastValid + 1; i < n; i++) {
        const t = (i - lastValid) / tail;
        ws[i] = lerp(ws[lastValid], SEA, Math.pow(t, 0.85));
      }
    }
  }
  for (let i = 1; i < n; i++) ws[i] = Math.min(ws[i], ws[i - 1]); // water never climbs
  for (let i = 0; i < n; i++) ws[i] = Math.max(ws[i], SEA);
  // THE MOUTH: the default map's river keeps descending toward its own lake far
  // outside the island, so its surface is several metres above the sea where it
  // crosses the island's coast. Regrade the last reach so the surface meets the
  // sea exactly at the coastline, with a graded approach instead of a step.
  {
    let iCoast = -1;
    for (let i = 0; i < n; i++) {
      if (sdAt(pts[i][0], pts[i][1]) > 0) { iCoast = i; break; }
    }
    if (iCoast > 0) {
      const RAMP = 120;
      let iStart = iCoast;
      while (iStart > 0 && s[iCoast] - s[iStart] < RAMP) iStart--;
      const w0 = ws[iStart];
      for (let i = iStart; i <= iCoast; i++) {
        ws[i] = lerp(w0, SEA, sstep(s[iStart], s[iCoast], s[i]));
      }
      for (let i = iCoast + 1; i < n; i++) ws[i] = SEA;
      for (let i = 1; i < n; i++) ws[i] = Math.min(ws[i], ws[i - 1]);
    }
  }
  // smooth the width, then blend with a designed minimum so the channel is
  // always ≥ 3 sim texels wide (4 m water grid cannot resolve a 6 m stream)
  for (let it = 0; it < 6; it++) {
    for (let i = 1; i < n - 1; i++) hw[i] = (hw[i - 1] + hw[i] * 2 + hw[i + 1]) / 4;
  }
  for (let i = 0; i < n; i++) {
    const t = s[i] / total;
    const base = lerp(6.5, 9.5, t);
    const estuary = 9 * sstep(0.86, 1.0, t);
    hw[i] = Math.max(base + estuary, Math.min(hw[i] + 1.5, 26));
  }
  return { s, total, ws, hw, depthBoost: new Float32Array(n), lakeK: new Float32Array(n), tx: new Float32Array(n), tz: new Float32Array(n), hwL: new Float32Array(n), hwR: new Float32Array(n) };
}

/** unit tangents + asymmetric half widths (rivers wobble, the lake bulges) */
function assignSideWidths(r, p, lakeS0, lakeS1) {
  const pts = r.pts;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 2)], b = pts[Math.min(n - 1, i + 2)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    p.tx[i] = (b[0] - a[0]) / l;
    p.tz[i] = (b[1] - a[1]) / l;
    const sv = p.s[i];
    const lakeK = sv > lakeS0 && sv < lakeS1
      ? Math.pow(Math.sin((Math.PI * (sv - lakeS0)) / (lakeS1 - lakeS0)), 0.62)
      : 0;
    p.lakeK[i] = lakeK;
    const amp = 0.2 + 0.35 * lakeK;
    const nl = fbm(sv / 52, 3.1, 161, 2) - 0.5;
    const nr = fbm(sv / 52, 8.7, 167, 2) - 0.5;
    p.hwL[i] = Math.min(62, Math.max(5.5, p.hw[i] * (1 + amp * 2 * nl)));
    p.hwR[i] = Math.min(62, Math.max(5.5, p.hw[i] * (1 + amp * 2 * nr)));
  }
}

const PROFILES = RIVERS.map(profileRiver);

// A tributary must arrive at exactly the surface of the river it joins: the
// default map's water at the junction is the OTHER river's own level, which
// the mouth regrade may have moved. Blend the last 40 m onto the target.
for (let i = 0; i < RIVERS.length; i++) {
  const r = RIVERS[i];
  if (!r.joinsExisting) continue;
  const p = PROFILES[i];
  const end = r.pts[r.pts.length - 1];
  let best = null, bd = 1e9;
  for (let j = 0; j < RIVERS.length; j++) {
    if (j === i) continue;
    const q = RIVERS[j].pts;
    for (let k = 0; k < q.length; k++) {
      const d = Math.hypot(q[k][0] - end[0], q[k][1] - end[1]);
      if (d < bd) { bd = d; best = [j, k]; }
    }
  }
  if (!best || bd > 40) continue;
  const targetWs = PROFILES[best[0]].ws[best[1]];
  const n = r.pts.length;
  let iStart = n - 1;
  while (iStart > 0 && p.s[n - 1] - p.s[iStart] < 40) iStart--;
  for (let k = iStart; k < n; k++) {
    p.ws[k] = lerp(p.ws[k], targetWs, sstep(p.s[iStart], p.s[n - 1], p.s[k]));
  }
  for (let k = 1; k < n; k++) p.ws[k] = Math.min(p.ws[k], p.ws[k - 1]);
}

// --- lake: a flat, widened, deepened reach of the main river ------------------
const LAKE = { centre: [-258, 162], halfLen: 98, halfWidth: 47, maxDepth: 7.5 };
/** The lake surface is ~7 m above the incoming river. Blending that drop over
 *  a short reach produced a hanging water sheet / vertical curtain at the
 *  inlet; grade the APPROACH and the outlet over these lengths instead. */
const LAKE_IN_RAMP = 150;
const LAKE_OUT_RAMP = 90;
let lakeS0 = -1, lakeS1 = -1, lakeLevel = 0;
{
  const main = RIVERS[0];
  const p = PROFILES[0];
  if (main) {
    let best = 0, bestD = 1e9;
    for (let i = 0; i < main.pts.length; i++) {
      const d = Math.hypot(main.pts[i][0] - LAKE.centre[0], main.pts[i][1] - LAKE.centre[1]);
      if (d < bestD) { bestD = d; best = i; }
    }
    lakeS0 = Math.max(0, p.s[best] - LAKE.halfLen);
    lakeS1 = Math.min(p.total - 30, p.s[best] + LAKE.halfLen);
    const i0 = p.s.findIndex((v) => v >= lakeS0);
    let i1 = p.s.findIndex((v) => v >= lakeS1);
    if (i1 < 0) i1 = p.s.length - 1;
    lakeLevel = Math.min(p.ws[i0] - 0.3, p.ws[i1] + 3.0);
    for (let i = 0; i < p.s.length; i++) {
      const sv = p.s[i];
      if (sv < lakeS0) {
        // Upstream: grade the approach into the lake. The raw profile can be
        // several metres above lake level; a max() clamp left a step exactly
        // at lakeS0 (the hanging white sheet in the owner's screenshot).
        const t = sstep(lakeS0 - LAKE_IN_RAMP, lakeS0, sv);
        p.ws[i] = lerp(Math.max(p.ws[i], lakeLevel), lakeLevel, t);
      } else if (sv <= lakeS1) {
        p.ws[i] = lakeLevel;
      } else {
        // outlet: grade the drop over a longer reach, not a 42 m cascade
        const drop = sstep(lakeS1, lakeS1 + LAKE_OUT_RAMP, sv);
        p.ws[i] = Math.min(lerp(lakeLevel, p.ws[i], drop), lakeLevel);
      }
    }
    for (let i = 1; i < p.ws.length; i++) p.ws[i] = Math.min(p.ws[i], p.ws[i - 1]);
    // lake bowl: widen and deepen the reach
    for (let i = 0; i < p.s.length; i++) {
      const sv = p.s[i];
      if (sv < lakeS0 || sv > lakeS1) continue;
      const k = Math.pow(Math.sin((Math.PI * (sv - lakeS0)) / (lakeS1 - lakeS0)), 0.62);
      const [x, z] = main.pts[i];
      const wob = 0.78 + 0.5 * fbm(x / 60, z / 60, 151, 2);
      p.hw[i] = Math.max(p.hw[i], p.hw[i] + LAKE.halfWidth * k * wob);
      p.depthBoost[i] = (LAKE.maxDepth - 1.2) * k;
    }
  }
}
for (let i = 0; i < RIVERS.length; i++) assignSideWidths(RIVERS[i], PROFILES[i], i === 0 ? lakeS0 : -1, i === 0 ? lakeS1 : -1);

// --- carve ---------------------------------------------------------------------
// Two passes over every river corridor: channels first (so a tributary can
// never dam the main river by raising its bed), then banks/valley walls.
const RMAX = 150; // corridor reach in metres
const channel = new Uint8Array(res * res);
const forEachCorridorCell = (r, p, fn) => {
  const pts = r.pts;
  const rc = Math.ceil(RMAX / TEXEL);
  for (let i = 0; i < pts.length; i++) {
    const [px, pz] = pts[i];
    const ci = Math.round((px / WORLD + 0.5) * res - 0.5);
    const cj = Math.round((pz / WORLD + 0.5) * res - 0.5);
    for (let dj = -rc; dj <= rc; dj++) {
      const j = cj + dj;
      if (j < 0 || j >= res) continue;
      const z = cellX(j);
      for (let di = -rc; di <= rc; di++) {
        const ii = ci + di;
        if (ii < 0 || ii >= res) continue;
        const dx = cellX(ii) - px;
        const dist = Math.hypot(dx, z - pz);
        if (dist > RMAX) continue;
        // which side of the centre line: the two banks may differ in width
        const side = -(dx * p.tz[i]) + (z - pz) * p.tx[i] >= 0 ? 1 : -1;
        fn(j * res + ii, dist, i, side, cellX(ii), z);
      }
    }
  }
};
/** 2D shoreline wobble: bays and points that follow the cell position, not
 *  just the station along the centre line (the lake outline needs this) */
const shoreWobble = (p, i, x, z) => 1
  + (0.1 + 0.28 * p.lakeK[i]) * sfbm(x / 36, z / 36, 173, 2)
  + 0.15 * p.lakeK[i] * sfbm(x / 19, z / 19, 179, 2);
const riverGeom = (p, i, side, x, z) => {
  const t = p.s[i] / p.total;
  const hw = Math.min(64, Math.max(5, (side > 0 ? p.hwR[i] : p.hwL[i]) * shoreWobble(p, i, x, z)));
  const depth = lerp(0.55, 1.25, t) + p.depthBoost[i];
  const ws = p.ws[i];
  return {
    t, hw, ws,
    bed: Math.max(ws - depth, SEA - 3.2),
    bankW: 5 + 5 * t + 0.4 * Math.max(0, hw - 10),
    bankH: 0.55 + 0.6 * t,
    wallSlope: lerp(0.55, 0.16, p.lakeK[i]),
  };
};
// pass 1: beds
for (let r = 0; r < RIVERS.length; r++) {
  const p = PROFILES[r];
  forEachCorridorCell(RIVERS[r], p, (k, dist, i, side, x, z) => {
    const g = riverGeom(p, i, side, x, z);
    if (dist > g.hw) return;
    const target = g.bed + (g.ws - g.bed) * Math.pow(dist / g.hw, 2.3);
    if (H[k] > target) H[k] = target;
    // an inherited plunge pool may be far deeper than the designed section:
    // silt it back up so the water does not turn into a black hole
    else if (H[k] < target - 2.5) H[k] = target - 2.5;
    channel[k] = 1;
  });
}
// pass 2: banks and valley walls — these only ever LOWER the ground
for (let r = 0; r < RIVERS.length; r++) {
  const p = PROFILES[r];
  forEachCorridorCell(RIVERS[r], p, (k, dist, i, side, x, z) => {
    const g = riverGeom(p, i, side, x, z);
    if (dist <= g.hw || channel[k]) return;
    const back = dist - g.hw;
    let h = H[k];
    if (back <= g.bankW) {
      const target = g.ws + g.bankH * smooth(back / g.bankW);
      if (h > target) h = target;
    } else {
      const beyond = back - g.bankW;
      // valley wall: grade the ground down to an envelope, but a hillside
      // standing well above it keeps its own shape (gorge, not a bulldozed
      // trench) and nothing beyond 70 m is touched at all
      if (beyond < 70) {
        const env = g.ws + g.bankH + beyond * g.wallSlope;
        if (h > env) h = lerp(env, h, sstep(4, 26, h - env));
      }
    }
    H[k] = h;
  });
}
// pass 3: containment. The ground beside a channel must never dip below the
// water (a dry hollow next to a full channel reads as a wall of water, and the
// karst field has 20 m dolines right beside the gorge). The floor of the
// NEAREST channel wins — not the highest: a tributary whose surface sits above
// the main river's must not raise a levee across the main channel's banks, which
// is what turned the estuary into a rock canyon.
const floorBack = new Float32Array(res * res).fill(1e9);
const floorVal = new Float32Array(res * res);
const floorK = new Float32Array(res * res);
for (let r = 0; r < RIVERS.length; r++) {
  const p = PROFILES[r];
  forEachCorridorCell(RIVERS[r], p, (k, dist, i, side, x, z) => {
    const g = riverGeom(p, i, side, x, z);
    if (dist <= g.hw || channel[k] || sd[k] > 0) return;
    const back = dist - g.hw;
    let floor, w;
    if (back <= g.bankW) {
      floor = g.ws + 0.32 + (g.bankH - 0.32) * smooth(back / g.bankW);
      w = 1;
    } else {
      const beyond = back - g.bankW;
      if (beyond >= 46) return;
      floor = g.ws + g.bankH - beyond * 0.045;
      w = 1 - sstep(26, 46, beyond);
    }
    if (back < floorBack[k]) { floorBack[k] = back; floorVal[k] = floor; floorK[k] = w; }
  });
}
for (let k = 0; k < res * res; k++) {
  if (floorK[k] <= 0) continue;
  if (H[k] < floorVal[k]) H[k] = floorVal[k] * floorK[k] + H[k] * (1 - floorK[k]);
}

// ---------------------------------------------------------------------------
// 5. water buffer (sim res)
// ---------------------------------------------------------------------------
// channel masks on the sim grid, from the same corridor geometry
const riverWs = new Float32Array(sim * sim).fill(NaN);
const lakeMask = new Uint8Array(sim * sim);
for (let r = 0; r < RIVERS.length; r++) {
  const pts = RIVERS[r].pts;
  const p = PROFILES[r];
  for (let i = 0; i < pts.length; i++) {
    const [px, pz] = pts[i];
    const reach = Math.max(p.hwL[i], p.hwR[i]) * 1.45 + 3;
    const rc = Math.ceil(reach / SIMTEXEL) + 1;
    const ci = Math.round((px / WORLD + 0.5) * sim - 0.5);
    const cj = Math.round((pz / WORLD + 0.5) * sim - 0.5);
    for (let dj = -rc; dj <= rc; dj++) {
      const j = cj + dj;
      if (j < 0 || j >= sim) continue;
      for (let di = -rc; di <= rc; di++) {
        const ii = ci + di;
        if (ii < 0 || ii >= sim) continue;
        const dx = simX(ii) - px;
        const dz = simX(j) - pz;
        const side = -(dx * p.tz[i]) + dz * p.tx[i] >= 0 ? 1 : -1;
        const hw = Math.min(64, Math.max(5, (side > 0 ? p.hwR[i] : p.hwL[i]) * shoreWobble(p, i, simX(ii), simX(j))));
        if (Math.hypot(dx, dz) > hw + 1.5) continue;
        const k = j * sim + ii;
        const cur = riverWs[k];
        if (Number.isNaN(cur) || p.ws[i] > cur) riverWs[k] = p.ws[i];
        if (r === 0 && p.ws[i] === lakeLevel && hw > 12) lakeMask[k] = 1;
      }
    }
  }
}

// tiny ponds (karst specks on a 4 m grid) are simply left dry: their terrain is
// already a hollow, so no fill is needed — and filling them flattened the karst
// towers around them into mesas.
let filledPonds = 0, filledCells = 0;
const KEEP_POND = 26;
for (const c of comps) {
  if (c.cells.length >= KEEP_POND) continue;
  filledPonds++;
  filledCells += c.cells.length;
}

// sim-res ground (bilinear from the height grid), then the dry-cell rule
const Hsim = new Float32Array(sim * sim);
for (let j = 0; j < sim; j++) {
  const z = simX(j);
  for (let i = 0; i < sim; i++) Hsim[j * sim + i] = hAt(simX(i), z);
}
const keptPond = new Uint8Array(sim * sim);
for (const c of comps) {
  if (c.cells.length < KEEP_POND || riverComps.has(c.id)) continue;
  // only ponds the shore rebuild never touched (their terrain is verbatim)
  let safe = true;
  for (const k of c.cells) {
    if (sdAt(simX(k % sim), simX((k / sim) | 0)) > -170) { safe = false; break; }
  }
  if (!safe) continue;
  for (const k of c.cells) keptPond[k] = 1;
}
for (let j = 0; j < sim; j++) {
  const z = simX(j);
  for (let i = 0; i < sim; i++) {
    const k = j * sim + i;
    const x = simX(i);
    const d = sdAt(x, z);
    const inRiver = !Number.isNaN(riverWs[k]);
    // a sim cell centred just inside the coastline can still sit on sea bed
    // (the 2 m ground and the 4 m water grid disagree by half a cell): decide
    // on the ground, or the beach gets a dry strip below sea level
    if (d > 0 || (d > -6 && Hsim[k] < SEA - 0.05)) {
      W[k] = inRiver ? Math.max(SEA, riverWs[k]) : SEA;
      continue;
    }
    if (inRiver) { W[k] = riverWs[k]; continue; }
    if (keptPond[k] && Wsrc[k] > hSrcAt(x, z) + 0.03) { W[k] = Wsrc[k]; continue; }
    let mn = Hsim[k];
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const a = Math.min(Math.max(i + di, 0), sim - 1);
        const b = Math.min(Math.max(j + dj, 0), sim - 1);
        mn = Math.min(mn, Hsim[b * sim + a]);
      }
    }
    W[k] = mn - 2;
  }
}
// ---------------------------------------------------------------------------
// 5b. RELIEF SQUASH (owner 2026-12-06): halve the island's whole vertical
// excursion around SEA_LEVEL — peaks, sea bed, lake and river surfaces alike.
// Scaling about the sea datum keeps the coastline exactly where it is; only
// the amplitude changes. Terrain slopes halve with it (by design: the 80°
// headland walls became 25° rock slopes), so the shading reclassifies on its
// own — nothing else needs a knob.
// ---------------------------------------------------------------------------
const RELIEF_SQUASH = 0.5;
{
  let maxH = -Infinity;
  let minH = Infinity;
  for (let i = 0; i < H.length; i++) {
    H[i] = SEA + (H[i] - SEA) * RELIEF_SQUASH;
    if (H[i] > maxH) maxH = H[i];
    if (H[i] < minH) minH = H[i];
  }
  for (let k = 0; k < sim * sim; k++) {
    W[k] = SEA + (W[k] - SEA) * RELIEF_SQUASH;
    Hsim[k] = SEA + (Hsim[k] - SEA) * RELIEF_SQUASH; // keep the stats honest
  }
  console.log(
    `relief squash x${RELIEF_SQUASH}: ground ${minH.toFixed(1)}..${maxH.toFixed(1)} m ` +
      `(peak +${(maxH - SEA).toFixed(1)} above sea, deepest ${(SEA - minH).toFixed(1)} below)`,
  );
}
fs.writeFileSync(DST, out);

// ---------------------------------------------------------------------------
// 6. generated shared data (minimap + runtime sea level)
// ---------------------------------------------------------------------------
const coast = [];
for (let deg = 0; deg < 360; deg += 2) {
  const a = (deg * Math.PI) / 180;
  let r = 0;
  for (; r < 1400; r += 2) {
    const x = r * Math.cos(a), z = r * Math.sin(a);
    const i = Math.min(Math.max(Math.round((x / WORLD + 0.5) * res - 0.5), 0), res - 1);
    const j = Math.min(Math.max(Math.round((z / WORLD + 0.5) * res - 0.5), 0), res - 1);
    if (!land[j * res + i]) break;
  }
  coast.push([deg, Math.round(r)]);
}
const islets = ISLETS.map(([x, z, r]) => [Math.round(x), Math.round(z), Math.round(r)]);

// lake outline: ray-march the flat reach from its centre
let lakeOutline = [];
{
  const main = RIVERS[0];
  if (main && lakeS0 >= 0) {
    const mid = main.pts.findIndex((_, i) => PROFILES[0].s[i] >= (lakeS0 + lakeS1) / 2);
    const [cx, cz] = main.pts[Math.max(0, mid)];
    for (let deg = 0; deg < 360; deg += 4) {
      const a = (deg * Math.PI) / 180;
      let r = 0;
      for (; r < 220; r += 2) {
        const x = cx + r * Math.cos(a), z = cz + r * Math.sin(a);
        if (lakeMask[Math.min(Math.max(Math.round((z / WORLD + 0.5) * sim - 0.5), 0), sim - 1) * sim
          + Math.min(Math.max(Math.round((x / WORLD + 0.5) * sim - 0.5), 0), sim - 1)] === 0) break;
      }
      lakeOutline.push([Math.round(cx + r * Math.cos(a)), Math.round(cz + r * Math.sin(a))]);
    }
    LAKE.outline = lakeOutline;
    LAKE.centreActual = [Math.round(cx), Math.round(cz)];
  }
}

const thin = (pts, every) => pts.filter((_, i) => i % every === 0 || i === pts.length - 1)
  .map(([x, z]) => [Math.round(x), Math.round(z)]);
const rivers = {};
RIVERS.forEach((r, i) => {
  const key = i === 0 ? 'main' : `river${i}`;
  rivers[key] = [thin(r.pts, 5)];
});

fs.writeFileSync('src/shared/island-coast.js',
  `// Generated by tools/make-coast-island.mjs — [bearing deg, shore radius m].\n`
  + `// Regenerate whenever the island heightmap is rebuilt.\n`
  + `export const ISLAND_SEA_LEVEL = ${SEA};\n`
  + `export const ISLAND_COASTLINE = ${JSON.stringify(coast)};\n`
  + `/** offshore islets: [x, z, radius m] */\n`
  + `export const ISLAND_ISLETS = ${JSON.stringify(islets)};\n`);
fs.writeFileSync('src/shared/island-rivers.js',
  `// Generated by tools/make-coast-island.mjs — river centrelines (x,z).\n`
  + `// Regenerate whenever the island heightmap is rebuilt.\n`
  + `export const ISLAND_RIVERS = ${JSON.stringify(rivers)};\n`
  + `/** lake outline polygon (x,z) */\n`
  + `export const ISLAND_LAKE = ${JSON.stringify(lakeOutline)};\n`);

// ---------------------------------------------------------------------------
// 7. verification
// ---------------------------------------------------------------------------
const radii = coast.map(([, r]) => r);
let landCells = 0, belowSea = 0, wetLand = 0;
for (let k = 0; k < res * res; k++) {
  if (sd[k] > 0) continue;
  landCells++;
  if (H[k] < SEA) belowSea++;
}
for (let j = 0; j < sim; j++) {
  for (let i = 0; i < sim; i++) {
    const k = j * sim + i;
    if (sdAt(simX(i), simX(j)) > 0) continue;
    if (W[k] > Hsim[k] + 0.02) wetLand++;
  }
}
console.log(`SEA ${SEA}  CORE ${CORE_R}`);
console.log(`land area ${(landCells * TEXEL * TEXEL / 1e6).toFixed(3)} km²  cells below sea on land: ${belowSea}`);
console.log(`coast radius min/max/mean ${Math.min(...radii)}/${Math.max(...radii)}/${(radii.reduce((a, b) => a + b, 0) / radii.length).toFixed(0)} m`);
{
  let cliff = 0, n = 0;
  for (let k = 0; k < res * res; k++) {
    if (Math.abs(sd[k]) > 4) continue;
    n++;
    if (cliffness(cellX(k % res), cellX((k / res) | 0)) > 0.5) cliff++;
  }
  console.log(`coast character: ${(100 * cliff / n).toFixed(0)} % cliff, ${(100 - 100 * cliff / n).toFixed(0)} % beach`);
}
console.log(`ponds: ${comps.length} components, filled ${filledPonds} (${filledCells} cells), kept ${comps.filter((c) => c.cells.length >= KEEP_POND).length}`);
for (let i = 0; i < RIVERS.length; i++) {
  const p = PROFILES[i];
  const a = RIVERS[i].pts[0], b = RIVERS[i].pts[RIVERS[i].pts.length - 1];
  console.log(`river ${RIVERS[i].name}: ${p.total.toFixed(0)} m, surface ${p.ws[0].toFixed(1)} → ${p.ws[p.ws.length - 1].toFixed(1)}, `
    + `source (${a[0].toFixed(0)},${a[1].toFixed(0)}) → mouth (${b[0].toFixed(0)},${b[1].toFixed(0)}), sd at mouth ${sdAt(b[0], b[1]).toFixed(0)} m, `
    + `joins existing: ${RIVERS[i].joinsExisting}`);
}
if (lakeS0 >= 0) {
  console.log(`lake: level ${lakeLevel.toFixed(2)}, reach ${lakeS0.toFixed(0)}–${lakeS1.toFixed(0)} m, centre ${LAKE.centreActual}, `
    + `outline points ${lakeOutline.length}, lake sim cells ${lakeMask.reduce((a, b) => a + b, 0)}`);
}
console.log(`wet land sim cells ${wetLand} (rivers + lake + ponds)`);
console.log(`wrote ${DST} (${fs.statSync(DST).size} bytes)`);
