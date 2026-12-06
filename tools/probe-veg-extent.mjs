/**
 * P297b: how far does the vegetation actually reach?
 *
 * Reads the GPU scatter instance buffers back once (same path bake-obstacles
 * uses) and reports the tree/understory xz extent as a radial histogram, so
 * "playable terrain edge" is a measured number instead of a comment.
 *
 *   node tools/run-probe.mjs 180 node tools/probe-veg-extent.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: false,
  args: ['--no-sandbox', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 480 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });

  const out = await page.evaluate(async () => {
    const dbg = window.__laasDbg;
    const { scatter } = dbg.forests;
    const renderer = dbg.engine.renderer;
    const read = async (node) => new Float32Array(await renderer.getArrayBufferAsync(node.value));
    const [treeA] = await Promise.all([read(scatter.trees.bufA)]);
    const n = scatter.trees.count;

    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9, maxCheb = 0;
    const bins = new Array(11).fill(0); // 0-200,200-400,...2000-2200 m by radius
    for (let i = 0; i < n; i++) {
      const x = treeA[i * 4];
      const z = treeA[i * 4 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      const r = Math.hypot(x, z);
      const c = Math.max(Math.abs(x), Math.abs(z));
      if (c > maxCheb) maxCheb = c;
      const b = Math.min(10, Math.floor(r / 200));
      bins[b] += 1;
    }
    return {
      count: n,
      treesCap: dbg.engine.stats?.counters?.['veg.trees'] ?? null,
      bbox: { minX, maxX, minZ, maxZ },
      maxCheb,
      radialBins200m: bins,
    };
  });
  console.log(JSON.stringify(out, null, 2));
} finally {
  await browser.close();
}
