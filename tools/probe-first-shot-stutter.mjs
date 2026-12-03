/**
 * P291 companion audit: does the FIRST shot hitch while its tracer / muzzle /
 * decal shaders compile? Same rAF timing harness as the swap probe, with two
 * shots separated by 2.5 s so "first" and "steady-state" can be compared.
 *
 * Usage: node tools/probe-first-shot-stutter.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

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

  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.waitForTimeout(4000);
  await page.evaluate(() => {
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(0, 0);
  });
  await page.waitForTimeout(2000);

  // FXWARM=1 simulates the proposed boot-time fix for impact-effect shader
  // compilation: cycle every dust/spark pool slot once, wait for them to die.
  if (process.env.FXWARM === '1') {
    await page.evaluate(() => {
      const t = window.terrafront.tracers;
      const p = t.group.position.clone();
      p.set(0, 1, 0);
      for (let i = 0; i < 20; i++) t.impact(p, false, 0);
    });
    await page.waitForTimeout(1500);
    console.log('fx warmup: 20 impacts, pools cycled');
  }

  await page.evaluate(() => {
    const log = { frames: [], marks: [], shots: [], events: [], tasks: [], t0: performance.now() };
    window.__shot = log;
    const audio = window.terrafront.audio;
    const origShot = audio.localShot.bind(audio);
    audio.localShot = (...args) => {
      log.shots.push(+(performance.now() - log.t0).toFixed(1));
      return origShot(...args);
    };
    const tracers = window.terrafront.tracers;
    for (const name of ['launch', 'impact']) {
      const orig = tracers[name].bind(tracers);
      tracers[name] = (...args) => {
        const t = performance.now();
        const r = orig(...args);
        log.events.push({ kind: name, t: +(t - log.t0).toFixed(1), dur: +(performance.now() - t).toFixed(2) });
        return r;
      };
    }
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) log.tasks.push({ t: +(e.startTime - log.t0).toFixed(1), dur: +e.duration.toFixed(1) });
    }).observe({ entryTypes: ['longtask'] });
    let last = performance.now();
    const tick = () => {
      const n = performance.now();
      log.frames.push({ t: +(n - log.t0).toFixed(1), dt: +(n - last).toFixed(2) });
      last = n;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const mark = async (label) => {
    await page.evaluate((l) => window.__shot.marks.push({ label: l, t: +(performance.now() - window.__shot.t0).toFixed(0) }), label);
  };
  await mark('baseline-start');
  await page.waitForTimeout(1500);
  if (process.env.IDLE === '1') {
    // Control arm: same window, no trigger. Separates engine/driver noise
    // from the one-off spike that still lands on the second round.
    await mark('idle-start');
    await page.waitForTimeout(5500);
    await mark('idle-end');
  } else if (process.env.HOLD === '1') {
    // Sustained fire: a tap-only probe misses per-round cost that accumulates
    // over a burst (tracer pool churn, audio node churn, hitmarker DOM writes).
    await mark('hold-start');
    await page.mouse.down();
    await page.waitForTimeout(2200);
    await page.mouse.up();
    await mark('hold-end');
    await page.waitForTimeout(1200);
  } else {
    await mark('shot1');
    await page.mouse.down();
    await page.waitForTimeout(70);
    await page.mouse.up();
    await page.waitForTimeout(2400);
    await mark('shot2');
    await page.mouse.down();
    await page.waitForTimeout(70);
    await page.mouse.up();
    await page.waitForTimeout(2400);
  }

  const out = await page.evaluate(() => window.__shot);
  const dts = out.frames.map((f) => f.dt).sort((a, b) => a - b);
  const q = (p) => dts[Math.min(dts.length - 1, Math.floor(dts.length * p))];
  console.log(`frames=${dts.length} p50=${q(0.5)} p95=${q(0.95)} p99=${q(0.99)} max=${dts[dts.length - 1]} ms`);
  console.log('marks:', out.marks.map((m) => `${m.label}@${m.t}`).join(' '));
  console.log(`rounds=${out.shots.length}`);
  console.log('spikes >40 ms:');
  for (const f of out.frames.filter((x) => x.dt > 40)) {
    const near = out.events.filter((e) => Math.abs(e.t - f.t) < 250).map((e) => `${e.kind}@${e.t}(${e.dur})`);
    const task = out.tasks.filter((e) => Math.abs(e.t - f.t) < 250).map((e) => `task@${e.t}(${e.dur})`);
    console.log(`  @${f.t} dt=${f.dt}  near: ${[...near, ...task].join(' ') || '(none)'}`);
  }
  console.log(`longtasks=${out.tasks.length}: ${out.tasks.slice(0, 12).map((e) => `task@${e.t}(${e.dur})`).join(' ')}`);
  if (process.env.HOLD === '1') {
    console.log('per-round worst frame in ±90 ms (t dt):');
    for (const s of out.shots) {
      const near = out.frames.filter((f) => f.t >= s - 90 && f.t <= s + 90);
      const worst = near.reduce((a, b) => (b.dt > a.dt ? b : a), { t: s, dt: 0 });
      console.log(`  shot@${s} worst=${worst.dt}@${worst.t}`);
    }
  }
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
} finally {
  await browser.close();
}
