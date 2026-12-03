/**
 * P291 — weapon-swap stutter probe.
 * Instrument the live avatar to answer: is the hitch CPU (buildWeapon /
 * material clone) or GPU (pipeline compile on the first frame a new gun is
 * drawn)? Records every frame interval plus exact build/swap timestamps.
 *
 * Usage: node tools/probe-weapon-swap-stutter.mjs
 *   BASE_URL, CHROME_PATH, PRESET env overrides available.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PRESET = process.env.PRESET ?? 'low';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  await page.goto(`${BASE}/?preset=${PRESET}&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.waitForTimeout(4500);
  await page.evaluate(() => {
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(0, 0);
  });
  await page.waitForTimeout(2000);

  // WARMUP=1 simulates the proposed boot-time fix: render every weapon once
  // before the measurement so its pipelines compile during loading, not on
  // the first swap. The game-layer slot stays carbine throughout.
  if (process.env.WARMUP === '1') {
    for (const type of ['rifle', 'shotgun', 'smg', 'carbine']) {
      await page.evaluate((t) => window.terrafront.meAvatar.setWeapon(t), type);
      await page.waitForTimeout(700);
    }
    console.log('warmup: rendered rifle/shotgun/smg/carbine, restored carbine');
  }

  await page.evaluate(() => {
    const av = window.terrafront.meAvatar;
    const log = { frames: [], events: [], t0: performance.now() };
    window.__sw = log;
    const wrap = (name, fn) => {
      const orig = av[fn].bind(av);
      av[fn] = (...args) => {
        const t = performance.now();
        const r = orig(...args);
        log.events.push({ kind: name, t: +(t - log.t0).toFixed(1), dur: +(performance.now() - t).toFixed(2), arg: args[0] });
        return r;
      };
    };
    wrap('build', 'buildWeapon');
    wrap('start', 'startSwitch');
    wrap('equip', 'setWeapon');
    let last = performance.now();
    const tick = () => {
      const n = performance.now();
      log.frames.push({ t: +(n - log.t0).toFixed(1), dt: +(n - last).toFixed(2) });
      last = n;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const swaps = [['Digit2', 'rifle'], ['Digit1', 'carbine'], ['Digit4', 'shotgun'], ['Digit3', 'smg'], ['Digit2', 'rifle']];
  for (const [key, name] of swaps) {
    const t = await page.evaluate(() => +(performance.now() - window.__sw.t0).toFixed(0));
    await page.keyboard.press(key);
    await page.waitForTimeout(2600);
    console.log(`swap ${name} @${t}ms`);
  }

  const out = await page.evaluate(() => window.__sw);
  const dts = out.frames.map((f) => f.dt).sort((a, b) => a - b);
  const q = (p) => dts[Math.min(dts.length - 1, Math.floor(dts.length * p))];
  console.log(`frames=${dts.length} p50=${q(0.5)} p95=${q(0.95)} p99=${q(0.99)} max=${dts[dts.length - 1]} ms`);
  console.log('events (t ms, dur ms):');
  for (const e of out.events) console.log(`  ${e.kind.padEnd(6)} @${String(e.t).padStart(8)}  ${String(e.dur).padStart(7)}  ${e.arg ?? ''}`);
  const spikes = out.frames.filter((f) => f.dt > q(0.99) && f.dt > 40);
  console.log('frame spikes >p99 and >40ms:');
  for (const f of spikes) {
    const near = out.events.filter((e) => Math.abs(e.t - f.t) < 700).map((e) => `${e.kind}@${e.t}(${e.dur})`);
    console.log(`  frame @${f.t} dt=${f.dt}  near: ${near.join(' ') || '(none)'}`);
  }
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
} finally {
  await browser.close();
}
