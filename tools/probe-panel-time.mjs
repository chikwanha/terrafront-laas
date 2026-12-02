/** Screenshot the F1 panel's 时间 group and dump its rows. */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'p';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(120000);
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForTimeout(1500);
await page.keyboard.press('F1');
await page.waitForTimeout(500);

const rows = await page.evaluate(() => {
  const groups = [...document.querySelectorAll('#qa-panel .grp')];
  const g = groups.find((x) => x.querySelector('h3')?.textContent?.includes('时间'));
  return [...(g?.querySelectorAll('[data-row]') ?? [])].map((r) => ({
    key: r.dataset.row,
    label: r.querySelector('label')?.textContent,
    val: r.querySelector('input')?.value,
  }));
});
console.log('[rows]', JSON.stringify(rows));

const grp = page.locator('#qa-panel .grp', { has: page.locator('h3', { hasText: '时间' }) }).first();
await grp.scrollIntoViewIfNeeded();
await page.waitForTimeout(200);
await grp.screenshot({ path: `shots/panel_time_${stamp}.png` });
console.log('[shot]', `shots/panel_time_${stamp}.png`);
await browser.close();
