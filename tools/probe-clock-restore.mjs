/** Does exiting the editor give the ROOM clock back, or only the local one? */
import { chromium } from 'playwright';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const health = async () => (await (await fetch(`${BASE}/health`)).json()).dayNight;

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForTimeout(1000);

await page.evaluate(() => window.terrafront.net.sendTime({ h: 7, s: 1, a: true }));
await page.waitForTimeout(900);
console.log('after set     :', JSON.stringify(await health()));

await page.keyboard.press('KeyG');
await page.waitForTimeout(1000);
console.log('in editor     :', JSON.stringify(await health()));

await page.keyboard.press('KeyG');
await page.waitForTimeout(1200);
console.log('after exit    :', JSON.stringify(await health()));
console.log('client clock  :', await page.evaluate(() => window.__laasMapEditor.debugState().clock));
await browser.close();
