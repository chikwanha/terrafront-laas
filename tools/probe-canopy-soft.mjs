/**
 * P411: top-down translucent occluders (x-ray silhouettes shelved).
 *
 * Owner's ask: 透视轮廓暂时弃置，改成「俯视角下，相机与玩家之间的遮挡物
 * （树冠、树干）变半透明」。
 *
 *   1. the canopy CPU grid still landed at boot (unchanged);
 *   2. the translucent cut is ON by default in the top-down view (gain → 1);
 *   3. the surviving alpha knob reaches the uniform (0.35 shipped);
 *   4. the x-ray path is dead: a player parked under a crown reads xray 0;
 *   5. on open ground the gain is still 1 (the cut is a no-op there);
 *   6. the F1 master switch zeroes the gain;
 *   7. screenshots under a crown and behind a trunk — the player body must be
 *      readable THROUGH the occluder, which is the whole point and is not
 *      something a JS assertion can see.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 300 node tools/probe-canopy-soft.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-softcanopy-profile`, {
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
    const t = window.terrafront.topDown;
    t.enabled = true;
    t.dist = 20;
    t.pitchDeg = 58;
    t.fov = 58;
  });
  await page.waitForTimeout(1200);

  // ------------------------------------------------------------ 1. CPU grid
  const grid = await page.evaluate(() => {
    const c = window.__tf.canopy.cpu;
    return c ? { res: c.res, len: c.data ? c.data.length : 0 } : null;
  });
  check('the canopy CPU grid landed (1024² × 4 m texels)',
    !!grid && grid.res === 1024 && grid.len === 1024 * 1024,
    grid ? `res ${grid.res} len ${grid.len}` : 'missing');

  // ------------------------------------- 2. translucent cut ON by default
  const boot = await page.evaluate(() => ({
    gain: window.__tf.canopy.gain,
    enabled: window.__tf.canopy.settings.enabled,
    alpha: window.__tf.canopy.settings.alpha,
    xray: window.__tf.canopy.settings ? window.__tf.occ.culler.xrayOf(-1) : null,
  }));
  check('the translucent cut is ON by default in the top-down view',
    boot.enabled === true && boot.gain >= 0.95,
    `enabled ${boot.enabled} · gain ${boot.gain.toFixed(2)}`);
  check('the shipped surviving alpha is 0.35',
    Math.abs(boot.alpha - 0.35) < 1e-6, `alpha ${boot.alpha}`);

  // ------------------------------------- 3. crown cell + open cell lookup
  const spots = await page.evaluate(() => {
    const me = window.__tf.me;
    const gp = window.__laas.groundProbe;
    const W = window.__tf.canopy.cpu.world;
    const n = window.__tf.canopy.cpu.res;
    const d = window.__tf.canopy.cpu.data;
    let crown = null;
    let open = null;
    const tx = (i) => (((i % n) + 0.5) / n) * W - W / 2;
    const tz = (i) => ((Math.floor(i / n) + 0.5) / n) * W - W / 2;
    for (let i = 0; i < d.length; i += 3) {
      const x = tx(i);
      const z = tz(i);
      const r = Math.hypot(x - me.x, z - me.z);
      if (r > 800) continue;
      const g = gp(x, z);
      if (g.ground < g.water - 0.5) continue;
      const c = d[i];
      if (c >= 0.42 && (!crown || r < crown.r)) crown = { x, z, r: +r.toFixed(0), cov: +c.toFixed(2), y: g.ground + 0.3 };
      if (c <= 0.04 && r > 12 && r < 400 && (!open || r < open.r)) open = { x, z, r: +r.toFixed(0), cov: +c.toFixed(2), y: g.ground + 0.3 };
    }
    return { crown, open };
  });
  if (!spots.crown) throw new Error('no crown (coverage ≥ 0.42) within 800 m');
  if (!spots.open) throw new Error('no open cell (coverage ≤ 0.04) within 400 m');
  console.log(`      crown cell cov ${spots.crown.cov} · open cell cov ${spots.open.cov}`);

  // ------------------------- 4. under a crown: cut ON, x-ray path dead
  await page.evaluate((s) => window.__laas.setPose({ p: [s.crown.x, s.crown.y, s.crown.z] }), spots);
  await page.waitForTimeout(1800);
  const under = await page.evaluate(() => ({
    gain: window.__tf.canopy.gain,
    xray: window.__tf.occ.culler.xrayOf(-1),
    cov: window.__tf.canopy.coverageAt(window.__tf.me.x, window.__tf.me.z),
  }));
  check('the player parked under a crown keeps the cut running',
    under.gain >= 0.95 && under.cov >= 0.35,
    `gain ${under.gain.toFixed(2)} · cov ${under.cov}`);
  check('the shelved x-ray stays dead (no silhouette computed)',
    under.xray <= 0.001, `xray ${under.xray.toFixed(3)}`);

  await page.evaluate(() => {
    const el = document.querySelector('#overlay,#menu,#boot');
    if (el) el.style.display = 'none';
  });
  await page.waitForTimeout(300);
  const shotCrown = `shots/soft-canopy-crown-${Date.now()}.png`;
  await page.screenshot({ path: shotCrown });

  // ------------------------------------- 5. behind a trunk: same treatment
  const obstSpot = await page.evaluate(() => {
    const me = window.__tf.me;
    const cam = window.__tf.camera.position;
    const culler = window.__tf.occ.culler;
    const gp = window.__laas.groundProbe;
    const meG = gp(me.x, me.z).ground;
    const offX = cam.x - me.x;
    const offY = cam.y - meG;
    const offZ = cam.z - me.z;
    const table = window.__tf.occ.obstacleTable();
    const tries = [];
    for (const tr of table.trunks) tries.push({ x: tr.x, z: tr.z, top: tr.top, r: tr.rBound });
    tries.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    for (const o of tries) {
      if (o.top < 6 || o.r < 0.25) continue;
      const dl = Math.hypot(offX, offZ) || 1;
      const px = o.x - (offX / dl) * (o.r + 0.7);
      const pz = o.z - (offZ / dl) * (o.r + 0.7);
      const pg = gp(px, pz);
      if (pg.ground < pg.water - 0.5) continue;
      const py = pg.ground + 0.3;
      const d = culler.diagnoseFrom(px + offX, py + offY, pz + offZ, px, py, pz);
      if (d.camObstacle && !d.terrain) {
        return { x: px, y: py, z: pz, top: +o.top.toFixed(1), r: +o.r.toFixed(2), canopy: d.canopy };
      }
    }
    return null;
  });
  let shotTrunk = null;
  if (obstSpot) {
    console.log(`      trunk spot: top ${obstSpot.top} m r ${obstSpot.r} m canopy ${obstSpot.canopy}`);
    await page.evaluate((s) => window.__laas.setPose({ p: [s.x, s.y, s.z] }), obstSpot);
    await page.waitForTimeout(1600);
    shotTrunk = `shots/soft-canopy-trunk-${Date.now()}.png`;
    await page.screenshot({ path: shotTrunk });
  } else {
    console.log('      (no trunk spot found — trunk screenshot skipped)');
  }

  // ------------------------------------- 6. open ground: still no-op
  await page.evaluate((s) => window.__laas.setPose({ p: [s.open.x, s.open.y, s.open.z] }), spots);
  await page.waitForTimeout(1200);
  const openSt = await page.evaluate(() => ({
    gain: window.__tf.canopy.gain,
    cov: window.__tf.canopy.coverageAt(window.__tf.me.x, window.__tf.me.z),
  }));
  check('on open ground the cut is a no-op (nothing on the line)',
    openSt.gain >= 0.95 && openSt.cov <= 0.05,
    `gain ${openSt.gain.toFixed(2)} · cov ${openSt.cov}`);

  // ------------------------------------- 7. master switch
  await page.evaluate(() => { window.__tf.canopy.settings.enabled = false; });
  await page.waitForTimeout(900);
  const off = await page.evaluate(() => window.__tf.canopy.gain);
  await page.evaluate(() => { window.__tf.canopy.settings.enabled = true; });
  await page.waitForTimeout(900);
  const backOn = await page.evaluate(() => window.__tf.canopy.gain);
  check('the F1 master switch zeroes the cut and restores it',
    off <= 0.02 && backOn >= 0.95, `off ${off.toFixed(2)} → on ${backOn.toFixed(2)}`);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (shotCrown) console.log(`shots: ${shotCrown}${shotTrunk ? ` · ${shotTrunk}` : ''}`);
} finally {
  await ctx.close();
}
process.exit(fail === 0 ? 0 : 1);
