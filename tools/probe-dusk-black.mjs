// P266: dusk black-patch repro. User screenshots: at sunset, clumps of pixels
// go pure black — on the player's armor (near) and on distant tree crowns
// against the sky (far), with dither-like碎点 edges. Sweep clock hours at a
// fixed pose and dump frames, then optionally disable one subsystem at a time
// via URL flags to attribute the cause.
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const QS = process.env.QS ?? '';
const STAMP = process.env.STAMP ?? 'run';
const HOURS = (process.env.HOURS ?? '17.0,17.5,18.0,18.5,19.0').split(',').map(Number);
const DAY = Number(process.env.DAY ?? 207);
const POSE = (process.env.POSE ?? '0,2,0,0,0').split(',').map(Number); // x,y,z,yaw,pitch

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: [
    '--no-sandbox',
    '--disable-features=CalculateNativeWinOcclusion',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
  ],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 120)));
  await page.goto(`${BASE}/${QS ? '?' + QS.replace(/^\?/, '') : ''}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  try {
    const play = await page.$('#play');
    if (play) await play.click({ timeout: 5000 });
  } catch { /* auto-dismiss */ }
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; });
  const [x, y, z, yaw, pitch] = POSE;
  await page.evaluate(({ x, y, z, yaw, pitch, day }) => {
    window.__laasDbg.dayNight.speed = 0;
    window.__laasDbg.dayNight.dayOfYear = day;
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(x, z);
    window.__laas.setPose?.({ p: [x, y, z], yaw, pitch });
  }, { x, y, z, yaw, pitch, day: DAY });

  for (const h of HOURS) {
    await page.evaluate(async (h) => {
      await window.__laas.setTimeOfDay(h);
      await window.__laas.settle?.(60);
    }, h);
    const file = `shots/dusk_${STAMP}_h${String(h).replace('.', '_')}.png`;
    await page.screenshot({ path: file });
    console.log(`[${h}h] ${file}`);
  }
  console.log('errors:', errors.length ? errors.slice(0, 5) : 'none');
} finally {
  await browser.close();
}
