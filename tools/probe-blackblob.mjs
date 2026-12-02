/** P252e — identify the black blob: A/B ?ablate=proxy at the user's vantage. */
import { chromium } from 'playwright';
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
const run = async (ablate, tag) => {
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
    await window.__laas.setTimeOfDay(18.35);
    await window.__laas.settle?.(40);
  });
  await page.screenshot({ path: `shots/blob_${tag}.png` });
  console.log('[blob]', tag, 'done');
};
await run('', 'base');
await run('proxy', 'noproxy');
await browser.close();
