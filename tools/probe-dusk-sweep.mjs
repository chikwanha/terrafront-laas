// P266b: angular sweep at a fixed dusk hour, auto-detecting pure-black
// clumps against a lit sky. Reports per-yaw black-pixel count + centroid so
// we can attribute without eyeballing 30 screenshots.
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const QS = process.env.QS ?? '';
const STAMP = process.env.STAMP ?? 'sweep';
const HOUR = Number(process.env.HOUR ?? 18.0);
const DAY = Number(process.env.DAY ?? 207);
const [x, y, z] = (process.env.POSE ?? '0,3,0').split(',').map(Number);
const YAWS = (process.env.YAWS ?? '0,0.8,1.6,2.4,3.2,4.0,4.8,5.6').split(',').map(Number);

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/${QS ? '?' + QS.replace(/^\?/, '') : ''}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  try {
    const play = await page.$('#play');
    if (play) await play.click({ timeout: 5000 });
  } catch { /* auto */ }
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; });
  await page.evaluate(({ x, y, z, day }) => {
    window.__laasDbg.dayNight.speed = 0;
    window.__laasDbg.dayNight.dayOfYear = day;
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(x, z);
  }, { x, y, z, day: DAY });
  await page.evaluate(async ({ h, hemi }) => {
    await window.__laas.setTimeOfDay(h);
    // NOTE: must be set AFTER setTimeOfDay — the clock path re-applies the
    // saved panel values and would wipe an earlier qaHemiScale.
    if (hemi > 0) window.__laasDbg.sunSky.qaHemiScale = hemi;
    await window.__laas.settle?.(30);
  }, { h: HOUR, hemi: Number(process.env.HEMI ?? 0) });

  for (const yaw of YAWS) {
    await page.evaluate(async ({ x, y, z, yaw }) => {
      window.__laas.setPose?.({ p: [x, y, z], yaw, pitch: 0.02 });
      await window.__laas.settle?.(20);
    }, { x, y, z, yaw });
    const file = `shots/sweep_${STAMP}_y${yaw.toFixed(1)}.png`;
    await page.screenshot({ path: file });

    // pure-black pixels (all channels < 12) in the upper 55% (sky/treeline)
    const { data, info } = await sharp(file)
      .extract({ left: 0, top: 0, width: 1280, height: 400 })
      .raw().toBuffer({ resolveWithObject: true });
    let n = 0, sx = 0, sy = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i] < 12 && data[i + 1] < 12 && data[i + 2] < 12) {
        const px = (i / info.channels) % info.width;
        const py = Math.floor((i / info.channels) / info.width);
        n++; sx += px; sy += py;
      }
    }
    console.log(`yaw=${yaw.toFixed(1)} blackpx=${n} centroid=${n ? (sx / n).toFixed(0) + ',' + (sy / n).toFixed(0) : '-'} file=${file}`);
  }
} finally {
  await browser.close();
}
