/**
 * Isolate the COST OF A MOVING SUN, same pose, same lighting, only the clock
 * differs. This is the number the "sun changes feel laggy" report is about.
 *
 *   node tools/probe-tod-ab.mjs [stamp]
 *
 * A: speed 0 (sun parked)      — baseline frame cost
 * B: speed 6 (default day)     — sun advances 0.1 game-hour per second
 * C: speed 60 (fast-forward)   — worst case, 1 game-hour per second
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'ab';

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

await page.evaluate(async () => {
  // server packets must not fight the test: freeze the clock source, pin the
  // pose on open ground facing the massif at a fixed lighting angle
  window.__laas.onTimePacket = () => {};
  window.__laas.setPose?.({ p: [60, 96, 300], yaw: -0.78, pitch: -0.01 });
  await window.__laas.setTimeOfDay(10.2);
  await window.__laas.settle?.(30);
  window.__pf = { t: [] };
  const loop = (ts) => { window.__pf.t.push(ts); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
});

async function run(label, speed, ms = 7000) {
  await page.evaluate((s) => { window.__laasDbg.dayNight.speed = s; }, speed);
  await page.waitForTimeout(600);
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
      p99: +q(0.99).toFixed(1),
      max: +d[d.length - 1].toFixed(1),
      over1_5x: d.filter((x) => x > med * 1.5).length,
      frames: d.length,
      el: +window.__laasDbg.sunSky.elevationDeg.toFixed(2),
    };
  });
  console.log(`[${label} speed=${speed}]`, JSON.stringify(r));
  return r;
}

const A = await run('A parked', 0);
const B = await run('B default', 6);
const C = await run('C fast', 60);
console.log('[delta]', JSON.stringify({
  parkedFps: A.fps,
  defaultFps: B.fps,
  fastFps: C.fps,
  costOfMoving: +(A.p50 - B.p50).toFixed(1),
  costOfFast: +(A.p50 - C.p50).toFixed(1),
  stutterParked: A.over1_5x,
  stutterDefault: B.over1_5x,
  stutterFast: C.over1_5x,
}));
console.log('[errors]', JSON.stringify(errors.slice(0, 5)));
await page.screenshot({ path: `shots/tod_ab_${stamp}.png` });
await browser.close();
