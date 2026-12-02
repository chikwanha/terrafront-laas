/**
 * P251d — daylight backlit-face check: shoot the massif from the anti-sun
 * side and the sun side at 10:00, compare shadow band luminance, confirm the
 * P251/P251c night edits did not leak into daylight.
 *   node tools/probe-day-shadow.mjs [stamp]
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const stamp = process.argv[2] ?? 'run';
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

await page.goto('http://127.0.0.1:8791/?probe=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && window.__laas.ready, undefined, { timeout: 180000, polling: 300 });
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(30); });

// stand anti-sun (or sun-side) facing the peak
async function vantage(side) {
  await page.evaluate((side) => {
    const gp = window.__laas.groundProbe;
    const px = 420, pz = -900;
    const s = window.__laasDbg.sunSky;
    const d = s.sunDirWorld ?? s.sunDirection ?? { x: 0.5, z: 0.5 };
    // anti vantage: stand opposite the sun; lit vantage: stand on the sun side
    const sign = side === 'lit' ? 1 : -1;
    const sl = Math.hypot(d.x, d.z) || 1;
    const ax = sign * d.x / sl, az = sign * d.z / sl;
    const vx = px + ax * 420, vz = pz + az * 420;
    const vy = gp(vx, vz).ground + 130; // well above the canopy
    const yaw = Math.atan2(-ax, -az); // look back at the peak
    const pitch = -Math.atan2(gp(px, pz).ground - vy, 420);
    window.__laas.setPose?.({ p: [vx, vy, vz], yaw, pitch });
  }, side);
  await page.evaluate(async () => { await window.__laas.settle?.(30); });
}

async function shoot(tag) {
  const file = `shots/dshadow_${tag}_${stamp}.png`;
  await page.screenshot({ path: file });
  const band = await sharp(file).extract({ left: 0, top: 120, width: 1280, height: 280 }).stats();
  const lum = (c) => (0.2126 * c[0].mean + 0.7152 * c[1].mean + 0.0722 * c[2].mean) / 255;
  return { band: +lum(band.channels).toFixed(4), file };
}

async function dayClock() {
  await page.evaluate(async () => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.auto = true;
    dbg.dayNight.dayOfYear = 207;
    dbg.dayNight.latitudeDeg = 12;
    await window.__laas.setTimeOfDay(10.0);
    await window.__laas.settle?.(50);
  });
}

await dayClock();
const out = {};
out.state = await page.evaluate(() => {
  const s = window.__laasDbg.sunSky;
  return { skyLevel: +s.skyLevel.toFixed(3), sunI: +s.sun.intensity.toFixed(3), hemiI: +s.hemi.intensity.toFixed(3), expCap: +window.__laasDbg.engine.post.exposureCap.value.toFixed(3) };
});
await vantage('shadow');
out.shadowSide = await shoot('shadow');
await vantage('lit');
out.litSide = await shoot('lit');
out.ratio = +(out.shadowSide.band / out.litSide.band).toFixed(3);
console.log('[day-shadow]', JSON.stringify(out, null, 1));
console.log('[errors]', JSON.stringify(errors.slice(0, 4)));
await browser.close();
