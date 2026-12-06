/**
 * probe-minimap.mjs — the island minimap is visible, painted, live and
 * toggleable; the default world's HUD stays untouched.
 *
 * HEADED Chrome + d3d11 is mandatory here: headless SwiftShader reports no
 * WebGPU adapter on this machine, and a "0 errors" run with a dead frame loop
 * is a false negative.
 *
 * Usage: WORLD=island node tools/probe-minimap.mjs
 *        WORLD=laas  BASE=http://127.0.0.1:8792 node tools/probe-minimap.mjs
 */
import { chromium } from 'playwright';

const WORLD = process.env.WORLD ?? 'island';
const BASE = process.env.BASE ?? (WORLD === 'island' ? 'http://127.0.0.1:8791' : 'http://127.0.0.1:8792');
const URL = `${BASE}/${WORLD === 'island' ? '?world=island' : ''}`;

const browser = await chromium.launch({
  headless: process.env.HEADED === '0',
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: [
    '--no-sandbox', '--no-first-run', '--window-position=40,40',
    '--use-angle=d3d11',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ],
});

let failed = 0;
const say = (ok, msg) => {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${msg}`);
  if (!ok) failed++;
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.setDefaultTimeout(240000);
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  for (let i = 0; i < 480; i++) {
    const st = await page.evaluate(() => Boolean(window.__laas?.ready || window.__laas?.error != null));
    if (st) break;
    await page.waitForTimeout(500);
  }
  const bootErr = await page.evaluate(() => window.__laas?.error ?? null);
  say(!bootErr, `${WORLD}: boot ${bootErr ? `failed: ${bootErr}` : 'reached ready'}`);
  if (bootErr) throw new Error(String(bootErr));

  await page.locator('#play').click();
  await page.waitForSelector('#hud:not(.hidden)', { timeout: 10000 });

  if (WORLD === 'laas') {
    const hidden = await page.evaluate(() => getComputedStyle(document.getElementById('minimap-wrap')).display === 'none');
    say(hidden, 'default world: minimap stays hidden');
  } else {
    await page.waitForFunction(() => document.getElementById('minimap')?.width > 0, { timeout: 10000 });
    const painted = await page.evaluate(() => {
      const c = document.getElementById('minimap');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let nonOcean = 0;
      const colors = new Set();
      for (let i = 0; i < d.length; i += 64) {
        const r = d[i]; const g = d[i + 1]; const b = d[i + 2];
        if (Math.abs(r - 11) + Math.abs(g - 26) + Math.abs(b - 34) > 18) nonOcean++;
        colors.add(`${r >> 4},${g >> 4},${b >> 4}`);
      }
      return {
        w: c.width,
        h: c.height,
        nonOcean,
        colors: colors.size,
        caption: document.getElementById('minimap-caption').textContent,
        hidden: getComputedStyle(document.getElementById('minimap-wrap')).display === 'none',
      };
    });
    say(!painted.hidden, 'island: minimap visible after 进入战场');
    say(painted.w >= 130 && painted.w === painted.h, `island: square backing store ${painted.w}x${painted.h}`);
    say(painted.nonOcean > 400 && painted.colors > 8,
      `island: coast/roads/POIs painted (${painted.nonOcean} non-ocean samples, ${painted.colors} colours)`);
    say(/X -?\d+\s+Z -?\d+/.test(painted.caption ?? ''), `island: live coordinates (${painted.caption})`);

    // setPose() is camera-only and the 30 Hz authority snaps it back, so walk.
    const before = painted.caption;
    await page.mouse.click(640, 360);
    await page.keyboard.down('w');
    await page.waitForFunction((old) => document.getElementById('minimap-caption').textContent !== old,
      before, { timeout: 10000 });
    await page.keyboard.up('w');
    const after = await page.evaluate(() => document.getElementById('minimap-caption').textContent);
    say(after !== before, `island: follows walking (${before} -> ${after})`);

    if (process.env.SHOT_SMALL) {
      await page.screenshot({ path: process.env.SHOT_SMALL });
      console.log(`[probe] saved ${process.env.SHOT_SMALL}`);
    }
    const w0 = await page.evaluate(() => document.getElementById('minimap').width);
    await page.keyboard.press('m');
    await page.waitForTimeout(300);
    const w1 = await page.evaluate(() => document.getElementById('minimap').width);
    say(w1 > w0 * 1.5, `island: M enlarges the map (${w0} -> ${w1})`);
  }

  if (process.env.SHOT) {
    await page.screenshot({ path: process.env.SHOT });
    console.log(`[probe] saved ${process.env.SHOT}`);
  }
  say(errors.length === 0, `${WORLD}: console zero errors (${errors.length})`);
  if (errors.length) console.log(errors.slice(-10).join('\n'));
} finally {
  await browser.close();
}

console.log(failed ? `\n${failed} FAILED` : `\nALL PASS (world=${WORLD})`);
process.exitCode = failed ? 1 : 0;
