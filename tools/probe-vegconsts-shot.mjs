/**
 * Pixel-identity check for P313b: hide every rock draw (geometry carries the
 * `rmoss` vertex constant) and the same for deadwood (`wdim`), screenshotting
 * each state at ONE fixed pose inside one page load.
 *
 *   node tools/probe-vegconsts-shot.mjs [tag]
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const TAG = process.argv[2] ?? 'vegconsts';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(2500);
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(11.5);
  window.__laas.setPose({ p: [52.73, 233.21, -234.32], yaw: 0, pitch: 0.26 });
  await window.__laas.settle?.(40);
});

const toggle = (attr, on) => page.evaluate(([a, v]) => {
  let n = 0;
  const walk = (o) => {
    for (const c of o.children ?? []) {
      if (c.isMesh && c.geometry?.attributes?.[a]) { c.visible = v; n++; }
      walk(c);
    }
  };
  walk(window.__laasDbg.forests.group);
  return n;
}, [attr, on]);

for (const [tag, attr] of [['noc', null], ['norocks', 'rmoss'], ['nowood', 'wdim']]) {
  if (attr) {
    const n = await toggle(attr, false);
    await page.waitForTimeout(900);
    await page.screenshot({ path: `shots/${TAG}-${tag}.png` });
    console.log(`${tag}: hid ${n} meshes -> shots/${TAG}-${tag}.png`);
    await toggle(attr, true);
  } else {
    await page.waitForTimeout(900);
    await page.screenshot({ path: `shots/${TAG}-${tag}.png` });
    console.log(`${tag}: shots/${TAG}-${tag}.png`);
  }
}
await browser.close();
