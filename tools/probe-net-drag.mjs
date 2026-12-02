// P278: measure the "rubber-band drag" the user feels while walking.
//
// Three numbers decide it:
//   1. visual speed per frame (body position delta / frame time) — stalls and
//      jumps are what the eye reads as "being dragged";
//   2. the authority correction (`netDebug.dragMps`) and its sign projected on
//      travel (`dragAlong < 0` = pulled BACKWARDS while walking forward);
//   3. how far the prediction runs ahead of the authority (`dist`).
// LATENCY=<ms> emulates an RTT through CDP after the world is up (a LAN phone
// is 20–80 ms, not 1 ms localhost).
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const stats = (xs) => {
  if (!xs.length) return { n: 0 };
  const sorted = [...xs].sort((a, b) => a - b);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const p = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: xs.length, mean: +mean.toFixed(3), p50: +p(0.5).toFixed(3), p95: +p(0.95).toFixed(3), max: +sorted[sorted.length - 1].toFixed(3) };
};

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(3000);

  if (process.env.FREEZE === '1') {
    await page.evaluate(() => window.terrafront?.freezeTruth?.(true));
    console.log('authority correction FROZEN (A/B arm)');
  }

  const latency = Number(process.env.LATENCY || 0);
  if (latency > 0) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency, downloadThroughput: -1, uploadThroughput: -1,
    });
    console.log(`network emulation: +${latency} ms RTT`);
  }

  const sample = (ms) => page.evaluate((dur) => new Promise((resolve) => {
    const out = [];
    const t0 = performance.now();
    const step = () => {
      const d = window.__tf;
      if (d?.me && d?.netDebug) {
        out.push({
          t: performance.now(),
          x: d.me.x, z: d.me.z, vx: d.me.vx, vz: d.me.vz,
          dist: d.netDebug.dist, dragMps: d.netDebug.dragMps,
          dragAlong: d.netDebug.dragAlong, snaps: d.netDebug.snaps,
        });
      }
      if (performance.now() - t0 < dur) requestAnimationFrame(step);
      else resolve(out);
    };
    requestAnimationFrame(step);
  }), ms);

  const report = async (label, s) => {
    const vis = [];
    const frames = [];
    for (let i = 1; i < s.length; i++) {
      const dtf = (s[i].t - s[i - 1].t) / 1000;
      frames.push(dtf * 1000);
      if (dtf > 0) vis.push(Math.hypot(s[i].x - s[i - 1].x, s[i].z - s[i - 1].z) / dtf);
    }
    const mean = vis.reduce((a, b) => a + b, 0) / Math.max(1, vis.length);
    const stalls = vis.filter((v) => v < mean * 0.5).length;
    const jumps = vis.filter((v) => v > mean * 1.5).length;
    const dAlong = s.map((r) => r.dragAlong).filter((v) => Math.abs(v) > 1e-6);
    const back = dAlong.filter((v) => v < -0.02).length;
    console.log(`--- ${label} ---`);
    console.log('visual speed  :', JSON.stringify(stats(vis)), `stalls=${stalls} jumps=${jumps} of ${vis.length}`);
    console.log('frame ms      :', JSON.stringify(stats(frames)));
    // Windowed speed (0.5 s buckets): frame-level numbers are noisy because the
    // sampler and the game loop are different rAF callbacks, but a bucket cannot
    // lie — if the buckets wander, the body really does accelerate/decelerate.
    const buckets = [];
    let bStart = s[0];
    for (const r of s) {
      if (r.t - bStart.t >= 500) {
        const d = Math.hypot(r.x - bStart.x, r.z - bStart.z);
        buckets.push(+(d / ((r.t - bStart.t) / 1000)).toFixed(2));
        bStart = r;
      }
    }
    console.log('0.5 s buckets :', buckets.join(' '));
    console.log('fps           :', await page.evaluate(() => Math.round(window.__laas?.stats?.fps ?? -1)));
    console.log('correction m/s:', JSON.stringify(stats(s.map((r) => r.dragMps))));
    console.log('drag along    :', JSON.stringify(stats(dAlong)), `backwards=${(back * 100 / Math.max(1, dAlong.length)).toFixed(0)}%`);
    console.log('authority gap :', JSON.stringify(stats(s.map((r) => r.dist))), 'snaps=', s.length ? s[s.length - 1].snaps : 0);
  };

  await page.keyboard.down('w');
  const walk = await sample(4000);
  await page.keyboard.up('w');
  await page.waitForTimeout(400);
  await report('walking 4 s', walk);

  const idle = await sample(1500);
  await report('idle 1.5 s', idle);
} finally {
  await browser.close();
}
