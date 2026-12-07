/**
 * `?props=edit` boot (docs/PLAN-editor-godmode.md §12).
 *
 * What it proves:
 *   1. a baked layout can be picked up as EDIBLE state: the records land in the
 *      editor layer, not in the scatter batch (veg.fixed stays 0)
 *   2. the editor opens by itself once the player enters the room
 *   3. deleting one of those baked props works (count drops), which is the
 *      whole point of the reload
 *
 * It writes a 3-prop layout, runs, then puts the file back to empty.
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

console.log('seeded  :', JSON.stringify(await post(layout)));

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

  const boot = await page.evaluate(() => ({
    fixed: window.__laasDbg?.engine?.stats?.counters?.['veg.fixed'] ?? -1,
    trees: window.__laasDbg?.engine?.stats?.counters?.['veg.trees'] ?? -1,
    placed: window.__laasMapEditor?.world.count() ?? -1,
    active: window.__laasMapEditor?.active ?? null,
  }));
  console.log('boot    :', JSON.stringify(boot));
  if (boot.fixed !== 0) fail(`baked props were injected into the scatter batch too (veg.fixed=${boot.fixed})`);
  if (boot.placed !== layout.length) fail(`editor layer has ${boot.placed} props, expected ${layout.length}`);
  if (boot.active) fail('editor opened before the player entered the room');

  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(1500);

  const inRoom = await page.evaluate(() => ({
    active: window.__laasMapEditor.active,
    placed: window.__laasMapEditor.world.count(),
    status: document.querySelector('.edp-status')?.textContent ?? '',
  }));
  console.log('in room :', JSON.stringify(inRoom));
  if (!inRoom.active) fail('props=edit did not auto-enter the editor');
  if (inRoom.placed !== layout.length) fail(`props lost on entering the room (${inRoom.placed})`);
  if (!/固化/.test(inRoom.status)) fail(`status does not mention the unsaved contract: "${inRoom.status}"`);

  // Pick/delete a baked prop — the operation a normal boot simply cannot do.
  const removed = await page.evaluate(() => {
    const ed = window.__laasMapEditor;
    const ids = ed.world.list().map((p) => p.id);
    return { before: ids.length, ok: ed.world.remove(ids[0]), after: ed.world.count() };
  });
  console.log('delete  :', JSON.stringify(removed));
  if (!removed.ok || removed.after !== layout.length - 1) fail('deleting a baked prop failed');

  await page.screenshot({ path: 'shots/editboot.png' });
  console.log('shot    : shots/editboot.png');
  console.log(process.exitCode ? 'PROBE FAILED' : 'PROBE OK');
} finally {
  await browser.close();
  // Leave the repo as found: the probe's layout is test data, not a map.
  console.log('restored:', JSON.stringify(await post([])));
}
