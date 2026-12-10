/**
 * P432: top-down ADS — mouse pitch must stay controllable across re-entry.
 *
 * Owner report: "俯视模式下，进入 ads 后有时无法控制瞄准俯仰".
 * The overhead rig plays UNLOCKED; entering ADS asks for pointer lock on the
 * right mousedown. Chrome refuses a re-lock for ~1 s after `exitPointerLock`,
 * which the mode does on every overhead frame. If that request is refused and
 * silently swallowed, `Controls.update` drops every look delta (`if (!locked)
 * return`) — yaw and pitch are frozen for the whole ADS session.
 *
 * This probe drives short OFF→ON cycles to hit that cooldown and asserts both
 * the lock state and a real pitch change from a mouse move.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-td-ads-pitch-lock.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-td-ads-pitch-profile`, {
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

const read = () => page.evaluate(() => {
  const c = window.terrafront.controls;
  return {
    pitch: c.pitch * 180 / Math.PI,
    aiming: c.aiming,
    topDown: c.topDown,
    tdMode: c.tdMode,
    locked: c.locked,
    lockEl: document.pointerLockElement?.tagName ?? null,
    ads: window.terrafront.adsView(),
  };
});

try {
  await page.goto(`${BASE}/?v=${Date.now()}&td=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.evaluate(() => {
    window.terrafront.topDown.enabled = true;
    window.__lockErrors = [];
    document.addEventListener('pointerlockerror', () => window.__lockErrors.push(performance.now()));
  });
  await page.waitForFunction(() => window.terrafront.controls.topDown === true,
    undefined, { timeout: 10000, polling: 100 });
  await page.waitForTimeout(1200); // let any start-up pointer-lock cooldown expire

  const box = await page.evaluate(() => {
    const r = document.querySelector('canvas:not(#minimap)').getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  await page.mouse.move(box.x, box.y, { steps: 3 });
  await page.waitForTimeout(300);

  const cycle = async (label, offMs, waitMs) => {
    await page.mouse.click(box.x, box.y, { button: 'right' });
    await page.waitForTimeout(waitMs);
    const a = await read();
    await page.mouse.move(box.x, box.y - 160, { steps: 8 });
    await page.waitForTimeout(180);
    const b = await read();
    console.log(`      ${label}: lock ${a.locked} (${a.lockEl}) · aim ${a.aiming} · pitch ${a.pitch.toFixed(1)}° → ${b.pitch.toFixed(1)}°`);
    check(`${label}: ADS took pointer lock`, a.locked === true && a.aiming === true,
      `locked ${a.locked} · element ${a.lockEl}`);
    check(`${label}: mouse still owns pitch`, Math.abs(b.pitch - a.pitch) > 3,
      `Δ ${(b.pitch - a.pitch).toFixed(1)}°`);
    // back to top-down; this calls exitPointerLock, starting the cooldown
    await page.mouse.click(box.x, box.y, { button: 'right' });
    await page.waitForTimeout(offMs);
    const off = await read();
    console.log(`      ${label} → overhead: tdMode ${off.tdMode} · topDown ${off.topDown} · locked ${off.locked}`);
  };

  await cycle('cold ADS', 900, 900);
  await cycle('quick re-entry (150 ms after exit)', 150, 900);
  await cycle('quick re-entry (50 ms after exit)', 50, 900);

  // The reported case: enter ADS from a steep overhead depression and try to
  // raise the view IMMEDIATELY. `adsPitchDrop` steers pitch toward level every
  // frame; if it is strong enough to eat the player's deltas, the mouse feels
  // dead until the servo finishes.
  const lowY = box.y + 260;
  await page.mouse.move(box.x, lowY, { steps: 3 });
  await page.waitForTimeout(300);
  const before = await read();
  await page.mouse.click(box.x, lowY, { button: 'right' });
  await page.waitForTimeout(60);
  const a = await read();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(box.x, lowY - 20 * i);
    await page.waitForTimeout(30);
  }
  const b = await read();
  await page.waitForTimeout(900);
  const c = await read();
  console.log(`      immediate steer: overhead pitch ${before.pitch.toFixed(1)}° → ADS ${a.pitch.toFixed(1)}°`
    + ` · drop ${a.ads.drop.toFixed(3)} rad · after mouse ${b.pitch.toFixed(1)}° (drop ${b.ads.drop.toFixed(3)})`
    + ` · settled ${c.pitch.toFixed(1)}° (drop ${c.ads.drop.toFixed(3)})`);
  check('mouse can steer pitch during the ADS entry blend', Math.abs(b.pitch - a.pitch) > 3,
    `Δ ${(b.pitch - a.pitch).toFixed(1)}° while drop was ${a.ads.drop.toFixed(3)} rad`);
  check('the entry servo always finishes', Math.abs(c.ads.drop) < 1e-3,
    `drop after 900 ms ${c.ads.drop.toFixed(4)} rad`);

  const errs = await page.evaluate(() => window.__lockErrors.length);
  console.log(`      pointerlockerror events: ${errs}`);
} catch (err) {
  console.log('ERROR', err?.message ?? err);
  fail++;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await ctx.close();
}
