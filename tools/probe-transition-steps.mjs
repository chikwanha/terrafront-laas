// P309: find the STEPS in the day→night ambient, not just its average drift.
//
// The user reports the ambient "jumps a few times" between day and night. What
// that has to be is a discrete refresh that changes what the materials sample:
// the PMREM environment cube (re-baked on a 6 s / 4 deg gate, swapped with no
// fade), the sky-view table (faded since P305), the probe-GI field (slow IIR),
// the hemisphere light (continuous, computed per frame).
//
// This probe walks the clock at the default speed and logs, per sample, the
// ambient inputs AND the frame's low-percentile luminance (the ground half of
// the frame, where ambient dominates). Then it prints the samples whose
// frame-to-frame delta is far outside the local trend, tagged with which input
// changed in the same sample.
//
//   SPEED=6 HOUR=16.5 DUR=45 node tools/probe-transition-steps.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import sharp from 'sharp';

const BASE = 'http://127.0.0.1:8791';
const HOUR = Number(process.env.HOUR ?? 16.5);
const SPEED = Number(process.env.SPEED ?? 6); // game-min per real second
const DUR_MS = Number(process.env.DUR ?? 45) * 1000;
const EVERY = Number(process.env.EVERY ?? 220); // ms between samples
const LABEL = process.argv[2] ?? 'a';
fs.mkdirSync('.shots', { recursive: true });

const profile = process.env.TEMP + '/tf-trans-profile';
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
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

const start = async (h) => {
  await page.evaluate(async (h) => {
    await window.__laas.setTimeOfDay(h);
    await window.__laas.settle?.(60);
  }, h);
  await page.evaluate(
    async ({ h, alt }) => {
      const s = window.__laasDbg.sunSky;
      const az = (s.azimuthDeg * Math.PI) / 180;
      window.__laas.setPose?.({
        p: [0, alt, 0],
        yaw: Math.atan2(-Math.cos(az), -Math.sin(az)),
        pitch: -0.30,
      });
      await window.__laas.settle?.(40);
      await window.__laas.setTimeOfDay(h);
      await window.__laas.settle?.(30);
    },
    { h, alt: 120 },
  );
};
await start(HOUR);
await page.evaluate((s) => {
  window.__laasDbg.dayNight.speed = s;
}, SPEED);

const base = await page.evaluate(() => ({
  ibl: window.__laasDbg.sunSky.iblBakes,
  sky: window.__laasDbg.sunSky.skyBakes,
}));

const rows = [];
const t0 = Date.now();
while (Date.now() - t0 < DUR_MS) {
  const buf = await page.screenshot({ type: 'png', clip: { x: 0, y: 400, width: 1280, height: 300 } });
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const lum = new Uint8Array(n);
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const o = i * info.channels;
    r += data[o]; g += data[o + 1]; b += data[o + 2];
    lum[i] = Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
  }
  const sorted = Array.from(lum).sort((x, y) => x - y);
  const d = await page.evaluate(() => {
    const dbg = window.__laasDbg;
    const s = dbg.sunSky;
    return {
      h: +((dbg.dayNight.hours + 24) % 24).toFixed(3),
      el: +s.elevationDeg.toFixed(2),
      hemi: +s.hemi.intensity.toFixed(5),
      sunI: +s.sun.intensity.toFixed(4),
      moon: s.lightIsMoon ? 1 : 0,
      gi: +(dbg.gi?.lightScale?.value ?? -1).toFixed(4),
      ibl: s.iblBakes,
      skyBakes: s.skyBakes,
      envI: +(dbg.engine?.scene?.environmentIntensity ?? -1),
      cap: +(dbg.engine?.post?.exposureCap?.value ?? -1).toFixed(2),
      comp: +(dbg.engine?.post?.exposureComp?.value ?? -1).toFixed(3),
      fps: +dbg.engine.stats.fps.toFixed(0),
    };
  });
  rows.push({
    t: Date.now() - t0, L: sorted[n >> 1], L10: sorted[Math.floor(n * 0.1)],
    warm: +((r - b) / n).toFixed(1), ...d,
  });
  await page.waitForTimeout(Math.max(0, EVERY - (Date.now() - t0 - (rows.length - 1) * EVERY)));
}

console.log(`start ${HOUR}h  speed ${SPEED} game-min/s  samples ${rows.length}  fps ${rows[0]?.fps}`);
console.log('   t      h    el   gndP50 gndP10  warm  hemi      sunI   moon  gi     dIbl dSky  cap  comp');
let prev = null;
const flags = [];
for (const r of rows) {
  const dIbl = prev ? r.ibl - prev.ibl : 0;
  const dSky = prev ? r.skyBakes - prev.skyBakes : 0;
  const dL = prev ? r.L - prev.L : 0;
  const mark = prev && (Math.abs(dL) >= 4 || dIbl > 0) ? '  <<' : '';
  if (prev && Math.abs(dL) >= 4) flags.push({ t: r.t, h: r.h, dL, dIbl, dSky });
  console.log(
    `${String(r.t).padStart(5)} ${String(r.h).padStart(6)} ${String(r.el).padStart(6)} ` +
      `${String(r.L).padStart(6)} ${String(r.L10).padStart(6)} ${String(r.warm).padStart(6)} ` +
      `${r.hemi.toFixed(5).padStart(8)} ${r.sunI.toFixed(4).padStart(7)} ${String(r.moon).padStart(5)} ` +
      `${r.gi.toFixed(3).padStart(6)} ${String(dIbl).padStart(4)} ${String(dSky).padStart(4)}  ${r.cap} ${r.comp}${mark}`,
  );
  prev = r;
}

// local-trend residual: a step is a delta far outside its neighbours
const d = rows.map((r, i) => (i === 0 ? 0 : r.L - rows[i - 1].L));
const med = [...d].sort((a, b) => a - b)[Math.floor(d.length / 2)];
const resid = d.map((x, i) => {
  const win = d.slice(Math.max(0, i - 3), i + 4).filter((_, k) => k !== 3);
  const m = win.reduce((a, b) => a + b, 0) / Math.max(1, win.length);
  return +(x - m).toFixed(1);
});
const spikes = resid
  .map((v, i) => ({ i, v }))
  .filter((o) => Math.abs(o.v) >= 3)
  .map((o) => ({ t: rows[o.i].t, h: rows[o.i].h, dL: d[o.i], resid: o.v, dIbl: rows[o.i].ibl - rows[o.i - 1].ibl }));
console.log(`median step ${med.toFixed(2)}/sample, spikes(>=3 over trend): ${spikes.length}`);
for (const s of spikes) console.log('  spike', JSON.stringify(s));
console.log(`IBL bakes during run: ${rows.at(-1).ibl - base.ibl}   sky bakes: ${rows.at(-1).skyBakes - base.sky}`);

fs.writeFileSync(`shots/trans_${LABEL}.json`, JSON.stringify(rows, null, 1));
await ctx.close();
