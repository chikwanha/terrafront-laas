/**
 * The door into the baked layout, seen from a NORMAL boot:
 *   1. baked props still fold into the scatter batch (veg.fixed > 0)
 *   2. the palette grows a 「编辑固化布局 (N)」 button carrying the real count
 *   3. the editor tells the user those props are not pickable in this boot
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

console.log('seeded  :', JSON.stringify(await post(layout)));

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

  const boot = await page.evaluate(() => ({
    fixed: window.__laasDbg?.engine?.stats?.counters?.['veg.fixed'] ?? -1,
    placed: window.__laasMapEditor?.world.count() ?? -1,
  }));
  console.log('boot    :', JSON.stringify(boot));
  if (boot.fixed !== layout.length) fail(`baked props did not join the scatter batch (veg.fixed=${boot.fixed})`);
  if (boot.placed !== 0) fail(`normal boot pre-loaded the editor layer (${boot.placed})`);

  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(1000);
  await page.keyboard.press('KeyG');
  await page.waitForTimeout(1200);

  const shown = await page.evaluate(() => ({
    button: [...document.querySelectorAll('.edp-btn')].map((b) => b.textContent),
    visible: [...document.querySelectorAll('.edp-btn')]
      .filter((b) => b.offsetParent !== null)
      .map((b) => b.textContent),
    status: document.querySelector('.edp-status')?.textContent ?? '',
  }));
  console.log('palette :', JSON.stringify(shown));
  const door = shown.visible.find((t) => t?.includes('编辑固化布局'));
  if (!door) fail('no 「编辑固化布局」 button on a boot that has baked props');
  else if (!door.includes(`(${layout.length})`)) fail(`button count wrong: "${door}"`);
  if (!/已固化物体/.test(shown.status)) fail(`status does not warn that baked props need a reload: "${shown.status}"`);

  await page.screenshot({ path: 'shots/baked-door.png' });
  console.log(process.exitCode ? 'PROBE FAILED' : 'PROBE OK');
} finally {
  await browser.close();
  console.log('restored:', JSON.stringify(await post([])));
}
