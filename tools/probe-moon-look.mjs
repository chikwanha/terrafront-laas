/**
 * Moon disc audit: aim straight at the moon and measure the lit area.
 *   node tools/probe-moon-look.mjs [stamp]
 *
 * Per (hour, day) the camera stands at the player and looks at the moon; the
 * probe prints sun/moon geometry plus the number of >220-luminance pixels in a
 * 480x400 crop. Use it to prove the PHASE is really rendering: a gibbous must
 * light ~30 % fewer pixels than the same disc at full phase (161 vs 253 after
 * the P249 terminator fix; both read 336/565 when the disc was a white circle).
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'r';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(120000);
await page.goto(`${BASE}/?probe=1&ablate=veg,grass,particles`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(40); });
await page.evaluate(() => { window.__laas.onTimePacket = () => {}; });

for (const [hours, day] of [[21, 207], [0.5, 207], [3, 207], [0.5, 172]]) {
  const g = await page.evaluate(async ({ hours, day }) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = day;
    dbg.dayNight.latitudeDeg = 12;
    await window.__laas.setTimeOfDay(hours);
    await window.__laas.settle?.(50);
    const ss = dbg.sunSky;
    const az = (Math.atan2(ss.moonDirWorld.z, ss.moonDirWorld.x) * 180) / Math.PI;
    const el = (Math.asin(ss.moonDirWorld.y) * 180) / Math.PI;
    const me = window.terrafront.me;
    window.__laas.setPose?.({
      p: [me.x, me.y + 2, me.z],
      yaw: ((270 - az) * Math.PI) / 180,
      pitch: (-Math.PI / 2) * (el / 90) + 0.0,
    });
    await window.__laas.settle?.(90);
    return { hours, day, az: +az.toFixed(0), el: +el.toFixed(0), phase: +ss.moonPhase.toFixed(2), illum: +ss.moonIllum.toFixed(2) };
  }, { hours, day });
  const f = `shots/moonlook_d${day}_t${hours}_${stamp}.png`;
  await page.waitForTimeout(300);
  await page.screenshot({ path: f });
  const { data, info } = await sharp(f).extract({ left: 400, top: 160, width: 480, height: 400 }).raw().toBuffer({ resolveWithObject: true });
  let hot = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2] > 220) hot++;
  }
  console.log(JSON.stringify({ ...g, hotPx: hot, file: f }));
}
await browser.close();
