// Regression probe: the FIRST body-hit blood burst must not cost a long frame.
//
// The report is "the first shotgun hit always hitches". A shell lands nine
// pellets, each spawning one mist + two droplets = 27 cards, all from the blood
// pool (tracers.ts, P372). `warmupFx` only ever calls impact(..., body:false),
// so the blood node graph (its own fadePow literal) is drawn for the first time
// on that hit. This script measures 30 rAF intervals before and after a
// simulated 9-pellet burst, twice — the second burst should be smooth if the
// cost is a one-time pipeline compile.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const sample = (page) => page.evaluate(() => new Promise((resolve) => {
  const d = [];
  const tasks = [];
  const obs = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) tasks.push(+e.duration.toFixed(1));
  });
  try { obs.observe({ entryTypes: ['longtask'] }); } catch { /* older chrome */ }
  let last = performance.now();
  const tick = () => {
    const t = performance.now();
    d.push(t - last);
    last = t;
    if (d.length < 30) requestAnimationFrame(tick);
    else { obs.disconnect(); resolve({ d: d.map((v) => +v.toFixed(1)), tasks }); }
  };
  requestAnimationFrame(tick);
}));

const burst = (page) => page.evaluate(() => {
  const t = window.terrafront.tracers;
  // 3 m in front of the camera, in the open: 9 pellets x (mist + 2 droplets).
  const cam = window.__tf.camera;
  const p = cam.position.clone();
  const dir = cam.getWorldDirection(p.clone()).clone();
  p.addScaledVector(dir, 3);
  const t0 = performance.now();
  for (let i = 0; i < 9; i++) t.impact(p, true, 0);
  return +(performance.now() - t0).toFixed(2);
});

const stat = (label, r) => {
  const { d, tasks } = r;
  const sorted = [...d].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const max = sorted[sorted.length - 1];
  const over25 = d.filter((v) => v > 25).length;
  console.log(`${label}  median ${med.toFixed(1)} ms  max ${max.toFixed(1)} ms  frames>25ms ${over25}`
    + (tasks.length ? `  longtasks ${tasks.length}: ${tasks.join(',')}` : '  longtasks 0'));
  return max;
};

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text()); });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2000);
  const play = await page.$('#play');
  if (play) await play.click();
  await page.waitForTimeout(4000);
  await page.waitForFunction(() => window.terrafront?.tracers, null, { timeout: 60000 });
  await page.evaluate(() => { window.terrafront.freezeTruth(true); window.terrafront.teleport(0, 0); });
  await page.waitForTimeout(1500);

  stat('baseline   ', await sample(page));
  console.log('  impact() call cost:', await burst(page), 'ms');
  const first = stat('first burst', await sample(page));

  await page.waitForTimeout(1800); // let the 27 cards expire back into the pool
  console.log('  impact() call cost:', await burst(page), 'ms');
  const second = stat('second burst', await sample(page));

  // PASS = no first-use penalty. Before P406 this was 144 ms vs 25 ms: the
  // blood pool's pipelines were built inside the player's first shell.
  const cold = first > second * 1.6 && first > 30;
  console.log(cold
    ? `FAIL: first blood burst pays ${first.toFixed(0)} ms vs ${second.toFixed(0)} ms — pool not warmed`
    : `PASS: first ${first.toFixed(0)} ms ~ second ${second.toFixed(0)} ms — no first-use compile`);
  process.exitCode = cold ? 1 : 0;
} finally {
  await browser.close();
}
