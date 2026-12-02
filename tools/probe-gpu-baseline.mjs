// P263: real GPU cost baseline on this machine (NVIDIA Blackwell, Windows).
// Window occlusion throttles rAF (fake low fps) but does NOT change the
// per-frame GPU cost — timestamp-query per-pass medians are trustworthy.
// Answers: what is the current ms/frame budget, where does it go, and what
// would 120 fps (8.3 ms GPU) require?
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const QS = process.env.QS ?? '';       // e.g. '?preset=low&seed=1' or ''
const LABEL = process.env.LABEL ?? (QS || '(default)');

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
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 150)));
  await page.goto(`${BASE}/${QS}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(6000); // settle: caches warm, GI slices converge

  const samples = await page.evaluate(() => new Promise((res) => {
    const frames = [];
    const grab = () => {
      const st = window.__laas.stats;
      frames.push({
        gpu: { ...st.gpuPasses },
        draws: st.drawCalls,
        tris: st.triangles,
        frameMs: st.frameMs,
        cpuSubmit: st.counters?.['cpu.submitMs100'] ?? null,
        cpuUpdate: st.counters?.['cpu.updateMs100'] ?? null,
      });
      if (frames.length < 40) requestAnimationFrame(grab); else res(frames);
    };
    requestAnimationFrame(grab);
  }));

  // Median per pass across 40 frames.
  const med = (a) => {
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  const passNames = Object.keys(samples[0].gpu);
  const passMeds = passNames
    .map((n) => ({ pass: n, ms: med(samples.map((f) => f.gpu[n] ?? 0)) }))
    .filter((p) => p.ms > 0.01)
    .sort((a, b) => b.ms - a.ms);
  const gpuSum = passMeds.reduce((s, p) => s + p.ms, 0);
  const draws = med(samples.map((f) => f.draws));
  const tris = med(samples.map((f) => f.tris));
  const cpuSubmit = med(samples.map((f) => f.cpuSubmit).filter((v) => v !== null)) / 100;
  const cpuUpdate = med(samples.map((f) => f.cpuUpdate).filter((v) => v !== null)) / 100;
  const frameMs = med(samples.map((f) => f.frameMs));

  console.log(`=== ${LABEL} === (${samples.length} frames)`);
  console.log(`wall frameMs (rAF-throttled, ignore): ${frameMs.toFixed(1)}`);
  console.log(`draws: ${draws}  tris: ${(tris / 1e6).toFixed(2)}M  cpu.submit: ${cpuSubmit.toFixed(1)}ms  cpu.update: ${cpuUpdate.toFixed(1)}ms`);
  console.log(`GPU sum of pass medians: ${gpuSum.toFixed(1)} ms  => ceiling fps ${gpuSum > 0 ? (1000 / gpuSum).toFixed(0) : '?'} (GPU-bound)`);
  console.log('top GPU passes (median ms):');
  for (const p of passMeds.slice(0, 16)) console.log(`  ${p.ms.toFixed(2).padStart(7)}  ${p.pass}`);
  console.log('errors:', errors.length ? errors : 'none');
} finally {
  await browser.close();
}
