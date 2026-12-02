// P276: the F1 panel's clock rows must move EVERY client, not just the one
// that dragged. Path under test: panel input -> net.sendTime -> server applies
// -> broadcastTime to all -> each client's predicted clock snaps/eases.
// Verified on three surfaces: server /health, client A, client B — and the
// panel slider value on B (a client that never touched it).
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const TARGET_H = 6.0;
const RESTORE_H = 18.08;

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

async function open(name) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('pageerror', (e) => console.log(`[${name}] pageerror: ${e.message}`));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => window.__laasDbg?.dayNight && document.querySelector('#qa-tab')?.click());
  await page.waitForTimeout(400);
  return page;
}

const readClock = (page) => page.evaluate(() => {
  const dn = window.__laasDbg?.dayNight;
  const input = document.querySelector('input[data-key="dn.hours"]');
  return { hours: dn?.hours, totalHours: dn?.totalHours, slider: input ? Number(input.value) : null };
});

const serverClock = async () => (await (await fetch(`${BASE}/health`)).json()).dayNight;

try {
  console.log('opening two clients…');
  const a = await open('A');
  const b = await open('B');

  const before = { a: await readClock(a), b: await readClock(b), s: await serverClock() };
  console.log('before:', JSON.stringify(before));

  // Drag A's hour slider — the exact event the panel listens to.
  await a.evaluate((h) => {
    const input = document.querySelector('#qa-panel input[data-key="dn.hours"]');
    if (!input) throw new Error('hour slider missing');
    input.value = String(h);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, TARGET_H);

  await a.waitForTimeout(2000);

  const after = { a: await readClock(a), b: await readClock(b), s: await serverClock() };
  console.log('after :', JSON.stringify(after));

  const near = (x, y, tol = 0.02) => Math.abs(x - y) <= tol;
  const okServer = near(after.s.hours, TARGET_H);
  const okA = near(after.a.totalHours % 24, TARGET_H);
  const okB = near(after.b.totalHours % 24, TARGET_H);
  // B's slider is the visible proof that a client which never touched the row
  // followed the broadcast.
  const okBSlider = after.b.slider !== null && near(after.b.slider, TARGET_H, 0.06);

  console.log(`server=${okServer ? 'PASS' : 'FAIL'}  A=${okA ? 'PASS' : 'FAIL'}  B=${okB ? 'PASS' : 'FAIL'}  B_slider=${okBSlider ? 'PASS' : 'FAIL'}`);

  // Restore the saved clock so the probe does not move the user's session.
  await a.evaluate((h) => {
    const input = document.querySelector('#qa-panel input[data-key="dn.hours"]');
    if (input) {
      input.value = String(h);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, RESTORE_H);
  await a.waitForTimeout(2200);
  console.log('restored:', JSON.stringify(await serverClock()));
  process.exitCode = (okServer && okA && okB && okBSlider) ? 0 : 1;
} finally {
  await browser.close();
}
