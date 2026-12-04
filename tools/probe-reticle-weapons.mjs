/**
 * Weapon ladder check for the P314 reticle: idle gap per gun (switch fully
 * settles), plus a shotgun spray frame — the widest cone in the game, so this
 * is where a bad mapping would show up (either absurd or shrinking).
 *
 *   node tools/probe-reticle-weapons.mjs [tag]
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const TAG = process.argv[2] ?? 'wep';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(2000);
await page.mouse.move(640, 360);

const read = () => page.evaluate(() => ({
  weapon: document.getElementById('ammo-name')?.textContent,
  gap: +window.__tf.xhair.gap.toFixed(2),
  spread: +window.__tf.xhair.spread.toFixed(5),
}));

for (const [key, expect] of [['Digit1', 'CARBINE'], ['Digit2', 'MARKSMAN'], ['Digit3', 'SMG'], ['Digit4', 'BREACH']]) {
  await page.keyboard.press(key);
  await page.waitForTimeout(2500);
  console.log(`${expect.padEnd(9)}`, JSON.stringify(await read()));
}

// widest case: shotgun standing + one shell (pellet cone is in the radius)
await page.keyboard.press('Digit4');
await page.waitForTimeout(2500);
console.log('shotgun   ', JSON.stringify(await read()));
await page.mouse.down();
await page.waitForTimeout(500);
console.log('sg fire   ', JSON.stringify(await read()));
await page.screenshot({ path: `shots/${TAG}-sgspray.png`, clip: { x: 640 - 90, y: 360 - 90, width: 180, height: 180 } });
await page.mouse.up();
await browser.close();
