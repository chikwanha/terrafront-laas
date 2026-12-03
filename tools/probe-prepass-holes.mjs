// P283: does turning the forest depth prepass off leave holes / z-artifacts?
// SINGLE page (cross-load diff on this machine is meaningless — 97% of pixels
// differ between two loads of the same build). Loads with ?prepass=1 so the
// twins exist, then toggles them off at runtime together with the depthFunc
// flip, which is exactly what ?prepass=0 does at build time.
import { chromium } from 'playwright';
import sharp from 'sharp';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const EQUAL = 4;
const LESS_EQUAL = 3;

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.goto(`${BASE}/?prepass=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(2500);

// freeze everything that moves so the only variable is the prepass
await page.evaluate(() => {
  window.__laas.setTimeOfDay?.(12);
  window.terrafront?.freezeTruth?.(true);
});
await page.waitForTimeout(3000);

const mats = await page.evaluate((EQUAL) => {
  const f = window.__laasDbg.forests;
  window.__pp = f.group.children
    .filter((m) => m.isMesh && m.material && m.material.depthFunc === EQUAL)
    .map((m) => m.material);
  return { twins: f.prepassGroup.children.filter((c) => c.isMesh).length, mats: window.__pp.length };
}, EQUAL);
console.log('prepass state:', JSON.stringify(mats));

const grab = async () => sharp(await page.screenshot({ type: 'png' })).raw().toBuffer({ resolveWithObject: true });

const a = await grab();
await page.evaluate((LE) => {
  window.__laasDbg.forests.prepassGroup.visible = false;
  for (const m of window.__pp) m.depthFunc = LE;
}, LESS_EQUAL);
await page.waitForTimeout(2000);
const b = await grab();
await page.evaluate((EQ) => {
  window.__laasDbg.forests.prepassGroup.visible = true;
  for (const m of window.__pp) m.depthFunc = EQ;
}, EQUAL);
await page.waitForTimeout(2000);
const c = await grab();

const cmp = (x, y, info) => {
  const n = info.width * info.height;
  let changed = 0, big = 0, brighter = 0;
  for (let i = 0; i < n; i++) {
    const o = i * (info.channels);
    const d = Math.abs(x[o] - y[o]) + Math.abs(x[o + 1] - y[o + 1]) + Math.abs(x[o + 2] - y[o + 2]);
    if (d > 6) changed++;
    if (d > 40) { big++; if (x[o] + x[o + 1] + x[o + 2] > y[o] + y[o + 1] + y[o + 2] + 30) brighter++; }
  }
  return { changed, big, brighter, n };
};

const { info } = a;
const res = cmp(a.data, b.data, info);
const ctrl = cmp(a.data, c.data, info);
console.log('control (on vs on) :', `${ctrl.big} big px (${((ctrl.big / ctrl.n) * 100).toFixed(3)}%)`);
console.log('treatment (on vs off):', `${res.big} big px (${((res.big / res.n) * 100).toFixed(3)}%)`, `brighter=${res.brighter}`);
const ratio = res.big / Math.max(ctrl.big, 1);
console.log(`off/control ratio: ${ratio.toFixed(1)}x`);
console.log('verdict:', res.big / res.n < 0.004 && ratio < 3 ? 'EQUIVALENT (no holes)' : 'VISIBLE DIFFERENCE — inspect');

await browser.close();
