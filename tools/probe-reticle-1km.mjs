/**
 * P321 — long-range impacts at the NEW 1 km sight-ray cap.
 *
 * probe-reticle-far.mjs was written when the ray stopped at 420 m, so it happily
 * picks a "vantage" whose 1000 m ray never touches ground and then measures an
 * overshoot kilometres away. This one requires a GROUND hit between 650 and
 * 990 m: the round must come down inside the circle on terrain that far away.
 *
 *   node tools/probe-reticle-1km.mjs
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

const best = await page.evaluate(async () => {
  const l = window.__laas;
  const qa = window.terrafront;
  const spots = [[0, 0], [200, 200], [-260, 460], [420, 300], [700, -200], [-700, 100], [900, 500]];
  let top = { p: null, yaw: 0, pitch: 0, dist: 0 };
  for (const [x, z] of spots) {
    qa.teleport(x, z);
    await new Promise((r) => requestAnimationFrame(r));
    const y = window.__tf.me.y;
    for (let i = 0; i < 16; i++) {
      const yaw = (i / 16) * Math.PI * 2;
      for (const pitch of [-0.005, -0.012, -0.02, -0.03, -0.05]) {
        l.setPose({ p: [x, y, z], yaw, pitch });
        for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
        const d = window.__tf.xhair.dist;
        if (d > 650 && d < 990 && d > top.dist) top = { p: [x, z], yaw, pitch, dist: d };
      }
    }
  }
  if (!top.p) return null;
  qa.teleport(top.p[0], top.p[1]);
  await new Promise((r) => requestAnimationFrame(r));
  top.y = window.__tf.me.y;
  l.setPose({ p: [top.p[0], top.y, top.p[1]], yaw: top.yaw, pitch: top.pitch });
  return top;
});
if (!best) {
  console.log('NO GROUND VANTAGE 650..990 m FOUND');
  await browser.close();
  process.exit(0);
}
await page.waitForTimeout(1200);

const rows = [];
for (let i = 0; i < 8; i++) {
  await page.evaluate(() => { window.__tf.shotLog.length = 0; });
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.up();
  await page.waitForTimeout(650);
  const row = await page.evaluate(() => {
    const { camera, shotLog, xhair, me } = window.__tf;
    if (!shotLog.length) return null;
    const s = shotLog[shotLog.length - 1];
    const V3 = camera.position.constructor;
    const v = new V3();
    v.set(s.x, s.y, s.z).project(camera);
    const w = window.innerWidth;
    const h = window.innerHeight;
    const d = Math.hypot(s.x - me.x, s.z - me.z);
    return {
      dx: +((v.x * 0.5 + 0.5) * w - w / 2).toFixed(2),
      dy: +((1 - (v.y * 0.5 + 0.5)) * h - h / 2).toFixed(2),
      r: +s.r.toFixed(2),
      dist: +d.toFixed(0),
      aim: +xhair.dist.toFixed(0),
    };
  });
  if (row) rows.push(row);
}

const mean = (k) => +(rows.reduce((s, x) => s + x[k], 0) / Math.max(1, rows.length)).toFixed(2);
console.log(JSON.stringify({
  vantage: best.p, aimDist: +best.dist.toFixed(0),
  shots: rows.length,
  centroidPx: [mean('dx'), mean('dy')],
  spreadPx: [+Math.min(...rows.map((r) => r.dy)).toFixed(2), +Math.max(...rows.map((r) => r.dy)).toFixed(2)],
  rows,
}));

await page.screenshot({ path: 'shots/p321-1km.png' });
await browser.close();
