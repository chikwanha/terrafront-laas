/**
 * Bake the map editor's fixed props into a collision table.
 *
 * The editor writes `public/terrain/fixed-props.json` (kind + transform +
 * footprint). This script turns the blocking ones into the SAME record layout
 * `laas-obstacles.bin` uses, into a separate file the client appends after
 * installing the scattered table:
 *
 *   public/terrain/fixed-props-obstacles.bin
 *
 * Why a second file instead of appending to the big one: re-running
 * `bake-obstacles.mjs` costs a full browser boot (~60 s) and would silently
 * drop the props again. Two tables, unioned at load, means each bake is cheap
 * and idempotent — delete the JSON and the props are gone from collision too.
 *
 * Record layout v2 (9 f32 = 36 B), see src/shared/obstacles.js:
 *   x, y0, z, a, b, c, kind, extra, reserved
 *   kind 1 trunk : base (x,y0,z) radius a -> top (x,b,z) radius c
 *   kind 2 rock  : a = horizontal semi-axis, b = centre Y, c = vertical
 *                  semi-axis, extra = body push-out radius
 *
 * Usage: node tools/bake-props-obstacles.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PROP_CLS, TREE_CLS } from '../src/shared/fixedProps.js';

const SRC = resolve('public/terrain/fixed-props.json');
const OUT = resolve('public/terrain/fixed-props-obstacles.bin');
const DIST_OUT = resolve('dist/terrain/fixed-props-obstacles.bin');

const MAGIC = 'LAASOB01';
const HEADER_BYTES = 32;
const REC_FLOATS = 9;

/** Trunk radius as a fraction of height — `Species.ts` ratios (bake-obstacles). */
const TRUNK_RADIUS_K = {
  spruce: 0.017, pine: 0.021, beech: 0.024, birch: 0.015, karst: 0.045, snag: 0.022,
};
/** How much of the trunk the capsule covers (the crown stops a round higher). */
const TRUNK_TOP_K = 0.62;
const TRUNK_R0_K = 1;
const TRUNK_R1_K = 0.55;

/** Rocks: ellipsoid fitted to the mesh, with a walk-out radius. */
const ROCK_CLASSES = new Set([PROP_CLS.boulder, PROP_CLS.slab, PROP_CLS.stone]);

function loadProps() {
  try {
    const parsed = JSON.parse(readFileSync(SRC, 'utf8'));
    return Array.isArray(parsed?.props) ? parsed.props : [];
  } catch {
    return [];
  }
}

const props = loadProps();
const rec = [];

for (const p of props) {
  const cls = PROP_CLS[p.kind];
  const h = Number(p.h) || 0;
  const r = Number(p.r) || 0;
  if (!Number.isFinite(h) || h <= 0.2) continue;
  if (!Number.isFinite(p.y)) continue;

  if (TREE_CLS.has(cls)) {
    const k = TRUNK_RADIUS_K[p.kind] ?? 0.02;
    const r0 = Math.max(0.06, h * k * (TRUNK_R0_K));
    const r1 = Math.max(0.03, r0 * TRUNK_R1_K);
    rec.push([p.x, p.y, p.z, r0, p.y + h * TRUNK_TOP_K, r1, 1, 0, 0]);
  } else if (ROCK_CLASSES.has(cls)) {
    const rx = Math.max(0.2, r * 0.92);
    const ry = Math.max(0.15, h * 0.45);
    const cy = p.y + h * 0.42;
    rec.push([p.x, p.y, p.z, rx, cy, ry, 2, rx + 0.28, 0]);
  } else if (p.kind === 'cabin' || p.kind === 'longhouse') {
    // A cabin is a box; the table only knows capsules and ellipsoids. An
    // ellipsoid fitted to the footprint blocks the body at the walls and loses
    // the corners — acceptable for a blockout, listed in DEVIATIONS.md.
    const rx = Math.max(0.5, r * 0.8);
    const ry = Math.max(0.4, h * 0.5);
    rec.push([p.x, p.y, p.z, rx, p.y + h * 0.5, ry, 2, rx * 0.9, 0]);
  } else if (p.kind === 'fence') {
    // A run of posts: the post spacing is ~0.9 m, so four short capsules read
    // as a wall to a 0.35 m body without a new primitive type.
    const span = Math.max(1, r * 2);
    const n = Math.max(2, Math.round(span / 0.9));
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : i / (n - 1);
      const dx = -span * 0.5 + span * t;
      // yaw rotates the run around its own origin
      const x = p.x + dx * Math.cos(p.yaw);
      const z = p.z - dx * Math.sin(p.yaw);
      rec.push([x, p.y, z, 0.11, p.y + 1.0, 0.08, 1, 0, 0]);
    }
  }
}

const buf = Buffer.alloc(HEADER_BYTES + rec.length * REC_FLOATS * 4);
buf.write(MAGIC, 0, 'ascii');
buf.writeUInt32LE(2, 8);
buf.writeUInt32LE(rec.length, 12);
buf.writeUInt32LE(0, 16);
let o = HEADER_BYTES;
for (const row of rec) {
  for (let i = 0; i < REC_FLOATS; i++) {
    buf.writeFloatLE(row[i] ?? 0, o);
    o += 4;
  }
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, buf);
try {
  mkdirSync(dirname(DIST_OUT), { recursive: true });
  writeFileSync(DIST_OUT, buf);
} catch {
  // dist may not exist yet; `npm run build` will not copy this (it is not in
  // public/… at build time only if the bake ran first). Harmless: the client
  // treats a missing file as "no prop collision".
}

console.log(`[bake-props] ${props.length} props → ${rec.length} collision rows → ${OUT}`);
