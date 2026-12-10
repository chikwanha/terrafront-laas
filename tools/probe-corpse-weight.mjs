/**
 * P427 — WHERE DID THE WEIGHT GO?
 *
 * "Light, like a skin drifting onto the ground" is a KINEMATICS complaint, not
 * a pose complaint. `probe-corpse-pose` only proves the body ends up flat; this
 * probe samples every frame through the collapse and the hand-over and prints
 * the velocity curve, so three separate hypotheses can be told apart:
 *
 *   1. kinematic chase is CONSTANT SPEED (gravity never accelerates the fall);
 *   2. `promote()` drops the kinematic velocity on the floor at hand-over;
 *   3. damping / `settle()` kills all limb motion the instant it lands.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-corpse-weight.mjs
 *   SHOTS=0 node tools/run-probe.mjs 240 node tools/probe-corpse-weight.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const KIND = Number(process.env.KIND ?? 1);
const CLIP = Number(process.env.CLIP ?? 9);
const SECONDS = Number(process.env.SECONDS ?? 3.5);
const TAG = process.env.TAG ?? 'weight';
const HANDOVER = Number(process.env.HANDOVER ?? 1);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-corpse-weight`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 960, height: 540 },
  args: ['--no-sandbox', '--no-first-run', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => {
  if (m.type() === 'error') console.log('CONSOLE-ERR', m.text());
  else if (m.type() === 'warning' && m.text().includes('[ragdoll]')) console.log('WARN', m.text());
});

await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined, { timeout: 300000, polling: 300 });
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
  undefined, { timeout: 60000, polling: 200 });
await page.waitForTimeout(1200);
await page.evaluate(() => {
  window.__laas.onTimePacket = () => {};
  window.terrafront.topDown.enabled = false;
  document.getElementById('overlay').style.display = 'none';
});

// Install the sampler BEFORE the spawn so frame zero is not missed.
await page.evaluate((h) => {
  window.__w = [];
  const f = window.__tf.ragdolls.field;
  f.handover = h;
  const t0 = performance.now();
  const tick = () => {
    const c = f.corpses.find((q) => q.mobId === 90050);
    if (c) {
      let maxV = 0; let maxW = 0; let sumY = 0; let minY = Infinity;
      for (const b of c.bodies) {
        const v = b.linvel(); const w = b.angvel(); const p = b.translation();
        maxV = Math.max(maxV, Math.hypot(v.x, v.y, v.z));
        maxW = Math.max(maxW, Math.hypot(w.x, w.y, w.z));
        sumY += p.y; minY = Math.min(minY, p.y);
      }
      const rb = c.bodies[c.rootBody] ?? c.bodies[0];
      const pv = rb.linvel();
      window.__w.push({
        t: +((performance.now() - t0) / 1000).toFixed(3),
        age: +c.age.toFixed(3),
        type: rb.bodyType(),
        promoted: c.promoted, slept: c.slept,
        pv: +Math.hypot(pv.x, pv.y, pv.z).toFixed(3),
        pvy: +pv.y.toFixed(3),
        py: +rb.translation().y.toFixed(3),
        cy: +(sumY / c.bodies.length).toFixed(3),
        minY: +minY.toFixed(3),
        maxV: +maxV.toFixed(3), maxW: +maxW.toFixed(3),
      });
    }
    if (performance.now() - t0 < 10000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}, HANDOVER);

const staged = await page.evaluate(({ kind, CLIP }) => {
  const f = window.__tf.ragdolls.field;
  f.poseScale = 1;
  const cam = window.__tf.camera;
  const e = cam.matrixWorld.elements;
  const dir = { x: -e[8], z: -e[10] };
  const len = Math.hypot(dir.x, dir.z) || 1;
  const x = cam.position.x + (dir.x / len) * 5;
  const z = cam.position.z + (dir.z / len) * 5;
  const y = f.terrainY(x, z);
  if (y === null) return { ok: false };
  f.spawn(90050, kind, x, y + 0.9, z,
    Math.atan2(-(dir.x / len), -(dir.z / len)), 1, CLIP);
  const c = f.corpses.find((q) => q.mobId === 90050);
  return { ok: true, clip: c?.clip, bodies: c?.bodies.length, ty: +y.toFixed(2) };
}, { kind: KIND, CLIP });
console.log(`[weight] ${TAG}: ${JSON.stringify(staged)}`);

await page.waitForTimeout(SECONDS * 1000);
const rows = await page.evaluate(() => window.__w);
await ctx.close();

// One row per ~0.1 s, PLUS every row within 0.15 s either side of the hand-over.
const hand = rows.findIndex((r) => r.promoted);
const keep = new Set();
for (let i = 0; i < rows.length; i++) {
  const t = rows[i].t;
  if (Math.abs(t - Math.round(t * 10) / 10) < 0.03) keep.add(i);
  if (hand >= 0 && Math.abs(i - hand) <= 9) keep.add(i);
}
console.log('  t   age  type  P  S |  py   cy   minY |   pv   pvy  maxV  maxW');
for (const i of [...keep].sort((a, b) => a - b)) {
  const r = rows[i];
  if (r.t > SECONDS) break;
  console.log(`${String(r.t).padStart(5)} ${String(r.age).padStart(5)} `
    + `${String(r.type).padStart(4)} ${r.promoted ? 'D' : 'K'} ${r.slept ? 'S' : '-'} | `
    + `${String(r.py).padStart(5)} ${String(r.cy).padStart(5)} ${String(r.minY).padStart(5)} | `
    + `${String(r.pv).padStart(5)} ${String(r.pvy).padStart(5)} `
    + `${String(r.maxV).padStart(5)} ${String(r.maxW).padStart(5)}${i === hand ? '  <== HAND-OVER' : ''}`);
}
if (hand < 0) console.log('!! never promoted');
