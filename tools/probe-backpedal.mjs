/**
 * P392 backpedal probe: drive the REAL client with the keyboard and measure
 * ground speed forward vs backward vs side-step.
 *
 *   node tools/run-probe.mjs 180 node tools/probe-backpedal.mjs
 *
 * Why a browser probe at all: the number lives in `shared/movement.js`, which
 * both the client's prediction and the server's authority run, so a pure node
 * step (`test-wade-limit` style) only proves the math. This walks the actual
 * input path — controls -> passInput -> stepPlayer -> prediction -> camera — and
 * would catch a wiring mistake (a `yaw` that never reaches the packet, say)
 * that the node test cannot.
 *
 * SLOPE IS THE WHOLE DIFFICULTY. First run of this probe read 2.148 forward /
 * 0.580 back, which is not the backpedal tax at all — it is the UE-style slope
 * curve (uphill 0.45x, downhill 1.4x) sampled on a hillside. So the probe
 * searches a genuinely flat, dry runway with `__laas.groundProbe` first, and
 * every leg starts from the SAME point so all three measure the same patch of
 * ground.
 *
 * Expectation: forward ~PLAYER_SPEED (1.8), back ~half (~0.9), side ~1.8.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 4);
const HOLD_MS = 3000;
const SAMPLE_MS = 100;
const RUN = 6;          // metres of runway that must stay dry
/**
 * SLOPE IS THE WHOLE DIFFICULTY, and flat ground does not exist here (the
 * terrain is procedural; a 0.15 m search over +/-5 m found NOTHING within
 * 240 m). So the probe does not chase flatness — it cancels the slope instead:
 *
 *   leg A  yaw Y      + W   ->  v * s(+)
 *   leg B  yaw Y+180  + W   ->  v * s(-)      same strip, opposite direction
 *   leg C  yaw Y      + S   ->  (v/2) * s(-)  same direction as B
 *
 * B and C cross the same ground the same way, so `C / B` is the backpedal tax
 * with the hill divided out (P417: the tax is SHELVED, so it must read 1.0; it
 * read 0.5 while `BACKPEDAL_FACTOR` was 0.5), and `A` vs `B` reports how much
 * hill the spot actually has (they differ only by slope).
 */
const FLAT_TOL = 0.6;

