/**
 * Why is a moonlit night black? Toggle one suspect at a time at full moon.
 *   node tools/probe-moon-shadow.mjs [stamp]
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
const page = await browser.newPage({ viewport: { width: 1100, height: 620 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);

await page.goto(`${BASE}/?probe=1&lockexp=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });

async function shoot(tag) {
  const f = `shots/sh_${tag}_${stamp}.png`;
  await page.screenshot({ path: f });
  const ch = (await sharp(f).extract({ left: 260, top: 60, width: 580, height: 420 }).stats()).channels;
  return +(((0.2126 * ch[0].mean + 0.7152 * ch[1].mean + 0.0722 * ch[2].mean) / 255)).toFixed(4);
}

await page.evaluate(async () => {
  const dbg = window.__laasDbg;
  window.__laas.onTimePacket = () => {};
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = 172;
  await window.__laas.setTimeOfDay(0.2);
  window.__laas.setPose?.({ p: [0, 140, 900], yaw: -0.78, pitch: 0.06 });
  await window.__laas.settle?.(90);
});

const out = { base: await shoot('base') };
const st = await page.evaluate(() => {
  const s = window.__laasDbg.sunSky;
  return {
    sunI: +s.sun.intensity.toFixed(3),
    col: s.sun.color.getHexString(),
    pos: [+s.sun.position.x.toFixed(0), +s.sun.position.y.toFixed(0), +s.sun.position.z.toFixed(0)].join(','),
    castShadow: s.sun.castShadow,
    lightIsMoon: s.lightIsMoon,
    expCap: window.__laasDbg.post.exposureCap.value,
    giScale: window.__laasDbg.engine ? 0 : 0,
  };
});
out.state = st;

await page.evaluate(async () => {
  window.__laasDbg.sunSky.sun.castShadow = false;
  await window.__laas.settle?.(60);
});
out.noShadow = await shoot('noshadow');

await page.evaluate(async () => {
  window.__laasDbg.sunSky.sun.castShadow = true;
  window.__laasDbg.sunSky.sun.intensity = 3.0; // 10x: does the light reach at all?
  await window.__laas.settle?.(60);
});
out.bright10x = await shoot('bright10x');

console.log(JSON.stringify(out, null, 1));
console.log('[errors]', JSON.stringify(errors.slice(0, 5)));
await browser.close();
