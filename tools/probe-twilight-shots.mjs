/**
 * Twilight close-ups: the same ridge, four sun elevations either side of the
 * horizon. Used to judge the SKY COLOUR, so the pose is fixed and the HUD is
 * cropped away by the viewer, not by the probe.
 *   node tools/probe-twilight-shots.mjs [stamp]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';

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
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  // open ridge, camera facing the sunset side, horizon at frame centre
  // above the canopy: at ground level the camera boom pushes into the grass
  // and the frame is 90 % blades, which tells you nothing about sky colour
  // yaw 1.5 rad looks at the sun's side (measured with probe-sky-hue);
  // pitch 0.05 is the normal player eye line, which is the shot that matters
  window.__laas.setPose?.({ p: [0, 140, 900], yaw: 1.5, pitch: 0.05 });
  await window.__laas.settle?.(30);
});

// hours chosen from the measured curve so each shot lands near a target
// elevation: +5 (golden), +1 (last beam), -2 (civil twilight), -5 (deep).
const TARGETS = (process.env.HOURS ?? '17.9,18.15,18.45,18.75').split(',').map(Number);

for (const h of TARGETS) {
  const m = await page.evaluate(async (hours) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = 207;
    await window.__laas.setTimeOfDay(hours);
    await window.__laas.settle?.(60);
    const s = dbg.sunSky;
    return { el: +s.elevationDeg.toFixed(2), sunI: +s.sun.intensity.toFixed(4), sky: +s.skyLevel.toFixed(3) };
  }, h);
  const file = `shots/twilight_${stamp}_h${h.toFixed(2)}_el${m.el}.png`;
  await page.screenshot({ path: file });
  console.log(`${file}  el=${m.el}  sunI=${m.sunI}  sky=${m.sky}`);
}

console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
await context.close();
