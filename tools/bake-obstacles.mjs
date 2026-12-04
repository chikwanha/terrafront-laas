/**
 * Bake the LAAS scatter instances into a collision table both ends can load.
 *
 * The renderer scatters vegetation on the GPU and never sends instance data to
 * the CPU, so `shared/obstacles.js` has nothing to replay. This script opens a
 * real GPU page, reads the four instance buffers back once, keeps the shapes
 * that can actually block a body or a round, and writes:
 *
 *   public/terrain/laas-obstacles.bin
 *
 * Record layout v2 (9 f32 = 36 B), see src/shared/obstacles.js:
 *   x, y0, z, a, b, c, kind, extra, reserved
 *   kind 1 = trunk: base (x,y0,z) radius a -> top (x, b, z) radius c
 *   kind 2 = rock : a = horizontal semi-axis (rx), b = centre Y, c = vertical
 *            semi-axis (ry), extra = body push-out radius. The ellipsoid's top
 *            (b + c) is the mesh's own top — see shared/rockCollider.js.
 *
 * P329: the rock rows used to be a sphere fitted to the CLASS bounds, which is
 * both too big (the instance may be a smaller variant) and wrong in shape (a
 * squat blob is not a ball). Rounds stopped above the stone you could see.
 *
 * Usage: node tools/bake-obstacles.mjs   (BASE_URL defaults to the game server)
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { rockCollider, rockWalkRadius } from '../src/shared/rockCollider.js';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = resolve('public/terrain/laas-obstacles.bin');

/** Species → trunk base radius as a fraction of tree height (Species.ts). */
const TRUNK_RADIUS_K = [0.017, 0.021, 0.024, 0.015, 0.045, 0.022];
/** Trunk radius at the top of the capsule, as a fraction of the base radius. */
const TRUNK_TOP_K = 0.18;
/** Gameplay is confined to the central ±WORLD_HALF of the 4096 m world
 *  (shared/terrain.js clampToWorld). Obstacles further out can never be
 *  touched, so the bake drops them instead of shipping 125 k records the
 *  server would have to index and hold: the 1144 m square is ~8% of the area.
 *  The margin keeps trees just outside the wall in the table, so a body pressed
 *  against the clamp still collides with what it visibly stands next to. */
const PLAY_HALF = 572;
const OUTER_MARGIN = 60;

/** Rocks worth colliding with: Boulder 18, Slab 19, StoneL 20. StoneM/S are
 *  pebbles (ankle height at most) and branches lie flat. */
