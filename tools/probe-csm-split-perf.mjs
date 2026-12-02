/**
 * Same-page frame-time A/B: near-heavy custom cascade splits (default) vs
 * three's practical split, at one fixed pose. Cross-page fps is useless here —
 * the spawn is server-random — so this flips csm.mode at runtime and reports
 * the stats the HUD already keeps.
 *
 *   node tools/probe-csm-split-perf.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=20,20', '--disable-background-timer-throttling'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.setDefaultTimeout(120000);
await page.goto(`${BASE}/?probe=1&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__laas?.ready === true, undefined,
  { timeout: 240000, polling: 300 });
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(60); });
await page.waitForTimeout(3000);

const measure = (mode) => page.evaluate(async (m) => {
  const csm = window.__laasDbg.shadowRig.csm;
  csm.mode = m;
  csm.updateFrustums();
  await new Promise((r) => setTimeout(r, 1200)); // let the caches refill
  const s = window.__laas.stats;
  const f0 = s.frame;
  const t0 = performance.now();
  const ms = [];
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    ms.push(s.frameMs);
  }
  ms.sort((a, b) => a - b);
  const dt = (performance.now() - t0) / 1000;
  return {
    fps: +((s.frame - f0) / dt).toFixed(1),
    p50: +ms[Math.floor(ms.length * 0.5)].toFixed(2),
    p95: +ms[Math.floor(ms.length * 0.95)].toFixed(2),
    spans: csm.lights.map((l) => +(l.shadow.camera.right - l.shadow.camera.left).toFixed(0)),
  };
}, mode);

const custom1 = await measure('custom');
const practical = await measure('practical');
const custom2 = await measure('custom');
console.log('[custom]', JSON.stringify(custom1));
console.log('[custom] again', JSON.stringify(custom2));
console.log('[practical]', JSON.stringify(practical));
await browser.close();