async function attempt(n) {
  const browser = await chromium.launch({ channel: 'chromium', headless: false, args: ['--use-angle=d3d11'] });
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 160)}`));
  const done = async (payload) => { await browser.close(); return payload; };

  await page.goto(`${BASE}/?preset=low`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 240; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready || window.__laas?.error))) break;
    await page.waitForTimeout(500);
  }
  const err = await page.evaluate(() => window.__laas?.error ?? null);
  if (err) return done({ ok: false, attempt: n, err: String(err).slice(0, 140) });

  await page.click('#play');
  await page.waitForTimeout(800);
  await page.mouse.click(512, 300); // focus, or the keyboard and rAF stay throttled
  await page.evaluate(() => window.__laas.settle?.(20));

  // Flat, dry runway along +X near the spawn (the search spirals out from the
  // camera so it never lands in the lake or on a karst tower).
  const spot = await page.evaluate(({ run, tol }) => {
    const g = window.__laas.getPose();
    const probe = window.__laas.groundProbe;
    if (!probe) return null;
    let best = null;
    for (let r = 0; r <= 240 && !best; r += 6) {
      for (let k = 0; k < 8 && !best; k++) {
        const ang = (k / 8) * Math.PI * 2;
        const x = Math.round(g.p[0] + Math.cos(ang) * r);
        const z = Math.round(g.p[2] + Math.sin(ang) * r);
        const h0 = probe(x, z);
        if (h0.ground < h0.water + 1.5) continue; // dry ground only
        // Both ways along both axes: the back leg walks the same strip in the
        // opposite direction, so a one-way flat check would still leave a
        // gradient that taxes one leg and boosts the other.
        let ok = true;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          for (let d = 1; d <= run && ok; d++) {
            const h = probe(x + dx * d, z + dz * d);
            if (h.ground < h.water + 1.5 || Math.abs(h.ground - h0.ground) > tol) ok = false;
          }
        }
        if (ok) best = { x, z, ground: h0.ground };
      }
    }
    return best;
  }, { run: RUN, tol: FLAT_TOL });
  if (!spot) return done({ ok: false, attempt: n, err: 'no flat dry runway found' });

  // W runs along +X for this yaw (forwardOf = (-sin, -cos)).
  const YAW = -Math.PI / 2;
  const place = async (yaw = YAW) => {
    await page.evaluate(({ s, v }) => {
      window.__laas.setPose({ p: [s.x, s.ground, s.z], yaw: v, pitch: 0 });
    }, { s: spot, yaw });
    await page.waitForTimeout(500); // let the server accept the position and the boom settle
  };
  const pose = () => page.evaluate(() => {
    const g = window.__laas.getPose();
    return { x: g.p[0], z: g.p[2] };
  });

  /** Hold one key from the runway start, report the settled tail's speed. */
  const walk = async (key, yaw = YAW) => {
    await place(yaw);
    const p0 = await pose();
    await page.keyboard.down(key);
    const samples = [];
    const t0 = Date.now();
    while (Date.now() - t0 < HOLD_MS) {
      await page.waitForTimeout(SAMPLE_MS);
      const p = await pose();
      samples.push({ t: Date.now() - t0, x: p.x, z: p.z });
    }
    await page.keyboard.up(key);
    await page.waitForTimeout(800);
    const tail = samples.filter((s) => s.t > HOLD_MS - 1200);
    if (tail.length < 3) return NaN;
    const a = tail[0];
    const b = tail[tail.length - 1];
    const dt = (b.t - a.t) / 1000;
    // Sanity: the body must actually have travelled (a teleport-reset or a
    // blocked body would otherwise read 0 and look like a pass).
    if (Math.hypot(b.x - p0.x, b.z - p0.z) < 0.5) return NaN;
    return Math.hypot(b.x - a.x, b.z - a.z) / dt;
  };

  const fwdA = await walk('w');
  const fwdB = await walk('w', YAW + Math.PI);   // same strip, other way
  const back = await walk('s');                  // same way as fwdB
  const side = await walk('a');

  const crash = await page.evaluate(() => window.__laas?.error ?? null);
  // The tax, with the hill divided out: B and C both travel -X over the same
  // ground, so C / B is the pure backpedal factor.
  const ratio = back / fwdB;
  return done({
    ok: !crash,
    attempt: n,
    err: crash ? String(crash).slice(0, 140) : null,
    spot,
    fwdA,
    fwdB,
    back,
    side,
    ratio,
    errors: errors.slice(0, 6),
  });
}

let out = null;
for (let i = 1; i <= ATTEMPTS; i++) {
  out = await attempt(i);
  if (out.ok && Number.isFinite(out.fwdA) && out.fwdA > 0.5) break;
  await new Promise((r) => setTimeout(r, 1500));
}

const f = (v) => (Number.isFinite(v) ? v.toFixed(3) : String(v));
console.log(`[P392] spot ${out.spot ? `${out.spot.x},${out.spot.z}` : '-'} · `
  + `fwd ${f(out.fwdA)} / fwd-rev ${f(out.fwdB)} / back ${f(out.back)} / side ${f(out.side)} m/s`);
console.log(`[P417] backpedal tax (hill cancelled) = ${f(out.ratio)} (want ${1})`);
if (out.err) console.log(`attempt error: ${out.err}`);
if (out.errors?.length) console.log(`console errors: ${out.errors.length} -> ${out.errors[0]}`);
const bad = [];
// The tax is the assertion that matters; the raw legs are only printed for the
// record, since a hillside legitimately moves them (that is what backA/backB show).
// P417: the tax is shelved (`BACKPEDAL_FACTOR = 1`), so walking backwards must
// now cost the SAME as walking forward — the reverse leg is the hill-cancelled
// forward leg, so the ratio is the factor itself.
if (!(out.ratio > 0.9 && out.ratio < 1.1)) bad.push(`tax ${f(out.ratio)} (want 1.0 +/-0.1 — the tax is shelved)`);
if (!(out.side / out.fwdA > 0.9 && out.side / out.fwdA < 1.1)) {
  bad.push(`side ${f(out.side)} vs fwd ${f(out.fwdA)} (side-step must NOT be taxed)`);
}
if (bad.length) {
  console.log(`FAIL: ${bad.join('; ')}`);
  process.exit(1);
}
console.log('PASS');
