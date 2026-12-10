/**
 * P396: top-down aim magnetism regression probe.
 *
 * The owner asked for a MORE OBVIOUS pull ("鼠标吸附的效果再改明显一点"), so the
 * numbers that matter are the radii, not just "a hover happened":
 *
 *   1. cursor dead on the chest            → hard lock (`target` = the body);
 *   2. cursor 0.7 m beside the chest       → STILL hard (old radius was 0.55);
 *   3. cursor 1.6 m beside the chest       → soft pull: `snap` in (0,1) and the
 *      aim point lands CLOSER to the chest than it does with the band off;
 *   4. same cursor, band off (`snapRadius = hoverRadius`) → `snap` 0, no pull
 *      (the control group for #3);
 *   5. off the band entirely (4.5 m)       → nothing at all.
 *
 * Offsets are world metres projected through the live camera, so the test does
 * not encode any screen-space constant.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-td-snap.mjs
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
  });
  await page.waitForTimeout(500);

  const radii = await page.evaluate(() => ({
    hover: window.terrafront.topDown.hoverRadius,
    snap: window.terrafront.topDown.snapRadius,
  }));
  console.log(`      radii: hard ${radii.hover} m · soft edge ${radii.snap} m`);
  check('the hard radius is wider than the old 0.55 m', radii.hover >= 0.75,
    `hoverRadius ${radii.hover}`);
  check('the soft band is wider than the hard radius', radii.snap > radii.hover + 0.5,
    `snapRadius ${radii.snap}`);

  /** Put the body on screen: pin the framing, then stand 7 m BEHIND the body
   *  along the camera's own heading (the top-down rig is a fixed heading, so
   *  parking on the +x side leaves the body out of frame whenever the owner's
   *  saved `yawDeg` points somewhere else). */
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
    const t = window.terrafront.topDown;
    const old = { dist: t.dist, pitchDeg: t.pitchDeg, fov: t.fov };
    t.dist = 20;
    t.pitchDeg = 58;
    t.fov = 58;
    const y = (t.yawDeg || 0) * Math.PI / 180;
    // heading y looks along (-sin y, -cos y): stand opposite that.
    window.__laas.setPose({ p: [best.x + Math.sin(y) * 7, best.y + 0.6, best.z + Math.cos(y) * 7] });
    return { id: best.id, d: +bd.toFixed(1), old };
  });
  if (!lured) throw new Error('no live mob in the room — cannot test the pull');
  console.log(`      parked 7 m from body ${lured.id} (was ${lured.d} m away)`);
  await page.waitForTimeout(900);

  /** Project the nearest body's chest and park the cursor `offM` metres to its
   *  +x side. Returns the aim the game solved right after the move. */
  const sample = async (offM) => {
    const spot = await page.evaluate((off) => {
      const cam = window.__tf.camera;
      const el = document.querySelector('canvas:not(#minimap)');
      const r = el.getBoundingClientRect();
      const me = window.__tf.me;
      // Pick an ISOLATED body: with a 0.9 m hard radius a neighbour standing
      // closer to the camera wins the lock even when the cursor is parked on
      // this one, which would fail the test for the wrong reason.
      const all = [...window.__tf.net.mobs.values()].filter((m) => m.alive);
      for (const m of all) m.__d = Math.hypot(m.x - me.x, m.z - me.z);
      all.sort((a, b) => a.__d - b.__d);
      let best = null;
      for (const m of all.slice(0, 8)) {
        let crowded = false;
        for (const o of all) {
          if (o === m) continue;
          if (Math.hypot(o.x - m.x, o.z - m.z) < 8) { crowded = true; break; }
        }
        if (!crowded) { best = m; break; }
      }
      if (!best) best = all[0] ?? null;
      if (!best) return null;
      const v = cam.position.clone();
      const px = (x, y, z) => {
        v.set(x, y, z).project(cam);
        return { x: (v.x * 0.5 + 0.5) * r.width, y: (-v.y * 0.5 + 0.5) * r.height };
      };
      const chest = px(best.x, best.y + 1.02, best.z);
      const one = px(best.x + 1, best.y + 1.02, best.z);
      const pxPerM = Math.hypot(one.x - chest.x, one.y - chest.y);
      return {
        id: best.id,
        sx: chest.x + off * pxPerM,
        sy: chest.y,
        pxPerM: +pxPerM.toFixed(2),
        box: { x: r.x, y: r.y, w: r.width, h: r.height },
      };
    }, offM);
    if (!spot) return null;
    if (spot.sx < 4 || spot.sy < 4 || spot.sx > spot.box.w - 4 || spot.sy > spot.box.h - 4) {
      return { skip: true, pxPerM: spot.pxPerM };
    }
    await page.mouse.move(spot.box.x + spot.sx, spot.box.y + spot.sy, { steps: 2 });
    await page.waitForTimeout(130);
    const aim = await page.evaluate(() => {
      const td = { ...window.__tf.xhair.td };
      const m = td.target ? window.__tf.net.mobs.get(td.target) : null;
      const me = window.__tf.me;
      // distance from the solved aim point to the NEAREST body, so the soft
      // blend is measurable without trusting `target` (0 while soft).
      let gap = Infinity;
      let nearId = 0;
      for (const b of window.__tf.net.mobs.values()) {
        if (!b.alive) continue;
        const g = Math.hypot(td.tx - b.x, td.tz - b.z);
        if (g < gap) { gap = g; nearId = b.id; }
      }
      return {
        td,
        mob: m ? { id: m.id, x: m.x, z: m.z } : null,
        gap: +gap.toFixed(3),
        nearId,
        /** How far the aim point sits from the body the lock chose. */
        targetGap: m ? +Math.hypot(td.tx - m.x, td.tz - m.z).toFixed(3) : null,
        bodyDist: +Math.hypot(td.tx - me.x, td.tz - me.z).toFixed(2),
      };
    });
    return { spot, aim };
  };

  // ------------------------------------------------------- 1. dead centre
  const s0 = await sample(0);
  if (!s0 || s0.skip) throw new Error('the body is off screen — cannot sample');
  console.log(`      ${s0.spot.pxPerM} px per metre at the body`);
  // `target` may be a body nearer the camera than the one under the cursor (the
  // hard radius is 0.9 m, so neighbours overlap) — the invariant is that the
  // aim point sits ON the body the lock chose.
  // Tolerance is 0.25 m, not zero: a hard lock writes the body's (x,z) the
  // instant the hover is solved, but a WALKING body keeps moving between that
  // frame and this read (0.9 m/s × ~80 ms ≈ 7 cm). The failure this guards
  // against is the opposite — the aim point staying on the terrain hit, which
  // for case 2 is ≥ 0.7 m away.
  check('cursor on the chest hard-locks a body',
    s0.aim.td.target !== 0 && s0.aim.td.snap === 1 && s0.aim.targetGap < 0.25,
    `target ${s0.aim.td.target} · snap ${s0.aim.td.snap}`
      + ` · aim ${s0.aim.targetGap} m from that body`);

  // ------------------------------------- 2. just outside the OLD 0.55 m radius
  const s1 = await sample(0.7);
  check('0.7 m beside the chest still hard-snaps (old radius missed it)',
    s1 && !s1.skip && s1.aim.td.target === s1.spot.id && s1.aim.td.snap === 1
      && s1.aim.targetGap < 0.25,
    s1?.skip ? 'off screen' : `target ${s1.aim.td.target} · snap ${s1.aim.td.snap}`
      + ` · aim ${s1.aim.targetGap} m from that body`);

  // ------------------------------------------------ 3. inside the soft band
  const s2 = await sample(1.6);
  const softOk = s2 && !s2.skip && s2.aim.td.target === 0
    && s2.aim.td.snap > 0.05 && s2.aim.td.snap <= 1
    && s2.aim.gap < 1.2;
  check('1.6 m beside the chest is pulled part-way onto it',
    softOk,
    s2?.skip ? 'off screen' : `target ${s2.aim.td.target} (want 0) · snap ${s2.aim.td.snap.toFixed(2)}`
      + ` · aim ${s2.aim.gap} m from the body`);
  await page.screenshot({ path: `shots/td-snap-on-${Date.now()}.png` });

  // -------------------------------------------- 4. control: magnetism OFF
  await page.evaluate((r) => { window.terrafront.topDown.snapRadius = r; }, radii.hover);
  await page.waitForTimeout(120);
  const s3 = await sample(1.6);
  const gapOff = s3?.aim.gap ?? Infinity;
  check('band off → the same cursor no longer pulls', s3 && !s3.skip
    && s3.aim.td.snap === 0 && gapOff > (s2?.aim.gap ?? 0) + 0.2,
    s3?.skip ? 'off screen' : `snap ${s3.aim.td.snap} · aim ${gapOff} m from the body`
      + ` (pulled was ${s2?.aim.gap} m)`);
  await page.screenshot({ path: `shots/td-snap-off-${Date.now()}.png` });
  await page.evaluate((r) => { window.terrafront.topDown.snapRadius = r; }, radii.snap);
  await page.waitForTimeout(120);

  // ------------------------------------------------- 5. outside everything
  const s4 = await sample(4.5);
  check('4.5 m off the body is untouched', s4 && !s4.skip
    && s4.aim.td.target === 0 && s4.aim.td.snap === 0,
    s4?.skip ? 'off screen' : `target ${s4.aim.td.target} · snap ${s4.aim.td.snap}`);

  // ------------------------------- 6. the cursor still owns the aim baseline
  // A converged horde swarms the probe player, so a FIXED corner pixel can land
  // inside someone's soft band. Scan the frame edges for a pixel whose ground
  // point is genuinely body-free, then assert on that one.
  await page.evaluate(() => { window.terrafront.topDown.hoverRadius = 0.9; window.terrafront.topDown.snapRadius = 3; });
  const corner = await page.evaluate(async () => {
    const c = window.terrafront.controls;
    const td = window.__tf.xhair.td;
    const W = innerWidth;
    const H = innerHeight;
    const edge = [];
    for (let x = 20; x < W - 20; x += 60) { edge.push([x, 20]); edge.push([x, H - 20]); }
    for (let y = 40; y < H - 40; y += 60) { edge.push([20, y]); edge.push([W - 20, y]); }
    for (const [x, y] of edge) {
      c.cursor.x = x;
      c.cursor.y = y;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (td.target === 0 && td.snap === 0 && td.hovering === false) return { x, y, snap: td.snap, hovering: td.hovering };
    }
    return { x: -1, y: -1, snap: td.snap, hovering: td.hovering };
  });
  check('away from every body the aim is still the plain cursor ray',
    corner.x >= 0 && corner.snap === 0 && corner.hovering === false,
    corner.x >= 0 ? `pixel ${corner.x},${corner.y}` : `no body-free pixel — snap ${corner.snap}`);

  console.log(`\n${pass} passed, ${fail} failed`);
} catch (e) {
  console.log('ERROR', e.message);
  fail++;
} finally {
  await ctx.close();
  process.exitCode = fail === 0 ? 0 : 1;
}
