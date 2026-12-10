/**
 * P412 spot-check — three things this round changed, asserted from the page:
 *
 *   1. taken-damage vignette: `net.onHit` for the local body must raise
 *      `#dmg` opacity, and it must be back to 0 after the flash window;
 *   2. instanced attributes still upload: two frames a second apart must differ
 *      on screen (the per-variant dirty flag must not starve the upload);
 *   3. clip clocks advance and stay inside the new wrap bound.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 180 node tools/_check-p412.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

let pass = 0;
let fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`); }
};

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-p412-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 960, height: 540 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errs = [];
page.on('pageerror', (e) => { errs.push(e.message); console.log('PAGEERR', e.message); });
page.on('console', (m) => { if (m.type() === 'error') { errs.push(m.text()); console.log('CONSOLE-ERR', m.text()); } });

await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined, { timeout: 300000, polling: 300 });
await page.bringToFront();
// The world only renders behind the boot card; put it away and let a few
// hundred frames settle so the fleet is drawn and animating.
await page.evaluate(() => {
  document.getElementById('overlay')?.classList.add('hidden');
  document.getElementById('boot')?.classList.add('hidden');
  document.getElementById('play')?.click();
});
await page.waitForFunction(() => window.__tf?.mobs?.slots?.length > 0,
  undefined, { timeout: 90000, polling: 200 });
await page.waitForTimeout(6000);

// --- 1. damage vignette ------------------------------------------------------
const dmg0 = await page.evaluate(() => {
  const el = document.getElementById('dmg');
  return el ? Number(getComputedStyle(el).opacity) : -1;
});
check(dmg0 === 0, 'vignette starts transparent', `opacity=${dmg0}`);

const fired = await page.evaluate(() => {
  const tf = window.__tf;
  if (!tf?.net?.onHit) return 'no-handler';
  tf.net.onHit({ id: tf.net.id, by: 0, hp: 100 });
  return 'ok';
});
check(fired === 'ok', 'net.onHit exists for the local body', fired);

// One frame is enough: the write is in the same render loop.
await page.waitForTimeout(120);
const dmg1 = await page.evaluate(() => Number(getComputedStyle(document.getElementById('dmg')).opacity));
check(dmg1 > 0.5, 'vignette lights up on a hit', `opacity=${dmg1.toFixed(2)}`);

await page.waitForTimeout(900);
const dmg2 = await page.evaluate(() => Number(getComputedStyle(document.getElementById('dmg')).opacity));
check(dmg2 === 0, 'vignette fades back out', `opacity=${dmg2}`);

// --- 2/3. fleet clocks + uploads --------------------------------------------
const clockA = await page.evaluate(() => {
  const slots = window.__tf.mobs.slots;
  const live = slots.filter((s) => s.active);
  return {
    n: live.length,
    t: live.slice(0, 40).map((s) => s.clipT),
    max: live.reduce((m, s) => Math.max(m, s.clipT), 0),
  };
});
const shotA = await page.screenshot();
await page.waitForTimeout(1200);
const shotB = await page.screenshot();
const clockB = await page.evaluate(() => {
  const slots = window.__tf.mobs.slots;
  const live = slots.filter((s) => s.active);
  return {
    n: live.length,
    t: live.slice(0, 40).map((s) => s.clipT),
    max: live.reduce((m, s) => Math.max(m, s.clipT), 0),
  };
});

check(clockA.n > 0, 'population is drawn', `${clockA.n} active slots`);
let moved = 0;
for (let i = 0; i < Math.min(clockA.t.length, clockB.t.length); i++) {
  if (Math.abs(clockA.t[i] - clockB.t[i]) > 1e-4) moved++;
}
check(moved > clockA.t.length * 0.5, 'clip clocks advance', `${moved}/${clockA.t.length} slots`);
check(clockB.max < 14, 'clip clock stays inside the wrap bound', `max=${clockB.max.toFixed(2)} s`);

// 960×540 screenshots, a static camera and wandering bodies: identical frames
// would mean the instance buffers stopped uploading.
let diff = 0;
const n = Math.min(shotA.length, shotB.length);
for (let i = 0; i < n; i++) if (shotA[i] !== shotB[i]) diff++;
check(diff > 20000, 'drawn frame changes between two samples', `${diff} bytes differ`);

const fps = await page.evaluate(() => window.__tf.me ? Math.round(window.__tf.mobs.count) : 0);
console.log(`  INFO  mobs on screen: ${fps}`);
check(errs.length === 0, 'no page errors', errs.slice(0, 2).join(' | '));

console.log(`\n${pass} passed, ${fail} failed`);
await ctx.close();
process.exitCode = fail ? 1 : 0;
