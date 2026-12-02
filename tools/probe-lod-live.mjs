// P280f: does the live LOD slider actually buy frame time? IN ONE PAGE, which
// is the only comparable measurement on this machine. Drives the real panel
// slider through its data-key, alternates the values, returns to 1.0 at the end
// to prove the baseline is reproducible within the session.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const setSlider = async (page, key, v) => {
  await page.evaluate(([k, val]) => {
    const el = document.querySelector(`input[data-key="${k}"]`);
    if (!el) throw new Error('no slider ' + k);
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, [key, v]);
  await page.waitForTimeout(1800); // ring reclassify + counter readback
};

const measure = async (page, cdp, ms = 4000) => {
  const before = await cdp.send('Performance.getMetrics');
  const t0 = Date.now();
  const frames = await page.evaluate((dur) => new Promise((resolve) => {
    let n = 0;
    const s = performance.now();
    const tick = () => {
      n++;
      if (performance.now() - s < dur) requestAnimationFrame(tick);
      else resolve(n);
    };
    requestAnimationFrame(tick);
  }), ms);
  const after = await cdp.send('Performance.getMetrics');
  const get = (m, k) => m.metrics.find((x) => x.name === k)?.value ?? 0;
  const task = get(after, 'TaskDuration') - get(before, 'TaskDuration');
  const st = await page.evaluate(() => ({
    draws: window.__laas?.stats?.drawCalls,
    tris: Math.round((window.__laas?.stats?.triangles ?? 0) / 1000),
  }));
  return { fps: +(frames / ((Date.now() - t0) / 1000)).toFixed(1), task: +((task * 1000) / frames).toFixed(2), ...st };
};

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(3500);

  for (const round of [1, 2]) {
    console.log(`\n-- round ${round}`);
    for (const v of [1, 0.7, 0.5, 0.4, 1]) {
      await setSlider(page, 'veg.lodScale', v);
      const r = await measure(page, cdp);
      console.log(`  lod ${v.toFixed(2)}  `, JSON.stringify(r));
    }
  }

  // visual record at the two extremes, for a human to judge the transition
  for (const v of [1, 0.5]) {
    await setSlider(page, 'veg.lodScale', v);
    await page.evaluate(() => window.__laas?.settle?.(6));
    await page.screenshot({ path: `D:/FastProjects/WebGPU/terrafront-laas/.shots/p280-lod-${String(v).replace('.', '')}.png` });
  }
} finally {
  await browser.close();
}