const ROCK_EXTRAS = new Set([18, 19]);
const ROCK_STONES = new Set([20]);

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });

  // The page only ships RAW instance rows (position, scale, idF) plus the
  // per-variant mesh bounds; the collider math happens here in Node, through
  // shared/rockCollider.js, so one script can verify what another baked.
  const payload = await page.evaluate(async (cfg) => {
    const dbg = window.__laasDbg;
    const forests = dbg.forests;
    const renderer = dbg.engine.renderer;
    const scatter = forests.scatter;
    const lib = forests.lib;

    const readLayer = async (layer) => {
      const readA = async (node) => new Float32Array(await renderer.getArrayBufferAsync(node.value));
      const [A, B] = await Promise.all([readA(layer.bufA), readA(layer.bufB)]);
      return { A, B, count: layer.count };
    };

    // per-(class,variant) mesh bounds, straight off the pools
    const dims = {};
    for (const p of lib.pools) dims[`${p.cls}:${p.variant}`] = [p.height, p.radius];

    const [trees, extras, stones] = await Promise.all([
      readLayer(scatter.trees),
      readLayer(scatter.extras),
      readLayer(scatter.stones),
    ]);

    const inPlay = (x, z) => Math.abs(x) <= cfg.limit && Math.abs(z) <= cfg.limit;
    const trunk = [];
    const rock = [];
    let dropped = 0;

    // ---- trunks ----------------------------------------------------------
    for (let i = 0; i < trees.count; i++) {
      const x = trees.A[i * 4];
      const y = trees.A[i * 4 + 1];
      const z = trees.A[i * 4 + 2];
      const scale = trees.A[i * 4 + 3];
      const cls = Math.floor(trees.B[i * 4 + 3] / 8);
      const k = cfg.trunkK[cls];
      if (!k) continue;
      if (!inPlay(x, z)) { dropped++; continue; }
      const h = lib.clsHeight[cls] * scale;
      const r0 = k * h;
      if (h < 1.2 || r0 < 0.04) continue;
      trunk.push([x, y, z, r0, y + h, r0 * cfg.trunkTopK]);
    }

    // ---- rocks -----------------------------------------------------------
    const addRock = (layer, i, allowed) => {
      const idF = layer.B[i * 4 + 3];
      const cls = Math.floor(idF / 8);
      const variant = Math.round(idF) - cls * 8;
      if (!allowed.includes(cls)) return;
      const x = layer.A[i * 4];
      const y = layer.A[i * 4 + 1];
      const z = layer.A[i * 4 + 2];
      const scale = layer.A[i * 4 + 3];
      if (!inPlay(x, z)) { dropped++; return; }
      // The instance's OWN variant bounds — the old bake used the class
      // maximum, which is the largest of the four variants in the pool.
      const dim = dims[`${cls}:${variant}`];
      if (!dim) return;
      rock.push([x, y, z, scale, dim[0], dim[1], lib.clsHeight[cls], lib.clsRadius[cls]]);
    };
    for (let i = 0; i < extras.count; i++) addRock(extras, i, cfg.rockExtras);
    for (let i = 0; i < stones.count; i++) addRock(stones, i, cfg.rockStones);

    return { trunk, rock, dropped };
  }, {
    trunkK: TRUNK_RADIUS_K,
    trunkTopK: TRUNK_TOP_K,
    limit: PLAY_HALF + OUTER_MARGIN,
    rockExtras: [...ROCK_EXTRAS],
    rockStones: [...ROCK_STONES],
  });

  // ---- pack ----------------------------------------------------------------
  const rows = [];
  const rockH = [];
  const rockRx = [];
  for (const [x, y, z, r0, top, rTop] of payload.trunk) {
    rows.push(x, y, z, r0, top, rTop, 1, 0, 0);
  }
  for (const [x, y, z, scale, h, r, clsH, clsR] of payload.rock) {
    const { rx, ry, cy } = rockCollider(y, scale, h, r);
    if (ry < 0.12) continue; // pebble-sized: no round was ever stopped by it
    const wr = rockWalkRadius(scale, clsH, clsR);
    rows.push(x, y, z, rx, cy, ry, 2, wr, 0);
    rockH.push(+(ry * 2).toFixed(2));
    rockRx.push(+rx.toFixed(2));
  }

  const count = rows.length / 9;
  const buf = new ArrayBuffer(32 + count * 36);
  const dv = new DataView(buf);
  const magic = 'LAASOB01';
  for (let i = 0; i < magic.length; i++) dv.setUint8(i, magic.charCodeAt(i));
  dv.setUint32(8, 2, true); // version 2: rocks are ellipsoids (rx, cy, ry, walk)
  dv.setUint32(12, count, true);
  dv.setUint32(16, 0, true);
  new Float32Array(buf, 32, count * 9).set(rows);
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, Buffer.from(buf));

  const mean = (a) => (a.length ? +(a.reduce((s, v) => s + v, 0) / a.length).toFixed(2) : 0);
  const range = (a) => (a.length ? [Math.min(...a), Math.max(...a)] : [0, 0]);
  console.log(JSON.stringify({
    out: OUT,
    bytes: buf.byteLength,
    records: count,
    trunks: payload.trunk.length,
    rocks: rockH.length,
    droppedOutsidePlayArea: payload.dropped,
    rockHeight: { mean: mean(rockH), range: range(rockH) },
    rockHalfWidth: { mean: mean(rockRx), range: range(rockRx) },
  }, null, 2));
} finally {
  await browser.close();
}
