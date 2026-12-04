/**
 * Fixed-pose screenshot pair: default (shared materials) vs ?ablate=vegshare.
 * Loads the first arm, records its pose, replays it for the second arm so the
 * two frames are the SAME camera — the only way to eyeball a diff.
 *
 *   node tools/probe-vegshoot.mjs [tag]
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const TAG = process.argv[2] ?? 'p313b';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

let pose = null;
for (const [name, query] of [['new', ''], ['old', 'ablate=vegshare']]) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/${query ? `?${query}` : ''}`, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(3000);
  pose = await page.evaluate(async (p) => {
    window.__laas.onTimePacket = () => {};
    window.terrafront?.freezeTruth?.(true);
    await window.__laas.setTimeOfDay(11.5);
    if (p) window.__laas.setPose(p);
    await window.__laas.settle?.(40);
    return window.__laas.getPose();
  }, pose);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `shots/${TAG}-${name}.png` });
  console.log(`${name}: shots/${TAG}-${name}.png  pose ${JSON.stringify(pose)}`);
  await page.close();
}
await browser.close();
