/** P252 — verify terrain.specular knob: material values scaled, shot at day. */
import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);
await page.goto('http://127.0.0.1:8791/?probe=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && window.__laas.ready, undefined, { timeout: 180000, polling: 300 });
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(30); });
await page.evaluate(async () => {
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.auto = true;
  dbg.dayNight.dayOfYear = 207;
  dbg.dayNight.latitudeDeg = 12;
  await window.__laas.setTimeOfDay(10.0);
  await window.__laas.settle?.(50);
});
const info = await page.evaluate(() => {
  const t = window.__laasDbg.terrainSpec;
  return {
    scale: t.scale,
    matCount: t.mats.length,
    matValues: t.mats.map((m) => +m.mat.specularIntensity.toFixed(3)),
  };
});
// face the massif from spawn: turn toward NE where the serrated ridge sits
await page.evaluate(() => {
  window.__laas.setPose?.({ p: [0, 40, 900], yaw: Math.PI, pitch: 0.12 });
});
await page.evaluate(async () => { await window.__laas.settle?.(40); });
await page.screenshot({ path: 'shots/spec_day_p252.png' });
// F1 panel screenshot: terrain group visible
await page.keyboard.press('F1');
await page.waitForTimeout(400);
await page.screenshot({ path: 'shots/panel_terrain_p252.png' });
console.log('[spec]', JSON.stringify({ ...info, errors: errors.slice(0, 3) }));
await browser.close();
