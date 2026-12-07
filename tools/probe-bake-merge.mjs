/**
 * A plain boot must never delete the baked layout.
 *
 * `world` only holds this session's props, so writing it straight to
 * fixed-props.json would wipe everything baked before. This probe places one
 * prop on a normal boot, presses 固化, and checks the file GREW (2 → 3) instead
 * of being replaced.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1; };

const layout = [
  { kind: 'spruce', x: 0, y: 220.31, z: 0, yaw: 0.3, scale: 1.1, h: 13.2, r: 1.76 },
  { kind: 'boulder', x: 6, y: 220.3, z: 0, yaw: 0, scale: 1, h: 2, r: 1.2 },
];
const post = async (props) => {
  const res = await fetch(`${BASE}/api/props`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ world: 'laas', props }),
  });
  if (!res.ok) throw new Error(`POST /api/props -> ${res.status}`);
  return res.json();
};
const onDisk = async () => ((await (await fetch(`${BASE}/terrain/fixed-props.json`)).json()).props ?? []).length;

console.log('seeded  :', (await post(layout)).count, 'props');

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(900);
  await page.keyboard.press('KeyG');
  await page.waitForTimeout(1200);

  const placed = await page.evaluate(() => window.__laasMapEditor.debugPlace('birch', 20, 0));
  if (!placed) fail('could not place a live prop');

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.edp-btn')].find((b) => b.textContent === '固化');
    btn?.click();
  });
  await page.waitForTimeout(2500);

  const file = await onDisk();
  const status = await page.evaluate(() => document.querySelector('.edp-status')?.textContent ?? '');
  console.log('after   :', JSON.stringify({ file, status }));
  if (file !== 3) fail(`baked file has ${file} records, expected 3 (2 existing + 1 new)`);
  if (!/已固化 3/.test(status)) fail(`status does not report 3 records: "${status}"`);
  console.log(process.exitCode ? 'PROBE FAILED' : 'PROBE OK');
} finally {
  await browser.close();
  console.log('restored:', (await post([])).count);
}
