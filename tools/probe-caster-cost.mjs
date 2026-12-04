// P312d: what do the per-cascade shadow casters actually cost?
// In-page A/B: hide every veg mesh tagged `userData.vegCascade >= 0` (the
// per-cascade caster siblings) and measure the main thread again. Same page,
// alternating arms, CDP TaskDuration — the P281 hygiene rules.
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
  const sec = (Date.now() - t0) / 1000;
  const st = await page.evaluate(() => {
    const s = window.__laas.stats;
    return { draws: s.drawCalls, sub: s.counters['cpu.submitMs100'] / 100, upd: s.counters['cpu.updateMs100'] / 100 };
  });
  return {
    fps: +(frames / sec).toFixed(1),
    frameMs: +((1000 * sec) / frames).toFixed(1),
    cpuMs: +((task * 1000) / frames).toFixed(2),
    ...st,
  };
};

const setCasters = (on) => page.evaluate((v) => {
  let n = 0;
  window.__laasDbg.forests.group.traverse((o) => {
    if (o.userData?.vegCascade >= 0) { o.visible = v; if (v) n++; }
  });
  return n;
}, on);

const run = async (label) => {
  await page.waitForTimeout(1000);
  const s = await sample();
  console.log(label.padEnd(16), `fps ${String(s.fps).padStart(5)}  frame ${String(s.frameMs).padStart(5)} ms  cpu ${String(s.cpuMs).padStart(5)}  [upd ${s.upd} / sub ${s.sub}]  draws ${s.draws}`);
  return s;
};

console.log('caster meshes:', await setCasters(true));
const base = await run('base');
await setCasters(false);
const off = await run('casters off');
await setCasters(true);
const back = await run('base again');

console.log('\ncasters cost:',
  `${(base.frameMs - off.frameMs).toFixed(1)} ms wall, ${(base.cpuMs - off.cpuMs).toFixed(2)} ms main thread, ${base.draws - off.draws} draws`);
await browser.close();
