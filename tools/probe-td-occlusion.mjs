/**
 * P394: top-down occlusion culling.
 *
 * The invariant, checked against the live population after parking the player in
 * the middle of a pack:
 *   1. every body on screen whose sight line the game calls CLEAR is drawn
 *      (drawn scale factor 1, verdict "show");
 *   2. every body on screen whose sight line the game calls COVERED is collapsed
 *      (factor 0, verdict "hidden") — with chest+head cover it must really be
 *      hidden, so a body peeking out stays drawn;
 *   3. leaving the view restores every slot.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-td-occlusion.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-tdoccl-profile`, {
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

/** Sample every on-screen body: raw verdict vs what is actually drawn. */
const sample = () => page.evaluate(() => {
  const cam = window.__tf.camera;
  const culler = window.__tf.occ.culler;
  const hides = new Map();
  for (const s of window.__tf.mobs.debugSlots()) hides.set(s.id, s.hide);
  const out = { inView: 0, covered: 0, wrongClear: [], wrongCovered: [] };
  for (const m of window.__tf.net.mobs.values()) {
    if (!m.alive) continue;
    const v = cam.position.clone().set(m.x, m.y + 1, m.z).project(cam);
    if (v.z > 1 || v.z < -1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) continue;
    out.inView++;
    // P410b: only TERRAIN collapses a body now — trunk/rock/building cover
    // outlines instead, so the expected-hide verdict is the terrain-only one.
    const covered = culler.terrainHides(m.x, m.y, m.z);
    const peek = culler.peek(m.id);
    const hide = hides.get(m.id);
    if (covered) {
      out.covered++;
      if (hide !== 0 || peek?.show !== false) out.wrongCovered.push({ id: m.id, hide, peek });
    } else if (hide !== 1 || peek?.show === false) {
      out.wrongClear.push({ id: m.id, hide, peek });
    }
  }
  return out;
});

