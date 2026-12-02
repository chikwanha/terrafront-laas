/**
 * Runtime prototype: prove the avatar-shadow diagnosis without rebuilding.
 *
 * Hypothesis: the avatar's ground shadow is missing / detached because the CSM
 * is tuned for 40 cm+ texels — normalBias is 2.2 WORLD METRES (three r18x
 * multiplies normalWorld by it) and bias is ~0.93 m of depth, so a 1.8 m actor's
 * receiver sample point sits above its own head, and the body never self-shades.
 *
 * This probe re-splits the cascades near-heavy and rebuilds bias/normalBias from
 * each cascade's own texel size at runtime, then shoots before/after.
 *
 *   node tools/probe-avatar-shadow3.mjs [stamp]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const stamp = process.argv[2] ?? 'run';
const HOURS = Number(process.env.HOURS ?? 15.6);
const BREAKS = (process.env.BREAKS ?? '18,70,260').split(',').map(Number);

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=20,20', '--disable-background-timer-throttling'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));

await page.goto(`${BASE}/?probe=1&lockexp=1&seed=1&ablate=grass,particles`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 240000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(60); });
await page.evaluate(async (h) => {
  window.__laas.onTimePacket = () => {};
  window.__laasDbg.dayNight.speed = 0;
  await window.__laas.setTimeOfDay(h);
}, HOURS);
await page.mouse.move(640, 360);
await page.mouse.move(640, 430, { steps: 6 });
await page.waitForTimeout(800);

await page.screenshot({ path: `shots/avfix_before_${stamp}.png` });

const applied = await page.evaluate((breaks) => {
  const csm = window.__laasDbg.shadowRig.csm;
  csm.mode = 'custom';
  csm.customSplitsCallback = (amount, near, far, target) => {
    target.length = 0;
    for (let i = 0; i < amount - 1; i++) {
      const m = breaks[i] ?? far;
      target.push(Math.min(0.995, m / far));
    }
    target.push(1);
  };
  csm.updateFrustums();
  const out = [];
  for (const l of csm.lights) {
    const s = l.shadow;
    const cam = s.camera;
    s.bias = -(Math.min(1.0, Math.max(0.015, ((cam.right - cam.left) / s.mapSize.width) * 0.6)))
      / (cam.far - cam.near);
    s.normalBias = Math.min(2.2, Math.max(0.02, ((cam.right - cam.left) / s.mapSize.width) * 1.2));
    out.push({
      span: +(cam.right - cam.left).toFixed(1),
      texelM: +((cam.right - cam.left) / s.mapSize.width).toFixed(3),
      bias: s.bias,
      normalBias: +s.normalBias.toFixed(3),
      biasWorldM: +(Math.abs(s.bias) * (cam.far - cam.near)).toFixed(3),
    });
  }
  return out;
}, BREAKS);
console.log('[applied]', JSON.stringify(applied));

await page.waitForTimeout(2500);
await page.screenshot({ path: `shots/avfix_after_${stamp}.png` });

// pull the view up: landscape acne check at the near cascade boundary
await page.mouse.move(640, 360);
await page.mouse.move(640, 250, { steps: 8 });
await page.waitForTimeout(1200);
await page.screenshot({ path: `shots/avfix_after_far_${stamp}.png` });

// restore for the "before" landscape comparison
await page.evaluate(() => {
  const csm = window.__laasDbg.shadowRig.csm;
  csm.mode = 'practical';
  csm.customSplitsCallback = undefined;
  csm.updateFrustums();
  for (let i = 0; i < csm.lights.length; i++) {
    const s = csm.lights[i].shadow;
    s.bias = -0.00012 * (i + 1);
    s.normalBias = 2.2;
  }
});
await page.waitForTimeout(2500);
await page.screenshot({ path: `shots/avfix_before_far_${stamp}.png` });

console.log('[errors]', JSON.stringify(errors.slice(0, 4)));
await browser.close();
