/** P388: WHY does the walk look twitchy?
 *
 *  Hypothesis under test: the gait clip is picked from a speed the client
 *  measures packet-to-packet, and `writeSlot` re-seeds the phase (id hash) every
 *  time the clip changes. A speed that wobbles across 1.6 m/s — or a crowd whose
 *  packets land irregularly — would then teleport the legs several times a
 *  second. This probe samples every active slot at frame rate and reports:
 *
 *    - how many clip flips each body makes per second, and between which clips
 *    - the speed sawtooth inside one gait (min/p05/p50/p95/max)
 *    - the packet cadence per body (netT advances per second)
 *    - a raw per-frame trace of the worst body
 *
 *  No PASS/FAIL is baked in: the numbers decide.
 */
import { chromium } from 'playwright';

const SECONDS = Number(process.env.SAMPLE_SECONDS ?? 12);

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});

const q = (arr, p) => {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1)))];
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  await page.goto('http://127.0.0.1:8791/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => window.__laas?.ready, null, { timeout: 240000 });
  await page.getByRole('button', { name: '进入战场' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  await page.waitForTimeout(2500);

  // Kick the tab so rAF is not throttled, then start the sampler in-page.
  await page.mouse.click(640, 360);
  await page.evaluate((secs) => {
    const f = window.terrafront.mobs;
    const tracked = new Map();
    const W = { t0: performance.now(), frames: 0, tPrev: performance.now() };
    window.__gait = W;
    const tick = () => {
      W.frames++;
      for (const s of f.slots) {
        if (!s.active) continue;
        let r = tracked.get(s.id);
        if (!r) {
          r = { id: s.id, kind: s.kind, flips: 0, pairs: new Map(), sp: [], netT: s.netT,
            netStamps: 0, firstClip: s.clip, lastClip: s.clip,
            stamps: [], trace: [], prevNetT: s.netT };
          tracked.set(s.id, r);
        }
        if (s.clip !== r.lastClip) {
          const key = `${r.lastClip}>${s.clip}`;
          r.pairs.set(key, (r.pairs.get(key) ?? 0) + 1);
          r.flips++;
          r.lastClip = s.clip;
        }
        if (s.netT !== r.netT) {
          r.netStamps++;
          r.stamps.push(+(s.netT - r.prevNetT).toFixed(3));
          r.prevNetT = s.netT;
          r.netT = s.netT;
        }
        if (s.deadMix < 0.05) {
          r.sp.push(s.speed);
          if (r.trace.length < 90) r.trace.push(`${s.speed.toFixed(2)}:${s.clip}`);
        }
      }
      W.tracked = tracked;
      if (performance.now() - W.t0 < secs * 1000) requestAnimationFrame(tick);
      else W.done = true;
    };
    requestAnimationFrame(tick);
  }, SECONDS);

  await page.waitForFunction(() => window.__gait?.done, null, { timeout: (SECONDS + 60) * 1000 });

  const raw = await page.evaluate(() => {
    const W = window.__gait;
    const span = (performance.now() - W.t0) / 1000;
    const out = { span, frames: W.frames, bodies: [] };
    for (const r of W.tracked.values()) {
      if (r.sp.length < 30) continue;
      out.bodies.push({
        id: r.id, kind: r.kind,
        flips: r.flips, pairs: Object.fromEntries(r.pairs),
        netStamps: r.netStamps, stamps: r.stamps.slice(-24), trace: r.trace,
        firstClip: r.firstClip, lastClip: r.lastClip,
        sp: r.sp.length > 400 ? r.sp.filter((_, i) => i % 2 === 0) : r.sp,
      });
    }
    return out;
  });

  const walking = raw.bodies.filter((b) => b.sp.some((v) => v > 0.28 && v <= 1.6));
  const running = raw.bodies.filter((b) => b.sp.some((v) => v > 1.6));
  const flipRates = raw.bodies.map((b) => b.flips / raw.span).sort((a, b) => b - a);
  const fps = raw.frames / raw.span;

  console.log(`[gait] span=${raw.span.toFixed(1)}s frames=${raw.frames} fps=${fps.toFixed(1)} bodies=${raw.bodies.length}`);
  console.log(`[gait] walking=${walking.length} entering-run=${running.length}`);
  console.log(`[gait] flips/body/s p50=${q(flipRates, 0.5).toFixed(2)} p90=${q(flipRates, 0.9).toFixed(2)} max=${flipRates[0]?.toFixed(2)}`);
  console.log(`[gait] bodies with >=2 flips/s: ${flipRates.filter((v) => v >= 2).length}`);

  const pairTotals = new Map();
  for (const b of raw.bodies) for (const [k, v] of Object.entries(b.pairs)) {
    pairTotals.set(k, (pairTotals.get(k) ?? 0) + v);
  }
  console.log('[gait] flip pairs:', JSON.stringify(Object.fromEntries([...pairTotals].sort((a, b) => b[1] - a[1]))));

  const rows = walking.slice(0, 6).map((b) => {
    const walkSp = b.sp.filter((v) => v <= 1.6);
    return {
      id: b.id, flips: b.flips, pktPerSec: +(b.netStamps / raw.span).toFixed(1),
      sp: `${q(walkSp, 0).toFixed(2)}/${q(walkSp, 0.05).toFixed(2)}/${q(walkSp, 0.5).toFixed(2)}/${q(walkSp, 0.95).toFixed(2)}/${q(walkSp, 1).toFixed(2)}`,
      pairs: JSON.stringify(b.pairs),
    };
  });
  console.log('[gait] walk speed min/p05/p50/p95/max:');
  for (const r of rows) console.log('   ', JSON.stringify(r));

  const worst = [...raw.bodies].sort((a, b) => b.flips - a.flips)[0];
  if (worst) {
    console.log(`[gait] worst id=${worst.id} flips=${worst.flips} netT deltas=${JSON.stringify(worst.stamps)}`);
    console.log('[gait] worst trace speed:clip x90 =', worst.trace.join(' '));
  }
  console.log(`[gait] errors=${errs.length}${errs.length ? ' ' + errs.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close();
}
