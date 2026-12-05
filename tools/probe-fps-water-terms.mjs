/**
 * Marginal GPU cost of each water shader term, measured INSIDE ONE PAGE.
 *
 * Why one page: opening several pages in sequence makes Chrome throttle the
 * backgrounded ones, and the same scene then measures 27 fps in one load and
 * 54 in the next with identical flags — every cross-load comparison is noise.
 * So the water materials are rebuilt at runtime (`WaterSurface.setAblate`,
 * a QA hook) and each term is removed from the SAME scene, same camera, same
 * clock. A baseline is re-measured at the end to expose drift.
 *
 * Run: node tools/probe-fps-water-terms.mjs
 * Env: VW/VH (1920/1080), DEPTH (0.35), SETTLE (ms after rebuild, default 2500)
 */
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const VW = Number(process.env.VW ?? 1920);
const VH = Number(process.env.VH ?? 1080);
const DEPTH = Number(process.env.DEPTH ?? 0.35);
const SETTLE = Number(process.env.SETTLE ?? 2500);
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: VW, height: VH } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });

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
  await page.waitForTimeout(3500);

  // Stand in shallow water, tilted down so the lake fills most of the frame.
  const spot = await page.evaluate((d) => {
    const hf = window.__laasDbg?.engine?.heightfield;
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
        for (const [dx, dz] of [[8, 0], [-8, 0], [0, 8], [0, -8], [12, 12], [-12, -12], [20, 0], [-20, 0]]) {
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
    const fr = [];
    const sub = [];
    const step = () => {
      const s = window.__laas?.stats;
      fr.push(s?.frameMs ?? 0);
      sub.push((s?.counters?.['cpu.submitMs100'] ?? 0) / 100);
      frames++;
      if (performance.now() - t0 < dur) requestAnimationFrame(step);
      else {
        const p = (a, q) => { const b = [...a].sort((x, y) => x - y); return +(b[Math.min(b.length - 1, Math.floor(b.length * q))] ?? 0).toFixed(2); };
        resolve({
          fps: +(frames / ((performance.now() - t0) / 1000)).toFixed(1),
          p50: p(fr, 0.5), p95: p(fr, 0.95), cpuSub: p(sub, 0.5),
          draws: s?.drawCalls, tris: s?.triangles,
        });
      }
    };
    requestAnimationFrame(step);
  }), ms);

  const cases = [
    ['baseline', []],
    ['-ssr', ['ssr']],
    ['-horizon', ['horizon']],
    ['-foam', ['foam']],
    ['-ripple', ['ripple']],
    ['-gi', ['gi']],
    ['-all', ['ssr', 'horizon', 'foam', 'ripple', 'gi']],
    ['baseline#2', []],
  ];

  const rows = [];
  for (const [name, flags] of cases) {
    await page.evaluate((f) => window.__laasDbg.water.setAblate(f), flags);
    await page.waitForTimeout(SETTLE);
    rows.push({ name, flags, ...(await measure(4000)) });
  }

  const base = rows[0];
  console.log(`viewport ${VW}x${VH}`);
  for (const r of rows) {
    const d = `Δ=${(r.fps - base.fps).toFixed(1)}`;
    console.log(
      `${r.name.padEnd(11)} fps=${String(r.fps).padStart(6)} ${d.padEnd(9)} p50=${String(r.p50).padStart(6)} p95=${String(r.p95).padStart(6)} cpuSub=${String(r.cpuSub).padStart(6)} draws=${r.draws} tris=${r.tris}`,
    );
  }
  console.log(JSON.stringify({ errors, rows }));
} finally {
  await browser.close();
}
