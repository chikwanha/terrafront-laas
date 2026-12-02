/** P253 — A/B the two shell toggles from a vantage where they should show. */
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
  await window.__laas.setTimeOfDay(10.0);
  await window.__laas.settle?.(40);
});
// high overlook toward the massif & forest band
await page.evaluate(() => {
  const gp = window.__laas.groundProbe;
  const px = 420, pz = -900;
  const vx = px - 300, vz = pz + 520;
  const vy = gp(vx, vz).ground + 180;
  const yaw = Math.atan2(px - vx, pz - vz);
  window.__laas.setPose?.({ p: [vx, vy, vz], yaw, pitch: -0.18 });
});
await page.evaluate(async () => { await window.__laas.settle?.(50); });

async function shot(tag) {
  const f = `shots/shellab_${tag}.png`;
  await page.screenshot({ path: f });
  const { data, info } = await sharp(f).raw().toBuffer({ resolveWithObject: true });
  return { f, data, info };
}
function diff(a, b) {
  let n = 0, sum = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
    if (d > 24) n++;
    sum += d;
  }
  return { changedPx: n, totalPx: a.data.length / 4, pct: +(100 * n / (a.data.length / 4)).toFixed(2) };
}
const out = {};
const on1 = await shot('canopy_on');
await page.evaluate(() => { window.__laasDbg.canopyShell.visible = false; });
await page.evaluate(async () => { await window.__laas.settle?.(30); });
const off1 = await shot('canopy_off');
out.canopy = diff(on1, off1);
await page.evaluate(() => { window.__laasDbg.canopyShell.visible = true; });
await page.evaluate(async () => { await window.__laas.settle?.(30); });
const on2 = await shot('far_on');
await page.evaluate(() => { window.__laasDbg.terrainFarShell.visible = false; });
await page.evaluate(async () => { await window.__laas.settle?.(30); });
const off2 = await shot('far_off');
out.farShell = diff(on2, off2);
console.log('[shellab]', JSON.stringify(out));
await browser.close();
