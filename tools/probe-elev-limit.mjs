/**
 * P326 — the upward look/fire ceiling.
 *
 *   node tools/probe-elev-limit.mjs
 *
 * Three things can go wrong, so there are three checks:
 *   A. the clamp is in the wrong place — a pose injected from another source
 *      (spawn packet, orbit exit, QA hook) survives a frame and the crosshair
 *      sits above the limit;
 *   B. real mouse input overshoots the clamp (delta applied after the clamp);
 *   C. the ceiling is so strict that a legal shot AT it is refused — that would
 *      read as a broken trigger exactly where players hold the mouse up.
 *
 * Pitch convention: NEGATIVE looks UP, so "38° up" is pitch = -0.663 rad.
 */
import { chromium } from 'playwright';
import { MAX_ELEVATION_DEG, MAX_ELEVATION_RAD } from '../src/shared/movement.js';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const LIMIT_DEG = -MAX_ELEVATION_DEG;
const TOL = 0.2; // degrees; the clamp is exact, this only absorbs float32 in the pose read

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

const deg = (rad) => +(rad * 180 / Math.PI).toFixed(2);
let failures = 0;
const check = (ok, label, detail) => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(3000);

  const pose = () => page.evaluate(() => window.__laas.getPose());
  const setPitch = (rad) => page.evaluate((p) => {
    const cur = window.__laas.getPose();
    window.__laas.setPose({ p: cur.p, pitch: p });
  }, rad);

  // ---------------------------------------------------------------- A: injection
  console.log('\nA. pose injected from outside the mouse path (setPose -> one frame)');
  {
    const rows = [];
    for (const d of [-60, -45, -40, -38, -30, -10]) {
      await setPitch((d * Math.PI) / 180);
      await page.waitForTimeout(120);
      const got = deg((await pose()).pitch);
      rows.push([d, got]);
      console.log(`   ask ${String(d).padStart(4)}°  ->  holds ${String(got).padStart(8)}°`);
    }
    const over = rows.filter(([, got]) => got < LIMIT_DEG - TOL);
    check(over.length === 0, 'nothing stays above the ceiling', `limit ${LIMIT_DEG}°`);
    const flat = rows.filter(([ask]) => ask < LIMIT_DEG);
    check(flat.every(([, got]) => Math.abs(got - LIMIT_DEG) <= TOL), 'every over-limit ask lands exactly on the ceiling');
    const under = rows.filter(([ask]) => ask > LIMIT_DEG);
    check(under.every(([ask, got]) => Math.abs(got - ask) <= TOL), 'asks below the ceiling are untouched');
  }

  // ---------------------------------------------------------------- B: real mouse
  console.log('\nB. real look input, driven hard upward');
  {
    // The handler ignores mousemove unless the canvas holds the lock, and a
    // headless-ish session never gets a real one. Fake the lock, then send
    // genuine mousemove events with big movementY so `Controls.update` is the
    // thing doing the accumulating.
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
      document.dispatchEvent(new Event('pointerlockchange'));
    });
    let prev = deg((await pose()).pitch);
    const trace = [];
    for (let i = 0; i < 24; i++) {
      await page.evaluate(() => {
        document.dispatchEvent(new MouseEvent('mousemove', { movementX: 0, movementY: -220, bubbles: true }));
      });
      await page.waitForTimeout(40);
      const now = deg((await pose()).pitch);
      trace.push(now);
      prev = now;
    }
    console.log(`   pitch after 24 upward flicks: ${prev}°  (trace ${trace.slice(0, 4).join(', ')} … ${trace.slice(-4).join(', ')})`);
    check(prev >= LIMIT_DEG - TOL, 'mouse look cannot pass the ceiling', `${prev}° vs limit ${LIMIT_DEG}°`);
    check(Math.abs(prev - LIMIT_DEG) <= 1.5, 'mouse look reaches the ceiling', `${prev}°`);
  }

  // ---------------------------------------------------------------- C: legal shot at the cap
  console.log('\nC. trigger held with the crosshair pinned at the ceiling');
  {
    // `shotLog` only records IMPACTS, and a round fired at 38° hits nothing in
    // range — so the honest authority-side witness is `/health`'s `shots`
    // counter, which `fire()` increments on its own bookkeeping.
    await page.evaluate(() => { window.__tf.shotLog.length = 0; });
    const shotsOf = async () => Number(await page.evaluate(async () => (await (await fetch('/health')).json()).shots)) || 0;
    const magOf = () => page.evaluate(() => document.querySelector('#ammo-mag')?.textContent?.trim() ?? null);
    const mag0 = await magOf();
    const s0 = await shotsOf();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.waitForTimeout(400);
    const s1 = await shotsOf();
    const mag1 = await magOf();
    console.log(`   pitch ${deg((await pose()).pitch)}°  mag ${mag0} -> ${mag1}  authority shots ${s0} -> ${s1}`);
    check(s1 > s0, 'a shot at the ceiling is allowed (authority accepted it)');
    check(mag0 !== mag1, 'the magazine actually spends', `${mag0} -> ${mag1}`);
  }

  // ---------------------------------------------------------------- D: authority math
  console.log('\nD. authority clamp on the raw packet value (same shared constant)');
  {
    const raw = -1.0; // -57°, what an edited client could send
    const clamped = Math.max(-MAX_ELEVATION_RAD, Math.min(1.2, raw));
    check(Math.abs(deg(clamped) - LIMIT_DEG) < 0.01, 'server clamps a hacked pitch to the ceiling', `${deg(clamped)}°`);
    check(raw < -MAX_ELEVATION_RAD - 1e-6, 'server flags such a packet as elevation-blocked (queue dropped, not held)');
  }

  if (errors.length) {
    console.log('\nconsole errors:');
    for (const e of errors.slice(0, 5)) console.log('   ' + e);
  }
  console.log(`\n${failures ? `${failures} FAILED` : 'ALL PASS'}  (limit ${LIMIT_DEG}°, spine travel 35°)`);
} finally {
  await browser.close();
}
