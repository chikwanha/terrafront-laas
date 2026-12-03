// P283: structural proof instead of a pixel diff (this scene's frame-to-frame
// drift makes screenshot comparison meaningless — the control arm read 90%).
// With the twins gone, NOTHING may be left on depthFunc=EQUAL: EQUAL without a
// depth writer is the only way a prepass removal can punch holes.
import { chromium } from 'playwright';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const browser = await chromium.launch({ headless: false, executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(3000);
console.log(await page.evaluate(() => {
  const f = window.__laasDbg.forests;
  const main = f.group.children.filter((m) => m.isMesh && !m.castShadow);
  const equal = main.filter((m) => m.material && m.material.depthFunc === 4);
  const wroteDepth = main.filter((m) => m.material && m.material.depthWrite === false);
  return {
    mainViewDraws: main.length,
    prepassTwins: f.prepassGroup.children.length,
    materialsOnEQUAL: equal.length,          // must be 0
    materialsNotWritingDepth: wroteDepth.length, // must be 0
    alphaTestDraws: main.filter((m) => m.material && m.material.alphaTest > 0).length,
  };
}));
await page.screenshot({ path: '.shots/p283-prepass-off.png' });
await browser.close();
