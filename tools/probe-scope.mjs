/**
 * P435: the MK14 scope — wheel-up in ADS enters (8x vs the naked eye),
 * wheel-down exits. Third person only (`?td=0`: the overhead mode would eat
 * the whole flow, P392 defaults ON).
 *
 * Headless swiftshader runs at ~5 fps, so every assertion is EVENT-DRIVEN
 * (waitForFunction on fov convergence / scoped flag / overlay opacity) —
 * fixed sleeps made the same build flaky.
 *
 * Usage: node tools/run-probe.mjs 180 node tools/probe-scope.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

let fails = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) fails++;
};

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto(`${BASE}/?td=0&v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2500);
  await page.evaluate(() => window.terrafront.freezeTruth(true));

  // --- helpers ---------------------------------------------------------------
  const readAdsFov = () => page.evaluate(() => window.terrafront.camSettings.adsFov);
  const nakedFov = await page.evaluate(() => window.terrafront.camSettings.fov);
  const scopeFov = 2 * Math.atan(Math.tan((nakedFov * Math.PI) / 360) / 8) * (180 / Math.PI);

  const waitScoped = (on, timeout = 15000) => page.waitForFunction(
    (v) => Boolean(window.terrafront.scope?.().scoped) === v,
    on, { timeout },
  ).then(() => true).catch(() => false);

  const waitFov = (goal, tol = 1.0, timeout = 20000) => page.waitForFunction(
    ([g, t]) => Math.abs(window.terrafront.engine.camera.fov - g) < t,
    [goal, tol], { timeout },
  ).then(() => true).catch(() => false);

  const waitOverlay = (on, timeout = 15000) => page.waitForFunction(
    (v) => {
      const o = document.getElementById('scope-overlay');
      return o && (v ? o.style.opacity === '1' : o.style.display === 'none');
    },
    on, { timeout },
  ).then(() => true).catch(() => false);

  const state = () => page.evaluate(() => {
    const g = window.terrafront; // spread of game.refs
    // P436: the scope hides MESHES (group stays visible — the muzzle light
    // must remain in the graph or pipelines rebuild). Assert at mesh level.
    let mesh = null;
    let meshHidden = true;
    g.meAvatar.group.traverse((o) => {
      if (o.isMesh && mesh === null) { mesh = o.uuid; meshHidden = !o.visible; }
    });
    return {
      aiming: g.controls.aiming, scoped: g.scope().scoped,
      fov: g.engine.camera.fov,
      meshHidden,
      overlay: document.getElementById('scope-overlay')?.style.opacity ?? 'absent',
    };
  });

  const aim = (on) => page.evaluate((v) => {
    // P434 click-latched ADS: one right mousedown toggles.
    const c = window.terrafront.controls;
    c.adsToggle = true;
    const canvas = document.querySelector('#app canvas');
    if ((v && !c.aiming) || (!v && c.aiming)) {
      canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    }
  }, on);
  const waitAim = (on, timeout = 15000) => page.waitForFunction(
    (v) => Boolean(window.terrafront.controls.aiming) === v,
    on, { timeout },
  ).then(() => true).catch(() => false);
  const wheel = (dir) => page.mouse.wheel(0, dir * 120);

  // 1. carbine: wheel must be a no-op
  await page.keyboard.press('Digit1');
  await page.waitForTimeout(2300); // switch anim (P171 tail ≈ 1.95 s)
  await aim(true); check('carbine ADS entered', await waitAim(true));
  await wheel(-1);
  await page.waitForTimeout(800);
  let s = await state();
  check('carbine ADS: wheel does not scope', s.scoped === false, `fov=${s.fov.toFixed(1)}`);

  // 2. rifle: wheel up -> scope
  await page.keyboard.press('Digit2');
  await page.waitForTimeout(2300);
  await aim(false); await waitAim(false);
  await aim(true); await waitAim(true);
  await wheel(-1); // up
  check('rifle ADS wheel-up -> scoped', await waitScoped(true));
  check('scope fov eases to 8x target', await waitFov(scopeFov), `target=${scopeFov.toFixed(2)}`);
  s = await state();
  check('avatar meshes hidden in scope', s.meshHidden === true);
  check('2D scope overlay shown', await waitOverlay(true));
  // P436: the spread RING stays visible inside the scope (owner request), only
  // the four ADS ticks hide — assert the ring style survived the mode flip.
  const ringInfo = await page.evaluate(() => {
    const ch = document.getElementById('crosshair');
    return { scoped: document.getElementById('hud').classList.contains('scoped'),
      ringShown: getComputedStyle(ch, '::before').borderTopWidth !== '0px',
      tickHidden: getComputedStyle(ch.querySelector('i')).display === 'none' };
  });
  check('spread ring shown inside scope', ringInfo.scoped && ringInfo.ringShown && ringInfo.tickHidden,
    JSON.stringify(ringInfo));

  // 3. wheel down -> plain ADS again
  await wheel(1);
  check('wheel-down exits scope', await waitScoped(false));
  check('fov back to ADS', await waitFov(await readAdsFov()));
  s = await state();
  check('avatar meshes restored after exit', s.meshHidden === false);
  check('overlay hidden after exit', await waitOverlay(false));

  // 4. releasing ADS drops the scope
  await wheel(-1); check('re-enter scope', await waitScoped(true));
  await aim(false); await waitAim(false);
  check('releasing ADS exits scope', await waitScoped(false));
  check('overlay cleared after aim release', await waitOverlay(false));

  // 5. reload drops the scope
  await aim(true); await waitAim(true);
  await wheel(-1); check('re-enter scope (2)', await waitScoped(true));
  // fire one round so the mag is not full (a full mag refuses the reload)
  await page.mouse.down(); await page.waitForTimeout(350); await page.mouse.up();
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(600);
  s = await state();
  check('reload exits scope', s.scoped === false);

  // 6. F1 master gate
  await page.evaluate(() => {
    const box = document.querySelector('#qa-scope-enabled');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
  });
  await aim(true); await waitAim(true);
  await wheel(-1);
  await page.waitForTimeout(800);
  s = await state();
  check('F1 off: wheel dead', s.scoped === false, `fov=${s.fov.toFixed(1)}`);
  await page.evaluate(() => {
    const box = document.querySelector('#qa-scope-enabled');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
  });

  console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILURES`);
} catch (e) {
  console.log('PROBE ERR', e.message);
  fails++;
} finally {
  await browser.close();
  process.exit(fails === 0 ? 0 : 1);
}
