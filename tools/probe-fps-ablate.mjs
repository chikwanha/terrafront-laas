// P278: where do the 35 ms go? One page load, then toggle the big consumers
// through the live debug handles and re-measure. Resolution was already ruled
// out (480x270 is as slow as 960x540), so this is geometry / passes.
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
      resolve({
        fps: +(frames / ((performance.now() - t0) / 1000)).toFixed(1),
        draws: s?.drawCalls, tris: s?.triangles,
      });
    }
  };
  requestAnimationFrame(step);
}), ms);

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);

  const base = await measure(page, 3500);
  console.log('baseline          ', JSON.stringify(base));

  const cases = [
    ['no canopyShell', () => { window.__laasDbg.canopyShell.visible = false; }],
    ['no terrainFarShell', () => { window.__laasDbg.terrainFarShell.visible = false; }],
    ['no forests', () => { window.__laasDbg.forests.group.visible = false; }],
    ['no water', () => { if (window.__laasDbg.water?.mesh) window.__laasDbg.water.mesh.visible = false; }],
    ['no sun shadow', () => { window.__laasDbg.sunSky.sun.castShadow = false; }],
  ];
  for (const [name, fn] of cases) {
    await page.evaluate(fn);
    await page.waitForTimeout(900);
    console.log(name.padEnd(18), JSON.stringify(await measure(page, 3000)));
  }
} finally {
  await browser.close();
}
