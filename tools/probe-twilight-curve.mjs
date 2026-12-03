/**
 * Twilight curve: what actually happens to the LIGHT between 16:30 and 20:30?
 *   node tools/probe-twilight-curve.mjs [stamp]
 *
 * Every value here is read off the live rig, not re-derived: the point is to
 * see where the sun beam dies vs. where the sky light dies, because a real dusk
 * keeps the second one for ~25 minutes after the first has gone.
 *
 * Reported per step:
 *   el        sun elevation (deg)
 *   sunI      directional light intensity (W/sr-ish, SUN_E units)
 *   hemi      hemisphere ambient intensity
 *   sky       SunSky.skyLevel (the exposure/GI gate)
 *   L         mean sRGB luminance of the frame centre (HUD cropped out)
 *   warm      fraction of centre pixels that are warm (R clearly above B)
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';
const FROM = Number(process.env.FROM ?? 16.5);
const TO = Number(process.env.TO ?? 20.5);
const STEP_H = Number(process.env.STEP ?? 0.1);

const profile = `${process.env.TEMP ?? 'C:/Windows/Temp'}/tf-twilight-profile`;
// launchPersistentContext, not launch + --user-data-dir: sharing the user's
// running Chrome profile makes the new window attach to the existing browser
// and the launch dies with "Target page has been closed".
const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = context.pages()[0] ?? await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(180000);

await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 240000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => {
  // NO-OP fn, not null: a null hook lets the legacy path snap the clock back to
  // the server's hour on every packet.
  window.__laas.onTimePacket = () => {};
  // ground level, looking along the sun's side of the ridge so the horizon band
  // and the lit faces are both in frame
  window.__laas.setPose?.({ p: [0, 26, 900], yaw: -0.9, pitch: 0.02 });
  await window.__laas.settle?.(30);
});

const hours = [];
for (let h = FROM; h <= TO + 1e-6; h += STEP_H) hours.push(+h.toFixed(3));

const rows = [];
for (const h of hours) {
  await page.evaluate(async (hours) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = 207;
    await window.__laas.setTimeOfDay(hours);
    await window.__laas.settle?.(10);
  }, h);

  const m = await page.evaluate(() => {
    const s = window.__laasDbg.sunSky;
    return {
      el: +s.elevationDeg.toFixed(2),
      sunI: +s.sun.intensity.toFixed(5),
      hemi: +(s.hemi?.intensity ?? -1).toFixed(5),
      sky: +s.skyLevel.toFixed(4),
      moon: s.lightIsMoon,
    };
  });

  const buf = await page.screenshot({ type: 'png' });
  const { data, info } = await sharp(buf)
    .extract({ left: 340, top: 150, width: 600, height: 420 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0, warm = 0;
  const n = info.width * info.height;
  for (let i = 0; i < n; i++) {
    const r = data[i * info.channels];
    const g = data[i * info.channels + 1];
    const b = data[i * info.channels + 2];
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (r > b + 18 && r > 40) warm++;
  }
  rows.push({ h, ...m, L: +(sum / n).toFixed(1), warm: +(warm / n).toFixed(4) });
}

console.log('  hour   el     sunI      hemi     skyLevel  frameL  warm%  key');
for (const r of rows) {
  const key = r.moon ? 'moon' : '';
  console.log(
    `  ${r.h.toFixed(2)}  ${String(r.el).padStart(6)}  ${String(r.sunI).padStart(8)}  ` +
    `${String(r.hemi).padStart(8)}  ${String(r.sky).padStart(8)}  ${String(r.L).padStart(6)}  ` +
    `${(r.warm * 100).toFixed(1).padStart(5)}  ${key}`,
  );
}

// The two numbers that decide whether dusk reads as real: how long the beam
// outlives the horizon, and how much of the frame is still warm after it does.
const el0 = rows.find((r) => r.el < 0);
if (el0) {
  const after = rows.filter((r) => r.el <= el0.el && r.el > el0.el - 2);
  console.log(`\nbeam at horizon: sunI=${el0.sunI.toFixed(5)} sky=${el0.sky.toFixed(3)}`);
  for (const r of after) {
    console.log(`  el=${r.el}  sunI=${r.sunI.toFixed(5)}  sky=${r.sky.toFixed(3)}  L=${r.L}  warm=${(r.warm*100).toFixed(1)}%`);
  }
}
console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
console.log(`stamp: ${stamp}`);
await context.close();
