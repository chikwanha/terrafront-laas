/** Why did the clock not move? Talk to the net layer directly. */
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

console.log(await page.evaluate(() => {
  const g = window.terrafront;
  return {
    hasNet: Boolean(g?.net),
    netKeys: g?.net ? Object.getOwnPropertyNames(Object.getPrototypeOf(g.net)) : [],
    ws: g?.net?.ws?.readyState ?? null,
  };
}));

console.log(await page.evaluate(() => {
  const net = window.terrafront.net;
  const out = { sent: false, err: null };
  try { net.sendTime({ h: 12, s: 0, a: true }); out.sent = true; } catch (e) { out.err = String(e); }
  return out;
}));

await page.waitForTimeout(1500);
console.log('client clock:', await page.evaluate(() => window.__laasMapEditor.debugState().clock));
console.log('server clock:', await (await fetch(`${BASE}/health`)).json().then((h) => h.dayNight));
await browser.close();
