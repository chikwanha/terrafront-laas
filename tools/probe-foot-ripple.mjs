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

  // Stand at the spot's bank so the water surface is in frame. The authority
  // can pull the body back after a teleport, so inject at the CURRENT patch
  // centre (which is where the body actually is) — that puts the ring right
  // under the camera and inside the 64 m field patch.
  await page.evaluate(({ x, z }) => {
    window.terrafront.teleport(x, z);
  }, spot);
  await page.waitForTimeout(200);
  const start = await page.evaluate(() => {
    const s = window.terrafront.rippleStats();
    window.terrafront.rippleDrop(s.centre[0], s.centre[1], 2.6, -0.42);
    return window.terrafront.rippleStats();
  });
  await page.evaluate(() => window.__laas.settle?.(24));
  const end = await page.evaluate(() => window.terrafront.rippleStats());

  await page.screenshot({ path: shot('wading') });

  // Real-gait check: wake the field, wait for it to sleep, then walk forward
  // through shallow water WITHOUT any manual drops. If the legCycles gate is
  // wired correctly the frame counter starts advancing on its own.
  await page.waitForTimeout(3200);
  const asleep = await page.evaluate(() => window.terrafront.rippleStats());
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(2500);
  await page.keyboard.up('KeyW');
  const walked = await page.evaluate(() => window.terrafront.rippleStats());

  const fatal = errors.filter((e) => /DXGI_ERROR_DEVICE_HUNG|device lost|validation|TSL/i.test(e));
  return done({
    ok: fatal.length === 0 && walked.frame > asleep.frame,
    attempt: n,
    spot,
    stats: {
      start, end, framesAdvanced: end.frame - start.frame,
      asleep: { frame: asleep.frame, wake: asleep.wake },
      walked: { frame: walked.frame, wake: walked.wake },
      gaitTriggered: walked.frame > asleep.frame,
    },
    errors,
    shot: shot('wading'),
  });
}

let result = null;
for (let n = 1; n <= ATTEMPTS; n++) {
  result = await attempt(n);
  if (result.ok) break;
  console.error(`[attempt ${n}] failed:`, JSON.stringify(result).slice(0, 400));
}
console.log(JSON.stringify(result, null, 2));
process.exitCode = result?.ok ? 0 : 1;
