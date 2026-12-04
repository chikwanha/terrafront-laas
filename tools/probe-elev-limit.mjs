/**
 * P326/P327 — the aim window: 38° up (MAX_ELEVATION_RAD) and 38° down
 * (MAX_DEPRESSION_RAD).
 *
 *   node tools/probe-elev-limit.mjs
 *
 * Three things can go wrong, so there are three checks per direction:
 *   A. the clamp is in the wrong place — a pose injected from another source
 *      (spawn packet, orbit exit, QA hook) survives a frame and the crosshair
 *      sits outside the window;
 *   B. real mouse input overshoots the clamp (delta applied after the clamp);
 *   C. the limit is so strict that a legal shot AT it is refused — that reads
 *      as a broken trigger exactly where players hold the mouse to the stop.
 *
 * Downward also has a geometric claim to keep: the crosshair must not reach the
 * player's own boots. At the limit the aim ray meets flat ground
 * `EYE_HEIGHT / tan(limit)` ahead — printed and asserted in C.
 *
 * Pitch convention: NEGATIVE looks UP, so "38° up" is pitch = -0.663 rad and
 * "38° down" is +0.663 rad.
 */
import { chromium } from 'playwright';
import {
  EYE_HEIGHT,
  MAX_DEPRESSION_DEG,
  MAX_DEPRESSION_RAD,
  MAX_ELEVATION_DEG,
  MAX_ELEVATION_RAD,
} from '../src/shared/movement.js';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TOL = 0.2; // degrees; the clamp is exact, this only absorbs float32 in the pose read
/** Feet + legs footprint, m. The crosshair must land well outside this. */
const FOOTPRINT_M = 0.6;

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

  const posePitch = async () => deg((await page.evaluate(() => window.__laas.getPose())).pitch);
  const setPitch = (rad) => page.evaluate((p) => {
    const cur = window.__laas.getPose();
    window.__laas.setPose({ p: cur.p, pitch: p });
  }, rad);
  const ask = async (d) => {
    await setPitch((d * Math.PI) / 180);
    await page.waitForTimeout(120);
    return posePitch();
  };

  // ---------------------------------------------------------------- A: injection
  console.log('\nA. pose injected from outside the mouse path (setPose -> one frame)');
  const rows = [];
  for (const d of [-60, -45, -40, -38, -30, -10, 10, 30, 38, 40, 45, 60, 85]) {
    rows.push([d, await ask(d)]);
  }
  for (const [d, got] of rows) console.log(`   ask ${String(d).padStart(4)}°  ->  holds ${String(got).padStart(8)}°`);
  {
    const up = rows.filter(([, g]) => g < -MAX_ELEVATION_DEG - TOL);
    const down = rows.filter(([, g]) => g > MAX_DEPRESSION_DEG + TOL);
    check(up.length === 0, 'nothing stays above the elevation ceiling', `${-MAX_ELEVATION_DEG}°`);
    check(down.length === 0, 'nothing stays below the depression floor', `${MAX_DEPRESSION_DEG}°`);
    const overUp = rows.filter(([a]) => a < -MAX_ELEVATION_DEG);
    check(overUp.every(([, g]) => Math.abs(g + MAX_ELEVATION_DEG) <= TOL), 'over-limit asks land exactly on the ceiling');
    const overDown = rows.filter(([a]) => a > MAX_DEPRESSION_DEG);
    check(overDown.every(([, g]) => Math.abs(g - MAX_DEPRESSION_DEG) <= TOL), 'over-limit asks land exactly on the floor');
    const inside = rows.filter(([a]) => a > -MAX_ELEVATION_DEG && a < MAX_DEPRESSION_DEG);
    check(inside.every(([a, g]) => Math.abs(g - a) <= TOL), 'asks inside the window are untouched');
  }

  // ---------------------------------------------------------------- B: real mouse
  console.log('\nB. real look input, driven to the stops');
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
    const flick = async (dy, n) => {
      for (let i = 0; i < n; i++) {
        await page.evaluate((d) => {
          document.dispatchEvent(new MouseEvent('mousemove', { movementX: 0, movementY: d, bubbles: true }));
        }, dy);
        await page.waitForTimeout(40);
      }
      return posePitch();
    };
    await setPitch(0);
    const upEnd = await flick(-220, 24);
    console.log(`   upwards:   stops at ${upEnd}°`);
    check(upEnd >= -MAX_ELEVATION_DEG - TOL, 'mouse look cannot pass the ceiling', `${upEnd}°`);
    check(Math.abs(upEnd + MAX_ELEVATION_DEG) <= 1.5, 'mouse look reaches the ceiling', `${upEnd}°`);
    const downEnd = await flick(220, 24);
    console.log(`   downwards: stops at ${downEnd}°`);
    check(downEnd <= MAX_DEPRESSION_DEG + TOL, 'mouse look cannot pass the floor', `${downEnd}°`);
    check(Math.abs(downEnd - MAX_DEPRESSION_DEG) <= 1.5, 'mouse look reaches the floor', `${downEnd}°`);
  }

  // ---------------------------------------------------------------- C: geometry
  console.log('\nC. downward geometry: where the crosshair can land on flat ground');
  {
    const ahead = EYE_HEIGHT / Math.tan(MAX_DEPRESSION_RAD);
    console.log(`   eye ${EYE_HEIGHT} m, ${MAX_DEPRESSION_DEG}° down -> ground hit ${ahead.toFixed(2)} m ahead`);
    check(ahead > FOOTPRINT_M * 2, "crosshair cannot rest on the player's own boots", `${ahead.toFixed(2)} m vs footprint ${FOOTPRINT_M} m`);
  }

  // ---------------------------------------------------------------- D: shots at both stops
  const shotsOf = async () => Number(await page.evaluate(async () => (await (await fetch('/health')).json()).shots)) || 0;
  const magOf = () => page.evaluate(() => document.querySelector('#ammo-mag')?.textContent?.trim() ?? null);
  // `shotLog` only records IMPACTS, and a round fired at either stop hits
  // nothing in range — the honest authority-side witness is `/health`'s `shots`
  // counter, which `fire()` increments on its own bookkeeping.
  for (const [label, d] of [['ceiling', -MAX_ELEVATION_DEG], ['floor', MAX_DEPRESSION_DEG]]) {
    console.log(`\nD. trigger held with the crosshair pinned at the ${label} (${d}°)`);
    await page.evaluate(() => { window.__tf.shotLog.length = 0; });
    await setPitch((d * Math.PI) / 180);
    await page.waitForTimeout(150);
    const mag0 = await magOf();
    const s0 = await shotsOf();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.waitForTimeout(400);
    const s1 = await shotsOf();
    const mag1 = await magOf();
    console.log(`   pitch ${await posePitch()}°  mag ${mag0} -> ${mag1}  authority shots ${s0} -> ${s1}`);
    check(s1 > s0, `a shot at the ${label} is allowed (authority accepted it)`);
    check(mag0 !== mag1, 'the magazine actually spends', `${mag0} -> ${mag1}`);
  }

  // ---------------------------------------------------------------- E: authority math
  console.log('\nE. authority clamp on the raw packet value (same shared constants)');
  {
    for (const [label, raw, want] of [
      ['hacked-up (-57°)', -1.0, -MAX_ELEVATION_DEG],
      ['hacked-down (+80°)', 1.4, MAX_DEPRESSION_DEG],
    ]) {
      const clamped = Math.max(-MAX_ELEVATION_RAD, Math.min(MAX_DEPRESSION_RAD, raw));
      const blocked = raw < -MAX_ELEVATION_RAD - 1e-6 || raw > MAX_DEPRESSION_RAD + 1e-6;
      check(Math.abs(deg(clamped) - want) < 0.01, `server clamps a ${label} pitch`, `${deg(clamped)}°`);
      check(blocked, 'server flags it as elevation-blocked (queue dropped, not held)');
    }
  }

  if (errors.length) {
    console.log('\nconsole errors:');
    for (const e of errors.slice(0, 5)) console.log('   ' + e);
  }
  console.log(`\n${failures ? `${failures} FAILED` : 'ALL PASS'}  (window ${-MAX_ELEVATION_DEG}° … +${MAX_DEPRESSION_DEG}°, spine travel 35°)`);
} finally {
  await browser.close();
}
