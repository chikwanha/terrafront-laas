/**
 * P392: top-down shooting view regression probe.
 *
 * Checks, in order:
 *   1. the rig is actually overhead — camera height / ground distance match
 *      `topDownSettings.dist` × sin/cos(pitch);
 *   2. the cursor drives the aim — a cursor parked at the frame centre aims at
 *      the player's own feet (pushed out to `aimMin`), and the drawn crosshair
 *      offset matches the cursor offset from the centre;
 *   3. the crosshair MOVES — a cursor 200 px right / 120 px down lands the drawn
 *      crosshair there and swings the aim to that side;
 *   4. body snap — sweeping the cursor over the field, any hover must land on a
 *      mob's CHEST (y = mob.y + 1.02) and on that mob's xz, not on the surface
 *      point the ray crossed;
 *   5. the mode is a switch — `topdown(false)` hands the camera back to the
 *      third-person boom and zeroes the crosshair offset.
 *
 * Usage: HEADED=1 CHANNEL=chromium node tools/run-probe.mjs 240 node tools/probe-topdown.mjs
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
const near = (a, b, tol) => Math.abs(a - b) <= tol;

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2500);

  // Freeze the sun so the two framings are lit the same way for the shot.
  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    window.terrafront.freezeTruth?.(true);
  });
  await page.waitForTimeout(600);

  const state = () => page.evaluate(() => {
    const g = window.terrafront;
    const me = window.__tf.me;
    const cam = window.__tf.camera;
    const xs = getComputedStyle(document.getElementById('crosshair'));
    const num = (k) => parseFloat(xs.getPropertyValue(k)) || 0;
    return {
      tdOn: window.__tf.xhair.td.on,
      td: { ...window.__tf.xhair.td },
      me: { x: me.x, y: me.y, z: me.z },
      cam: { x: cam.position.x, y: cam.position.y, z: cam.position.z, fov: cam.fov },
      yaw: window.terrafront.controls.yaw,
      pitch: window.terrafront.controls.pitch,
      cursor: { ...window.terrafront.controls.cursor },
      cursorActive: window.terrafront.controls.cursorActive,
      enabled: g.topDown?.enabled,
      xoff: num('--xoff'),
      yoff: num('--yoff'),
      mobs: [...window.__tf.net.mobs.values()].filter((m) => m.alive)
        .map((m) => ({ id: m.id, x: m.x, y: m.y, z: m.z })),
    };
  });

  // ---------------------------------------------------------------- 1. rig
  // P417: the camera may TRAIL the crosshair, which is exactly what the pure
  // rig geometry below refuses to allow. Off for the mapping sections (it is
  // re-enabled and measured on its own in 4h).
  const panKnobs = await page.evaluate(() => {
    const s = window.terrafront.topDown;
    return { follow: s.panFollow, start: s.panStartM, max: s.panMaxM, lift: s.panLiftM, rate: s.panRate };
  });
  await page.evaluate(() => { window.terrafront.topDown.panFollow = 0; });
  await page.waitForTimeout(400);
  const s0 = await state();
  check('mode is ON by default', s0.enabled === true, `enabled=${s0.enabled}`);
  const dist = await page.evaluate(() => window.terrafront.topDown.dist);
  const pitchDeg = await page.evaluate(() => window.terrafront.topDown.pitchDeg);
  const rad = (pitchDeg * Math.PI) / 180;
  const dxz = Math.hypot(s0.cam.x - s0.me.x, s0.cam.z - s0.me.z);
  // The rig hangs off the CHEST (me.y + TD_LOOK_HEIGHT = 1.0), not the feet.
  check('camera is overhead (height)', near(s0.cam.y - s0.me.y, 1.0 + Math.sin(rad) * dist, 0.35),
    `${(s0.cam.y - s0.me.y).toFixed(2)} m vs ${(1.0 + Math.sin(rad) * dist).toFixed(2)}`);
  check('camera is overhead (ground offset)', near(dxz, Math.cos(rad) * dist, 0.35),
    `${dxz.toFixed(2)} m vs ${(Math.cos(rad) * dist).toFixed(2)}`);

  // ------------------------------------------------- 2. cursor → aim → reticle
  const box = await page.evaluate(() => {
    const el = document.querySelector('canvas:not(#minimap)');
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) };
  });
  // P393: top-down consumes the REAL pointer (absolute clientX/Y, no pointer
  // lock), so the probe must drive it with real input events — writing
  // `controls.cursor` directly is overwritten by the next physical mousemove.
  const setCursor = (px, py) => page.mouse.move(box.x + px, box.y + py, { steps: 2 });

  // P396: the aim magnetism now drags the aim point onto any body within a few
  // metres of the cursor. The mapping assertions below (centre → own feet,
  // cursor offset → crosshair offset, ring radius vs aim distance) are pure
  // geometry and must not be sampled through that pull, so they run with it
  // off. `probe-td-snap.mjs` is what measures the pull itself.
  const radii = await page.evaluate(() => ({
    hover: window.terrafront.topDown.hoverRadius,
    snap: window.terrafront.topDown.snapRadius,
  }));
  const setRadii = (hover, snap) => page.evaluate(([h, s]) => {
    window.terrafront.topDown.hoverRadius = h;
    window.terrafront.topDown.snapRadius = s;
  }, [hover, snap]);
  const noSnap = () => setRadii(0.05, 0.05);
  const snapBack = () => setRadii(radii.hover, radii.snap);
  await noSnap();

  await setCursor(box.w / 2, box.h / 2);
  await page.waitForTimeout(250);
  const s1 = await state();
  check('td solve is running once the cursor is live', s1.tdOn === true && s1.cursorActive === true,
    `tdOn=${s1.tdOn} cursorActive=${s1.cursorActive}`);
  const centreDist = Math.hypot(s1.td.tx - s1.me.x, s1.td.tz - s1.me.z);
  const aimMin = await page.evaluate(() => window.terrafront.topDown.aimMin);
  // The invariant is "the frame centre aims STRAIGHT AHEAD of the camera", not a
  // fixed metre count: the centre ray leaves the chest and keeps descending, so
  // how far ahead it meets the ground depends on the spawn terrain (measured
  // 1.2 m on flat ground, 2.7 m on a slope — the old ±0.45 m window went red on
  // slopes with nothing wrong). Distance stays bounded so a body being pulled in
  // from 17 m away still fails; the bearing does the real work.
  const centreDir = await page.evaluate(() => {
    const td = window.__tf.xhair.td;
    const me = window.__tf.me;
    const y = (window.terrafront.topDown.yawDeg * Math.PI) / 180;
    const dx = td.tx - me.x;
    const dz = td.tz - me.z;
    const l = Math.hypot(dx, dz) || 1;
    const dot = (dx * -Math.sin(y) + dz * -Math.cos(y)) / l;
    return Math.acos(Math.max(-1, Math.min(1, dot)));
  });
  check('centre cursor aims straight ahead over the player',
    centreDist <= Math.max(4, aimMin + 2.5) && centreDir < 0.35,
    `planar ${centreDist.toFixed(2)} m (aimMin ${aimMin}) · bearing off ${(centreDir * 180 / Math.PI).toFixed(1)}°`);
  // Inside the `aimMin` ring the gun cannot point at its own boots, so the
  // crosshair parks on that ring — it is honest, but not at the frame centre.
  // 45 px covers the ring's own projection (measured ~27 px at 62°/16 m).
  check('centre cursor draws the crosshair near the centre',
    near(s1.xoff, 0, 6) && near(s1.yoff, 0, 45), `--xoff ${s1.xoff} --yoff ${s1.yoff}`);

  await setCursor(box.w / 2 + 200, box.h / 2 + 120);
  await page.waitForTimeout(250);
  const s2 = await state();
  check('crosshair follows the cursor (x)', near(s2.xoff, 200, 5), `--xoff ${s2.xoff} vs 200`);
  check('crosshair follows the cursor (y)', near(s2.yoff, 120, 5), `--yoff ${s2.yoff} vs 120`);
  check('aim swung with the cursor', Math.abs(s2.yaw - s1.yaw) > 0.02 || Math.abs(s2.pitch - s1.pitch) > 0.01,
    `yaw ${s1.yaw.toFixed(3)} → ${s2.yaw.toFixed(3)} · pitch ${s1.pitch.toFixed(3)} → ${s2.pitch.toFixed(3)}`);

  // --------------------------------------------------------- 4. torso snap
  // The pull is back ON for this section — it is what the snap test measures.
  await snapBack();
  // Get a body on screen: the spawn area is a 100 m clear zone, so walking to a
  // zombie would take a minute. Teleport next to the nearest one — the hover
  // test is purely client-side (camera ray vs `net.mobs`), and `freezeTruth`
  // keeps the local body where it is put.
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
    return { id: best.id, x: best.x, y: best.y, z: best.z, d: +bd.toFixed(1) };
  });
  if (lured) {
    console.log(`      lured onto body ${lured.id} (was ${lured.d} m away)`);
    await page.waitForTimeout(900);
  } else {
    console.log('      NOTE  the room has no live mob at all');
  }
  const mobs = (await state()).mobs;
  let hovers = 0;
  let chestOk = 0;
  let hoverIdOk = 0;
  let hoverSeen = null;
  let offscreen = 0;
  // Mobs walk up to 2.4 m/s, so a fixed grid sweep lands in empty space as the
  // swarm drifts. Instead, each sample re-projects the NEAREST live body's
  // chest into screen space and parks the cursor on that pixel — the hover
  // test (ray vs body axis) is then exercised wherever the body actually is.
  for (let i = 0; i < 24; i++) {
    const spot = await page.evaluate(() => {
      const me = window.__tf.me;
      let best = null;
      let bd = Infinity;
      for (const m of window.__tf.net.mobs.values()) {
        if (!m.alive) continue;
        const d = Math.hypot(m.x - me.x, m.z - me.z);
        if (d < bd) { bd = d; best = m; }
      }
      if (!best) return null;
      const cam = window.__tf.camera;
      const v = cam.position.clone().set(best.x, best.y + 1.02, best.z).project(cam);
      const el = document.querySelector('canvas:not(#minimap)');
      const r = el.getBoundingClientRect();
      const sx = (v.x * 0.5 + 0.5) * r.width;
      const sy = (-v.y * 0.5 + 0.5) * r.height;
      if (v.z > 1 || v.z < -1 || sx < 0 || sy < 0 || sx > r.width || sy > r.height) {
        return { off: true, d: bd };
      }
      return { off: false, sx, sy, d: bd };
    });
    if (!spot) break;
    if (spot.off) { offscreen++; continue; }
    await setCursor(spot.sx, spot.sy);
    await page.waitForTimeout(60);
    // Read the body's position in the SAME frame as the solved aim.
    const st = await page.evaluate(() => {
      const td = { ...window.__tf.xhair.td };
      const m = td.target ? window.__tf.net.mobs.get(td.target) : null;
      return { td, mob: m ? { id: m.id, x: m.x, y: m.y, z: m.z } : null };
    });
    if (!st.td.hovering || !st.mob) continue;
    hovers++;
    const m = st.mob;
    hoverSeen ??= { td: st.td, mob: m };
    // Mobs walk up to 2.4 m/s: between the game tick that solved the aim and
    // this read the body moves ~0.1 m (60 ms wait + one frame), so the snap
    // tolerance must cover that. The chest HEIGHT is immune to walking, the
    // horizontal axis is not — 0.16 m is one body-width of honest slop.
    if (near(st.td.ty, m.y + 1.02, 0.05)) chestOk++;
    if (near(st.td.tx, m.x, 0.16) && near(st.td.tz, m.z, 0.16)) hoverIdOk++;
  }
  if (hovers > 0) {
    check('hover snaps to the CHEST height', chestOk === hovers, `${chestOk}/${hovers} hovers at y+1.02`);
    check('hover snaps to the body xz', hoverIdOk === hovers, `${hoverIdOk}/${hovers} hovers on the body axis`);
    console.log(`      first hover: body ${hoverSeen.mob.id} at ${hoverSeen.mob.x.toFixed(1)},${hoverSeen.mob.y.toFixed(1)},${hoverSeen.mob.z.toFixed(1)}`
      + ` → aim ${hoverSeen.td.tx.toFixed(2)},${hoverSeen.td.ty.toFixed(2)},${hoverSeen.td.tz.toFixed(2)}`);
  } else {
    console.log(`      NOTE  no hover landed (${offscreen} offscreen samples, ${mobs.length} live mobs) — snap untested`);
  }

  // ------------------------------------- 4b. ring = MOA converted to distance
  // P393d: the ring is the target-plane circle the cone implies, so it must
  // GROW with the aim distance — a sweep from the near edge to the far edge of
  // the frame with the same standing spread. Deflakes: 3 samples per point,
  // max taken (breath pulses ±22 % with a 4 s period); the pitch clamp can
  // cap the far point depending on spawn terrain, hence several candidates.
  // P396: magnetism off — a body pulled onto the far sample shortens the
  // measured aim distance and the ratio collapses without anything being wrong.
  await noSnap();
  const gapAt = async (fx, fy) => {
    await setCursor(box.w * fx, box.h * fy);
    await page.waitForTimeout(250);
    return page.evaluate(() => {
      const cs = getComputedStyle(document.getElementById('crosshair'));
      return {
        gap: parseFloat(cs.getPropertyValue('--gap')) || 0,
        aim: { ...window.__tf.xhair.td },
        me: { x: window.__tf.me.x, y: window.__tf.me.y, z: window.__tf.me.z },
      };
    });
  };
  const distOf = (s) => Math.hypot(s.aim.tx - s.me.x, s.aim.ty - (s.me.y + 1.4), s.aim.tz - s.me.z);
  const samples = [];
  for (const fy of [0.85, 0.6, 0.4, 0.25, 0.15, 0.08, 0.03]) {
    let gap = 0;
    let dist = 0;
    // BREATH PERIOD, not a token sample: the standing cone pulses ±22 % over
    // 4 s, so three samples 150 ms apart only ever see one phase of it — the
    // "max" then compared a breath peak at the near point against a trough at
    // the far one and the ratio read 1.22 instead of 1.5 with nothing wrong.
    // 5 samples over 3.2 s span most of a cycle at both points.
    for (let i = 0; i < 5; i++) {
      const s = await gapAt(0.5, fy);
      const d = distOf(s);
      if (s.gap > gap) { gap = s.gap; dist = d; }
      await page.waitForTimeout(800);
    }
    samples.push({ fy, gap, dist });
  }
  const nearPt = samples[0];
  // The reachable ground distance depends on the spawn slope (the elevation
  // clamp bites), so pick the FARTHEST sample rather than the last row.
  const farPt = samples.reduce((a, b) => (b.dist > a.dist ? b : a));
  check('ring radius is nonzero on the far ground', farPt.gap > 0.05,
    `--gap ${farPt.gap.toFixed(2)} px @ ${farPt.dist.toFixed(1)} m`);
  // P393d physics: the radius is tan(spread) × metres × focal/depth. The world
  // circle scales with distance, but the px-per-metre at that depth FALLS as
  // the point recedes (a far ground point sits closer to the camera axis), so
  // the drawn ring grows STRICTLY sub-linearly — an angle-only reticle would
  // not grow at all (gap×1.0), and a naive "linear in metres" one would grow
  // gap×dRatio. Assert both bounds instead of a fixed slope.
  const dRatio = farPt.dist / Math.max(1e-3, nearPt.dist);
  const gRatio = farPt.gap / Math.max(1e-3, nearPt.gap);
  check('ring grows with aim distance (MOA→metres)',
    dRatio > 1.4 && gRatio > 1.25 && gRatio < dRatio,
    `near ${nearPt.gap.toFixed(2)} px @ ${nearPt.dist.toFixed(1)} m · far ${farPt.gap.toFixed(2)} px @ ${farPt.dist.toFixed(1)} m`
    + ` · d×${dRatio.toFixed(2)} gap×${gRatio.toFixed(2)} (1 < gap× < d×)`);

  // --------------------------------- 4c. right-button ADS morphs to 3rd person
  // P393e/P393h: in this mode the right button is a CLICK-TOGGLE — one click
  // morphs the camera into the third-person ADS boom (pointer-locked,
  // centre-welded crosshair), the next click morphs back to the overhead rig.
  // Endpoints asserted, both ways.
  const clickRight = async () => {
    // A blur (another window stealing focus) silently drops the click latch in
    // the input layer, and the click that follows then reads as "nothing
    // happened". Counted rather than ignored: 4f prints it when it fails.
    await page.evaluate(() => {
      if (window.__blurs === undefined) {
        window.__blurs = 0;
        addEventListener('blur', () => { window.__blurs++; });
      }
    });
    await page.mouse.down({ button: 'right' });
    await page.waitForTimeout(60);
    await page.mouse.up({ button: 'right' });
  };
  await snapBack();
  await setCursor(box.w * 0.5, box.h * 0.45);
  await clickRight();
  await page.waitForTimeout(700);
  const ads = await page.evaluate(() => {
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const c = window.terrafront.controls;
    const fwd = cam.getWorldDirection(cam.position.clone());
    // The view axis the aim implies: (-sin y·cos p, -sin p, -cos y·cos p).
    const aim = [
      -Math.sin(c.yaw) * Math.cos(c.pitch),
      -Math.sin(c.pitch),
      -Math.cos(c.yaw) * Math.cos(c.pitch),
    ];
    const chest = cam.position.clone().set(me.x, me.y + 1.0, me.z).project(cam);
    return {
      horiz: Math.hypot(cam.position.x - me.x, cam.position.z - me.z),
      up: cam.position.y - me.y,
      fov: cam.fov,
      // 1 = the camera looks exactly where the aim points
      aimDot: fwd.x * aim[0] + fwd.y * aim[1] + fwd.z * aim[2],
      chestNdc: [+chest.x.toFixed(2), +chest.y.toFixed(2), +chest.z.toFixed(2)],
      tdOn: window.__tf.xhair.td.on,
      locked: window.terrafront.controls.locked,
      aiming: window.terrafront.controls.aiming,
      topDownFlag: window.terrafront.controls.topDown,
      overlayHidden: document.getElementById('overlay').classList.contains('hidden'),
      xoff: parseFloat(getComputedStyle(document.getElementById('crosshair')).getPropertyValue('--xoff')) || 0,
    };
  });
  check('RMB morphs to the third-person ADS boom',
    ads.horiz < 5.5 && ads.up < 6 && ads.aiming === true && ads.topDownFlag === false,
    `cam ${ads.horiz.toFixed(2)} m out / ${ads.up.toFixed(2)} m up · fov ${ads.fov.toFixed(1)} · topDown ${ads.topDownFlag}`);
  // P393e regression: the morph used to slerp the camera quaternion against
  // itself (`slerpQuaternions(tdPoseQuat, camera.quaternion, k)` copies first
  // and destroys the second argument), so the ADS view kept the overhead
  // orientation and read as "looking at the grass". The view axis must now BE
  // the aim axis, and the body must sit in front of the camera.
  check('ADS view axis IS the aim axis', ads.aimDot > 0.999,
    `dot ${ads.aimDot.toFixed(4)}`);
  check('ADS body sits in front of the camera',
    ads.chestNdc[2] < 1 && Math.abs(ads.chestNdc[0]) < 1,
    `chest ndc ${ads.chestNdc.join(', ')}`);
  check('ADS morph locks the pointer and hides the overlay',
    ads.locked === true && ads.overlayHidden === true, `locked ${ads.locked} · overlay hidden ${ads.overlayHidden}`);
  check('ADS crosshair is centre-welded (td solve off)', ads.tdOn === false && Math.abs(ads.xoff) < 1,
    `tdOn ${ads.tdOn} · --xoff ${ads.xoff.toFixed(1)}`);
  await clickRight();
  await page.waitForTimeout(700);
  const back = await page.evaluate(() => {
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const fwd = cam.getWorldDirection(cam.position.clone());
    const toChest = cam.position.clone().set(me.x, me.y + 1.0, me.z).sub(cam.position).normalize();
    return {
      up: cam.position.y - me.y,
      // 1 = the overhead rig is staring at the chest again
      chestDot: fwd.dot(toChest),
      topDownFlag: window.terrafront.controls.topDown,
      unlocked: !window.terrafront.controls.locked,
      aiming: window.terrafront.controls.aiming,
    };
  });
  check('release morphs back to the overhead rig',
    back.up > 10 && back.topDownFlag === true && back.unlocked && back.aiming === false,
    `camY-meY ${back.up.toFixed(2)} · topDown ${back.topDownFlag} · unlocked ${back.unlocked}`);
  check('release restores the overhead view axis', back.chestDot > 0.99,
    `chest dot ${back.chestDot.toFixed(4)}`);

  // --------------------------- 4d. ADS exit keeps the aim (cursor re-derived)
  // P393f: on release the crosshair must land on the world point the ADS was
  // aiming at, not jump back to where the mouse sat before the ADS. The td
  // solve re-derives yaw/pitch from a cursor pinned to that point, so the two
  // angles must agree across the morph.
  const cursorBefore = await page.evaluate(() => ({ ...window.terrafront.controls.cursor }));
  await clickRight();
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    // Deterministic ADS aim: the td solve is off during the ADS, so writing
    // yaw/pitch here survives until the exit click.
    window.terrafront.controls.yaw = 0.9;
    window.terrafront.controls.pitch = 0.35;
  });
  await page.waitForTimeout(250);
  const adsAim = await page.evaluate(() => ({
    yaw: window.terrafront.controls.yaw, pitch: window.terrafront.controls.pitch,
  }));
  await clickRight();
  await page.waitForTimeout(900);
  const afterExit = await page.evaluate(() => {
    const cs = getComputedStyle(document.getElementById('crosshair'));
    const me = window.__tf.me;
    const td = { ...window.__tf.xhair.td };
    return {
      yaw: window.terrafront.controls.yaw,
      pitch: window.terrafront.controls.pitch,
      xoff: parseFloat(cs.getPropertyValue('--xoff')) || 0,
      yoff: parseFloat(cs.getPropertyValue('--yoff')) || 0,
      cursor: { ...window.terrafront.controls.cursor },
      tdOn: window.__tf.xhair.td.on,
      td,
      aimDist: Math.hypot(td.tx - me.x, td.ty - (me.y + 1.4), td.tz - me.z),
    };
  });
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const dyaw = Math.abs(wrap(afterExit.yaw - adsAim.yaw));
  const dpitch = Math.abs(afterExit.pitch - adsAim.pitch);
  // P393g: when the ADS aim point sits outside the overhead picture the pin
  // keeps the BEARING and drops the pitch on purpose, so the pitch assertion
  // only holds for an in-frame aim (pinT === 1).
  const inFrame = afterExit.td.pinT === 1;
  // Two world conditions make the angle comparison meaningless, neither is a
  // code failure: an aim that lands within a few metres of the body (the
  // shoulder sits ~0.35 m off the body axis, so the bearing from the muzzle
  // and the bearing from the body centre differ by tens of degrees), and a
  // BODY under the pinned pixel (the hover snap deliberately pulls the aim
  // onto its chest).
  const nearAim = afterExit.aimDist < 3;
  const snapped = afterExit.td.target !== 0;
  const exactAim = !nearAim && !snapped;
  check('exit keeps the ADS aim (td solve re-derives it)',
    afterExit.tdOn === true && (exactAim ? dyaw < 0.1 : true)
      && (inFrame && exactAim ? dpitch < 0.1 : true),
    `Δyaw ${(dyaw * 180 / Math.PI).toFixed(1)}° · Δpitch ${(dpitch * 180 / Math.PI).toFixed(1)}°`
    + ` · pinT ${afterExit.td.pinT.toFixed(3)} · aim ${afterExit.aimDist.toFixed(1)} m`
    + (inFrame ? '' : ' (pulled into frame → pitch dropped by design)')
    + (nearAim ? ' (aim at the feet → shoulder offset dominates)' : '')
    + (snapped ? ` (body #${afterExit.td.target} under the pin → chest snap)` : ''));
  const moved = Math.hypot(afterExit.cursor.x - cursorBefore.x, afterExit.cursor.y - cursorBefore.y);
  check('crosshair vacated the pre-ADS cursor position', moved > 20,
    `cursor moved ${moved.toFixed(0)} px · --xoff ${afterExit.xoff.toFixed(1)} · --yoff ${afterExit.yoff.toFixed(1)}`);

  // ------------------- 4e. an over-range ADS aim comes home to the frame edge
  // P393g: ADS sight lines reach far past the overhead picture. On release the
  // pinned point is pulled back ALONG ITS OWN line until it lands just inside
  // the frame — direction kept, distance shrunk — so the crosshair cannot end up
  // outside the visible area (owner: "准星位置会在屏幕以外").
  // The click that enters must have LANDED before the pitch is forced: a click
  // swallowed by a pointer-lock transition used to leave this section aiming the
  // raw overhead rig, and the failure then surfaced two checks later as a bogus
  // "the pin kept everything". Waiting on the effect (not on a stopwatch) makes
  // the sequence deterministic; if it never lands the pinT check says so.
  await clickRight();
  await page.waitForFunction(() => window.terrafront.controls.aiming === true,
    undefined, { timeout: 2500, polling: 50 }).catch(() => {});
  await page.waitForTimeout(450);
  await page.evaluate(() => {
    // Sky shot: the aim leaves the ground entirely and runs to the sight-ray
    // limit, so its bearing is far past the overhead frame whatever the terrain
    // under the player happens to be — a near-level shot can land on a hillside
    // that still fits in the picture, which made this check world-flaky.
    window.terrafront.controls.pitch = -0.7;
  });
  await page.waitForTimeout(300);
  const farAim = await page.evaluate(() => ({
    yaw: window.terrafront.controls.yaw, pitch: window.terrafront.controls.pitch,
  }));
  await clickRight();
  await page.waitForTimeout(900);
  const farExit = await page.evaluate(() => {
    const cs = getComputedStyle(document.getElementById('crosshair'));
    const c = document.querySelector('canvas:not(#minimap)').getBoundingClientRect();
    return {
      yaw: window.terrafront.controls.yaw,
      pitch: window.terrafront.controls.pitch,
      xoff: parseFloat(cs.getPropertyValue('--xoff')) || 0,
      yoff: parseFloat(cs.getPropertyValue('--yoff')) || 0,
      pinT: window.__tf.xhair.td.pinT,
      halfW: c.width / 2, halfH: c.height / 2,
      cursor: { ...window.terrafront.controls.cursor },
    };
  });
  const fdyaw = Math.abs(wrap(farExit.yaw - farAim.yaw));
  console.log(`      far aim ${(farAim.yaw * 180 / Math.PI).toFixed(1)}° / ${(farAim.pitch * 180 / Math.PI).toFixed(1)}°`
    + ` → exit ${(farExit.yaw * 180 / Math.PI).toFixed(1)}° / ${(farExit.pitch * 180 / Math.PI).toFixed(1)}°`
    + ` · pinT ${farExit.pinT.toFixed(3)} · --xoff ${farExit.xoff.toFixed(1)} --yoff ${farExit.yoff.toFixed(1)}`
    + ` (frame ±${farExit.halfW.toFixed(0)}/±${farExit.halfH.toFixed(0)})`);
  check('over-range aim is pulled back along its line', farExit.pinT < 0.98,
    `pinT ${farExit.pinT.toFixed(3)}`);
  check('crosshair lands INSIDE the overhead picture',
    Math.abs(farExit.xoff) <= farExit.halfW - 2 && Math.abs(farExit.yoff) <= farExit.halfH - 2,
    `--xoff ${farExit.xoff.toFixed(1)} of ±${farExit.halfW.toFixed(0)} · --yoff ${farExit.yoff.toFixed(1)} of ±${farExit.halfH.toFixed(0)}`);
  check('pull-back keeps the ADS heading', fdyaw < 0.2,
    `Δyaw ${(fdyaw * 180 / Math.PI).toFixed(1)}°`);

  // ---------------------- 4f. right button is a CLICK-TOGGLE in this mode
  // P393h (owner: "默认点击鼠标右键是切换到 ads（不是按住），再点一次切回").
  // One click must leave the ADS in place with the button RELEASED, and a
  // second click must come home — no holding anywhere in the sequence.
  await clickRight();
  // Wait on the EFFECT (bounded), not on a stopwatch: the check below still has
  // to see `aiming === true`, it just gets to see it settle instead of racing a
  // fixed 900 ms window.
  await page.waitForFunction(() => window.terrafront.controls.aiming === true,
    undefined, { timeout: 2500, polling: 50 }).catch(() => {});
  await page.waitForTimeout(300);
  const latchOn = await page.evaluate(() => {
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const g = window.terrafront;
    return {
      camY: cam.position.y - me.y,
      horiz: Math.hypot(cam.position.x - me.x, cam.position.z - me.z),
      topDown: g.controls.topDown, tdMode: g.controls.tdMode,
      aiming: g.controls.aiming, locked: g.controls.locked,
      tdOn: window.__tf.xhair.td.on, fov: cam.fov,
      blurs: window.__blurs ?? -1,
    };
  });
  check('one right CLICK latches the ADS (button already released)',
    latchOn.aiming === true && latchOn.topDown === false && latchOn.camY < 4,
    `aiming ${latchOn.aiming} · topDown ${latchOn.topDown} · camY ${latchOn.camY.toFixed(2)} m · fov ${latchOn.fov}`
    + ` · page blurs so far ${latchOn.blurs}`);
  await clickRight();
  await page.waitForTimeout(900);
  const latchOff = await page.evaluate(() => {
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const g = window.terrafront;
    return {
      camY: cam.position.y - me.y,
      horiz: Math.hypot(cam.position.x - me.x, cam.position.z - me.z),
      topDown: g.controls.topDown, tdMode: g.controls.tdMode,
      aiming: g.controls.aiming, locked: g.controls.locked,
      tdOn: window.__tf.xhair.td.on,
    };
  });
  check('a second right CLICK returns to the overhead rig',
    latchOff.aiming === false && latchOff.topDown === true && latchOff.camY > 8
      && latchOff.tdOn === true,
    `aiming ${latchOff.aiming} · topDown ${latchOff.topDown} · camY ${latchOff.camY.toFixed(2)} m`
    + ` · horiz ${latchOff.horiz.toFixed(2)} m · tdOn ${latchOff.tdOn}`);

  // ------------------- 4g. a sprint breaks the click-latched ADS outright
  // P393i (owner: "ADS 后冲刺切回俯视，准星不跟鼠标了"). The latch is a MODE,
  // so it used to survive the sprint: the camera came back overhead while the
  // stick was held, then morphed straight into the ADS again on release. Worse,
  // the ADS-exit pin projected the aim back onto the screen and parked the
  // cursor — and the crosshair with it — on the frame edge for the whole morph,
  // so steering with the mouse did nothing during a run. A sprint is an
  // explicit "stow it and run": it must drop the latch and leave the mouse to
  // the player.
  await clickRight();
  await page.waitForTimeout(900);
  const adsBeforeSprint = await page.evaluate(() => window.terrafront.controls.aiming);
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(600);
  // The sprint hands the pointer back; a move issued while Chrome still holds
  // the lock lands as a frozen clientX and reads as "the cursor did not follow"
  // with nothing wrong (seen once as a 600 px miss).
  await page.waitForFunction(() => window.terrafront.controls.locked === false,
    undefined, { timeout: 4000, polling: 100 }).catch(() => {});
  const midSprint = await page.evaluate(() => {
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const c = window.terrafront.controls;
    return {
      topDown: c.topDown, aiming: c.aiming, sprint: c.sprint,
      camY: cam.position.y - me.y, pinT: window.__tf.xhair.td.pinT,
      cursor: { ...c.cursor },
    };
  });
  await setCursor(box.w * 0.3, box.h * 0.42);
  await page.waitForTimeout(350);
  const sprintMoved = await page.evaluate(() => ({
    cursor: { ...window.terrafront.controls.cursor },
    xoff: parseFloat(getComputedStyle(document.getElementById('crosshair')).getPropertyValue('--xoff')) || 0,
    target: window.__tf.xhair.td.target,
  }));
  await setCursor(box.w * 0.7, box.h * 0.42);
  await page.waitForTimeout(350);
  const sprintMoved2 = await page.evaluate(() => ({
    cursor: { ...window.terrafront.controls.cursor },
    xoff: parseFloat(getComputedStyle(document.getElementById('crosshair')).getPropertyValue('--xoff')) || 0,
    target: window.__tf.xhair.td.target,
  }));
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  await page.waitForTimeout(900);
  const afterSprint = await page.evaluate(() => {
    const cam = window.__tf.camera;
    const me = window.__tf.me;
    const c = window.terrafront.controls;
    return { topDown: c.topDown, aiming: c.aiming, camY: cam.position.y - me.y, tdOn: window.__tf.xhair.td.on };
  });
  if (adsBeforeSprint) {
    check('sprint from the latched ADS hands the camera back overhead',
      midSprint.aiming === false && midSprint.topDown === true && midSprint.camY > 8,
      `aiming ${midSprint.aiming} · topDown ${midSprint.topDown} · camY ${midSprint.camY.toFixed(2)} m`);
    // The CURSOR must track the real mouse again (that is the mechanism the
    // owner lost); the crosshair rides the solved aim, so with a body under it
    // the chest snap legitimately pulls it off the cursor pixel.
    const plainAim = sprintMoved.target === 0 && sprintMoved2.target === 0;
    check('the sprint leaves the cursor to the mouse (no ADS pin)',
      near(sprintMoved.cursor.x, box.x + box.w * 0.3, 3)
        && near(sprintMoved.cursor.y, box.y + box.h * 0.42, 3)
        && near(sprintMoved2.cursor.x, box.x + box.w * 0.7, 3)
        && (plainAim ? near(sprintMoved2.xoff - sprintMoved.xoff, box.w * 0.4, 6) : true),
      `cursor ${sprintMoved.cursor.x.toFixed(0)},${sprintMoved.cursor.y.toFixed(0)} → ${sprintMoved2.cursor.x.toFixed(0)}`
      + ` · --xoff ${sprintMoved.xoff.toFixed(1)} → ${sprintMoved2.xoff.toFixed(1)} (Δ${(sprintMoved2.xoff - sprintMoved.xoff).toFixed(1)} px) · pinT ${midSprint.pinT}`
      + (plainAim ? '' : ` (body under the aim → chest snap, targets ${sprintMoved.target}/${sprintMoved2.target})`));
    check('releasing the sprint stays overhead (the latch is gone)',
      afterSprint.aiming === false && afterSprint.topDown === true && afterSprint.camY > 8
        && afterSprint.tdOn === true,
      `aiming ${afterSprint.aiming} · topDown ${afterSprint.topDown} · camY ${afterSprint.camY.toFixed(2)} m · tdOn ${afterSprint.tdOn}`);
  } else {
    console.log('      NOTE  the ADS was not up before the sprint — 4g untested');
  }

  // ---------------------------------- 4h. the camera trails the crosshair
  // P417 (owner: "准星距离玩家越远，相机会跟随过去，并且稍微抬高相机高度，最终会
  // 保持玩家和准星在同一屏幕内"). Three claims, one sweep:
  //   • parked at the centre the rig is EXACTLY where the pure geometry puts it
  //     (no trail, no lift) — the dead zone;
  //   • pushed to the far edge the camera walks toward the aim, rises, and the
  //     BODY is still inside the picture (the clamp);
  //   • brought back, the trail decays home instead of staying parked.
  // Magnetism off: a chest snap would move the aim point off the cursor and the
  // "aim direction == trail direction" assertion would compare the wrong pair.
  await noSnap();
  await page.evaluate(() => {
    const s = window.terrafront.topDown;
    s.panStartM = 2; s.panMaxM = 10; s.panLiftM = 2; s.panRate = 14; s.panFollow = 1;
  });
  const readPan = () => page.evaluate(() => {
    const td = window.__tf.xhair.td;
    const me = window.__tf.me;
    const cam = window.__tf.camera;
    const v = cam.position.clone().set(me.x, me.y + 1.0, me.z).project(cam);
    return {
      panX: td.panX, panZ: td.panZ, panLift: td.panLift, panT: td.panT,
      ax: td.tx, az: td.tz, on: td.on, target: td.target,
      me: { x: me.x, y: me.y, z: me.z },
      camY: cam.position.y - me.y,
      camHoriz: Math.hypot(cam.position.x - me.x, cam.position.z - me.z),
      bodyNdc: { x: v.x, y: v.y, z: v.z },
      xoff: parseFloat(getComputedStyle(document.getElementById('crosshair')).getPropertyValue('--xoff')) || 0,
      yoff: parseFloat(getComputedStyle(document.getElementById('crosshair')).getPropertyValue('--yoff')) || 0,
    };
  });
  const baseHeight = 1.0 + Math.sin(rad) * dist;
  const baseHoriz = Math.cos(rad) * dist;

  await setCursor(box.w / 2, box.h / 2);
  await page.waitForTimeout(1400);
  const panCentre = await readPan();
  const panMag0 = Math.hypot(panCentre.panX, panCentre.panZ);
  check('no trail with the cursor parked at the centre',
    panMag0 < 0.5 && Math.abs(panCentre.panLift) < 0.2,
    `trail ${panMag0.toFixed(2)} m · lift ${panCentre.panLift.toFixed(2)} m (dead zone ${panKnobs.start} m)`);
  check('centre framing is the pure rig', near(panCentre.camY, baseHeight, 0.4)
    && near(panCentre.camHoriz, baseHoriz, 0.5),
    `cam ${panCentre.camHoriz.toFixed(2)} m out / ${panCentre.camY.toFixed(2)} m up vs ${baseHoriz.toFixed(2)}/${baseHeight.toFixed(2)}`);

  // Far edge: 0.5 w keeps the sweep purely "up the screen" (−z at yaw 0) so the
  // trail direction can be checked against the aim's own bearing.
  await setCursor(box.w / 2, box.h * 0.1);
  await page.waitForTimeout(1400);
  const panFar = await readPan();
  const panMag = Math.hypot(panFar.panX, panFar.panZ);
  const aimDx = panFar.ax - panFar.me.x;
  const aimDz = panFar.az - panFar.me.z;
  const aimLen = Math.hypot(aimDx, aimDz) || 1;
  const dirDot = (panFar.panX * aimDx + panFar.panZ * aimDz) / Math.max(1e-3, panMag * aimLen);
  check('the camera trails toward the crosshair', panMag > 2 && dirDot > 0.85 && panFar.panX * panFar.panX + panFar.panZ * panFar.panZ <= 100.01,
    `trail ${panMag.toFixed(2)} m (cap 10) · direction cos ${dirDot.toFixed(3)} vs the aim bearing`);
  check('the camera rises with the trail', panFar.panLift > 0.3 && panFar.camY > panCentre.camY + 0.3,
    `lift ${panFar.panLift.toFixed(2)} m · camY ${panCentre.camY.toFixed(2)} → ${panFar.camY.toFixed(2)} m`);
  check('the body stays inside the picture', panFar.bodyNdc.z < 1
    && Math.abs(panFar.bodyNdc.x) <= 0.98 && Math.abs(panFar.bodyNdc.y) <= 0.98,
    `player ndc ${panFar.bodyNdc.x.toFixed(2)}, ${panFar.bodyNdc.y.toFixed(2)}`);
  // The reticle is the world point under the cursor: panning the camera must not
  // walk the crosshair away from the mouse (that was the whole P392 contract).
  const plainPanAim = panFar.target === 0;
  check('the crosshair still sits on the cursor while the camera trails',
    plainPanAim ? near(panFar.xoff, 0, 6) && near(panFar.yoff, -box.h * 0.4, 6) : true,
    plainPanAim
      ? `--xoff ${panFar.xoff.toFixed(1)} --yoff ${panFar.yoff.toFixed(1)} vs 0 / ${(-box.h * 0.4).toFixed(1)}`
      : `(body under the aim → chest snap, target ${panFar.target})`);

  // P417c: a PARKED far cursor must hold a steady framing. The old clamp scaled
  // `pan.x/z` right after the ease, so the two pulled opposite ways every frame
  // (ease +11 %, clamp ×0.7) — a 4-6 frame limit cycle worth ~1.8 m of shake,
  // which is the owner's "鬼畜". Now the clamp only lowers the ceiling, so the
  // trail should sit still (or creep at the recovery rate, never oscillate).
  const sampleTrail = (ms) => page.evaluate(async (dur) => {
    const td = window.__tf.xhair.td;
    const me = window.__tf.me;
    const cam = window.__tf.camera;
    const v = cam.position.clone();
    const out = [];
    const t0 = performance.now();
    while (performance.now() - t0 < dur) {
      v.set(me.x, me.y + 1.0, me.z).project(cam);
      out.push({
        t: performance.now() - t0,
        pan: Math.hypot(td.panX, td.panZ),
        lift: td.panLift,
        limit: td.panLimit,
        nx: v.x,
        ny: v.y,
        nz: v.z,
      });
      await new Promise((r) => setTimeout(r, 20));
    }
    return out;
  }, ms);
  // `settle` = the milliseconds the ease needs to walk out to its goal; only the
  // frames after it count as "the player is holding the cursor there".
  const measureTrail = (frames, settle) => {
    const steady = frames.filter((p) => p.t > settle && p.nz < 1);
    let worstStep = 0;
    let worstAt = 0;
    for (let i = 1; i < steady.length; i++) {
      const d = Math.abs(steady[i].pan - steady[i - 1].pan);
      if (d > worstStep) { worstStep = d; worstAt = steady[i].t; }
    }
    const tail = steady.filter((p) => p.t > steady[steady.length - 1].t - 800);
    const pans = tail.map((p) => p.pan);
    return {
      frames: steady.length, worstStep, worstAt, pans,
      drift: Math.max(...pans) - Math.min(...pans),
      ndcMax: Math.max(...steady.map((p) => Math.max(Math.abs(p.nx), Math.abs(p.ny)))),
      limit: steady[steady.length - 1].limit,
    };
  };

  const farTrail = measureTrail(await sampleTrail(2400), 800);
  check('a parked far cursor holds a steady framing',
    farTrail.worstStep < 0.25 && farTrail.drift < 0.4,
    `worst frame step ${farTrail.worstStep.toFixed(3)} m at ${farTrail.worstAt.toFixed(0)} ms · drift ${farTrail.drift.toFixed(2)} m over the last 0.8 s`
      + ` · pan ${farTrail.pans[0].toFixed(2)} m · ceiling ${(farTrail.limit * 100).toFixed(0)} %`);
  check('the body stays inside the picture the whole time it trails', farTrail.ndcMax <= 0.98,
    `player ndc ≤ ${farTrail.ndcMax.toFixed(2)} over ${farTrail.frames} frames`);

  // The very top of the picture is the worst case for the trail MEASUREMENT: the
  // probe ray is nearly level, so it either misses the ground (and `rayGround`
  // returns its max) or lands tens of metres out. Both saturate the ceiling, so
  // the framing must still sit still rather than flicker between the two.
  await setCursor(box.w / 2, box.h * 0.03);
  await page.waitForTimeout(1200);
  const edgeTrail = measureTrail(await sampleTrail(1800), 500);
  check('the top edge of the picture is steady too',
    edgeTrail.worstStep < 0.25 && edgeTrail.drift < 0.5,
    `worst frame step ${edgeTrail.worstStep.toFixed(3)} m · drift ${edgeTrail.drift.toFixed(2)} m`
      + ` · pan ${edgeTrail.pans[0].toFixed(2)} m · ceiling ${(edgeTrail.limit * 100).toFixed(0)} %`);

  await setCursor(box.w / 2, box.h / 2);
  await page.waitForTimeout(1400);
  const panHome = await readPan();
  check('the trail comes home when the crosshair returns',
    Math.hypot(panHome.panX, panHome.panZ) < 0.5 && Math.abs(panHome.panLift) < 0.2,
    `trail ${Math.hypot(panHome.panX, panHome.panZ).toFixed(2)} m · lift ${panHome.panLift.toFixed(2)} m`);
  // Hand the knobs back: section 5 re-checks the pure rig geometry.
  await page.evaluate((k) => {
    const s = window.terrafront.topDown;
    s.panFollow = 0; s.panStartM = k.start; s.panMaxM = k.max; s.panLiftM = k.lift; s.panRate = k.rate;
  }, panKnobs);
  await snapBack();

  // ------------------------------------------------------- 5. mode is a switch
  const toggled = await page.evaluate(() => {
    // The panel checkbox is the public switch (it is what the owner uses); it
    // dispatches the same change event a click would.
    const boxEl = document.getElementById('qa-topdown');
    if (!boxEl) return 'no-checkbox';
    boxEl.checked = false;
    boxEl.dispatchEvent(new Event('change'));
    return 'ok';
  });
  await page.waitForTimeout(800);
  const s3 = await state();
  if (toggled === 'ok') {
    const h3 = Math.hypot(s3.cam.x - s3.me.x, s3.cam.z - s3.me.z);
    check('switch OFF leaves the overhead rig',
      s3.enabled === false && s3.cam.y - s3.me.y < 8,
      `cam ${h3.toFixed(2)} m out / ${(s3.cam.y - s3.me.y).toFixed(2)} m up`);
    check('switch OFF zeroes the crosshair offset', s3.xoff === 0 && s3.yoff === 0, `--xoff ${s3.xoff} --yoff ${s3.yoff}`);
    check('switch OFF stops the td solve', s3.tdOn === false, `tdOn=${s3.tdOn}`);

    // back ON for the screenshot
    await page.evaluate(() => {
      const boxEl = document.getElementById('qa-topdown');
      boxEl.checked = true;
      boxEl.dispatchEvent(new Event('change'));
    });
    await page.waitForTimeout(500);
    const s4 = await state();
    check('switch ON comes back', s4.enabled === true && near(s4.cam.y - s4.me.y, 1.0 + Math.sin(rad) * dist, 0.35),
      `camY-meY ${(s4.cam.y - s4.me.y).toFixed(2)}`);
  } else {
    console.log('      NOTE  F1 panel checkbox not found — switch untested');
  }

  await page.screenshot({ path: `shots/topdown-${Date.now()}.png` });
} catch (err) {
  console.log('ERROR', err?.message ?? err);
  fail++;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await ctx.close();
}
