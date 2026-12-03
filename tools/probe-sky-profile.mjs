/**
 * Anti-solar sky profile: one screenshot, then the mean colour of a centre
 * vertical strip row by row. Used to see the two twilight features that live
 * only in the anti-solar half: the Earth's shadow (dark band on the horizon)
 * and the Belt of Venus (pink band above it).
 *
 *   node tools/probe-sky-profile.mjs [stamp] [hours]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';
const HOUR = Number(process.argv[3] ?? 18.45);
const YAW = Number(process.env.YAW ?? 1.5 + Math.PI);

const profile = `${process.env.TEMP ?? 'C:/Windows/Temp'}/tf-twilight-profile`;
const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = context.pages()[0] ?? await context.newPage();
page.setDefaultTimeout(180000);
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));

const QUERY = process.env.QUERY ?? 'ablate=clouds';
await page.goto(`${BASE}/?probe=1&${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 240000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
const PITCHV = Number(process.env.PITCH ?? 0.12);
const m = await page.evaluate(async ({ yaw, hours, PITCHV }) => {
  window.__laas.onTimePacket = () => {};
  window.terrafront?.freezeTruth?.(true);
  window.__laasDbg.dayNight.speed = 0;
  window.__laasDbg.dayNight.dayOfYear = 207;
  await window.__laas.setTimeOfDay(hours);
  // pitch ~0.12: horizon at ~3/4 down the frame, ~25 deg of sky above it
  window.__laas.setPose?.({ p: [0, 700, 900], yaw, pitch: PITCHV });
  await window.__laas.settle?.(60);
  const s = window.__laasDbg.sunSky;
  return { el: +s.elevationDeg.toFixed(2), fov: window.__laas.camera?.fov ?? null };
}, { yaw: YAW, hours: HOUR, PITCHV });
const file = `shots/skyprof_${stamp}_h${HOUR.toFixed(2)}_el${m.el}.png`;
await page.screenshot({ path: file });
console.log(`${file} el=${m.el} fov=${m.fov} errors=${errors.length}`);
await context.close();
