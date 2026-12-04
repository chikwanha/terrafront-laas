/**
 * Night-light audit: is the world lit by the MOON, and is a moonless night
 * actually dark?
 *   node tools/probe-moon-night.mjs [stamp]
 *
 * One fixed ground pose, four states that isolate the claim:
 *   full-moon midnight  → moon up, terrain readable, faint blue sky
 *   new-moon midnight   → no moon: must be near-black, not "dim daylight"
 *   full-moon dusk      → handover frame: sun gone, moon still low
 *   noon                → regression: daylight must be untouched
 *
 * Mean frame luminance is measured from the PNG (sharp), so "dark" is a number,
 * not an opinion: the new-moon frame has to be an order of magnitude darker
 * than the full-moon frame, and both far darker than noon.
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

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
  // NOTE: must be a NO-OP FN, not null — a null hook makes the game fall back
  // to the legacy `setTimeOfDay(msg.h)` path, which snaps the clock back to the
  // server's hour on every 0.5 s packet and silently defeats the whole probe.
  window.__laas.onTimePacket = () => {};
  // open vista above the canopy: mountains, sky and the moon disc in frame
  window.__laas.setPose?.({ p: [0, 140, 900], yaw: -0.78, pitch: 0.06 });
  await window.__laas.settle?.(30);
});

/** day 172 = full moon, day 187 = new moon (29.53-day synodic cycle). */
const CASES = [
  ['default_night', 207, 22.0, null],
  ['noon_full', 172, 12.4, null],
  ['dusk_full', 172, 18.6, null],
  ['night_new', 187, 0.2, null],
  ['night_full', 172, 0.2, null],
  // P327 correction: positive pitch looks DOWN (`aimOf` is dir.y = -sin(pitch),
  // verified on the live camera), so the "look up" pitch here is really 71 deg
  // down and now clamps to 38 deg. The full moon culminates near 78 deg, which
  // is ABOVE the P326 ceiling (38 deg), so no legal pose can frame the disc any
  // more — this row photographs the ground. To see the disc again, either wait
  // for a low moon or raise MAX_ELEVATION_DEG.
  ['moon_disc', 172, 0.2, { yaw: 0, pitch: 1.25 }],
];

const rows = [];
for (const [name, day, hours, pose] of CASES) {
  await page.evaluate(async ({ day, hours, pose }) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = day;
    await window.__laas.setTimeOfDay(hours);
    if (pose) window.__laas.setPose?.({ p: [0, 140, 900], ...pose });
    await window.__laas.settle?.(80);
  }, { day, hours, pose });

  const info = await page.evaluate(() => {
    const s = window.__laasDbg.sunSky;
    return {
      sunEl: +s.elevationDeg.toFixed(1),
      sunI: +s.sun.intensity.toFixed(4),
      moonEl: +s.moonElevationDeg.toFixed(1),
      phase: +s.moonPhase.toFixed(3),
      illum: +s.moonIllum.toFixed(3),
      lightIsMoon: s.lightIsMoon,
      hemi: +String((s.hemi?.intensity ?? -1)).slice(0, 8),
      exposure: +(window.__laasDbg.engine.renderer.info.render.frame > 0 ? 0 : 0),
    };
  });

  const file = `shots/moon_${name}_${stamp}.png`;
  await page.screenshot({ path: file });
  // crop the HUD out (white text dominates a near-black frame)
  const ch = (await sharp(file).extract({ left: 300, top: 70, width: 680, height: 500 }).stats()).channels;
  const lum = (0.2126 * ch[0].mean + 0.7152 * ch[1].mean + 0.0722 * ch[2].mean) / 255;
  rows.push({ name, lum: +lum.toFixed(4), ...info });
  console.log(`[${name}]`, JSON.stringify(rows[rows.length - 1]));
}

console.log('[errors]', JSON.stringify(errors.slice(0, 6)));
await browser.close();
