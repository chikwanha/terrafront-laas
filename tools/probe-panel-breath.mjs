/**
 * P322 — F1 panel knobs for breathing / reticle drawing, and the tracer switch
 * that moved back from the F2 drawer.
 *
 *   node tools/probe-panel-breath.mjs
 *
 * Checks: (a) the new rows exist and drive live state, (b) lowering the draw
 * floor surfaces the standing breathing pulse in `--ring-a`/`--gap`, (c) the
 * tracer checkbox writes through to `__tf.debug.allTracers`, (d) gain 0 keeps
 * the circle constant (breathing really is the input).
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

const setSlider = (key, v) => page.evaluate(({ key, v }) => {
  const el = document.querySelector(`input[data-key="${key}"]`);
  if (!el) return false;
  el.value = String(v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}, { key, v });

const sample = async (ms, step = 80) => {
  const rows = [];
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    rows.push(await page.evaluate(() => {
      const el = document.getElementById('crosshair');
      const before = getComputedStyle(el, '::before');
      return {
        gap: Number.parseFloat(el.style.getPropertyValue('--gap')) || 0,
        a: before.borderTopColor,
      };
    }));
    await page.waitForTimeout(step);
  }
  return rows;
};
const stats = (rows) => {
  const g = rows.map((r) => r.gap);
  const min = Math.min(...g); const max = Math.max(...g);
  return { min: +min.toFixed(2), max: +max.toFixed(2), p2p: +(max - min).toFixed(2), alpha: rows[0].a };
};

console.log('F1 open');
await page.keyboard.press('F1');
await page.waitForTimeout(700);
const rows = await page.evaluate(() => [...document.querySelectorAll('#qa-panel input[data-key]')].map((e) => e.getAttribute('data-key')));
console.log('keys present', JSON.stringify(rows.filter((k) => /^(wp\.breath|wp\.breathT|xh\.)/.test(k))));
console.log('tracer row', await page.evaluate(() => Boolean(document.getElementById('qa-tracers'))));
console.log('F2 drawer gone', await page.evaluate(() => !document.getElementById('dbgpanel')));

console.log('--- standing, floor lowered to 0.25 px ---');
await setSlider('xh.min', 0.25);
await page.waitForTimeout(300);
console.log('stats', JSON.stringify(stats(await sample(5000))));

console.log('--- standing, gain 0 (no breathing) ---');
await setSlider('wp.breath', 0);
await page.waitForTimeout(400);
console.log('stats', JSON.stringify(stats(await sample(2500))));

console.log('--- standing, gain 0.6, floor back to 1.2 ---');
await setSlider('wp.breath', 0.6);
await setSlider('xh.min', 0.85);
await page.waitForTimeout(300);
console.log('stats', JSON.stringify(stats(await sample(2500))));

console.log('--- tracer switch ---');
const before = await page.evaluate(() => window.__tf.debug.allTracers());
await page.evaluate(() => { const el = document.getElementById('qa-tracers'); el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
const after = await page.evaluate(() => window.__tf.debug.allTracers());
console.log('allTracers', before, '->', after);
await page.evaluate(() => { const el = document.getElementById('qa-tracers'); el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); });

// restore shipped defaults so the next session is clean
await setSlider('wp.breath', 0.22);
await setSlider('xh.min', 0.85);
await setSlider('wp.breathT', 4);
await page.waitForTimeout(1600);

await page.screenshot({ path: 'shots/p322-panel.png' });
await browser.close();

