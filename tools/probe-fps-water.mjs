/**
 * Where did the frame time go after the water work (P349–P354)?
 *
 * The engine already resolves GPU timestamp queries every frame and puts them
 * in `__laas.stats.gpuPasses` (see core/Engine.ts), so this probe does NOT have
 * to guess: it reads the per-pass ms straight out of the running game.
 *
 * Cases, all in ONE page load so the camera/terrain cost is fixed:
 *   wading   — standing in shin-deep water: ripple field AWAKE (simulating +
 *              stamping every frame), water surface visible, splash idle.
 *   noWATER  — same moment, `water.group.visible = false`: isolates the six
 *              clipmap levels (fragment shader + 196k tris) from everything.
 *   dryAsleep— teleported onto dry land and left standing >SLEEP_S: the ripple
 *              field is asleep, so `compute` ms should collapse to the
 *              splash-only floor. Compare with `wading` for the sim cost.
 *
 * Run: node tools/probe-fps-water.mjs
 * Env: BASE_URL, DEPTH_MIN/DEPTH_MAX (default 0.25/0.5), VIEW (w=1024 h=576).
 */
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const DEPTH_MIN = Number(process.env.DEPTH_MIN ?? 0.25);
const DEPTH_MAX = Number(process.env.DEPTH_MAX ?? 0.5);
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: Number(process.env.VW ?? 1024), height: Number(process.env.VH ?? 576) } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });

  await page.goto(`${URL_BASE}/`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);
  await page.click('#play');
  await page.waitForTimeout(600);
  await page.mouse.click(Math.round(Number(process.env.VW ?? 1024)/2), Math.round(Number(process.env.VH ?? 576)/2));

  // Day, frozen — a dusk frame would mostly measure the dark-side post path.
  await page.evaluate(() => {
    window.terrafront.net.sendTime({ h: 11, s: 0, a: false });
    window.__laas.onTimePacket?.({
      h: 11, s: 0, lat: Number.NaN, d: Number.NaN, a: 0, az: Number.NaN, el: Number.NaN,
    });
  });
  await page.waitForTimeout(4000);

  // Shallow water with a wide view of the surface: pitch the orbit down a bit
  // so the lake fills the frame instead of the sky.
  const spot = await page.evaluate(({ dMin, dMax }) => {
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
        let wet = 0;
        for (const [dx, dz] of [[8, 0], [-8, 0], [0, 8], [0, -8], [12, 12], [-12, -12]]) {
          if (depthAt(x + dx, z + dz) > 0.05) wet++;
        }
        const score = wet * 10 - r * 0.01;
        if (!best || score > best.score) best = { x, z, depth: d, wet, score };
      }
      if (best && best.wet >= 5) break;
    }
    return best;
  }, { dMin: DEPTH_MIN, dMax: DEPTH_MAX });
  if (!spot) throw new Error('no shallow-water spot');

  await page.evaluate(({ x, z }) => {
    window.terrafront.teleport(x, z);
    const c = window.terrafront.controls;
    c.orbitLatched = true;
    c.orbitYaw = 0;
    c.orbitPitch = 0.55;
  }, spot);
  await page.mouse.click(Math.round(Number(process.env.VW ?? 1024)/2), Math.round(Number(process.env.VH ?? 576)/2)); // keep keyboard focus on the canvas
  await page.waitForTimeout(6000); // teleport artifact out of the field

  const measure = (ms) => page.evaluate((dur) => new Promise((resolve) => {
    const t0 = performance.now();
    let frames = 0;
    const acc = [];
    const step = () => {
      frames++;
      if (performance.now() - t0 < dur) requestAnimationFrame(step);
      else {
        const s = window.__laas?.stats;
        const c = s?.counters ?? {};
        const gp = s?.gpuPasses ?? {};
        const keys = Object.keys(gp).sort();
        let sum = 0;
        for (const k of keys) { if (k.endsWith('total') || k === 'render' || k === 'compute') continue; sum += Number(gp[k]) || 0; }
        resolve({
          fps: +(frames / ((performance.now() - t0) / 1000)).toFixed(1),
          frameMs: +(s?.frameMsP95 ?? 0).toFixed(2),
          draws: s?.drawCalls,
          tris: s?.triangles,
          render: +Number(gp.render ?? 0).toFixed(2),
          compute: +Number(gp.compute ?? 0).toFixed(2),
          cpuUpdate: +((c['cpu.updateMs100'] ?? 0) / 100).toFixed(2),
          cpuSubmit: +((c['cpu.submitMs100'] ?? 0) / 100).toFixed(2),
          passesSum: +sum.toFixed(2),
          passes: Object.fromEntries(keys.map((k) => [k, +Number(gp[k]).toFixed(2)])),
        });
      }
    };
    requestAnimationFrame(step);
  }), ms);

  const out = {};
  out.wading = await measure(4000);

  // Hide the whole water clipmap, keep standing in the same water so the ripple
  // field stays awake: the delta is the water surface alone.
  await page.evaluate(() => { window.__laasDbg.water.group.visible = false; });
  await page.waitForTimeout(700);
  out.noWater = await measure(3000);
  await page.evaluate(() => { window.__laasDbg.water.group.visible = true; });
  await page.waitForTimeout(500);

  // Dry land + long stand: the interaction field sleeps (SLEEP_S = 12 s), so
  // `compute` drops to the idle floor. The terrain/veg change is a confound;
  // read `compute` only.
  const dry = await page.evaluate(() => {
    const hf = window.__laasDbg.engine.heightfield;
    let best = null;
    for (let r = 20; r < 200; r += 5) {
      for (let a = 0; a < 32; a++) {
        const th = (a / 32) * Math.PI * 2;
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        const d = hf.heightAtCpu(x, z) - hf.waterYAtCpu(x, z);
        if (d > 1.2 && (!best || d > best.d)) best = { x, z, d };
      }
    }
    return best;
  });
  if (dry) {
    await page.evaluate(({ x, z }) => window.terrafront.teleport(x, z), dry);
    await page.waitForTimeout(16000);
    out.dryAsleep = await measure(3000);
    await page.evaluate(() => { window.__laasDbg.water.group.visible = false; });
    await page.waitForTimeout(700);
    out.dryNoWater = await measure(3000);
    await page.evaluate(() => { window.__laasDbg.water.group.visible = true; });
  }

  // Is the frame load-driven at all? Strip the big geometry: forests, grass
  // ring, canopy shell, far terrain shell, clouds and the water clipmap. If
  // frame time does NOT move, the wall is not the scene (it is CPU submit /
  // presentation) and optimising water shading cannot help.
  await page.evaluate(() => {
    const d = window.__laasDbg;
    if (d.forests?.group) d.forests.group.visible = false;
    if (d.grassRing?.group) d.grassRing.group.visible = false;
    if (d.canopyShell) d.canopyShell.visible = false;
    if (d.terrainFarShell) d.terrainFarShell.visible = false;
    if (d.clouds?.group) d.clouds.group.visible = false;
    d.water.group.visible = false;
  });
  await page.waitForTimeout(900);
  out.bare = await measure(3000);

  console.log(JSON.stringify({ spot, dry, out, errors }, null, 2));
} finally {
  await browser.close();
}
