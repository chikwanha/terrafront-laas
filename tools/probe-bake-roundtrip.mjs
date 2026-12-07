/**
 * Full round trip, the flow a developer actually performs:
 *   ?props=edit → delete one baked prop → 「固化」 → the page returns to a
 *   normal boot by itself, and the deleted prop is gone from both the scatter
 *   batch and the layout file.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1; };

const layout = [
  { kind: 'spruce', x: 0, y: 220.31, z: 0, yaw: 0.3, scale: 1.1, h: 13.2, r: 1.76 },
  { kind: 'boulder', x: 6, y: 220.3, z: 0, yaw: 0, scale: 1, h: 2, r: 1.2 },
  { kind: 'cabin', x: 12, y: 220.3, z: 0, yaw: 1.57, scale: 1, h: 4.2, r: 2.4 },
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
  await page.goto(`${BASE}/?props=edit`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(1500);

  const before = await page.evaluate(() => window.__laasMapEditor.world.count());
  if (before !== 3) fail(`edit boot loaded ${before} props, expected 3`);

  await page.evaluate(() => {
    const ed = window.__laasMapEditor;
    ed.world.remove(ed.world.list()[0].id);
  });

  // 「固化」 writes the layout, bakes collision and reloads into a plain boot.
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.edp-btn')].find((b) => b.textContent === '固化');
    btn?.click();
  });
  await page.waitForFunction(() => !location.search.includes('props=edit'), null, { timeout: 60000 });
  console.log('reloaded without props=edit');
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });

  const after = await page.evaluate(() => ({
    fixed: window.__laasDbg?.engine?.stats?.counters?.['veg.fixed'] ?? -1,
    extras: window.__laasMapEditor?.debugState?.().bakedExtras ?? -1,
    placed: window.__laasMapEditor?.world.count() ?? -1,
    search: location.search,
  }));
  const file = await onDisk();
  console.log('after   :', JSON.stringify({ ...after, file }));
  // One tree was deleted: boulder (veg class) rides the batch, the cabin has no
  // veg class and is drawn by the read-only layer — 1 + 1 = the 2 records on disk.
  if (after.fixed !== 1) fail(`scatter batch has ${after.fixed} baked props, expected 1`);
  if (after.extras !== 1) fail(`baked buildings drawn: ${after.extras}, expected 1 (cabin)`);
  if (file !== 2) fail(`layout file has ${file} records, expected 2`);
  console.log(process.exitCode ? 'PROBE FAILED' : 'PROBE OK');
} finally {
  await browser.close();
  console.log('restored:', (await post([])).count);
}
