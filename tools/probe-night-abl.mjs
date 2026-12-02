/**
 * Night ablation: which light is actually lighting a moonless night?
 *   node tools/probe-night-abl.mjs [stamp]
 *
 * Steps each candidate off in turn and measures mean frame luminance, so a
 * constant night glow can be attributed instead of guessed at.
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);

await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });

await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.__laas.setPose?.({ p: [0, 140, 900], yaw: -0.78, pitch: 0.06 });
  await window.__laas.settle?.(30);
});

async function shoot(tag) {
  const file = `shots/abl_${tag}_${stamp}.png`;
  await page.screenshot({ path: file });
  const ch = (await sharp(file).stats()).channels;
  const lum = (0.2126 * ch[0].mean + 0.7152 * ch[1].mean + 0.0722 * ch[2].mean) / 255;
  return +lum.toFixed(4);
}

async function setNight(day) {
  await page.evaluate(async (d) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = d;
    await window.__laas.setTimeOfDay(0.3);
    await window.__laas.settle?.(70);
  }, day);
}

const out = {};
for (const [label, day] of [['newmoon', 187], ['fullmoon', 172]]) {
  await setNight(day);
  out[label] = { base: await shoot(`${label}_base`) };

  await page.evaluate(() => { window.__laasDbg.sunSky.hemi.intensity = 0; });
  await page.evaluate(async () => { await window.__laas.settle?.(70); });
  out[label].noHemi = await shoot(`${label}_nohemi`);

  await page.evaluate(() => { window.__laasDbg.engine.scene.environment = null; });
  await page.evaluate(async () => { await window.__laas.settle?.(70); });
  out[label].noHemiNoEnv = await shoot(`${label}_noenv`);

  await page.evaluate(() => { window.__laasDbg.sunSky.sun.intensity = 0; });
  await page.evaluate(async () => { await window.__laas.settle?.(70); });
  out[label].noLightAtAll = await shoot(`${label}_nodirect`);

  const st = await page.evaluate(() => {
    const s = window.__laasDbg.sunSky;
    return { hemi: s.hemi?.intensity, moonI: s.sun.intensity, exp: window.__laasDbg.engine.renderer.toneMappingExposure };
  });
  out[label].state = st;
  console.log(`[${label}]`, JSON.stringify(out[label]));
}

console.log('[errors]', JSON.stringify(errors.slice(0, 6)));
await browser.close();
