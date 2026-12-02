/**
 * Same-page A/B of the vegetation shadow budget.
 *
 * Cross-page comparisons are worthless here: the spawn is server-random and
 * vegetation culling is view-dependent, so draw calls swing 550–1150 between
 * two "baseline" boots. This probe pins ONE page/view and toggles
 * Forests.setCasterCascades() in place, which is the only way to see the real
 * delta. (The knob is also on the F1 panel — see debugPanel's 植被投影级联.)
 *
 * Usage: node tools/probe-vegcast.mjs [--secs=4]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const SECS = Number((process.argv.find((a) => a.startsWith('--secs=')) ?? '--secs=4').split('=')[1]);
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.mouse.move(800, 450);
  await page.waitForTimeout(4000); // pipeline compile + authority settle

  const measure = async (n) => {
    const hidden = await page.evaluate((k) => window.__laasDbg.forests.setCasterCascades(k), n);
    await page.waitForTimeout(1500);
    return page.evaluate(
      async ([secs, hid]) => {
        const s = window.__laas.stats;
        const f0 = s.frame;
        const t0 = performance.now();
        await new Promise((r) => setTimeout(r, secs * 1000));
        const frames = s.frame - f0;
        const dt = (performance.now() - t0) / 1000;
        return {
          fps: +(frames / dt).toFixed(1),
          hidden: hid,
          drawCalls: s.drawCalls,
          mtris: +(s.triangles / 1e6).toFixed(1),
          submitMs: +(s.counters['cpu.submitMs100'] / 100).toFixed(2),
        };
      },
      [SECS, hidden],
    );
  };

  for (const n of [4, 3, 2, 1, 4]) {
    const r = await measure(n);
    console.log(
      `casters<=${n} cascade(s)  fps ${String(r.fps).padStart(5)}  dc ${String(r.drawCalls).padStart(5)}` +
        `  ${String(r.mtris).padStart(5)}Mtris  submit ${r.submitMs}ms  (hidden ${r.hidden})`,
    );
  }
} finally {
  await browser.close();
}
