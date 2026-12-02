/**
 * Same-page frame-cost bisect.
 *
 * One page, one viewpoint, one spawn: toggles subsystems through the debug
 * handles and re-measures. Cross-page numbers are unusable in this build
 * (server-random spawn → 550–1150 draw calls between two identical boots), so
 * every number here is a delta against the baseline taken seconds earlier on
 * the SAME screen.
 *
 * Usage: node tools/probe-cost.mjs [--secs=3]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const SECS = Number((process.argv.find((a) => a.startsWith('--secs=')) ?? '--secs=3').split('=')[1]);
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
  ],
});

const probe = async (page, secs) =>
  page.evaluate(async (s) => {
    const st = window.__laas.stats;
    const f0 = st.frame;
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, s * 1000));
    const dt = (performance.now() - t0) / 1000;
    return {
      fps: +((st.frame - f0) / dt).toFixed(1),
      dc: st.drawCalls,
      mtris: +(st.triangles / 1e6).toFixed(1),
      submit: +(st.counters['cpu.submitMs100'] / 100).toFixed(2),
      update: +(st.counters['cpu.updateMs100'] / 100).toFixed(2),
    };
  }, secs);

try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.mouse.move(800, 450);
  await page.waitForTimeout(4000);

  const rows = [];
  const step = async (name) => {
    const cam = await page.evaluate(() => {
      const c = window.__laasDbg.engine.camera.position;
      return `${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)}`;
    });
    const r = await probe(page, SECS);
    rows.push({ name, cam, ...r });
    console.log(`${name.padEnd(22)} fps ${String(r.fps).padStart(5)}  dc ${String(r.dc).padStart(5)}  ${String(r.mtris).padStart(5)}Mtris  submit ${String(r.submit).padStart(5)}ms  cam ${cam}`);
  };

  // the spawn can sit on a slide face — wait until the body has actually stopped
  // moving, otherwise every measurement samples a different view
  const stable = await page.evaluate(async () => {
    const c = window.__laasDbg.engine.camera.position;
    let last = { x: c.x, z: c.z };
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const d = Math.hypot(c.x - last.x, c.z - last.z);
      last = { x: c.x, z: c.z };
      if (d < 0.02 && i > 4) return { ok: true, waited: i * 0.25 };
    }
    return { ok: false, waited: 15 };
  });
  console.log(`camera stable: ${stable.ok} (${stable.waited}s)`);

  await step('baseline');
  await step('baseline (repeat)');

  // vegetation casters: 4 -> 1 cascades (draw-call cut without a rebuild)
  await page.evaluate(() => window.__laasDbg.forests.setCasterCascades(1));
  await page.waitForTimeout(600);
  await step('veg casters 1 cascade');
  await page.evaluate(() => window.__laasDbg.forests.setCasterCascades(4));
  await page.waitForTimeout(600);

  // depth-prepass twins: one extra draw per alpha-tested card part
  const hasPre = await page.evaluate(() => {
    const g = window.__laasDbg.forests.group.children.find((c) => c.type === 'Group');
    if (!g) return 0;
    window.__laasDbg.__pre = g;
    g.visible = false;
    return g.children.length;
  });
  await page.waitForTimeout(600);
  await step(`prepass off (${hasPre} twins)`);
  await page.evaluate(() => { window.__laasDbg.__pre.visible = true; });
  await page.waitForTimeout(600);

  await page.evaluate(() => window.__laasDbg.forests.setCasterCascades(2));
  await page.evaluate(() => { window.__laasDbg.__pre.visible = false; });
  await page.waitForTimeout(600);
  await step('vegcast2 + prepass off');
  await page.evaluate(() => { window.__laasDbg.__pre.visible = true; window.__laasDbg.forests.setCasterCascades(4); });
  await page.waitForTimeout(600);

  // clouds: kill coverage (raymarch still runs, but the layer stops occluding)
  await page.evaluate(() => { window.__laasDbg.clouds.coverage.value = 0; });
  await page.waitForTimeout(600);
  await step('clouds coverage 0');
  await page.evaluate(() => { window.__laasDbg.clouds.coverage.value = 0.62; });
  await page.waitForTimeout(600);

  // fill rate: a quarter of the pixels
  await page.evaluate(() => window.__laasDbg.engine.renderer.setPixelRatio(0.5));
  await page.evaluate(() => window.__laasDbg.engine.renderer.setSize(window.innerWidth, window.innerHeight));
  await page.waitForTimeout(600);
  await step('dpr 0.5');
  await page.evaluate(() => window.__laasDbg.engine.renderer.setPixelRatio(1));
  await page.evaluate(() => window.__laasDbg.engine.renderer.setSize(window.innerWidth, window.innerHeight));
  await page.waitForTimeout(600);

  await step('restored');

  const base = rows.find((r) => r.name === 'baseline (repeat)') ?? rows[0];
  console.log('\n--- deltas vs baseline ---');
  for (const r of rows) {
    if (r === rows[0]) continue;
    console.log(`${r.name.padEnd(22)} ${(r.fps - base.fps >= 0 ? '+' : '')}${(r.fps - base.fps).toFixed(1)} fps   submit ${(r.submit - base.submit).toFixed(1)}ms`);
  }
} finally {
  await browser.close();
}
