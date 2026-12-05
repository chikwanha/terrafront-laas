/**
 * CPU-side frame attribution (no screenshots, no ablations yet).
 *
 * engine.frame() writes `stats.counters['cpu.updateMs100']` and
 * `['cpu.submitMs100']` (milliseconds × 100) every frame, so the split between
 * "game logic" and "three encode/submit" is directly readable. This probe
 * samples them for a few seconds in a few states and prints the medians.
 *
 * Run: node tools/probe-cpu-split.mjs
 */
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });

  await page.goto(`${URL_BASE}/`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);
  await page.click('#play');
  await page.waitForTimeout(600);
  await page.mouse.click(512, 288);
  await page.evaluate(() => {
    window.terrafront.net.sendTime({ h: 11, s: 0, a: false });
    window.__laas.onTimePacket?.({
      h: 11, s: 0, lat: Number.NaN, d: Number.NaN, a: 0, az: Number.NaN, el: Number.NaN,
    });
  });
  await page.waitForTimeout(4000);

  const sample = (ms) => page.evaluate((dur) => new Promise((resolve) => {
    const up = [];
    const sub = [];
    const frames = [];
    const t0 = performance.now();
    const step = () => {
      const s = window.__laas?.stats;
      const c = s?.counters ?? {};
      up.push((c.cpu.updateMs100 ?? 0) / 100);
      sub.push((c.cpu.submitMs100 ?? 0) / 100);
      frames.push(s?.frameMs ?? 0);
      if (performance.now() - t0 < dur) requestAnimationFrame(step);
      else {
        const med = (a) => { const b = [...a].sort((x, y) => x - y); return +(b[Math.floor(b.length / 2)] ?? 0).toFixed(2); };
        const avg = (a) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(2);
        resolve({
          frames: up.length,
          updateMed: med(up), updateAvg: avg(up),
          submitMed: med(sub), submitAvg: avg(sub),
          frameMed: med(frames), frameP95: +([...frames].sort((x, y) => x - y)[Math.floor(frames.length * 0.95)] ?? 0).toFixed(2),
        });
      }
    };
    requestAnimationFrame(step);
  }), ms);

  const out = {};
  out.water = await sample(4000);

  await page.evaluate(() => { window.__laasDbg.water.group.visible = false; });
  await page.waitForTimeout(600);
  out.noWater = await sample(3000);
  await page.evaluate(() => { window.__laasDbg.water.group.visible = true; });
  await page.waitForTimeout(400);

  // nothing but the scene: hide the heavy vegetation groups too
  await page.evaluate(() => {
    const d = window.__laasDbg;
    if (d.forests?.group) d.forests.group.visible = false;
    if (d.canopyShell) d.canopyShell.visible = false;
    if (d.terrainFarShell) d.terrainFarShell.visible = false;
    d.water.group.visible = false;
  });
  await page.waitForTimeout(600);
  out.bareScene = await sample(3000);

  console.log(JSON.stringify({ out, errors }, null, 2));
} finally {
  await browser.close();
}
