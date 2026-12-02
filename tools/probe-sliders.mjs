/** P252-fix — drag each suspect slider, verify internal state + json follow. */
import { chromium } from 'playwright';
import fs from 'node:fs';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text().slice(0, 120)); });
page.setDefaultTimeout(120000);
await page.goto('http://127.0.0.1:8791/?probe=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && window.__laas.ready, undefined, { timeout: 180000, polling: 300 });
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(30); });

// night scene so 夜间环境光 is visible
await page.evaluate(async () => {
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.auto = true;
  dbg.dayNight.dayOfYear = 207;
  dbg.dayNight.latitudeDeg = 12;
  await window.__laas.setTimeOfDay(21.5);
  await window.__laas.settle?.(40);
});

const rows = await page.evaluate(() =>
  [...document.querySelectorAll('#qa-panel input[type=range]')].map((i) => i.dataset.key));
await page.keyboard.press('F1');
await page.waitForTimeout(300);
console.log('[rows]', JSON.stringify(rows.filter((k) => k && (k.startsWith('terrain') || k.startsWith('sky')))));

async function readState() {
  return page.evaluate(() => {
    const s = window.__laasDbg.sunSky;
    const t = window.__laasDbg.terrainSpec;
    return {
      nightAmbScale: s.nightAmbScale,
      hemiI: +s.hemi.intensity.toFixed(4),
      specScale: t.scale,
      specMats: t.mats.map((m) => +m.mat.specularIntensity.toFixed(3)),
    };
  });
}
async function drag(key, v) {
  await page.locator(`input[data-key="${key}"]`).fill(String(v));
  await page.locator(`input[data-key="${key}"]`).dispatchEvent('input');
  await page.evaluate(async () => { await window.__laas.settle?.(20); });
}
const out = {};
out.state0 = await readState();
await drag('sky.nightAmbient', 0.2);
out.afterNightAmb = await readState();
await drag('terrain.specular', 1.5);
out.afterSpec = await readState();
// also verify the boot-restore didn't fight us
await page.waitForTimeout(1600);
const json = JSON.parse(fs.readFileSync('debug-settings.json', 'utf8'));
out.saved = { na: json['sky.nightAmbient'] ?? null, spec: json['terrain.specular'] ?? null };
console.log('[sliders]', JSON.stringify(out, null, 1));
console.log('[errors]', JSON.stringify(errors.slice(0, 6)));
await browser.close();
