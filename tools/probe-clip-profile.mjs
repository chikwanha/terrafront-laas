/**
 * P426 — where in its own timeline is a death clip worth following to?
 *
 * The joint drive follows the death clip as a target pose, so the clip's SHAPE
 * is the whole game. This prints, per kind, the height of the highest capsule
 * over every baked frame of every death clip, and marks the lowest frame. A clip
 * that ends lying down needs nothing special; one that staggers back up does,
 * and this is how we find out which is which without guessing.
 *
 *   node tools/run-probe.mjs 180 node tools/probe-clip-profile.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-clip-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 960, height: 600 },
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
await page.waitForTimeout(1500);

const profiles = await page.evaluate(() => {
  const field = window.__tf.ragdolls.field;
  const out = [];
  // `field.fleet` is private to TS but present at runtime.
  const fleet = field.fleet;
  if (!fleet) return [{ err: 'no fleet on field' }];
  if (typeof field.clipProfile !== 'function') return [{ err: 'no clipProfile' }];
  for (const k of [1, 2, 3]) {
    const assets = fleet.ragdollSource ? fleet.ragdollSource(k) : null;
    if (!assets) { out.push({ err: `no assets for kind ${k}` }); continue; }
    const counts = assets.motionRowCount;
    const clips = [];
    for (let i = 0; i < counts.length; i++) if (counts[i] > 1) clips.push(i);
    out.push({ kind: k, clipCount: clips.length, clips, counts: counts.slice(0, 20) });
    for (const clip of clips) {
      let prof = [];
      try { prof = field.clipProfile(k, clip); } catch (e) { out.push({ err: String(e) }); continue; }
      if (!prof.length) continue;
      let low = 0;
      for (let i = 1; i < prof.length; i++) if (prof[i].top < prof[low].top) low = i;
      out.push({
        kind: k, clip, frames: prof.length,
        lowT: prof[low].t, lowTop: prof[low].top,
        first: prof[0].top, last: prof[prof.length - 1].top,
        rows: prof.map((p) => p.top),
      });
    }
  }
  return out;
});

for (const p of profiles) {
  if (p.err) { console.log('ERR', p.err); continue; }
  if (!p.rows) { console.log('kinds', JSON.stringify(p)); continue; }
  // Only the pools whose profile actually ends tall are interesting.
  const tall = p.last > 0.9;
  console.log(`\nkind ${p.kind} clip ${p.clip}  frames ${p.frames}  first ${p.first}  `
    + `LOWEST ${p.lowTop} at t=${p.lowT}s  last ${p.last}${tall ? '   <-- ends tall' : ''}`);
  console.log('  ' + p.rows.map((v) => v.toFixed(2)).join(' '));
}
await ctx.close();
