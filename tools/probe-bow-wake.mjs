/**
 * Bow-wake probe — is the wake a V or a row of rings?
 *
 *   node tools/probe-bow-wake.mjs
 *
 * `probe-wade-beauty.mjs` frames the FEET from a low camera, which is the right
 * view for spray and foam lace but the wrong one for wake geometry: a bow wave
 * is a plan-view shape. This probe puts the camera high behind the body
 * (orbitPitch 1.0 rad, an additive camera-only offset — it never touches the
 * aim or the authority pitch), walks a straight wet corridor, and tiles the
 * whole frame so both arms are in shot.
 *
 * It also picks its own corridor: a start point plus a heading along which the
 * water stays between DEPTH_MIN and DEPTH_MAX for RUN metres, so the walk does
 * not leave the water halfway through and the speed stays roughly constant
 * (which is what fixes the Mach angle).
 *
 * Output: `.shots/bow-<stamp>-sheet.png` + raw frames in `.shots/bow-<stamp>-raw/`.
 * Env: BASE_URL (default http://localhost:8791), ATTEMPTS (default 3),
 *      DEPTH_MIN / DEPTH_MAX (default 0.2 / 0.8), RUN (default 14).
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const QUERY = process.env.QUERY ?? '';
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 3);
const DEPTH_MIN = Number(process.env.DEPTH_MIN ?? 0.2);
const DEPTH_MAX = Number(process.env.DEPTH_MAX ?? 0.8);
const RUN = Number(process.env.RUN ?? 14);
const COLS = 3;
const TILE = { width: 640, height: 360 };
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync('.shots', { recursive: true });
const rawDir = `.shots/bow-${stamp}-raw`;
mkdirSync(rawDir, { recursive: true });

async function attempt(n) {
  const browser = await chromium.launch({ channel: 'chromium', headless: false });
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 160)}`));
  const done = async (payload) => {
    await browser.close();
    return payload;
  };

  await page.goto(`${URL_BASE}/?preset=low${QUERY}`, { waitUntil: 'domcontentloaded' });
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

  // Pin the clock to late morning (see probe-wade-beauty: a probe launched at
  // dusk otherwise shoots a black frame).
  await page.evaluate(() => {
    window.terrafront.net.sendTime({ h: 11, s: 0, a: false });
    window.__laas.onTimePacket?.({
      h: 11, s: 0, lat: Number.NaN, d: Number.NaN, a: 0, az: Number.NaN, el: Number.NaN,
    });
  });
  await page.waitForTimeout(9000);

  // Longest straight wet corridor inside the play disc, along -Z.
  //
  // The heading is FIXED to -Z on purpose: forward is aimOf(yaw) = (-sin yaw,
  // -cos yaw) and the authority owns the yaw the body actually walks along, so
  // writing `controls.yaw` from the probe only turns the camera — the first run
  // of this probe set yaw for a -X corridor and the body walked out of the
  // lake along -Z anyway. The default spawn yaw is 0, i.e. -Z.
  const corridor = await page.evaluate(
    ({ dMin, dMax, run }) => {
      const hf = window.__laasDbg?.engine?.heightfield;
      if (!hf) return null;
      const depthAt = (x, z) => hf.waterYAtCpu(x, z) - hf.heightAtCpu(x, z);
      let best = null;
      for (let r = 15; r < 230; r += 4) {
        for (let a = 0; a < 32; a++) {
          const th = (a / 32) * Math.PI * 2;
          const x0 = Math.cos(th) * r;
          const z0 = Math.sin(th) * r;
          const dx = 0;
          const dz = -1;
          let len = 0;
          for (let s = 0; s <= run; s += 0.5) {
            const d = depthAt(x0 + dx * s, z0 + dz * s);
            if (d < dMin || d > dMax) break;
            len = s;
          }
          if (!best || len > best.len) best = { x: x0, z: z0, dx, dz, len };
        }
      }
      return best;
    },
    { dMin: DEPTH_MIN, dMax: DEPTH_MAX, run: RUN },
  );
  if (!corridor || corridor.len < 6) {
    return done({ ok: false, attempt: n, err: 'no wet corridor', corridor });
  }

  await page.evaluate(() => window.terrafront.freezeTruth(true));
  await page.evaluate(({ x, z }) => window.terrafront.teleport(x, z), corridor);
  // `orbitLatched` is the only way to HOLD the orbit offset: without it
  // input.ts decays orbitYaw/orbitPitch back to 0 in ~70 ms when Alt is not
  // held, so a one-shot assignment never survives to the first frame.
  await page.evaluate(() => {
    const c = window.terrafront.controls;
    c.orbitLatched = true;
    c.orbitYaw = 0;
    c.orbitPitch = 1.0;
  });
  await page.waitForTimeout(400);
  // let the teleport artifact die out of the field
  await page.waitForTimeout(8000);

  const frames = [];
  const trail = [];
  const sample = () =>
    page.evaluate(() => {
      const hf = window.__laasDbg.engine.heightfield;
      const me = window.terrafront.me;
      return {
        t: +performance.now().toFixed(0),
        x: +me.x.toFixed(2),
        z: +me.z.toFixed(2),
        y: +me.y.toFixed(2),
        depth: +(hf.waterYAtCpu(me.x, me.z) - me.y).toFixed(2),
        pitch: +window.terrafront.controls.orbitPitch.toFixed(2),
        // movement plumbing — a probe that silently never walked once cost a
        // whole run before these were logged
        w: window.terrafront.controls.keys.has('KeyW'),
        move: window.terrafront.controls.move,
        locked: window.terrafront.controls.locked,
        vx: +me.vx.toFixed(2),
        vz: +me.vz.toFixed(2),
      };
    });
  const shoot = async (tag) => {
    const buf = await page.screenshot();
    const file = `${rawDir}/${String(frames.length).padStart(2, '0')}-${tag}.png`;
    await sharp(buf).toFile(file);
    frames.push(file);
    trail.push({ tag, ...(await sample()) });
    return file;
  };
  await shoot('still');

  // Re-take focus right before the walk. One run of this probe never moved:
  // the long waits between the initial click and the key press are enough for
  // the canvas to lose focus, and W then goes nowhere.
  await page.mouse.click(512, 288);
  await page.waitForTimeout(150);
  await page.keyboard.down('KeyW');
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(220);
    await shoot(`w${i}`);
  }
  await page.keyboard.up('KeyW');
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(500);
    await shoot(`tail${i}`);
  }

  const stats = await page.evaluate(() => ({
    ripple: window.terrafront.rippleStats(),
    me: window.terrafront.me ?? null,
    speed: window.terrafront.speed ?? null,
  }));

  const tiles = await Promise.all(
    frames.map((f) => sharp(f).resize(TILE.width, TILE.height).toBuffer()),
  );
  const rows = Math.ceil(tiles.length / COLS);
  const sheet = sharp({
    create: {
      width: TILE.width * COLS,
      height: TILE.height * rows,
      channels: 3,
      background: '#000',
    },
  });
  const out = `.shots/bow-${stamp}-sheet.png`;
  await sheet
    .composite(
      tiles.map((input, i) => ({
        input,
        left: (i % COLS) * TILE.width,
        top: Math.floor(i / COLS) * TILE.height,
      })),
    )
    .png()
    .toFile(out);

  const fatal = errors.filter((e) => /DXGI_ERROR_DEVICE_HUNG|device lost|validation|TSL/i.test(e));
  return done({ ok: fatal.length === 0, attempt: n, corridor, stats, trail, sheet: out, rawDir, errors });
}

let last = null;
for (let n = 1; n <= ATTEMPTS; n++) {
  last = await attempt(n);
  if (last.ok) break;
  console.error(`attempt ${n} failed:`, JSON.stringify(last).slice(0, 400));
}
console.log(JSON.stringify(last, null, 2));
