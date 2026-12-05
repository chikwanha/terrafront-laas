/**
 * Who eats the 1080p frame? Sequential single-group ablation at a fixed
 * viewpoint, all in ONE page load (same camera, same terrain, same clock), each
 * toggle restored before the next so the numbers are independent.
 *
 * Reads the engine's own attribution:
 *   stats.counters['cpu.updateMs100'] / ['cpu.submitMs100']  (ms × 100)
 *   stats.frameMsP95, fps
 *
 * Note on the GPU timestamps: `gpuPasses` sums to ~1.6 ms for a 584-draw
 * cascade-shadowed scene, which cannot be right — the per-pass attribution is
 * unreliable in this build, so this probe reports it but judges by frame time.
 *
 * Run: node tools/probe-fps-groups.mjs
 * Env: BASE_URL, VW/VH (default 1920/1080), DEPTH (water depth to stand in).
 */
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const VW = Number(process.env.VW ?? 1920);
const VH = Number(process.env.VH ?? 1080);
const DEPTH = Number(process.env.DEPTH ?? 0.35);
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: VW, height: VH } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });

  await page.goto(`${URL_BASE}/`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);
  await page.click('#play');
  await page.waitForTimeout(600);
  await page.mouse.click(Math.round(VW / 2), Math.round(VH / 2));

  await page.evaluate(() => {
    window.terrafront.net.sendTime({ h: 11, s: 0, a: false });
    window.__laas.onTimePacket?.({
      h: 11, s: 0, lat: Number.NaN, d: Number.NaN, a: 0, az: Number.NaN, el: Number.NaN,
    });
  });
  await page.waitForTimeout(4000);

  // A viewpoint with water, hills and trees all in frame — the scene the owner
  // actually plays.
  const spot = await page.evaluate((d) => {
    const hf = window.__laasDbg?.engine?.heightfield;
    if (!hf) return null;
    const depthAt = (x, z) => hf.waterYAtCpu(x, z) - hf.heightAtCpu(x, z);
    let best = null;
    for (let r = 20; r < 200; r += 5) {
      for (let a = 0; a < 32; a++) {
        const th = (a / 32) * Math.PI * 2;
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        const dd = depthAt(x, z);
        if (dd < d * 0.6 || dd > d * 1.4) continue;
        let wet = 0;
        for (const [dx, dz] of [[8, 0], [-8, 0], [0, 8], [0, -8], [12, 12], [-12, -12]]) {
          if (depthAt(x + dx, z + dz) > 0.05) wet++;
        }
        if (!best || wet > best.wet) best = { x, z, wet };
      }
    }
    return best;
  }, DEPTH);
  await page.evaluate(({ x, z }) => {
    window.terrafront.teleport(x, z);
    const c = window.terrafront.controls;
    c.orbitLatched = true;
    c.orbitYaw = 0;
    c.orbitPitch = 0.55;
  }, spot);
  await page.mouse.click(Math.round(VW / 2), Math.round(VH / 2));
  await page.waitForTimeout(7000);

  const measure = (ms) => page.evaluate((dur) => new Promise((resolve) => {
    const t0 = performance.now();
    let frames = 0;
    const up = [];
    const sub = [];
    const fr = [];
    const step = () => {
      const s = window.__laas?.stats;
      const c = s?.counters ?? {};
      up.push((c['cpu.updateMs100'] ?? 0) / 100);
      sub.push((c['cpu.submitMs100'] ?? 0) / 100);
      fr.push(s?.frameMs ?? 0);
      frames++;
      if (performance.now() - t0 < dur) requestAnimationFrame(step);
      else {
        const p = (a, q) => { const b = [...a].sort((x, y) => x - y); return +(b[Math.min(b.length - 1, Math.floor(b.length * q))] ?? 0).toFixed(2); };
        resolve({
          fps: +(frames / ((performance.now() - t0) / 1000)).toFixed(1),
          p50: p(fr, 0.5), p95: p(fr, 0.95),
          cpuUp: p(up, 0.5), cpuSub: p(sub, 0.5),
          draws: s?.drawCalls, tris: s?.triangles,
        });
      }
    };
    requestAnimationFrame(step);
  }), ms);

  const out = [];
  const run = async (name, on, off) => {
    if (on) await page.evaluate(on);
    await page.waitForTimeout(700);
    out.push([name, await measure(3000)]);
    if (off) await page.evaluate(off);
    await page.waitForTimeout(500);
  };

  await run('baseline', null, null);
  await run('no water', () => { window.__laasDbg.water.group.visible = false; },
    () => { window.__laasDbg.water.group.visible = true; });
  await run('no forests', () => { window.__laasDbg.forests.group.visible = false; },
    () => { window.__laasDbg.forests.group.visible = true; });
  await run('no grass', () => { window.__laasDbg.grassRing.group.visible = false; },
    () => { window.__laasDbg.grassRing.group.visible = true; });
  await run('no canopy', () => { window.__laasDbg.canopyShell.visible = false; },
    () => { window.__laasDbg.canopyShell.visible = true; });
  await run('no farShell', () => { window.__laasDbg.terrainFarShell.visible = false; },
    () => { window.__laasDbg.terrainFarShell.visible = true; });
  await run('no shadows', () => { window.__laasDbg.sunSky.sun.castShadow = false; },
    () => { window.__laasDbg.sunSky.sun.castShadow = true; });

  console.log(`viewport ${VW}x${VH}`);
  for (const [name, r] of out) {
    console.log(`${name.padEnd(12)} fps=${String(r.fps).padStart(6)} p50=${String(r.p50).padStart(6)} p95=${String(r.p95).padStart(6)} cpuUp=${String(r.cpuUp).padStart(6)} cpuSub=${String(r.cpuSub).padStart(6)} draws=${String(r.draws).padStart(5)} tris=${r.tris}`);
  }
  console.log(JSON.stringify({ errors }));
} finally {
  await browser.close();
}
