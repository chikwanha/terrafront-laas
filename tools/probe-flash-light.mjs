// P259 verification: muzzle flash + tracer lamps must illuminate the
// environment again (darkness driver was never ported — gate stayed 0).
// Night scene, sustained fire; poll the local flash lamp's intensity and
// screenshot the lit ground. Remote (tracer) illumination shares the same
// driver, so a working flash gate implies the tracer lamp gate too.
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
  // Open ground + deep night so the flash pool reads.
  await page.evaluate(() => window.terrafront.teleport(30, 40));
  await page.evaluate(() => window.terrafront.net.sendTime({ h: 22.5, s: 0 }));
  await page.waitForTimeout(2000);
  // Pitch down a bit so the flash-lit ground is in view.
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(640, 380 + i * 20);
    await page.waitForTimeout(40);
  }

  // Poll the flash PointLight while firing full-auto.
  await page.evaluate(() => {
    window.__flash = { samples: 0, maxIntensity: 0 };
    const av = window.terrafront.meAvatar;
    const light = av.muzzleFx.light;
    if (!light) { window.__flash.fail = 'no light on muzzleFx'; return; }
    window.__flashPoll = setInterval(() => {
      const f = window.__flash;
      f.samples++;
      f.maxIntensity = Math.max(f.maxIntensity, light.intensity);
    }, 16);
  });
  await page.mouse.down();
  await page.waitForTimeout(700);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const shot = `shots/flashlight_${stamp}.png`;
  await page.screenshot({ path: shot });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const flash = await page.evaluate(() => {
    clearInterval(window.__flashPoll);
    return window.__flash;
  });
  console.log('flash lamp:', JSON.stringify(flash));
  console.log('saved:', shot);
  console.log('errors:', errors.length ? errors : 'none');
} finally {
  await browser.close();
}
