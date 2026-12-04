/**
 * P325 — does the upper body bend to the camera pitch in the HIP carry?
 *
 *   node tools/probe-pitch-hip.mjs
 *
 * Before P325 the pitch layer was gated by the tactical stance (ADS / trigger
 * / post-shot window), so a shooter standing in the hip carry looked up with a
 * vertical spine. `avatar.aimPitchInfo().leanDeg` is the SIGNED hips→head angle
 * inside the pelvis frame (positive = leaning back), so the clip's own baseline
 * cancels when the sweep is differenced.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  const boot = async () => {
    await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.bringToFront();
    await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
    const play = await page.$('#play');
    if (play) await play.click();
    await page.mouse.move(640, 360);
    await page.waitForTimeout(3000);
  };
  await boot();

  const look = async (deg) => {
    const p = await page.evaluate(() => window.__laas.getPose());
    await page.evaluate(({ q, pitch }) => window.__laas.setPose({ p: q, pitch }), { q: p.p, pitch: (deg * Math.PI) / 180 });
    // AIM_PITCH_SMOOTH = 8/s -> settle well inside 1 %.
    await page.waitForTimeout(800);
  };
  const info = () => page.evaluate(() => window.__tf.avatar.aimPitchInfo());

  const sweep = async (tag) => {
    const out = [];
    for (const deg of [0, -20, 25]) { // negative = look UP (camera convention)
      await look(deg);
      const i = await info();
      if (!i?.on) return null;
      out.push([deg, i]);
    }
    console.log(`\n-- ${tag} --`);
    const base = out[0][1].leanDeg;
    const baseChest = out[0][1].chestDeg;
    for (const [deg, i] of out) {
      console.log(`  pitch ${String(deg).padStart(4)}°  aimPitch ${String(i.pitch).padStart(8)}  lean ${String(i.leanDeg).padStart(7)}°  chest ${String(i.chestDeg).padStart(7)}°  Δchest ${((i.chestDeg ?? 0) - (baseChest ?? 0)).toFixed(2)}  on=${i.on}`);
    }
    return out.map(([deg, i]) => [deg, i.chestDeg - baseChest]);
  };

  let hip = await sweep('hip carry (trigger untouched)');
  if (hip) {
    await page.mouse.down({ button: 'right' });
    await page.waitForTimeout(400);
  }
  let ads = hip ? await sweep('ADS (right button held)') : null;
  if (hip) await page.mouse.up({ button: 'right' }).catch(() => {});
  if (!hip || !ads) {
    console.log('\n(layer went off mid-sweep — dead or stowed; reloading and repeating once)');
    await boot();
    hip = await sweep('hip carry (retry)');
    if (hip) {
      await page.mouse.down({ button: 'right' });
      await page.waitForTimeout(400);
      ads = await sweep('ADS (retry)');
      await page.mouse.up({ button: 'right' }).catch(() => {});
    }
  }
  if (!hip || !ads) {
    console.log('FAIL — could not hold a live stance long enough to measure');
    throw new Error('probe aborted');
  }

  const at = (rows, deg) => rows.find(([d]) => d === deg)[1];
  const ok = Math.abs(at(hip, -20) - 16.4) < 5            // 0.82 x 20 deg
    && Math.abs(at(hip, 25) + 20.5) < 6                   // same, other way
    && Math.abs(at(hip, -20) - at(ads, -20)) < 5;         // hip == ADS
  console.log(`\nhip 20° up Δ ${at(hip, -20).toFixed(2)}°  (ADS ${at(ads, -20).toFixed(2)}°)`);
  console.log(`\n${ok ? 'PASS' : 'FAIL'} — hip carry bends like ADS, ~0.82 x camera pitch`);
  if (errors.length) console.log('console errors:\n' + errors.slice(0, 5).join('\n'));
} finally {
  await browser.close();
}
