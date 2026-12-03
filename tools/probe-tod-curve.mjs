// P309: the STEADY-STATE ambient curve, one settlement per step.
//
// The time-lapse probe could not separate "the scene really darkens fast here"
// from "the meter / GI IIR / sky bake is still catching up": its samples are
// half-transient and unevenly spaced. This one jumps the clock to each hour,
// forces both bakes (setTimeOfDay does), waits for the exposure IIR and the GI
// field to settle, then measures. What it plots is the curve the eye would see
// if time stood still at each step — so a kink in it is a kink in the look,
// not in the measurement.
//
//   FROM=17.6 TO=19.6 STEP=0.1 node tools/probe-tod-curve.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import sharp from 'sharp';

const BASE = 'http://127.0.0.1:8791';
const FROM = Number(process.env.FROM ?? 17.6);
const TO = Number(process.env.TO ?? 19.6);
const STEP = Number(process.env.STEP ?? 0.1);
const SETTLE = Number(process.env.SETTLE ?? 130);
const LABEL = process.argv[2] ?? 'a';
const NOENV = process.env.NOENV === '1';
const ABLATE = process.env.ABLATE ? `&ablate=${process.env.ABLATE}` : '';
const CLIP = { x: 0, y: 400, width: 1280, height: 300 }; // ground half
fs.mkdirSync('shots', { recursive: true });

const ctx = await chromium.launchPersistentContext(process.env.TEMP + '/tf-curve-profile', {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1${ABLATE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), undefined, {
  timeout: 240000, polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.__laasDbg.dayNight.speed = 0;
  window.__laasDbg.dayNight.dayOfYear = 207;
  window.terrafront?.freezeTruth?.(true);
});

if (NOENV) {
  // isolate the PMREM cube: it is the only ambient input that is re-baked and
  // swapped rather than evaluated per frame
  await page.evaluate(() => {
    window.__laasDbg.engine.scene.environment = null;
  });
}

const rows = [];
for (let h = FROM; h <= TO + 1e-9; h += STEP) {
  const hour = +h.toFixed(3);
  const d = await page.evaluate(
    async ({ hour, settle, minAlt }) => {
      await window.__laas.setTimeOfDay(hour);
      const s = window.__laasDbg.sunSky;
      if (!window.__posed) {
        const az = (s.azimuthDeg * Math.PI) / 180;
        window.__laas.setPose?.({
          p: [0, minAlt, 0],
          yaw: Math.atan2(-Math.cos(az), -Math.sin(az)),
          pitch: -0.30,
        });
        window.__posed = true;
      }
      await window.__laas.settle?.(settle);
      await window.__laas.setTimeOfDay(hour);
      await window.__laas.settle?.(settle);
      const dbg = window.__laasDbg;
      const sy = dbg.sunSky;
      return {
        h: +((dbg.dayNight.hours + 24) % 24).toFixed(3),
        el: +sy.elevationDeg.toFixed(2),
        hemi: +sy.hemi.intensity.toFixed(6),
        sunI: +sy.sun.intensity.toFixed(4),
        gi: +(dbg.gi?.lightScale?.value ?? -1).toFixed(4),
        comp: +(dbg.engine?.post?.exposureComp?.value ?? -1).toFixed(3),
        cap: +(dbg.engine?.post?.exposureCap?.value ?? -1).toFixed(3),
        key: +(dbg.engine?.post?.exposureKey?.value ?? -1).toFixed(3),
        moon: sy.lightIsMoon ? 1 : 0,
      };
    },
    { hour, settle: SETTLE, minAlt: 120 },
  );
  const buf = await page.screenshot({ type: 'png', clip: CLIP });
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const lum = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * info.channels;
    lum[i] = Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
  }
  const sorted = Array.from(lum).sort((a, b) => a - b);
  rows.push({ ...d, L: sorted[n >> 1], L10: sorted[Math.floor(n * 0.1)], L90: sorted[Math.floor(n * 0.9)] });
  const r = rows.at(-1);
  console.log(
    `${String(r.h).padStart(6)} el ${String(r.el).padStart(6)}  L ${String(r.L).padStart(4)} ` +
      `L10 ${String(r.L10).padStart(4)} L90 ${String(r.L90).padStart(4)}  comp ${r.comp} cap ${String(r.cap).padStart(5)} ` +
      `gi ${r.gi} hemi ${r.hemi.toExponential(2)} sun ${r.sunI} moon ${r.moon}`,
  );
}

// d(ln L)/dh — perceived rate. A smooth dusk is a flat-ish curve here; a kink
// is where it jumps.
console.log('\n  h     el   lnL/dh   d2   note');
const rate = rows.map((r, i) =>
  i === 0 ? 0 : Math.log(Math.max(1, r.L)) - Math.log(Math.max(1, rows[i - 1].L)),
);
for (let i = 1; i < rows.length; i++) {
  const d2 = i > 1 ? rate[i] - rate[i - 1] : 0;
  const jump = Math.abs(d2) > 0.55 ? '  <== KINK' : '';
  console.log(
    `${String(rows[i].h).padStart(6)} ${String(rows[i].el).padStart(6)} ${rate[i].toFixed(3).padStart(8)} ` +
      `${d2.toFixed(3).padStart(6)}${jump}`,
  );
}
fs.writeFileSync(`shots/curve_${LABEL}.json`, JSON.stringify(rows, null, 1));
await ctx.close();
