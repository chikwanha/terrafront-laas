/**
 * Star-field audit: does the night sky exist, does it rotate, and does it stay
 * out of the daylight?
 *   node tools/probe-stars.mjs [stamp]
 *
 * Six frames from one fixed upward pose:
 *   night_new_up          new-moon midnight, looking at the zenith
 *   night_new_up_nostars  identical frame with starGain=0 → the "is anything
 *                         actually being added?" baseline
 *   night_new_up_3h       same night, 3 h later → the field must have turned
 *                         ~45° in sidereal time (mean |diff| >> repeat noise)
 *   night_new_up_repeat   same instant again → noise floor for that diff
 *   dusk_up               sun just below the horizon → stars barely there
 *   noon_up               midday zenith → must be identical to starGain=0
 *
 * Numbers come from the PNGs (sharp): mean luminance and the fraction of
 * pixels above a star threshold, on a crop that excludes the HUD.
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

// vegetation off: the probe measures the SKY, and a canopy overhead would
// both block it and make the result depend on the random spawn point.
await page.goto(`${BASE}/?probe=1&ablate=veg,grass,particles`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });

await page.evaluate(() => {
  // NO-OP function, not null: a null hook falls back to the legacy time path
  // and the server drags the clock back every 0.5 s.
  window.__laas.onTimePacket = () => {};
});
const boot = await page.evaluate(() => {
  const a = window.__laasDbg.sunSky.atmosphere;
  return { starTex: !!a.starPano, gain: a.starGain?.value };
});

// crop below the HUD text and around the crosshair-free upper band
const CROP = { left: 340, top: 120, width: 600, height: 380 };

/** @returns {Promise<{lum:number, starPx:number, mean:number[]}>} */
async function stats(file) {
  const { data } = await sharp(file).extract(CROP).raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  let starPx = 0;
  const n = data.length / 3;
  for (let i = 0; i < data.length; i += 3) {
    const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    sum += l;
    if (l > 60) starPx++;
  }
  return {
    lum: +(sum / n / 255).toFixed(4),
    starPx,
    mean: [+(sum / n).toFixed(2)],
  };
}

async function diffMean(a, b) {
  const ra = await sharp(a).extract(CROP).raw().toBuffer();
  const rb = await sharp(b).extract(CROP).raw().toBuffer();
  let s = 0;
  for (let i = 0; i < ra.length; i++) s += Math.abs(ra[i] - rb[i]);
  return +(s / ra.length).toFixed(2);
}

// NEGATIVE pitch looks UP in this camera rig (positive points the boom down
// at the ground — the first version of this probe photographed the dirt).
// Stand on the ground (the server owns position — a high teleport is snapped
// back) and aim at the zenith. pitch −1.5 is up; +1.5 points at the dirt.
// P326: the game now clamps the upward view at 38° (MAX_ELEVATION_RAD), so a
// pitch this steep is unreachable in play — this probe keeps asking for −1.5
// and gets −0.663, i.e. it photographs the sky at the elevation a player can
// actually reach. Read its numbers as "38° up", not "zenith".
const POSE = { yaw: 0, pitch: -1.5 };

const CASES = [
  ['night_new_up', 187, 0.2, 1],
  ['night_new_up_nostars', 187, 0.2, 0],
  ['night_new_up_3h', 187, 3.2, 1],
  ['night_new_up_repeat', 187, 0.2, 1],
  ['dusk_up', 172, 18.9, 1],
  ['noon_up', 172, 12.4, 1],
  ['noon_up_nostars', 172, 12.4, 0],
];

const rows = [];
for (const [name, day, hours, gain] of CASES) {
  await page.evaluate(async ({ day, hours, gain, POSE }) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = day;
    dbg.sunSky.atmosphere.starGain.value = gain;
    await window.__laas.setTimeOfDay(hours);
    await window.__laas.settle?.(40);
    const me = window.terrafront.me;
    window.__laas.setPose?.({ p: [me.x, me.y, me.z], ...POSE });
    await window.__laas.settle?.(240);
  }, { day, hours, gain, POSE });

  const info = await page.evaluate(() => {
    const s = window.__laasDbg.sunSky;
    return {
      sunEl: +s.elevationDeg.toFixed(1),
      moonEl: +s.moonElevationDeg.toFixed(1),
      phase: +s.moonPhase.toFixed(3),
      lst: +window.__laasDbg.sunSky.atmosphere.starLstRad.value.toFixed(3),
    };
  });

  await page.waitForTimeout(400);
  const file = `shots/stars_${name}_${stamp}.png`;
  await page.screenshot({ path: file });
  const st = await stats(file);
  rows.push({ name, gain, ...info, ...st });
  console.log(`[${name}]`, JSON.stringify(rows[rows.length - 1]));
}

const night = rows.find((r) => r.name === 'night_new_up').lum;
const nightOff = rows.find((r) => r.name === 'night_new_up_nostars').lum;
const noon = rows.find((r) => r.name === 'noon_up').lum;
const noonOff = rows.find((r) => r.name === 'noon_up_nostars').lum;
console.log('[checks]', JSON.stringify({
  boot,
  starsAddLum: +(night - nightOff).toFixed(4),
  starPxOn: rows.find((r) => r.name === 'night_new_up').starPx,
  starPxOff: rows.find((r) => r.name === 'night_new_up_nostars').starPx,
  dayLeak: +(noon - noonOff).toFixed(4),
  rotateDiff: await diffMean(`shots/stars_night_new_up_${stamp}.png`, `shots/stars_night_new_up_3h_${stamp}.png`),
  repeatDiff: await diffMean(`shots/stars_night_new_up_${stamp}.png`, `shots/stars_night_new_up_repeat_${stamp}.png`),
  errors: errors.slice(0, 5),
}));
await browser.close();
