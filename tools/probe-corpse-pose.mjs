/**
 * P426 — put corpses in front of the camera and LOOK at them.
 *
 * `probe-corpse-live` can only measure numbers; "躺不到地上" is a question about
 * pixels. This stages bodies with `__tf.ragdolls.demo()` on a ring around the
 * player, in third person, and screenshots them at 0.4 / 1.2 / 2.4 / 4 / 7 s so
 * the collapse can be watched rather than inferred.
 *
 * P426: it also prints the joint drive's weight for each body. Note that since
 * P426 the chain is KINEMATIC while the clip's collapse plays, so a body that is
 * still standing at `w < 0.1` has already been handed to the solver and is a
 * physics/clip-section problem, not a drive problem.
 *
 * `RING` matters: at the default 4.5 m the four bodies are ~1.5 m long and can
 * land on each other, and because the collapse plays kinematically they do not
 * collide while doing it — one of them can end up propped on a neighbour. Use
 * `RING=7` for the "does a corpse lie flat" question.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-corpse-pose.mjs
 *   RING=7 node tools/run-probe.mjs 240 node tools/probe-corpse-pose.mjs
 *   POSE_SCALE=0 node tools/run-probe.mjs 240 node tools/probe-corpse-pose.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = '.shots';
const RING = Number(process.env.RING ?? 4.5);
// POSE_SCALE=0 turns the joint drive off entirely, which is the only way to see
// what a PLAIN ragdoll does from the death-frame pose — the "no clip, just be
// limp" question the owner asked. Every later line of the drive's design is
// only worth keeping if it beats this baseline.
const POSE_SCALE = Number(process.env.POSE_SCALE ?? 1);
const MARKS = (process.env.MARKS ?? '0.4,1.2,2.4,4,7').split(',').map(Number);
mkdirSync(SHOTS, { recursive: true });

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-corpse-pose`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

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
  window.terrafront.topDown.enabled = false;
  document.getElementById('overlay').style.display = 'none';
});
await page.waitForTimeout(600);

const staged = await page.evaluate(({ ring, ps }) => {
  window.__tf.ragdolls.field.poseScale = ps;
  const made = window.__tf.ragdolls.demo(4, ring);
  const cam = window.__tf.camera;
  return {
    made,
    clip: window.__tf.ragdolls.field.lastDrive
      ? window.__tf.ragdolls.field.lastDrive.clip : -1,
    cam: [cam.position.x, cam.position.y, cam.position.z].map((v) => +v.toFixed(1)),
  };
}, { ring: RING, ps: POSE_SCALE });
console.log(`[pose] staged ${staged.made} bodies on a ${RING} m ring, clip ${staged.clip},`
  + ` poseScale ${POSE_SCALE}`);
console.log('[pose] cam', JSON.stringify(staged.cam));

const sample = () => {
  const field = window.__tf.ragdolls.field;
  return field.corpses.filter((c) => c.mobId >= 0).map((c) => {
    const n = c.bodies.length;
    let span = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = c.bodies[i].translation(); const b = c.bodies[j].translation();
        span = Math.max(span, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      }
    }
    // Height of the highest capsule above the terrain UNDER IT. `yMax - yMin` is
    // useless on a slope: a body lying along a dune also spans a metre.
    let top = -Infinity;
    for (const rb of c.bodies) {
      const p = rb.translation();
      const g = field.terrainY(p.x, p.z);
      if (g !== null) top = Math.max(top, p.y - g);
    }
    // What the drive is aiming at NOW, as the height of the highest capsule over
    // the spawn plane. `tgtP` freezes on the clip's last frame once the weight
    // reaches the floor, so at the later marks this reports the clip's TAIL: a
    // tail still 1.2 m up is a kneel, and no drive can lie that down.
    let tail = -Infinity;
    for (let i = 0; i < c.tgtP.length / 3; i++) {
      tail = Math.max(tail, c.tgtP[i * 3 + 1] - c.py);
    }
    // Tilt of one capsule's own axis: 1 = upright, 0 = flat. The most reliable
    // "is it lying down" number there is — `top` can be faked by a raised arm and
    // `yMax-yMin` by a slope, but a torso axis cannot.
    const chest = c.bodies[1] ?? c.bodies[0];
    let up = 1;
    if (chest) {
      const q = chest.rotation();
      up = Math.abs(1 - 2 * (q.x * q.x + q.z * q.z));
    }
    let slp = 0;
    for (const rb of c.bodies) if (rb.isSleeping()) slp++;
    return {
      kind: c.kind, age: +c.age.toFixed(1), span: +span.toFixed(2),
      top: +top.toFixed(2), w: +c.driveW.toFixed(3),
      up: +up.toFixed(2), slp,
      tail: +tail.toFixed(2),
      py: +c.py.toFixed(2),
      maxTgt: +Math.max(...Array.from(c.tgtP).filter((_, i) => i % 3 === 1)).toFixed(2),
      tgtAge: +c.tgtAge.toFixed(2),
      tgtStart: +c.tgtStart.toFixed(2),
      tgtEnd: +c.tgtEnd.toFixed(2),
      rootY: +c.root.position.y.toFixed(2),
    };
  });
};

let prev = 0;
for (const t of MARKS) {
  await page.waitForTimeout(Math.max(0, (t - prev) * 1000));
  prev = t;
  await page.screenshot({ path: `${SHOTS}/pose-${String(t).replace('.', '_')}s.png` });
  const st = await page.evaluate(sample);
  console.log(`t=${t}s`, JSON.stringify(st));
}

const qa = await page.evaluate(() => {
  const f = window.__tf.ragdolls.field;
  return { drive: f.lastDrive, fit: f.lastFit };
});
console.log('drive', JSON.stringify(qa.drive));
await ctx.close();
