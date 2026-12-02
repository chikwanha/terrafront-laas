/** P253b — verify sky.giScale knob moves GI fill: shadow percentiles A/B. */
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
const mode = process.argv[2] ?? 'knob';
await page.goto(`http://127.0.0.1:8791/?probe=1${mode === 'ablate' ? '&ablate=gi' : ''}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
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
async function measure(tag) {
  const f = `shots/giknob_${tag}.png`;
  await page.screenshot({ path: f });
  const { data } = await sharp(f).raw().toBuffer({ resolveWithObject: true });
  const lums = [];
  for (let i = 0; i < data.length; i += 4) lums.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  lums.sort((a, b) => a - b);
  const q = (p) => +lums[Math.floor(p * (lums.length - 1))].toFixed(1);
  const st = await page.evaluate(() => ({
    giScale: window.__laasDbg.sunSky.giScale,
    lightScale: +window.__laasDbg.engine.scene.userData?.giLightScale?.toFixed?.(3) ?? null,
  }));
  return { tag, p5: q(0.05), p25: q(0.25), p50: q(0.5), ...st };
}
const out = {};
// aim at tree-cast shadows for a fill-heavy frame
await page.evaluate(() => {
  const gp = window.__laas.groundProbe;
  const px = 420, pz = -900;
  const vx = px - 260, vz = pz + 420;
  const vy = gp(vx, vz).ground + 30;
  const yaw = Math.atan2(px - vx, pz - vz);
  window.__laas.setPose?.({ p: [vx, vy, vz], yaw, pitch: -0.3 });
});
await page.evaluate(async () => { await window.__laas.settle?.(50); });
if (mode === 'knob') {
  out.gi1 = await measure('gi1');
  await page.evaluate(() => { window.__laasDbg.sunSky.giScale = 0; });
  await page.evaluate(async () => { await window.__laas.settle?.(200); });
  out.gi0 = await measure('gi0');
} else {
  out.ablate = await measure('ablate');
}
console.log('[giknob]', JSON.stringify(out, null, 1));
await browser.close();
