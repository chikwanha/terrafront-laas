/**
 * P321 — breathing back on the RADIUS channel, and the 1 km sight ray.
 *
 *   node tools/probe-breath-radius.mjs
 *
 * 1. Standing still, sample `--gap` for 5.2 s (one breath + margin) and report
 *    min / max / peak-to-peak % — proves the CIRCLE resizes instead of drifting.
 * 2. Fire a burst and sample again, so the pulse is visible on a grown ring.
 * 3. Point at the sky and read `--tf.xhair.dist`: the sight ray must now reach
 *    1000 m (was 420), i.e. no more "climb stops at max range".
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

const read = () => page.evaluate(() => {
  const el = document.getElementById('crosshair');
  const before = getComputedStyle(el, '::before');
  return {
    gap: Number.parseFloat(el.style.getPropertyValue('--gap')) || 0,
    dx: getComputedStyle(el).getPropertyValue('--bdx').trim(),
    dy: getComputedStyle(el).getPropertyValue('--bdy').trim(),
    origin: `${before.left},${before.top}`,
    dist: window.__tf?.xhair?.dist ?? null,
    burst: window.__tf?.xhair?.burst ?? null,
  };
});

const sample = async (ms, step = 80) => {
  const rows = [];
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    rows.push({ t: (Date.now() - t0) / 1000, ...(await read()) });
    await page.waitForTimeout(step);
  }
  return rows;
};

const stats = (rows) => {
  const g = rows.map((r) => r.gap);
  const min = Math.min(...g);
  const max = Math.max(...g);
  return { min: +min.toFixed(3), max: +max.toFixed(3), p2p: +(max - min).toFixed(3), mid: +((min + max) / 2).toFixed(3) };
};

console.log('--- 1. standing, 5.2 s (breath cycle = 4 s) ---');
const idle = await sample(5200);
console.log('stats', JSON.stringify(stats(idle)));
console.log('trace', idle.filter((_, i) => i % 8 === 0).map((r) => `${r.t.toFixed(1)}s=${r.gap.toFixed(2)}`).join(' '));
console.log('origin drift', JSON.stringify([idle[0].origin, idle.at(-1).origin]), 'bdx', JSON.stringify([idle[0].dx, idle.at(-1).dx]));

console.log('--- 2. burst (ring grown, pulse should scale) ---');
await page.mouse.move(640, 360);
await page.mouse.down();
await page.waitForTimeout(500);
const fire = await sample(1600, 60);
await page.mouse.up();
console.log('stats', JSON.stringify(stats(fire)));
console.log('trace', fire.map((r) => `${r.gap.toFixed(1)}`).join(' '));

const pitchTo = async (pitch) => {
  const pose = await page.evaluate(() => window.__laas.getPose());
  await page.evaluate(({ pose, pitch }) => window.__laas.setPose({ p: pose.p, yaw: pose.yaw, pitch }), { pose, pitch });
  await page.waitForTimeout(700);
};
console.log('--- 3. sight ray reach ---');
for (const p of [-1.0, -0.6, 0.6, 1.0]) {
  await pitchTo(p);
  const r = await read();
  console.log(`pitch ${p}`, 'dist', r.dist);
}
await pitchTo(0);
console.log('flat', JSON.stringify(await read()));

await browser.close();
