/**
 * Double-report probe: does ONE trigger pull produce TWO gunshots?
 *
 * Three counters, all independent:
 *   1. terrafront.audio.localShot calls  -> did the game logic ask twice?
 *   2. AudioContext.createBufferSource starts -> how many buffers actually played?
 *   3. WebSocket uplink packets with fire:1  -> how many input frames claimed the trigger?
 *
 * Buffer fingerprints (duration) map each played source back to a file, so a
 * second "bang" is either the same weapon sample (double play) or an impact.
 *
 * Usage: node tools/probe-doubleshot.mjs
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

/** duration(s) -> file name, from ffprobe of public/sfx. */
const FILES = [
  [1.700, 'carbine'], [2.616, 'marksman'], [2.808, 'smg'], [1.896, 'shotgun|impact_ground'],
  [1.872, 'shot_close'], [3.384, 'shot_far'], [3.744, 'crack_1|3'], [0.3895, 'crack_2'],
  [2.520, 'impact_flesh'], [0.624, 'impact_rock'], [0.720, 'impact_tree'],
];
const nameOf = (d) => {
  for (const [dur, name] of FILES) if (Math.abs(d - dur) < 0.02) return name;
  return `unknown(${d.toFixed(3)})`;
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  await page.addInitScript(() => {
    window.__plays = [];
    const orig = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function patched() {
      const src = orig.call(this);
      const start = src.start.bind(src);
      let buf = null;
      Object.defineProperty(src, 'buffer', {
        get: () => buf,
        set: (b) => { buf = b; },
        configurable: true,
      });
      src.start = (when, offset, dur) => {
        window.__plays.push({
          t: +performance.now().toFixed(1),
          when: when ?? null,
          offset: offset == null ? 0 : +offset.toFixed(4),
          slice: dur ?? null,
          dur: buf ? +buf.duration.toFixed(4) : null,
        });
        return start(when, offset, dur);
      };
      return src;
    };
    window.__fires = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function patchedSend(data) {
      try {
        if (typeof data === 'string' && data.includes('"fire":true')) {
          window.__fires.push(+performance.now().toFixed(1));
        }
      } catch { /* ignore */ }
      return send.call(this, data);
    };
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

  // Count logic-level calls too.
  await page.evaluate(() => {
    window.__logic = { local: [], remote: [] };
    const a = window.terrafront.audio;
    const o1 = a.localShot.bind(a);
    a.localShot = (w) => { window.__logic.local.push({ w, t: +performance.now().toFixed(1) }); return o1(w); };
    const o2 = a.remoteShot.bind(a);
    a.remoteShot = (...args) => { window.__logic.remote.push({ from: args[9], t: +performance.now().toFixed(1) }); return o2(...args); };
  });

  const magBefore = await page.textContent('#ammo-mag');
  await page.evaluate(() => { window.__plays.length = 0; window.__fires.length = 0; window.__logic.local.length = 0; window.__logic.remote.length = 0; });

  // One short tap: 120 ms is a single round for every weapon in the loadout.
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(1500);

  const out = await page.evaluate(() => ({
    plays: window.__plays.slice(),
    fires: window.__fires.slice(),
    logic: { local: window.__logic.local.slice(), remote: window.__logic.remote.slice() },
  }));
  const magAfter = await page.textContent('#ammo-mag');
  const audioInfo = await page.evaluate(() => window.terrafront.audio.info());

  // Sustained hold: cadence must stay ~shotInterval (100 ms for the carbine),
  // i.e. the debt fix must not have broken the automatic fire rhythm.
  await page.evaluate(() => { window.__plays.length = 0; window.__fires.length = 0; window.__logic.local.length = 0; });
  await page.mouse.down();
  await page.waitForTimeout(500);
  await page.mouse.up();
  await page.waitForTimeout(600);
  const burst = await page.evaluate(() => ({
    shots: window.__logic.local.map((s) => s.t),
    fires: window.__fires.length,
  }));
  const gaps = burst.shots.slice(1).map((t, i) => +(t - burst.shots[i]).toFixed(1));
  console.log(`hold 500ms: ${burst.shots.length} rounds, gaps ${gaps.join(', ') || 'n/a'}, uplink fire frames ${burst.fires}`);

  // Semi-auto check: one tap on the MARKSMAN (200 ms cooldown) must be one
  // round — the same idle-debt path used to double it.
  await page.keyboard.press('Digit2');
  await page.waitForTimeout(2600);
  const rifleBefore = await page.textContent('#ammo-mag');
  await page.evaluate(() => { window.__logic.local.length = 0; });
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(900);
  const rifleShots = await page.evaluate(() => window.__logic.local.slice());
  const rifleAfter = await page.textContent('#ammo-mag');
  console.log(`marksman tap: ${rifleShots.length} rounds, mag ${rifleBefore} -> ${rifleAfter}`);

  console.log('audio ctx :', JSON.stringify(audioInfo));
  console.log(`mag       : ${magBefore} -> ${magAfter}`);
  console.log(`localShot calls: ${out.logic.local.length}  ${JSON.stringify(out.logic.local)}`);
  console.log(`remoteShot calls: ${out.logic.remote.length} ${JSON.stringify(out.logic.remote)}`);
  console.log(`uplink fire:1 frames: ${out.fires.length} @ ${out.fires.join(', ')}`);
  console.log(`buffers started: ${out.plays.length}`);
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
  for (const p of out.plays) {
    console.log(`  t=${p.t}  when=${p.when?.toFixed?.(3) ?? p.when}  offset=${p.offset}  slice=${p.slice}  -> ${nameOf(p.dur)}`);
  }
} finally {
  await browser.close();
}
