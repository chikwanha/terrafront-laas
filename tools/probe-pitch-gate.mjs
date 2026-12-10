/**
 * P403 — the torso pitch layer is gated to "weapon up" (aiming or firing).
 *
 * Owner: "增加门控，玩家角色上半身跟随准星俯仰的设定，改成只有在举枪瞄准或
 * 开火时才会触发，平时垂下枪时不会触发上半身俯仰".
 *
 * Judgement uses `leanDeg` (the SIGNED hips→head angle INSIDE the pelvis frame,
 * positive = leaning back): `chestDeg` is world-space, so it flips sign with
 * whatever heading the body spawned at — the first version of this probe read
 * +14° on one run and −8.6° on the next for the same 20° of look.
 *
 * ADS is rig-driven (P392/P397), so `setPose` is overwritten every frame there;
 * that leg drags the REAL mouse, which also means the probe has to fake the
 * pointer lock (input.ts drops mousemove unless `pointerLockElement` is the
 * canvas — same trick as probe-spine-pitch-max).
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-pitch-gate.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

let pass = 0;
let fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`); }
};
const DEG = Math.PI / 180;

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
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.click('#play');
  await page.mouse.move(640, 360);
  await page.waitForTimeout(2600);
  // Fake the lock so real mousemove reaches the controller (input.ts gates on
  // `document.pointerLockElement === canvas`).
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
    window.terrafront.setElevationLimitDeg?.(70);
    window.terrafront.setFaceGateDeg?.(180);
    window.terrafront.setPitchGateDeg?.(30);
  });
  await page.waitForTimeout(300);

  const look = async (deg) => {
    const p = await page.evaluate(() => window.__laas.getPose());
    await page.evaluate(({ q, pitch }) => window.__laas.setPose({ p: q, pitch }), {
      q: p.p, pitch: deg * DEG,
    });
    await page.waitForTimeout(760); // AIM_PITCH_SMOOTH = 8/s → settled
  };
  /**
   * P405 note: "crosshair on a body" is now a WEAPON-UP state by design, so the
   * lowered-carry leg has to be measured pointing at nothing — otherwise a
   * zombie walking across the centre line opens the gate and the test reads the
   * new feature as a P403 regression. Scans the heading for a body-free ray.
   */
  const safeYaw = async () => {
    const found = await page.evaluate(async () => {
      const p = window.__laas.getPose();
      const me = window.__tf.me;
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      for (let i = 0; i < 48; i++) {
        const yaw = (i / 48) * Math.PI * 2;
        window.__laas.setPose({ p: [me.x, me.y, me.z], yaw, pitch: 0 });
        await frame();
        if (window.__tf.xhair.aimMob === 0) return yaw;
      }
      return p.yaw;
    });
    return found;
  };
  let aimYaw = await safeYaw();
  const info = () => page.evaluate(() => window.__tf.avatar.aimPitchInfo());
  const camPitch = () => page.evaluate(() => window.terrafront.controls.pitch);

  /**
   * One posture: measure the torso at level and at 25° up WITHOUT changing the
   * posture in between (holding the trigger swaps the upper-body clip, so the
   * absolute chest angle is meaningless across postures — only the delta is).
   */
  const sweep = async (tag, press = null) => {
    // Re-pick a body-free heading: the horde keeps walking, and a body that
    // drifted onto the centre line would open the P405 pose mid-measurement.
    aimYaw = await safeYaw();
    const hold = async () => {
      if (!press) return;
      await page.mouse.down({ button: press });
      await page.waitForTimeout(160);
    };
    const drop = async () => {
      if (press) await page.mouse.up({ button: press }).catch(() => {});
    };
    await look(0);
    await hold();
    const level = await info();
    await drop();
    await look(-25);
    await hold();
    const up = await info();
    await drop();
    const dLean = +(up.leanDeg - level.leanDeg).toFixed(2);
    const dChest = +(up.chestDeg - level.chestDeg).toFixed(2);
    console.log(`\n-- ${tag} --`);
    console.log(`  level: on=${level.on} appliedPitch=${level.pitch} lean=${level.leanDeg}°`);
    console.log(`  up25 : on=${up.on} appliedPitch=${up.pitch} lean=${up.leanDeg}°`
      + `  Δlean ${dLean}°  Δchest ${dChest}°`);
    return { level, up, dLean, dChest, on: up.on || level.on };
  };

  // 1. lowered carry — layer OFF, torso must not move
  const lowered = await sweep('lowered carry (no aim, no trigger)');
  check(!lowered.on, 'lowered carry: layer is off', `on=${lowered.on}`);
  check(Math.abs(lowered.dChest) < 2.0,
    'lowered carry: torso does NOT follow a 25° crosshair move', `Δchest ${lowered.dChest}°`);

  // 2. trigger held — layer ON, torso bends. The magnitude is judged on
  // `chestDeg` (one bone's own world axis, 1:1 with the joint angle) because
  // `leanDeg` is the hips→head chord and the aim clip's own head-forward lean
  // eats about half of it. The sign is not asserted: chestDeg is world-space.
  const firing = await sweep('trigger held (hip carry)', 'left');
  check(firing.on, 'trigger held: layer is on', `on=${firing.on}`);
  check(Math.abs(firing.dChest) > 8,
    'trigger held: torso follows the crosshair', `Δchest ${firing.dChest}°`);

  // 3. released — P131b holds the aim POSE for 3 s, so wait it out before
  // repeating the lowered sweep (otherwise the clip baseline, not the gate,
  // decides the number).
  console.log('\nwaiting out the 3 s aim-pose hold…');
  await page.waitForTimeout(3400);
  const after = await sweep('released (3.4 s later), trigger untouched');
  check(!after.on, 'released: gate closes again', `on=${after.on}`);
  check(Math.abs(after.dChest) < 2.0,
    'released: torso stops following', `Δchest ${after.dChest}°`);
  check(Math.abs(after.up.pitch) < 0.02, 'released: applied pitch decays to zero', `pitch ${after.up.pitch}`);

  // 4. ADS — rig owns the camera, so drag the real mouse. The torso CHANGE is
  // judged on |Δchest|: chestDeg is a world-space bone axis, so its sign flips
  // with the body heading (which P405 now pins to the camera whenever a body is
  // under the crosshair), exactly like leanDeg below.
  console.log('\nturning the camera to a body-free heading…');
  aimYaw = await safeYaw();
  await page.waitForTimeout(300);
  await page.mouse.move(640, 360);
  await page.waitForTimeout(200);
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(500);
  const adsLevel = await info();
  const p0 = await camPitch();
  await page.mouse.move(640, 140, { steps: 14 });
  await page.waitForTimeout(700);
  const adsUp = await info();
  const p1 = await camPitch();
  await page.mouse.up({ button: 'right' }).catch(() => {});
  const adsLean = +(adsUp.leanDeg - adsLevel.leanDeg).toFixed(2);
  const adsChest = +(adsUp.chestDeg - adsLevel.chestDeg).toFixed(2);
  const camDelta = +(((p1 - p0) * 180) / Math.PI).toFixed(2);
  console.log(`\n-- ADS (right button, mouse dragged up) --`);
  console.log(`  on=${adsUp.on} appliedPitch=${adsUp.pitch} camera ${camDelta}°`
    + ` · Δchest ${adsChest}° (Δlean ${adsLean}°)`);
  check(adsUp.on, 'ADS: layer is on', `on=${adsUp.on}`);
  check(Math.abs(camDelta) > 5, 'ADS: the drag pitched the camera', `${camDelta}°`);
  check(Math.abs(adsChest) > 6,
    'ADS: torso follows the crosshair', `Δchest ${adsChest}° for camera ${camDelta}°`);

  const errs = await page.evaluate(() => (window.__laas?.errors ?? []).length);
  check(errs === 0, 'zero console errors', `${errs}`);
} catch (e) {
  console.log('ERROR', e.message);
  fail++;
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
