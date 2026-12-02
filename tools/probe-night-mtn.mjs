/**
 * P251 — "night mountains too bright": attribute the mountain luminance.
 *   node tools/probe-night-mtn.mjs [stamp]
 *
 * Server 'time' packets reset dayNight.speed every 0.5 s, so the page patches
 * WebSocket BEFORE load to drop them; the clock stays exactly where the probe
 * jumps it. Vantage: hilltop looking at the NE massif (the user screenshot's
 * serrated snowy range), moon up (day 207, lat 12, 21:30).
 *
 * Ablations use SunSky.qaMoonScale / qaHemiScale (applyLight overwrites
 * sun.intensity / hemi.intensity every tick, so direct writes don't stick),
 * plus scene.environment and a terrafront-budget comparison
 * (laas full-moon direct ~0.45 vs terrafront's 0.15 peak, hemi 0.25 vs 0.05).
 * LOCKEXP=1 freezes auto-exposure to isolate the metering lift.
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';
const lockexp = process.env.LOCKEXP === '1';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);

// drop server time packets — they would reset dayNight.speed=4 mid-probe
await page.addInitScript(() => {
  const OrigWS = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
    const origOnMessage = null;
    Object.defineProperty(ws, 'onmessage', {
      set(fn) {
        ws.addEventListener('message', (ev) => {
          try {
            const m = JSON.parse(ev.data);
            if (m && m.t === 'time') return; // freeze the world clock
          } catch { /* non-JSON: pass through */ }
          fn.call(ws, ev);
        });
      },
      get() { return null; },
    });
    void origOnMessage;
    return ws;
  };
});

await page.goto(`${BASE}/?probe=1${lockexp ? '&lockexp=1' : ''}`, {
  waitUntil: 'domcontentloaded', timeout: 60000,
});
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });

// vantage + massif geometry, resolved once from the heightfield
await page.evaluate(() => {
  const gp = window.__laas.groundProbe;
  // NE massif peak (scanned: ~[420, 916, -900]); hilltop on the line to center
  const px = 420, pz = -900, ph = gp(px, pz).ground;
  const d = Math.hypot(px, pz);
  const vx = px - (px / d) * 620;
  const vz = pz - (pz / d) * 620;
  const vy = gp(vx, vz).ground + 45;
  // yaw: 0 = -z (north); dir = (-sin yaw, *, -cos yaw) → face the peak
  const yaw = Math.atan2(-(px - vx), -(pz - vz));
  const pitch = -Math.atan2(ph - vy, Math.hypot(px - vx, pz - vz)); // negative = up
  window.__nightmtn = { vx, vy, vz, yaw, pitch };
  window.__laas.setPose?.({ p: [vx, vy, vz], yaw, pitch });
});
await page.evaluate(async () => { await window.__laas.settle?.(30); });

// frozen night = the user screenshot's moment; re-assert before every shot
async function night() {
  await page.evaluate(async () => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.auto = true;
    dbg.dayNight.dayOfYear = 207;
    dbg.dayNight.latitudeDeg = 12;
    await window.__laas.setTimeOfDay(21.5);
    await window.__laas.settle?.(50);
  });
}
await night();

async function shoot(tag) {
  const file = `shots/nightmtn_${tag}_${stamp}.png`;
  await page.screenshot({ path: file });
  const band = await sharp(file).extract({ left: 0, top: 110, width: 1280, height: 260 }).stats();
  const full = await sharp(file).stats();
  const lum = (c) => (0.2126 * c[0].mean + 0.7152 * c[1].mean + 0.0722 * c[2].mean) / 255;
  return { band: +lum(band.channels).toFixed(4), full: +lum(full.channels).toFixed(4) };
}

async function state() {
  return page.evaluate(() => {
    const s = window.__laasDbg.sunSky;
    return {
      tod: +window.__laasDbg.dayNight.hours.toFixed(2),
      moonElDeg: +s.moonElevationDeg.toFixed(1),
      sunElDeg: +s.elevationDeg.toFixed(1),
      moonI: +s.sun.intensity.toFixed(4),
      hemiI: +s.hemi.intensity.toFixed(4),
      skyLevel: +s.skyLevel.toFixed(4),
      expCap: +window.__laasDbg.engine.post.exposureCap.value.toFixed(3),
      isMoon: s.lightIsMoon,
    };
  });
}

const out = { lockexp };

async function step(tag, mutate) {
  await night();
  await page.evaluate(mutate);
  await page.evaluate(async () => { await window.__laas.settle?.(70); });
  out[tag] = await shoot(tag);
  out[tag].state = await state();
}

await step('base', () => {});
out.baseState = out.base.state;

if (process.env.QUICK === '1') {
  console.log('[nightmtn]', JSON.stringify(out, null, 1));
  console.log('[errors]', JSON.stringify(errors.slice(0, 6)));
  await browser.close();
  process.exit(0);
}

await step('noMoon', () => { window.__laasDbg.sunSky.qaMoonScale = 0; });
await step('noMoonNoHemi', () => {
  window.__laasDbg.sunSky.qaMoonScale = 0;
  window.__laasDbg.sunSky.qaHemiScale = 0;
});
// NOTE: ablating via scene.environment = null is OFF — it crashes the WebGPU
// pipeline (device lost, page reloads to the start menu) and every shot after
// it measures the boot screen, not the scene. env ablation needs a build-time
// ablate= flag, not a live mutation.

// terrafront budget: moonlight 0.15 peak, hemi 0.05, IBL restored
await step('tfBudget', () => {
  const dbg = window.__laasDbg;
  dbg.engine.scene.environment = dbg.sunSky.iblCube.texture;
  const s = dbg.sunSky;
  s.qaMoonScale = 1; s.qaHemiScale = 1;
});
out.preScales = await page.evaluate(() => {
  const s = window.__laasDbg.sunSky;
  return { moonI: s.sun.intensity, hemiI: s.hemi.intensity };
});
await page.evaluate(() => {
  const s = window.__laasDbg.sunSky;
  s.qaMoonScale = Math.min(1, 0.15 / Math.max(s.sun.intensity, 1e-6));
  s.qaHemiScale = Math.min(1, 0.05 / Math.max(s.hemi.intensity, 1e-6));
});
await page.evaluate(async () => { await window.__laas.settle?.(70); });
out.tfBudget = { ...(await shoot('tfbudget')), state: await state() };

console.log('[nightmtn]', JSON.stringify(out, null, 1));
console.log('[errors]', JSON.stringify(errors.slice(0, 6)));
await browser.close();
