/**
 * Reproduce the user report: "playing, press G, nothing happens".
 * Difference from probe-editor.mjs: this one first CLICKS the canvas so the
 * pointer is locked and the game is in its normal play state, exactly like a
 * hand on the mouse, then presses G. It also prints every keydown the page
 * actually receives, so a swallowed event is visible instead of guessed.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => console.log(`[page:${m.type()}]`, m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });

// Instrument: record keydowns as the page sees them.
await page.evaluate(() => {
  window.__keys = [];
  addEventListener('keydown', (e) => {
    window.__keys.push({ code: e.code, target: e.target?.tagName ?? String(e.target), active: document.activeElement?.tagName });
  }, true);
});

const state = () => page.evaluate(() => ({
  hasEditor: Boolean(window.__laasMapEditor),
  active: window.__laasMapEditor?.active ?? null,
  locked: Boolean(document.pointerLockElement),
  activeEl: document.activeElement?.tagName ?? null,
  keys: window.__keys,
}));

console.log('before click:', JSON.stringify(await state()));

// Click canvas → pointer lock, i.e. the state the user is in while playing.
await page.mouse.click(640, 360);
await page.waitForTimeout(400);
console.log('after click :', JSON.stringify(await state()));

await page.keyboard.press('KeyG');
await page.waitForTimeout(600);
console.log('after G     :', JSON.stringify(await state()));

await page.screenshot({ path: 'shots/g-live.png' });
await browser.close();
