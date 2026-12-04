/**
 * P313 material-sharing A/B, ABAB over alternating page loads of ONE build.
 *
 *   arm "share"  = default (one material per recipe)
 *   arm "old"    = ?ablate=vegshare (one material per draw, as before P313)
 *
 * Same sample method as probe-gpu-util.mjs (CDP TaskDuration per frame).
 *   node tools/probe-vegshare-ab.mjs [rounds=2]
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const SAMPLE_MS = 4000;
const ROUNDS = Number(process.argv[2] ?? 2);

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const arms = [];
const measure = async (label, query) => {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await page.goto(`${BASE}/${query ? `?${query}` : ''}`, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(4500);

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
  const sec = (Date.now() - t0) / 1000;

  const st = await page.evaluate(() => {
    const s = window.__laas.stats;
    const mats = new Set();
    let meshes = 0;
    const walk = (o) => {
      for (const c of o.children ?? []) {
        if (c.isMesh) { meshes++; mats.add(c.material.uuid); }
        walk(c);
      }
    };
    walk(window.__laasDbg.forests.group);
    return {
      draws: s.drawCalls,
      tris: s.triangles,
      mats: mats.size,
      meshes,
      upd: (s.counters['cpu.updateMs100'] ?? 0) / 100,
      sub: (s.counters['cpu.submitMs100'] ?? 0) / 100,
    };
  });

  const fps = frames / sec;
  const row = {
    label,
    fps: +fps.toFixed(1),
    frameMs: +(1000 / fps).toFixed(1),
    cpuMs: +((task * 1000) / frames).toFixed(2),
    ...st,
  };
  arms.push(row);
  console.log(
    label.padEnd(16),
    `fps ${String(row.fps).padStart(5)}  frame ${String(row.frameMs).padStart(5)}  ` +
    `cpu ${String(row.cpuMs).padStart(5)}  [upd ${row.upd.toFixed(2)} / sub ${row.sub.toFixed(2)}]  ` +
    `draws ${String(row.draws).padStart(4)}  mats ${String(row.mats).padStart(4)}/${row.meshes} mesh`,
  );
  await page.close();
  return row;
};

for (let i = 0; i < ROUNDS; i++) {
  await measure(`share #${i + 1}`, '');
  await measure(`old #${i + 1}`, 'ablate=vegshare');
}
await browser.close();

const avg = (tag) => {
  const rows = arms.filter((r) => r.label.startsWith(tag));
  const m = (k) => rows.reduce((s, r) => s + r[k], 0) / rows.length;
  return { frame: m('frameMs'), cpu: m('cpuMs'), fps: m('fps') };
};
const s = avg('share');
const o = avg('old');
console.log(
  `\nshare ${s.frame.toFixed(1)} ms / cpu ${s.cpu.toFixed(2)} / ${s.fps.toFixed(1)} fps` +
  `   old ${o.frame.toFixed(1)} ms / cpu ${o.cpu.toFixed(2)} / ${o.fps.toFixed(1)} fps` +
  `\ndelta frame ${(s.frame - o.frame).toFixed(1)} ms, cpu ${(s.cpu - o.cpu).toFixed(2)} ms`,
);
