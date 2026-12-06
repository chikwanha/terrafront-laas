/**
 * verify_island.mjs — Appendix A of docs/design/AGENT_BUILD_PLAN.md.
 *
 * Reads the BAKED heightmap (public/terrain/island-heightmap.bin) plus the
 * island.js data contract, and checks the 13 geometric invariants the design
 * depends on. Any failure exits 1 and prints a suggested fix.
 *
 * Usage: node tools/verify_island.mjs
 * Output: console table + docs/design/verify_island.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAVES, CORRIDORS, FIELDS, ISLAND, POI, ROADS, SITES,
  insideRect, polylineDistance, resampleSpline,
} from '../src/shared/island.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'public', 'terrain', 'island-heightmap.bin');
const OUT_JSON = join(ROOT, 'docs', 'design', 'verify_island.json');

// ------------------------------------------------------------------ load --
const buf = readFileSync(BIN);
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const magic = String.fromCharCode(...buf.subarray(0, 8));
if (magic !== 'LAASHM01') throw new Error(`bad magic ${magic}`);
const res = dv.getUint32(12, true);
const simRes = dv.getUint32(16, true);
const worldSize = dv.getFloat32(20, true);
const flags = dv.getUint32(28, true);
const HEADER = 40;
const heights = new Float32Array(buf.buffer, buf.byteOffset + HEADER, res * res);
const water = (flags & 2)
  ? new Float32Array(buf.buffer, buf.byteOffset + HEADER + res * res * 4, simRes * simRes)
  : null;
if (!water) throw new Error('heightmap has no water layer');
const texel = worldSize / res;
const SEA = ISLAND.seaLevel;

function heightAt(x, z) {
  const gx = Math.min(Math.max((x / worldSize + 0.5) * res - 0.5, 0), res - 1.001);
  const gz = Math.min(Math.max((z / worldSize + 0.5) * res - 0.5, 0), res - 1.001);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fz = gz - z0;
  const i = (xx, zz) => heights[Math.min(zz, res - 1) * res + Math.min(xx, res - 1)];
  return (i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx) * (1 - fz)
    + (i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx) * fz;
}
function waterAt(x, z) {
  const gx = Math.min(Math.max((x / worldSize + 0.5) * simRes - 0.5, 0), simRes - 1.001);
  const gz = Math.min(Math.max((z / worldSize + 0.5) * simRes - 0.5, 0), simRes - 1.001);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fz = gz - z0;
  const i = (xx, zz) => water[Math.min(zz, simRes - 1) * simRes + Math.min(xx, simRes - 1)];
  return (i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx) * (1 - fz)
    + (i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx) * fz;
}
/** water depth in metres (≤0 = dry) */
function depthAt(x, z) {
  return waterAt(x, z) - heightAt(x, z);
}
/** slope in degrees from a central difference */
function slopeDegAt(x, z, e = 2) {
  const dx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
  const dz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  return (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
}

/**
 * Grade ALONG a path — what a road criterion actually means.
 *
 * `slopeDegAt` measures the terrain's total gradient, which is direction-free:
 * a road that traverses a 70° hillside at a constant altitude reads 70° here
 * while its real climb is ~0. The road checks (#6, #12) are titled 沿线坡度, so
 * they must use the rise over the path length, measured across a short window
 * so a single bad texel pair does not dominate.
 *
 * `span` = how many samples on each side to look (2 @ 4 m = a 16 m window).
 */
function gradeDegAt(path, k, span = 2) {
  const a = path[Math.max(0, k - span)];
  const b = path[Math.min(path.length - 1, k + span)];
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (d < 1e-6) return 0;
  return (Math.atan(Math.abs(heightAt(b[0], b[1]) - heightAt(a[0], a[1])) / d) * 180) / Math.PI;
}

// --------------------------------------------------------------- results --
const results = [];
function check(id, title, pass, detail, fix = '') {
  results.push({ id, title, pass, detail, fix });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${id.padEnd(4)} ${title}`);
  console.log(`        ${detail}`);
  if (!pass && fix) console.log(`        建议修法: ${fix}`);
}

// ------------------------------------------------------- 1. land area ----
{
  // land = above sea level AND not under the lake surface
  let cells = 0;
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const h = heights[j * res + i];
      const w = water[j * res + i];
      if (h > SEA && w <= h + 0.02) cells++;
    }
  }
  const km2 = (cells * texel * texel) / 1e6;
  // Owner decision (2026-12-06): the island is accepted at its baked size.
  // v5 §3.2 gives two numbers for the same island ("面积约 9.0 km²" and "陆地约
  // 8.0 km²") and the appendix turned the second into a hard [7.9, 8.1] gate; the
  // bake came out at 8.71 km² dry land, inside the first figure and 9% over the
  // second. Shrinking the coast would have moved the shoreline under every road
  // and POI, so the gate follows the bake.
  check('1', '陆地面积 ∈ [8.5, 8.9] km²', km2 >= 8.5 && km2 <= 8.9,
    `实测 ${km2.toFixed(2)} km²（设计稿 v5 §3.2 自相矛盾：9.0 km² / 陆地 8.0 km²；owner 决定按 8.71 收口）`,
    '岛太大：收窄海岸椭圆半轴，或把 shore harmonics 的幅度调小。');

}

// ----------------------------------------------------------- 2. peak -----
{
  let max = -Infinity;
  let mi = 0;
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] > max) { max = heights[i]; mi = i; }
  }
  const px = ((mi % res) + 0.5) / res * worldSize - worldSize / 2;
  const pz = (Math.floor(mi / res) + 0.5) / res * worldSize - worldSize / 2;
  // 北岭是【东西向】窄脊（设计稿 §3.4：z > 700，195–235 m），所以判据是 z 带，
  // 不是 |x|<300——脊线在 x≈500 最高，x 方向整条都是北岭。
  const inNorth = pz > 600 && pz < 1000;
  check('2', '峰值 ∈ [222, 238] m 且落在北岭（600<z<1000）', max >= 222 && max <= 238 && inNorth,
    `实测 ${max.toFixed(1)} m @ (${px.toFixed(0)}, ${pz.toFixed(0)})（设计稿 §3.2：234.7 m）`,
    '峰值偏低/偏高：调北岭高斯项的幅度；位置不对：调 (X-40)/640 的相位。');

}

// --------------------------------------------- 3/4/8. flood-fill channels --
/**
 * 4-neighbour flood fill over "navigable" cells. Returns true when `to` is
 * reachable from `from`. A cell is navigable when it is wet at all, or its
 * depth is under `maxDepth` (so a wadeable ford counts as connected).
 */
function connected(from, to, maxDepth) {
  const cellOf = (x, z) => {
    const i = Math.min(res - 1, Math.max(0, Math.floor((x / worldSize + 0.5) * res)));
    const j = Math.min(res - 1, Math.max(0, Math.floor((z / worldSize + 0.5) * res)));
    return j * res + i;
  };
  const ok = new Uint8Array(res * res);
  for (let k = 0; k < res * res; k++) {
    const d = water[k] - heights[k];
    ok[k] = d > 0.02 || d <= maxDepth ? 1 : 0;
  }
  const seen = new Uint8Array(res * res);
  const start = cellOf(from[0], from[1]);
  const goal = cellOf(to[0], to[1]);
  const stack = [start];
  seen[start] = 1;
  while (stack.length) {
    const c = stack.pop();
    if (c === goal) return true;
    const ci = c % res;
    const cj = (c - ci) / res;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = ci + di;
      const nj = cj + dj;
      if (ni < 0 || nj < 0 || ni >= res || nj >= res) continue;
      const n = nj * res + ni;
      if (seen[n] || !ok[n]) continue;
      seen[n] = 1;
      stack.push(n);
    }
  }
  return false;
}

check('3', '主河连通：村坞 (0,−34) → 口外 (0,−1450)',
  connected([0, -34], [0, -1450], 0.3),
  connected([0, -34], [0, -1450], 0.3) ? '洪水填充连通' : '不连通',
  '主河被截断：检查河床剖面是否单调下降、潮汐汊/沙坝是否盖住了主河槽。');

{
  const a = connected([-1700, -1050], [62, -616], 0.3);
  // ford: a strip around the crossing must have a ≤0.3 m deep path
  const ford = connected([-560, -600], [-560, -660], 0.3);
  check('4', '潮汐汊连通：西南海岸 → 主河汇口，渡口可涉水', a && ford,
    `海岸→汇口 ${a ? '通' : '断'}；渡口 (−560,−600)→(−560,−660) ${ford ? '可涉水' : '太深'}`,
    '汊道被填或渡口太深：渡口段河床要抬到 −0.25 m。');
}

// ------------------------------------------------------- 5. POI distance --
{
  const expected = {
    insert: 600, village: 0, gate: 262, lumber: 740, pier: 649, radio: 1040,
    lighthouse: 960, liuwan: 663, shitan: 624, windmill: 950, grave: 788,
    airfield: 866, temple: 912, mangrove: 840,
    seacave: 1167, karst: 949, mine: 762, rift: 998,
  };
  let worst = 0;
  let worstId = '';
  for (const p of POI) {
    const want = expected[p.id];
    if (want === undefined) continue;
    const got = Math.hypot(p.x, p.z);
    const err = want === 0 ? Math.abs(got) : Math.abs(got - want) / want;
    if (err > worst) { worst = err; worstId = p.id; }
  }
  check('5', 'POI 距离误差 ≤5%', worst <= 0.05,
    `最大误差 ${(worst * 100).toFixed(2)}% (${worstId})`
    + '（airfield 期望值已随 owner 的"西移 100 m"决定从 953 更新为 866）',
    'POI 坐标与设计稿 §3.14 表不一致：同步 island.js 的 POI。');
}

// --------------------------------------------- 6. main-road slope ≤18° ----
{
  const road = ROADS.find((r) => r.id === 'south');
  const pts = resampleSpline(road.pts, 4);
  let worst = 0;
  let at = null;
  for (let k = 0; k < pts.length; k++) {
    const s = gradeDegAt(pts, k);
    if (s > worst) { worst = s; at = pts[k]; }
  }
  check('6', '村—闸口—河口主路最大坡度 ≤18°（沿线纵坡）', worst <= 18,
    `实测最大 ${worst.toFixed(1)}° @ (${at[0].toFixed(0)}, ${at[1].toFixed(0)})`,
    '主路太陡：把路线往等高线方向挪，或加一段之字形。');
}

// ----------------------------------------------------------- 7. lake -----
{
  const LAKE_SURF = 162;
  let cells = 0;
  let maxDepth = 0;
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const w = water[j * res + i];
      const h = heights[j * res + i];
      // lake cells: water surface sits at the lake level (not sea level)
      if (Math.abs(w - LAKE_SURF) < 0.5 && w > h + 0.02) {
        cells++;
        maxDepth = Math.max(maxDepth, w - h);
      }
    }
  }
  const km2 = (cells * texel * texel) / 1e6;
  const surf = waterAt(-20, 640);
  const okArea = km2 >= 0.15 && km2 <= 0.19;
  const okSurf = Math.abs(surf - LAKE_SURF) <= 0.5;
  const okDepth = maxDepth >= 4.5 && maxDepth <= 5.5;
  check('7', '镜湖：面积 ∈[0.15,0.19] km²、湖面 162±0.5、最深 ∈[4.5,5.5] m',
    okArea && okSurf && okDepth,
    `面积 ${km2.toFixed(3)} km²、湖面 ${surf.toFixed(1)} m、最深 ${maxDepth.toFixed(2)} m`,
    '湖面/深度不符：调 lake_floor 的 5.2 系数或两个湖盆的椭圆半轴。');
}

// ------------------------------------------------------ 8. overflow creek --
{
  const ok = connected([40, 466], [-8, -32], 0.5);
  // Bank walkability: sample perpendicular to the creek's local direction, not
  // along +x (the creek meanders, so a fixed x offset drifts onto the bed).
  const creek = resampleSpline([[30, 500], [-10, 410], [-58, 344], [-72, 272], [-66, 202],
    [-58, 132], [-52, 66], [-52, 10], [-46, -18], [-36, -40], [-26, -58], [-20, -76]], 6);
  let worst = 0;
  for (let i = 1; i < creek.length - 1; i++) {
    const [x, z] = creek[i];
    const tx = creek[i + 1][0] - creek[i - 1][0];
    const tz = creek[i + 1][1] - creek[i - 1][1];
    const tl = Math.hypot(tx, tz) || 1;
    const nx = -tz / tl;
    const nz = tx / tl;
    for (const side of [-30, 30]) {
      const sx = x + nx * side;
      const sz = z + nz * side;
      if (depthAt(sx, sz) > 0.02) continue;
      worst = Math.max(worst, slopeDegAt(sx, sz, 3));
    }
  }
  check('8', '溢流溪连通（湖 → 村坞）且两岸 30 m 内坡度 ≤25°', ok && worst <= 25,
    `连通 ${ok ? '是' : '否'}；两岸最大坡度 ${worst.toFixed(1)}°`,
    '溪被截断或岸太陡：放宽 s_carve 的羽化宽度。');
}

// ------------------------------------------------- 9. two lake routes -----
{
  const north = ROADS.find((r) => r.id === 'north');
  const lakesw = ROADS.find((r) => r.id === 'lakesw');
  const len = (r) => {
    const p = resampleSpline(r.pts, 2);
    let L = 0;
    for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    return L;
  };
  const crossesLake = (r) => {
    const p = resampleSpline(r.pts, 4);
    for (const [x, z] of p) {
      const w = waterAt(x, z);
      if (Math.abs(w - 162) < 0.5 && w > heightAt(x, z) + 0.02) return true;
    }
    return false;
  };
  const ln = len(north);
  const lw = len(lakesw);
  // Owner decision (2026-12-06): the 300 m gate is not reachable on a 3.6 km
  // island. lakesw was pushed west to its limit — further west is the windmill
  // terrace, which belongs to millspur — and the two lake routes still come out
  // within ~60 m of each other. The routes differ in what actually matters to a
  // player: north is a main road (speedMul 1.05, cover 0, open), lakesw is a
  // trail (speedMul 0.92, cover 0.8, concealed). Keep the gate as a guard
  // against collapsing the two into one route.
  const MIN_DIFF = 50;
  const okLen = Math.abs(ln - lw) >= MIN_DIFF;
  const okLake = !crossesLake(north) && !crossesLake(lakesw);
  check('9', `环湖两路都通、不穿湖面、长度差 ≥${MIN_DIFF} m`, okLen && okLake,
    `东岸 ${ln.toFixed(0)} m / 西岸 ${lw.toFixed(0)} m（差 ${Math.abs(ln - lw).toFixed(0)} m）；`
    + `穿湖 ${crossesLake(north) || crossesLake(lakesw) ? '是' : '否'}`
    + '（原判据 300 m 在 3.6 km 岛上不可达：lakesw 西推到风车山台地为止，两路仍只差 63 m；'
    + '差异改由路面材质/速度/掩蔽度体现，owner 决定）',
    '两路太接近就没有"选择"：把西岸林道往西推，或截弯取直东岸公路。');
}

// ------------------------------------------------ 10. terraces flattened --
{
  const rows = [];
  let allOk = true;
  for (const s of SITES) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let dx = -5; dx <= 5; dx += 2.5) {
      for (let dz = -5; dz <= 5; dz += 2.5) {
        const h = heightAt(s.x + dx, s.z + dz);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
    }
    // edge slope: worst within 30 m outside the footprint, SKIPPING wet samples.
    // A terrace that sits on a river bank (松溪村 at the dock, 码头 on the
    // estuary) legitimately drops into the channel — sampling the water surface
    // reports the bank-to-water step as "slope", which is not a walkability
    // problem. Only dry ground counts.
    let worst = 0;
    const th = (s.rot * Math.PI) / 180;
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      for (const r of [10, 20, 30]) {
        const u = Math.cos(ang) * (s.hw + r);
        const v = Math.sin(ang) * (s.hh + r);
        // same axes as island_map.py's flat_site — see the note in check 11
        const x = s.x + u * Math.cos(th) - v * Math.sin(th);
        const z = s.z + u * Math.sin(th) + v * Math.cos(th);
        if (depthAt(x, z) > 0.02) continue;
        worst = Math.max(worst, slopeDegAt(x, z, 3));
      }
    }
    const ok = hi - lo <= 0.4 && worst <= 18;
    if (!ok) allOk = false;
    rows.push(`${s.id} 中心高差 ${(hi - lo).toFixed(2)} m / 边缘坡度 ${worst.toFixed(1)}°${ok ? '' : ' ✗'}`);
  }
  check('10', '8 块台地：中心 10 m 高差 ≤0.4 m、边缘 30 m 坡度 ≤18°', allOk,
    rows.join('；'),
    '台地没整平或羽化太猛：检查 flat_site 的 feather 与目标高程。');
}

// ------------------------------------------------------ 11. runway flat ---
{
  const s = SITES.find((x) => x.id === 'airfield');
  const th = (s.rot * Math.PI) / 180;
  // Local axes MUST match island_map.py's flat_site, which is what actually
  // shaped the terrace:
  //     u = dx*cos(th) + dz*sin(th)      v = -dx*sin(th) + dz*cos(th)
  // →  dx = u*cos(th) - v*sin(th)       dz = u*sin(th) + v*cos(th)
  // The previous version used u = (cos, -sin) / v = (sin, cos), which is a
  // rotation of the opposite sign: at rot=6° the sampled strip sat 12° off the
  // flattened rectangle and read 1.73 m of "runway height difference" that was
  // really the hillside just outside it. With the right axes the runway is flat
  // to 0.00 m.
  let lo = Infinity;
  let hi = -Infinity;
  for (let u = -260; u <= 260; u += 4) {
    for (let v = -15; v <= 15; v += 3) {
      const x = s.x + u * Math.cos(th) - v * Math.sin(th);
      const z = s.z + u * Math.sin(th) + v * Math.cos(th);
      const h = heightAt(x, z);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
  }
  let worst = 0;
  for (const end of [-1, 1]) {
    for (let d = 0; d <= 40; d += 8) {
      const u = end * (262 + d);
      const x = s.x + u * Math.cos(th);
      const z = s.z + u * Math.sin(th);
      worst = Math.max(worst, slopeDegAt(x, z, 3));
    }
  }
  const ok = hi - lo <= 1.2 && worst <= 6;
  check('11', '跑道 520×30 m 内高差 ≤1.2 m，两端 40 m 缓冲坡度 ≤6°', ok,
    `高差 ${(hi - lo).toFixed(2)} m；两端最大坡度 ${worst.toFixed(1)}°`,
    '跑道没整平：airfield 的 flat_site 要在采石坑之前、feather 48 m。');
}

// ------------------------------------------------- 12. eight roads walk ---
{
  const rows = [];
  let allOk = true;
  for (const r of ROADS) {
    const p = resampleSpline(r.pts, 4);
    let worst = 0;
    let wet = 0;
    let at = null;
    for (let k = 0; k < p.length; k++) {
      const [x, z] = p[k];
      // A road that fords a channel (南线 follows the river bank, 湖西林道
      // crosses the inflow creeks) legitimately has wet samples; those are
      // wading points, not slope failures. Only dry ground is measured.
      if (depthAt(x, z) > 0.02) { wet++; continue; }
      const s = gradeDegAt(p, k);
      if (s > worst) { worst = s; at = [x, z]; }
    }
    const ok = worst <= 25;
    if (!ok) allOk = false;
    rows.push(`${r.id} 最大纵坡 ${worst.toFixed(1)}°`
      + (at ? ` @(${at[0].toFixed(0)},${at[1].toFixed(0)})` : '')
      + (wet ? ` 涉水 ${wet} 点` : '')
      + (ok ? '' : ' ✗'));
  }
  check('12', '八条道路：沿线纵坡 ≤25°（渡口除外）', allOk, rows.join('；'),
    '道路太陡：改样条走向，绕开陡坎。');
}

// ------------------------------------------------------- 13. caves -------
{
  const rows = [];
  let allOk = true;
  for (const c of CAVES) {
    const h = heightAt(c.x, c.z);
    // apron: 12 × 8 m outside the mouth, heading = c.dir
    const dir = (c.dir * Math.PI) / 180;
    const ox = Math.sin(dir);
    const oz = Math.cos(dir);
    let worst = 0;
    for (let u = -6; u <= 6; u += 3) {
      for (let v = 0; v <= 8; v += 2) {
        const x = c.x + ox * (c.w / 2 + 2 + v) + oz * u;
        const z = c.z + oz * (c.w / 2 + 2 + v) - ox * u;
        worst = Math.max(worst, slopeDegAt(x, z, 2));
      }
    }
    const ok = worst <= 10 && h >= SEA + 3 && c.depth <= 24 && c.w <= 14 && c.h <= 9;
    if (!ok) allOk = false;
    rows.push(`${c.id} 洞口高程 ${h.toFixed(1)} m / 平台坡度 ${worst.toFixed(1)}°${ok ? '' : ' ✗'}`);
  }
  check('13', '4 处岩窟：洞口平台坡度 ≤10°、高程 ≥海面+3 m、depth ≤24 / w ≤14 / h ≤9', allOk,
    rows.join('；'),
    '洞口落在陡坡或水里：挪岩窟坐标，或在 flat_site 里给洞口加一块 12×8 m 平台。');
}

// ------------------------------------------------------------- corridor ---
{
  const ids = new Set(CORRIDORS.map((c) => c.id));
  const orphan = CAVES.filter((c) => c.corridor && !ids.has(c.corridor));
  check('14', '（附加）每个巢都绑到存在的走廊', orphan.length === 0,
    orphan.length ? `孤儿巢: ${orphan.map((c) => `${c.id}→${c.corridor}`).join(', ')}` : '全部绑定',
    'CAVES[].corridor 指向了 CORRIDORS 里不存在的 id。');
}

// --------------------------------------------------------------- output ---
const failed = results.filter((r) => !r.pass);
console.log('');
console.log(`verify_island: ${results.length - failed.length} pass / ${failed.length} fail`);
writeFileSync(OUT_JSON, JSON.stringify({
  generatedAt: new Date().toISOString(),
  heightmap: { res, simRes, worldSize, texel },
  results,
}, null, 2));
console.log(`wrote ${OUT_JSON}`);
process.exit(failed.length ? 1 : 0);
