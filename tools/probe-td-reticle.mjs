/**
 * P400: top-down reticle FOLLOWS THE SNAP — the visual half of the magnetism.
 *
 * The owner reported "没看出有准星吸附锁定的效果": the pull was real (the rounds
 * and the body facing used the snapped aim point) but the HUD crosshair was
 * still welded to the raw cursor, so nothing on screen ever moved. The fix
 * projects the SOLVED aim point and offsets `--xoff/--yoff` by that, so the
 * reticle slides onto the body. This probe pins the three states:
 *
 *   1. cursor over empty ground      → reticle sits ON the cursor (±3 px), so
 *      the mode still reads as "the cursor is my finger";
 *   2. cursor 0.7 m beside a chest   → hard lock: the reticle has left the
 *      cursor and is measurably CLOSER to the chest, and `body.td-lock` is up;
 *   3. cursor 6 m off every body     → no lock class, reticle back on the cursor.
 *
 * Everything is measured in screen pixels off the live camera projection, so no
 * constant of the frame box or the rig is baked in.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-td-reticle.mjs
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
    window.terrafront.freezeTruth?.(true);
    window.terrafront.topDown.enabled = true;
  });
  // The framing is a taste setting and it is SAVED (`td.pitch` 25 / `td.dist`
  // 21.5 on this machine): a shallow rig parks its camera up to several metres
  // inside a hillside, the terrain lift moves the RENDER camera while the cursor
  // ray still starts at the ideal rig point, and every projection below then
  // disagrees with the aim by hundreds of pixels. Pin the classic 58 / 20 m
  // framing for the measurement and hand the saved values back at the end.
  const rig = await page.evaluate(() => {
    const t = window.terrafront.topDown;
    const old = { dist: t.dist, pitchDeg: t.pitchDeg, fov: t.fov, yawDeg: t.yawDeg };
    t.dist = 20;
    t.pitchDeg = 58;
    t.fov = 58;
    t.yawDeg = 0;
    return old;
  });
  await page.waitForTimeout(700);

  /** Screen-space readout: cursor, reticle (from --xoff/--yoff), the nearest
   *  isolated chest, and the lock class. All in canvas pixels. */
  // P404 note: `only` pins the chest to the body this run actually lured. The
  // generic "nearest isolated body" pick and the "nearest body" pick can differ
  // now that the leash spreads the horde around the player, and comparing the
  // reticle against the wrong body read as a 250 px miss.
  const view = (only) => page.evaluate((only) => {
    const el = document.getElementById('crosshair');
    const cs = getComputedStyle(el);
    const num = (n) => parseFloat(cs.getPropertyValue(n)) || 0;
    const canvas = document.querySelector('canvas:not(#minimap)');
    const r = canvas.getBoundingClientRect();
    const cx = r.x + r.width * 0.5;
    const cy = r.y + r.height * 0.5;
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const v = cam.position.clone();
    const px = (x, y, z) => {
      v.set(x, y, z).project(cam);
      return { x: (v.x * 0.5 + 0.5) * r.width, y: (-v.y * 0.5 + 0.5) * r.height };
    };
    const all = [...window.__tf.net.mobs.values()].filter((m) => m.alive);
    for (const m of all) m.__d = Math.hypot(m.x - me.x, m.z - me.z);
    all.sort((a, b) => a.__d - b.__d);
    let best = only ? (window.__tf.net.mobs.get(only) ?? null) : null;
    if (!best) {
      // nearest isolated live body, measured on the ground plane
      for (const m of all.slice(0, 8)) {
        let crowded = false;
        for (const o of all) {
          if (o === m) continue;
          if (Math.hypot(o.x - m.x, o.z - m.z) < 8) { crowded = true; break; }
        }
        if (!crowded) { best = m; break; }
      }
      if (!best) best = all[0] ?? null;
    }
    const chest = best ? px(best.x, best.y + 1.02, best.z) : null;
    const one = best ? px(best.x + 1, best.y + 1.02, best.z) : null;
    return {
      cursor: { x: window.terrafront.controls.cursor.x - r.x, y: window.terrafront.controls.cursor.y - r.y },
      reticle: { x: r.width * 0.5 + num('--xoff'), y: r.height * 0.5 + num('--yoff') },
      chest,
      pxPerM: chest ? +Math.hypot(one.x - chest.x, one.y - chest.y).toFixed(2) : 0,
      locked: document.body.classList.contains('td-lock'),
      id: best?.id ?? 0,
      box: { x: r.x, y: r.y, w: r.width, h: r.height },
      td: { target: window.__tf.xhair.td.target, snap: window.__tf.xhair.td.snap },
    };
  });

  // Park the body 7 m from a live mob so its chest is comfortably in frame.
  const lured = await page.evaluate(() => {
    const me = window.__tf.me;
    let best = null;
    let bd = Infinity;
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      const d = Math.hypot(m.x - me.x, m.z - me.z);
      if (d < bd) { bd = d; best = m; }
    }
    if (!best) return null;
    window.__laas.setPose({ p: [best.x + 7, best.y + 0.6, best.z] });
    return { id: best.id, d: +bd.toFixed(1) };
  });
  if (!lured) throw new Error('no live mob in the room — cannot test the pull');
  await page.waitForTimeout(1000);

  // ------------------------------------------------- 1. empty ground = cursor
  // P405: the horde is dense enough that a body can WALK onto a pixel between
  // the scan and the sample, so the empty spot is re-scanned instead of being
  // trusted for one shot (the scan and the read are 200 ms apart).
  const scanEmpty = () => page.evaluate(async () => {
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
  let empty = null;
  let emptyDx = Infinity;
  for (let attempt = 0; attempt < 4; attempt++) {
    const emptyPx = await scanEmpty();
    if (!emptyPx) throw new Error('no body-free pixel in the frame — cannot test the empty case');
    await page.mouse.move(emptyPx.x, emptyPx.y, { steps: 2 });
    await page.waitForTimeout(220);
    empty = await view();
    emptyDx = Math.hypot(empty.reticle.x - empty.cursor.x, empty.reticle.y - empty.cursor.y);
    if (empty.td.snap === 0 && empty.td.target === 0) break;
    console.log(`      (retry ${attempt + 1}: a body walked onto the empty pixel, snap ${empty.td.snap.toFixed(2)})`);
  }
  const emptyAimDx = empty.td.snap;
  check('no body near the cursor → reticle sits on the cursor',
    emptyAimDx === 0 && emptyDx < 4,
    `reticle ${emptyDx.toFixed(1)} px from the cursor · snap ${empty.td.snap}`);

  // ------------------------------------- 2. 0.7 m beside a chest = hard lock
  const spot = await page.evaluate((id) => {
    const cam = window.__tf.camera;
    const canvas = document.querySelector('canvas:not(#minimap)');
    const r = canvas.getBoundingClientRect();
    const m = window.__tf.net.mobs.get(id);
    if (!m) return null;
    const v = cam.position.clone();
    const px = (x, y, z) => {
      v.set(x, y, z).project(cam);
      return { x: (v.x * 0.5 + 0.5) * r.width, y: (-v.y * 0.5 + 0.5) * r.height };
    };
    const chest = px(m.x, m.y + 1.02, m.z);
    const one = px(m.x + 1, m.y + 1.02, m.z);
    const pxPerM = Math.hypot(one.x - chest.x, one.y - chest.y);
    return { sx: chest.x + 0.7 * pxPerM, sy: chest.y, pxPerM: +pxPerM.toFixed(2) };
  }, lured.id);
  if (!spot) throw new Error('the lured body vanished — cannot sample');
  if (spot.sx < 4 || spot.sy < 4 || spot.sx > 1272 || spot.sy > 712) {
    throw new Error('the chest is off screen — cannot sample');
  }
  await page.mouse.move(spot.sx, spot.sy, { steps: 2 });
  await page.waitForTimeout(200);
  const lock = await view(lured.id);
  const cursorToChest = Math.hypot(lock.cursor.x - lock.chest.x, lock.cursor.y - lock.chest.y);
  const retToChest = Math.hypot(lock.reticle.x - lock.chest.x, lock.reticle.y - lock.chest.y);
  const retFromCursor = Math.hypot(lock.reticle.x - lock.cursor.x, lock.reticle.y - lock.cursor.y);
  console.log(`      ${spot.pxPerM} px per metre · cursor ${cursorToChest.toFixed(1)} px from the chest`);
  check('the reticle leaves the cursor and lands on the chest',
    lock.td.target === lured.id && retToChest < 6 && retFromCursor > cursorToChest * 0.5,
    `target ${lock.td.target} · reticle ${retToChest.toFixed(1)} px from the chest`
      + ` · ${retFromCursor.toFixed(1)} px from the cursor`);
  check('the lock cue is up while snapped', lock.locked === true,
    `body.td-lock ${lock.locked}`);
  await page.screenshot({ path: `shots/td-lock-on-${Date.now()}.png` });

  // ------------------------------------ 3. far from every body = no lock, no pull
  // Same retry rule as the empty case above: the sample has to be clear AT THE
  // MOMENT it is read, not at the moment the pixel was picked.
  let away = null;
  let awayDx = Infinity;
  for (let attempt = 0; attempt < 4; attempt++) {
    const px = attempt === 0
      ? { x: empty.box.x + empty.cursor.x, y: empty.box.y + empty.cursor.y }
      : await scanEmpty();
    if (!px) continue;
    await page.mouse.move(px.x, px.y, { steps: 2 });
    await page.waitForTimeout(260);
    away = await view();
    awayDx = Math.hypot(away.reticle.x - away.cursor.x, away.reticle.y - away.cursor.y);
    if (away.td.target === 0 && away.td.snap === 0) break;
    console.log(`      (retry ${attempt + 1}: a body walked back onto the empty pixel, snap ${away.td.snap.toFixed(2)})`);
  }
  check('walking off the body drops the cue',
    away.locked === false && away.td.target === 0 && away.td.snap === 0,
    `body.td-lock ${away.locked} · snap ${away.td.snap}`);
  check('…and the reticle is back on the cursor', awayDx < 4,
    `reticle ${awayDx.toFixed(1)} px from the cursor`);

  await page.evaluate((old) => {
    Object.assign(window.terrafront.topDown, old);
  }, rig);

  console.log(`\n${pass} passed, ${fail} failed`);
} catch (e) {
  console.log('ERROR', e.message);
  fail++;
} finally {
  await ctx.close();
  process.exitCode = fail === 0 ? 0 : 1;
}
