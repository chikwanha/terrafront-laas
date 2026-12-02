/** P252d — quantify night far-vs-near luminance from the spawn massif view. */
import { chromium } from 'playwright';
import sharp from 'sharp';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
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
await page.evaluate(async () => {
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0; dbg.dayNight.auto = true;
  dbg.dayNight.dayOfYear = 207; dbg.dayNight.latitudeDeg = 12;
  await window.__laas.setTimeOfDay(21.5);
  await window.__laas.settle?.(40);
});
// spawn-ish vantage facing the massif
await page.evaluate(() => {
  const gp = window.__laas.groundProbe;
  const px = 420, pz = -900;
  const vy = gp(px, pz).ground + 60;
  const s2 = window.__laasDbg.sunSky;
  const mx = s2.moonDirWorld.x, mz = s2.moonDirWorld.z;
  const ml = Math.hypot(mx, mz) || 1;
  const ax = -mx / ml, az = -mz / ml;
  const vx = px + ax * 420, vz = pz + az * 420;
  const vy2 = gp(vx, vz).ground + 260;
  const yaw = Math.atan2(mx, mz);
  const pitch = -0.35;
  window.__laas.setPose?.({ p: [vx, vy2, vz], yaw, pitch });
});
await page.evaluate(async () => { await window.__laas.settle?.(40); });
const bandLum = async (f, top, h) => {
  const { data, info } = await sharp(f)
    .extract({ left: 0, top, width: 1280, height: h })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  const px = info.width * info.height;
  for (let i = 0; i < data.length; i += info.channels) {
    sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  return +(sum / (px * 255)).toFixed(4);
};
async function shot(tag) {
  const f = `shots/nightfar_${tag}.png`;
  await page.screenshot({ path: f });
  const bands = {};
  for (const [name, top, h] of [['near_ground', 520, 160], ['mid', 320, 140], ['far_ridge', 180, 120], ['sky', 40, 80]]) {
    bands[name] = await bandLum(f, top, h);
  }
  return { f, bands };
}
const out = {};
out.night = await shot('night');
await page.evaluate(() => { window.__laasDbg.sunSky.atmosphere.nightHaze.value = 0.3; });
await page.evaluate(async () => { await window.__laas.settle?.(40); });
out.haze03 = await shot('haze03');
await page.evaluate(() => { window.__laasDbg.sunSky.atmosphere.nightHaze.value = 1; });
console.log('[nightfar]', JSON.stringify(out, null, 1));
await browser.close();
