// P293: first-encounter cost. A mob spawns a few seconds into a fresh session;
// that is the moment a brand-new EnemyAvatar (its own capsule/sphere geometry,
// its own two MeshStandardMaterials, castShadow on) is first drawn. If WebGPU
// compiles those pipelines there, the player feels a hitch exactly when the
// first zombie walks into view — which reads as "hitting an enemy stutters".
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const SECONDS = Number(process.env.SECONDS ?? 40);

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 }).catch(() => {});
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });

  await page.evaluate(() => {
    const log = { frames: [], spawns: [], long: [], t0: performance.now(), seen: new Set() };
    window.__spawnlog = log;
    let last = performance.now();
    const loop = () => {
      const t = performance.now();
      const dt = t - last;
      last = t;
      log.frames.push({ t: +(t - log.t0).toFixed(1), dt: +dt.toFixed(1) });
      const mobs = window.terrafront?.net?.mobs;
      if (mobs) {
        for (const id of mobs.keys()) {
          if (!log.seen.has(id)) {
            log.seen.add(id);
            log.spawns.push({ t: +(t - log.t0).toFixed(1), id });
          }
        }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) log.long.push({ t: +(e.startTime - log.t0).toFixed(1), dur: +e.duration.toFixed(1) });
      }).observe({ type: 'longtask', buffered: false });
    } catch { /* ignore */ }
  });

  await page.waitForTimeout(SECONDS * 1000);
  const out = await page.evaluate(() => window.__spawnlog);
  const dts = out.frames.map((f) => f.dt).sort((a, b) => a - b);
  const q = (p) => dts[Math.min(dts.length - 1, Math.floor(dts.length * p))] ?? 0;
  console.log(`frames=${out.frames.length} dt p50=${q(0.5)} p95=${q(0.95)} p99=${q(0.99)} max=${dts[dts.length - 1]}`);
  console.log(`longtasks>50ms: ${out.long.length}${out.long.length ? ' -> ' + out.long.map((l) => `${l.t}:${l.dur}`).join(' ') : ''}`);
  console.log(`mob first-seen: ${out.spawns.map((s) => `${s.t}(id ${s.id})`).join(' ') || 'none'}`);
  console.log('spikes >40 ms:');
  for (const f of out.frames.filter((x) => x.dt > 40)) {
    const near = out.spawns.filter((s) => Math.abs(s.t - f.t) < 400).map((s) => `spawn@${s.t}`);
    console.log(`  @${f.t} dt=${f.dt}${near.length ? ' <- ' + near.join(',') : ''}`);
  }
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close();
}
