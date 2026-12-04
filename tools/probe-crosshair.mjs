/**
 * Watch the crosshair: --gap, the ring's computed box, tick offsets, and the
 * spread inputs, while standing / walking / firing.
 *
 *   node tools/probe-crosshair.mjs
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

const snap = (label) => page.evaluate((l) => {
  const el = document.getElementById('crosshair');
  const cs = getComputedStyle(el);
  const before = getComputedStyle(el, '::before');
  const tick = getComputedStyle(el.querySelector('i'), null);
  return {
    label: l,
    gap: cs.getPropertyValue('--gap').trim(),
    inline: el.style.getPropertyValue('--gap'),
    ring: `${before.width} x ${before.height} @ ${before.left},${before.top}`,
    tickTop: tick.top,
    tickLeft: tick.left,
    box: `${cs.width} x ${cs.height}`,
  };
}, label);

console.log(JSON.stringify(await snap('idle')));

await page.keyboard.down('KeyW');
await page.waitForTimeout(1200);
console.log(JSON.stringify(await snap('walking (W)')));
await page.keyboard.up('KeyW');
await page.waitForTimeout(800);

// fire a burst
await page.mouse.move(640, 360);
await page.mouse.down();
await page.waitForTimeout(900);
console.log(JSON.stringify(await snap('firing')));
await page.mouse.up();
await page.waitForTimeout(1200);

// ADS
await page.keyboard.down('Shift');
await page.waitForTimeout(200);
console.log(JSON.stringify(await snap('shift?')));
await page.keyboard.up('Shift');

await browser.close();
