// P306: is the terrain's probe-GI field SPATIALLY smooth, or does the 16 m
// probe grid print itself onto the ground as soft diamonds/ridges?
//
// A 3D-texture trilinear fetch is C0 but not C1: the gradient breaks exactly on
// every probe cell boundary, which reads as a faint mesh over any low-frequency
// gradient — and dusk is when that gradient is strongest. This looks straight
// down from 300 m (16 m ≈ 59 px), averages 200 scanlines to kill texture noise,
// then reports the second difference along x: a wide mesh shows up as spikes
// spaced at the probe pitch.
//
//   node tools/probe-gi-block.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import sharp from 'sharp';

const BASE = 'http://127.0.0.1:8791';
const HOUR = Number(process.env.HOUR ?? 18.2);
const ALT = Number(process.env.ALT ?? 300);
const EXTRA = process.env.EXTRA ?? '';
const LABEL = process.argv[2] ?? 'block';

const profile = process.env.TEMP + '/tf-giblock-profile';
fs.mkdirSync('shots', { recursive: true });

const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1&ablate=veg,grass,water,wind,clouds,froxels${EXTRA}`, {
  waitUntil: 'domcontentloaded',
  timeout: 60000,
});
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), undefined, {
  timeout: 240000,
  polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));

const info = await page.evaluate(
  async ({ HOUR, ALT }) => {
    window.__laas.onTimePacket = () => {};
    const dbg = window.__laasDbg;
    dbg.dayNight.dayOfYear = 207;
    dbg.dayNight.speed = 0;
    window.terrafront?.freezeTruth?.(true);
    await window.__laas.setTimeOfDay(HOUR);
    await window.__laas.settle?.(90);
    // P326: −1.42 rad is no longer reachable (the view clamps at 38° up), so
    // this now samples the sky at MAX_ELEVATION_RAD. Still a sky-facing read,
    // just not the near-zenith one the numbers were first tuned against.
    window.__laas.setPose?.({ p: [0, ALT, 0], yaw: 0.4, pitch: -1.42 });
    await window.__laas.settle?.(40);
    return { el: +dbg.sunSky.elevationDeg.toFixed(2) };
  },
  { HOUR, ALT },
);

const file = `.shots/${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}_gi_${LABEL}.png`;
const buf = await page.screenshot({ path: file });
const { data, info: im } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
const W = im.width;
const Y0 = 300, Y1 = 500;
// per-column median over the scanline band (kills texture/rock noise)
const col = new Array(W).fill(0);
for (let x = 0; x < W; x++) {
  const v = [];
  for (let y = Y0; y < Y1; y++) {
    const o = (y * W + x) * im.channels;
    v.push(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
  }
  v.sort((a, b) => a - b);
  col[x] = v[v.length >> 1];
}
// smooth out what is left of the texture, then look at curvature
const K = 9;
const sm = col.map((_, x) => {
  let s = 0, n = 0;
  for (let k = -K; k <= K; k++) {
    const xx = x + k;
    if (xx >= 0 && xx < W) { s += col[xx]; n++; }
  }
  return s / n;
});
const d2 = sm.map((v, x) => (x < 2 || x > W - 3 ? 0 : sm[x + 1] + sm[x - 1] - 2 * v));
const absd2 = d2.map(Math.abs);
const mean = absd2.reduce((a, b) => a + b, 0) / W;
// autocorrelation of the curvature map: a probe-cell mesh is periodic
const lag = (L) => {
  let s = 0;
  for (let x = 0; x + L < W; x++) s += d2[x] * d2[x + L];
  return s / (W - L);
};
const lags = [];
for (let L = 20; L <= 120; L++) lags.push([L, lag(L)]);
lags.sort((a, b) => b[1] - a[1]);
const top = lags.slice(0, 5).map(([L, v]) => `${L}px:${(v / mean / mean).toFixed(2)}`);
console.log(`sun el ${info.el}  alt ${ALT}  -> ${file}`);
console.log(`|d2| mean ${mean.toFixed(3)}  max ${Math.max(...absd2).toFixed(2)}`);
console.log('strongest curvature lags (16 m ≈ 59 px):', top.join('  '));
const bright = sm.reduce((a, b) => a + b, 0) / W;
console.log(`mean luminance ${bright.toFixed(1)}  p5 ${sm.slice().sort((a,b)=>a-b)[Math.floor(W*0.05)].toFixed(1)}  p95 ${sm.slice().sort((a,b)=>a-b)[Math.floor(W*0.95)].toFixed(1)}`);
await ctx.close();
