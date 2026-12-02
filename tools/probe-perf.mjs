/**
 * Frame-time attribution probe.
 *
 * Boots the game on the real GPU (headed Chromium, no SwiftShader) and measures
 * steady-state fps + per-pass GPU ms for a list of `?ablate=` configurations,
 * so optimisations target the passes that actually cost time instead of vibes.
 *
 * Usage: node tools/probe-perf.mjs [--secs=5] [--only=baseline,clouds]
 *        HEADED=0 to run invisible (rAF may throttle there — numbers unreliable)
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const SECS = Number((process.argv.find((a) => a.startsWith('--secs=')) ?? '--secs=5').split('=')[1]);
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) ?? '').split('=')[1];

const CONFIGS = [
  { name: 'warm', q: '' },
  { name: 'baseline', q: '' },
  { name: 'no-volumetrics', q: 'ablate=clouds,froxels,cloudshadow' },
  { name: 'no-veg', q: 'ablate=veg,grass,particles' },
  { name: 'no-shadows', q: 'ablate=shadows,pcss' },
  { name: 'no-post', q: 'ablate=ao,bloom,taa,caustics' },
  { name: 'no-water-gi', q: 'ablate=water,gi' },
  { name: 'csm3', q: 'csmcasc=3' },
  { name: 'csm2', q: 'csmcasc=2' },
  { name: 'no-pcss', q: 'ablate=pcss' },
  { name: 'dpr0.75', q: 'dpr=0.75' },
  { name: 'far900', q: 'csmfar=900' },
  { name: 'far600', q: 'csmfar=600' },
  { name: 'far900csm2', q: 'csmfar=900&csmcasc=2' },
  { name: 'vegcast3', q: 'vegcast=3' },
  { name: 'vegcast2', q: 'vegcast=2' },
  { name: 'vegcast2far900', q: 'vegcast=2&csmfar=900' },
];

const picked = ONLY ? CONFIGS.filter((c) => ONLY.split(',').includes(c.name)) : CONFIGS;

// The bundled Playwright Chromium is not installed on this box; the system
// Chrome is the same engine and — unlike headless — gets the real GPU adapter.
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: process.env.HEADED === '0',
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
  ],
});

const rows = [];
/** Every config must look at the SAME view or the numbers are noise: the spawn
 *  point is server-assigned per connection and vegetation culling is
 *  view-dependent (draw calls swung 580 → 1137 between two "baseline" runs). */
let fixedPose = null;
try {
  for (const cfg of picked) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const url = `${BASE}/?preset=low&seed=1${cfg.q ? '&' + cfg.q : ''}`;
    const t0 = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
    // pin the viewpoint (see fixedPose) so every config renders the same view
    if (!fixedPose) {
      fixedPose = await page.evaluate(() => window.__laas.getPose?.() ?? null);
      if (fixedPose) console.log(`pose: ${JSON.stringify(fixedPose)}`);
    }
    if (fixedPose) await page.evaluate((p) => window.__laas.setPose?.(p), fixedPose);
    // wake the compositor: rAF stops on a never-interacted page in some builds
    await page.mouse.move(800, 450);
    await page.waitForTimeout(2500);
    const bootS = ((Date.now() - t0) / 1000).toFixed(1);

    const res = await page.evaluate(async (secs) => {
      const s = window.__laas.stats;
      const f0 = s.frame;
      const t0 = performance.now();
      await new Promise((r) => setTimeout(r, secs * 1000));
      const frames = s.frame - f0;
      const dt = (performance.now() - t0) / 1000;
      const gpu = {};
      for (const [k, v] of Object.entries(s.gpuPasses ?? {})) gpu[k] = +Number(v).toFixed(2);
      const d = window.__laas.diag ?? {};
      const canvas = document.querySelector('canvas');
      const me = window.terrafront?.me ?? null;
      return {
        fps: +(frames / dt).toFixed(1),
        spawn: me ? `${me.x.toFixed(0)},${me.z.toFixed(0)}` : '?',
        frameMs: +s.frameMs.toFixed(1),
        p95: +s.frameMsP95.toFixed(1),
        drawCalls: s.drawCalls,
        mtris: +(s.triangles / 1e6).toFixed(1),
        updateMs: +(s.counters['cpu.updateMs100'] / 100).toFixed(2),
        submitMs: +(s.counters['cpu.submitMs100'] / 100).toFixed(2),
        gpu,
        adapter: `${d.adapter ?? '?'} | dpr ${window.devicePixelRatio} | ${canvas ? canvas.width + 'x' + canvas.height : '?'}`,
      };
    }, SECS);

    rows.push({ name: cfg.name, bootS, ...res });
    if (rows.length === 1) console.log(`adapter: ${res.adapter}`);
    console.log(
      `${cfg.name.padEnd(15)} fps ${String(res.fps).padStart(5)}  frame ${String(res.frameMs).padStart(6)}ms` +
        `  cpu u/s ${res.updateMs}/${res.submitMs}ms  dc ${res.drawCalls}  ${res.mtris}Mtris`,
    );
    await page.close();
  }
} finally {
  await browser.close();
}

console.log('\n=== GPU pass ms (last sampled frame, from timestamp queries) ===');
for (const r of rows) {
  const top = Object.entries(r.gpu).sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log(r.name + ': ' + (top.length ? top.map(([k, v]) => `${k}=${v}`).join(' ') : '(no timestamp data)'));
}
