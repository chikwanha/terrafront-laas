/**
 * Wading beauty probe — captures what the owner actually sees while walking
 * through shallow water, as a CONTACT SHEET of cropped frames.
 *
 *   node tools/probe-wade-beauty.mjs            # both phases
 *   PHASE=gait node tools/probe-wade-beauty.mjs # only the walking phase
 *
 * Why this exists: `probe-foot-ripple.mjs` is a NUMBERS probe — it asserts the
 * compute ran and the burst landed on the foot, then screenshots AFTER the
 * walk has stopped, by which time the field has decayed and the frame shows a
 * calm lake. Aesthetics cannot be judged from that. This probe instead
 * captures a frame every ~150 ms DURING the wade and tiles them, so a single
 * image shows the whole evolution of the wake, the foam trail and the spray.
 *
 * Two phases:
 *   study — a deterministic burst fired at a fixed point in front of the body
 *           (QA hook `splashSpawn`), captured every 60 ms. Use it to judge the
 *           splash layer itself without gait noise.
 *   gait  — hold W through the water, captured every 150 ms. This is the real
 *           thing: wake + foam + per-footfall spray.
 *
 * Output: `.shots/wade-<stamp>-<phase>.png` (contact sheet) plus the raw
 * frames in `.shots/wade-<stamp>-raw/`. The camera is orbited down a little
 * so the feet and the water around them fill the crop.
 *
 * Env: BASE_URL (default http://localhost:8791), ATTEMPTS (default 4),
 *      PHASE (study|gait|both), DEPTH_MIN / DEPTH_MAX (target water depth,
 *      default 0.25 / 0.6 — ankle to shin, where a footfall reads best).
 *
 * P355: the third `wet` phase (soaked-trousers A/B) was removed together with
 * the body wetness effect itself.
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const QUERY = process.env.QUERY ?? '';
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 4);
const PHASE = process.env.PHASE ?? 'both';
const DEPTH_MIN = Number(process.env.DEPTH_MIN ?? 0.25);
const DEPTH_MAX = Number(process.env.DEPTH_MAX ?? 0.6);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync('.shots', { recursive: true });
const rawDir = `.shots/wade-${stamp}-raw`;
mkdirSync(rawDir, { recursive: true });

/** crop window in source pixels (1024x576 viewport) — the feet + water around */
const CROP = { left: 262, top: 286, width: 500, height: 281 };
const COLS = 4;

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

  // Pin the clock to late morning and stop the auto advance. The room owns the
  // clock and it runs fast enough that a probe launched at dusk ends up
  // shooting a black frame — the first run of this probe did exactly that.
  await page.evaluate(() => {
    window.terrafront.net.sendTime({ h: 11, s: 0, a: false });
    window.__laas.onTimePacket?.({
      h: 11, s: 0, lat: Number.NaN, d: Number.NaN, a: 0, az: Number.NaN, el: Number.NaN,
    });
  });
  await page.waitForTimeout(9000); // sky-view rebake + IBL refresh

  // Shallow spot inside the play disc, from the CPU mirror of the same water
  // grid the renderer uses.
  const spot = await page.evaluate(
    ({ dMin, dMax }) => {
      const hf = window.__laasDbg?.engine?.heightfield;
      if (!hf) return null;
      const depthAt = (x, z) => hf.waterYAtCpu(x, z) - hf.heightAtCpu(x, z);
      let best = null;
      for (let r = 20; r < 240; r += 5) {
        for (let a = 0; a < 32; a++) {
          const th = (a / 32) * Math.PI * 2;
          const x = Math.cos(th) * r;
          const z = Math.sin(th) * r;
          const d = depthAt(x, z);
          if (d < dMin || d > dMax) continue;
          // prefer a spot with room to walk: check 6 m ahead stays wet
          let wet = 0;
          for (const [dx, dz] of [[6, 0], [-6, 0], [0, 6], [0, -6]]) {
            const dd = depthAt(x + dx, z + dz);
            if (dd > 0.05) wet++;
          }
          const score = wet * 10 - r * 0.01;
          if (!best || score > best.score) best = { x, z, depth: d, wet, score };
        }
        if (best && best.wet >= 3) break;
      }
      return best;
    },
    { dMin: DEPTH_MIN, dMax: DEPTH_MAX },
  );
  if (!spot) return done({ ok: false, attempt: n, err: 'no shallow-water spot found' });

  await page.evaluate(() => window.terrafront.freezeTruth(true));
  await page.evaluate(({ x, z }) => window.terrafront.teleport(x, z), spot);
  await page.waitForTimeout(400);

  // Look down at the feet. orbitPitch is an additive camera offset that does
  // NOT touch the aim/authority pitch, so the weapon pose stays legal.
  await page.evaluate(() => {
    const c = window.terrafront.controls;
    c.orbitPitch = 0.32;
  });
  await page.waitForTimeout(500);
  // let the field settle so the first captured frame is not a teleport artifact
  await page.waitForTimeout(7000);

  const frames = { study: [], gait: [] };
  const shoot = async (phase, tag) => {
    const buf = await page.screenshot();
    const file = `${rawDir}/${phase}-${String(frames[phase].length).padStart(2, '0')}-${tag}.png`;
    frames[phase].push(file);
    await sharp(buf).toFile(file);
    return file;
  };

  if (PHASE === 'study' || PHASE === 'both') {
    // Burst 1.5 m to the RIGHT of the body (not ahead of it): the camera sits
    // behind the player, so a burst in front is hidden by the torso while one
    // to the side lands in clear water inside the crop.
    await page.evaluate(() => {
      const s = window.terrafront.rippleStats();
      const c = window.terrafront.controls;
      const hf = window.__laasDbg.engine.heightfield;
      const x = s.centre[0] + Math.cos(c.yaw) * 1.5;
      const z = s.centre[1] - Math.sin(c.yaw) * 1.5;
      const waterY = hf.waterYAtCpu(x, z);
      window.terrafront.splashSpawn(x, waterY, z, 1.15);
      window.terrafront.rippleDrop(x, z, 0.5, -0.2);
    });
    for (let i = 0; i < 8; i++) {
      await shoot('study', `t${i}`);
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(2500);
  }

  if (PHASE === 'gait' || PHASE === 'both') {
    await page.keyboard.down('KeyW');
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(150);
      await shoot('gait', `t${i}`);
    }
    await page.keyboard.up('KeyW');
    // tail: the wake after the body has left
    for (let i = 0; i < 4; i++) {
      await page.waitForTimeout(350);
      await shoot('gait', `tail${i}`);
    }
  }

  const stats = await page.evaluate(() => ({
    ripple: window.terrafront.rippleStats(),
    splash: window.terrafront.splashStats(),
    pipes: window.__pipewatch ?? null,
  }));

  // ---- contact sheets ---------------------------------------------------------
  const sheets = [];
  for (const phase of Object.keys(frames)) {
    const list = frames[phase];
    if (!list.length) continue;
    const rows = Math.ceil(list.length / COLS);
    const tiles = await Promise.all(
      list.map((f) => sharp(f).extract(CROP).resize(CROP.width, CROP.height).toBuffer()),
    );
    const sheet = sharp({
      create: {
        width: CROP.width * COLS,
        height: CROP.height * rows,
        channels: 3,
        background: '#000',
      },
    });
    await sheet
      .composite(tiles.map((input, i) => ({ input, left: (i % COLS) * CROP.width, top: Math.floor(i / COLS) * CROP.height })))
      .png()
      .toFile(`.shots/wade-${stamp}-${phase}.png`);
    sheets.push(`.shots/wade-${stamp}-${phase}.png`);
  }

  const fatal = errors.filter((e) => /DXGI_ERROR_DEVICE_HUNG|device lost|validation|TSL/i.test(e));
  return done({
    ok: fatal.length === 0,
    attempt: n,
    spot,
    stats,
    sheets,
    rawDir,
    errors,
  });
}

let last = null;
for (let n = 1; n <= ATTEMPTS; n++) {
  last = await attempt(n);
  if (last.ok) break;
  console.error(`attempt ${n} failed:`, JSON.stringify(last).slice(0, 400));
}
console.log(JSON.stringify(last, null, 2));
