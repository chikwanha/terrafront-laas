/**
 * P324 — the zero range decides how far the barrel is allowed to compensate.
 *
 *   node tools/probe-zero-range.mjs
 *
 * Same pose, same 1000 m aim, only the zero slider moves:
 *   • `liftDist` must stay pinned at the zero (the barrel is never elevated for
 *     a target past the zero range) while `aimDist` stays at the target range;
 *   • `elevMoa` — the barrel's tilt above the sight line — must grow with the
 *     zero, and its value is exactly what the shared solver needs, so the drop
 *     past the zero (`zeroedAimPoint` + `solveLaunchDir`, see the offline table)
 *     is the holdover the player has to add.
 * Then fires both groups so the camera/tracers show it, and captures the panel.
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false, executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(2500);
await page.mouse.click(640, 360);
await page.waitForTimeout(500);

const xh = () => page.evaluate(() => {
  const x = window.__tf.xhair;
  return { dist: +x.dist.toFixed(1), zero: x.zero, aimDist: +x.aimDist.toFixed(1),
    liftDist: +x.liftDist.toFixed(1), elevMoa: +x.elevMoa.toFixed(2) };
});
const look = async (yaw, pitch) => {
  const p = await page.evaluate(() => window.__laas.getPose());
  await page.evaluate(({ q, yaw, pitch }) => window.__laas.setPose({ p: q, yaw, pitch }),
    { q: p.p, yaw, pitch });
  await page.waitForTimeout(350);
};
const shot = async (n = 1) => {
  const start = await page.evaluate(() => window.__tf.shotLog.length);
  for (let i = 0; i < n; i++) {
    await page.mouse.down(); await page.waitForTimeout(150); await page.mouse.up();
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(1200);
  return page.evaluate((s) => window.__tf.shotLog.slice(s).map((r) => r.off ?? null), start);
};
const setZero = async (m) => {
  await page.keyboard.press('F1');
  await page.waitForTimeout(400);
  await page.evaluate((v) => {
    const el = document.querySelector('input[data-key="wp.zero.carbine"]');
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, m);
  await page.waitForTimeout(300);
  await page.keyboard.press('F1');
  await page.waitForTimeout(700);
};

await page.keyboard.press('Digit1'); // carbine
await page.waitForTimeout(1200);
await page.mouse.click(640, 360);
await page.waitForTimeout(400);
await look(0, -6); // up at the sky: the ceiling, aimDist pinned at SHOT_RANGE

const runs = [];
for (const z of [600, 1000, 600]) {
  await setZero(z);
  await shot(1);
  runs.push({ z, ...(await xh()) });
  console.log(`zero ${String(z).padStart(4)} m → aimDist ${runs.at(-1).aimDist}`
    + `  liftDist ${runs.at(-1).liftDist}  elev ${runs.at(-1).elevMoa} MOA`
    + `  ${runs.at(-1).liftDist === Math.min(runs.at(-1).aimDist, z) ? 'clamp OK' : 'CLAMP MISMATCH'}`);
}
const a = runs[0];
const b = runs[1];
console.log(`\nelev rose ${(b.elevMoa - a.elevMoa).toFixed(1)} MOA for 600 → 1000 m zero`
  + `  ${b.elevMoa > a.elevMoa + 3 ? 'OK' : 'CHECK'}`);
// Each round is laid out with a random offset inside the cone (≈±6 MOA), so the
// elevation mirror wobbles by about that much shot to shot; only the mean matters.
console.log(`back to 600 reproduces ${runs[2].elevMoa} vs ${a.elevMoa} MOA`
  + `  ${Math.abs(runs[2].elevMoa - a.elevMoa) < 6 ? 'OK (within cone jitter)' : 'CHECK'}`);

// show the fall: same aim, 600 m zero, then 1000 m zero
for (const z of [600, 1000]) {
  await setZero(z);
  await shot(3);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `shots/p324-zero-${z}.png` });
}

await setZero(600);
await page.keyboard.press('F1');
await page.waitForTimeout(900);
await page.screenshot({ path: 'shots/p324-zero-panel.png' });
await browser.close();
