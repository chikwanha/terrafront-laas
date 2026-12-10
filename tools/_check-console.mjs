// Minimal browser check after a client build: boot to gameplay, report errors.
import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));
  await page.goto('http://127.0.0.1:8791/?preset=low&seed=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.waitForTimeout(2500);
  console.log(`boot ok, console errors ${errors.length}`);
  if (errors.length) console.log(errors.join('\n'));
  process.exitCode = errors.length ? 1 : 0;
} finally {
  await browser.close();
}
