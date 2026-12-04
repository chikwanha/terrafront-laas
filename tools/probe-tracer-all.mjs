/**
 * Debug drawer check: does "全部曳光弹" (F2 → checkbox) light up every round?
 *
 * Rounds die within ~15 ms at close range, so sampling live flights after the
 * fact sees nothing. Instead `tracers.launch` is wrapped and the isTracer
 * argument is tallied: the default carbine rule lights ~1 in 4 (plus the last
 * two of the mag), the switch must light every single round.
 *
 *   node tools/probe-tracer-all.mjs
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
await page.bringToFront();
await page.mouse.click(640, 360);
await page.waitForTimeout(600);

// The pointer-lock/click gate is occasionally refused on the first click (the
// tab can still be unfocused right after boot). Retry until a probe shot
// actually consumes a round, otherwise the tally is a silent 0/0.
const magOf = () => page.evaluate(() => Number(document.getElementById('ammo-mag').textContent));
for (let i = 0; i < 5; i++) {
  const before = await magOf();
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(260);
  if ((await magOf()) < before) break;
  await page.mouse.click(640, 360);
  await page.waitForTimeout(400);
}

await page.evaluate(() => {
  const t = window.terrafront.tracers;
  const orig = t.launch.bind(t);
  window.__tally = { calls: 0, tracers: 0 };
  t.launch = (from, dir, speed, id, isTracer, drag) => {
    window.__tally.calls++;
    if (isTracer) window.__tally.tracers++;
    return orig(from, dir, speed, id, isTracer, drag);
  };
});

const burst = async (n) => {
  await page.evaluate(() => { window.__tally.calls = 0; window.__tally.tracers = 0; });
  for (let i = 0; i < n; i++) {
    await page.mouse.down();
    await page.waitForTimeout(70);
    await page.mouse.up();
    await page.waitForTimeout(130);
  }
  return page.evaluate(() => ({ ...window.__tally }));
};

const off = await burst(6);
await page.evaluate(() => window.__tf.debug.allTracers(true));
const on = await burst(6);
const state = await page.evaluate(() => ({
  panelHiddenByDefault: document.getElementById('dbgpanel').classList.contains('hidden'),
  checkboxReflectsFlag: document.getElementById('dbg-tracers').checked,
  api: window.__tf.debug.allTracers(),
}));

console.log(JSON.stringify({ sixRoundsDefaultRule: off, sixRoundsAllTracers: on, ...state }));

await page.screenshot({ path: 'shots/p315-alltracers.png' });
await page.evaluate(() => { window.__tf.debug.panel(true); });
await page.waitForTimeout(300);
await page.screenshot({ path: 'shots/p315-dbgpanel.png' });
await page.evaluate(() => window.__tf.debug.allTracers(false));
await browser.close();
