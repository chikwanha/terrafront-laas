/**
 * P426 — trace ONE corpse's joint drive, 20 samples over the first 2.5 s.
 *
 * `probe-corpse-pose` answers "is it lying down yet"; when the answer is "no"
 * there are only two possible causes and they look identical from outside:
 *
 *   a) the drive is asking for the wrong thing  → `err` (angle to target) is
 *      small, the body agrees with the target, and the target is what is upright;
 *   b) the drive is asking for the right thing and nothing happens → `err` stays
 *      large while `spin` (the solver's own angular speed) stays at zero.
 *
 * So each row prints, for the CHEST capsule only (the one that decides whether a
 * body reads as standing):
 *   err   degrees between the capsule's world rotation and the drive's target
 *   spin  |angvel| of the capsule, rad/s
 *   w     the drive weight actually used this frame
 *   up    |cos| of the capsule axis tilt (1 = upright)
 *   slp   how many of the 18 bodies Rapier has asleep
 *   q     the capsule's own quaternion, and `tq` its target's — printed raw so a
 *         frame/axis bug in `poseCapsules` is visible instead of inferred.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-drive-trace.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const RING = Number(process.env.RING ?? 4.5);
const N = Number(process.env.N ?? 20);
const EVERY = Number(process.env.EVERY ?? 130);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-drive-trace`, {
  // HEADED, like the pose probe: this build is WebGPU-only and swiftshader does
  // not hand out an adapter here ("LAAS FATAL WebGPU unavailable"), so a
  // headless run dies before it stages anything.
  headless: false,
  executablePath: CHROME,
  viewport: { width: 960, height: 540 },
  args: ['--no-sandbox', '--no-first-run', '--use-angle=d3d11',
    '--window-position=40,40', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined, { timeout: 300000, polling: 300 });
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
  undefined, { timeout: 60000, polling: 200 });
await page.waitForTimeout(1500);

await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  const d = window.__laasDbg?.dayNight;
  if (d) { d.speed = 0; d.dayOfYear = 207; }
  await window.__laas.setTimeOfDay?.(11.5);
  window.terrafront.topDown.enabled = false;
  document.getElementById('overlay').style.display = 'none';
});
await page.waitForTimeout(400);

const info = await page.evaluate((ring) => {
  const made = window.__tf.ragdolls.demo(1, ring);
  const f = window.__tf.ragdolls.field;
  const c = f.corpses.find((x) => x.mobId >= 0);
  return {
    made,
    kind: c?.kind, clip: c?.clip, bodies: c?.bodies.length,
    root: c?.rootBody,
    // the target the field resolved for this clip
    floor: c ? f.clipProfile(c.kind, c.clip).map((p) => [+p.t.toFixed(2), +p.top.toFixed(2)])
      : [],
  };
}, RING);
console.log(`[trace] staged ${info.made} kind ${info.kind} clip ${info.clip}, ${info.bodies} bodies, root=${info.root}`);
console.log('[trace] profile', JSON.stringify(info.floor));

// Mass properties of the chain. If `principalInertia` came back as zeros the
// drive's `tau = I * alpha` would be exactly zero and the chain would get NO
// angular torque while the (mass-based) position drive kept working — which is
// precisely the split this probe is chasing.
const props = await page.evaluate(() => {
  const f = window.__tf.ragdolls.field;
  const c = f.corpses.find((x) => x.mobId >= 0);
  if (!c) return null;
  return c.bodies.map((b, i) => {
    const I = b.principalInertia();
    return { i, m: +b.mass().toFixed(2), I: [+I.x.toFixed(4), +I.y.toFixed(4), +I.z.toFixed(4)] };
  });
});
console.log('[trace] mass/inertia', JSON.stringify(props));

const sample = () => {
  const f = window.__tf.ragdolls.field;
  const c = f.corpses.find((x) => x.mobId >= 0);
  if (!c) return null;
  let slp = 0;
  for (const b of c.bodies) if (b.isSleeping()) slp++;
  // The chest: the capsule the whole "is it standing" question hangs on.
  const i = Math.min(1, c.bodies.length - 1);
  const b = c.bodies[i];
  const q = b.rotation();
  const tq = c.tgtQ;
  const t = { x: tq[i * 4], y: tq[i * 4 + 1], z: tq[i * 4 + 2], w: tq[i * 4 + 3] };
  // AXIS error, not quaternion error: a capsule's twist carries no information
  // (see `axisError`), and including it made this number read 110° on a body
  // whose tilt was in fact fine.
  const axOf = (p) => [2 * (p.x * p.y - p.w * p.z),
    1 - 2 * (p.x * p.x + p.z * p.z),
    2 * (p.y * p.z + p.w * p.x)];
  const ca = axOf(q); const ta = axOf(t);
  const cos = Math.max(-1, Math.min(1, ca[0] * ta[0] + ca[1] * ta[1] + ca[2] * ta[2]));
  const err = (Math.acos(cos) * 180) / Math.PI;
  const av = b.angvel();
  let top = -Infinity;
  for (const rb of c.bodies) {
    const p = rb.translation();
    const g = f.terrainY(p.x, p.z);
    if (g !== null) top = Math.max(top, p.y - g);
  }
  // The PELVIS: the one body with a position drive. If the clip's pelvis walks a
  // metre forward and a metre down and this one does not follow, the chain has
  // nothing to carry it over the feet and will sink into a kneel instead.
  const rb0 = c.bodies[c.rootBody];
  const p0 = rb0.translation();
  const q0 = rb0.rotation();
  const a0 = axOf(q0);
  const t0 = [tq[c.rootBody * 4], tq[c.rootBody * 4 + 1], tq[c.rootBody * 4 + 2], tq[c.rootBody * 4 + 3]];
  const ta0 = axOf({ x: t0[0], y: t0[1], z: t0[2], w: t0[3] });
  return {
    age: +c.age.toFixed(2), w: +c.driveW.toFixed(3),
    tgtAge: +c.tgtAge.toFixed(2),
    err: +err.toFixed(0),
    spin: +Math.hypot(av.x, av.y, av.z).toFixed(2),
    up: +Math.abs(1 - 2 * (q.x * q.x + q.z * q.z)).toFixed(2),
    top: +top.toFixed(2), slp,
    q: [q.x, q.y, q.z, q.w].map((v) => +v.toFixed(2)),
    tq: [t.x, t.y, t.z, t.w].map((v) => +v.toFixed(2)),
    // pelvis: where it is, where the clip wants it, and its own axis error
    p0: [+p0.x.toFixed(2), +p0.y.toFixed(2), +p0.z.toFixed(2)],
    t0: [+c.tgtP[c.rootBody * 3].toFixed(2), +c.tgtP[c.rootBody * 3 + 1].toFixed(2),
      +c.tgtP[c.rootBody * 3 + 2].toFixed(2)],
    p0err: +Math.hypot(c.tgtP[c.rootBody * 3] - p0.x, c.tgtP[c.rootBody * 3 + 1] - p0.y,
      c.tgtP[c.rootBody * 3 + 2] - p0.z).toFixed(2),
    a0up: +a0[1].toFixed(2), ta0up: +ta0[1].toFixed(2),
  };
};

for (let k = 0; k < N; k++) {
  await page.waitForTimeout(EVERY);
  const s = await page.evaluate(sample);
  if (!s) { console.log('[trace] no corpse'); break; }
  console.log(`t=${String(s.age).padStart(5)}s w=${String(s.w).padEnd(5)} tA=${String(s.tgtAge).padEnd(5)}`
    + ` err=${String(s.err).padStart(3)}° spin=${String(s.spin).padEnd(6)} up=${String(s.up).padEnd(4)}`
    + ` top=${String(s.top).padEnd(5)} slp=${s.slp}`
    + `  pelvis ${JSON.stringify(s.p0)}→${JSON.stringify(s.t0)} (${s.p0err} m)`
    + ` axisUp ${s.a0up}→${s.ta0up}`);
}

await ctx.close();
