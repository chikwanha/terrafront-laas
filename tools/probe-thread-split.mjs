// P281: is the tree budget CPU submission or GPU work?
// CPU-busy time comes from CDP TaskDuration (main-thread task seconds). Compare it
// with the wall-clock frame time: CPU ~= frame time means the main thread is the
// ceiling; CPU << frame time means the GPU is.
// IN-GAME only: __laas.ready is the main menu, which is a different pose/load.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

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

const sample = async (ms = 4000) => {
  const b = await cdp.send('Performance.getMetrics');
  const t0 = Date.now();
  const frames = await page.evaluate((d) => new Promise((r) => {
    let n = 0; const s = performance.now();
    const tick = () => { n++; if (performance.now() - s < d) requestAnimationFrame(tick); else r(n); };
    requestAnimationFrame(tick);
  }), ms);
  const a = await cdp.send('Performance.getMetrics');
  const g = (m, k) => m.metrics.find((x) => x.name === k)?.value ?? 0;
  const task = g(a, 'TaskDuration') - g(b, 'TaskDuration');
  const script = g(a, 'ScriptDuration') - g(b, 'ScriptDuration');
  const sec = (Date.now() - t0) / 1000;
  const fps = frames / sec;
  return {
    fps: +fps.toFixed(1),
    frameMs: +(1000 / fps).toFixed(1),
    cpuMs: +((task * 1000) / frames).toFixed(2),      // main thread busy per frame
    jsMs: +((script * 1000) / frames).toFixed(2),     // of which our JS
    cpuPct: +((task / sec) * 100).toFixed(0),         // main thread utilisation
  };
};

const set = (patch) => page.evaluate((p) => {
  const d = window.__laasDbg;
  if ('forests' in p) d.forests.group.visible = p.forests;
  if ('grass' in p) d.grassRing.group.visible = p.grass;
}, patch);

const rounds = [];
const run = async (label) => {
  await page.waitForTimeout(1200);
  const s = await sample();
  rounds.push({ label, ...s });
  console.log(label.padEnd(22), `fps ${String(s.fps).padStart(5)}  frame ${String(s.frameMs).padStart(5)} ms  cpu ${String(s.cpuMs).padStart(5)} ms (${s.cpuPct}% busy)  js ${s.jsMs}`);
};

await run('base');
await set({ forests: false });
await run('no forests');
await set({ forests: false, grass: false });
await run('no forests/grass');
await set({ forests: true, grass: true });
await run('base again');

// verdict
const base = rounds[0], cur = rounds[1];
const headroom = base.frameMs - base.cpuMs;
console.log('\ncpu/frame vs frame time (base):', `${base.cpuMs} / ${base.frameMs} ms -> ${Math.round((base.cpuMs / base.frameMs) * 100)}%`);
console.log('hiding forests frees   :', `${(cur.frameMs - base.frameMs > 0 ? 0 : base.frameMs - cur.frameMs).toFixed(1)} ms wall, ${(base.cpuMs - cur.cpuMs).toFixed(2)} ms of it on the main thread`);
console.log('verdict:', base.cpuMs > base.frameMs * 0.8 ? 'CPU-BOUND (main thread)' : 'GPU-BOUND (main thread idle ' + headroom.toFixed(1) + ' ms/frame)');

await browser.close();
