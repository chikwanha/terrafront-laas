/**
 * probe-grain-persist — does the film-grain slider survive a reload?
 *
 * Drives the real F1 row (not the JS field) so the whole chain is covered:
 * slider input -> queueAutosave -> POST /api/debug-settings -> boot restore.
 *
 * Leaves the snapshot as it found it: the `post.grain` key it writes is removed
 * afterwards (the endpoint REPLACES the file, so GET -> delete -> POST).
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const WANT = Number(process.env.WANT ?? 0.03);

const profile = process.env.TEMP + '/tf-grain-profile';
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 800 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));

const snap = async () =>
  page.evaluate(async () => {
    const d = await fetch('/api/debug-settings').then((r) => (r.ok ? r.json() : {}));
    return d['post.grain'] ?? null;
  });

const boot = async () => {
  await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), null, {
    timeout: 240000, polling: 300,
  });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => !!window.__laasDbg?.post, null, { timeout: 60000 });
  await page.waitForFunction(() => !!document.querySelector('input[data-key="post.grain"]'), null, {
    timeout: 60000,
  });
  // the boot restore is a fetch() fired at panel construction — give it a moment
  await page.waitForTimeout(1500);
};

await boot();
const initial = await page.evaluate(() => +window.__laasDbg.post.grainAmount.toFixed(4));
const rows = await page.evaluate(() =>
  [...document.querySelectorAll('#qa-panel .grp')]
    .filter((g) => g.querySelector('input[data-key="post.grain"]'))
    .map((g) => g.querySelector('h3')?.textContent ?? '(no title)'),
);
console.log(`group     "${rows.join(' / ') || '(not rendered)'}"`);

// drive the actual range input, like a user drag
await page.evaluate((v) => {
  const el = document.querySelector('input[data-key="post.grain"]');
  el.value = String(v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, WANT);
await page.waitForTimeout(1800); // autosave debounce is 1 s

const live = await page.evaluate(() => +window.__laasDbg.post.grainAmount.toFixed(4));
const saved = await snap();
console.log(`before    ${initial}`);
console.log(`live      ${live}  (want ${WANT})`);
console.log(`snapshot  ${saved}`);

await boot();
const afterReload = await page.evaluate(() => +window.__laasDbg.post.grainAmount.toFixed(4));
const sliderAfter = await page.evaluate(
  () => +document.querySelector('input[data-key="post.grain"]').value,
);
console.log(`reloaded  ${afterReload}  slider ${sliderAfter}`);

const ok = Math.abs(afterReload - WANT) < 1e-6 && Math.abs(sliderAfter - WANT) < 1e-6;
console.log(ok ? 'PASS      value survived the reload' : 'FAIL      value reset on reload');

// restore: drop the key this probe added, put the JS field back
await page.evaluate(async (orig) => {
  window.__laasDbg.post.grainAmount = orig;
  window.__laasDbg.post.refreshGrade?.();
  const cur = await fetch('/api/debug-settings').then((r) => (r.ok ? r.json() : {}));
  delete cur['post.grain'];
  await fetch('/api/debug-settings', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cur),
  });
}, initial);
console.log(`restored  snapshot post.grain = ${await snap()}`);

await ctx.close();
process.exit(ok ? 0 : 1);
