/**
 * Island world preset — the data contract for `?world=island` (design v5).
 *
 * This file is the JS mirror of `tools/island_map.py`'s SITES / ROADS / CAVES /
 * FIELDS tables. The Python script is the REFERENCE IMPLEMENTATION of the
 * terrain function; this module is the gameplay-side contract (positions,
 * widths, gameplay multipliers) that the baker and the game both read.
 *
 * Coordinate system: x = east (m), z = north (m), village centre = (0, 0).
 * Elevations in the `flat` fields are RELATIVE TO SEA LEVEL (sea = 142 m).
 *
 * The baked heightfield itself lives in `public/terrain/island-heightmap.bin`
 * and is read through `heightmap.js` exactly like the LAAS world — nothing here
 * recomputes terrain on the CPU at runtime.
 */

/** Baked heightmap for this world (served from /terrain/, read by both sides). */
export const ISLAND_HEIGHTMAP = 'island-heightmap.bin';

/** World id, as passed in `?world=`. */
export const ISLAND_ID = 'island';

export const ISLAND = {
  id: ISLAND_ID,
  /** absolute sea level in metres — identical to LAAS's LAKE_LEVEL */
  seaLevel: 142,
  /** baked grid: 4096 m world, 2048² heights, 2048² water (2 m/texel) */
  worldSize: 4096,
  res: 2048,
  simRes: 2048,
  /** coastline: ellipse semi-axes + angular harmonics (same params as island_map.py) */
  shore: {
    a: 1800,
    b: 1600,
    harmonics: [[3, 0.040, 0.7], [5, 0.022, -1.1], [7, 0.014, 2.4], [13, 0.009, -0.4], [21, 0.006, 1.8]],
  },
  /** spawn / anchor points */
  spawn: { boat: [0, -600], village: [0, 0], gate: [4, -262] },
  /** placement budgets (Scatter caps are separate; see AGENT_BUILD_PLAN §1.4) */
  budget: { trees: 480000, understory: 1400000, stones: 1350000, grassLeaves: 1000000 },
};

/**
 * Settlement / facility terraces, flattened BEFORE the heightmap is written.
 *
 * `flat` is a LOWER BOUND on the terrace elevation (relative to sea level), not
 * a target: the actual target is `max(median(inner 55% region), flat)`. That is
 * why `temple` declares 5.5 but ends up at 176.6 (the hill is already high
 * enough) while `liuwan`'s 22.5 is the binding constraint.
 *
 * Order matters (AGENT_BUILD_PLAN §2.16): terrain → shore mask → river/lake/
 * stream carve → SITES flatten → quarry pit → road sampling → write heightmap.
 */
export const SITES = [
  { id: 'songxi',   name: '松溪村',     x: 0,    z: 0,    hw: 44,  hh: 38, rot: 0,  kind: 'village', flat: 5.5 },
  { id: 'liuwan',   name: '柳湾村',     x: 330,  z: 575,  hw: 42,  hh: 34, rot: -8, kind: 'ruin',    flat: 22.5 },
  { id: 'shitan',   name: '石塘村',     x: 600,  z: -170, hw: 36,  hh: 28, rot: 6,  kind: 'ruin',    flat: 5.5 },
  { id: 'windmill', name: '风车山',     x: -620, z: 720,  hw: 58,  hh: 48, rot: 0,  kind: 'hill',    flat: 5.0 },
  { id: 'grave',    name: '老墓园',     x: -720, z: -320, hw: 34,  hh: 28, rot: 0,  kind: 'ruin',    flat: 5.5 },
  { id: 'temple',   name: '林中神殿',   x: -820, z: -400, hw: 36,  hh: 30, rot: 0,  kind: 'ruin',    flat: 5.5 },
  { id: 'pier',     name: '南湾渔码头', x: 110,  z: -640, hw: 26,  hh: 34, rot: 0,  kind: 'pier',    flat: 5.5 },
  { id: 'airfield', name: '简易机场',   x: 740,  z: -450, hw: 262, hh: 30, rot: 6,  kind: 'strip',   flat: 6.0 },
];

/** The four windmills on Windmill Ridge: [x, z, scale]. */
export const MILLS = [
  [-652, 700, 0.9],
  [-598, 742, 0.75],
  [-586, 692, 0.6],
  [-646, 754, 0.35],
];

/** Estuary reefs / sea stacks: [x, z, radius, height above the bed]. */
export const REEFS = [
  [-262, -1700, 26.0, 2.4], [-148, -1738, 20.0, 1.8], [36, -1718, 24.0, 2.1],
  [330, -1692, 20.0, 1.8], [404, -1618, 16.0, 1.4], [-334, -1622, 20.0, 1.7],
  [112, -1792, 16.0, 1.4],
];

