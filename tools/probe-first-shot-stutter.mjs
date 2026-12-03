/**
 * P291 companion audit: does the FIRST shot hitch while its tracer / muzzle /
 * decal shaders compile? Same rAF timing harness as the swap probe, with two
 * shots separated by 2.5 s so "first" and "steady-state" can be compared.
 *
 * Usage: node tools/probe-first-shot-stutter.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.waitForTimeout(4000);
  await page.evaluate(() => {
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(0, 0);
  });
  await page.waitForTimeout(2000);

  await page.evaluate(() => {
    const log = { frames: [], marks: [], t0: performance.now() };
    window.__shot = log;
    let last = performance.now();
    const tick = () => {
      const n = performance.now();
      log.frames.push({ t: +(n - log.t0).toFixed(1), dt: +(n - last).toFixed(2) });
      last = n;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const mark = async (label) => {
    await page.evaluate((l) => window.__shot.marks.push({ label: l, t: +(performance.now() - window.__shot.t0).toFixed(0) }), label);
  };
  await mark('baseline-start');
  await page.waitForTimeout(1500);
  await mark('shot1');
  await page.mouse.down();
  await page.waitForTimeout(70);
  await page.mouse.up();
  await page.waitForTimeout(2400);
  await mark('shot2');
  await page.mouse.down();
  await page.waitForTimeout(70);
  await page.mouse.up();
  await page.waitForTimeout(2400);

  const out = await page.evaluate(() => window.__shot);
  const dts = out.frames.map((f) => f.dt).sort((a, b) => a - b);
  const q = (p) => dts[Math.min(dts.length - 1, Math.floor(dts.length * p))];
  console.log(`frames=${dts.length} p50=${q(0.5)} p95=${q(0.95)} p99=${q(0.99)} max=${dts[dts.length - 1]} ms`);
  console.log('marks:', out.marks.map((m) => `${m.label}@${m.t}`).join(' '));
  console.log('spikes >40 ms:');
  for (const f of out.frames.filter((x) => x.dt > 40)) console.log(`  @${f.t} dt=${f.dt}`);
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
} finally {
  await browser.close();
}
