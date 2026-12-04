/**
 * P314g: does the ballistic solve put long-range impacts ON the reticle?
 *
 * Before P314g the server fired along muzzle→sight-point as a straight line, so
 * at 400–500 m gravity dragged the whole group ~2.7 m low — about 8 ring radii
 * below the crosshair. The solve raises the barrel so the arc crosses the aim
 * point, and the spread is applied as a metre offset in the plane through that
 * point.
 *
 * This probe hunts for a long sight line, fires singles, and reports where the
 * impacts land in screen pixels relative to the crosshair centre.
 *
 *   node tools/probe-reticle-far.mjs
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(2500);
await page.mouse.click(640, 360);
await page.waitForTimeout(600);

// Hunt for the longest sight line available from a handful of vantage points.
const best = await page.evaluate(async () => {
  const l = window.__laas;
  const qa = window.terrafront;
  const spots = [[200, 200], [0, 0], [420, 300], [-260, 460], [700, -200]];
  let top = { p: null, yaw: 0, pitch: 0, dist: 0 };
  for (const [x, z] of spots) {
    qa.teleport(x, z);
    await new Promise((r) => requestAnimationFrame(r));
    const y = window.__tf.me.y;
    for (let i = 0; i < 12; i++) {
      const yaw = (i / 12) * Math.PI * 2;
      for (const pitch of [-0.02, -0.05, -0.09, -0.14]) {
        l.setPose({ p: [x, y, z], yaw, pitch });
        await new Promise((r) => requestAnimationFrame(r));
        await new Promise((r) => requestAnimationFrame(r));
        const d = window.__tf.xhair.dist;
        if (d > top.dist) top = { p: [x, z], yaw, pitch, dist: d };
      }
    }
  }
  qa.teleport(top.p[0], top.p[1]);
  await new Promise((r) => requestAnimationFrame(r));
  top.y = window.__tf.me.y;
  l.setPose({ p: [top.p[0], top.y, top.p[1]], yaw: top.yaw, pitch: top.pitch });
  return top;
});
await page.waitForTimeout(900);

const rows = [];
for (let i = 0; i < 6; i++) {
  await page.evaluate(() => { window.__tf.shotLog.length = 0; });
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(700);
  const row = await page.evaluate(() => {
    const { camera, shotLog, xhair } = window.__tf;
    if (!shotLog.length) return null;
    const s = shotLog[shotLog.length - 1];
    const V3 = camera.position.constructor;
    const v = new V3();
    v.set(s.x, s.y, s.z).project(camera);
    const w = window.innerWidth;
    const h = window.innerHeight;
    return {
      dx: +((v.x * 0.5 + 0.5) * w - w / 2).toFixed(2),
      dy: +((1 - (v.y * 0.5 + 0.5)) * h - h / 2).toFixed(2),
      r: +s.r.toFixed(2),
      dist: +xhair.dist.toFixed(0),
    };
  });
  if (row) rows.push(row);
}

const mean = (k) => +(rows.reduce((s, x) => s + x[k], 0) / Math.max(1, rows.length)).toFixed(2);
console.log(JSON.stringify({
  vantage: best.p, aimDist: best.dist.toFixed(0),
  shots: rows.length,
  centroidPx: [mean('dx'), mean('dy')],
  rows,
}));

await page.screenshot({ path: 'shots/p314g-far.png' });
await browser.close();
