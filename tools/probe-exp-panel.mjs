// P308: does the F1 panel's auto-exposure group actually drive the renderer?
//
// Checks, in order:
//   1. every `exp.*` row exists in the DOM (9 of them),
//   2. what the panel reads equals what TerrainScene published,
//   3. dragging `exp.key` changes the GPU uniform AND the frame brightness,
//   4. the value survives the panel's 1 s autosave into debug-settings.json,
//   5. dragging `exp.duskComp` re-shapes dusk while `exp.key` alone does not
//      (the compensation is gated on sun elevation, which is the whole point).
//
//   node tools/probe-exp-panel.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import sharp from 'sharp';

const BASE = 'http://127.0.0.1:8791';
const HOUR = Number(process.env.HOUR ?? 18.4);
fs.mkdirSync('.shots', { recursive: true });

const profile = process.env.TEMP + '/tf-exp-profile';
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1440, height: 900 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), undefined, {
  timeout: 240000, polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());

// put the clock where the compensation is at full strength
const info = await page.evaluate(async (HOUR) => {
  window.__laas.onTimePacket = () => {};
  window.__laasDbg.dayNight.speed = 0;
  window.__laasDbg.dayNight.dayOfYear = 207;
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(HOUR);
  await window.__laas.settle?.(90);
  return {
    el: +window.__laasDbg.sunSky.elevationDeg.toFixed(2),
    key: +window.__laasDbg.post.exposureKey.value.toFixed(4),
    cap: +window.__laasDbg.post.exposureCap.value.toFixed(3),
  };
}, HOUR);

// 1 + 2: rows exist and match the published state
await page.keyboard.press('F1');
await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
const rows = await page.evaluate(() =>
  Array.from(document.querySelectorAll('#qa-panel input[data-key^="exp."]')).map((i) => ({
    key: i.dataset.key,
    value: Number(i.value),
    label: i.closest('.row')?.querySelector('label')?.textContent ?? '',
  })),
);
const tuning = await page.evaluate(() => JSON.parse(JSON.stringify(window.__laasDbg.exposureTuning)));
console.log('rows:', rows.length);
for (const r of rows) console.log(`  ${r.key.padEnd(14)} ${String(r.value).padStart(7)}  ${r.label}`);
console.log('tuning:', JSON.stringify(tuning));
console.log('live  :', JSON.stringify(info));

const frameL = async (label) => {
  const buf = await page.screenshot({ path: `.shots/exp_${label}.png` });
  const { data, info: im } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const n = im.width * im.height;
  const lum = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * im.channels;
    lum[i] = Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
  }
  const sorted = Array.from(lum).sort((a, b) => a - b);
  return sorted[n >> 1];
};

const settle = (ms) => page.evaluate((m) => new Promise((r) => setTimeout(r, m)), ms);
const before = await frameL('base');
const setSlider = async (key, v) => {
  await page.evaluate(
    ({ key, v }) => {
      const el = document.querySelector(`input[data-key="${key}"]`);
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    },
    { key, v },
  );
};

// 3a: the meter is against the ceiling here, so the KEY does nothing. This is
// recorded on purpose — it is why the compensation had to move to the gain.
await setSlider('exp.key', 0.03);
await settle(2500);
const afterKey = await frameL('key_003');
const readKey = await page.evaluate(() => +window.__laasDbg.post.exposureKey.value.toFixed(4));

// 3b: duskComp 0.4 -> 0 removes the negative compensation -> frame brightens
await setSlider('exp.key', 0.1);
await setSlider('exp.duskComp', 0);
await settle(2500);
const afterDusk = await frameL('dusk_0');
const readComp = await page.evaluate(() => +window.__laasDbg.post.exposureComp.value.toFixed(3));

// 3c: ceiling multiplier — must bite even while the meter is pinned to the cap
await setSlider('exp.capScale', 0.6);
await settle(2500);
const afterCap = await frameL('cap_06');
const readCap = await page.evaluate(() => +window.__laasDbg.post.exposureCap.value.toFixed(2));

// 4: autosave snapshot
await settle(1600);
const saved = await page.evaluate(() =>
  fetch('/api/debug-settings').then((r) => r.json()).then((j) => ({
    'exp.key': j['exp.key'], 'exp.duskComp': j['exp.duskComp'], 'exp.duskCap': j['exp.duskCap'],
  })),
);

// panel shot: scroll the group into view so the rows are actually visible
await page.evaluate(() =>
  document.querySelector('input[data-key="exp.key"]')?.scrollIntoView({ block: 'center' }),
);
await settle(400);
await page.screenshot({ path: '.shots/exp_panel.png' });

console.log(`frame p50  base ${before} | key=0.03 ${afterKey} | duskComp=0 ${afterDusk} | capScale=0.6 ${afterCap}`);
console.log(`live       key ${readKey} · comp ${readComp} · cap ${readCap}`);
console.log('saved     ', JSON.stringify(saved));

// Restore, so a probe run does not leave a tuned snapshot behind. The endpoint
// REPLACES the file, so drop only the keys this probe writes — posting `{}` (or
// even the exp.* rows at their defaults) would either wipe the whole snapshot or
// leave override keys that beat the source defaults on the next boot.
await page.evaluate(async () => {
  const t = window.__laasDbg.exposureTuning;
  t.key = 0.1; t.duskComp = 0.4; t.capScale = 1; t.comp = 1;
  const post = window.__laasDbg.post;
  post.exposureMin.value = 0.18; post.exposureSoftK.value = 0.35; post.exposureAdapt.value = 0.07;
  const cur = await fetch('/api/debug-settings').then((r) => (r.ok ? r.json() : {}));
  for (const k of Object.keys(cur)) if (k.startsWith('exp.')) delete cur[k];
  await fetch('/api/debug-settings', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cur),
  });
});
await ctx.close();
