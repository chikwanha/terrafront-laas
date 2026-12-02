/**
 * LIVE check — no hooks touched, exactly what a player gets: the room's
 * 0.5 s `t:time` packets correct a locally predicted clock. Samples the sun
 * every frame and reports whether it ever STEPS (a step = a jump larger than
 * a few frames' worth of motion).
 *
 *   node tools/probe-tod-live.mjs [stamp]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';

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
await page.evaluate(async () => { await window.__laas.settle?.(60); });

const r = await page.evaluate(async () => {
  const sky = window.__laasDbg.sunSky;
  const dn = window.__laasDbg.dayNight;
  const samples = [];
  await new Promise((resolve) => {
    let n = 0;
    const loop = (ts) => {
      samples.push({ t: ts, el: sky.elevationDeg, h: dn.hours });
      if (++n < 300) requestAnimationFrame(loop); else resolve();
    };
    requestAnimationFrame(loop);
  });
  const steps = [];
  for (let i = 1; i < samples.length; i++) {
    steps.push(Math.abs(samples[i].el - samples[i - 1].el));
  }
  const sorted = [...steps].sort((a, b) => b - a);
  const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
  const span = (samples[samples.length - 1].t - samples[0].t) / 1000;
  // a "step" is a single-frame jump > 8x the mean frame motion
  const jumps = steps.filter((v) => v > mean * 8).length;
  return {
    seconds: +span.toFixed(2),
    frames: samples.length,
    speed: dn.speed,
    auto: dn.auto,
    distinctEl: new Set(samples.map((s) => +s.el.toFixed(4))).size,
    meanStepDeg: +mean.toFixed(4),
    p99StepDeg: +sorted[Math.floor(sorted.length * 0.01)].toFixed(4),
    maxStepDeg: +sorted[0].toFixed(4),
    jumpCount: jumps,
    hoursAdvanced: +(samples[samples.length - 1].h - samples[0].h).toFixed(4),
    el: +samples[samples.length - 1].el.toFixed(2),
  };
});
console.log('[live]', JSON.stringify(r));
console.log('[errors]', JSON.stringify(errors.slice(0, 5)));
await browser.close();
