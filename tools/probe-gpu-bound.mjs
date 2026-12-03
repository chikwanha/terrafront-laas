// P312b: is this machine CPU- or GPU-bound?  Resolution is the cheapest
// discriminator: shrink the drawing buffer 9x.  If frame time barely moves,
// the GPU is starved and no amount of GPU-side work will show up as fps.
// Also reports the adapter (Task Manager's "GPU %" is not this number).
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(3000);

console.log('adapter:', JSON.stringify(await page.evaluate(() => {
  const d = window.__laas.diag;
  return { vendor: d.vendor, arch: d.architecture, device: d.device, desc: d.description };
})));
console.log('dpr:', await page.evaluate(() => window.__laasDbg.engine.renderer.getPixelRatio()));

const sample = async (ms = 3500) => {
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
  const sec = (Date.now() - t0) / 1000;
  const st = await page.evaluate(() => {
    const s = window.__laas.stats;
    const w = window.__laasDbg.engine.renderer.domElement;
    return { upd: s.counters['cpu.updateMs100'] / 100, sub: s.counters['cpu.submitMs100'] / 100, w: w.width, h: w.height };
  });
  return {
    fps: +(frames / sec).toFixed(1),
    frameMs: +((1000 * sec) / frames).toFixed(1),
    cpuMs: +((task * 1000) / frames).toFixed(2),
    upd: +st.upd.toFixed(2),
    sub: +st.sub.toFixed(2),
    px: `${st.w}x${st.h}`,
  };
};

const run = async (label) => {
  await page.waitForTimeout(1200);
  const s = await sample();
  console.log(
    label.padEnd(12),
    `fps ${String(s.fps).padStart(5)}  frame ${String(s.frameMs).padStart(5)} ms  ` +
    `cpu ${String(s.cpuMs).padStart(5)}  [upd ${s.upd} / sub ${s.sub}]  buffer ${s.px}`,
  );
  return s;
};

const dpr0 = await page.evaluate(() => window.__laasDbg.engine.renderer.getPixelRatio());
const setDpr = (v) => page.evaluate((d) => {
  const e = window.__laasDbg.engine;
  e.renderer.setPixelRatio(d);
  e.applyFrame();
}, v);

const a = await run('dpr ' + dpr0);
await setDpr(1.0);
const b = await run('dpr 1.0');
await setDpr(0.5);
const c = await run('dpr 0.5 (1/4 px)');
await setDpr(0.25);
const d = await run('dpr 0.25 (1/16 px)');
await setDpr(dpr0);
await run('back');

console.log('\npixel drop 1.0 -> 0.25 = 16x fewer pixels:',
  `frame ${b.frameMs} -> ${d.frameMs} ms (${(((d.frameMs - b.frameMs) / b.frameMs) * 100).toFixed(0)}%), ` +
  `CPU ${b.cpuMs} -> ${d.cpuMs} ms`);
console.log('verdict:',
  d.frameMs > b.frameMs * 0.9
    ? 'CPU-BOUND — the GPU is idle most of the frame, pixels are nearly free'
    : 'GPU-BOUND at the tested resolution');

await browser.close();
