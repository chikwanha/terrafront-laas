/**
 * Verify the sun now MOVES CONTINUOUSLY and the 0.5 s bake spikes are gone.
 *
 *   node tools/probe-tod-smooth.mjs [stamp]
 *
 * Prints:
 *  - sun elevation / direction sampled every frame for ~4 s: distinct values,
 *    largest single-frame step (a stepped clock shows few distinct values and
 *    big steps), and whether the clock is actually advancing.
 *  - frame-interval distribution over two 6 s windows.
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
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
page.setDefaultTimeout(120000);

await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });

// Park the sky in DAYLIGHT and freeze the server correction, so the numbers
// describe the lit case (a night sky has no sun shadows to measure).
await page.evaluate(async () => {
  window.__laas.onTimePacket = null;
  await window.__laas.setTimeOfDay(10.6);
  await window.__laas.settle?.(30);
});

await page.evaluate(() => {
  window.__pf = { t: [] };
  const loop = (ts) => { window.__pf.t.push(ts); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
});

const smooth = await page.evaluate(async () => {
  const dbg = window.__laasDbg;
  const sky = dbg.sunSky;
  const s = [];
  await new Promise((resolve) => {
    let n = 0;
    const loop = () => {
      s.push({
        t: performance.now(),
        h: sky.timeOfDay,
        el: +sky.elevationDeg.toFixed(4),
        dx: +sky.sunDirWorld.x.toFixed(5),
      });
      if (++n < 240) requestAnimationFrame(loop); else resolve();
    };
    requestAnimationFrame(loop);
  });
  const dy = [];
  for (let i = 1; i < s.length; i++) dy.push(Math.abs(s[i].el - s[i - 1].el));
  const dh = s[s.length - 1].h - s[0].h;
  return {
    frames: s.length,
    seconds: +((s[s.length - 1].t - s[0].t) / 1000).toFixed(2),
    hoursAdvanced: +dh.toFixed(4),
    distinctEl: new Set(s.map((v) => v.el)).size,
    maxElStepDeg: +Math.max(...dy).toFixed(4),
    meanElStepDeg: +(dy.reduce((a, b) => a + b, 0) / dy.length).toFixed(4),
    framesWithNoMotion: dy.filter((v) => v === 0).length,
    el: s[s.length - 1].el,
    hour: +s[s.length - 1].h.toFixed(3),
    speed: window.__laasDbg?.sunSky ? undefined : undefined,
  };
});
console.log('[smooth]', JSON.stringify(smooth));

async function win(label, ms) {
  await page.evaluate(() => { window.__pf.t = []; });
  await page.waitForTimeout(ms);
  const r = await page.evaluate(() => {
    const t = window.__pf.t;
    const d = [];
    for (let i = 1; i < t.length; i++) d.push(t[i] - t[i - 1]);
    d.sort((a, b) => a - b);
    const q = (p) => d[Math.min(d.length - 1, Math.floor(d.length * p))] ?? 0;
    const mean = d.reduce((a, b) => a + b, 0) / Math.max(1, d.length);
    const med = q(0.5);
    return {
      fps: +(1000 / mean).toFixed(1),
      p50: +q(0.5).toFixed(1),
      p95: +q(0.95).toFixed(1),
      max: +d[d.length - 1].toFixed(1),
      over1_5x: d.filter((x) => x > med * 1.5).length,
      over2x: d.filter((x) => x > med * 2).length,
    };
  });
  console.log(`[${label}]`, JSON.stringify(r));
  return r;
}

await win('frames-1', 6000);
await win('frames-2', 6000);

// panel slider round-trip: drag the clock 2 h and watch the sun ease over
const slider = await page.evaluate(async () => {
  const row = document.querySelector('#qa-panel [data-row="dn.hours"]');
  if (!row) return { ok: false };
  const input = row.querySelector('input');
  const sky = window.__laasDbg.sunSky;
  const before = { h: sky.timeOfDay, el: sky.elevationDeg };
  input.value = String((before.h + 2) % 24);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const trail = [];
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    trail.push(+sky.elevationDeg.toFixed(3));
  }
  return { ok: true, before, after: { h: sky.timeOfDay, el: sky.elevationDeg }, trail };
});
console.log('[slider]', JSON.stringify(slider).slice(0, 700));
console.log('[errors]', JSON.stringify(errors.slice(0, 6)));
await page.screenshot({ path: `shots/tod_smooth_${stamp}.png` });
await browser.close();
