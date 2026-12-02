/**
 * "被投影" functional test, noise-proof version.
 *
 * Pixel-diffing two moments cannot work here: the idle clip keeps the body
 * moving, so every silhouette pixel differs anyway. Instead this measures the
 * MEAN brightness of the *body pixels* (masked by the soldier's own orange
 * palette) over several frames, with `receiveShadow` on and off.
 *
 * The camera is orbited to the character's shaded side first, so the helmet
 * shades the neck, the rifle shades the chest and the arms shade the torso —
 * exactly the self-shadow terms that vanish when CSM receiving is broken.
 *
 *   node tools/probe-receive-ab.mjs [stamp]
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const stamp = process.argv[2] ?? 'run';
const SHOTS = 8;

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=20,20'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
await page.goto(`${BASE}/?probe=1&lockexp=1&seed=1&ablate=grass,particles,veg`, {
  waitUntil: 'domcontentloaded', timeout: 90000,
});
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 240000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(60); });
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.__laasDbg.dayNight.speed = 0;
  await window.__laas.setTimeOfDay(15.6);
});
// orbit ~180° to look at the shaded side, then tilt down to keep the body framed
await page.mouse.move(640, 360);
for (let i = 0; i < 14; i++) await page.mouse.move(640 + (i + 1) * 100, 360, { steps: 2 });
await page.mouse.move(640, 360);
await page.mouse.move(640, 400, { steps: 6 });
await page.waitForTimeout(1200);
await page.screenshot({ path: `shots/recv_view_${stamp}.png` });

const box = { left: 380, top: 220, width: 420, height: 460 };

async function bodyMean(file) {
  const { data, info } = await sharp(file).extract(box).raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  let n = 0, sum = 0;
  for (let i = 0; i < data.length; i += ch) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    // soldier palette: warm (r > g > b) and reasonably bright — rejects terrain
    if (r > g * 1.12 && g > b * 1.05 && r > 55) {
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      n++;
    }
  }
  return { mean: n ? sum / n : 0, px: n };
}

const setRecv = (v) => page.evaluate((on) => {
  const scene = window.__laasDbg.engine.scene;
  scene.traverse((o) => {
    if (o.isMesh && !Array.isArray(o.material) && o.material?.name === 'soldier') o.receiveShadow = on;
  });
}, v);

async function sample(tag) {
  const vals = [];
  for (let i = 0; i < SHOTS; i++) {
    const f = `shots/recv_${tag}_${i}_${stamp}.png`;
    await page.screenshot({ path: f });
    vals.push(await bodyMean(f));
    await page.waitForTimeout(90);
  }
  const means = vals.map((v) => v.mean);
  const avg = means.reduce((a, b) => a + b, 0) / means.length;
  const sd = Math.sqrt(means.reduce((a, b) => a + (b - avg) ** 2, 0) / means.length);
  return { avg: +avg.toFixed(2), sd: +sd.toFixed(2), px: vals[0].px };
}

const on = await sample('on');
await setRecv(false);
await page.waitForTimeout(400);
const off = await sample('off');
await setRecv(true);

console.log('[receive] on', JSON.stringify(on));
console.log('[receive] off', JSON.stringify(off));
console.log('[receive] delta%', +(((off.avg - on.avg) / on.avg) * 100).toFixed(2), 'signal/sd',
  +((Math.abs(off.avg - on.avg) / Math.max(on.sd, off.sd, 0.01)).toFixed(2)));
console.log('[errors]', JSON.stringify(errors.slice(0, 3)));
await browser.close();
