/**
 * P401: a hard-locked top-down shot at CONTACT range.
 *
 * Owner: "丧尸贴身玩家时，俯视角的吸附锁定功能没起作用，虽然准星已经吸附目标了，
 * 但是开火总是 miss".
 *
 * The trap this probe avoids: `terrafront.setPose` writes the LOCAL body only —
 * the authority keeps simulating the player where it last knew him, so a
 * teleported "close range" test is aiming at a body the server thinks is 40 m
 * away, and every round misses for a reason that has nothing to do with the
 * bug. `freezeTruth` is equally fatal. So the only honest contact-range test is
 * to STAND STILL and let the leash bring a zombie in (55 m aggro, 0.75 m/s).
 *
 * Once one is within ~2.2 m the probe aims, verifies the hard lock, reads the
 * launch geometry, fires, and then reads BOTH the body's hp and the authority's
 * reported impact (`shotLog`) — a miss that lands on the ground and a miss that
 * never fired look identical in hp alone.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 300 node tools/probe-td-close-range.mjs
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

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2000);
  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    window.terrafront.topDown.enabled = true;
  });

  const nearest = () => page.evaluate(() => {
    const me = window.__tf.me;
    let best = null;
    let bd = Infinity;
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      const d = Math.hypot(m.x - me.x, m.z - me.z);
      if (d < bd) { bd = d; best = m; }
    }
    return best
      ? { id: best.id, d: +bd.toFixed(2), x: best.x, y: best.y, z: best.z, hp: best.hp }
      : { id: 0, d: Infinity };
  });

  // ---- let the leash walk one in. 0.75 m/s over ~40 m is ~55 s.
  console.log('waiting for a body to close in (standing still, not shooting)…');
  let arrived = null;
  for (let i = 0; i < 150; i++) {
    const n = await nearest();
    if (i % 10 === 0) console.log(`      t+${i}s  nearest ${n.id ? `${n.d} m (${n.id})` : 'none'}`);
    if (n.id && n.d < 2.2) { arrived = n; break; }
    await page.waitForTimeout(1000);
  }
  if (!arrived) throw new Error('no body came within 2.2 m in 150 s');
  console.log(`      body ${arrived.id} arrived at ${arrived.d} m`);

  const shots = [];
  const targets = [];
  for (let k = 0; k < 8; k++) {
    // re-aim every shot: the body keeps shuffling while it claws
    let tgt = await nearest();
    if (!tgt.id || tgt.d > 3.2) {
      // let another one walk in
      for (let w = 0; w < 8; w++) {
        await page.waitForTimeout(1000);
        tgt = await nearest();
        if (tgt.id && tgt.d < 3.2) break;
      }
    }
    if (!tgt.id || tgt.d > 3.2) break;
    const scr = await page.evaluate((id) => {
      const cam = window.__tf.camera;
      const canvas = document.querySelector('canvas:not(#minimap)');
      const r = canvas.getBoundingClientRect();
      const m = window.__tf.net.mobs.get(id);
      if (!m) return null;
      const v = cam.position.clone();
      v.set(m.x, m.y + 1.02, m.z).project(cam);
      return { x: (v.x * 0.5 + 0.5) * r.width + r.x, y: (-v.y * 0.5 + 0.5) * r.height + r.y };
    }, tgt.id);
    if (!scr) break;
    await page.mouse.move(scr.x, scr.y, { steps: 2 });
    await page.waitForTimeout(280);

    const before = await page.evaluate((id) => {
      const td = { ...window.__tf.xhair.td };
      const me = window.__tf.me;
      const m = window.__tf.net.mobs.get(id);
      const mu3 = window.__tf.camera.position.clone();
      window.__tf.avatar.getMuzzleWorld(mu3);
      const dx = td.tx - mu3.x;
      const dy = td.ty - mu3.y;
      const dz = td.tz - mu3.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      return {
        target: td.target, snap: td.snap,
        tdx: +td.tx.toFixed(2), tdy: +td.ty.toFixed(2), tdz: +td.tz.toFixed(2),
        tdYaw: +td.yaw.toFixed(3), tdPitch: +td.pitch.toFixed(3),
        topDown: !!window.terrafront.controls.topDown,
        bodyDist: +Math.hypot(m.x - me.x, m.z - me.z).toFixed(2),
        dx: +(m.x - me.x).toFixed(2), dz: +(m.z - me.z).toFixed(2),
        muzzleToBodyH: +Math.hypot(m.x - mu3.x, m.z - mu3.z).toFixed(2),
        chestAlong: +(((m.x - mu3.x) * dx + (m.y + 1.02 - mu3.y) * dy + (m.z - mu3.z) * dz) / len).toFixed(2),
        aimDist: +len.toFixed(2),
        // official launch numbers: what the round was actually solved through
        zeroAimDist: window.__tf.xhair.aimDist,
        muzzleUp: +(mu3.y - me.y).toFixed(2),
        yaw: +window.terrafront.controls.yaw.toFixed(3),
        pitch: +window.terrafront.controls.pitch.toFixed(3),
        hp: m.hp,
        body: [+m.x.toFixed(2), +m.y.toFixed(2), +m.z.toFixed(2)],
        logs: window.__tf.shotLog.length,
      };
    }, tgt.id);

    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
    await page.waitForTimeout(600);

    const after = await page.evaluate(({ id, n0, bx, by, bz }) => {
      const m = window.__tf.net.mobs.get(id);
      const s = window.__tf.shotLog;
      return {
        hp: m ? m.hp : 0,
        alive: m ? m.alive : false,
        // newest authority impacts, if any arrived
        impacts: s.slice(n0).map((e) => ({
          x: +e.x.toFixed(2), y: +e.y.toFixed(2), z: +e.z.toFixed(2),
          along: e.along === undefined ? null : +e.along.toFixed(2),
          off: e.off === undefined ? null : +e.off.toFixed(2),
          // horizontal miss distance from where the body stood at the pull
          dh: +Math.hypot(e.x - bx, e.z - bz).toFixed(2),
          dy: +(e.y - by).toFixed(2),
        })),
      };
    }, { id: tgt.id, n0: before.logs, bx: before.body[0], by: before.body[1], bz: before.body[2] });

    shots.push({ ...before, after });
    const geo = shots.length + 1;
    console.log(`\n[shot ${geo}] body ${tgt.id} at ${before.bodyDist} m`
      + ` (dx ${before.dx}, dz ${before.dz}) · lock ${before.target === tgt.id ? 'yes' : `NO(${before.target})`}`);
    console.log(`      muzzle ${before.muzzleToBodyH} m horizontally from it, ${before.muzzleUp} m above feet`
      + ` · aimDist ${before.aimDist} m · authority aimDist ${before.zeroAimDist}`);
    console.log(`      chest ${before.chestAlong} m ALONG the launch axis`
      + `${before.chestAlong <= 0.15 ? '   <-- MUZZLE LEVEL WITH / PAST THE CHEST' : ''}`);
    console.log(`      aim point (${before.tdx}, ${before.tdy}, ${before.tdz})`
      + ` · td yaw/pitch ${before.tdYaw}/${before.tdPitch}`
      + ` vs controls ${before.yaw}/${before.pitch} · topDown ${before.topDown}`);
    console.log(`      body at (${before.body[0]}, ${before.body[1]}, ${before.body[2]})`
      + ` · yaw ${before.yaw} · pitch ${before.pitch} · hp ${before.hp} → ${after.hp}`
      + ` ${after.hp < before.hp ? 'HIT' : 'MISS'}`);
    if (after.impacts.length) {
      for (const im of after.impacts) {
        console.log(`      impact (${im.x}, ${im.y}, ${im.z}) · along ${im.along} · off ${im.off}`
          + ` · ${im.dh} m horizontally / ${im.dy} m vertically from the body`);
      }
    } else {
      console.log('      no authority impact came back (round spent without a reported point)');
    }
    if (!after.alive) console.log('      (that one went down)');
    await page.waitForTimeout(150);
  }

  const hits = shots.filter((s) => s.after.hp < s.hp).length;
  console.log(`\n--- ${hits}/${shots.length} hits at contact range`);
} catch (e) {
  console.log('ERROR', e.message);
} finally {
  await ctx.close();
}
