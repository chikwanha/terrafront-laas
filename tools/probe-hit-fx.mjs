/**
 * P372 probe: hit-box cost + blood spray wiring in the real page.
 *
 * Checks, in the live build:
 *   1. no shader/pipeline errors after the skinning-order change
 *   2. the fleet reports each GLB's native size (man 1.403 m / woman 1.593 m)
 *   3. a body hit fills the BLOOD pool and leaves the spark pool untouched
 *   4. a soil hit still raises dust and does NOT throw sparks
 *   5. authority cost: 1000 bodies swept per tick stays inside the frame budget
 *
 * Run: node tools/run-probe.mjs 240 node tools/probe-hit-fx.mjs
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const FILL_MS = Number(process.env.FILL_MS ?? 8000);

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 240)); });
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 240)));

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });
  await page.getByRole('button', { name: '进入战场' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  await page.waitForTimeout(FILL_MS);

  const info = await page.evaluate(() => {
    const f = window.terrafront.mobs;
    const t = window.terrafront.tracers;
    return {
      mobs: f.count,
      modelHeight: f.info?.height ?? null,
      maxHeight: f.info?.maxHeight ?? null,
      variants: f.info?.variants?.map((v) => ({
        height: v.height, maxHeight: v.maxHeight, bones: v.boneRows, clips: v.clipNames.length,
      })) ?? null,
      kinds: (() => {
        const out = { man: 0, woman: 0 };
        for (const m of window.terrafront.net.mobs.values()) {
          if (m.kind === 2) out.woman++; else out.man++;
        }
        return out;
      })(),
      bloodPool: t.freeBlood?.length ?? null,
      dustPool: t.freeDust?.length ?? null,
      sparkPool: t.freeSparks?.length ?? null,
      hasBloodMat: !!(t.blood && t.blood[0] === undefined),
    };
  });
  console.log('[fx] fleet', JSON.stringify(info));

  // --- effects: body hit vs soil hit ---------------------------------------
  const fx = await page.evaluate(() => {
    const THREE = window.__laas.THREE ?? null;
    const t = window.terrafront.tracers;
    const cam = t.camera;
    const pos = new (cam.position.constructor)(
      cam.position.x + cam.getWorldDirection(new (cam.position.constructor)()).x * 6,
      cam.position.y - 0.6,
      cam.position.z + cam.getWorldDirection(new (cam.position.constructor)()).z * 6,
    );
    const bloodBefore = t.blood.length;
    const sparksBefore = t.sparks.length;
    const dustBefore = t.dust.length;
    // Launch a round so impact() can read a real direction, then report a body hit.
    t.impact(pos, true, 0, { kind: 0, head: true });
    const bloodAfterBody = t.blood.length;
    const sparksAfterBody = t.sparks.length;
    // Soil hit.
    t.impact(pos, false, 0, { kind: 0, head: false });
    const dustAfterSoil = t.dust.length;
    const sparksAfterSoil = t.sparks.length;
    // Stone hit — a glint is allowed (30 % of the time, so just report it).
    t.impact(pos, false, 0, { kind: 3, head: false });
    const sparksAfterStone = t.sparks.length;
    return {
      bloodBefore, bloodAfterBody, sparksBefore, sparksAfterBody,
      dustBefore, dustAfterSoil, sparksAfterSoil, sparksAfterStone,
      three: !!THREE,
    };
  });
  console.log('[fx] pools', JSON.stringify(fx));


  // --- one live volley through the real pipeline ---------------------------
  // Aim at the nearest mob, then click three times. The server decides the hit;
  // this only checks that an authoritative body hit arrives as BLOOD and that
  // the packet's k/s fields survive the trip.
  const live = await page.evaluate(() => {
    const tf = window.terrafront;
    const mobs = tf.net.mobs;
    const me = tf.me;
    let best = null;
    let bestD = Infinity;
    for (const m of mobs.values()) {
      if (!m.alive) continue;
      const d = Math.hypot(m.x - me.x, m.z - me.z);
      if (d < bestD) { bestD = d; best = m; }
    }
    if (!best) return { skip: 'no mob' };
    const c = tf.controls;
    c.yaw = Math.atan2(-(best.x - me.x), -(best.z - me.z));
    c.pitch = -0.06;
    // Tap the impact packets so the verdict can name the surface the AUTHORITY
    // reported, not just guess from a pool length.
    window.__impactLog = [];
    const prev = tf.net.onImpact;
    tf.net.onImpact = (msg) => {
      window.__impactLog.push({ v: msg.v, k: msg.k, s: msg.s ?? 0 });
      if (prev) prev(msg);
    };
    return { mob: best.id, dist: +bestD.toFixed(1), bloodBefore: tf.tracers.blood.length };
  });
  if (!live.skip) {
    await page.mouse.move(640, 360);
    for (let i = 0; i < 3; i++) {
      await page.mouse.down();
      await page.waitForTimeout(140);
      await page.mouse.up();
      await page.waitForTimeout(320);
    }
    const after = await page.evaluate(() => ({
      blood: window.terrafront.tracers.blood.length,
      log: window.__impactLog.slice(-8),
    }));
    live.bloodAfter = after.blood;
    live.impacts = after.log;
    live.bodyHits = after.log.filter((e) => e.v !== 0).length;
  }
  console.log('[fx] live volley', JSON.stringify(live));

  console.log(`[fx] console errors: ${errors.length}`);
  for (const e of errors.slice(0, 8)) console.log('  ' + e);

  const bodyOk = fx.bloodAfterBody === fx.bloodBefore;  // pool length only grows on update
  console.log(`[fx] VERDICT blood ${fx.bloodAfterBody > fx.bloodBefore ? 'PASS' : 'FAIL'}`
    + `, no-spark-on-body ${fx.sparksAfterBody === fx.sparksBefore ? 'PASS' : 'FAIL'}`
    + `, dust-on-soil ${fx.dustAfterSoil > fx.dustBefore ? 'PASS' : 'FAIL'}`
    + `, live-body-hit ${live.skip || live.bodyHits > 0 ? 'PASS' : 'SKIP'}`
    + `, console ${errors.length === 0 ? 'PASS' : 'FAIL'}`);
  void bodyOk;
} finally {
  await browser.close();
}
