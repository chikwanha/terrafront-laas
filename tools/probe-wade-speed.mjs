/**
 * Wading drag probe (P352) — measures the REAL travel speed on dry ground, in
 * shin-deep water and in waist-deep water, by holding W and reading the
 * authority-echoed position.
 *
 *   node tools/probe-wade-speed.mjs
 *
 * The drag lives in `shared/movement.js`, so the client predicts with it and
 * the server applies the same curve. What must be true is (a) water is
 * measurably slower than dry ground, (b) deeper is slower, (c) the sprint
 * bonus disappears by the knee. Nothing here asserts an exact number — the
 * curve is a design choice, the ORDERING is the contract.
 *
 * Spot selection matters more than it looks: the deep pools on this map are
 * only a few metres across, so a blind "hold W for 2 s" walks straight out of
 * them and measures dry ground. Each spot therefore has to offer a straight
 * 5 m run that stays in band, and the probe walks ALONG it by setting the
 * camera yaw. The first version of this probe picked the disc edge as "dry"
 * (where clampToWorld pins the body) and a 2 m pool as "shin" — both produced
 * numbers that said nothing about the drag.
 *
 * Env: BASE_URL (default http://localhost:8791), ATTEMPTS (default 3).
 */
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 3);

async function attempt(n) {
  const browser = await chromium.launch({ channel: 'chromium', headless: false });
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 160)}`));
  const done = async (p) => { await browser.close(); return p; };

  await page.goto(`${URL_BASE}/?preset=low`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 300; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready))) break;
    await page.waitForTimeout(500);
  }
  await page.click('#play');
  await page.waitForTimeout(500);
  await page.mouse.click(512, 288);
  await page.evaluate(() => window.__laas.settle?.(30));
  await page.evaluate(() => window.terrafront.freezeTruth(true));

  // Dense scan of the CPU mirror of the water grid. `lo`/`hi` are the depth
  // band; a spot only counts if a straight 5 m run in one of 8 directions
  // stays inside it. `maxR` keeps the dry spot away from the play-disc edge,
  // where clampToWorld pins the body and the measured speed is 0.
  const spots = await page.evaluate(() => {
    const hf = window.__laasDbg?.engine?.heightfield;
    if (!hf) return null;
    const depthAt = (x, z) => hf.waterYAtCpu(x, z) - hf.heightAtCpu(x, z);
    const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]];
    const find = (lo, hi, maxR) => {
      for (let z = -maxR; z <= maxR; z += 2) {
        for (let x = -maxR; x <= maxR; x += 2) {
          if (Math.hypot(x, z) > maxR) continue;
          const d = depthAt(x, z);
          if (d < lo || d > hi) continue;
          for (const [dx, dz] of DIRS) {
            let ok = true;
            for (let k = 1; k <= 5 && ok; k++) {
              const dd = depthAt(x + dx * k, z + dz * k);
              if (dd < lo || dd > hi) ok = false;
            }
            if (ok) return { x, z, depth: +d.toFixed(2), dir: [dx, dz] };
          }
        }
      }
      return null;
    };
    return {
      dry: find(-9, -0.6, 300),
      shin: find(0.25, 0.45, 440),
      waist: find(0.8, 1.5, 440),
    };
  });
  if (!spots?.dry || !spots?.shin || !spots?.waist) {
    return done({ ok: false, attempt: n, err: 'spot not found', spots });
  }

  const measure = async (spot, sprint) => {
    await page.evaluate(({ x, z, dir }) => {
      window.terrafront.teleport(x, z);
      // forwardOf(yaw) = (-sin, -cos): face the run we validated.
      window.terrafront.controls.yaw = Math.atan2(-dir[0], -dir[1]);
    }, spot);
    await page.waitForTimeout(500);
    await page.keyboard.down('KeyW');
    if (sprint) await page.keyboard.down('ShiftLeft');
    await page.waitForTimeout(800); // reach steady state
    const a = await page.evaluate(() => {
      const m = window.terrafront.me;
      const hf = window.__laasDbg.engine.heightfield;
      return { x: m.x, z: m.z, t: performance.now(), d: hf.waterYAtCpu(m.x, m.z) - m.y };
    });
    await page.waitForTimeout(1200);
    const b = await page.evaluate(() => {
      const m = window.terrafront.me;
      const hf = window.__laasDbg.engine.heightfield;
      return { x: m.x, z: m.z, t: performance.now(), d: hf.waterYAtCpu(m.x, m.z) - m.y };
    });
    await page.keyboard.up('KeyW');
    if (sprint) await page.keyboard.up('ShiftLeft');
    await page.waitForTimeout(400);
    return {
      speed: +(Math.hypot(b.x - a.x, b.z - a.z) / ((b.t - a.t) / 1000)).toFixed(3),
      depthStart: +a.d.toFixed(2),
      depthEnd: +b.d.toFixed(2),
    };
  };

  const walkDry = await measure(spots.dry, false);
  const walkShin = await measure(spots.shin, false);
  const walkWaist = await measure(spots.waist, false);
  const sprintDry = await measure(spots.dry, true);
  const sprintShin = await measure(spots.shin, true);

  const fatal = errors.filter((e) => /DXGI_ERROR_DEVICE_HUNG|device lost|validation|TSL/i.test(e));
  return done({
    ok: fatal.length === 0
      && walkDry.speed > 1.2
      && walkShin.speed < walkDry.speed * 0.95
      && walkWaist.speed < walkShin.speed
      && sprintShin.speed < sprintDry.speed * 0.8,
    attempt: n,
    spots,
    stats: { walkDry, walkShin, walkWaist, sprintDry, sprintShin },
    errors,
  });
}

let last = null;
for (let n = 1; n <= ATTEMPTS; n++) {
  last = await attempt(n);
  if (last.ok) break;
  console.error(`attempt ${n} failed:`, JSON.stringify(last).slice(0, 600));
}
console.log(JSON.stringify(last, null, 2));
