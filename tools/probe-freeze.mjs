/**
 * P365: the map editor holds the mob population while it is open.
 *
 * Measures the SAME mob ids twice inside and twice outside the mode, so a
 * "frozen" reading cannot be explained by mobs merely being far away and slow
 * (the baseline pair proves they do move when the mode is closed).
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1; };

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
  await page.waitForTimeout(2000);

  /** id -> [x, z] straight off the client's mob map (server snapshots). */
  const sample = () => page.evaluate(() => {
    const m = window.__tf?.net?.mobs;
    if (!m) return [];
    return [...m.values()].filter((e) => e.alive).map((e) => [e.id, e.x, e.z]);
  });
  /** Largest travel of any mob that appears in both frames. */
  const drift = (a, b) => {
    const prev = new Map(a.map(([id, x, z]) => [id, [x, z]]));
    let worst = 0;
    for (const [id, x, z] of b) {
      const p = prev.get(id);
      if (!p) continue;
      worst = Math.max(worst, Math.hypot(x - p[0], z - p[1]));
    }
    return worst;
  };

  const a = await sample();
  await page.waitForTimeout(1500);
  const b = await sample();
  console.log(`mobs    : ${a.length} alive`);
  if (a.length < 5) fail(`only ${a.length} mobs in the room — nothing to freeze`);
  const moving = drift(a, b);
  console.log(`open    : max travel ${moving.toFixed(2)} m / 1.5 s`);
  if (moving < 0.4) fail(`mobs are not moving in the first place (${moving.toFixed(2)} m) — test is meaningless`);

  await page.keyboard.press('KeyG');
  await page.waitForTimeout(800);
  const inEditor = await page.evaluate(() => window.__laasMapEditor?.active ?? false);
  if (!inEditor) fail('G did not enter the editor');
  const c = await sample();
  await page.waitForTimeout(1500);
  const d = await sample();
  const frozen = drift(c, d);
  console.log(`editor  : max travel ${frozen.toFixed(2)} m / 1.5 s  (${c.length} alive)`);
  if (frozen > 0.3) fail(`mobs still moving inside the editor (${frozen.toFixed(2)} m)`);
  const spawned = d.filter(([id]) => !c.some(([cid]) => cid === id)).length;
  console.log(`spawns  : ${spawned} new mobs while frozen`);
  if (spawned > 0) fail(`${spawned} mobs spawned while the editor held the world`);

  await page.screenshot({ path: 'shots/freeze-editor.png' });
  await page.keyboard.press('KeyG');
  await page.waitForTimeout(800);
  const e = await sample();
  await page.waitForTimeout(1500);
  const f = await sample();
  const thawed = drift(e, f);
  console.log(`exit    : max travel ${thawed.toFixed(2)} m / 1.5 s`);
  if (thawed < 0.4) fail(`mobs stayed frozen after leaving the editor (${thawed.toFixed(2)} m)`);

  console.log(process.exitCode ? 'PROBE FAILED' : 'PROBE OK');
} finally {
  await browser.close();
}
