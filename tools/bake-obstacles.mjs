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
 * Record layout (9 f32 = 36 B), see src/shared/obstacles.js:
 *   x, y0, z, r0, y1, r1, kind, reserved, reserved
 *   kind 1 = trunk: base (x,y0,z) radius r0 -> top (x,y1,z) radius r1
 *   kind 2 = rock : ground y0, sphere centre y1, visual radius r0, walk r1
 *
 * Usage: node tools/bake-obstacles.mjs
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = resolve('public/terrain/laas-obstacles.bin');

/** Species → trunk base radius as a fraction of tree height (Species.ts). */
const TRUNK_RADIUS_K = [0.017, 0.021, 0.024, 0.015, 0.045, 0.022];
/** Trunk radius at the top of the capsule, as a fraction of the base radius. */
const TRUNK_TOP_K = 0.18;
/** Rock collider sits inside the visible blob (metaball shells bulge past the
 *  bounding sphere's average radius). */
const ROCK_R_K = 0.78;
/** Walking radius as a fraction of the visual radius. */
const ROCK_WALK_K = 0.82;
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

    const [trees, extras, stones] = await Promise.all([
      readLayer(scatter.trees),
      readLayer(scatter.extras),
      readLayer(scatter.stones),
    ]);

    const rec = [];
    const stat = { trunk: 0, rock: 0, trunkR: [], rockR: [], dropped: 0 };
    const inPlay = (x, z) => Math.abs(x) <= cfg.limit && Math.abs(z) <= cfg.limit;

    // ---- trunks ----------------------------------------------------------
    for (let i = 0; i < trees.count; i++) {
      const x = trees.A[i * 4];
      const y = trees.A[i * 4 + 1];
      const z = trees.A[i * 4 + 2];
      const scale = trees.A[i * 4 + 3];
      const cls = Math.floor(trees.B[i * 4 + 3] / 8);
      const k = cfg.trunkK[cls];
      if (!k) continue;
      if (!inPlay(x, z)) { stat.dropped++; continue; }
      const h = lib.clsHeight[cls] * scale;
      const r0 = k * h;
      if (h < 1.2 || r0 < 0.04) continue;
      rec.push(x, y, z, r0, y + h, r0 * cfg.trunkTopK, 1, 0, 0);
      stat.trunk++;
      stat.trunkR.push(+r0.toFixed(3));
    }

    // ---- rocks -----------------------------------------------------------
    const addRock = (layer, i, allowed) => {
      const cls = Math.floor(layer.B[i * 4 + 3] / 8);
      if (!allowed.has(cls)) return;
      const x = layer.A[i * 4];
      const y = layer.A[i * 4 + 1];
      const z = layer.A[i * 4 + 2];
      const scale = layer.A[i * 4 + 3];
      if (!inPlay(x, z)) { stat.dropped++; return; }
      // A slab is wide but flat: its bounding sphere would become an invisible
      // balloon (r 3.7 m around a 1.1 m plate). Cap the base radius by the
      // pool's HEIGHT so a collider can never stand taller than the stone it
      // represents; boulders and StoneL are near-spherical so the cap is inert.
      const base = Math.min(lib.clsRadius[cls], lib.clsHeight[cls] * 0.9);
      const r = base * scale * cfg.rockRK;
      if (r < 0.2) return;
      const cy = y + r * 0.6; // ball sits in the visible body, base buried
      rec.push(x, y, z, r, cy, r * cfg.rockWalkK, 2, 0, 0);
      stat.rock++;
      stat.rockR.push(+r.toFixed(3));
    };
    for (let i = 0; i < extras.count; i++) addRock(extras, i, new Set(cfg.rockExtras));
    for (let i = 0; i < stones.count; i++) addRock(stones, i, new Set(cfg.rockStones));

    // ---- pack ------------------------------------------------------------
    const count = rec.length / 9;
    const buf = new ArrayBuffer(32 + count * 36);
    const dv = new DataView(buf);
    const magic = 'LAASOB01';
    for (let i = 0; i < magic.length; i++) dv.setUint8(i, magic.charCodeAt(i));
    dv.setUint32(8, 1, true);
    dv.setUint32(12, count, true);
    dv.setUint32(16, 0, true);
    const f = new Float32Array(buf, 32, count * 9);
    f.set(rec);

    // base64 in chunks (a single 6 MB spread would blow the call stack)
    const bytes = new Uint8Array(buf);
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }

    const sum = (a) => (a.length ? +(a.reduce((s, v) => s + v, 0) / a.length).toFixed(3) : 0);
    const range = (a) => (a.length ? [Math.min(...a), Math.max(...a)] : [0, 0]);
    return {
      b64: btoa(bin),
      count,
      bytes: bytes.length,
      trunk: stat.trunk,
      rock: stat.rock,
      dropped: stat.dropped,
      trunkR: { mean: sum(stat.trunkR), range: range(stat.trunkR) },
      rockR: { mean: sum(stat.rockR), range: range(stat.rockR) },
    };
  }, {
    trunkK: TRUNK_RADIUS_K,
    trunkTopK: TRUNK_TOP_K,
    rockRK: ROCK_R_K,
    limit: PLAY_HALF + OUTER_MARGIN,
    rockWalkK: ROCK_WALK_K,
    rockExtras: [...ROCK_EXTRAS],
    rockStones: [...ROCK_STONES],
  });

  const buf = Buffer.from(payload.b64, 'base64');
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, buf);

  console.log(JSON.stringify({
    out: OUT,
    bytes: payload.bytes,
    records: payload.count,
    trunks: payload.trunk,
    rocks: payload.rock,
    droppedOutsidePlayArea: payload.dropped,
    trunkRadius: payload.trunkR,
    rockRadius: payload.rockR,
  }, null, 2));
} finally {
  await browser.close();
}
