// P278: the trees are the whole frame (86 draws @ 66 fps vs 736 draws @ 22 fps
// with forests on). The shadow pass re-draws the tree groups once per cascade,
// so the cheapest real knob is how many cascades get tree casters.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const measure = (page, ms) => page.evaluate((dur) => new Promise((resolve) => {
  const t0 = performance.now();
  let frames = 0;
  const step = () => {
    frames++;
    if (performance.now() - t0 < dur) requestAnimationFrame(step);
    else {
      const s = window.__laas?.stats;
      resolve({ fps: +(frames / ((performance.now() - t0) / 1000)).toFixed(1), draws: s?.drawCalls, tris: s?.triangles });
    }
  };
  requestAnimationFrame(step);
}), ms);

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);

  console.log('baseline', JSON.stringify(await measure(page, 3000)));
  for (const n of [4, 3, 2, 1, 0]) {
    const applied = await page.evaluate((v) => {
      const f = window.__laasDbg?.forests;
      if (!f?.setCasterCascades) return 'no-api';
      const got = f.setCasterCascades(v);
      return got;
    }, n);
    await page.waitForTimeout(700);
    console.log(`casters=${n} (api=${JSON.stringify(applied)})`, JSON.stringify(await measure(page, 3000)));
  }
} finally {
  await browser.close();
}
