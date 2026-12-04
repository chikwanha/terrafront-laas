/**
 * P313 visual/structural check for the vegetation material merge.
 *
 * Proves the merge happened and that nothing broke:
 *   - unique MeshStandardNodeMaterial count in the veg groups (was ~250, want
 *     a handful per species/ring)
 *   - every veg draw still has a `gbase` attribute on its geometry
 *   - console has no WebGPU validation errors
 *   - one fixed-pose screenshot for eyeballing
 *
 *   node tools/probe-vegshare-check.mjs [--shot name]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const args = process.argv.slice(2);
const shotIdx = args.indexOf('--shot');
const SHOT = shotIdx >= 0 ? args[shotIdx + 1] : null;

const profile = `${process.env.TEMP ?? 'C:/Windows/Temp'}/tf-twilight-profile`;
const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 960, height: 540 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = context.pages()[0] ?? await context.newPage();
const errs = [];
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error' || /validation|invalid|GPUValidation/i.test(t)) errs.push(t);
});
page.on('pageerror', (e) => errs.push(`[pageerror] ${e.message}`));
page.setDefaultTimeout(180000);

await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 240000, polling: 300 },
);
const play = await page.$('#play');
if (play) await play.click();
await page.waitForTimeout(2500);
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(11.5);
  await window.__laas.settle?.(40);
});
await page.waitForTimeout(1200);

const report = await page.evaluate(() => {
  const dbg = window.__laasDbg ?? {};
  const forests = dbg.forests;
  const root = forests?.group ?? forests?.root ?? null;
  const mats = new Map();
  const draws = [];
  const walk = (o) => {
    if (!o) return;
    const kids = o.children ?? [];
    for (const c of kids) {
      if (c.isMesh) {
        mats.set(c.material.uuid, c.material);
        const geo = c.geometry;
        draws.push({
          type: c.type,
          layer: c.layers.mask,
          gbase: geo?.attributes?.gbase?.count ?? 0,
          mat: c.material.uuid,
        });
      }
      walk(c);
    }
  };
  walk(root);
  let gbaseMissing = 0;
  for (const d of draws) if (d.gbase === 0) gbaseMissing++;
  return {
    meshes: draws.length,
    materials: mats.size,
    gbaseMissing,
    stats: typeof window.__laas?.stats === 'function'
      ? window.__laas.stats()
      : window.__laas?.stats,
  };
});

console.log(JSON.stringify(report, null, 2));
console.log(errs.length ? `ERRORS:\n${errs.join('\n')}` : 'no console/validation errors');

if (SHOT) {
  await page.screenshot({ path: `shots/${SHOT}.png` });
  console.log(`shot: shots/${SHOT}.png`);
}
await context.close();
