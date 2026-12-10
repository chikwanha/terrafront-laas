/**
 * P404: entering ADS with the reticle LOCKED keeps the body's elevation.
 *
 * Owner: "俯视模式进入 ads 的时候默认是俯仰拉平，增加一个设定：如果进入 ads 的
 * 时候准星锁定了敌人，则进入 ads 后的俯仰会根据敌人相对高低调整（即准星瞄准敌人
 * 所在位置）".
 *
 * P397 levels the inherited top-down pitch because an UNLOCKED cursor aims at the
 * ground (tens of degrees down) and ADS would stare at the grass. A LOCKED cursor
 * is different: `aimAt` already solved the angle from the shoulder through that
 * body's chest, and the ADS boom lies on that same ray, so keeping it puts the
 * screen-centred crosshair on the enemy. This probe pins:
 *
 *   1. locked entry  → the pitch is NOT levelled and the chest projects onto the
 *      screen centre (±45 px on a 720p frame; levelling moves it ~4x that);
 *   2. free entry    → still levelled to ~0 (the P397 path is untouched);
 *   3. the knob      → `topDown.adsLockPitch = false` restores always-level.
 *
 * The cursor is placed by a closed-loop Newton solve on the LIVE aim readout
 * (`xhair.td.tx/tz`), not by `camera.project`: the rig camera can be lifted out
 * of a slope, which makes the projection and the cursor ray disagree by metres.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 300 node tools/probe-td-ads-lock.mjs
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

/** pitch (deg), ADS state, and where the chest lands on the picture. */
const read = (id) => page.evaluate((mid) => {
  const cam = window.__tf.camera;
  const c = window.terrafront.controls;
  const m = window.__tf.net.mobs.get(mid);
  const r = document.querySelector('canvas:not(#minimap)').getBoundingClientRect();
  let dist = -1;
  let perp = -1;
  if (m) {
    const V = cam.position.constructor;
    const p = new V(m.x, m.y + 1.02, m.z).project(cam);
    const px = (p.x * 0.5 + 0.5) * r.width;
    const py = (-p.y * 0.5 + 0.5) * r.height;
    dist = Math.hypot(px - r.width * 0.5, py - r.height * 0.5);
    const fwd = new V(0, 0, -1).applyQuaternion(cam.quaternion);
    const rel = new V(m.x - cam.position.x, m.y + 1.02 - cam.position.y, m.z - cam.position.z);
    const along = rel.dot(fwd);
    perp = rel.addScaledVector(fwd, -along).length();
  }
  return {
    pitchDeg: c.pitch * (180 / Math.PI),
    aimTarget: window.__tf.xhair.td.target,
    snap: window.__tf.xhair.td.snap,
    ads: window.terrafront.adsView(),
    dist,
    perp,
    knob: window.terrafront.topDown.adsLockPitch,
  };
}, id);

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2500);

  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    // The body is teleported next to the body; without freezing the truth
    // correction the authority snaps it back within a frame or two.
    window.terrafront.freezeTruth(true);
    window.terrafront.topDown.enabled = true;
  });
  await page.waitForTimeout(700);

  // A STILL body is what makes the screen-centre check meaningful: the pin loop
  // keeps the player glued to it, so a walker would slide the geometry anyway.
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
  if (!pick) throw new Error('no live mob in the room — cannot test the lock');
  console.log(`      target body ${pick.id}: moved ${pick.d.toFixed(2)} m in 0.5 s`);

  // Re-pin the local body 7 m from it every frame (truth is frozen, so nothing
  // snaps back), which freezes the relative geometry the cursor solve sees.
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
  await page.evaluate((id) => { window.__pickId = id; }, pick.id);
  await page.mouse.move(640, 360);            // marks `cursorActive` for the solve
  await page.waitForTimeout(700);

  // Closed-loop cursor placement: walk the aim ground point onto the body.
  const solved = await page.evaluate(async (id) => {
    const c = window.terrafront.controls;
    const td = window.__tf.xhair.td;
    const frame = async (x, y) => {
      c.cursor.x = x;
      c.cursor.y = y;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { x: td.tx, z: td.tz, target: td.target };
    };
    let cx = innerWidth * 0.5;
    let cy = innerHeight * 0.55;
    let last = null;
    for (let it = 0; it < 6; it++) {
      const m = window.__tf.net.mobs.get(id);
      if (!m) return null;
      const a0 = await frame(cx, cy);
      last = { ...a0, cx, cy };
      if (a0.target === id) break;
      const S = 40;
      const a1 = await frame(cx + S, cy);
      const a2 = await frame(cx, cy + S);
      const j11 = (a1.x - a0.x) / S;
      const j12 = (a2.x - a0.x) / S;
      const j21 = (a1.z - a0.z) / S;
      const j22 = (a2.z - a0.z) / S;
      const det = j11 * j22 - j12 * j21;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-9) break;
      const ex = m.x - a0.x;
      const ez = m.z - a0.z;
      let u = (ex * j22 - ez * j12) / det;
      let v = (j11 * ez - j21 * ex) / det;
      const len = Math.hypot(u, v);
      if (len > 700) { u *= 700 / len; v *= 700 / len; }
      cx = Math.min(innerWidth - 4, Math.max(4, cx + u));
      cy = Math.min(innerHeight - 4, Math.max(4, cy + v));
    }
    const fin = await frame(cx, cy);
    return { cx, cy, target: fin.target, pitch: c.pitch, aim: { x: fin.x, z: fin.z }, last };
  }, pick.id);
  if (!solved) throw new Error('the target body vanished before it could be locked');
  console.log(`      cursor placed at (${solved.cx.toFixed(0)}, ${solved.cy.toFixed(0)})`
    + ` → target ${solved.target}`);
  if (solved.target !== pick.id) {
    const dbg = await page.evaluate(() => ({
      td: { ...window.__tf.xhair.td },
      cursorActive: window.terrafront.controls.cursorActive,
      cursor: { x: window.terrafront.controls.cursor.x, y: window.terrafront.controls.cursor.y },
      me: { x: window.__tf.me.x, y: window.__tf.me.y, z: window.__tf.me.z },
      mobAlive: window.__tf.net.mobs.get(window.__pickId ?? -1)?.alive ?? null,
    }));
    console.log('      DBG', JSON.stringify(dbg));
    throw new Error(`the cursor never locked the body (target ${solved.target})`);
  }
  await page.waitForTimeout(250);

  // ------------------------------------------ 1. LOCKED entry keeps the pitch
  const lock = await read(pick.id);
  console.log(`      locked: pitch ${lock.pitchDeg.toFixed(2)}° · target ${lock.aimTarget}`
    + ` · blend ${lock.ads.blend.toFixed(2)}`);
  check('the top-down solve locks the body', lock.aimTarget === pick.id,
    `target ${lock.aimTarget} vs ${pick.id}`);
  check('the locked pitch is a real angle (levelling would move it a lot)',
    Math.abs(lock.pitchDeg) > 2.5, `${lock.pitchDeg.toFixed(2)}°`);

  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(650);
  const ads = await read(pick.id);
  console.log(`      ADS: pitch ${ads.pitchDeg.toFixed(2)}° · blend ${ads.ads.blend.toFixed(3)}`
    + ` · goal ${(ads.ads.goal * 180 / Math.PI).toFixed(2)}° · chest ${ads.dist.toFixed(0)} px`
    + ` off centre · ${ads.perp.toFixed(2)} m off the sight axis`);
  check('ADS engaged (morph complete, camera on the shoulder)',
    ads.ads.aiming && ads.ads.blend > 0.98,
    `aiming ${ads.ads.aiming} · blend ${ads.ads.blend.toFixed(3)}`);
  check('a locked entry does NOT level the pitch',
    Math.abs(ads.pitchDeg - lock.pitchDeg) < 1.2,
    `${lock.pitchDeg.toFixed(2)}° → ${ads.pitchDeg.toFixed(2)}°`);
  check('the centred crosshair sits on the locked chest',
    ads.dist >= 0 && ads.dist < 45,
    `chest ${ads.dist.toFixed(0)} px from the screen centre · ${ads.perp.toFixed(2)} m off the axis`);
  await page.screenshot({ path: `shots/td-ads-lock-${Date.now()}.png` });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(900);

  // ------------------------------------- 2. FREE entry still levels (P397 path)
  await page.evaluate(() => { if (window.__pin) window.__pin.on = false; });
  await page.waitForTimeout(200);
  // Any pixel off every body with a clearly downward pitch will do; the frame's
  // bottom edge is not one of them on every terrain (a far hill sits level with
  // the shoulder there), so scan for a qualifying one instead of assuming.
  const spot = await page.evaluate(async () => {
    const c = window.terrafront.controls;
    const td = window.__tf.xhair.td;
    for (let gy = 0.55; gy <= 0.97; gy += 0.07) {
      for (let gx = 0.2; gx <= 0.86; gx += 0.11) {
        c.cursor.x = innerWidth * gx;
        c.cursor.y = innerHeight * gy;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        if (td.target === 0 && td.snap === 0 && c.pitch > (10 * Math.PI) / 180) {
          return { x: innerWidth * gx, y: innerHeight * gy, pitch: c.pitch };
        }
      }
    }
    return null;
  });
  if (!spot) throw new Error('no free downward pixel in the frame — cannot test the level path');
  await page.mouse.move(spot.x, spot.y, { steps: 2 });
  await page.waitForTimeout(350);
  const free = await read(pick.id);
  check('an unlocked cursor solves a downward pitch',
    free.aimTarget === 0 && free.pitchDeg > 6,
    `target ${free.aimTarget} · pitch ${free.pitchDeg.toFixed(1)}°`);
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(650);
  const freeAds = await read(pick.id);
  console.log(`      free entry: pitch ${free.pitchDeg.toFixed(1)}° → ${freeAds.pitchDeg.toFixed(1)}°`
    + ` · blend ${freeAds.ads.blend.toFixed(2)}`);
  check('an unlocked entry still levels out',
    freeAds.ads.aiming && Math.abs(freeAds.pitchDeg) < 4,
    `pitch ${freeAds.pitchDeg.toFixed(1)}° after 650 ms · aiming ${freeAds.ads.aiming}`);
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(900);

  // ----------------------------------------------- 3. the knob turns it off
  await page.evaluate(() => { window.terrafront.topDown.adsLockPitch = false; });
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
  await page.mouse.move(solved.cx, solved.cy, { steps: 2 });
  await page.waitForTimeout(800);
  const lock2 = await read(pick.id);
  check('knob off: the body is still locked', lock2.aimTarget === pick.id,
    `target ${lock2.aimTarget} · pitch ${lock2.pitchDeg.toFixed(1)}°`);
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(650);
  const offAds = await read(pick.id);
  console.log(`      knob off: pitch ${lock2.pitchDeg.toFixed(1)}° → ${offAds.pitchDeg.toFixed(1)}°`);
  check('knob off: a locked entry is levelled again',
    offAds.ads.aiming && Math.abs(offAds.pitchDeg) < 4,
    `pitch ${offAds.pitchDeg.toFixed(1)}° after 650 ms`);
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(400);

  // ------------------------------- 4. the chest-height knob (P406b, was pitch°)
  // The knob used to add DEGREES to the solved pitch; it now displaces the
  // chest in METRES. The proof is geometric, not angular: with a +H offset the
  // point (chest + H) must land on the screen centre and the chest itself must
  // drop down the frame by the corresponding pixels — i.e. the aim followed the
  // requested number of metres of body, whatever the range is.
  const aimPoint = (id, dy) => page.evaluate(({ id, dy }) => {
    const cam = window.__tf.camera;
    const m = window.__tf.net.mobs.get(id);
    const r = document.querySelector('canvas:not(#minimap)').getBoundingClientRect();
    if (!m) return null;
    const V = cam.position.constructor;
    const p = new V(m.x, m.y + 1.02 + dy, m.z).project(cam);
    const px = (p.x * 0.5 + 0.5) * r.width;
    const py = (-p.y * 0.5 + 0.5) * r.height;
    return {
      dist: Math.hypot(px - r.width * 0.5, py - r.height * 0.5),
      below: py - r.height * 0.5, // > 0 = under the centre line
    };
  }, { id, dy });

  /** Enter ADS locked with a given chest offset; report the pitch and where the
   *  chest / chest±H land on the frame. */
  const entryWith = async (offM) => {
    await page.evaluate(({ id, offM }) => {
      window.terrafront.topDown.adsLockPitch = true;
      window.terrafront.topDown.adsChestOffsetM = offM;
      window.__pin = { on: true };
      const tick = () => {
        if (!window.__pin?.on) return;
        const m = window.__tf.net.mobs.get(id);
        if (m) window.terrafront.teleport(m.x + 7, m.z);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, { id: pick.id, offM });
    await page.mouse.move(solved.cx, solved.cy, { steps: 2 });
    await page.waitForTimeout(800);
    await page.mouse.down({ button: 'right' });
    await page.waitForTimeout(700);
    const ads = await read(pick.id);
    const on = await aimPoint(pick.id, offM);
    const chest = await aimPoint(pick.id, 0);
    // With the knob off, the RAISED point must be off-centre — proof that the
    // entry is not simply aiming high all the time.
    const other = offM === 0 ? await aimPoint(pick.id, H) : null;
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(350);
    await page.evaluate(() => { if (window.__pin) window.__pin.on = false; });
    return { ads, on, chest, other };
  };

  const H = 0.9;
  const zero = await entryWith(0);
  console.log(`      offset 0: pitch ${zero.ads.pitchDeg.toFixed(2)}°`
    + ` · chest ${zero.chest.dist.toFixed(0)} px · chest+${H} ${zero.other.dist.toFixed(0)} px`);
  check('offset 0: the crosshair still sits on the chest',
    zero.ads.ads.aiming && zero.chest.dist < 40,
    `chest ${zero.chest.dist.toFixed(1)} px from centre`);
  check(`offset 0: the raised point is NOT centred (no aim-high bias)`,
    zero.other.dist > 60, `chest+${H} ${zero.other.dist.toFixed(1)} px from centre`);

  const up = await entryWith(H);
  console.log(`      offset +${H} m: pitch ${up.ads.pitchDeg.toFixed(2)}°`
    + ` · chest+${H} ${up.on.dist.toFixed(0)} px · chest ${up.chest.dist.toFixed(0)} px`);
  check(`offset +${H} m: the aim point MOVES UP ${H} m of body (the raised point is centred)`,
    up.ads.ads.aiming && up.on.dist < 40,
    `chest+${H} ${up.on.dist.toFixed(1)} px from centre`);
  check(`offset +${H} m: the chest falls down the frame by that much`,
    up.chest.below > 60,
    `chest ${up.chest.below.toFixed(1)} px BELOW centre (was ${zero.chest.below.toFixed(1)} px)`);
  check(`offset +${H} m: the solved pitch rose (less depression)`,
    up.ads.pitchDeg < zero.ads.pitchDeg - 2,
    `${zero.ads.pitchDeg.toFixed(2)}° → ${up.ads.pitchDeg.toFixed(2)}°`);

  const down = await entryWith(-H);
  console.log(`      offset -${H} m: pitch ${down.ads.pitchDeg.toFixed(2)}°`
    + ` · chest-${H} ${down.on.dist.toFixed(0)} px · chest ${down.chest.dist.toFixed(0)} px`);
  check(`offset -${H} m: the aim point MOVES DOWN ${H} m of body`,
    down.ads.ads.aiming && down.on.dist < 40,
    `chest-${H} ${down.on.dist.toFixed(1)} px from centre`);
  check(`offset -${H} m: the chest is now ABOVE the centre line`,
    down.chest.below < -60,
    `chest ${down.chest.below.toFixed(1)} px above centre`);
  check('the knob is symmetric: +/− offsets straddle the chest aim',
    up.ads.pitchDeg < zero.ads.pitchDeg && down.ads.pitchDeg > zero.ads.pitchDeg,
    `${up.ads.pitchDeg.toFixed(2)}° · ${zero.ads.pitchDeg.toFixed(2)}° · ${down.ads.pitchDeg.toFixed(2)}°`);

  await page.evaluate(() => {
    window.terrafront.topDown.adsChestOffsetM = 0;
    if (window.__pin) window.__pin.on = false;
  });

  console.log(`\n${pass} passed, ${fail} failed`);
} catch (e) {
  console.log('ERROR', e.message);
  fail++;
} finally {
  await ctx.close();
  process.exitCode = fail === 0 ? 0 : 1;
}