/**
 * Roads. NOT baked into the heightmap — rendered as ground-hugging strips
 * (2 m sampling + 5 cm lift) so that moving a road never re-bakes terrain.
 *
 * `speedMul` multiplies movement speed on the surface; `cover` is how much the
 * roadside vegetation conceals (0 = open road, 1 = fully hidden).
 */
export const ROADS = [
  { id: 'north', name: '北线·湖东公路', kind: 'main', halfWidth: 2.25, speedMul: 1.05, cover: 0.0,
    pts: [[0, 110], [255, 470], [330, 575], [330, 640], [250, 790], [0, 935], [0, 1030]] },
  { id: 'east', name: '东线·崖下公路', kind: 'main', halfWidth: 2.0, speedMul: 1.05, cover: 0.0,
    pts: [[24, 4], [163, 7], [229, 73], [470, 40], [560, -60], [600, -170], [700, -300], [740, -450], [700, -560], [400, -620], [110, -640]] },
  { id: 'south', name: '南线·河口路', kind: 'main', halfWidth: 2.0, speedMul: 1.05, cover: 0.0,
    pts: [[0, -40], [4, -150], [4, -262], [20, -380], [50, -520], [110, -640]] },
  { id: 'west', name: '西线·林场土路', kind: 'dirt', halfWidth: 1.75, speedMul: 0.97, cover: 0.45,
    pts: [[0, -6], [-340, -90], [-560, -50], [-740, -16], [-800, -160], [-842, -300], [-800, -430], [-700, -480], [-620, -560], [-443, -557], [-395, -605], [-401, -611], [-557, -605], [-557, -629]] },
  { id: 'lighthouse', name: '灯塔支线', kind: 'dirt', halfWidth: 1.5, speedMul: 0.95, cover: 0.35,
    pts: [[880, 44], [948, 30]] },
  { id: 'lakesw', name: '湖西林道', kind: 'trail', halfWidth: 1.1, speedMul: 0.92, cover: 0.8,
    pts: [[0, 110], [-140, 290], [-270, 430], [-352, 545], [-390, 600], [-420, 700], [-425, 790], [-420, 870], [-300, 925], [-150, 945], [0, 935]] },
  { id: 'millspur', name: '风车岭支线', kind: 'dirt', halfWidth: 1.5, speedMul: 0.95, cover: 0.35,
    pts: [[-420, 700], [-620, 720]] },
  { id: 'grave', name: '墓园小径', kind: 'path', halfWidth: 0.75, speedMul: 0.85, cover: 0.75,
    pts: [[-560, -50], [-640, -160], [-720, -320]] },
  { id: 'seacave', name: '海蚀洞小径', kind: 'path', halfWidth: 0.75, speedMul: 0.85, cover: 0.5,
    pts: [[948, 30], [1050, -60], [1150, -200]] },
  { id: 'karst', name: '溶洞小径', kind: 'path', halfWidth: 0.75, speedMul: 0.85, cover: 0.6,
    pts: [[330, 640], [331, 655], [283, 703], [277, 841], [289, 853], [289, 889], [301, 901]] },
  { id: 'shitan', name: '石塘村道', kind: 'dirt', halfWidth: 1.5, speedMul: 0.95, cover: 0.4,
    pts: [[560, -60], [600, -170]] },
];

/**
 * Karst caves (nests). The terrain is NOT dug out — a 2 m/texel heightmap cannot
 * carve an 8 m wide cave. Each cave is an independent inverted shell mesh +
 * box colliders + a skylight, laid against the hillside.
 *
 * Constraints (AGENT_BUILD_PLAN §2.14): single chamber, no branches, depth
 * ≤ 24 m, MUST have a skylight, and a 12 × 8 m apron (slope ≤ 10°) outside.
 * `dir` is the heading the mouth faces, in degrees.
 */
/**
 * Overflow creek (溢流溪), lake → village. Carved INTO the heightmap by
 * `tools/island_map.py`, unlike the roads.
 *
 * This used to live as two independent copies — one in island_map.py, one
 * hardcoded inside verify_island.mjs — and they drifted: re-routing the creek
 * in the baker left the checker measuring the old bed, so #8 reported an
 * identical 47.1° across two bakes. `island_map.py` still carries its own copy
 * (the baker is standalone Python); keep the two in sync and treat THIS one as
 * the source of truth for anything on the JS side.
 */
export const OVERFLOW_CREEK = [
  [30, 500], [-10, 410], [-50, 344], [-58, 272], [-46, 202], [-34, 132],
  [-38, 66], [-44, 10], [-46, -18], [-36, -40], [-26, -58], [-20, -76],
];

