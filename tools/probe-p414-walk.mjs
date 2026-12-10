/**
 * P414/P416 probe: one walk clip for both stances + the 1 s tactical tail.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-p414-walk.mjs
 *
 * Verifies, against the shipped bundle on 8791:
 *   1. `walk` and `aimWalk` resolve to `rifle aiming walking_fit` — and to the
 *      SAME AnimationAction. That identity is what removed the "transition pops
 *      between plain walk and the rifle-up walk": there is no swap left to blend
 *      (P416). The layered legs halves have to be one action too.
 *   2. The walk plays at the ground speed it asks for: rate ≈ speed / 1.00,
 *      speed ≈ 1.8 m/s, and it never flips to the sprint clip (the handover sits
 *      outside the slope-gained walk band).
 *   3. After a shot the body holds the tactical STANCE for ~1 s (aiming true)
 *      while the gait never leaves that one clip, then drops it by 1.5 s.
 *   4. Moving fire rides the same legs action and the same rate formula.
 *   5. The stowed carry (P238) is off while walking.
 *
 * SPAWN HEADING IS RANDOM. The terrain is procedural and steep; holding W can
 * run into a wall / down a slide, which legitimately turns the gait into a
 * strafe or a backpedal (the contour-slide path in stepPlayer). That is not the
 * regression under test, so the walk phase is retried on a fresh page until it
 * sees a clean forward walk — same approach probe-backpedal uses for slope.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const WALK = 'rifle aiming walking_fit';
const AIM_WALK = 'rifle aiming walking_fit';
const STRIDE = 1.0;
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 4);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) fails.push(msg);
};

async function attempt(n) {
  const browser = await chromium.launch({ channel: 'chromium', headless: false, args: ['--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
  const done = async () => { await browser.close(); };

  await page.goto(`${BASE}/?preset=low`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 240; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready || window.__laas?.error))) break;
    await sleep(500);
  }
  const boot = await page.evaluate(() => window.__laas?.error ?? null);
  if (boot) {
    await done();
    console.log(`FAIL boot: ${String(boot).slice(0, 300)}`);
    return false;
  }

  const snap = () => page.evaluate(() => {
    const a = window.__tf?.avatar;
    if (!a) return { missing: true };
    const rig = a.rig;
    const act = rig?.active;
    const names = {};
    if (rig) {
      for (const k of ['idle', 'aim', 'walk', 'aimWalk', 'walkLegs', 'aimWalkLegs', 'run', 'fire', 'fireUpper', 'reload', 'death', 'back', 'strafeL', 'strafeR']) {
        const r = rig[k];
        if (r?.getClip) names[k] = r.getClip().name;
      }
    }
    return {
      clip: act?.getClip?.().name ?? null,
      rate: act?.getEffectiveTimeScale?.() ?? null,
      speed: Math.hypot(window.__tf.me?.vx ?? 0, window.__tf.me?.vz ?? 0),
      lowCarry: a.lowCarry === true,
      aiming: a.aiming === true,
      names,
      /** P416: no swap can pop if the two stances are literally one action. */
      sameWalkAction: rig?.walk === rig?.aimWalk,
      sameLegAction: rig?.walkLegs === rig?.aimWalkLegs,
      /** The moving-fire body treads the aiming walk's own legs action. */
      onAimLegs: act !== null && act === rig?.aimWalkLegs,
      fireUpperOn: rig?.fireUpper ? rig.fireUpper.isRunning() && rig.fireUpper.getEffectiveWeight() > 0.5 : false,
    };
  });

  // 1. one clip, one action
  const idle = await snap();
  if (idle.missing) {
    await done();
    console.log('FAIL no __tf.avatar');
    return false;
  }
  check(idle.names.walk === WALK, `walk action is "${idle.names.walk}" (want "${WALK}")`);
  check(idle.names.aimWalk === AIM_WALK, `aimWalk action is "${idle.names.aimWalk}"`);
  check(idle.sameWalkAction, 'walk and aimWalk are the same AnimationAction (no stance swap to blend)');
  check(idle.sameLegAction, 'walkLegs and aimWalkLegs are the same AnimationAction (layered states cannot drift)');

  // 2. walk at full stick — and only the walk
  await page.keyboard.down('KeyW');
  await sleep(1500);
  const walking = await snap();
  const samples = [walking.clip];
  for (let i = 0; i < 12; i++) {
    await sleep(120);
    samples.push((await snap()).clip);
  }
  const distinct = [...new Set(samples)];
  if (distinct.some((c) => c !== WALK)) {
    await page.keyboard.up('KeyW');
    await done();
    console.log(`retry ${n}: gait drifted (${distinct.join(' | ')}) — re-rolling the spawn heading`);
    return null;
  }
  check(true, `walk holds "${WALK}" for 3 s (${samples.length} samples)`);
  const wantRate = Math.min(2.9, Math.max(0.25, walking.speed / STRIDE));
  check(Math.abs(walking.rate - wantRate) < 0.12,
    `walk rate ${walking.rate.toFixed(3)} vs speed/${STRIDE} ${wantRate.toFixed(3)} (speed ${walking.speed.toFixed(2)})`);
  check(walking.speed > 1.45, `walk ground speed ${walking.speed.toFixed(2)} m/s (want ≈1.8)`);
  check(!walking.lowCarry, 'stowed carry is off while walking');

  // 3. sprint still hands over well above the walk band. Sprint can be refused
  // by wading / a combat interruption, which is not what this probe guards, so
  // only the engaged case is asserted.
  await page.keyboard.down('ShiftLeft');
  await sleep(1400);
  const running = await snap();
  await page.keyboard.up('ShiftLeft');
  if (running.speed > 3.6) {
    check(running.clip === 'sprint forward_fit', `sprint clip "${running.clip}"`);
    check(running.speed > 4.4, `sprint speed ${running.speed.toFixed(2)} m/s (want ≈5.4)`);
  } else {
    console.log(`skip sprint: input did not engage (speed ${running.speed.toFixed(2)})`);
  }
  await sleep(800);
  const backToWalk = await snap();
  if (backToWalk.clip !== WALK) {
    await page.keyboard.up('KeyW');
    await done();
    console.log(`retry ${n}: post-sprint gait "${backToWalk.clip}" — re-rolling the spawn heading`);
    return null;
  }
  check(true, `walk resumed after sprint: "${backToWalk.clip}"`);

  // 4. fire once, keep walking: the STANCE is held through the 1 s tail, the
  // gait never changes (it cannot — same action). `page.mouse.down()` never
  // reaches the input path here: the canvas has no pointer lock in a synthetic
  // session and Playwright's click lands on whatever overlay the HUD keeps on
  // top. Dispatching the DOM event straight at the canvas is what the listener
  // actually sees.
  const fireDown = () => page.evaluate(() => {
    document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  });
  const fireUp = () => page.evaluate(() => {
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
  });
  const beforeShots = await page.evaluate(() => window.__tf?.xhair?.fireLog?.length ?? -1);
  await fireDown();
  await sleep(120);
  await fireUp();
  const tail = [];
  const tailT0 = Date.now();
  for (let i = 0; i < 11; i++) {
    await sleep(80);
    tail.push({ ...(await snap()), t: Date.now() - tailT0 });
  }
  const afterShots = await page.evaluate(() => window.__tf?.xhair?.fireLog?.length ?? -1);
  check(afterShots > beforeShots, `a round was fired (fireLog ${beforeShots} -> ${afterShots})`);
  // Stamped, not counted: an `evaluate` round-trip costs 10-30 ms, so "the first
  // ten samples" drifts past the 1 s window and reads a legitimate exit as a
  // regression.
  const early = tail.filter((s) => s.t < 700);
  check(early.length >= 6, `tail sampled ${early.length} frames inside the first 700 ms`);
  check(early.every((s) => s.aiming), `tactical stance holds through the tail (${early.filter((s) => !s.aiming).length} misses)`);
  // P416: the whole point — the gait does not change while the stance does.
  const tailClips = [...new Set(tail.map((s) => s.clip))];
  check(tailClips.length === 1 && tailClips[0] === WALK,
    `gait stays on "${WALK}" across the whole tail (saw ${tailClips.join(' | ')})`);
  // Moving fire: the torso layer engages and rides the same legs action/rate.
  const firing = tail.find((s) => s.fireUpperOn);
  check(Boolean(firing), 'the moving-fire torso layer engages during the tail');
  if (firing) {
    check(firing.onAimLegs, `moving fire treads the walking legs action (active "${firing.clip}")`);
    const want = Math.min(2.9, Math.max(0.25, firing.speed / STRIDE));
    check(Math.abs(firing.rate - want) < 0.1,
      `moving-fire rate ${firing.rate.toFixed(2)} matches the walk (speed ${firing.speed.toFixed(2)} -> ${want.toFixed(2)})`);
  }
  await sleep(800);
  const cold = await snap();
  await page.keyboard.up('KeyW');
  if (cold.clip !== WALK) {
    await done();
    console.log(`retry ${n}: post-shot gait "${cold.clip}" — re-rolling the spawn heading`);
    return null;
  }
  check(!cold.aiming, 'tactical stance dropped after the tail');
  check(true, `plain walk is back after the tail: "${cold.clip}"`);
  const bad = errors.filter((e) => !/DXGI|device hung|GPU stall/i.test(e));
  check(bad.length === 0, `console errors: ${bad.length ? bad.slice(0, 3).join(' | ') : 'none'}`);

  await done();
  return true;
}

let result = null;
for (let n = 1; n <= ATTEMPTS && result !== true; n++) {
  result = await attempt(n);
}
if (result !== true) {
  console.log('FAIL: no attempt produced a clean forward walk');
  process.exit(1);
}
if (fails.length) {
  console.log(`FAIL: ${fails.length} check(s)`);
  process.exit(1);
}
console.log('PASS');
process.exit(0);
