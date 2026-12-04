/**
 * Sky hue sweep: is the sky WARM on the sun's side and cool on the anti-sun
 * side, the way a real twilight sky is az-imuthally split? A hemisphere light
 * has no azimuth, so this is the test that separates "a warm sky" from "a blue
 * sky with a warm light on it".
 *   node tools/probe-sky-hue.mjs [stamp]
 *
 * Prints, per yaw, the mean sRGB of the upper third of the frame and the
 * warm fraction (R clearly above B). Saves the frames for eyeballing.
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';
const HOUR = Number(process.env.HOUR ?? 18.45);

const profile = `${process.env.TEMP ?? 'C:/Windows/Temp'}/tf-twilight-profile`;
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
await page.evaluate(async (h) => {
  window.__laas.onTimePacket = () => {};
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = 207;
  // Player position is server-authoritative: setPose writes me.x/y/z and the
  // next snapshot puts it straight back on the ground. freezeTruth must come
  // FIRST, otherwise every "fly up to 300 m" pose silently stays at eye level
  // and the measured band is treetops, not sky.
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(h);
  await window.__laas.settle?.(40);
}, HOUR);

const sunAz = await page.evaluate(() => +window.__laasDbg.sunSky.azimuthDeg.toFixed(1));
console.log(`sun azimuth ${sunAz} deg`);
console.log('  yaw   meanRGB          warm%   L');

const N = 8;
for (let k = 0; k < N; k++) {
  const yaw = (k / N) * Math.PI * 2 - Math.PI;
  await page.evaluate(async ({ yaw, h }) => {
    // well above the canopy: anything lower puts treetops in the measured band
    // and the numbers stop being about sky.
    // P327 correction: `aimOf` is dir.y = -sin(pitch), i.e. POSITIVE pitch looks
    // DOWN — verified on the live camera (pitch -38 -> dirY +0.616). So this
    // pose has always been 54 deg DOWN from 300 m, not 55 deg up, and it now
    // clamps at MAX_DEPRESSION_RAD (38 deg). Read the numbers as "38 deg down".
    window.__laas.setPose?.({ p: [0, 300, 900], yaw, pitch: 0.95 });
    await window.__laas.setTimeOfDay(h);
    await window.__laas.settle?.(30);
  }, { yaw, h: HOUR });

  const buf = await page.screenshot({ type: 'png' });
  const { data, info } = await sharp(buf)
    .extract({ left: 200, top: 0, width: 880, height: 200 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  let r = 0, g = 0, b = 0, warm = 0;
  for (let i = 0; i < n; i++) {
    const R = data[i * info.channels], G = data[i * info.channels + 1], B = data[i * info.channels + 2];
    r += R; g += G; b += B;
    if (R > B + 12) warm++;
  }
  r /= n; g /= n; b /= n;
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const deg = Math.round((yaw * 180) / Math.PI);
  console.log(
    `  ${String(deg).padStart(4)}   (${r.toFixed(0).padStart(3)},${g.toFixed(0).padStart(3)},${b.toFixed(0).padStart(3)})   ` +
    `${(100 * warm / n).toFixed(1).padStart(5)}   ${L.toFixed(1)}`,
  );
  await sharp(buf).toFile(`shots/skyhue_${stamp}_yaw${String(deg).padStart(4, '0')}.png`);
}

console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
await context.close();
