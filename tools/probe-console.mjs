/**
 * Console + smoke test: capture EVERY console message (not just pageerror) while
 * loading with clouds on, then report whether the cloud pass is contributing.
 *
 *   node tools/probe-console.mjs [query]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const QUERY = process.argv[2] ?? 'cov=1';
const profile = `${process.env.TEMP ?? 'C:/Windows/Temp'}/tf-twilight-profile`;
const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = context.pages()[0] ?? await context.newPage();
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.setDefaultTimeout(180000);

await page.goto(`${BASE}/?probe=1&${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 240000, polling: 300 },
);
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(18.1);
  window.__laas.setPose?.({ p: [0, 700, 900], yaw: 1.5, pitch: 0.5 });
  await window.__laas.settle?.(40);
});
await page.waitForTimeout(1500);
console.log(logs.join('\n') || '(no console output)');
await context.close();
