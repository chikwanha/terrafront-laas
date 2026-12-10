/**
 * Same-frame A/B of the two post layers that can darken grass without the sun:
 *   base | AO off | contact off | both off | restored
 * One load, one frame, so a diff isolates exactly one layer.
 *
 * Why it exists: `?ablate=ao` needs a RELOAD, and a reload re-poses the
 * top-down rig (the actor respawns and the boom may collapse onto the body), so
 * the two shots are not comparable. `PostStack.aoGain` / `.sscsGain` are live
 * uniforms exposed on `window.__post` for exactly this.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 260 node tools/probe-post-gains.mjs
 * Diff the shots afterwards: base-vs-noss is the contact-shadow footprint,
 * base-vs-back is the TAA noise floor (it is NOT zero — judge small deltas
 * against it).
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TOD = Number(process.env.TOD ?? 18.3);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-gain`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1016, height: 572 },
  deviceScaleFactor: 2,
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));

await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined, { timeout: 300000, polling: 300 });
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
  undefined, { timeout: 60000, polling: 200 });
await page.waitForTimeout(3000);

const hook = await page.evaluate(async (tod) => {
  const d = window.__laasDbg?.dayNight;
  if (d) { d.speed = 0; d.dayOfYear = 207; }
  await window.__laas.setTimeOfDay?.(tod);
  const t = window.terrafront.topDown;
  t.dist = 24.5; t.pitchDeg = 50; t.fov = 40;
  const p = window.__post;
  return {
    hasPost: !!p,
    ao: p ? typeof p.aoGain?.value : 'n/a',
    sscs: p ? typeof p.sscsGain?.value : 'n/a',
  };
}, TOD);
console.log('post hook:', JSON.stringify(hook));
await page.waitForTimeout(2500);
await page.evaluate(() => window.terrafront.freezeTruth?.(true));
const camH = await page.evaluate(() => +(window.__tf.camera.position.y - window.__tf.me.y).toFixed(1));
console.log(`top-down boom height ${camH} m`);
await page.waitForTimeout(900);

const setGain = (ao, sscs) => page.evaluate(([a, s]) => {
  const p = window.__post;
  if (!p) return false;
  p.aoGain.value = a;
  p.sscsGain.value = s;
  return true;
}, [ao, sscs]);

const shot = async (tag) => {
  await page.waitForTimeout(700);
  await page.screenshot({ path: `shots/gain-${tag}.png` });
  console.log(`shot shots/gain-${tag}.png`);
};

await shot('base');
await setGain(0, 1);
await shot('noao');
await setGain(1, 0);
await shot('noss');
await setGain(0, 0);
await shot('neither');
await setGain(1, 1);
await shot('back');

await ctx.close();
