/**
 * P251b — verify the sky/night panel group: sliders exist, autosave writes
 * debug-settings.json 1 s after a drag, export copies JSON to the clipboard.
 *   node tools/probe-panel-sky.mjs [stamp]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const stamp = process.argv[2] ?? 'run';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
  // clipboard-write needs the permission granted to the origin
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);
await page.goto('http://127.0.0.1:8791/?probe=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && window.__laas.ready, undefined, { timeout: 180000, polling: 300 });
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(async () => { await window.__laas.settle?.(30); });

// open panel via F1
await page.keyboard.press('F1');
await page.waitForSelector('#qa-panel:not(.hidden)');
const groups = await page.evaluate(() =>
  [...document.querySelectorAll('#qa-panel h3')].map((h) => h.textContent));
const skyRows = await page.evaluate(() =>
  [...document.querySelectorAll('#qa-panel input[type=range][data-key^="sky."]')].map((i) => i.dataset.key));
await page.screenshot({ path: `shots/panel_sky_${stamp}.png` });

// drag 月光照明 to 0.6 and confirm autosave lands in debug-settings.json
const before = JSON.parse(fs.readFileSync('debug-settings.json', 'utf8'));
await page.locator('input[data-key="sky.moonLight"]').fill('0.6');
await page.locator('input[data-key="sky.moonLight"]').dispatchEvent('input');
await page.waitForTimeout(1600);
const after = JSON.parse(fs.readFileSync('debug-settings.json', 'utf8'));
const saved = { moonLight_before: before['sky.moonLight'] ?? null, moonLight_after: after['sky.moonLight'] ?? null };

// export → clipboard
await page.click('[data-act="export"]');
await page.waitForTimeout(400);
const clip = await page.evaluate(() => navigator.clipboard.readText()).catch((e) => 'CLIP_ERR ' + e.message);
let exportOk = null;
try { exportOk = Object.keys(JSON.parse(clip)).length; } catch { exportOk = 'unparseable: ' + String(clip).slice(0, 80); }

// restore the value so the saved snapshot stays at defaults
await page.locator('input[data-key="sky.moonLight"]').fill('1');
await page.locator('input[data-key="sky.moonLight"]').dispatchEvent('input');
await page.waitForTimeout(1600);

console.log('[panel]', JSON.stringify({ groups, skyRows, saved, exportOk, errors: errors.slice(0, 4) }));
await browser.close();
