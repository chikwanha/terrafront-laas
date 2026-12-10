/**
 * P393g: view-mode edge cases around the top-down ⇄ ADS switch.
 *
 *   1. overhead rig — W walks up the fixed overhead screen (movement yaw is
 *      `topDownSettings.yawDeg`, not the cursor aim);
 *   2. ADS inside the view — W follows the AIM yaw, like third person;
 *   3. the mode switch mid-morph — leaving the view drops the morph factor, so
 *      coming back lands on the overhead rig instead of parking near the boom.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-td-mode-edges.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-tdedge-profile`, {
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

const state = () => page.evaluate(() => {
  const cam = window.__tf.camera;
  const me = window.__tf.me;
  const c = window.terrafront.controls;
  return {
    p: [me.x, me.y, me.z],
    camUp: cam.position.y - me.y,
    camOut: Math.hypot(cam.position.x - me.x, cam.position.z - me.z),
    yaw: c.yaw,
    pitch: c.pitch,
    topDown: c.topDown,
    aiming: c.aiming,
    locked: c.locked,
    enabled: window.terrafront.topDown?.enabled,
  };
});

const walk = async (ms) => {
  const a = await state();
  await page.keyboard.down('w');
  await page.waitForTimeout(ms);
  await page.keyboard.up('w');
  await page.waitForTimeout(120);
  const b = await state();
  const dx = b.p[0] - a.p[0];
  const dz = b.p[2] - a.p[2];
  const len = Math.hypot(dx, dz) || 1;
  return { dx, dz, len, a, b };
};

const dotFwd = (w, yaw) => (w.dx / w.len) * -Math.sin(yaw) + (w.dz / w.len) * -Math.cos(yaw);

try {
  await page.goto(`${BASE}/?v=${Date.now()}&td=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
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

  // Cursor well to the RIGHT of the body: the solved aim yaw is ≈ −π/2 (+x),
  // which the fixed overhead movement yaw (0, −z) cannot be confused with.
  await page.mouse.move(box.x + box.w * 0.82, box.y + box.h * 0.5, { steps: 3 });
  await page.waitForTimeout(400);
  const s0 = await state();
  const yaw0 = s0.yaw;
  console.log(`      aim yaw ${yaw0.toFixed(3)} rad (expect ≈ −1.571)`);

  // ---------------------------------------------------------- 1. overhead rig
  const w1 = await walk(350);
  const d1 = dotFwd(w1, 0); // overhead move yaw is fixed at yawDeg 0
  check('overhead rig: W walks up the fixed screen',
    w1.len > 0.15 && d1 > 0.7,
    `${w1.len.toFixed(2)} m, dot(overhead) ${d1.toFixed(2)}, dot(aim yaw) ${dotFwd(w1, yaw0).toFixed(2)}`);

  // -------------------------------------------------------------- 2. ADS walk
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(700);
  const sAds = await state();
  const w2 = await walk(350);
  const d2 = dotFwd(w2, sAds.yaw);
  check('ADS: W follows the aim yaw',
    w2.len > 0.15 && d2 > 0.7 && Math.abs(dotFwd(w2, 0)) < 0.7,
    `${w2.len.toFixed(2)} m, dot(aim) ${d2.toFixed(2)}, dot(overhead) ${dotFwd(w2, 0).toFixed(2)}`);

  // ------------------------------------- 3. switch off mid-morph, then back on
  await page.waitForTimeout(150); // let the morph build a nonzero blend
  await page.evaluate(() => {
    const boxEl = document.getElementById('qa-topdown');
    boxEl.checked = false;
    boxEl.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(700);
  const sOff = await state();
  // The view is gone, so this is plain third-person ADS: the lock must stay
  // (that is how ADS controls in this game work) and the camera must already be
  // the boom — not parked near the overhead rig.
  check('switch OFF in ADS hands over to the normal locked third-person ADS',
    sOff.enabled === false && sOff.locked === true && sOff.camUp < 8 && sOff.aiming === true,
    `enabled ${sOff.enabled} · locked ${sOff.locked} · cam ${sOff.camOut.toFixed(2)} m out / ${sOff.camUp.toFixed(2)} m up`);

  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(500);
  const sRel = await state();
  // Third person keeps the pointer locked for the whole session (that is the
  // mode's normal contract); what must change is the boom — back to the hip.
  check('releasing the button outside the view returns to the hip boom',
    sRel.aiming === false && sRel.camOut > 2.6 && sRel.camUp < 8,
    `aiming ${sRel.aiming} · cam ${sRel.camOut.toFixed(2)} m out / ${sRel.camUp.toFixed(2)} m up`);

  await page.evaluate(() => {
    const boxEl = document.getElementById('qa-topdown');
    boxEl.checked = true;
    boxEl.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(220);
  const sBack = await state();
  check('switching back ON lands on the overhead rig (no stale morph)',
    sBack.enabled === true && sBack.topDown === true && sBack.camUp > 8,
    `cam ${sBack.camOut.toFixed(2)} m out / ${sBack.camUp.toFixed(2)} m up`);

  await page.screenshot({ path: `shots/td-edges-${Date.now()}.png` });
} catch (err) {
  console.log('ERROR', err?.message ?? err);
  fail++;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await ctx.close();
}
