/**
 * P406 — the rifle is shouldered while the crosshair rests on a body.
 *
 * Owner: "俯视模式以及第三人称模式下，准星指向敌人时，应该切换成举枪瞄准动画".
 *
 * What is asserted, in both views:
 *   1. off a body (hip carry, no ADS, no trigger) → the aim clip is NOT up and
 *      the torso pitch layer is closed (P403's gate is untouched);
 *   2. on a body → the aim clip IS up, the torso layer is open, and the shot
 *      pose flag rides the wire (`aimPose`) while the ADS bit stays 0, i.e. the
 *      pose is cosmetic and does not hand out ADS accuracy;
 *   3. leaving the body → the pose holds for the 0.35 s tail, then drops.
 *
 * The clip is read by identity (`rig.active.getClip() === rig.aim.getClip()`),
 * so no clip NAME is baked in. The aim is solved against the same boom the game
 * uses (shoulder − 6.4 m along the aim) and then VERIFIED through `aimMob`;
 * nothing is assumed about where the sight ray lands.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-aim-on-enemy.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEG = Math.PI / 180;

let pass = 0;
let fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`); }
};

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-aim-pose-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

/** The input layer re-shows the "click to play" card whenever pointer lock is
 *  not held (automation never holds one), so a screenshot has to put it away
 *  by hand. The game keeps running underneath either way. */
const showWorld = () => page.evaluate(() => document.getElementById('overlay')?.classList.add('hidden'));