/** Mill pond (磨坊塘) — a widening of the overflow creek, not a separate basin. */
export const MILL_POND = { x: -34, z: 130, hw: 26, hh: 18 };

export const CAVES = [
  { id: 'seacave', name: '东崖海蚀洞', x: 1150, z: -200, depth: 16, dir: 250, w: 12, h: 8,
    nest: { ghoul: 8, bloater: 2 }, corridor: 'eastcliff' },
  { id: 'karst', name: '北岭溶洞', x: 300, z: 900, depth: 14, dir: 200, w: 14, h: 9,
    nest: { hound: 6, garg: 2 }, corridor: 'north' },
  { id: 'mine', name: '石塘矿硐', x: 700, z: -300, depth: 24, dir: 150, w: 10, h: 7,
    nest: { ghoul: 10, immortal: 1 }, corridor: 'eastline', mustClear: true },
  { id: 'rift', name: '西崖裂谷', x: -880, z: -470, depth: 12, dir: 20, w: 8, h: 6,
    nest: { hound: 8 }, corridor: 'westcliff' },
];

/**
 * Farmland — not set dressing: it changes movement speed and concealment.
 * `wet` on the paddy is mud moisture for the wet-mud decal, NOT a water
 * surface (design v5 §3.12: paddies have no water plane).
 */
export const FIELDS = [
  { id: 'paddy', name: '村南梯田', x: -110, z: -178, hw: 95, hh: 82, rot: -8,
    crop: 'rice', speedMul: 0.85, noiseMul: 1.2, wet: 0.15 },
  { id: 'dry', name: '神殿旱地', x: -690, z: -395, hw: 105, hh: 80, rot: 6,
    crop: 'corn', height: 1.8, cover: 0.6 },
  { id: 'cabbage', name: '柳湾菜地', x: 380, z: 560, hw: 28, hh: 20, rot: -8,
    crop: 'cabbage', cover: 0.25 },
];

/**
 * Horde corridors (v4 five → v5 eight). Each is a spline + width + pressure
 * weight for the director to route waves along. `nest` binds a corridor to a
 * cave: an uncleared nest multiplies that corridor's pressure by 1.25 and
 * trickles 6–10 mobs every 90 s; a cleared one drops to 0.75 and stays quiet
 * for 6 minutes.
 *
 * The two northern corridors MUST skirt the lake — the lake itself is not
 * walkable.
 */
export const CORRIDORS = [
  { id: 'north',     name: '北岭走廊', width: 26, weight: 1.0, nest: 'karst',
    spline: [[0, 1040], [250, 790], [330, 575], [150, 360], [0, 110], [0, 0]] },
  { id: 'northwest', name: '西北走廊', width: 22, weight: 0.7, nest: null,
    spline: [[-360, 665], [-620, 720], [-352, 545], [-140, 290], [0, 110], [0, 0]] },
  { id: 'westcliff', name: '西崖走廊', width: 22, weight: 0.8, nest: 'rift',
    spline: [[-880, -470], [-820, -400], [-842, -300], [-740, -16], [-340, -90], [0, 0]] },
  { id: 'southwest', name: '西南走廊', width: 26, weight: 1.0, nest: null,
    spline: [[-560, -630], [-420, -640], [-120, -640], [62, -616], [4, -262], [0, -40]] },
  { id: 'southbay',  name: '南湾走廊', width: 30, weight: 1.0, nest: null,
    spline: [[0, -1500], [62, -600], [20, -380], [4, -262], [0, -40]] },
  { id: 'eastcliff', name: '东崖走廊', width: 20, weight: 0.7, nest: 'seacave',
    spline: [[1150, -200], [960, 30], [700, -300], [470, 40], [24, 4]] },
  { id: 'eastline',  name: '东线走廊', width: 26, weight: 1.0, nest: 'mine',
    spline: [[840, -450], [700, -300], [600, -170], [560, -60], [24, 4]] },
  { id: 'coast',     name: '海岸走廊', width: 24, weight: 0.6, nest: null,
    spline: [[-1500, -980], [-1000, -800], [-560, -630], [-120, -640], [4, -262]] },
];

