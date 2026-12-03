// P282: does the depth prepass still pay for itself on this machine?
// The twins cost 82 extra submissions/frame. Toggling them requires flipping the
// color material back to LessEqualDepth at the same time (EQUAL without a depth
// writer = holes), so this probe does both, in one page.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(3000);

await page.evaluate(() => {
  const f = window.__laasDbg.forests;
  // stash the EQEQUAL materials so we can restore
  window.__pp = {
    mats: f.group.children
      .filter((m) => m.isMesh && m.material && m.material.depthFunc === 4) // EqualDepth
      .map((m) => m.material),
  };
});

const sample = async () => {
  const b = await cdp.send('Performance.getMetrics');
  const t0 = Date.now();
  const frames = await page.evaluate(() => new Promise((r) => {
    let n = 0; const s = performance.now();
    const tick = () => { n++; if (performance.now() - s < 3500) requestAnimationFrame(tick); else r(n); };
    requestAnimationFrame(tick);
  }));
  const a = await cdp.send('Performance.getMetrics');
  const g = (m, k) => m.metrics.find((x) => x.name === k)?.value ?? 0;
  const sec = (Date.now() - t0) / 1000;
  const fps = frames / sec;
  return { fps: +fps.toFixed(1), frameMs: +(1000 / fps).toFixed(1), cpuMs: +((((g(a, 'TaskDuration') - g(b, 'TaskDuration')) * 1000) / frames)).toFixed(2) };
};

const setPrepass = async (on) => page.evaluate((v) => {
  const f = window.__laasDbg.forests;
  f.prepassGroup.visible = v;
  for (const m of window.__pp.mats) m.depthFunc = v ? 4 : 3; // Equal vs LessEqual
  for (const m of window.__pp.mats) m.needsUpdate = true;
}, on);

console.log('materials on EQUAL:', await page.evaluate(() => window.__pp.mats.length));

for (let i = 0; i < 2; i++) {
  await setPrepass(true);
  await page.waitForTimeout(1400);
  console.log('prepass ON ', JSON.stringify(await sample()));
  await setPrepass(false);
  await page.waitForTimeout(1400);
  console.log('prepass OFF', JSON.stringify(await sample()));
}
await setPrepass(true);

// caster cascade cost, same page
for (const n of [4, 3, 2, 1]) {
  await page.evaluate((c) => window.__laasDbg.forests.setCasterCascades(c), n);
  await page.waitForTimeout(1400);
  console.log(`casters=${n}   `, JSON.stringify(await sample()));
}
await page.evaluate(() => window.__laasDbg.forests.setCasterCascades(4));

await browser.close();
