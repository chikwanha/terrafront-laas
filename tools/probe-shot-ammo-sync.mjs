/**
 * Shot/ammo sync probe: does the number of audible local shots match the
 * number of rounds the authority actually accepted?
 *
 * Streams, all independent:
 *   1. terrafront.audio.localShot calls        -> what the player heard/saw (prediction)
 *   2. downlink `ammo` messages (a = mag)      -> authority truth, per accepted shot
 *   3. HUD #ammo-mag text                      -> what the player reads
 *
 * The prediction may legitimately differ from the authority for ONE round
 * until the next ammo packet lands; what must NOT happen is a permanent
 * mismatch after the settle window. Scenarios:
 *   A. two fast taps 60 ms apart   -> prediction cadence vs persistent authority cooldown
 *   B. three taps 150 ms apart     -> same, slightly wider
 *   C. sustained 1 s hold          -> burst phase drift between the two metronomes
 *
 * Usage: node tools/probe-shot-ammo-sync.mjs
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

  await page.addInitScript(() => {
    // Downlink ammo stream = authority truth.
    window.__ammo = [];
    const OrigWS = window.WebSocket;
    window.WebSocket = class extends OrigWS {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', (e) => {
          try {
            const m = JSON.parse(typeof e.data === 'string' ? e.data : '');
            if (m.t === 'ammo') window.__ammo.push({ t: +performance.now().toFixed(1), a: m.a, r: m.r, rl: m.rl });
          } catch { /* ignore */ }
        });
      }
    };
    window.__logic = { local: [] };
  });

  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });

  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(4000);

  if (await page.evaluate(() => window.terrafront.wallHolster())) {
    await page.evaluate(() => window.terrafront.teleport(0, 0));
    await page.waitForTimeout(2500);
  }

  // Instrument localShot AFTER the world is up (game object exists then).
  await page.evaluate(() => {
    const a = window.terrafront.audio;
    const o1 = a.localShot.bind(a);
    a.localShot = (w) => { window.__logic.local.push({ w, t: +performance.now().toFixed(1) }); return o1(w); };
  });

  const analyze = (label, t0, t1) => {
    // Server-accepted decrements inside the window. Baseline = the LAST ammo
    // value seen before t0, so the first in-window decrement is counted too.
    return page.evaluate(({ label, t0, t1 }) => {
      const shots = window.__logic.local.filter((s) => s.t >= t0 && s.t <= t1);
      const before = window.__ammo.filter((m) => m.t < t0);
      const base = before.length ? before[before.length - 1].a : null;
      const ammo = window.__ammo.filter((m) => m.t >= t0 && m.t <= t1);
      const decrements = [];
      let last = base;
      for (const m of ammo) {
        if (last !== null && m.a === last - 1) decrements.push(m.t);
        last = m.a;
      }
      const unmatched = shots.filter((s) => !decrements.some((d) => Math.abs(d - s.t) <= 200)).length;
      return { label, shots: shots.length, accepted: decrements.length, decrements, shotTimes: shots.map((s) => s.t), unmatched };
    }, { label, t0, t1 });
  };

  const t0 = await page.evaluate(() => performance.now());

  // --- Scenario A: two fast taps (60 ms gap, carbine cooldown 100 ms)
  let mark = await page.evaluate(() => window.__ammo.length);
  await page.evaluate(() => { window.__logic.local.length = 0; });
  let a0 = await page.evaluate(() => performance.now());
  await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
  await page.waitForTimeout(60);
  await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
  await page.waitForTimeout(2200);
  const resA = await analyze('A fast-tap x2', a0, await page.evaluate(() => performance.now()));

  // --- Scenario B: three taps 150 ms apart
  await page.evaluate(() => { window.__logic.local.length = 0; });
  let b0 = await page.evaluate(() => performance.now());
  for (let i = 0; i < 3; i++) {
    await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(2200);
  const resB = await analyze('B tap x3 @150ms', b0, await page.evaluate(() => performance.now()));

  // --- Scenario C: sustained hold 1 s (carbine should fire ~10 rounds)
  await page.evaluate(() => { window.__logic.local.length = 0; });
  const preC = await page.evaluate(() => ({
    holster: window.terrafront.wallHolster(),
    mag: document.querySelector('#ammo-mag')?.textContent,
    pointerLock: Boolean(document.pointerLockElement),
  }));
  console.log('pre-C state:', JSON.stringify(preC));
  let c0 = await page.evaluate(() => performance.now());
  await page.mouse.down();
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(250);
    const s = await page.evaluate(() => ({
      t: +performance.now().toFixed(0),
      holster: window.terrafront.wallHolster(),
      mag: document.querySelector('#ammo-mag')?.textContent,
      lock: Boolean(document.pointerLockElement),
      local: window.__logic.local.length,
    }));
    console.log(`  C+${i}: t=${s.t} holster=${s.holster} mag=${s.mag} lock=${s.lock} localShots=${s.local}`);
  }
  await page.mouse.up();
  await page.waitForTimeout(2500);
  const resC = await analyze('C hold 1s', c0, await page.evaluate(() => performance.now()));

  const magFinal = await page.textContent('#ammo-mag');
  const ammoTail = await page.evaluate(() => window.__ammo.slice(-12));

  for (const r of [resA, resB, resC]) {
    const ok = r.shots === r.accepted && r.unmatched === 0;
    console.log(`${r.label}: predicted(heard) ${r.shots}  authority-accepted ${r.accepted}  unmatched ${r.unmatched}  ${ok ? 'SYNC' : '*** DESYNC ***'}`);
    console.log(`   shotTimes:  ${r.shotTimes.join(', ') || 'n/a'}`);
    console.log(`   decrements: ${r.decrements.join(', ') || 'n/a'}`);
  }
  console.log(`HUD mag final: ${magFinal}`);
  console.log(`ammo stream tail: ${JSON.stringify(ammoTail)}`);
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
} finally {
  await browser.close();
}
