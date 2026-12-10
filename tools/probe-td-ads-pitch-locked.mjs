/**
 * P432: top-down ADS with a LOCKED body — mouse pitch must stay controllable.
 *
 * Owner: "俯视模式下，进入 ads 后有时无法控制瞄准俯仰" + "通常是在锁定丧尸时候发生的".
 * P404 re-solves the entry pitch to the locked body's chest and stores the
 * remaining travel in `adsPitchDrop`. That servo must not keep steering after
 * the player takes over with the mouse; otherwise the view snaps back to the
 * chest angle and reads as "pitch is stuck".
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 300 node tools/probe-td-ads-pitch-locked.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-locked-pitch-profile`, {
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

const read = () => page.evaluate(() => {
  const c = window.terrafront.controls;
  const td = window.__tf.xhair.td;
  const ads = window.terrafront.adsView();
  return {
    pitch: c.pitch * 180 / Math.PI,
    target: td.target,
    snap: td.snap,
    aiming: c.aiming,
    locked: c.locked,
    goal: ads.goal * 180 / Math.PI,
    drop: ads.drop,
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
  await page.waitForTimeout(2500); // let the first wave of bodies reach the client
  await page.evaluate(() => {
    window.__laas.onTimePacket = () => {};
    window.terrafront.freezeTruth(true);
    window.terrafront.topDown.enabled = true;
  });
  await page.waitForTimeout(600);

  // Pick a body that is nearly still, then re-pin the local body 7 m away.
  const pick = await page.evaluate(async () => {
    const snap = () => [...window.__tf.net.mobs.values()]
      .filter((m) => m.alive).map((m) => ({ id: m.id, x: m.x, z: m.z }));
    const a = snap();
    await new Promise((r) => setTimeout(r, 500));
    const b = new Map(snap().map((m) => [m.id, m]));
    let best = null;
    for (const m of a) {
      const n = b.get(m.id);
      if (!n) continue;
      const d = Math.hypot(n.x - m.x, n.z - m.z);
      if (!best || d < best.d) best = { id: m.id, d, x: n.x, z: n.z };
    }
    return best;
  });
  if (!pick) throw new Error('no live body to lock');
  await page.evaluate((id) => {
    window.__pin = { on: true };
    const tick = () => {
      if (!window.__pin?.on) return;
      const m = window.__tf.net.mobs.get(id);
      if (m) window.terrafront.teleport(m.x + 7, m.z);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, pick.id);
  await page.mouse.move(640, 360);
  await page.waitForTimeout(700);

  // Scan for a cursor pixel that actually produces the P404 lock. A closed-loop
  // Newton solve on `td.tx/tz` can land ON the body yet still be rejected by
  // `t < groundT` (hill in front), so the lock state itself is the only oracle.
  const scan = () => page.evaluate(async () => {
    const c = window.terrafront.controls;
    const td = window.__tf.xhair.td;
    let best = null;
    for (let gy = 0.35; gy <= 0.92; gy += 0.04) {
      for (let gx = 0.15; gx <= 0.85; gx += 0.05) {
        c.cursor.x = innerWidth * gx;
        c.cursor.y = innerHeight * gy;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const target = td.target;
        const snap = td.snap;
        if (target === 0 && snap < 0.35) continue;
        const score = (target !== 0 ? 2 : 0) + snap;
        if (!best || score > best.score) {
          best = { cx: c.cursor.x, cy: c.cursor.y, target, snap, score };
        }
      }
    }
    return best;
  });
  let solved = null;
  let before = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    solved = await scan();
    if (!solved) continue;
    await page.mouse.move(solved.cx, solved.cy);
    await page.waitForTimeout(150);
    before = await read();
    // P404 treats a hard target OR the soft band's >=0.35 pull as "locked".
    if (before.target !== 0 || before.snap >= 0.35) break;
  }
  if (!solved || !before || (before.target === 0 && before.snap < 0.35)) {
    throw new Error('the body never stayed inside the lock band long enough to test');
  }
  console.log(`      body ${pick.id} at (${solved.cx.toFixed(0)}, ${solved.cy.toFixed(0)})`
    + ` · target ${before.target} · snap ${before.snap.toFixed(2)} · pitch ${before.pitch.toFixed(1)}°`);
  check('the body is locked before ADS (hard or soft band)', true,
    `target ${before.target} · snap ${before.snap.toFixed(2)}`);

  // Enter ADS. Measure immediately, while the P404 entry servo still owes
  // travel; a real player starts nudging the mouse at just this point.
  await page.mouse.click(solved.cx, solved.cy, { button: 'right' });
  await page.waitForTimeout(50);
  const a = await read();
  const drag = async (dir) => {
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(solved.cx, solved.cy + dir * 20 * i);
      await page.waitForTimeout(30);
    }
    return read();
  };
  const up = await drag(-1);
  const down = await drag(1);
  await page.waitForTimeout(800);
  const settled = await read();
  console.log(`      ADS pitch ${before.pitch.toFixed(1)}° → entry ${a.pitch.toFixed(1)}°`
    + ` (goal ${a.goal.toFixed(1)}°, drop ${a.drop.toFixed(3)}) → mouse-up ${up.pitch.toFixed(1)}°`
    + ` (drop ${up.drop.toFixed(3)}) → mouse-down ${down.pitch.toFixed(1)}°`
    + ` (drop ${down.drop.toFixed(3)}) → settled ${settled.pitch.toFixed(1)}°`);
  check('locked ADS takes the pointer lock', a.locked === true && a.aiming === true,
    `locked ${a.locked} · aiming ${a.aiming}`);
  check('mouse up changes pitch during entry', Math.abs(up.pitch - a.pitch) > 3,
    `Δ ${(up.pitch - a.pitch).toFixed(1)}°`);
  check('mouse down changes pitch during entry', Math.abs(down.pitch - up.pitch) > 3,
    `Δ ${(down.pitch - up.pitch).toFixed(1)}°`);
  check('the entry servo always finishes', Math.abs(settled.drop) < 1e-3,
    `drop ${settled.drop.toFixed(4)} rad after 800 ms`);

  // The lock can still be refused (Chrome cooldown, iframe, policy). ADS must
  // remain usable: unlocked mousemove still carries movementX/Y in this mode.
  await page.mouse.click(solved.cx, solved.cy, { button: 'right' });
  await page.waitForFunction(() => window.terrafront.controls.topDown === true,
    undefined, { timeout: 10000, polling: 100 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    window.__deniedLock = true;
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new Error('denied'));
  });
  await page.mouse.click(solved.cx, solved.cy, { button: 'right' });
  await page.waitForTimeout(500);
  const deniedA = await read();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(solved.cx, solved.cy - 20 * i);
    await page.waitForTimeout(30);
  }
  const deniedB = await read();
  console.log(`      lock denied: locked ${deniedA.locked} · pitch ${deniedA.pitch.toFixed(1)}° → ${deniedB.pitch.toFixed(1)}°`);
  check('ADS pitch works even when pointer lock is refused',
    deniedB.aiming === true && Math.abs(deniedB.pitch - deniedA.pitch) > 3,
    `Δ ${(deniedB.pitch - deniedA.pitch).toFixed(1)}° · locked ${deniedA.locked}`);
} catch (err) {
  console.log('ERROR', err?.message ?? err);
  fail++;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await ctx.close();
}
