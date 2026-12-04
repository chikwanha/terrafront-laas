/**
 * P323 — the cone as an itemised MOA budget, verified in the live build.
 *
 *   node tools/probe-cone-moa.mjs
 *
 * For each weapon: stand still, then walk, then dump a magazine, and read the
 * budget the game itself prints (`__tf.xhair.disp`, in MOA) plus the drawn
 * radius in px. Sanity targets: standing 5-10 MOA (owner's reference band),
 * a full walk ~3-4x standing, and the panel's numbers matching the circle.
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
await page.mouse.click(640, 360);
await page.waitForTimeout(400);

const read = () => page.evaluate(() => {
  const x = window.__tf.xhair;
  return { gap: +x.gap.toFixed(2), burst: +x.burst.toFixed(2), ...x.disp };
});
const fmt = (r) => `total ${r.total.toFixed(2)} MOA (枪 ${r.mech.toFixed(2)} · 持 ${r.hold.toFixed(2)}`
  + ` · 呼吸 ${r.breath >= 0 ? '+' : ''}${r.breath.toFixed(2)} · 移 ${r.move.toFixed(2)}`
  + ` · 后坐 ${r.recoil.toFixed(2)})  ${r.gap} px`;

for (const [slot, name] of [['Digit1', 'carbine'], ['Digit2', 'rifle'], ['Digit3', 'smg']]) {
  await page.keyboard.press(slot);
  await page.waitForTimeout(1200);
  console.log(`--- ${name} ---`);
  console.log('standing ', fmt(await read()));
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(900);
  console.log('walking  ', fmt(await read()));
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(900);
  await page.mouse.down();
  await page.waitForTimeout(1050);
  console.log('spray    ', fmt(await read()));
  await page.mouse.up();
  await page.waitForTimeout(1500);
}

await page.keyboard.press('F1');
await page.waitForTimeout(800);
await page.screenshot({ path: 'shots/p323-cone-moa.png' });
await browser.close();