/** Points of interest: 7 mandatory + 7 optional + 4 caves = 18. */
export const POI = [
  { id: 'insert',     name: '南湾河口',   x: 0,     z: -600, kind: 'mandatory' },
  { id: 'village',    name: '松溪村',     x: 0,     z: 0,    kind: 'mandatory' },
  { id: 'gate',       name: '老闸口',     x: 4,     z: -262, kind: 'mandatory' },
  { id: 'lumber',     name: '西坡林场',   x: -740,  z: -16,  kind: 'mandatory' },
  { id: 'pier',       name: '南湾渔码头', x: 110,   z: -640, kind: 'mandatory' },
  { id: 'radio',      name: '北岭中继站', x: 0,     z: 1040, kind: 'mandatory' },
  { id: 'lighthouse', name: '东崖灯塔',   x: 960,   z: 30,   kind: 'optional' },
  { id: 'liuwan',     name: '柳湾村',     x: 330,   z: 575,  kind: 'optional' },
  { id: 'shitan',     name: '石塘村',     x: 600,   z: -170, kind: 'optional' },
  { id: 'windmill',   name: '风车山',     x: -620,  z: 720,  kind: 'optional' },
  { id: 'grave',      name: '老墓园',     x: -720,  z: -320, kind: 'optional' },
  { id: 'airfield',   name: '简易机场',   x: 740,   z: -450, kind: 'optional' },
  { id: 'temple',     name: '林中神殿',   x: -820,  z: -400, kind: 'optional' },
  { id: 'mangrove',   name: '红树林渡口', x: -560,  z: -630, kind: 'optional' },
  { id: 'seacave',    name: '东崖海蚀洞', x: 1150,  z: -200, kind: 'nest' },
  { id: 'karst',      name: '北岭溶洞',   x: 300,   z: 900,  kind: 'nest' },
  { id: 'mine',       name: '石塘矿硐',   x: 700,   z: -300, kind: 'nest' },
  { id: 'rift',       name: '西崖裂谷',   x: -880,  z: -470, kind: 'nest' },
];

/** Side points that are not counted as POIs. */
export const SIDE_POINTS = [
  { id: 'waterworks', name: '湖畔水厂',   x: 60,  z: 430 },
  { id: 'intake',     name: '湖心取水塔', x: -12, z: 600 },
];

// ---------------------------------------------------------------- geometry --

/**
 * Coastline test. Returns a value < 1 on land, > 1 in the sea, 1 on the shore.
 * Mirrors island_map.py's `s` (ellipse radius warped by angular harmonics), so
 * gameplay can ask "is this point in the sea" without touching the heightmap.
 */
export function islandShoreParam(x, z) {
  const theta = Math.atan2(z, x);
  const rEll = Math.hypot(x / ISLAND.shore.a, z / ISLAND.shore.b);
  let k = 1;
  for (const [n, amp, phase] of ISLAND.shore.harmonics) k += amp * Math.sin(n * theta + phase);
  return rEll * k;
}

/** Point on the nominal coastline at polar angle theta (x = a·r·cos, z = b·r·sin).
 *  Same harmonic sum as islandShoreParam, inverted: shore is rEll·k = 1. */
export function islandShorePoint(theta) {
  let k = 1;
  for (const [n, amp, phase] of ISLAND.shore.harmonics) k += amp * Math.sin(n * theta + phase);
  const r = 1 / k;
  return [ISLAND.shore.a * r * Math.cos(theta), ISLAND.shore.b * r * Math.sin(theta)];
}

/** True when (x,z) is inside the nominal coastline (land side). */
export function islandIsLand(x, z) {
  return islandShoreParam(x, z) < 1;
}

/** Catmull-Rom resample of a polyline to roughly `step` metres per segment. */
export function resampleSpline(pts, step = 2) {
  const p = [pts[0], ...pts, pts[pts.length - 1]];
  const out = [];
  for (let i = 1; i < p.length - 2; i++) {
    const [p0, p1, p2, p3] = [p[i - 1], p[i], p[i + 1], p[i + 2]];
    const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(1, Math.round(segLen / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Distance from (x,z) to a polyline, plus the normalised arc position 0..1. */
export function polylineDistance(x, z, pts) {
  let best = Infinity;
  let bestT = 0;
  let acc = 0;
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0];
    const az = pts[i][1];
    const bx = pts[i + 1][0] - ax;
    const bz = pts[i + 1][1] - az;
    const l2 = bx * bx + bz * bz;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * bx + (z - az) * bz) / l2)) : 0;
    const d = Math.hypot(x - (ax + bx * t), z - (az + bz * t));
    const seg = Math.sqrt(l2);
    if (d < best) {
      best = d;
      bestT = total > 0 ? (acc + t * seg) / total : 0;
    }
    acc += seg;
  }
  return { dist: best, t: bestT };
}

/** Look up a road / cave / site / POI by id. */
export function byId(list, id) {
  return list.find((e) => e.id === id) ?? null;
}

/** True when (x,z) lies inside a rotated rectangle (site / field footprint). */
export function insideRect(x, z, r) {
  const th = (r.rot * Math.PI) / 180;
  const dx = x - r.x;
  const dz = z - r.z;
  const u = dx * Math.cos(th) + dz * Math.sin(th);
  const v = -dx * Math.sin(th) + dz * Math.cos(th);
  return Math.abs(u) < r.hw && Math.abs(v) < r.hh;
}
