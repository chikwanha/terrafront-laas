// P305: does the dome change CONTINUOUSLY with time, or in steps?
//
// Sample the sky's median brightness every INTERVAL ms while the clock runs at
// SPEED game-min/s, then print the first differences. A re-bake without a
// cross-fade shows long runs of identical values punctuated by ~10-25 % jumps;
// the blended path should vary on every sample with no jump above a few LSB.
//
//   SPEED=1 HOUR=18.5 DUR=9 node tools/probe-sky-step.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import sharp from 'sharp';

const BASE = 'http://127.0.0.1:8791';
const HOUR = Number(process.env.HOUR ?? 18.5);
const SPEED = Number(process.env.SPEED ?? 1);
const DUR_MS = Number(process.env.DUR ?? 9) * 1000;
const INTERVAL = Number(process.env.INTERVAL ?? 90);
const LABEL = process.argv[2] ?? 'step';
const ABLATE = process.env.ABLATE ? `&ablate=${process.env.ABLATE}` : '';

const profile = process.env.TEMP + '/tf-skystep-profile';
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

const info = await page.evaluate(
  async ({ HOUR, SPEED }) => {
    window.__laas.onTimePacket = () => {};
    const dbg = window.__laasDbg;
    dbg.dayNight.dayOfYear = 207;
    dbg.dayNight.speed = 0;
    window.terrafront?.freezeTruth?.(true);
    await window.__laas.setTimeOfDay(HOUR);
    await window.__laas.settle?.(60);
    const s = dbg.sunSky;
    const az = (s.azimuthDeg * Math.PI) / 180;
    // face the sun, look up: the lower dome is the part that moves at dusk
    window.__laas.setPose?.({
      p: [0, 60, 0],
      yaw: Math.atan2(-Math.cos(az), -Math.sin(az)),
      pitch: 0.5,
    });
    await window.__laas.settle?.(40);
    // start the clock only now, so the first sample is the settled dome
    dbg.dayNight.speed = SPEED;
    return {
      el: +s.elevationDeg.toFixed(2),
      az: +s.azimuthDeg.toFixed(1),
      mix: +dbg.engine?.sunSky?.atmosphere?.skyMix?.value?.toFixed?.(2),
    };
  },
  { HOUR, SPEED },
);

const CLIP = { x: 540, y: 110, width: 200, height: 140 };
const rows = [];

// Phase 1 — the blend itself, per frame. This is the part screenshots cannot
// resolve at 5 Hz: `mix` must walk from 0 to 1 in small per-frame increments,
// not sit at an endpoint and teleport.
const blend = await page.evaluate(
  () =>
    new Promise((res) => {
      const u = window.__laasDbg.engine.sunSky.atmosphere.skyMix;
      const out = [];
      const step = () => {
        out.push(+u.value.toFixed(4));
        if (out.length < 240) requestAnimationFrame(step);
        else res(out);
      };
      requestAnimationFrame(step);
    }),
);
let flips = 0;
let maxInc = 0;
for (let i = 1; i < blend.length; i++) {
  const d = Math.abs(blend[i] - blend[i - 1]);
  if (d > maxInc) maxInc = d;
  if (d > 0.5) flips++;
}
console.log(
  `blend: ${blend.length} frames, ${flips} buffer swaps, largest per-frame jump ${maxInc.toFixed(3)}`,
);
console.log('blend head:', blend.slice(0, 48).join(' '));

const t0 = Date.now();
while (Date.now() - t0 < DUR_MS) {
  const buf = await page.screenshot({ type: 'png', clip: CLIP });
  const { data, info: im } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const n = im.width * im.height;
  const lum = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * im.channels;
    lum[i] = Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
  }
  const sorted = Array.from(lum).sort((a, b) => a - b);
  rows.push({ t: Date.now() - t0, L: sorted[n >> 1] });
  await page.waitForTimeout(Math.max(0, INTERVAL - (Date.now() - t0 - (rows.at(-1)?.t ?? 0))));
}

console.log(`sun el ${info.el}  az ${info.az}  speed ${SPEED} game-min/s`);
let maxJump = 0;
let maxJumpAt = 0;
let flat = 0;
for (let i = 1; i < rows.length; i++) {
  const d = rows[i].L - rows[i - 1].L;
  if (Math.abs(d) > Math.abs(maxJump)) {
    maxJump = d;
    maxJumpAt = rows[i].t;
  }
  if (d === 0) flat++;
}
const span = rows.at(-1).L - rows[0].L;
console.log(
  `samples ${rows.length}  span ${rows[0].L} -> ${rows.at(-1).L} (${span})  ` +
    `max step ${maxJump} @${maxJumpAt}ms  identical-steps ${flat}/${rows.length - 1}`,
);
console.log(rows.map((r) => r.L).join(' '));
await ctx.close();
