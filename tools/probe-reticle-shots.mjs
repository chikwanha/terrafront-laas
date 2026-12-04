/**
 * P314 reticle proof shots: idle / walking / ADS / spray, 3x DPR crops around
 * the screen centre, plus the numbers behind each frame.
 *
 *   node tools/probe-reticle-shots.mjs [tag]
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const TAG = process.argv[2] ?? 'ret';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 3,
});
const page = await ctx.newPage();
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(2500);
await page.mouse.move(640, 360);

const shot = async (name) => {
  const n = await page.evaluate(() => ({ ...window.__tf.xhair }));
  await page.screenshot({
    path: `shots/${TAG}-${name}.png`,
    clip: { x: 640 - 70, y: 360 - 70, width: 140, height: 140 },
  });
  console.log(`${name}: gap ${n.gap.toFixed(2)}px  spread ${n.spread.toFixed(5)} rad  restGainK ${n.gain.toFixed(1)}  dist ${n.dist.toFixed(0)}m`);
};

await shot('idle');

await page.keyboard.down('KeyW');
await page.waitForTimeout(1500);
await shot('walk');
await page.keyboard.up('KeyW');
await page.waitForTimeout(700);

await page.mouse.down({ button: 'right' }); // ADS
await page.waitForTimeout(900);
await shot('ads');
await page.mouse.up({ button: 'right' });
await page.waitForTimeout(700);

await page.mouse.down();
await page.waitForTimeout(900);
await shot('spray');
await page.mouse.up();

await browser.close();
