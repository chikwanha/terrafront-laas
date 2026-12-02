/**
 * ToD stage cost + step-jump forensics.
 *
 *   node tools/probe-tod-cost.mjs
 *
 * 1) Repetition cost: call one stage N times back-to-back (queue serialises,
 *    so elapsed/N is the real per-call GPU+CPU cost).
 * 2) Step-jump check: sample sun.position.y every animation frame for 4 s and
 *    report how many DISTINCT positions the sun took — a value close to
 *    "rebakes only" means the sun is teleporting in 0.5 s steps instead of
 *    moving continuously (that reads as stutter even at 60 fps).
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const N = 20;

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(180000);

await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });

console.log('[sun step-jump]');
const jump = await page.evaluate(async () => {
  const dbg = window.__laasDbg;
  const sun = dbg?.sunSky?.sun;
  const samples = [];
  await new Promise((resolve) => {
    let n = 0;
    const loop = () => {
      samples.push({
        t: performance.now(),
        y: sun ? +sun.position.y.toFixed(3) : 0,
        i: sun ? +sun.intensity.toFixed(4) : 0,
      });
      if (++n < 240) requestAnimationFrame(loop); else resolve();
    };
    requestAnimationFrame(loop);
  });
  const dy = [];
  for (let i = 1; i < samples.length; i++) dy.push(Math.abs(samples[i].y - samples[i - 1].y));
  const changed = dy.filter((v) => v > 1e-4).length;
  const di = [];
  for (let i = 1; i < samples.length; i++) di.push(Math.abs(samples[i].i - samples[i - 1].i));
  const changedI = di.filter((v) => v > 1e-5).length;
  const span = (samples[samples.length - 1].t - samples[0].t) / 1000;
  return {
    frames: samples.length,
    seconds: +span.toFixed(2),
    sunYChanges: changed,
    sunIntensityChanges: changedI,
    maxStepY: +Math.max(...dy).toFixed(3),
    // distinct truncated positions = how many unique "poses" the sun held
    distinctY: new Set(samples.map((s) => s.y)).size,
    tod: +dbg.sunSky.timeOfDay.toFixed(3),
  };
});
console.log(JSON.stringify(jump));

console.log('[stage repetition cost]');
const cost = await page.evaluate(async (reps) => {
  const dbg = window.__laasDbg;
  const renderer = dbg.engine.renderer;
  const atmos = dbg.sunSky.atmosphere;
  const clouds = dbg.clouds;
  const device = renderer?.backend?.device ?? null;
  const gpuWait = async () => { try { await device?.queue?.onSubmittedWorkDone?.(); } catch { /* */ } };
  const bench = async (fn, n) => {
    await gpuWait();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) await fn(i);
    await gpuWait();
    return +((performance.now() - t0) / n).toFixed(2);
  };
  const Vec3 = atmos.sunDir.value.constructor;
  const base = atmos.sunDir.value.clone();
  const out = {};
  out.setSunMs = await bench(async (i) => {
    const v = base.clone();
    v.x += 0.002 * (i % 10); v.normalize();
    await atmos.setSun(v);
  }, reps);
  await atmos.setSun(base);
  out.cloudShadowMs = await bench(() => clouds.refreshShadow(renderer), Math.min(6, reps));
  out.iblMs = await bench(async () => {
    const s = dbg.sunSky;
    // @ts-ignore private
    await s.refreshIBL?.();
  }, Math.min(4, reps)).catch?.(() => 'n/a');
  out.fullToDMs = await bench(async (i) => {
    // @ts-ignore
    await window.__laas.setTimeOfDay(6 + (i % 12) * 0.5);
  }, Math.min(6, reps));
  return out;
}, N);
console.log(JSON.stringify(cost));
console.log('[errors]', JSON.stringify(errors.slice(0, 5)));
await browser.close();
