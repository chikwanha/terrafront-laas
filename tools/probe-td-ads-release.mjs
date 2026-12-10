/**
 * P397: the top-down ⇄ ADS handover, end to end.
 *
 * Three things are asserted, each one an owner report:
 *
 *   1. ENTER — "俯视模式进入 ads 要自动拉平俯仰". The overhead aim solves a
 *      downward pitch from the cursor's ground point (tens of degrees); entering
 *      ADS must bleed that out to level within ~0.3 s, while mouse look still
 *      owns the view afterwards.
 *   2. RELEASE — "镜头距离会拉远一下再拉回". Camera→player distance must rise
 *      MONOTONICALLY back to the rig, with no overshoot past the rest pose.
 *   3. RELEASE, fov — the same report's real cause: fov used to be pushed to the
 *      third-person value (56) by the boom block and only then eased back to the
 *      rig's (40), which reads as a zoom-out-then-in. It must now go straight
 *      from the ADS cone to the rig value without overshooting either.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-td-ads-release.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-topdown-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `   ${detail}`}`);
};
const DEG = 180 / Math.PI;

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2500);

  const box = await page.evaluate(() => {
    const el = document.querySelector('canvas:not(#minimap)');
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) };
  });
  // Cursor low in the frame → the overhead aim solves a clearly downward pitch,
  // which is the value the ADS entry has to flatten. Scanned rather than fixed:
  // a body under that pixel pulls the aim onto its chest (a shallow pitch to a
  // near target), and the horde is dense enough that a fixed pixel is a coin
  // flip. Requires BOTH no snap and a steep pitch, so the leg still measures
  // what it says it measures.
  const lowPx = await page.evaluate(async () => {
    const c = window.terrafront.controls;
    const td = window.__tf.xhair.td;
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    for (let gy = 0.95; gy >= 0.80; gy -= 0.03) {
      for (let gx = 0.2; gx <= 0.8; gx += 0.05) {
        c.cursor.x = innerWidth * gx;
        c.cursor.y = innerHeight * gy;
        await frame();
        if (td.target === 0 && td.snap === 0 && c.pitch > 8 * Math.PI / 180) {
          return { x: innerWidth * gx, y: innerHeight * gy };
        }
      }
    }
    return null;
  });
  if (!lowPx) throw new Error('no body-free pixel in the lower band resolves a steep pitch');
  await page.mouse.move(lowPx.x, lowPx.y, { steps: 2 });
  await page.waitForTimeout(300);

  const state = () => page.evaluate(() => {
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const c = window.terrafront.controls;
    return {
      pitchDeg: c.pitch * 180 / Math.PI,
      yaw: c.yaw,
      aiming: c.aiming,
      locked: c.locked,
      topDown: c.topDown,
      fov: cam.fov,
      d: Math.hypot(cam.position.x - me.x, cam.position.y - (me.y + 1.0), cam.position.z - me.z),
      y: cam.position.y,
      tdFov: window.terrafront.topDown.fov,
      adsFov: window.terrafront.camSettings.adsFov,
      hipBoom: window.terrafront.camSettings.hipBoom,
    };
  });

  const s0 = await state();
  console.log(`      rig: td.fov ${s0.tdFov}° · ADS fov ${s0.adsFov}° · camera fov ${s0.fov.toFixed(1)}°`);
  check('overhead: the cursor low in frame aims DOWN (the pitch that must flatten)',
    s0.pitchDeg > 8 && s0.aiming === false,
    `pitch ${s0.pitchDeg.toFixed(1)}° · aiming ${s0.aiming}`);

  // ------------------------------------------------------------ 1. ENTER ADS
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(420);
  const ads = await state();
  check('entering ADS flattens the inherited pitch',
    Math.abs(ads.pitchDeg) < 4,
    `pitch ${s0.pitchDeg.toFixed(1)}° → ${ads.pitchDeg.toFixed(1)}° after 420 ms`);
  check('entering ADS hands fov to the ADS cone',
    Math.abs(ads.fov - s0.adsFov) < 1.5,
    `fov ${ads.fov.toFixed(1)}° vs adsFov ${s0.adsFov}°`);
  check('the ADS camera is on the shoulder, not the rig',
    ads.d < 4 && ads.aiming === true,
    `cam ${ads.d.toFixed(2)} m out · aiming ${ads.aiming} · locked ${ads.locked}`);

  // mouse look must still own the pitch once the flatten ran
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.82 - 160, { steps: 6 });
  await page.waitForTimeout(220);
  const up = await state();
  check('after the flatten, mouse look still owns the pitch',
    Math.abs(up.pitchDeg - ads.pitchDeg) > 2,
    `pitch ${ads.pitchDeg.toFixed(1)}° → ${up.pitchDeg.toFixed(1)}° after a mouse move`);

  // --------------------------------------------------------- 2/3. RELEASE
  await page.evaluate(() => {
    window.__rec = [];
    const c = window.terrafront.controls;
    const loop = () => {
      const cam = window.__tf.camera;
      const me = window.__tf.me;
      window.__rec.push({
        t: performance.now(),
        d: Math.hypot(cam.position.x - me.x, cam.position.y - (me.y + 1.0), cam.position.z - me.z),
        fov: cam.fov,
        aim: c.aiming,
      });
      if (window.__recOn) requestAnimationFrame(loop);
    };
    window.__recOn = true;
    requestAnimationFrame(loop);
  });
  // P393h: inside the overhead mode the right button is a CLICK-TOGGLE —
  // the mouseup alone does not release. A second click is the release edge.
  await page.mouse.up({ button: 'right' });
  await page.mouse.down({ button: 'right' });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(1500);
  const rest = await state();
  const frames = await page.evaluate(() => {
    window.__recOn = false;
    return window.__rec.map((f) => ({ t: f.t, d: f.d, fov: f.fov, aim: f.aim }));
  });

  const moving = frames.filter((f) => !f.aim);
  const dStart = moving.length ? moving[0].d : rest.d;
  let dPeak = -Infinity;
  let monotonic = true;
  for (const f of moving) {
    if (f.d > dPeak) dPeak = f.d;
    else if (dPeak - f.d > 0.2) monotonic = false;   // a real step BACK toward the body
  }
  const overshoot = dPeak - rest.d;
  console.log(`      ${frames.length} frames · d ${dStart.toFixed(2)} → ${rest.d.toFixed(2)} m`
    + ` · fov ${moving[0]?.fov.toFixed(1)} → ${moving[moving.length - 1]?.fov.toFixed(1)} (rest ${rest.fov.toFixed(1)})`);
  check('releasing pulls the camera straight back to the rig (no overshoot)',
    monotonic && overshoot < 0.25,
    `d ${dStart.toFixed(2)} → peak ${dPeak.toFixed(2)} · rest ${rest.d.toFixed(2)} · overshoot ${overshoot.toFixed(2)} m`);

  // fov must NOT pass through the third-person value on the way home
  const fovTop = Math.max(...moving.map((f) => f.fov));
  const ceiling = Math.max(s0.adsFov, rest.fov) + 1.5;
  check('releasing never widens fov past the third-person value',
    fovTop <= ceiling,
    `fov peak ${fovTop.toFixed(1)}° ≤ ${ceiling.toFixed(1)}° (ads ${s0.adsFov} / rig ${rest.fov.toFixed(1)})`);
  check('releasing lands on the rig fov',
    Math.abs(rest.fov - s0.tdFov) < 1.5,
    `fov ${rest.fov.toFixed(1)}° vs td.fov ${s0.tdFov}°`);
  check('back in the overhead view the cursor owns the pitch again',
    rest.topDown === true && rest.pitchDeg > 8,
    `topDown ${rest.topDown} · pitch ${rest.pitchDeg.toFixed(1)}°`);

  console.log(`\n${pass} passed, ${fail} failed`);
} catch (e) {
  console.log('ERROR', e.message);
  fail++;
} finally {
  await ctx.close();
  process.exitCode = fail === 0 ? 0 : 1;
}
