/**
 * probe-veg-pop — does a fast look-away/look-back drop vegetation groups?
 *
 * The background: Forests readStats() (P265) reads the cull group counters
 * every 20 frames and sets `mesh.visible = false` for any group that came
 * back with zero instances. Nothing but that path ever touches `visible`, so
 * counting hidden veg meshes per frame tells us whether a group got dropped
 * and how long it takes to come back.
 *
 * Sequence: settle → flick 120° away (3 frames) → hold 12 frames → flick back
 * → hold 60 frames, sampling hidden-mesh count every animation frame.
 *
 * Usage: node tools/probe-veg-pop.mjs [label]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const LABEL = process.argv[2] ?? 'run';
const FLICK_DEG = Number(process.env.FLICK ?? 120);
const HOLD = Number(process.env.HOLD ?? 12);
const TAIL = Number(process.env.TAIL ?? 60);
/** idle frames before the flick — hide needs HIDE_STREAK readbacks (~1 s), so
 *  a short settle would measure "nothing was hidden yet", not "the flick". */
const SETTLE = Number(process.env.SETTLE ?? 240);

// reuse the probe profile every other tool here uses — a fresh profile costs a
// 40 s first-run and has wedged on us before ("Target page has been closed")
const profile = `${process.env.TEMP}/tf-twilight-profile`;
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: [
    '--no-sandbox',
    '--no-first-run',
    '--window-position=40,40',
    '--use-angle=d3d11',
  ],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));

await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined,
  { timeout: 240000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));

// pin the clock and the pose: the server owns position and would drag us back
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  window.terrafront?.freezeTruth?.(true);
  const d = window.__laasDbg.dayNight;
  d.speed = 0;
  d.dayOfYear = 207;
  await window.__laas.setTimeOfDay(15.2);
  await window.__laas.settle?.(40);
});

const base = await page.evaluate(() => window.__laas.getPose());
console.log('base pose', JSON.stringify(base.p.map((v) => +v.toFixed(1))), 'yaw', +base.yaw.toFixed(3));

