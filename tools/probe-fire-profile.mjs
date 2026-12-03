/**
 * P292 follow-up: CPU profile a sustained burst to find what the second shot
 * spends ~60 ms on. CDP sampling profiler, no visual capture.
 *
 * Usage: node tools/probe-fire-profile.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.waitForTimeout(4000);
  await page.evaluate(() => {
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(0, 0);
  });
  await page.waitForTimeout(1500);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await page.mouse.down();
  await page.waitForTimeout(2200);
  await page.mouse.up();
  const { profile } = await cdp.send('Profiler.stop');

  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map();
  for (const id of profile.samples) self.set(id, (self.get(id) ?? 0) + 1);
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
  console.log(`samples=${profile.samples.length} interval=${profile.timeDeltas?.length ?? '?'} nodes=${profile.nodes.length}`);
  const deltas = profile.timeDeltas ?? [];
  let acc = 0;
  const spikes = [];
  for (let i = 0; i < deltas.length; i++) {
    acc += deltas[i];
    if (deltas[i] > 40000) spikes.push({ i, ms: deltas[i] / 1000, t: acc / 1000 });
  }
  console.log(`sampling gaps >40 ms: ${spikes.length}`);
  for (const s of spikes.slice(0, 10)) {
    const chain = [];
    let cur = profile.samples[s.i];
    for (let j = 0; j < 10 && cur !== undefined; j++) {
      const n = byId.get(cur);
      if (!n) break;
      chain.push(n.callFrame.functionName || '(anon)');
      cur = parent.get(cur);
    }
    console.log(`  gap@${s.t.toFixed(0)}ms ${s.ms.toFixed(1)}ms stack: ${chain.join(' < ')}`);
  }
  console.log('top self-time frames:');
  for (const [id, count] of top) {
    const n = byId.get(id);
    if (!n) continue;
    const f = n.callFrame;
    const chain = [];
    let cur = id;
    for (let i = 0; i < 6 && cur !== undefined; i++) {
      const p = byId.get(cur);
      if (!p) break;
      chain.push(p.callFrame.functionName || '(anon)');
      cur = parent.get(cur);
    }
    console.log(`  ${String(count).padStart(4)} ≈${(count * 0.2).toFixed(0)}ms ${f.functionName || '(anon)'} @ ${String(f.url).split('/').pop()}:${f.lineNumber + 1}  < ${chain.slice(1).join(' < ')}`);
  }
} finally {
  await browser.close();
}
