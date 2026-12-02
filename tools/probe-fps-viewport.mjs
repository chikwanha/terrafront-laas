// P278: is the 28–42 fps a pixel cost or a per-frame CPU cost?
// Same world, two viewports. If halving the resolution restores 60 fps the
// bottleneck is fill/bandwidth (post-processing, shadows, water); if the frame
// time stays flat the cost is per-frame work (draw calls, JS, culling).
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
    else resolve({ fps: +(frames / ((performance.now() - t0) / 1000)).toFixed(1) });
  };
  requestAnimationFrame(step);
}), ms);

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);

  const diag = await page.evaluate(() => {
    const d = window.__laas?.diag;
    return d ? { vendor: d.vendor, architecture: d.architecture, device: d.device, description: d.description } : null;
  });
  console.log('gpu:', JSON.stringify(diag));

  for (const [w, h] of [[960, 540], [640, 360], [480, 270], [1280, 720]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(1200);
    const r = await measure(page, 4000);
    const counters = await page.evaluate(() => {
      const c = window.__laas?.stats;
      return c ? { draws: c.drawCalls, tris: c.triangles, frameMs: +c.frameMs.toFixed(1), p95: +c.frameMsP95.toFixed(1) } : null;
    });
    console.log(`${w}x${h}: ${r.fps} fps  ${JSON.stringify(counters)}`);
  }
} finally {
  await browser.close();
}