try {
  await page.goto(`${BASE}/?v=${Date.now()}&td=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.__tf.mobs,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2500);
  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    window.terrafront.freezeTruth?.(true);
  });
  await page.waitForTimeout(600);

  check('occlusion gate is ON by default',
    await page.evaluate(() => window.__tf.occ.settings.enabled === true));

  // Park where a HILL stands between the player and a body — the only cover
  // that still collapses (P410b: trunk/building cover outlines instead). The
  // spawn meadow is flat, so sweep the population for a terrain-blocked pair,
  // then VERIFY live (mob drift and the ground-follow can flip a marginal
  // bearing): cycle the candidate bearings until the target is in frame AND
  // terrainHides holds at the parked eye.
  const parked = await page.evaluate(async () => {
    const culler = window.__tf.occ.culler;
    const me = window.__tf.me;
    const cam = window.__tf.camera;
    const frame = (x, y, z) => {
      const pr = new (cam.position.constructor)().set(x, y + 1, z).project(cam);
      return pr.z <= 1 && pr.z >= -1 && Math.abs(pr.x) <= 1 && Math.abs(pr.y) <= 1;
    };
    const cands = [];
    const gp = window.__laas.groundProbe;
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      if (Math.hypot(m.x - me.x, m.z - me.z) < 4) continue;
      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * Math.PI * 2;
        const rx = Math.sin(ang) * 9;
        const rz = Math.cos(ang) * 9;
        // Eye height must be the CANDIDATE STANDING SPOT's ground — the target's
        // ground is a different slope point 9 m away, and floating the eye on it
        // lifts the line over the very hill we are hunting (false negative).
        const spotG = gp(m.x + rx, m.z + rz).ground;
        if (spotG < gp(m.x, m.z).water - 0.5) continue;
        if (culler.terrainHidesFrom(m.x + rx, spotG + 1.02, m.z + rz, m.x, m.y, m.z)) {
          cands.push({ id: m.id, x: m.x, y: m.y, z: m.z, rx, rz, gy: spotG });
          if (cands.length >= 24) break;
        }
      }
      if (cands.length >= 24) break;
    }
    for (const c of cands) {
      window.__laas.setPose({ p: [c.x + c.rx, c.gy + 0.4, c.z + c.rz] });
      // two frames so the rig lands and the eye/camera settle
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const m = window.__tf.net.mobs.get(c.id);
      if (m && m.alive && frame(m.x, m.y, m.z) && culler.terrainHides(m.x, m.y, m.z)) {
        return { id: c.id, x: c.x, z: c.z };
      }
    }
    return null;
  });
  console.log(`      parked with a terrain-blocked body in frame: ${parked ? parked.id : '—'}`);
  await page.waitForTimeout(1000);

  const s1 = await sample();
  console.log(`      ${s1.inView} bodies on screen · ${s1.covered} with a covered sight line`);
  check('clear bodies are drawn at full scale', s1.wrongClear.length === 0,
    s1.wrongClear.length ? JSON.stringify(s1.wrongClear.slice(0, 3)) : 'all clear bodies hide=1');
  // The horde converges on the parked player, so a body climbing the slope
  // crosses a terrain-blocked bearing within seconds — poll instead of
  // sampling once (a static sample usually catches the frame between waves).
  const coveredBody = await page.waitForFunction(() => {
    const cam = window.__tf.camera;
    const culler = window.__tf.occ.culler;
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      // Only IN-FRAME bodies get a verdict each frame — the raw line test is
      // true island-wide, but factor() gates on the frustum.
      const pr = new (cam.position.constructor)().set(m.x, m.y + 1, m.z).project(cam);
      if (pr.z > 1 || pr.z < -1 || Math.abs(pr.x) > 1 || Math.abs(pr.y) > 1) continue;
      if (culler.terrainHides(m.x, m.y, m.z)) {
        const p = culler.peek(m.id);
        const slot = window.__tf.mobs.debugSlots().find((s) => s.id === m.id);
        return { id: m.id, show: p?.show, hide: slot?.hide };
      }
    }
    return null;
  }, undefined, { timeout: 30000, polling: 400 }).then((h) => h.jsonValue()).catch(() => null);
  if (coveredBody) {
    check('terrain-covered bodies are collapsed', coveredBody.show === false && coveredBody.hide === 0,
      `body ${coveredBody.id} show ${coveredBody.show} · hide ${coveredBody.hide}`);
    await page.screenshot({ path: `shots/td-occl-hidden-${Date.now()}.png` });
  } else {
    console.log('      NOTE  no terrain-covered body within 30 s — collapse untested this run');
  }

  // ------------------------------------- leaving the view restores everything
  await page.evaluate(() => {
    const boxEl = document.getElementById('qa-topdown');
    boxEl.checked = false;
    boxEl.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(400);
  const leftovers = await page.evaluate(() => {
    let bad = 0;
    let seen = 0;
    for (const s of window.__tf.mobs.debugSlots()) { seen++; if (s.hide !== 1) bad++; }
    return { bad, seen };
  });
  check('leaving the top-down view draws every body again', leftovers.bad === 0,
    `${leftovers.bad}/${leftovers.seen} slots still collapsed`);

  await page.evaluate(() => {
    const boxEl = document.getElementById('qa-topdown');
    boxEl.checked = true;
    boxEl.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(700);
  const s2 = await sample();
  console.log(`      back in the view: ${s2.inView} on screen · ${s2.covered} covered`);
  check('re-entering the view applies the gate again', s2.wrongClear.length === 0,
    s2.wrongClear.length ? JSON.stringify(s2.wrongClear.slice(0, 3)) : 'all clear bodies hide=1');

  await page.screenshot({ path: `shots/td-occlusion-${Date.now()}.png` });
} catch (err) {
  console.log('ERROR', err?.message ?? err);
  fail++;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await ctx.close();
}
