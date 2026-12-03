// P282: decompose the per-frame mesh submission count before batching anything.
// "830 draws" is a mix of three very different lists and they merge differently:
//   main view  — one per (pool, ring, part); geometry is unique per draw
//   casters    — the SAME geometry again, once per shadow cascade
//   prepass    — depth-only twins of alpha-tested parts
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(3000);

const out = await page.evaluate(() => {
  const f = window.__laasDbg.forests;
  const main = f.group.children.filter((c) => c.isMesh && !c.castShadow);
  const cast = f.group.children.filter((c) => c.isMesh && c.castShadow);
  const pre = f.prepassGroup.children.filter((c) => c.isMesh);

  // share-count: how many draws use the same geometry object
  const geoUse = new Map();
  for (const m of main) geoUse.set(m.geometry, (geoUse.get(m.geometry) ?? 0) + 1);
  const shared = [...geoUse.values()].filter((n) => n > 1).length;

  // casters per layer
  const byLayer = {};
  for (const m of cast) {
    const L = m.layers.mask;
    byLayer[L] = (byLayer[L] ?? 0) + 1;
  }

  // materials: distinct ones? batching needs shared material to be a single bind
  const mats = new Set(main.map((m) => m.material));

  return {
    totalMeshes: f.group.children.length,
    mainView: main.length,
    mainVisible: main.filter((m) => m.visible).length,
    casters: cast.length,
    castersVisible: cast.filter((m) => m.visible).length,
    castersByLayer: byLayer,
    prepassTwin: pre.length,
    uniqueMainGeometries: geoUse.size,
    geometriesUsedByMoreThanOneDraw: shared,
    uniqueMainMaterials: mats.size,
    pools: f.lib ? 0 : 0,
  };
});

console.log(JSON.stringify(out, null, 2));

// and the wall-clock effect of each list
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
const sample = async () => {
  const b = await cdp.send('Performance.getMetrics');
  const t0 = Date.now();
  const frames = await page.evaluate(() => new Promise((r) => {
    let n = 0; const s = performance.now();
    const tick = () => { n++; if (performance.now() - s < 3500) requestAnimationFrame(tick); else r(n); };
    requestAnimationFrame(tick);
  }));
  const a = await cdp.send('Performance.getMetrics');
  const g = (m, k) => m.metrics.find((x) => x.name === k)?.value ?? 0;
  const sec = (Date.now() - t0) / 1000;
  const fps = frames / sec;
  return { fps: +fps.toFixed(1), frameMs: +(1000 / fps).toFixed(1), cpuMs: +((((g(a, 'TaskDuration') - g(b, 'TaskDuration')) * 1000) / frames)).toFixed(2) };
};

console.log('base      ', JSON.stringify(await sample()));
await page.evaluate(() => { window.__laasDbg.forests.prepassGroup.visible = false; });
await page.waitForTimeout(1200);
console.log('no prepass', JSON.stringify(await sample()));
await page.evaluate(() => { window.__laasDbg.forests.prepassGroup.visible = true; window.__laasDbg.forests.setCasterCascades(0); });
await page.waitForTimeout(1200);
console.log('no casters', JSON.stringify(await sample()));
await page.evaluate(() => { window.__laasDbg.forests.setCasterCascades(4); });

await browser.close();
