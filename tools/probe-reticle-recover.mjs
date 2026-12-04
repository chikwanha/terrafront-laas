/**
 * P314d: does the cone (and the ring) recover after a burst?
 *
 * Hold the trigger for ~2 s, release, then sample `__tf.xhair` every 400 ms
 * for 4 s. `burst` is exposed so the decay clock can be checked directly.
 *
 *   node tools/probe-reticle-recover.mjs [weaponIndex]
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
await page.mouse.click(640, 360); // focus/pointer-lock gate before holding
await page.waitForTimeout(1200);

const read = (label) => page.evaluate((l) => {
  const x = window.__tf.xhair;
  return {
    label: l,
    gap: +x.gap.toFixed(2),
    tick: +x.tick.toFixed(2),
    burst: +x.burst.toFixed(2),
    spread: +x.spread.toFixed(5),
  };
}, label);

console.log(JSON.stringify(await read('idle')));

await page.mouse.down();
await page.waitForTimeout(2000);
console.log(JSON.stringify(await read('spray (2 s held)')));
await page.mouse.up();

for (let i = 1; i <= 10; i++) {
  await page.waitForTimeout(400);
  console.log(JSON.stringify(await read(`+${(i * 0.4).toFixed(1)}s`)));
}

await browser.close();
