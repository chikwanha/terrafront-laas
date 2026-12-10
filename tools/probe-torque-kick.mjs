/**
 * P426 — does a torque impulse move these bodies AT ALL?
 *
 * The drive's maths checks out on paper (inertia is 0.17 kg·m², the acceleration
 * cap allows 250 rad/s², so one substep is worth ~4 rad/s) and the position drive
 * — `applyImpulse`, same loop, same bodies — visibly works. Yet a 100° angular
 * error sits there for seconds. So the last thing to rule out is the API itself:
 * kick one capsule with a known impulse and read the angular velocity back.
 *
 *   node tools/run-probe.mjs 200 node tools/probe-torque-kick.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const RING = Number(process.env.RING ?? 4.5);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-torque-kick`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 960, height: 540 },
  args: ['--no-sandbox', '--no-first-run', '--use-angle=d3d11', '--window-position=40,40',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined, { timeout: 300000, polling: 300 });
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForFunction(() => window.__tf && window.__tf.me, undefined, { timeout: 60000, polling: 200 });
await page.waitForTimeout(1500);

// A plain ragdoll: no drive at all, so the kick is the only thing acting.
await page.evaluate((ring) => {
  window.__tf.ragdolls.field.poseScale = 0;
  window.__tf.ragdolls.demo(1, ring);
}, RING);
await page.waitForTimeout(1200);

const before = await page.evaluate(() => {
  const c = window.__tf.ragdolls.field.corpses.find((x) => x.mobId >= 0);
  const b = c.bodies[1];
  const w = b.angvel();
  return {
    mass: +b.mass().toFixed(2),
    I: (() => { const I = b.principalInertia(); return [+I.x.toFixed(3), +I.y.toFixed(3), +I.z.toFixed(3)]; })(),
    angvel: [+w.x.toFixed(2), +w.y.toFixed(2), +w.z.toFixed(2)],
    sleeping: b.isSleeping(),
    hasTorque: typeof b.applyTorqueImpulse,
    hasImpulse: typeof b.applyImpulse,
  };
});
console.log('[kick] before', JSON.stringify(before));

// 0.35 N·m·s about world X on a 0.17 kg·m² capsule should be ~2 rad/s.
const kicked = await page.evaluate(() => {
  const c = window.__tf.ragdolls.field.corpses.find((x) => x.mobId >= 0);
  c.bodies[1].applyTorqueImpulse({ x: 0.35, y: 0, z: 0 }, true);
  return true;
});
await page.waitForTimeout(250);

const after = await page.evaluate(() => {
  const c = window.__tf.ragdolls.field.corpses.find((x) => x.mobId >= 0);
  const b = c.bodies[1];
  const w = b.angvel();
  const q = b.rotation();
  return {
    angvel: [+w.x.toFixed(2), +w.y.toFixed(2), +w.z.toFixed(2)],
    q: [q.x, q.y, q.z, q.w].map((v) => +v.toFixed(3)),
    sleeping: b.isSleeping(),
    // does the body report itself as movable at all?
    bodyType: b.bodyType(),
    isEnabled: b.isEnabled?.() ?? 'n/a',
    linDamp: b.linearDamping(),
    angDamp: b.angularDamping(),
  };
});
console.log('[kick] kicked', kicked, 'after', JSON.stringify(after));

await ctx.close();
