/**
 * P268 boundary walk probe: sprint outward from spawn until the disc clamp
 * stops the body, logging the mist strength the game computes each step.
 *
 *   node tools/probe-boundary-walk.mjs
 *
 * Also shoots the forced-mist ramp (__edgeFogForce) from the interior, because
 * the real ramp only exists 320–470 m from the world axis.
 *
 * RETRIES: this machine's D3D12/Dawn pair intermittently reports
 * DXGI_ERROR_DEVICE_HUNG on boot (reproduced on untouched builds — it is an
 * environment flake, not the change under test). The probe relaunches until a
 * run survives past the first second.
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 5);
// NOON=1 pins the room clock to 12:00 for the shots (dusk fog reads as sun
// glare, which makes density impossible to judge) and restores it afterwards.
const NOON = process.env.NOON === '1';
// SKIP_WALK=1 shoots only the forced ramp (the walk leg is the slow part).
const SKIP_WALK = process.env.SKIP_WALK === '1';
// Q=... extra query params (e.g. ablate=taa) and SETTLE=frames for the ramp
// shots: TRAA needs ~60 frames to converge on a full-screen colour change, so
// 10 frames screenshots a half-blended history and lies about coverage.
const Q = process.env.Q ? `&${process.env.Q}` : '';
const SETTLE = Number(process.env.SETTLE ?? 10);
mkdirSync('.shots', { recursive: true });

const shotPath = (name) => `.shots/boundary-${stamp}-${name}.png`;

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

  await page.goto(`${URL_BASE}/?preset=low${Q}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 300; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready))) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(1200);
  const ready = await page.evaluate(() => Boolean(window.__laas?.ready));
  const fatal = await page.evaluate(() => Boolean(window.__laas?.error));
  if (!ready || fatal) {
    const err = await page.evaluate(() => window.__laas?.error);
    return done({ ok: false, attempt: n, err });
  }

  // The copied HUD boots behind the "进入战场" modal — dismiss it or every
  // screenshot is a dimmed overlay, not the scene.
  await page.click('#play');
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__laas.settle?.(30));
  await page.mouse.click(512, 300); // focus, or rAF stays throttled
  let savedClock = null;
  if (NOON) {
    savedClock = await page.evaluate(() => {
      const t = window.__laasStats?.dayNight ?? null;
      window.terrafront.net.sendTime({ h: 12, s: 0 });
      window.__laas.onTimePacket = window.__laas.onTimePacket ?? null;
      return t;
    });
    await page.waitForTimeout(2500);
    await page.evaluate(() => window.__laas.settle?.(20));
  }

  const shots = [];
  const forced = [];
  const shot = async (name) => {
    await page.screenshot({ path: shotPath(name) });
    shots.push(shotPath(name));
  };

  // 1) forced ramp from the interior — the only way to see intermediate values
  // without a 40 s walk
  for (const f of [0, 0.35, 0.6, 0.85, 1.0]) {
    await page.evaluate((v) => {
      if (v === 0) delete window.__edgeFogForce;
      else window.__edgeFogForce = v;
    }, f);
    await page.evaluate((n) => window.__laas.settle?.(n), SETTLE);
    forced.push({ f, edge: await page.evaluate(() => window.__edgeFogValue) });
    await shot(`ramp-${String(f).replace('.', '')}`);
  }
  await page.evaluate(() => {
    delete window.__edgeFogForce;
  });
  await page.evaluate(() => window.__laas.settle?.(4));

  const midShotsCrash = await page.evaluate(() => window.__laas?.error ?? null);
  if (midShotsCrash) {
    return done({ ok: false, attempt: n, err: String(midShotsCrash).slice(0, 90), shots });
  }
  if (SKIP_WALK) {
    return done({ ok: true, attempt: n, shots, forced, errors: errors.slice(0, 6) });
  }

  // 2) face away from the world axis, then sprint until the clamp stops us
  const start = await page.evaluate(() => {
    const c = window.__laasDbg.engine.camera.position;
    const r = Math.hypot(c.x, c.z);
    const yaw = Math.atan2(-c.x / r, -c.z / r);
    window.__laas.setPose({ p: [c.x, c.y, c.z], yaw, pitch: 0 });
    return { camR: r, yaw };
  });

  await page.keyboard.down('Shift');
  await page.keyboard.down('w');
  const trace = [];
  let stall = 0;
  let last = start.camR;
  for (let i = 0; i < 140; i++) {
    await page.waitForTimeout(500);
    const s = await page.evaluate(() => {
      const c = window.__laasDbg.engine.camera.position;
      return {
        camR: Math.hypot(c.x, c.z),
        edge: window.__edgeFogValue,
        fps: window.__laas.stats?.fps,
      };
    });
    trace.push(s);
    if (Math.abs(s.camR - last) < 0.25) stall += 1;
    else stall = 0;
    last = s.camR;
    if (stall >= 6 || s.edge > 0.985) break;
    if (await page.evaluate(() => Boolean(window.__laas?.error))) break;
  }
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  await page.evaluate(() => window.__laas.settle?.(6));
  await shot('walk-final');

  const crashed = await page.evaluate(() => window.__laas?.error ?? null);
  if (crashed) {
    // A mid-run TDR invalidates the shots (the last frames are the fatal
    // overlay) — treat it as a failed attempt and relaunch.
    return done({ ok: false, attempt: n, err: String(crashed).slice(0, 120), samples: trace.length });
  }
  const end = trace[trace.length - 1] ?? start;
  const step = (k) =>
    trace.filter((_, i) => i % k === 0).map((t) => `${t.camR.toFixed(0)}/${t.edge.toFixed(2)}`);
  return done({
    ok: true,
    attempt: n,
    start,
    end,
    samples: trace.length,
    // camR/edge every ~2.5 s
    trace: step(5),
    shots,
    errors: errors.slice(0, 6),
  });
}

let out = null;
for (let i = 1; i <= ATTEMPTS; i++) {
  out = await attempt(i);
  if (out.ok) break;
  await new Promise((r) => setTimeout(r, 1500));
}
console.log(JSON.stringify(out, null, 2));
if (!out?.ok) process.exit(1);
