/**
 * P297 playable-bound probe: the movement bound must sit on the playable
 * terrain edge (±PLAY_HALF = 1940, clamp margin 8 → body stops at ±1932).
 *
 *   node tools/run-probe.mjs 180 node tools/probe-play-bound.mjs
 *
 * LEGS (the chase boom trails the body, so "camera at ±1924" = "body on the
 * clamp"):
 *   A +x    teleport (1920,0)    sprint +x    → camera x ≥ 1924, fog ≈ 1
 *   B −x    teleport (-1920,0)   sprint −x    → camera x ≤ −1924
 *   C diag  teleport (1920,1920) sprint 45°   → camera x,z ≥ 1924 (square, not disc)
 *   D mid   teleport (600,0)     sprint +x    → moves ≥ 8 m       (old 470 wall gone)
 *
 * P297d: the server is authoritative, so a plain `teleport()` is snapped back
 * within a tick — the first run of this probe "measured" the spawn area
 * (before ≈ −221 instead of 1920) and every leg read edge = 0. The probe now
 * calls `terrafront.freezeTruth(true)` (the game's own QA switch that skips the
 * authority position correction) and REPORTS the teleport error, so a rejected
 * jump can never masquerade as a passing leg.
 *
 * RETRIES: this machine's D3D12/Dawn pair intermittently reports
 * DXGI_ERROR_DEVICE_HUNG on boot (reproduced on untouched builds). Relaunch
 * until a run survives.
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 4);
mkdirSync('.shots', { recursive: true });

const shotPath = (name) => `.shots/bound-${stamp}-${name}.png`;

async function attempt(n) {
  const browser = await chromium.launch({ channel: 'chromium', headless: false });
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 140));
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 140)}`));

  const done = async (payload) => {
    await browser.close();
    return payload;
  };

  await page.goto(`${URL_BASE}/?preset=low`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 300; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready))) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(800);
  if (!(await page.evaluate(() => Boolean(window.__laas?.ready)))) {
    return done({ ok: false, attempt: n, err: 'boot timeout', errors: errors.slice(0, 4) });
  }
  const fatal = await page.evaluate(() => window.__laas?.error ?? null);
  if (fatal) return done({ ok: false, attempt: n, err: String(fatal).slice(0, 120) });

  await page.click('#play');
  await page.waitForTimeout(500);
  await page.mouse.click(512, 300); // focus, or rAF stays throttled
  await page.evaluate(() => window.__laas.settle?.(8));

  // P297d: stop the authority correction from dragging the body back to spawn.
  const frozen = await page.evaluate(() => window.terrafront?.freezeTruth?.(true) ?? null);
  if (frozen !== true) {
    return done({ ok: false, attempt: n, err: `freezeTruth unavailable (${frozen})` });
  }

  const camPos = () => page.evaluate(() => {
    const c = window.__laasDbg.engine.camera.position;
    const b = window.__tf?.me ?? null;
    return {
      x: c.x,
      z: c.z,
      edge: window.__edgeFogValue ?? null,
      body: b ? [b.x, b.z] : null,
    };
  });

  /** teleport the body to (x,z), face the outward heading, sprint for ms. */
  const leg = async (label, x, z, heading, ms) => {
    const h = Math.hypot(heading[0], heading[1]) || 1;
    const yaw = Math.atan2(-heading[0] / h, -heading[1] / h);
    // teleport() writes the body xz AND the terrain height; the follow-up
    // setPose only needs the outward yaw (its own y is the camera height, which
    // the body settles onto in one frame).
    await page.evaluate(({ x, z, yaw }) => {
      window.terrafront.teleport(x, z);
      const cy = window.__laasDbg.engine.camera.position.y;
      window.__laas.setPose({ p: [x, cy, z], yaw, pitch: 0 });
    }, { x, z, yaw });
    await page.evaluate(() => window.__laas.settle?.(3));
    const before = await camPos();
    // how far off the requested jump we landed — a rejected teleport shows here
    const jumpErr = Math.hypot(before.x - x, before.z - z);

    await page.keyboard.down('Shift');
    await page.keyboard.down('w');
    await page.waitForTimeout(ms);
    await page.keyboard.up('w');
    await page.keyboard.up('Shift');
    await page.evaluate(() => window.__laas.settle?.(2));
    const after = await camPos();
    await page.screenshot({ path: shotPath(label) });
    return {
      label,
      before: [before.x.toFixed(1), before.z.toFixed(1)],
      after: [after.x.toFixed(1), after.z.toFixed(1)],
      body: after.body ? after.body.map((v) => v.toFixed(1)) : null,
      jumpErr: jumpErr.toFixed(1),
      moved: Math.hypot(after.x - before.x, after.z - before.z).toFixed(1),
      edge: after.edge,
    };
  };

  /**
   * P297e: a single spot can pin the capsule (a tree, a rock, or a KCC contact
   * after the teleport — the +x run at z=0 reported moved = 0.2 on a 2 deg
   * slope, i.e. it never started). Try the heading from a few offsets and keep
   * the first one that actually walks; the stalls are reported too, so a real
   * "wall at 1932" cannot hide behind the retry.
   */
  const legAt = async (label, cands, heading, ms) => {
    const tried = [];
    for (const [x, z] of cands) {
      const r = await leg(label, x, z, heading, ms);
      tried.push(r);
      if (Number(r.moved) >= 8) return { ...r, tried };
    }
    return { ...tried[tried.length - 1], tried };
  };

  const legs = [];
  legs.push(await legAt('plusx', [[1920, 0], [1920, 160], [1920, -160]], [1, 0], 6000));
  legs.push(await legAt('minusx', [[-1920, 0], [-1920, 160], [-1920, -160]], [-1, 0], 6000));
  legs.push(await legAt('diag', [[1920, 1920], [1900, 1900], [1910, 1870]], [1, 1], 6000));
  legs.push(await legAt('mid', [[600, 0], [600, 160]], [1, 0], 2500));

  const crashed = await page.evaluate(() => window.__laas?.error ?? null);
  if (crashed) {
    return done({ ok: false, attempt: n, err: String(crashed).slice(0, 120), legs });
  }

  const cheb = (l) => Math.max(Math.abs(Number(l.after[0])), Math.abs(Number(l.after[1]))).toFixed(1);
  const A = legs[0];
  const B = legs[1];
  const C = legs[2];
  const D = legs[3];
  const jumpOk = legs.every((l) => Number(l.jumpErr) <= 30);
  const checks = {
    // a rejected teleport invalidates every reading below it
    teleportHeld: jumpOk,
    // camera trails the body by the boom (~5 m), so 1924 = "body on the clamp"
    plusxReached: Number(A.after[0]) >= 1924,
    minusxReached: Number(B.after[0]) <= -1924,
    diagSquareReached: Math.min(Number(C.after[0]), Number(C.after[1])) >= 1924,
    fogAtBoundary: (A.edge ?? 0) >= 0.9,
    // 470 was the old disc wall; the body must still be moving past it
    oldWallGone: Number(D.moved) >= 8,
  };

  return done({
    ok: true,
    attempt: n,
    checks,
    legs,
    cheb: { A: cheb(A), B: cheb(B), C: cheb(C), D: cheb(D) },
    shots: ['plusx', 'minusx', 'diag', 'mid'].map(shotPath),
    errors: errors.slice(0, 6),
  });
}

const out = [];
for (let i = 1; i <= ATTEMPTS; i++) {
  const r = await attempt(i);
  out.push(r);
  if (r.ok) break;
  console.error(`attempt ${i} failed: ${r.err}`);
}
console.log(JSON.stringify(out.length === 1 ? out[0] : { attempts: out }, null, 2));
