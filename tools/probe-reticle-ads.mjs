/**
 * Does ADS actually reach the reticle? Reads body.aiming, camera boom, the
 * spread it produces and the drawn gap while the right button is held.
 *
 *   node tools/probe-reticle-ads.mjs
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(2500);
await page.mouse.move(640, 360);

const read = () => page.evaluate(() => ({
  aimingClass: document.body.classList.contains('aiming'),
  gap: +window.__tf.xhair.gap.toFixed(2),
  spread: +window.__tf.xhair.spread.toFixed(5),
  dist: +window.__tf.xhair.dist.toFixed(0),
  weapon: document.getElementById('ammo-name')?.textContent,
}));

console.log('idle ', JSON.stringify(await read()));
await page.mouse.down({ button: 'right' });
await page.waitForTimeout(600);
console.log('rmb  ', JSON.stringify(await read()));
await page.waitForTimeout(600);
console.log('rmb+ ', JSON.stringify(await read()));
await page.mouse.up({ button: 'right' });
await page.waitForTimeout(600);
console.log('rel  ', JSON.stringify(await read()));

// digit keys to see per-weapon rest sizes
for (const [key, label] of [['Digit2', 'rifle'], ['Digit4', 'shotgun'], ['Digit1', 'carbine']]) {
  await page.keyboard.press(key);
  await page.waitForTimeout(900);
  console.log(label.padEnd(8), JSON.stringify(await read()));
}
await browser.close();
