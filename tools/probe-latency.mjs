/**
 * Fire-to-sound latency probe.
 *
 * Answers one question: how long after the trigger press does the local report
 * actually get scheduled? Three slices are separable and all three are measured:
 *   1. input -> frame   (the press only sets a flag; the frame loop reads it)
 *   2. posture gate     (raiseT must reach 1 before a round may leave)
 *   3. audio device     (baseLatency + outputLatency, reported not measured)
 *
 * Usage: node tools/probe-latency.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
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

  const play = await page.$('#play');
  if (play) { await play.click(); }
  await page.mouse.move(800, 450);
  await page.waitForTimeout(5000);

  // A spawn that lands with the muzzle against a trunk/rock auto-holsters the
  // rifle and every tap silently produces nothing — that is not a latency
  // signal, so relocate to open ground first.
  const holster = await page.evaluate(() => window.terrafront.wallHolster());
  if (holster) {
    console.log('spawn is wall-holstered, relocating to map centre');
    await page.evaluate(() => window.terrafront.teleport(0, 0));
    await page.waitForTimeout(2500);
    console.log('holstered after move:', await page.evaluate(() => window.terrafront.wallHolster()));
  }

  await page.evaluate(() => {
    const a = window.terrafront.audio;
    window.__lt = { downT: 0, shots: [] };
    const orig = a.localShot.bind(a);
    a.localShot = (w) => {
      window.__lt.shots.push({ w, dt: +(performance.now() - window.__lt.downT).toFixed(1), t: performance.now() });
      return orig(w);
    };
    document.addEventListener('mousedown', () => { window.__lt.downT = performance.now(); window.__lt.shots = []; }, true);
  });

  const audioState = await page.evaluate(() => window.terrafront.audio.info());
  console.log('audio:', JSON.stringify(audioState));

  const take = async () => {
    const r = await page.evaluate(() => {
      const s = window.__lt.shots;
      window.__lt.shots = [];
      return s;
    });
    return r;
  };

  const fireOnce = async (label, holdMs, preRight = false) => {
    if (preRight) {
      await page.mouse.down({ button: 'right' });
      await page.waitForTimeout(600);
    }
    await page.mouse.down();
    await page.waitForTimeout(holdMs);
    await page.mouse.up();
    if (preRight) { await page.mouse.up({ button: 'right' }); }
    await page.waitForTimeout(400);
    const shots = await take();
    console.log(`${label.padEnd(26)} first-shot at ${shots.length ? shots[0].dt + 'ms' : 'NO SHOT'}  (${shots.length} rounds)`);
  };

  await fireOnce('tap 120ms (from sling)', 120);
  await page.waitForTimeout(600);
  await fireOnce('tap 180ms (from sling)', 180);
  await page.waitForTimeout(600);
  await fireOnce('tap 300ms (from sling)', 300);
  await page.waitForTimeout(600);
  await fireOnce('ADS held, tap 120ms', 120, true);

  // sustained auto: interval jitter (the "feels like low fps" symptom)
  await page.waitForTimeout(600);
  await page.mouse.down();
  await page.waitForTimeout(1800);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const shots = await take();
  const gaps = [];
  for (let i = 1; i < shots.length; i++) gaps.push(+(shots[i].t - shots[i - 1].t).toFixed(1));
  const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
  console.log(`burst ${shots.length} rounds  first ${shots[0]?.dt}ms  avg gap ${avg.toFixed(1)}ms  gaps: ${gaps.join(', ')}`);

  const stats = await page.evaluate(() => {
    const s = window.__laas.stats;
    return { fps: +s.fps.toFixed(1), frameMs: +s.frameMs.toFixed(1), p95: +s.frameMsP95.toFixed(1) };
  });
  console.log('frame:', JSON.stringify(stats));
} finally {
  await browser.close();
}
