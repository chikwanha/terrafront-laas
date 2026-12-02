// P280g: THE measurement that was missing. Every earlier perf probe stopped at
// __laas.ready, which is the MAIN MENU — the frame it timed was a静态 backdrop
// behind the title card, not gameplay. (The menu card is opaque enough that
// this was invisible in the numbers, and it is why "the same configuration"
// read 27 and 45 fps on different days.) Click #play first, then measure.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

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

const setSlider = async (page, key, v) => {
  await page.evaluate(([k, val]) => {
    const el = document.querySelector(`input[data-key="${k}"]`);
    if (!el) throw new Error('no slider ' + k);
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, [key, v]);
  await page.waitForTimeout(1500);
};

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);

  await page.click('#play');
  await page.waitForTimeout(3000);
  const inGame = await page.evaluate(() => !document.getElementById('overlay')?.classList.contains('hidden') === false);
  console.log('menu dismissed:', inGame);

  console.log('\n--- in game, forests on/off (same page, alternating)');
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => { window.__laasDbg.forests.group.visible = true; });
    await page.waitForTimeout(700);
    console.log('  forests on  ', JSON.stringify(await measure(page, cdp)));
    await page.evaluate(() => { window.__laasDbg.forests.group.visible = false; });
    await page.waitForTimeout(700);
    console.log('  forests off ', JSON.stringify(await measure(page, cdp)));
  }
  await page.evaluate(() => { window.__laasDbg.forests.group.visible = true; });
  await page.waitForTimeout(700);

  console.log('\n--- in game, vegetation LOD distance');
  for (const v of [1, 0.7, 0.5, 0.4, 1]) {
    await setSlider(page, 'veg.lodScale', v);
    console.log(`  lod ${v.toFixed(2)}  `, JSON.stringify(await measure(page, cdp)));
  }

  console.log('\n--- in game, shadow caster cascades');
  for (const c of [4, 2, 1, 0, 4]) {
    await page.evaluate((n) => window.__laasDbg.forests.setCasterCascades(n), c);
    await page.waitForTimeout(1200);
    console.log(`  cascades ${c}  `, JSON.stringify(await measure(page, cdp)));
  }

  await page.evaluate(() => window.__laas?.settle?.(6));
  await page.screenshot({ path: 'D:/FastProjects/WebGPU/terrafront-laas/.shots/p280-ingame.png' });
} finally {
  await browser.close();
}
