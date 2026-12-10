/**
 * P426 — ONE corpse, one clean camera, a keepable filmstrip.
 *
 * Every number the other probes print ("top", "span", "up") is an aggregate, and
 * aggregates have lied twice in this task already: a body "1.0 m tall with a
 * vertical chest" reads as standing, kneeling, or folded depending on which
 * capsules the eye picks. So this stages a single body 4 m in front of the
 * camera and screenshots it at eight marks, printing the physics readout on the
 * same row so the picture and the numbers cannot drift apart.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-corpse-view.mjs
 *   MARKS=0.3,0.8,1.4,2,3,4.5 node tools/run-probe.mjs 240 node tools/probe-corpse-view.mjs
 *   POSE_SCALE=0 node tools/run-probe.mjs 240 node tools/probe-corpse-view.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = '.shots';
const DIST = Number(process.env.DIST ?? 4.0);
const POSE_SCALE = Number(process.env.POSE_SCALE ?? 1);
const KIND = Number(process.env.KIND ?? 1);
const CLIP = Number(process.env.CLIP ?? 9);
const TAG = process.env.TAG ?? 'view';
const MARKS = (process.env.MARKS ?? '0.3,0.8,1.4,2,3,4.5,6').split(',').map(Number);
mkdirSync(SHOTS, { recursive: true });

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-corpse-view`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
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

// Straight ahead of the camera, on the terrain, one body.
const staged = await page.evaluate(({ dist, kind, ps, CLIP }) => {
  const f = window.__tf.ragdolls.field;
  f.poseScale = ps;
  const cam = window.__tf.camera;
  // `getWorldDirection` wants a THREE.Vector3 and a probe cannot import one, so
  // read the basis straight out of matrixWorld: column 3 negated is forward.
  const e = cam.matrixWorld.elements;
  const dir = { x: -e[8], y: -e[9], z: -e[10] };
  const len = Math.hypot(dir.x, dir.z) || 1;
  const x = cam.position.x + (dir.x / len) * dist;
  const z = cam.position.z + (dir.z / len) * dist;
  const y = f.terrainY(x, z);
  if (y === null) return { ok: false };
  f.spawn(90050, kind, x, y + 0.9, z,
    Math.atan2(-(dir.x / len), -(dir.z / len)), 1, CLIP);
  const c = f.corpses.find((q) => q.mobId === 90050);
  return {
    ok: true, x: +x.toFixed(1), y: +y.toFixed(1), z: +z.toFixed(1),
    clip: c?.clip, bodies: c?.bodies.length,
    camDist: +Math.hypot(cam.position.x - x, cam.position.z - z).toFixed(1),
  };
}, { dist: DIST, kind: KIND, ps: POSE_SCALE, CLIP });
console.log('[view]', JSON.stringify(staged), 'poseScale', POSE_SCALE);

const read = () => {
  const f = window.__tf.ragdolls.field;
  const c = f.corpses.find((q) => q.mobId === 90050);
  if (!c) return null;
  let top = -Infinity; let span = 0; let slp = 0;
  for (let i = 0; i < c.bodies.length; i++) {
    const a = c.bodies[i].translation();
    const g = f.terrainY(a.x, a.z);
    if (g !== null) top = Math.max(top, a.y - g);
    if (c.bodies[i].isSleeping()) slp++;
    for (let j = i + 1; j < c.bodies.length; j++) {
      const b = c.bodies[j].translation();
      span = Math.max(span, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
  }
  const q = (c.bodies[1] ?? c.bodies[0]).rotation();
  const up = Math.abs(1 - 2 * (q.x * q.x + q.z * q.z));
  return {
    age: +c.age.toFixed(2), w: +c.driveW.toFixed(3),
    top: +top.toFixed(2), span: +span.toFixed(2), up: +up.toFixed(2), slp,
    // `slept` is the field's own freeze latch, which turns every capsule
    // kinematic: a corpse whose numbers stop changing has been frozen, and that
    // is a completely different bug from one that will not fall.
    slept: c.slept, promoted: c.promoted,
    blowup: f.lastBlowup ? f.lastBlowup.speed : null,
  };
};

let prev = 0;
for (const t of MARKS) {
  await page.waitForTimeout(Math.max(0, (t - prev) * 1000));
  prev = t;
  const s = await page.evaluate(read);
  await page.screenshot({ path: `${SHOTS}/${TAG}-${String(t).replace('.', '_')}s.png` });
  console.log(`${String(t).padStart(4)}s`, JSON.stringify(s));
}

await ctx.close();
