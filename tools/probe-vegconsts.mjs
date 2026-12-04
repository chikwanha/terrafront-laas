/**
 * Dump the per-draw shading constants actually bound on every veg mesh, grouped
 * by material, so the P313b attribute plumbing can be checked against what the
 * pools asked for (rmoss/rtone = rock, wdim = deadwood, petc = flowers).
 *
 *   node tools/probe-vegconsts.mjs
 */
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
await page.waitForTimeout(2500);

const out = await page.evaluate(() => {
  const byMat = new Map();
  const walk = (o) => {
    for (const c of o.children ?? []) {
      if (c.isMesh) {
        const m = c.material;
        const key = m.uuid.slice(0, 6);
        const geo = c.geometry;
        const rec = byMat.get(key) ?? { meshes: 0, consts: new Set(), slots: new Set() };
        rec.meshes++;
        for (const name of Object.keys(geo.attributes)) {
          if (name === 'position' || name === 'normal' || name === 'uv' || name === 'vdata') continue;
          const a = geo.attributes[name];
          const v = Array.from(a.array.slice(0, a.itemSize)).map((x) => +x.toFixed(3));
          rec.consts.add(`${name}=${JSON.stringify(v)}`);
        }
        if (geo.getAttribute('gbase')) rec.slots.add(geo.getAttribute('gbase').array[0]);
        byMat.set(key, rec);
      }
      walk(c);
    }
  };
  walk(window.__laasDbg.forests.group);
  const rows = [];
  for (const [mat, rec] of byMat) {
    rows.push({
      mat,
      meshes: rec.meshes,
      consts: [...rec.consts].join(' '),
      slots: rec.slots.size,
    });
  }
  return rows;
});

console.log(`materials: ${out.length}`);
for (const r of out.sort((a, b) => b.meshes - a.meshes).slice(0, 25)) {
  console.log(`${r.mat}  meshes ${String(r.meshes).padStart(3)}  slots ${r.slots}  ${r.consts}`);
}
await browser.close();
