/**
 * Read back the GPU scatter instance buffers and summarise what a collision
 * bake would see: per-class counts and the real world-space size distribution.
 *
 * Instance layout (Scatter.ts): A = (x,y,z,scale), B = (yaw,leanX,leanZ,idF)
 * with idF = class*8 + variant.
 *
 * Usage: node tools/probe-obstacles.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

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

  const out = await page.evaluate(async () => {
    const dbg = window.__laasDbg;
    const forests = dbg.forests;
    const renderer = dbg.engine.renderer;
    const scatter = forests.scatter;
    const lib = forests.lib;

    const readLayer = async (layer) => {
      const readA = async (node) => {
        const attr = node.value;
        const ab = await renderer.getArrayBufferAsync(attr);
        return new Float32Array(ab);
      };
      const [A, B] = await Promise.all([readA(layer.bufA), readA(layer.bufB)]);
      return { A, B, count: layer.count, cap: layer.cap };
    };

    const stats = (layer, label) => {
      const byClass = {};
      const n = layer.count;
      for (let i = 0; i < n; i++) {
        const idF = layer.B[i * 4 + 3];
        const cls = Math.floor(idF / 8);
        const scale = layer.A[i * 4 + 3];
        const s = byClass[cls] ?? (byClass[cls] = { n: 0, min: 1e9, max: -1e9, sum: 0 });
        s.n++;
        if (scale < s.min) s.min = scale;
        if (scale > s.max) s.max = scale;
        s.sum += scale;
      }
      const rows = {};
      for (const [cls, s] of Object.entries(byClass)) {
        rows[cls] = {
          count: s.n,
          scaleMin: +s.min.toFixed(3),
          scaleMax: +s.max.toFixed(3),
          scaleMean: +(s.sum / s.n).toFixed(3),
        };
      }
      return { label, count: n, cap: layer.cap, byClass: rows };
    };

    const layers = {};
    const trees = await readLayer(scatter.trees);
    const under = await readLayer(scatter.understory);
    const extras = await readLayer(scatter.extras);
    const stones = await readLayer(scatter.stones);

    layers.trees = stats(trees, 'trees');
    layers.understory = stats(under, 'understory');
    layers.extras = stats(extras, 'extras');
    layers.stones = stats(stones, 'stones');

    return {
      layers,
      clsHeight: lib?.clsHeight ? Array.from(lib.clsHeight) : null,
      clsRadius: lib?.clsRadius ? Array.from(lib.clsRadius) : null,
      poolHeights: lib?.pools ? lib.pools.map((p) => ({ cls: p.cls, v: p.variant, h: +p.height.toFixed(2), r: +p.radius.toFixed(2) })) : null,
    };
  });

  console.log(JSON.stringify(out, null, 2));
} finally {
  await browser.close();
}
