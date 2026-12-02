/**
 * Isolate the red night sky: sky LUT vs cloud march.
 *   node tools/probe-tod-night.mjs [ablate]
 * ablate=clouds → the cloud layer is not composited at all.
 */
import { chromium } from 'playwright';

const ablate = process.argv[2] ?? '';
const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[3] ?? 'x';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(120000);
const q = ablate ? `&ablate=${ablate}` : '';
await page.goto(`${BASE}/?probe=1${q}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());

const probe = await page.evaluate(async () => {
  window.__laas.onTimePacket = null;
  window.__laas.setPose?.({ p: [40, 120, 260], yaw: -0.72, pitch: 0.10 });
  await window.__laas.setTimeOfDay(23.2);
  await window.__laas.settle?.(40);
  const dbg = window.__laasDbg;
  // read the sky-view LUT back: what does the atmosphere think the upper sky is?
  const atmo = dbg.sunSky.atmosphere;
  return {
    el: +dbg.sunSky.elevationDeg.toFixed(2),
    sunI: +dbg.sunSky.sun.intensity.toFixed(4),
    hemiI: +(dbg.engine?.scene?.children ?? []).filter((c) => c.isHemisphereLight).map((c) => c.intensity)[0],
    sunDir: [+atmo.sunDir.value.x.toFixed(3), +atmo.sunDir.value.y.toFixed(3), +atmo.sunDir.value.z.toFixed(3)],
    exposure: dbg.post?.exposure ?? null,
  };
});
console.log('[probe]', JSON.stringify(probe));
await page.screenshot({ path: `shots/tod_night_ablate_${ablate || 'none'}_${stamp}.png` });
await browser.close();
