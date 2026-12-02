/**
 * "Is the sun still up at night?" — the geometric answer.
 *   node tools/probe-sun-at-night.mjs [stamp]
 *
 * Walks a day at the saved latitude/season and prints, per hour, the sun and
 * moon elevation/azimuth, phase, illuminated fraction, which body owns the
 * directional light, skyLevel, and the angular distance from the camera axis.
 * Also counts >200-luminance pixels in the sky crop: 4 means "crosshair only",
 * i.e. NO disc anywhere — the way to prove a bright disc in a screenshot is
 * the moon and not a stray sun. Camera is aimed at the sun azimuth, so a disc
 * at the centre of the crop can only be the sun.
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'r';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(120000);
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });
await page.evaluate(() => { window.__laas.onTimePacket = () => {}; });

const CROP = { left: 200, top: 60, width: 880, height: 460 };

/** brightest blob in the sky crop */
async function disc(file) {
  const { data, info } = await sharp(file).extract(CROP).raw().toBuffer({ resolveWithObject: true });
  let max = 0, mx = 0, my = 0, hot = 0;
  for (let i = 0; i < data.length; i += 3) {
    const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (l > max) { max = l; const p = i / 3; mx = p % info.width; my = (p / info.width) | 0; }
    if (l > 200) hot++;
  }
  return { max: +max.toFixed(0), hot, at: [mx + CROP.left, my + CROP.top] };
}

for (const hours of [12, 16.5, 18.2, 19.5, 21, 23.5, 1.5]) {
  const g = await page.evaluate(async (hours) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = 207;
    dbg.dayNight.latitudeDeg = 12;
    await window.__laas.setTimeOfDay(hours);
    await window.__laas.settle?.(50);
    const ss = dbg.sunSky;
    const sunAz = (Math.atan2(ss.sunDirWorld.z, ss.sunDirWorld.x) * 180) / Math.PI;
    const moonAz = (Math.atan2(ss.moonDirWorld.z, ss.moonDirWorld.x) * 180) / Math.PI;
    // third-person yaw: forward = (-sin y, 0, -cos y); yawDeg = 270 - az
    const me = window.terrafront.me;
    window.__laas.setPose?.({ p: [me.x, me.y, me.z], yaw: ((270 - sunAz) * Math.PI) / 180, pitch: -0.30 });
    await window.__laas.settle?.(60);
    const m = dbg.engine.camera.matrixWorld.elements;
    const cam = { x: -m[8], y: -m[9], z: -m[10] };
    return {
      hours,
      sunEl: +((Math.asin(ss.sunDirWorld.y) * 180) / Math.PI).toFixed(1),
      sunAz: +sunAz.toFixed(0),
      moonEl: +((Math.asin(ss.moonDirWorld.y) * 180) / Math.PI).toFixed(1),
      moonAz: +moonAz.toFixed(0),
      phase: +ss.moonPhase.toFixed(2),
      illum: +ss.moonIllum.toFixed(2),
      isMoon: ss.lightIsMoon,
      sky: +ss.skyLevel.toFixed(2),
      toSunDeg: +((Math.acos(Math.max(-1, Math.min(1, cam.x * ss.sunDirWorld.x + cam.y * ss.sunDirWorld.y + cam.z * ss.sunDirWorld.z))) * 180) / Math.PI).toFixed(0),
      toMoonDeg: +((Math.acos(Math.max(-1, Math.min(1, cam.x * ss.moonDirWorld.x + cam.y * ss.moonDirWorld.y + cam.z * ss.moonDirWorld.z))) * 180) / Math.PI).toFixed(0),
    };
  }, hours);
  const f = `shots/suncheck_t${hours}_${stamp}.png`;
  await page.waitForTimeout(300);
  await page.screenshot({ path: f });
  const d = await disc(f);
  console.log(JSON.stringify({ ...g, ...d }));
}
await browser.close();
