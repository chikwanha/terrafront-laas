// P279: does the film-grain slider reach the shader? Pixel-level.
// The WebGPU canvas cannot be read back in-page (createImageBitmap returns a
// blank plane), so shots go through Playwright and are decoded with sharp.
// Control = two frames at grain 0 (the scene's own idle motion);
// treatment = grain 0 vs 0.05. A static UV-hashed grain moves far more.
import { chromium } from 'playwright';
import sharp from 'sharp';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const grab = async (page) => {
  const buf = await page.screenshot();
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, px: data };
};

const cmp = (a, b) => {
  let sum = 0, moved = 0;
  const n = a.w * a.h;
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const la = 0.2126 * a.px[o] + 0.7152 * a.px[o + 1] + 0.0722 * a.px[o + 2];
    const lb = 0.2126 * b.px[o] + 0.7152 * b.px[o + 1] + 0.0722 * b.px[o + 2];
    const d = Math.abs(la - lb);
    sum += d;
    if (d > 2) moved++;
  }
  return { mad: +(sum / n).toFixed(3), movedPct: +((moved / n) * 100).toFixed(1) };
};

const setGrain = async (page, g) => {
  await page.evaluate((v) => {
    const p = window.__laasDbg.post;
    p.grainAmount = v;
    p.refreshGrade();
  }, g);
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__laas?.settle?.(4));
  await page.waitForTimeout(200);
};

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  // THE trap that invalidated a whole day of numbers: __laas.ready is the MAIN
  // MENU. Everything timed before this click is the title-card backdrop.
  await page.click('#play');
  await page.waitForTimeout(2500);

  // Night: grain is an additive nudge on HDR radiance, so at noon it is a
  // rounding error on sunlit ground and only shows in shadow. Measure where it
  // is actually meant to be seen.
  await page.evaluate(() => window.__laas?.setTimeOfDay?.(12));
  await page.waitForTimeout(2500);

  await setGrain(page, 0);
  const a = await grab(page);
  await setGrain(page, 0);
  const b = await grab(page);
  console.log('control   0 vs 0     ', JSON.stringify(cmp(a, b)));

  // monotonicity: mad must grow with the amplitude, else something other than
  // the uniform is moving the frame (TAA convergence, exposure adapt)
  for (const g of [0.05, 0.1, 0.5, 2.0]) {
    await setGrain(page, 0);
    const z = await grab(page);
    await setGrain(page, g);
    const t = await grab(page);
    console.log(`grain 0 vs ${String(g).padEnd(6)}`, JSON.stringify(cmp(z, t)));
  }
} finally {
  await browser.close();
}
