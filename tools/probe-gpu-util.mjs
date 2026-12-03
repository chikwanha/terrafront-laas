// P312: how idle is the GPU, and who eats the main thread?
// Answers the user's report ("CPU high, GPU utilisation low") with three numbers
// per arm, all from the SAME page load:
//   frameMs      wall-clock frame (rAF cadence)
//   cpuMs        CDP TaskDuration on the main thread / frame  (99% = pegged)
//   gpuMs        sum of the RENDER+COMPUTE timestamp passes / frame
// and derives util% = gpuMs / frameMs (fraction of the frame the GPU is busy).
// Arms: base → timestamps off (drops the per-frame query resolve + mapAsync
// round-trip) → base again.  Timestamp-off is a diagnostic, not a shipping change.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const SAMPLE_MS = 4000;

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(3000);

const sample = async () => {
  const b = await cdp.send('Performance.getMetrics');
  const t0 = Date.now();
  const frames = await page.evaluate((d) => new Promise((r) => {
    let n = 0; const s = performance.now();
    const tick = () => { n++; if (performance.now() - s < d) requestAnimationFrame(tick); else r(n); };
    requestAnimationFrame(tick);
  }), SAMPLE_MS);
  const a = await cdp.send('Performance.getMetrics');
  const g = (m, k) => m.metrics.find((x) => x.name === k)?.value ?? 0;
  const task = g(a, 'TaskDuration') - g(b, 'TaskDuration');
  const script = g(a, 'ScriptDuration') - g(b, 'ScriptDuration');
  const sec = (Date.now() - t0) / 1000;

  const st = await page.evaluate(() => {
    const s = window.__laas.stats;
    const passes = {};
    let r = 0, c = 0;
    for (const [k, v] of Object.entries(s.gpuPasses)) {
      passes[k] = +Number(v).toFixed(2);
      if (k === 'render') r = Number(v);
      else if (k === 'compute') c = Number(v);
    }
    return {
      drawCalls: s.drawCalls,
      triangles: s.triangles,
      upd: (s.counters['cpu.updateMs100'] ?? 0) / 100,
      sub: (s.counters['cpu.submitMs100'] ?? 0) / 100,
      render: r,
      compute: c,
      passes,
    };
  });

  const fps = frames / sec;
  return {
    fps: +fps.toFixed(1),
    frameMs: +(1000 / fps).toFixed(1),
    cpuMs: +((task * 1000) / frames).toFixed(2),
    jsMs: +((script * 1000) / frames).toFixed(2),
    gpuMs: +(st.render + st.compute).toFixed(2),
    ...st,
  };
};

const rounds = [];
const run = async (label) => {
  await page.waitForTimeout(1200);
  const s = await sample();
  rounds.push({ label, ...s });
  const util = s.gpuMs > 0 ? Math.round((s.gpuMs / s.frameMs) * 100) : -1;
  console.log(
    label.padEnd(14),
    `fps ${String(s.fps).padStart(5)}  frame ${String(s.frameMs).padStart(5)} ms  ` +
    `cpu ${String(s.cpuMs).padStart(5)} ms  js ${String(s.jsMs).padStart(5)}  ` +
    `[upd ${s.upd.toFixed(2)} / sub ${s.sub.toFixed(2)}]  ` +
    `gpu ${String(s.gpuMs).padStart(5)} ms (r ${s.render.toFixed(1)} + c ${s.compute.toFixed(1)})  ` +
    `draws ${String(s.drawCalls).padStart(4)}  tris ${(s.triangles / 1e6).toFixed(1)}M  util ${util}%`,
  );
  return s;
};

await run('base');

// Diagnostic arm: kill the per-frame timestamp resolve (query pool + mapAsync
// readback every frame).  three's backend early-returns when trackTimestamp is off.
await page.evaluate(() => {
  const r = window.__laasDbg.engine.renderer;
  r.backend.trackTimestamp = false;
});
await run('no timestamps');
await page.evaluate(() => {
  const r = window.__laasDbg.engine.renderer;
  r.backend.trackTimestamp = true;
});
const back = await run('base again');

const base = rounds[0];
const util = base.gpuMs > 0 ? Math.round((base.gpuMs / base.frameMs) * 100) : -1;
console.log('\n--- base breakdown (ms/frame) ---');
for (const [k, v] of Object.entries(base.passes)
  .sort((x, y) => Number(y[1]) - Number(x[1])).slice(0, 12)) {
  console.log(`  ${k.padEnd(22)} ${String(v).padStart(6)}`);
}
console.log('\nverdict:',
  `main thread ${Math.round((base.cpuMs / base.frameMs) * 100)}% busy, ` +
  `GPU ${util}% busy ⇒ ${base.frameMs - base.gpuMs > 0 ? (base.frameMs - base.gpuMs).toFixed(1) : 0} ms/frame the GPU is idle waiting for submission.`);
console.log('timestamp-resolve cost:', `${rounds[1].frameMs} ms vs base ${base.frameMs} ms`);

await browser.close();
