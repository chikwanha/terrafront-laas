/**
 * How far does a rock's collider stick out of the rock you can see?
 *
 * The renderer scatters rocks on the GPU; the bake (tools/bake-obstacles.mjs)
 * replays those instances into a collision table. This probe joins the two:
 * read the instance buffers, take each rock's VISIBLE size from the pool's
 * per-variant bounds, and compare it with the collider the bake derived from
 * the same instance. A collider that is taller than the mesh is invisible
 * cover — rounds stop in the air over a low stone.
 *
 * Usage: node tools/probe-rock-collider.mjs   (server on 8791 must be up)
 */
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

/** Must mirror tools/bake-obstacles.mjs — if these drift the probe lies. */
const ROCK_EXTRAS = new Set([18, 19]);
const ROCK_STONES = new Set([20]);
const PLAY_HALF = 572;
const OUTER_MARGIN = 60;

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: ['--no-sandbox', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 600 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });

  const data = await page.evaluate(async (cfg) => {
    const dbg = window.__laasDbg;
    const renderer = dbg.engine.renderer;
    const scatter = dbg.forests.scatter;
    const lib = dbg.forests.lib;

    const readLayer = async (layer) => {
      const readA = async (node) => new Float32Array(await renderer.getArrayBufferAsync(node.value));
      const [A, B] = await Promise.all([readA(layer.bufA), readA(layer.bufB)]);
      return { A, B, count: layer.count };
    };

    // per-(class,variant) mesh bounds, straight off the pools
    const dims = {};
    for (const p of lib.pools) {
      dims[`${p.cls}:${p.variant}`] = { h: p.height, r: p.radius };
    }

    const [extras, stones] = await Promise.all([readLayer(scatter.extras), readLayer(scatter.stones)]);
    const rows = [];
    const limit = cfg.limit;
    const add = (layer, allowed) => {
      for (let i = 0; i < layer.count; i++) {
        const idF = layer.B[i * 4 + 3];
        const cls = Math.floor(idF / 8);
        if (!allowed.includes(cls)) continue;
        const x = layer.A[i * 4];
        const y = layer.A[i * 4 + 1];
        const z = layer.A[i * 4 + 2];
        if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
        rows.push([x, y, z, layer.A[i * 4 + 3], cls, idF - cls * 8]);
      }
    };
    add(extras, cfg.extras);
    add(stones, cfg.stones);
    return { dims, clsHeight: lib.clsHeight, clsRadius: lib.clsRadius, rows };
  }, {
    extras: [...ROCK_EXTRAS], stones: [...ROCK_STONES], limit: PLAY_HALF + OUTER_MARGIN,
  });

  // ---- the table the server actually collides against ---------------------
  const buf = readFileSync('public/terrain/laas-obstacles.bin');
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const dv = new DataView(ab);
  const count = dv.getUint32(12, true);
  if (dv.getUint32(8, true) !== 2) throw new Error('table is not v2 — re-run tools/bake-obstacles.mjs');
  const f = new Float32Array(ab, 32, count * 9);
  const byKey = new Map();
  for (let i = 0; i < count; i++) {
    const o = i * 9;
    if (f[o + 6] !== 2) continue; // 2 = rock
    byKey.set(`${f[o].toFixed(2)},${f[o + 2].toFixed(2)}`, {
      rx: f[o + 3], cy: f[o + 4], ry: f[o + 5], wr: f[o + 7], gy: f[o + 1],
    });
  }

  const stats = [];
  let unmatched = 0;
  for (const [x, y, z, scale, cls, variant] of data.rows) {
    const rec = byKey.get(`${x.toFixed(2)},${z.toFixed(2)}`);
    if (!rec) { unmatched++; continue; }
    const dim = data.dims[`${cls}:${variant}`];
    if (!dim) continue;
    // What the bake stores now: an ellipsoid whose top is the mesh top.
    const topCollider = rec.cy + rec.ry;
    // The rock you can see: instance origin (already sunk) + variant height.
    const topVisible = y + dim.h * scale;
    stats.push({ topVisible, topCollider, rx: rec.rx, h: dim.h * scale, scale });
  }

  const over = (key) => {
    const v = stats.map((s) => s[key] - s.topVisible);
    v.sort((a, b) => a - b);
    const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
    return {
      mean: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2),
      p50: +q(0.5).toFixed(2), p90: +q(0.9).toFixed(2), max: +q(1).toFixed(2),
      over25: +(v.filter((d) => d > 0.25).length / v.length * 100).toFixed(0),
      over50: +(v.filter((d) => d > 0.5).length / v.length * 100).toFixed(0),
    };
  };

  console.log(`matched ${stats.length} of ${data.rows.length} rock instances (${unmatched} unmatched by xz)`);
  console.log(`records in table: ${count}`);
  console.log(`\ncollider top - visible top (m):`);
  console.log(' ', JSON.stringify(over('topCollider')));
  const hs = stats.map((s) => s.h).sort((a, b) => a - b);
  console.log(`\nrock heights: p10 ${hs[Math.floor(hs.length * 0.1)].toFixed(2)}  p50 ${hs[Math.floor(hs.length * 0.5)].toFixed(2)}  p90 ${hs[Math.floor(hs.length * 0.9)].toFixed(2)} m`);
} finally {
  await browser.close();
}
