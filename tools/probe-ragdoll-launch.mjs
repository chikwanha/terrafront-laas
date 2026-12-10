/**
 * P428 DIAGNOSTIC — can a fully-Dynamic corpse topple if it is briefly AIRBORNE?
 *
 * P426 established that a standing corpse promoted straight to Dynamic stays a
 * tripod (feet pinned by 1.2 friction). The reference repo (mattvb91) works only
 * because its bodies are spawned at y=10 and FREE-FALL — on landing nothing is
 * planted, so the chain tumbles.
 *
 * This probe does NOT change product code. It spawns one corpse, promotes the
 * whole chain to Dynamic immediately (what the reference does from birth), gives
 * every capsule one shared launch velocity, and samples the fall. If a launch
 * can produce "downward acceleration + flat landing" without a kinematic carry,
 * that is the mechanism a real architecture alignment would use.
 *
 *   node tools/run-probe.mjs 200 node tools/probe-ragdoll-launch.mjs
 *   VX=5 VY=3 node tools/run-probe.mjs 200 node tools/probe-ragdoll-launch.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const VX = Number(process.env.VX ?? 4);
const VY = Number(process.env.VY ?? 2.5);
const SPIN = Number(process.env.SPIN ?? 0);
// IMPULSE>0: instead of a shared launch velocity, shove the chest sideways at
// birth (what the reference's mouse drag does: applyImpulse on one body).
const IMPULSE = Number(process.env.IMPULSE ?? 0);
// DROP>0: spawn the whole chain DROP metres above the terrain and let it free-
// fall exactly like the reference repo (which spawns at y=10).
const DROP = Number(process.env.DROP ?? 0);
const KIND = Number(process.env.KIND ?? 1);
const CLIP = Number(process.env.CLIP ?? 9);
const SECONDS = Number(process.env.SECONDS ?? 4);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-rag-launch`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 640, height: 360 },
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

await page.evaluate((seconds) => {
  window.__L = [];
  const t0 = performance.now();
  const tick = () => {
    const f = window.__tf.ragdolls.field;
    const c = f.corpses.find((q) => q.mobId === 90060);
    if (c && c.bodies.length) {
      const n = c.bodies.length;
      let maxV = 0; let maxW = 0; let minY = Infinity; let maxY = -Infinity; let sumY = 0;
      for (const b of c.bodies) {
        const v = b.linvel(); const w = b.angvel(); const p = b.translation();
        maxV = Math.max(maxV, Math.hypot(v.x, v.y, v.z));
        maxW = Math.max(maxW, Math.hypot(w.x, w.y, w.z));
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); sumY += p.y;
      }
      let span = 0;
      for (let i = 0; i < n; i++) {
        const a = c.bodies[i].translation();
        for (let j = i + 1; j < n; j++) {
          const b = c.bodies[j].translation();
          span = Math.max(span, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
        }
      }
      const chest = c.bodies[1] ?? c.bodies[0];
      const q = chest.rotation();
      const up = Math.abs(1 - 2 * (q.x * q.x + q.z * q.z));
      let above = -Infinity;
      for (const b of c.bodies) {
        const p = b.translation();
        above = Math.max(above, p.y - f.terrainY(p.x, p.z));
      }
      const rb = c.bodies[c.rootBody] ?? c.bodies[0];
      const pv = rb.linvel();
      window.__L.push({
        t: +((performance.now() - t0) / 1000).toFixed(2),
        age: +c.age.toFixed(2), promoted: c.promoted,
        up: +up.toFixed(2), span: +span.toFixed(2),
        above: +above.toFixed(2), cy: +(sumY / n).toFixed(2),
        pvy: +pv.y.toFixed(2), maxV: +maxV.toFixed(2), maxW: +maxW.toFixed(2),
      });
    }
    if (performance.now() - t0 < (seconds + 1) * 1000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}, SECONDS);

const staged = await page.evaluate(({ kind, clip, vx, vy, spin, impulse, drop }) => {
  const f = window.__tf.ragdolls.field;
  const cam = window.__tf.camera;
  const e = cam.matrixWorld.elements;
  const dir = { x: -e[8], z: -e[10] };
  const len = Math.hypot(dir.x, dir.z) || 1;
  const x = cam.position.x + (dir.x / len) * 6;
  const z = cam.position.z + (dir.z / len) * 6;
  const y = f.terrainY(x, z);
  f.spawn(90060, kind, x, y + 0.9 + drop, z,
    Math.atan2(-(dir.x / len), -(dir.z / len)), 1, clip);
  const c = f.corpses.find((q) => q.mobId === 90060);
  if (!c || !c.bodies.length) return { ok: false };
  // Promote the WHOLE chain to Dynamic right away — the reference's from-birth
  // state — then give every capsule the same launch velocity so the joints are
  // never asked to hold two motions.
  f.promote(c);
  if (drop > 0) {
    // Nothing else: pure free-fall, exactly the reference's mechanism.
  } else if (impulse > 0) {
    const chest = c.bodies[1] ?? c.bodies[0];
    // Hit HIGH on the chest so the impulse produces a toppling moment about
    // the feet, not a translation of the whole tripod. Add a little lift so the
    // planted feet break contact for a frame.
    const p = chest.translation();
    chest.applyImpulseAtPoint(
      { x: (dir.x / len) * impulse, y: impulse * 0.25, z: (dir.z / len) * impulse },
      { x: p.x, y: p.y + 0.45, z: p.z }, true);
  } else {
    for (const b of c.bodies) {
      b.setLinvel({ x: (dir.x / len) * vx, y: vy, z: (dir.z / len) * vx }, true);
      if (spin) b.setAngvel({ x: spin, y: 0, z: 0 }, true);
    }
  }
  return { ok: true, bodies: c.bodies.length, ty: +y.toFixed(2), vx, vy, spin, impulse, drop };
}, { kind: KIND, clip: CLIP, vx: VX, vy: VY, spin: SPIN, impulse: IMPULSE, drop: DROP });
console.log('[launch]', JSON.stringify(staged));

await page.waitForTimeout(SECONDS * 1000);
const rows = await page.evaluate(() => window.__L);
await ctx.close();

console.log('    t   age  P |   up  span  above  pvy  maxV  maxW');
const keep = new Set();
for (let i = 0; i < rows.length; i++) {
  if (Math.abs(rows[i].t - Math.round(rows[i].t * 5) / 5) < 0.012) keep.add(i);
}
for (const i of [...keep].sort((a, b) => a - b)) {
  const r = rows[i];
  console.log(`${String(r.t).padStart(5)} ${String(r.age).padStart(5)} ${r.promoted ? 'D' : 'K'} | `
    + `${String(r.up).padStart(5)} ${String(r.span).padStart(5)} ${String(r.above).padStart(5)} `
    + `${String(r.pvy).padStart(5)} ${String(r.maxV).padStart(5)} ${String(r.maxW).padStart(5)}`);
}
const last = rows.filter((r) => r.age > 2.5).pop();
console.log('[result]', last ? JSON.stringify(last) : 'none',
  last ? `(toppled=${last.up < 0.4 && last.span > 1.0})` : '');
