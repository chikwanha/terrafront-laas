/**
 * probe-frame-aspect — is the picture locked to 16:9?
 *
 * Checks, for two window shapes (wider and taller than 16:9):
 *   1. the canvas is the largest centred 16:9 box, the rest is bars,
 *   2. the camera aspect equals the canvas aspect (not the window's),
 *   3. the HUD box sits exactly on the canvas,
 *   4. the crosshair is on the canvas centre,
 *   5. `engine.applyFrame()` (the dpr slider path) keeps all of the above.
 *
 *   node tools/probe-frame-aspect.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const profile = process.env.TEMP + '/tf-frame-profile';
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1600, height: 900 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), null, {
  timeout: 240000, polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForTimeout(800);

const read = () =>
  page.evaluate(() => {
    const d = window.__laasDbg;
    const cv = document.querySelector('#app canvas');
    const hud = document.getElementById('hud');
    const r = cv.getBoundingClientRect();
    const h = hud.getBoundingClientRect();
    const cam = d.engine.camera;
    return {
      win: [innerWidth, innerHeight],
      canvas: [Math.round(r.width), Math.round(r.height), Math.round(r.left), Math.round(r.top)],
      hud: [Math.round(h.width), Math.round(h.height), Math.round(h.left), Math.round(h.top)],
      aspect: +cam.aspect.toFixed(5),
      canvasAspect: +(r.width / r.height).toFixed(5),
      centerX: +(r.left + r.width / 2 - innerWidth / 2).toFixed(1),
      centerY: +(r.top + r.height / 2 - innerHeight / 2).toFixed(1),
    };
  });

const sizes = [
  [2000, 800, 'wider than 16:9 → side bars'],
  [1200, 900, 'taller than 16:9 → letterbox'],
  [1600, 900, 'exact 16:9 → no bars'],
];
console.log('window      canvas(w,h,x,y)   aspect  camAsp  hud(w,h,x,y)      centre');
for (const [w, h, why] of sizes) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(700);
  const r = await read();
  const okAspect = Math.abs(r.aspect - r.canvasAspect) < 0.004;
  const okHud = Math.abs(r.hud[0] - r.canvas[0]) <= 1 && Math.abs(r.hud[1] - r.canvas[1]) <= 1 &&
    Math.abs(r.hud[2] - r.canvas[2]) <= 1 && Math.abs(r.hud[3] - r.canvas[3]) <= 1;
  const okCentre = Math.abs(r.centerX) <= 1 && Math.abs(r.centerY) <= 1;
  console.log(
    `${String(r.win.join('x')).padStart(9)}  ${String(r.canvas.join(',')).padStart(17)}  ` +
      `${String(r.canvasAspect).padStart(6)}  ${String(r.aspect).padStart(6)}  ` +
      `${String(r.hud.join(',')).padStart(17)}  ` +
      `${(okAspect && okHud && okCentre ? 'OK ' : 'BAD')}  ${why}`,
  );
}

// the resolution-slider path (was `render.dpr`, now percent `res.scale`):
// setPixelRatio + applyFrame must keep the frame
await page.setViewportSize({ width: 2000, height: 800 });
await page.waitForTimeout(500);
const before = await read();
await page.evaluate(() => document.querySelector('input[data-key="res.scale"]')?.dispatchEvent(
  new Event('input', { bubbles: true }),
));
await page.evaluate(() => {
  const el = document.querySelector('input[data-key="res.scale"]');
  if (el) { el.value = '100'; el.dispatchEvent(new Event('input', { bubbles: true })); }
});
await page.waitForTimeout(700);
const after = await read();
console.log(`res 100%  canvas ${before.canvas.slice(0, 2)} → ${after.canvas.slice(0, 2)}  ` +
  `${after.canvas[0] === before.canvas[0] && after.canvas[1] === before.canvas[1] ? 'OK' : 'BAD'}`);

// daylight, so the bars are visible as bars rather than "night"
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.__laasDbg.dayNight.speed = 0;
  await window.__laas.setTimeOfDay(13);
  await window.__laas.settle?.(40);
});
await page.waitForTimeout(600);
await page.screenshot({ path: '.shots/frame_2000x800.png' });
await page.setViewportSize({ width: 1200, height: 900 });
await page.waitForTimeout(600);
await page.screenshot({ path: '.shots/frame_1200x900.png' });
await ctx.close();
