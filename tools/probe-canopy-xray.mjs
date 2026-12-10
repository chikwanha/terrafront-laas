/**
 * P410: top-down canopy x-ray silhouettes.
 *
 * **P411: SHELVED — this probe no longer describes the shipped behaviour.**
 * The owner replaced the silhouettes with translucent occluders, so
 * `xraySettings.enabled` is false by default and the "gain stays 0" assertion
 * below inverts. Kept only for a temporary A/B (tick the F1「透视轮廓」box
 * first, then flip the gain expectation). Current probe: `probe-canopy-soft.mjs`.
 *
 * Owner's ask: 树冠不再渐隐；俯视视野中被树冠挡住的玩家和敌人模型透出高亮轮廓
 * （描整只；敌人红 / 玩家青），且前提是角色位置看得见该敌人。
 *
 *   1. the CPU canopy grid landed at boot (1024², 4 m/texel);
 *   2. canopy clear-out is OFF by default (gain stays 0 in the top-down view);
 *   3. the local player parked UNDER a crown outlines (cyan ghost, xray → 1);
 *   4. the same player parked on open ground does not;
 *   5. a mob that walks under the crown outlines (xray → 1, tint.w ships it);
 *   6. P410b: a trunk/rock/building blocking the OVERHEAD line outlines too
 *      (and no longer hides — only terrain still collapses a body);
 *   7. the same player on open ground does not outline;
 *   8. the gate switch kills every verdict;
 *   9. screenshots of the forest view.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 300 node tools/probe-canopy-xray.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-xray-profile`, {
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
    // Top-down view, pinned framing (the owner's saved fov/dist must not skew
    // the screenshots).
    const t = window.terrafront.topDown;
    t.enabled = true;
    t.dist = 20;
    t.pitchDeg = 58;
    t.fov = 58;
  });
  await page.waitForTimeout(800);

  // ------------------------------------------------------------ 1. CPU grid
  const grid = await page.evaluate(() => {
    const c = window.__tf.canopy.cpu;
    return c ? { res: c.res, len: c.data ? c.data.length : 0 } : null;
  });
  check('the canopy CPU grid landed (1024² × 4 m texels)',
    !!grid && grid.res === 1024 && grid.len === 1024 * 1024,
    grid ? `res ${grid.res} len ${grid.len}` : 'missing');

  // ------------------------------------- 2. find a crown cell and an open cell
  const spots = await page.evaluate(() => {
    const me = window.__tf.me;
    const covAt = window.__tf.canopy.coverageAt;
    const gp = window.__laas.groundProbe;
    const W = window.__tf.canopy.cpu.world;
    const n = window.__tf.canopy.cpu.res;
    const d = window.__tf.canopy.cpu.data;
    // Exhaustive: walk the grid, keep the nearest crown/open cell in range.
    // Ring sampling missed scattered forests (angular spacing grows with r).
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
  if (!spots.open) throw new Error('no open cell (coverage ≤ 0.04) within 120 m');
  console.log(`      crown cell cov ${spots.crown.cov} · open cell cov ${spots.open.cov}`);

  // ------------------------------------------ 3. canopy fade is OFF by default
  const gainUnder = await page.evaluate(() => window.__tf.canopy.gain);
  check('canopy clear-out stays OFF in the top-down view (gain 0)',
    gainUnder === 0, `gain ${gainUnder}`);

  // ----------------------------------------- 4. player under a crown → outline
  await page.evaluate((s) => window.__laas.setPose({ p: [s.crown.x, s.crown.y, s.crown.z] }), spots);
  await page.waitForTimeout(1600); // hold 0.1 s + fade 0.12 s, plus settle
  const under = await page.evaluate(() => ({
    xray: window.__tf.occ.culler.xrayOf(-1),
    cov: window.__tf.canopy.coverageAt(window.__tf.me.x, window.__tf.me.z),
  }));
  check('the player parked under a crown outlines (xray → 1)',
    under.xray >= 0.9 && under.cov >= 0.35,
    `xray ${under.xray.toFixed(2)} · cov ${under.cov}`);

  // ---------------------------------------------- 5. a mob under the crown too
  // The horde converges on the parked player, so someone walks under the same
  // crowns within seconds; poll instead of pinning a body. The verdict samples
  // the CAMERA→chest line, so the probe judges the same line (a body at a
  // forest edge outlines from crowns the line dives through, not from its own
  // texel).
  const mobXray = await page.waitForFunction(() => {
    const occ = window.__tf.occ.culler;
    const cam = window.__tf.camera.position;
    const covAt = window.__tf.canopy.coverageAt;
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      const p = occ.peek(m.id);
      if (!p || p.xray < 0.9) continue;
      let mx = 0;
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        mx = Math.max(mx, covAt(cam.x + (m.x - cam.x) * t, cam.z + (m.z - cam.z) * t));
      }
      return { id: m.id, xray: p.xray, lineCov: +mx.toFixed(2) };
    }
    return null;
  }, undefined, { timeout: 25000, polling: 400 }).then((h) => h.jsonValue()).catch(() => null);
  check('a mob under the canopy outlines as well',
    !!mobXray && mobXray.lineCov >= 0.35,
    mobXray ? `mob ${mobXray.id} xray ${mobXray.xray.toFixed(2)} · line max cov ${mobXray.lineCov}` : 'no body outlined in 25 s');

  // Screenshot the forest view with the outlines up.
  await page.evaluate(() => {
    const el = document.querySelector('#overlay,#menu,#boot');
    if (el) el.style.display = 'none';
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: `shots/xray-forest-${Date.now()}.png` });

  // --------------------- 5b. P410b: trunk/rock/building outlines instead of hiding
  // Scan the baked obstacle table for a volume whose top clears the camera→chest
  // line (predicted from the rig's fixed player→camera offset), with NO canopy
  // on that line — isolating the obstacle trigger from the leaf trigger. The
  // table carries trunks, rocks and editor props (buildings included).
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
    for (const tr of table.trunks) {
      tries.push({ x: tr.x, z: tr.z, top: tr.top, r: tr.rBound, kind: 'trunk/prop' });
    }
    for (const rk of table.rocks) {
      tries.push({ x: rk.x, z: rk.z, top: rk.cy, r: rk.rb, kind: 'rock' });
    }
    // Nearest first: fewer teleport artefacts, faster settle.
    tries.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    for (const o of tries) {
      if (o.top < 3.5 || o.r < 0.45) continue;            // must clear the line high enough
      const g = gp(o.x, o.z);
      if (g.ground < g.water - 0.5) continue;
      // Stand just past the volume on the FAR side from the camera: the rig's
      // slanted sight line then dives past its flank at ~2 m height.
      const dxo = offX;
      const dzo = offZ;
      const dl = Math.hypot(dxo, dzo) || 1;
      const px = o.x - (dxo / dl) * (o.r + 0.7);
      const pz = o.z - (dzo / dl) * (o.r + 0.7);
      const pg = gp(px, pz);
      if (pg.ground < pg.water - 0.5) continue;
      const py = pg.ground + 0.3;
      const camPx = px + offX;
      const camPy = py + offY;
      const camPz = pz + offZ;
      const d = culler.diagnoseFrom(camPx, camPy, camPz, px, py, pz);
      if (d.camObstacle && !d.canopy && !d.terrain) {
        return { x: px, y: py, z: pz, kind: o.kind, top: +o.top.toFixed(1), r: +o.r.toFixed(2) };
      }
    }
    return null;
  });
  if (!obstSpot) throw new Error('no obstacle volume clears the sight line without canopy in 300 m');
  console.log(`      obstacle spot: ${obstSpot.kind} top ${obstSpot.top} m r ${obstSpot.r} m`);
  await page.evaluate((s) => window.__laas.setPose({ p: [s.x, s.y, s.z] }), obstSpot);
  await page.waitForTimeout(1600);
  const obstSt = await page.evaluate(() => ({
    xray: window.__tf.occ.culler.xrayOf(-1),
    hide: window.__tf.occ.culler.peek(-1)?.f ?? -1,
    live: window.__tf.occ.culler.diagnose(window.__tf.me.x, window.__tf.me.y, window.__tf.me.z),
  }));
  check('an obstacle (trunk/rock/building) blocking the camera line outlines, not hides',
    obstSt.xray >= 0.9 && obstSt.hide >= 0.9 && obstSt.live.camObstacle && !obstSt.live.terrain,
    `xray ${obstSt.xray.toFixed(2)} · hide ${obstSt.hide.toFixed(2)}`
      + ` · camObst ${obstSt.live.camObstacle} · terr ${obstSt.live.terrain} · canopy ${obstSt.live.canopy}`);
  await page.screenshot({ path: `shots/xray-obstacle-${Date.now()}.png` });

  // ------------------------------------------- 6. open ground → no outline
  await page.evaluate((s) => window.__laas.setPose({ p: [s.open.x, s.open.y, s.open.z] }), spots);
  await page.waitForTimeout(1400);
  const openSt = await page.evaluate(() => ({
    xray: window.__tf.occ.culler.xrayOf(-1),
    cov: window.__tf.canopy.coverageAt(window.__tf.me.x, window.__tf.me.z),
  }));
  check('the same player on open ground does NOT outline',
    openSt.xray <= 0.05 && openSt.cov <= 0.05,
    `xray ${openSt.xray.toFixed(2)} · cov ${openSt.cov}`);

  // ------------------------------------------- 7. gate switch kills the verdict
  await page.evaluate((s) => window.__laas.setPose({ p: [s.crown.x, s.crown.y, s.crown.z] }), spots);
  await page.waitForTimeout(900);
  await page.evaluate(() => { window.__tf.occ.settings.enabled = false; });
  await page.waitForTimeout(700);
  const gated = await page.evaluate(() => window.__tf.occ.culler.xrayOf(-1));
  await page.evaluate(() => { window.__tf.occ.settings.enabled = true; });
  check('the occlusion/xray gate switch zeroes the outline',
    gated <= 0.05, `xray ${gated.toFixed(2)} with the gate off`);

  console.log(`\n${pass} passed, ${fail} failed`);
} finally {
  await ctx.close();
}
process.exit(fail === 0 ? 0 : 1);
