/**
 * Day/night visual + drag-cost check.
 *   node tools/probe-tod-drag.mjs [stamp]
 *
 * Shots: noon / golden hour / night from ONE fixed pose, so cloud and sun
 * response can be compared across the day.
 * Then: 90 clock edits at 60 Hz (a real slider drag) with frame intervals
 * captured — this is the interaction the user called "not smooth".
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);

await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });

// freeze server corrections + park the clock, pick a wide vista.
// Ground-clamped pose: a flying pose falls under walk physics and every shot
// would be framed from a different height.
await page.evaluate(async () => {
  window.__laas.onTimePacket = null;
  const g = window.__laas.groundProbe?.(60, 300) ?? { ground: 90, water: 0 };
  window.__laas.setPose?.({ p: [60, g.ground + 1.7, 300], yaw: -0.78, pitch: -0.22 });
  await window.__laas.settle?.(30);
});

for (const [name, h] of [['noon', 12.4], ['golden', 18.3], ['dusk', 19.5], ['night', 23.2]]) {
  await page.evaluate(async (hh) => {
    await window.__laas.setTimeOfDay(hh);
    // stop the predicted clock so the shot is deterministic
    const dn = window.__laasDbg?.sunSky;
    await window.__laas.settle?.(40);
    return dn?.elevationDeg;
  }, h);
  const info = await page.evaluate(() => ({
    el: +window.__laasDbg.sunSky.elevationDeg.toFixed(2),
    az: +window.__laasDbg.sunSky.azimuthDeg.toFixed(2),
    sunI: +window.__laasDbg.sunSky.sun.intensity.toFixed(3),
  }));
  await page.screenshot({ path: `shots/tod_${name}_${stamp}.png` });
  console.log(`[${name}]`, JSON.stringify(info));
}

// --- slider drag cost -------------------------------------------------------
await page.evaluate(async () => { await window.__laas.setTimeOfDay(9.0); await window.__laas.settle?.(20); });
const drag = await page.evaluate(async () => {
  window.__pf = { t: [] };
  const loop = (ts) => { window.__pf.t.push(ts); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  const before = window.__pf.t.length;
  const row = document.querySelector('#qa-panel [data-row="dn.hours"]');
  const input = row?.querySelector('input');
  let h = 9.0;
  const t0 = performance.now();
  for (let i = 0; i < 90; i++) {
    h = 9 + i * 0.055;
    if (row) {
      input.value = String(h);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await new Promise((r) => requestAnimationFrame(r));
  }
  const elapsed = (performance.now() - t0) / 1000;
  const t = window.__pf.t.slice();
  const d = [];
  for (let i = 1; i < t.length; i++) d.push(t[i] - t[i - 1]);
  d.sort((a, b) => a - b);
  const q = (p) => d[Math.min(d.length - 1, Math.floor(d.length * p))] ?? 0;
  const mean = d.reduce((a, b) => a + b, 0) / Math.max(1, d.length);
  return {
    dragSeconds: +elapsed.toFixed(2),
    fps: +(1000 / mean).toFixed(1),
    p50: +q(0.5).toFixed(1),
    p95: +q(0.95).toFixed(1),
    max: +d[d.length - 1].toFixed(1),
    frames: d.length,
    el: +window.__laasDbg.sunSky.elevationDeg.toFixed(2),
    h: +window.__laasDbg.sunSky.timeOfDay.toFixed(2),
  };
});
console.log('[drag]', JSON.stringify(drag));
console.log('[errors]', JSON.stringify(errors.slice(0, 6)));
await browser.close();
