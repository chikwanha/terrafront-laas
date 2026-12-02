// P264: live foreground fps measurement.
// Previous probes were polluted by two Windows artifacts:
//  1) CalculateNativeWinOcclusion -> occluded window BeginFrame throttle (~27-30fps fake)
//  2) unfocused rAF throttling
// This probe disables native occlusion calc, brings the window to front,
// wiggles the mouse to keep it alive, and samples rAF wall deltas + engine
// counters for ~8s at a user-like viewport/DPR. Answers: where do the
// missing ~20ms/frame go (GPU / cpu.update / cpu.submit / present)?
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const W = Number(process.env.W ?? 1920);
const H = Number(process.env.H ?? 1080);
const DPR = Number(process.env.DPR ?? 1);
const LABEL = process.env.LABEL ?? `${W}x${H}@dpr${DPR}`;

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
    ...(process.env.EXTRA_ARGS ? process.env.EXTRA_ARGS.split(' ') : []),
  ],
});

try {
  const page = await browser.newPage({
    viewport: { width: W, height: H },
    deviceScaleFactor: DPR,
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 150)));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  try {
    const play = await page.$('#play');
    if (play) {
      await play.click({ timeout: 5000 });
    }
  } catch {
    // start screen may auto-dismiss or overlay state differs — sampling
    // still works as long as __laas.ready fired
  }
  await page.mouse.move(W / 2, H / 2);
  await page.waitForTimeout(6000); // settle

  // optional fixed spots: "x1,z1;x2,z2;..." — teleports + freezes authority
  // correction so every run samples the same vegetation (spawn is random).
  const spots = (process.env.SPOTS ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.split(',').map(Number));

  const runSpot = async (label) => page.evaluate((label) => new Promise((res) => {
    const deltas = [];
    let last = performance.now();
    let n = 0;
    const tick = () => {
      const now = performance.now();
      deltas.push(now - last);
      last = now;
      if (++n >= 400) {
        const st = window.__laas.stats;
        res({
          deltas,
          stats: {
            label,
            draws: st.drawCalls,
            tris: st.triangles,
            counters: { ...st.counters },
            gpu: { ...st.gpuPasses },
          },
        });
      } else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), label);

  const results = [];
  const CAST = Number(process.env.CAST ?? 0);
  if (spots.length === 0) {
    results.push(await runSpot('spawn'));
    if (CAST >= 1) {
      await page.evaluate((n) => window.__laasDbg.forests.setCasterCascades(n), CAST);
      await page.waitForTimeout(3000);
      results.push(await runSpot(`cast=${CAST}`));
    }
  } else {
    for (let i = 0; i < spots.length; i++) {
      const [x, z] = spots[i];
      await page.evaluate(([x, z]) => {
        window.terrafront.teleport(x, z);
        window.terrafront.freezeTruth(true);
      }, [x, z]);
      await page.waitForTimeout(5000); // GI/grass ring converge at new spot
      results.push(await runSpot(`(${x},${z})`));
      if (CAST >= 1) {
        await page.evaluate((n) => window.__laasDbg.forests.setCasterCascades(n), CAST);
        await page.waitForTimeout(3000);
        results.push(await runSpot(`(${x},${z}) cast=${CAST}`));
        await page.evaluate(() => window.__laasDbg.forests.setCasterCascades(4));
        await page.waitForTimeout(1000);
      }
    }
  }

  for (const { deltas, stats } of results) {
    const d = deltas.slice(40); // discard spot warmup
    const sorted = [...d].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    const gpuEntries = Object.entries(stats.gpu)
      .filter(([, v]) => Number(v) > 0.01)
      .sort((a, b) => Number(b[1]) - Number(a[1]));
    const gpuSum = gpuEntries.reduce((acc, [, v]) => acc + Number(v), 0);
    const upd = Number(stats.counters['cpu.updateMs100']) / 100;
    const sub = Number(stats.counters['cpu.submitMs100']) / 100;
    console.log(`=== ${LABEL} @ ${stats.label} === (${d.length} frames)`);
    console.log(`rAF wall: median ${med.toFixed(1)}ms (${(1000 / med).toFixed(0)}fps)  p95 ${p95.toFixed(1)}ms`);
    console.log(`cpu.update ${upd.toFixed(1)}ms  cpu.submit ${sub.toFixed(1)}ms  gpu ${gpuSum.toFixed(1)}ms  draws ${stats.draws}  tris ${(stats.tris / 1e6).toFixed(1)}M`);
    console.log('top passes: ' + gpuEntries.slice(0, 4).map(([k, v]) => `${k} ${Number(v).toFixed(2)}`).join('  '));
  }
} finally {
  await browser.close();
}
