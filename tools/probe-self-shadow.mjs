// P258 visual A/B: same pose, three states —
//   fixed (skip active) / bug-emulated (skip bypassed in-page) / torch off.
// The bug-emulated shot shows what the holder's own shadow blob looks like;
// the fixed shot must NOT contain it.
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';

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
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.terrafront.teleport(30, 40));
  await page.evaluate(() => window.terrafront.net.sendTime({ h: 19.9, s: 0 }));
  await page.waitForTimeout(1500);

  // Torch ON, pitch down hard.
  await page.keyboard.press('KeyF');
  await page.waitForTimeout(600);
  for (let i = 0; i < 16; i++) {
    await page.mouse.move(640, 380 + i * 24);
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(1000);
  const pitch = await page.evaluate(() => window.terrafront.controls.pitch ?? window.terrafront.controls.lookY ?? "n/a");

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const fixed = `shots/selfshadow_fixed_${stamp}.png`;
  await page.screenshot({ path: fixed });

  // Emulate the bug: bypass the skip so the holder re-enters its shadow map.
  await page.evaluate(() => {
    const node = window.terrafront.meAvatar.torchSpot.shadow.shadowNode;
    node.skipped.has = () => false;
  });
  await page.waitForTimeout(800);
  const bugged = `shots/selfshadow_bugged_${stamp}.png`;
  await page.screenshot({ path: bugged });

  // Restore skip and turn torch off for the baseline.
  await page.evaluate(() => {
    const node = window.terrafront.meAvatar.torchSpot.shadow.shadowNode;
    node.skipped.has = function (o) { return Set.prototype.has.call(this, o); };
  });
  await page.keyboard.press('KeyF');
  await page.waitForTimeout(800);
  const off = `shots/selfshadow_off_${stamp}.png`;
  await page.screenshot({ path: off });

  console.log('pitch:', JSON.stringify(pitch));
  console.log('saved:', fixed, bugged, off);
  console.log('errors:', errors.length ? errors : 'none');
} finally {
  await browser.close();
}
