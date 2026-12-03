/**
 * probe-veg-hide-cost — what did exempting the extras/stones band from the
 * zero-count hide actually cost?
 *
 * Same session, same viewpoint, same orientation: measure frame time with the
 * extra 24-ish empty draws visible, then with them switched off again (the
 * pre-P301 behaviour), then back on. Nothing is reloaded, so the comparison
 * has no cross-load drift.
 *
 * Usage: node tools/probe-veg-hide-cost.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const profile = `${process.env.TEMP}/tf-twilight-profile`;

const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));

await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined,
  { timeout: 300000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.terrafront?.freezeTruth?.(true);
  const d = window.__laasDbg.dayNight;
  d.speed = 0;
  d.dayOfYear = 207;
  await window.__laas.setTimeOfDay(15.2);
  await window.__laas.settle?.(60);
});

// collect the extras/stones draw slots (group 82..145)
await page.evaluate(() => {
  const scene = window.__laasDbg.engine.scene;
  let veg = null;
  for (const c of scene.children) {
    if (!c.isGroup) continue;
    const v = c.children.filter((o) => o.isMesh && o.visible).length;
    if (!veg || v > (veg.__v ?? -1)) {
      veg = c;
      veg.__v = v;
    }
  }
  window.__veg = veg;
  window.__extras = veg.children.filter(
    (o) => o.isMesh && (o.userData?.vegGroup ?? -1) >= 82 && (o.userData?.vegGroup ?? -1) < 146,
  );
  window.__extrasState = window.__extras.map((m) => m.visible);
});

const measure = (label) =>
  page.evaluate(async (lab) => {
    const samples = [];
    let last = performance.now();
    await new Promise((resolve) => {
      const t0 = last;
      const step = () => {
        const now = performance.now();
        samples.push(now - last);
        last = now;
        if (now - t0 > 6000) return resolve(true);
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    samples.sort((a, b) => a - b);
    const mid = samples.slice(Math.floor(samples.length * 0.1), Math.ceil(samples.length * 0.9));
    const mean = mid.reduce((a, b) => a + b, 0) / mid.length;
    return {
      label: lab,
      frames: samples.length,
      mean: +mean.toFixed(2),
      p50: +samples[Math.floor(samples.length * 0.5)].toFixed(2),
      p95: +samples[Math.floor(samples.length * 0.95)].toFixed(2),
    };
  }, label);

const setExtras = (on) =>
  page.evaluate((vis) => {
    for (let i = 0; i < window.__extras.length; i++) window.__extras[i].visible = vis ? window.__extrasState[i] : false;
    return window.__extras.length;
  }, on);

const n = await page.evaluate(() => window.__extras.length);
const shown = await page.evaluate(() => window.__extras.filter((m) => m.visible).length);
const hiddenNow = n - shown;
console.log(`extras/stones draws: ${n}, visible right now: ${shown}, hidden: ${hiddenNow}`);

// A: as the game runs it (whatever the zero-count path decided)
const a = await measure('as-is');
// B: exempt them — every extras draw stays submitted even when empty. This is
// the incremental cost of "never blink a rock", not the cost of the band.
await page.evaluate(() => {
  for (const m of window.__extras) m.visible = true;
});
await page.evaluate(() => new Promise((r) => setTimeout(r, 600)));
const b = await measure('all forced on');
// C: the other extreme — whole band off, for scale
await page.evaluate(() => {
  for (const m of window.__extras) m.visible = false;
});
await page.evaluate(() => new Promise((r) => setTimeout(r, 600)));
const c = await measure('band off');
for (const m of [a, b, c]) void m;

for (const s of [a, b, c]) {
  console.log(
    `${s.label.padEnd(16)} frames ${String(s.frames).padStart(4)}  mean ${String(s.mean).padStart(6)} ms  p50 ${String(s.p50).padStart(6)}  p95 ${String(s.p95).padStart(6)}`,
  );
}
console.log(
  `\nexempt delta (B-A): ${(b.mean - a.mean).toFixed(2)} ms mean, ${(b.p95 - a.p95).toFixed(2)} ms p95` +
    `   |   whole band (C-A): ${(c.mean - a.mean).toFixed(2)} ms mean`,
);

await ctx.close();
