/** P253b — quantify what fills terrain shadows at day: hemi(sky) vs GI. */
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
const ablate = process.argv[2] ?? '';
await page.goto(`http://127.0.0.1:8791/?probe=1${ablate ? '&ablate=' + ablate : ''}`, {
  waitUntil: 'domcontentloaded', timeout: 60000,
});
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
const f = `shots/shadowfill_${ablate || 'base'}.png`;
await page.screenshot({ path: f });
// luminance histogram split: shadow = dark half, lit = bright half of terrain bands
const { data, info } = await sharp(f).raw().toBuffer({ resolveWithObject: true });
const lums = [];
for (let i = 0; i < data.length; i += 4) {
  lums.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
}
lums.sort((a, b) => a - b);
const q = (p) => +lums[Math.floor(p * (lums.length - 1))].toFixed(1);
const state = await page.evaluate(() => {
  const s = window.__laasDbg.sunSky;
  return { sunI: +s.sun.intensity.toFixed(3), hemiI: +s.hemi.intensity.toFixed(3), expCap: +window.__laasDbg.engine.post.exposureCap.value.toFixed(2) };
});
console.log('[fill]', JSON.stringify({ ablate: ablate || 'base', state, p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95) }));
await browser.close();