// Start the per-frame sampler. It walks the scene once per frame and counts
// vegetation meshes that the zero-count path has switched off, separately for
// the extras/stones band by mesh index range (Forests adds group children in
// draw order; index >= 82 draws are the extras/stones draws in the group list,
// but the scene order also holds prepass twins — so we report the totals and
// the per-mesh mask for the ones that flip).
await page.evaluate(() => {
  const g = window.__laasDbg.engine.scene;
  // Forests.group is the Group child whose direct children are all Meshes plus
  // one nested prepass Group; the prepass twins are switched off at build time
  // when ?prepass is absent, so they must not be counted here.
  const cands = g.children.filter((c) => c.isGroup);
  const diag = cands.map((c) => ({
    kids: c.children.length,
    meshes: c.children.filter((o) => o.isMesh).length,
    vis: c.children.filter((o) => o.isMesh && o.visible).length,
    groups: c.children.filter((o) => o.isGroup).length,
  }));
  window.__groupDiag = diag;
  let best = null;
  let score = -1;
  for (const c of cands) {
    const m = c.children.filter((o) => o.isMesh);
    const v = m.filter((o) => o.visible).length;
    if (v > score) {
      score = v;
      best = c;
    }
  }
  window.__vegRoot = best;
  window.__samples = [];
  const cam = window.__laasDbg.engine.camera;
  const dirTmp = cam.position.clone();
  const dirPrev = cam.position.clone();
  let hasPrev = false;
  const loop = () => {
    const meshes = best ? best.children.filter((o) => o.isMesh) : [];
    let hidden = 0;
    const hiddenIdx = [];
    const hiddenGroups = [];
    for (let i = 0; i < meshes.length; i++) {
      if (!meshes[i].visible) {
        hidden++;
        if (hiddenIdx.length < 12) hiddenIdx.push(i);
        const vg = meshes[i].userData?.vegGroup;
        if (typeof vg === 'number' && !hiddenGroups.includes(vg)) hiddenGroups.push(vg);
      }
    }
    // view-direction change this frame — the quantity motionGuard acts on.
    // Sampling the camera (not controls.yaw) is deliberate: it also catches
    // bob/sway that never touches the input yaw.
    cam.getWorldDirection(dirTmp);
    let dDeg = 0;
    if (hasPrev) {
      const c = Math.min(1, Math.max(-1, dirTmp.dot(dirPrev)));
      dDeg = (Math.acos(c) * 180) / Math.PI;
    }
    dirPrev.copy(dirTmp);
    hasPrev = true;
    window.__samples.push({
      t: performance.now(),
      yaw: +window.__laas.getPose().yaw.toFixed(3),
      n: meshes.length,
      hidden,
      hiddenIdx,
      hiddenGroups,
      dDeg: +dDeg.toFixed(3),
    });
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});

const setYaw = (yaw) => page.evaluate((y) => {
  const p = window.__laas.getPose();
  window.__laas.setPose({ p: p.p, yaw: y, pitch: p.pitch });
  return +window.__laas.getPose().yaw.toFixed(3);
}, yaw);

const frames = (n) => page.evaluate((k) => new Promise((r) => {
  let i = 0;
  const step = () => (++i >= k ? r(true) : requestAnimationFrame(step));
  requestAnimationFrame(step);
}), n);

await frames(SETTLE);
await page.evaluate(() => { window.__mark = window.__samples.length; });

const away = base.yaw + (FLICK_DEG * Math.PI) / 180;
const gotAway = await setYaw(away);
await frames(3);
await page.evaluate(() => { window.__markAway = window.__samples.length; });
await frames(HOLD);
const gotBack = await setYaw(base.yaw);
await page.evaluate(() => { window.__markBack = window.__samples.length; });
await frames(TAIL);
console.log(`setYaw -> away ${gotAway} (wanted ${+away.toFixed(3)}), back ${gotBack} (wanted ${+base.yaw.toFixed(3)})`);

const out = await page.evaluate(() => ({
  n: window.__vegRoot ? window.__vegRoot.children.filter((o) => o.isMesh).length : 0,
  diag: window.__groupDiag,
  mark: window.__mark,
  markAway: window.__markAway,
  markBack: window.__markBack,
  samples: window.__samples,
}));
console.log('group candidates (kids/meshes/visible/nestedGroups):');
for (const d of out.diag) console.log('  ', JSON.stringify(d));

const fmt = (s) => `yaw ${String(s.yaw).padStart(7)}  hidden ${String(s.hidden).padStart(4)}/${s.n}`;
const seg = (a, b, name) => {
  const sl = out.samples.slice(a, b);
  const max = Math.max(...sl.map((s) => s.hidden));
  const last = sl[sl.length - 1];
  console.log(`${name.padEnd(10)} frames ${sl.length}  maxHidden ${max}  lastHidden ${last?.hidden ?? '-'}`);
};
console.log(`\nveg meshes: ${out.n}  total samples ${out.samples.length}`);
seg(0, out.mark, 'idle');
seg(out.mark, out.markAway, 'flick');
seg(out.markAway, out.markBack, 'away');
seg(out.markBack, out.samples.length, 'back');

// Where does 'back' return to the pre-flick level, and how long does that take?
const before = out.samples[out.mark - 1]?.hidden ?? 0;
const backSeq = out.samples.slice(out.markBack);
let recoverAt = -1;
for (let i = 0; i < backSeq.length; i++) {
  if (backSeq[i].hidden <= before) {
    recoverAt = i;
    break;
  }
}
const fps = backSeq.length > 2
  ? (backSeq.length - 1) / ((backSeq[backSeq.length - 1].t - backSeq[0].t) / 1000)
  : 0;
console.log(`pre-flick hidden ${before}`);
console.log(
  recoverAt < 0
    ? `NOT recovered within ${backSeq.length} frames`
    : `recovered after ${recoverAt} frames (~${(recoverAt / Math.max(fps, 1) * 1000).toFixed(0)} ms at ${fps.toFixed(0)} fps)`,
);
console.log('\nfirst 40 frames after look-back:');
for (let i = 0; i < Math.min(40, backSeq.length); i++) {
  console.log(`  +${String(i).padStart(2)}  ${fmt(backSeq[i])}  ${backSeq[i].hiddenIdx.join(',')}`);
}

// Which band does the hide actually touch? 82..135 are the extras/stones
// draws (boulders, slabs, StoneL/M/S), 0..47 trees, 48..53 impostors,
// 54..81 understory, 146+ hero — the extras band is the one the user sees
// pop when a flick used to drop it.
const tail = out.samples[out.mark - 1] ?? backSeq[backSeq.length - 1];
const groups = tail?.hiddenGroups ?? [];
const band = (g) =>
  g >= 146 ? 'hero' : g >= 82 && g < 136 ? 'extras/stones'
  : g >= 54 && g < 82 ? 'under' : g >= 48 ? 'impostor' : 'trees';
const per = {};
for (const g of groups) per[band(g)] = (per[band(g)] ?? 0) + 1;
console.log(`\nhidden groups after settling: ${groups.length}`);
console.log('  bands:', JSON.stringify(per));
console.log('  ids:', groups.slice(0, 40).join(','));

// How still is "still"? The motion guard only has to fire on real input, so
// report the idle frame-to-frame view change the threshold has to clear.
const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
};
const idleD = out.samples.slice(1, out.mark).map((s) => s.dDeg);
const over = (th) => idleD.filter((d) => d > th).length;
console.log(
  `\nidle view change/frame: p50 ${pct(idleD, 0.5).toFixed(3)}°  p95 ${pct(idleD, 0.95).toFixed(3)}°  max ${Math.max(...idleD).toFixed(3)}°`,
);
for (const th of [0.15, 0.25, 0.4, 0.8, 1.2]) {
  console.log(`  frames above ${th}°: ${over(th)} / ${idleD.length}`);
}

await ctx.close();
