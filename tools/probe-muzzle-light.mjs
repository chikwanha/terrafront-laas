// P300: how much light does one muzzle flash actually put on the ground?
// Fires a real burst (real mouse button — controls.fire is recomputed from
// input every frame, writing it does nothing) and samples every PointLight's
// intensity on every frame, reporting the gated peak.
//
//   HOUR=18.25 node tools/probe-muzzle-light.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:8791';
const HOUR = Number(process.env.HOUR ?? 18.25);
const LABEL = process.env.LABEL ?? 'sunset';
const profile = process.env.TEMP + '/tf-muzzle-profile';
fs.mkdirSync('shots', { recursive: true });

const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), undefined, {
  timeout: 240000,
  polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async ({ HOUR }) => {
  window.__laas.onTimePacket = () => {};
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = 207;
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(HOUR);
  await window.__laas.settle?.(60);
}, { HOUR });

await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));

const before = await page.evaluate(() => {
  const lights = [];
  window.__laasDbg.engine.scene.traverse((o) => {
    if (o.isPointLight) lights.push({ hex: '#' + o.color.getHexString(), i: +o.intensity.toFixed(2), d: o.distance });
  });
  return { lights, darkness: window.__laasDbg ? undefined : undefined };
});

// sample peak intensity across frames
await page.evaluate(() => {
  window.__peak = {};
  const s = window.__laasDbg.engine.scene;
  const tick = () => {
    s.traverse((o) => {
      if (!o.isPointLight) return;
      const k = '#' + o.color.getHexString();
      if (!(k in window.__peak) || o.intensity > window.__peak[k]) window.__peak[k] = o.intensity;
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

await page.mouse.move(640, 360);
await page.mouse.down();
await page.waitForTimeout(1200);
await page.mouse.up();
await page.waitForTimeout(120);

const peak = await page.evaluate(() => window.__peak);
console.log('lights before:', JSON.stringify(before.lights));
console.log('peak intensity while firing:', JSON.stringify(peak, (k, v) => (typeof v === 'number' ? +v.toFixed(1) : v)));

// force the measured peak on, so the screenshot shows the pool a player sees
const FORCE = Number(process.env.FORCE ?? 0);
const shot = await page.evaluate((FORCE) => {
  const s = window.__laasDbg.engine.scene;
  let lit = 0;
  s.traverse((o) => {
    if (!o.isPointLight) return;
    const peak = window.__peak['#' + o.color.getHexString()] ?? 0;
    if (peak > 2 || FORCE > 0) {
      o.intensity = FORCE > 0 ? FORCE : peak;
      lit++;
    }
  });
  return lit;
}, FORCE);
await page.waitForTimeout(250);
await page.screenshot({ path: `shots/muzzle_light_${LABEL}.png` });
console.log(`forced ${shot} light(s) to peak -> shots/muzzle_light_${LABEL}.png`);
await ctx.close();
