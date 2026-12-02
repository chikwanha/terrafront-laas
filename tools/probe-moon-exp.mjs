/**
 * Read back the GPU auto-exposure value at night.
 *   node tools/probe-moon-exp.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 620 } });
page.setDefaultTimeout(120000);
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());

const readExp = () => page.evaluate(async () => {
  const post = window.__laasDbg.post;
  const buf = post.exposureBuf?.value;
  if (!buf) return null;
  const ab = await window.__laasDbg.engine.renderer.getArrayBufferAsync(buf);
  return +new Float32Array(ab)[0].toFixed(4);
});

await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = 172;
  await window.__laas.setTimeOfDay(0.2);
  window.__laas.setPose?.({ p: [0, 140, 900], yaw: -0.78, pitch: 0.06 });
  await window.__laas.settle?.(90);
});

const out = {};
out.cap = await page.evaluate(() => +window.__laasDbg.post.exposureCap.value.toFixed(3));
out.expAfter90 = await readExp();
await page.evaluate(async () => { await window.__laas.settle?.(120); });
out.expAfter210 = await readExp();
await page.evaluate(async () => { await window.__laas.settle?.(150); });
out.expAfter360 = await readExp();
out.sunI = await page.evaluate(() => +window.__laasDbg.sunSky.sun.intensity.toFixed(3));

console.log(JSON.stringify(out, null, 1));
await browser.close();
