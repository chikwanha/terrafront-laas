/** Does G still work while the pointer is actually locked? (real play state) */
import { chromium } from 'playwright';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });

const st = () => page.evaluate(() => ({
  locked: Boolean(document.pointerLockElement),
  lockEl: document.pointerLockElement?.id ?? null,
  active: window.__laasMapEditor?.active ?? null,
  overlay: document.getElementById('overlay')?.className ?? null,
}));

console.log('start   :', JSON.stringify(await st()));
for (let i = 0; i < 3; i += 1) {
  await page.mouse.click(640, 360);
  await page.waitForTimeout(500);
  console.log(`click ${i + 1}:`, JSON.stringify(await st()));
}
await page.keyboard.press('KeyG');
await page.waitForTimeout(800);
console.log('after G :', JSON.stringify(await st()));
await page.screenshot({ path: 'shots/g-lock.png' });
await browser.close();
