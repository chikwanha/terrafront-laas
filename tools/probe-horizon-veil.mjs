// P300 diagnostic: who paints the orange veil over the treeline at sunset —
// the km-scale aerial perspective in PostStack, or the froxel mist?
//
// Run twice and diff the frames: `ABLATE=haze` disables the aerial pass only.
//   node tools/probe-horizon-veil.mjs a                 -> shots/veil_a.png
//   ABLATE=haze node tools/probe-horizon-veil.mjs b     -> shots/veil_b.png
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:8791';
const LABEL = process.argv[2] ?? 'a';
const ABLATE = process.env.ABLATE ? `&ablate=${process.env.ABLATE}` : '';
const HOUR = Number(process.env.HOUR ?? 18.25);
const PITCH = Number(process.env.PITCH ?? -0.05); // rad, negative = down
const ALT = Number(process.env.ALT ?? 400);

const profile = process.env.TEMP + '/tf-veil-profile';
fs.mkdirSync('shots', { recursive: true });

const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1${ABLATE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), undefined, {
  timeout: 240000,
  polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));

const info = await page.evaluate(async ({ HOUR, PITCH, ALT }) => {
  window.__laas.onTimePacket = () => {};
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = 207;
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(HOUR);
  await window.__laas.settle?.(60);
  const s = dbg.sunSky;
  const az = (s.azimuthDeg * Math.PI) / 180;
  window.__laas.setPose?.({ p: [0, ALT, 0], yaw: Math.atan2(-Math.cos(az), -Math.sin(az)), pitch: PITCH });
  await window.__laas.settle?.(40);
  return { el: +s.elevationDeg.toFixed(2), az: +s.azimuthDeg.toFixed(1) };
}, { HOUR, PITCH, ALT });

const file = `shots/veil_${LABEL}.png`;
await page.screenshot({ path: file });
console.log(`sun el ${info.el}  az ${info.az}  ->  ${file}`);
await ctx.close();
