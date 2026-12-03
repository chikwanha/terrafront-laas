// P284: size the atlas prize BEFORE building it.
// The atlas refactor exists for one reason: 250 main-view draws carry 250 distinct
// MATERIALS. If per-material state (bind group, uniform buffer, pipeline lookup)
// is what those ~21 us/draw are spent on, collapsing the materials should move
// the CPU number a lot. Visuals go wrong (one material means one palette, one
// groupBase), but this is a timing probe, not a screenshot probe.
//
// Meshes are bucketed by their GEOMETRY SIGNATURE (attribute names + alphaTest),
// because a material only compiles against a matching attribute layout.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 120)));

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(3000);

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

console.log('base (250 materials)', JSON.stringify(await sample()));

const info = await page.evaluate(() => {
  const f = window.__laasDbg.forests;
  const main = f.group.children.filter((m) => m.isMesh && !m.castShadow);
  const sig = (m) => Object.keys(m.geometry.attributes).sort().join(',') + '|' + (m.geometry.index ? 'i' : 'n') + '|' + (m.material.alphaTest > 0 ? 'a' : 'o');
  const buckets = new Map();
  for (const m of main) {
    const k = sig(m);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(m);
  }
  let before = new Set(main.map((m) => m.material)).size;
  for (const [, list] of buckets) {
    const rep = list[0].material;
    for (const m of list) m.material = rep;
  }
  return {
    signatures: [...buckets.entries()].map(([k, v]) => `${v.length}x ${k}`),
    materialsBefore: before,
    materialsAfter: new Set(main.map((m) => m.material)).size,
  };
});
console.log('buckets:', JSON.stringify(info.signatures, null, 1));
console.log(`materials ${info.materialsBefore} -> ${info.materialsAfter}`);

await page.waitForTimeout(2000);
console.log('shared materials   ', JSON.stringify(await sample()));
console.log('shared again       ', JSON.stringify(await sample()));

await browser.close();
