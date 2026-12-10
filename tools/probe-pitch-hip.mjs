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

  // P403: the pitch layer is gated to "weapon up", so the hip carry has to be
  // sampled WITH the trigger down (a single tap per angle, so the recoil climb
  // stays under a degree). "Trigger untouched" now means the layer is off — the
  // gate probe (probe-pitch-gate.mjs) checks exactly that.
  const sweep = async (tag, holdFire = false) => {
    const out = [];
    for (const deg of [0, -20, 25]) { // negative = look UP (camera convention)
      await look(deg);
      if (holdFire) {
        await page.mouse.down({ button: 'left' });
        // P403: hold long enough for the pitch layer to converge (SMOOTH=8/s:
        // 450 ms ≈ 97%) — a 140 ms tap only reached 2/3 of the target and read
        // as "hip bends less than ADS".
        await page.waitForTimeout(450);
      }
      const i = await info();
      if (holdFire) await page.mouse.up({ button: 'left' }).catch(() => {});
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

  let hip = await sweep('hip carry (trigger tapped)', true);
  if (hip) {
    await page.mouse.down({ button: 'right' });
    await page.waitForTimeout(400);
  }
  let ads = hip ? await sweep('ADS (right button held)') : null;
  if (hip) await page.mouse.up({ button: 'right' }).catch(() => {});
  if (!hip || !ads) {
    console.log('\n(layer went off mid-sweep — dead or stowed; reloading and repeating once)');
    await boot();
    hip = await sweep('hip carry (retry, trigger tapped)', true);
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
  // P403: the layer is gated, so the hip leg is sampled with the trigger held;
  // compare hip against ADS as a RATIO (the aim clip's own lean differs, and the
  // absolute chest angle is world-space) instead of a hard-coded 16.4°.
  const hipUp = Math.abs(at(hip, -20));
  const adsUp = Math.abs(at(ads, -20));
  const ok = hipUp > 10
    && Math.abs(at(hip, 25)) > 10
    && Math.abs(hipUp / Math.max(1e-3, adsUp) - 1) < 0.3;
  console.log(`\nhip 20° up Δ ${at(hip, -20).toFixed(2)}°  (ADS ${at(ads, -20).toFixed(2)}°)`);
  console.log(`\n${ok ? 'PASS' : 'FAIL'} — hip carry (trigger held) bends like ADS`);
  if (errors.length) console.log('console errors:\n' + errors.slice(0, 5).join('\n'));
} finally {
  await browser.close();
}
