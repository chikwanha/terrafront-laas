/**
 * Continuous dusk → night transition: does the hand-over from sun to moon
 * happen smoothly while the clock runs (no jump-cut, no frame spike)?
 *   node tools/probe-night-transition.mjs
 *
 * Drives the REAL predicted clock (no setTimeOfDay), samples the light rig
 * every 250 ms, and reports the largest single-sample step in light intensity
 * plus frame-time percentiles. A visible pop would show up as a >2x step in
 * moon/sun intensity between two consecutive samples.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 620 } });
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
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.__laas.setPose?.({ p: [0, 140, 900], yaw: -0.78, pitch: 0.06 });
  await window.__laas.settle?.(40);
});

const run = await page.evaluate(async () => {
  const dbg = window.__laasDbg;
  const dn = dbg.dayNight;
  dn.speed = 0;
  dn.dayOfYear = 172; // full moon: the hand-over matters most here
  await window.__laas.setTimeOfDay(17.0);
  await window.__laas.settle?.(40);

  // 17:00 → 01:00 at 30 game-min/s ≈ 16 s of wall clock
  dn.speed = 30;
  dn.totalHours = 17.0;
  dn.hours = 17.0;

  const samples = [];
  const frames = [];
  let last = performance.now();
  const t0 = last;
  while (performance.now() - t0 < 17000) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = performance.now();
    frames.push(now - last);
    last = now;
    const s = dbg.sunSky;
    samples.push({
      h: +s.timeOfDay.toFixed(2),
      sunI: +s.sun.intensity.toFixed(4),
      moon: s.lightIsMoon ? 1 : 0,
      sky: +s.skyLevel.toFixed(3),
      hemi: +s.hemi.intensity.toFixed(4),
    });
  }
  dn.speed = 0;

  // biggest relative step between consecutive samples of the key light
  let worstStep = 0;
  let worstAt = null;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].sunI;
    const b = samples[i].sunI;
    if (a > 0.02 && b > 0.02) {
      const rel = Math.abs(b - a) / Math.max(a, b);
      if (rel > worstStep) { worstStep = rel; worstAt = samples[i]; }
    }
  }
  frames.sort((a, b) => a - b);
  const q = (p) => +(frames[Math.floor(frames.length * p)] ?? 0).toFixed(1);
  // lightIsMoon flips exactly once?
  let flips = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i].moon !== samples[i - 1].moon) flips++;
  return {
    n: samples.length,
    worstStep: +worstStep.toFixed(3),
    worstAt,
    moonFlips: flips,
    p50: q(0.5), p95: q(0.95), max: q(0.999),
    curve: samples.filter((_, i) => i % 12 === 0),
  };
});

console.log(JSON.stringify({ ...run, curve: undefined }, null, 1));
console.log('[curve]');
for (const s of run.curve) console.log(' ', JSON.stringify(s));
console.log('[errors]', JSON.stringify(errors.slice(0, 5)));
await browser.close();
