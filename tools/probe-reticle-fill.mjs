/**
 * P314f: do the authority's impacts actually fill the reticle circle?
 *
 * Fires a burst, then projects every impact the server reported (`__tf.shotLog`,
 * not just decals — ground hits leave no decal) into screen pixels and compares
 * that distribution with the ring radius that was on screen.
 *
 * Uniform-in-disc sampling predicts:
 *   mean |r| ≈ 0.67 × R,  p95 ≈ 0.975 × R,  max ≈ 1.00 × R, nothing outside.
 * A ring inflated by a legibility gain (the old ×4) instead shows
 *   mean ≈ 0.17 × R, max ≈ 0.25 × R — everything huddled in the centre.
 *
 *   node tools/probe-reticle-fill.mjs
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
await page.mouse.move(640, 360);
await page.mouse.click(640, 360); // focus gate
await page.waitForTimeout(800);

await page.evaluate(() => { window.__tf.shotLog.length = 0; });

await page.mouse.down();
const rings = [];
for (let i = 0; i < 16; i++) {
  await page.waitForTimeout(60);
  rings.push(await page.evaluate(() => window.__tf.xhair.gap));
}
await page.mouse.up();
await page.waitForTimeout(900);

const res = await page.evaluate(() => {
  const { camera, shotLog } = window.__tf;
  const V3 = camera.position.constructor;
  const v = new V3();
  const w = window.innerWidth;
  const h = window.innerHeight;
  const rows = [];
  for (const s of shotLog) {
    const R = s.rf !== undefined && s.rf > 0 ? s.rf : s.r;
    v.set(s.x, s.y, s.z).project(camera);
    const dx = (v.x * 0.5 + 0.5) * w - w / 2;
    const dy = (1 - (v.y * 0.5 + 0.5)) * h - h / 2;
    // P317/318: the ring is bottom-anchored, so its CENTRE is R px above the
    // aim point; compare against the radius the round was FIRED with.
    rows.push({ d: Math.hypot(dx, dy + R), r: R, dx, dy });
  }
  return rows;
});

const ratios = res.map((x) => x.d / Math.max(1e-3, x.r)).sort((a, b) => a - b);
const mean = ratios.reduce((s, x) => s + x, 0) / Math.max(1, ratios.length);
const ringMax = Math.max(...rings);
const cx = res.reduce((s, x) => s + x.dx, 0) / Math.max(1, res.length);
const cy = res.reduce((s, x) => s + x.dy, 0) / Math.max(1, res.length);
console.log(JSON.stringify({
  shots: res.length,
  ringDuringBurst: [+rings[0].toFixed(2), +ringMax.toFixed(2)],
  centroidPx: [+cx.toFixed(2), +cy.toFixed(2)],
  offsetPx: res.map((x) => +x.d.toFixed(2)),
  ringPxAtImpact: res.map((x) => +x.r.toFixed(2)),
  offsetOverRingMean: +mean.toFixed(2),
  offsetOverRingP95: +(ratios[Math.floor(ratios.length * 0.95)] ?? 0).toFixed(2),
  offsetOverRingMax: +(ratios[ratios.length - 1] ?? 0).toFixed(2),
  outsideCount: ratios.filter((x) => x > 1.25).length,
}));
console.log('offsets(px):', res.map((x) => `${x.dx.toFixed(1)},${x.dy.toFixed(1)}`).join('  '));

await browser.close();
