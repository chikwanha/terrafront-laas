/**
 * P251c — "backlit faces too bright": shoot the massif from the side OPPOSITE
 * the moon (anti-moon vantage) and ablate the night ambient candidates.
 *   node tools/probe-night-shadow.mjs [stamp] [ablate]
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const stamp = process.argv[2] ?? 'run';
const ablate = process.argv[3] ?? '';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);

await page.addInitScript(() => {
  const OrigWS = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
    Object.defineProperty(ws, 'onmessage', {
      set(fn) {
        ws.addEventListener('message', (ev) => {
          try { const m = JSON.parse(ev.data); if (m && m.t === 'time') return; } catch { /* pass */ }
          fn.call(ws, ev);
        });
      },
      get() { return null; },
    });
    return ws;
  };
});

await page.goto(`${BASE}/?probe=1${ablate ? `&ablate=${ablate}` : ''}`, {
  waitUntil: 'domcontentloaded', timeout: 60000,
});
await page.waitForFunction(() => window.__laas && window.__laas.ready, undefined, { timeout: 180000, polling: 300 });
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(30); });

// anti-moon vantage: stand on the far side of the peak from the moon, so the
// visible faces point AWAY from the moonlight
await page.evaluate(() => {
  const gp = window.__laas.groundProbe;
  const px = 420, pz = -900, ph = gp(px, pz).ground;
  const s = window.__laasDbg.sunSky;
  const mx = s.moonDirWorld.x, mz = s.moonDirWorld.z;
  const ml = Math.hypot(mx, mz) || 1;
  // horizontal unit vector pointing AWAY from the moon
  const ax = -mx / ml, az = -mz / ml;
  const vx = px + ax * 420, vz = pz + az * 420;
  const vy = gp(vx, vz).ground + 40;
  const yaw = Math.atan2(mx, mz); // face the peak: dir must equal (+mx,+mz)
  const pitch = -Math.atan2(ph - vy, 420);
  window.__shadowv = { vx, vy, vz, yaw, pitch, moonAz: +(Math.atan2(mz, mx) * 180 / Math.PI).toFixed(1) };
  window.__laas.setPose?.({ p: [vx, vy, vz], yaw, pitch });
});
await page.evaluate(async () => { await window.__laas.settle?.(30); });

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
  const file = `shots/nshadow_${tag}_${stamp}.png`;
  await page.screenshot({ path: file });
  const band = await sharp(file).extract({ left: 0, top: 120, width: 1280, height: 280 }).stats();
  const lum = (c) => (0.2126 * c[0].mean + 0.7152 * c[1].mean + 0.0722 * c[2].mean) / 255;
  return { band: +lum(band.channels).toFixed(4) };
}
async function state() {
  return page.evaluate(() => {
    const s = window.__laasDbg.sunSky;
    return { moonI: +s.sun.intensity.toFixed(4), hemiI: +s.hemi.intensity.toFixed(4), expCap: +window.__laasDbg.engine.post.exposureCap.value.toFixed(3) };
  });
}

const out = { ablate: ablate || 'none', vantage: await page.evaluate(() => window.__shadowv) };
out.base = { ...(await shoot('base')), state: await state() };
await page.evaluate(() => { window.__laasDbg.sunSky.qaHemiScale = 0; });
await night();
await page.evaluate(async () => { await window.__laas.settle?.(70); });
out.noAmb = await shoot('noamb');
console.log('[shadow]', JSON.stringify(out, null, 1));
console.log('[errors]', JSON.stringify(errors.slice(0, 4)));
await browser.close();
