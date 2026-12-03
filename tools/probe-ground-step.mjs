// P306: is the GROUND's ambient light continuous with time?
//
// The dome was cross-faded in P305, but the ground is lit by a different set:
// the PMREM environment cube (re-baked on a 6 s / 4 deg gate), the hemisphere
// light and the probe GI. A 6 s gate under the default clock is an 8 deg sun
// step — several times the whole civil-twilight ramp. This samples the ground
// while the clock runs and reports the first differences, plus the ambient
// drivers per sample so the stepped one is identifiable.
//
//   SPEED=6 HOUR=18.3 DUR=15 node tools/probe-ground-step.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import sharp from 'sharp';

const BASE = 'http://127.0.0.1:8791';
const HOUR = Number(process.env.HOUR ?? 18.3);
const SPEED = Number(process.env.SPEED ?? 6);
const DUR_MS = Number(process.env.DUR ?? 15) * 1000;
const INTERVAL = Number(process.env.INTERVAL ?? 200);
const PITCH = Number(process.env.PITCH ?? 0.0);
const ABLATE = process.env.ABLATE ? `&ablate=${process.env.ABLATE}` : '&ablate=veg,grass,wind';
const EXTRA = process.env.EXTRA ?? '';
const NOENV = process.env.NOENV === '1';

const profile = process.env.TEMP + '/tf-groundstep-profile';
fs.mkdirSync('shots', { recursive: true });

const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1${ABLATE}${EXTRA}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), undefined, {
  timeout: 240000,
  polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));

const info = await page.evaluate(
  async ({ HOUR, SPEED, PITCH }) => {
    window.__laas.onTimePacket = () => {};
    const dbg = window.__laasDbg;
    dbg.dayNight.dayOfYear = 207;
    dbg.dayNight.speed = 0;
    window.terrafront?.freezeTruth?.(true);
    await window.__laas.setTimeOfDay(HOUR);
    await window.__laas.settle?.(90);
    const s = dbg.sunSky;
    const az = (s.azimuthDeg * Math.PI) / 180;
    window.__laas.setPose?.({
      p: [0, 40, 0],
      yaw: Math.atan2(-Math.cos(az), -Math.sin(az)),
      pitch: PITCH,
    });
    await window.__laas.settle?.(40);
    dbg.dayNight.speed = SPEED;
    return { el: +s.elevationDeg.toFixed(2), az: +s.azimuthDeg.toFixed(1) };
  },
  { HOUR, SPEED, PITCH },
);

const CLIPX = 0; // unused
const TOP = { x: 400, y: 30, width: 480, height: 200 }; // sky
const BOT = { x: 400, y: 500, width: 480, height: 200 }; // ground, below the horizon
const readDrivers = () =>
  page.evaluate(() => {
    const d = window.__laasDbg;
    const eng = d.engine;
    return {
      envI: +(eng?.scene?.environmentIntensity ?? -1),
      hemi: +(d.sunSky?.hemi?.intensity ?? -1),
      gi: +(d.gi?.lightScale?.value ?? -1),
      skyL: +(d.sunSky?.skyLevel ?? -1),
      key: +(eng?.post?.exposureKey?.value ?? -1),
      cap: +(eng?.post?.exposureCap?.value ?? -1),
      comp: +(eng?.post?.exposureComp?.value ?? -1),
    };
  });

const t0 = Date.now();
const rows = [];
while (Date.now() - t0 < DUR_MS) {
  const pick = async (clip) => {
    const buf = await page.screenshot({ type: 'png', clip });
    const { data, info: im } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    const n = im.width * im.height;
    const lum = new Uint8Array(n);
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < n; i++) {
      const o = i * im.channels;
      r += data[o]; g += data[o + 1]; b += data[o + 2];
      lum[i] = Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
    }
    const sorted = Array.from(lum).sort((a, b2) => a - b2);
    return { L: sorted[n >> 1], warm: (r - b) / n };
  };
  const sky = await pick(TOP);
  const gnd = await pick(BOT);
  const drv = await readDrivers();
  rows.push({ t: Date.now() - t0, L: sky.L, Lg: gnd.L, wS: sky.warm, wG: gnd.warm, ...drv });
}

console.log(`sun el ${info.el}  az ${info.az}  speed ${SPEED} game-min/s`);
console.log('    t  skyL  gndL   skyWarm  gndWarm   gi    key   cap  comp');
for (const r of rows) {
  console.log(
    `${String(r.t).padStart(5)} ${String(r.L).padStart(4)} ${String(r.Lg).padStart(5)}   ` +
      `${r.wS.toFixed(1).padStart(7)} ${r.wG.toFixed(1).padStart(7)}   ${r.gi.toFixed(3)}  ${r.key.toFixed(3)} ${r.cap.toFixed(2).padStart(5)} ${r.comp.toFixed(2)}`,
  );
}
await ctx.close();