/** One snapshot of everything the judgement needs. */
const state = () => page.evaluate(() => {
  const tf = window.__tf;
  const rig = tf.avatar.rig;
  const own = tf.net.players.get(tf.net.id);
  return {
    aimPose: tf.xhair.aimPose,
    aimMob: tf.xhair.aimMob,
    tp: { target: tf.xhair.td.target, snap: tf.xhair.td.snap, on: tf.xhair.td.on },
    clipAim: !!rig && rig.active?.getClip() === rig.aim.getClip(),
    clipIdle: !!rig && rig.active?.getClip() === rig.idle.getClip(),
    pitchOn: tf.avatar.aimPitchInfo().on,
    wire: { aimPose: own?.aimPose === true, aiming: own?.aiming === true },
  };
});

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.terrafront && window.__tf.avatar?.rig,
    undefined, { timeout: 90000, polling: 200 });
  await page.waitForTimeout(2600);

  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    window.terrafront.freezeTruth?.(true);
    window.terrafront.setFaceGateDeg?.(180);
    window.terrafront.topDown.enabled = false;
  });
  await page.waitForTimeout(700);

  /**
   * Stand 8 m from a body and put the crosshair on it: the sight ray is born at
   * shoulder − boom·aim, so the direction is a fixed point — solve it, set the
   * pose, then VERIFY through `aimMob` (nudging the pitch if the ray lands on
   * the shoulder or the ground). Any body counts: the horde is dense, and the
   * pose is about "a body under the centre line", not about one id.
   */
  const aimAtBody = async () => page.evaluate(async () => {
    const me = window.__tf.me;
    // Shoulder constants: shared/combat.js SHOT_ORIGIN 1.58 + shoulder.up 0.08.
    const SHY = 1.66;
    const BOOM = 6.4; // CAMERA_DISTANCE
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    // Candidate targets: live, nearest first, and standing at least 3 m from
    // any other body so the ray cannot be stolen by a neighbour.
    const all = [...window.__tf.net.mobs.values()].filter((m) => m.alive);
    for (const m of all) m.__d = Math.hypot(m.x - me.x, m.z - me.z);
    all.sort((a, b) => a.__d - b.__d);
    const lone = all.filter((m) => {
      for (const o of all) {
        if (o === m) continue;
        if (Math.hypot(o.x - m.x, o.z - m.z) < 3.5) return false;
      }
      return true;
    }).slice(0, 5);
    const nudges = [0, -0.6, 0.6, -1.2, 1.2, -1.8, 1.8, -2.4, 2.4, -3.2, 3.2, -4.2, 4.2];
    for (const m of lone) {
      // Park 8 m to the +x side of the body, dropping to the local ground.
      window.__laas.setPose({ p: [m.x + 8, m.y + 0.4, m.z] });
      await new Promise((r) => setTimeout(r, 450)); // let gravity land the body
      await frame();
      const chest = m.y + 1.05;
      let yaw = Math.atan2(-(m.x - me.x), -(m.z - me.z));
      let pitch = 0;
      for (let i = 0; i < 6; i++) {
        const cp = Math.cos(pitch);
        const sp = Math.sin(pitch);
        const camx = me.x + Math.sin(yaw) * cp * BOOM;
        const camy = me.y + SHY + sp * BOOM;
        const camz = me.z + Math.cos(yaw) * cp * BOOM;
        const dx = m.x - camx;
        const dy = chest - camy;
        const dz = m.z - camz;
        yaw = Math.atan2(-dx, -dz);
        // Game convention (topDown.aimAt): +pitch = looking DOWN.
        pitch = Math.atan2(-dy, Math.hypot(dx, dz));
      }
      for (const n of nudges) {
        window.__laas.setPose({ p: [me.x, me.y, me.z], yaw, pitch: pitch + n * Math.PI / 180 });
        await frame();
        const hit = window.__tf.xhair.aimMob;
        if (hit !== 0) return { id: m.id, hit, yaw, pitch: pitch + n * Math.PI / 180, nudge: n };
      }
    }
    return null;
  });

  // Pick a body and park 8 m from it (authority correction is frozen).
  const target = await page.evaluate(() => {
    const me = window.__tf.me;
    let best = null;
    let bd = Infinity;
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      const d = Math.hypot(m.x - me.x, m.z - me.z);
      if (d < bd) { bd = d; best = m; }
    }
    return best ? { id: best.id, d: +bd.toFixed(1) } : null;
  });
  if (!target) throw new Error('no live body in the room');
  console.log(`nearest body ${target.id} (${target.d}m away)`);
  await page.waitForTimeout(400);

  // --------------------------------------------------------------- 0. baseline
  await page.evaluate(() => {
    // Aim at the SKY: a 50° elevation cannot put the sight ray on any body, no
    // matter how dense the horde is around the spot (deterministic "off").
    window.__laas.setPose({ p: [window.__tf.me.x, window.__tf.me.y, window.__tf.me.z], pitch: -50 * Math.PI / 180 });
  });
  await page.waitForTimeout(700);
  const off0 = await state();
  check(off0.aimPose === 0 && off0.aimMob === 0, 'hip carry off a body: pose flag clear',
    `aimPose ${off0.aimPose} · aimMob ${off0.aimMob}`);
  check(!off0.clipAim && off0.clipIdle, 'hip carry off a body: the rifle idle clip is playing',
    `clip=${off0.clipAim ? 'aim' : off0.clipIdle ? 'idle' : 'other'}`);
  check(!off0.pitchOn, 'hip carry off a body: torso pitch layer closed (P403 intact)',
    `on=${off0.pitchOn}`);

  // ------------------------------------------------------------- 1. on a body
  const hit = await aimAtBody();
  if (!hit) throw new Error('could not put the crosshair on a body (aimMob never lit)');
  console.log(`aim on body ${hit.id} (hit ${hit.hit}) at yaw ${(hit.yaw / DEG).toFixed(2)}°`
    + ` pitch ${(hit.pitch / DEG).toFixed(2)}° (nudge ${hit.nudge}°)`);
  await page.waitForTimeout(300);
  const on = await state();
  check(on.aimPose === 1 && on.aimMob !== 0, 'crosshair on a body: pose flag set',
    `aimPose ${on.aimPose} · aimMob ${on.aimMob}`);
  check(on.clipAim && !on.clipIdle, 'crosshair on a body: the AIM clip owns the body',
    `clip=${on.clipAim ? 'aim' : on.clipIdle ? 'idle' : 'other'}`);
  check(on.pitchOn, 'crosshair on a body: torso pitch layer follows the crosshair', `on=${on.pitchOn}`);
  check(on.wire.aimPose && !on.wire.aiming,
    'the pose rides the wire as aimPose while ADS stays 0 (cosmetic, no free ADS accuracy)',
    `wire aimPose ${on.wire.aimPose} · aiming ${on.wire.aiming}`);
  await showWorld();
  await page.screenshot({ path: `shots/aim-pose-tp-${Date.now()}.png` });

  // ---------------------------------------------------------- 2. tail + release
  await page.evaluate(() => {
    // Same trick as the baseline: pitch up to the empty sky.
    window.__laas.setPose({ p: [window.__tf.me.x, window.__tf.me.y, window.__tf.me.z], pitch: -50 * Math.PI / 180 });
  });
  await page.waitForTimeout(120);
  const tail = await state();
  check(tail.aimPose === 1, 'leaving the body: the pose holds through the 0.35 s tail',
    `aimPose ${tail.aimPose} at ~120 ms`);
  await page.waitForTimeout(560);
  const off = await state();
  check(off.aimPose === 0 && off.clipIdle && !off.pitchOn,
    'tail expires: back to the hip carry',
    `aimPose ${off.aimPose} · clip=${off.clipAim ? 'aim' : off.clipIdle ? 'idle' : 'other'} · pitch ${off.pitchOn}`);

  // ------------------------------------------------------- 3. top-down cursor
  const rig = await page.evaluate(() => {
    window.terrafront.topDown.enabled = true;
    const t = window.terrafront.topDown;
    const old = { dist: t.dist, pitchDeg: t.pitchDeg, fov: t.fov, yawDeg: t.yawDeg };
    t.dist = 20;
    t.pitchDeg = 58;
    t.fov = 58;
    t.yawDeg = 0;
    return old;
  });
  await page.waitForTimeout(700);
  const tdTarget = await page.evaluate(() => {
    const me = window.__tf.me;
    let best = null;
    let bd = Infinity;
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      const d = Math.hypot(m.x - me.x, m.z - me.z);
      if (d < bd) { bd = d; best = m; }
    }
    if (!best) return null;
    // yawDeg is pinned to 0 just above → the heading looks toward -z, so the
    // body has to stand on the +z side of the player to be dead ahead.
    window.__laas.setPose({ p: [best.x, best.y + 0.4, best.z + 7] });
    return { id: best.id };
  });
  if (!tdTarget) throw new Error('no live body for the top-down leg');
  await page.waitForTimeout(900);

  /** Put the real cursor on the projected chest (searching a few offsets if the
   *  camera lift moves the projection), then report who it locked. */
  const cursorOnBody = async (id) => {
    const spot = await page.evaluate((id) => {
      const cam = window.__tf.camera;
      const m = window.__tf.net.mobs.get(id);
      const canvas = document.querySelector('canvas:not(#minimap)');
      const r = canvas.getBoundingClientRect();
      if (!m) return null;
      const v = cam.position.clone();
      const px = (x, y, z) => {
        v.set(x, y, z).project(cam);
        return { x: r.x + (v.x * 0.5 + 0.5) * r.width, y: r.y + (-v.y * 0.5 + 0.5) * r.height };
      };
      const chest = px(m.x, m.y + 1.05, m.z);
      const one = px(m.x + 1, m.y + 1.05, m.z);
      return { chest, pxPerM: Math.hypot(one.x - chest.x, one.y - chest.y) };
    }, id);
    if (!spot) return null;
    const offs = [[0, 0], [0, -0.15], [0, 0.15], [-0.2, 0], [0.2, 0], [-0.3, -0.2], [0.3, -0.2],
      [0, -0.35], [0, 0.35], [-0.5, 0], [0.5, 0]];
    for (const [ox, oy] of offs) {
      await page.mouse.move(spot.chest.x + ox * spot.pxPerM, spot.chest.y + oy * spot.pxPerM, { steps: 2 });
      await page.waitForTimeout(140);
      const td = await page.evaluate(() => ({ target: window.__tf.xhair.td.target, snap: window.__tf.xhair.td.snap }));
      if (td.target !== 0) return { id: td.target, px: +spot.pxPerM.toFixed(2), ox, oy };
    }
    return null;
  };

  const cursorHit = await cursorOnBody(tdTarget.id);
  if (!cursorHit) throw new Error('the cursor never locked a body in the top-down view');
  await page.waitForTimeout(300);
  const tdOn = await state();
  check(tdOn.tp.target !== 0 && tdOn.aimPose === 1,
    'top-down: cursor on a body → the aim pose is up',
    `td.target ${tdOn.tp.target} · aimPose ${tdOn.aimPose}`);
  check(tdOn.clipAim, 'top-down: the AIM clip owns the body',
    `clip=${tdOn.clipAim ? 'aim' : tdOn.clipIdle ? 'idle' : 'other'}`);
  check(tdOn.wire.aimPose, 'top-down: the wire carries the pose bit', `wire ${tdOn.wire.aimPose}`);
  await showWorld();
  await page.screenshot({ path: `shots/aim-pose-td-${Date.now()}.png` });

  // Empty ground: scan for a pixel with neither a lock nor a soft pull.
  const emptyPx = await page.evaluate(async () => {
    const c = window.terrafront.controls;
    const td = window.__tf.xhair.td;
    for (let gy = 0.55; gy <= 0.95; gy += 0.08) {
      for (let gx = 0.15; gx <= 0.9; gx += 0.08) {
        c.cursor.x = innerWidth * gx;
        c.cursor.y = innerHeight * gy;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        if (td.target === 0 && td.snap === 0) return { x: innerWidth * gx, y: innerHeight * gy };
      }
    }
    return null;
  });
  if (!emptyPx) throw new Error('no body-free pixel in the top-down frame');
  await page.mouse.move(emptyPx.x, emptyPx.y, { steps: 2 });
  await page.waitForTimeout(700);
  const tdOff = await state();
  check(tdOff.aimPose === 0 && tdOff.clipIdle && !tdOff.pitchOn,
    'top-down: cursor on empty ground → back to the carry',
    `aimPose ${tdOff.aimPose} · clip=${tdOff.clipAim ? 'aim' : tdOff.clipIdle ? 'idle' : 'other'} · pitch ${tdOff.pitchOn}`);

  await page.evaluate((old) => {
    Object.assign(window.terrafront.topDown, old);
    window.terrafront.topDown.enabled = false;
  }, rig);

  const errs = await page.evaluate(() => (window.__laas?.errors ?? []).length);
  check(errs === 0, 'zero console errors', `${errs}`);
} catch (e) {
  console.log('ERROR', e.message);
  fail++;
} finally {
  await ctx.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail === 0 ? 0 : 1;
}
