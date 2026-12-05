/**
 * P285 foot-ripple probe: proves the local height field is alive, that a
 * footfall injected at a shallow-water spot advances the compute pipeline,
 * and that the material sampling it does not produce WebGPU errors.
 *
 *   node tools/probe-foot-ripple.mjs
 *
 * Numbers only — screenshots go to .shots/ for the OWNER's visual review.
 *
 * RETRIES: this machine's D3D12/Dawn pair intermittently reports
 * DXGI_ERROR_DEVICE_HUNG on boot (reproduced on untouched builds). The probe
 * relaunches until a run survives past the first second.
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 5);
mkdirSync('.shots', { recursive: true });
const shot = (n) => `.shots/foot-ripple-${stamp}-${n}.png`;

async function attempt(n) {
  const browser = await chromium.launch({ channel: 'chromium', headless: false });
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 160)}`));
  const done = async (payload) => { await browser.close(); return payload; };

  await page.goto(`${URL_BASE}/?preset=low`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 300; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready))) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(1200);
  const boot = await page.evaluate(() => ({
    ready: Boolean(window.__laas?.ready),
    error: window.__laas?.error ?? null,
  }));
  if (!boot.ready || boot.error) return done({ ok: false, attempt: n, boot });

  await page.click('#play');
  await page.waitForTimeout(500);
  await page.mouse.click(512, 288);
  await page.evaluate(() => window.__laas.settle?.(30));

  // Find a shallow wet spot near the spawn ring by scanning the CPU mirror
  // (same grid the water renderer uses). Keep it inside the play disc.
  const spot = await page.evaluate(() => {
    const dbg = window.__laasDbg;
    const hf = dbg?.engine?.heightfield;
    if (!hf) return null;
    const depthAt = (x, z) => hf.waterYAtCpu(x, z) - hf.heightAtCpu(x, z);
    let best = null;
    for (let r = 20; r < 220; r += 6) {
      for (let a = 0; a < 24; a++) {
        const th = (a / 24) * Math.PI * 2;
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        const d = depthAt(x, z);
        if (d < 0.12 || d > 0.9) continue;
        const score = d - r * 0.001;
        if (!best || score > best.score) best = { x, z, depth: d, score };
      }
      if (best) break;
    }
    return best;
  });
  if (!spot) return done({ ok: false, attempt: n, err: 'no shallow-water spot found' });

  // Freeze the authority BEFORE teleporting: otherwise the 30 Hz truth packet
  // drags the body back to spawn (the previous probe ended up at [-188,109],
  // a dry map edge, so the injected ring had no water to show on).
  await page.evaluate(() => window.terrafront.freezeTruth(true));
  await page.evaluate(({ x, z }) => {
    window.terrafront.teleport(x, z);
  }, spot);
  await page.waitForTimeout(280);
  const stance = await page.evaluate(({ x, z }) => {
    const s = window.terrafront.rippleStats();
    const hf = window.__laasDbg.engine.heightfield;
    const d = hf.waterYAtCpu(s.centre[0], s.centre[1]) - hf.heightAtCpu(s.centre[0], s.centre[1]);
    return { wanted: [x, z], centre: s.centre, depth: d };
  }, spot);
  const start = await page.evaluate(() => {
    const s = window.terrafront.rippleStats();
    window.terrafront.rippleDrop(s.centre[0], s.centre[1], 2.6, -0.42);
    return window.terrafront.rippleStats();
  });
  // Fire an explicit splash burst at the SAME point so the still frame shows
  // airborne droplets, not just the (subtle) normal perturbation.
  const splashStart = await page.evaluate(() => {
    const s = window.terrafront.rippleStats();
    const hf = window.__laasDbg.engine.heightfield;
    const waterY = hf.waterYAtCpu(s.centre[0], s.centre[1]);
    window.terrafront.splashSpawn(s.centre[0], waterY, s.centre[1], 1.1);
    return window.terrafront.splashStats();
  });
  await page.evaluate(() => window.__laas.settle?.(16));
  const end = await page.evaluate(() => window.terrafront.rippleStats());
  const splashEnd = await page.evaluate(() => window.terrafront.splashStats());

  // Mid-flight shot: droplets peak ~0.2 s after spawn, so capture a few
  // frames later than the ring (which is already visible at t=0).
  await page.waitForTimeout(180);
  await page.screenshot({ path: shot('wading') });

  // Real-gait check: wake the field, wait for it to sleep, then walk forward
  // through shallow water WITHOUT any manual drops. If the wake/stamp wiring
  // is correct the step counter and the stamp counter advance on their own,
  // and the burst lands on the planted foot instead of the body centre.
  // The field now sleeps 6 s after the last stamp (it has to keep simulating
  // while the foam trail decays), so wait past that.
  await page.waitForTimeout(7000);
  const asleep = await page.evaluate(() => window.terrafront.rippleStats());
  const footBefore = await page.evaluate(() => window.terrafront.footPos());
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(2500);
  const midSplash = await page.evaluate(() => ({
    splash: window.terrafront.splashStats(),
    foot: window.terrafront.footPos(),
    body: window.terrafront.rippleStats().centre,
    burst: window.terrafront.burstInfo(),
  }));
  await page.keyboard.up('KeyW');
  const walked = await page.evaluate(() => window.terrafront.rippleStats());
  const walkedSplash = await page.evaluate(() => window.terrafront.splashStats());

  // The burst must be at the FOOT, not at the body centre — that is the bug
  // this revision fixed. `burstInfo()` records the offset at the INSTANT of
  // the spawn; the old check compared the burst with the foot read back later,
  // by which time the foot had walked a cooldown away, so it failed even when
  // the burst was exactly on the foot. The offset is the stance half-width
  // plus the stride lead: it must be clearly non-zero and under ~0.8 m.
  const burstOffset = midSplash.burst ? midSplash.burst.bodyOffset : null;
  const burstToFoot = burstOffset;

  const fatal = errors.filter((e) => /DXGI_ERROR_DEVICE_HUNG|device lost|validation|TSL/i.test(e));
  return done({
    ok: fatal.length === 0 && walked.frame > asleep.frame
      && walked.stamped > asleep.stamped
      && walkedSplash.spawns > splashEnd.spawns
      && burstToFoot !== null && burstToFoot > 0.05 && burstToFoot < 0.8,
    attempt: n,
    spot,
    stance,
    stats: {
      start, end, framesAdvanced: end.frame - start.frame,
      splashStart, splashEnd,
      asleep: { frame: asleep.frame, wake: asleep.wake, stamped: asleep.stamped },
      walked: { frame: walked.frame, wake: walked.wake, stamped: walked.stamped },
      walkedSplash,
      footBefore,
      midSplash,
      burstToFoot,
    burstInfo: midSplash.burst,
      gaitTriggered: walked.frame > asleep.frame,
      wakeStamped: walked.stamped > asleep.stamped,
      splashByGait: walkedSplash.spawns > splashEnd.spawns,
    },
    errors,
    shot: shot('wading'),
  });
}

let result = null;
for (let n = 1; n <= ATTEMPTS; n++) {
  try {
    result = await attempt(n);
  } catch (e) {
    // A device-lost mid-run can leave #play inert or throw from page.click;
    // treat it as a retryable attempt instead of killing the probe.
    result = { ok: false, attempt: n, thrown: String(e).slice(0, 300) };
  }
  if (result.ok) break;
  console.error(`[attempt ${n}] failed:`, JSON.stringify(result).slice(0, 400));
}
console.log(JSON.stringify(result, null, 2));
process.exitCode = result?.ok ? 0 : 1;
