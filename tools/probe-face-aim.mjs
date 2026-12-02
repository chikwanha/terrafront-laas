/**
 * Post-shot aim-pose window probe (P131b port check).
 *
 * Single tap -> setAiming(true) within ~200 ms, then setAiming(false) about
 * FACE_AIM_HOLD (3 s) later, and it must STAY false (the port used to latch
 * the aim pose forever because faceAimHold never decayed).
 *
 * Usage: node tools/probe-face-aim.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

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

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  // An unfocused tab throttles rAF to near-zero — update() barely runs, the
  // trigger is never processed, and the probe reports "no fire" (seen live).
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(4000);
  // Always measure from open ground: a spawn-adjacent tree + the fire
  // animation's muzzle swing can transiently trip the wall-holster gate,
  // which (faithfully to terrafront) wipes faceAimHold — that is a different
  // mechanism from the window decay this probe is checking.
  await page.evaluate(() => window.terrafront.teleport(0, 0));
  await page.waitForTimeout(2500);

  // Instrument setAiming AFTER boot (game object reachable via refs).
  await page.evaluate(() => {
    window.__aim = [];
    const av = window.terrafront.meAvatar;
    const orig = av.setAiming.bind(av);
    av.setAiming = (active) => {
      const arr = window.__aim;
      if (!arr.length || arr[arr.length - 1].active !== Boolean(active)) {
        arr.push({ t: +performance.now().toFixed(0), active: Boolean(active) });
      }
      return orig(active);
    };
  });

  const t0 = await page.evaluate(() => performance.now());
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  for (let i = 0; i < 18; i++) {
    await page.waitForTimeout(250);
    const s = await page.evaluate(() => ({
      t: +performance.now().toFixed(0),
      holster: window.terrafront.wallHolster(),
      hp: window.terrafront.me?.hp,
      aimStates: window.__aim.length,
    }));
    console.log(`  +${i}: t=${s.t} holster=${s.holster} hp=${s.hp} aimTransitions=${s.aimStates}`);
  }

  const out = await page.evaluate((t0) => ({
    states: window.__aim.map((s) => ({ ...s, rel: +(s.t - t0).toFixed(0) })),
  }), t0);

  // Expect: up within ~300 ms, down at ~3000 ms, and no re-up afterwards.
  const up = out.states.find((s) => s.active);
  const down = out.states.find((s) => !s.active && up && s.t > up.t);
  const tail = out.states.filter((s) => down && s.t > down.t && s.active);
  const ok = up && down && (down.rel - up.rel) >= 2500 && (down.rel - up.rel) <= 3600 && tail.length === 0;
  console.log(`aim states: ${JSON.stringify(out.states)}`);
  console.log(`window: up @${up ? up.rel : '?'} ms, down @${down ? down.rel : '?'} ms, duration ${up && down ? down.rel - up.rel : '?'} ms`);
  console.log(ok ? 'FACE-AIM WINDOW OK (~3 s, no relatch)' : '*** WINDOW BROKEN ***');
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
} finally {
  await browser.close();
}
