// P264b: CPU-profile the frame submit phase (renderer.render / post.render)
// to find where the ~25ms/frame of cpu.submit actually goes.
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';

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
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  try {
    const play = await page.$('#play');
    if (play) await play.click({ timeout: 5000 });
  } catch { /* start screen may auto-dismiss */ }
  await page.waitForTimeout(6000);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
  await cdp.send('Profiler.start');
  await page.waitForTimeout(3000);
  const { profile } = await cdp.send('Profiler.stop');

  // build node map, aggregate self time
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const total = profile.samples ? profile.samples.length : 0;
  for (const id of profile.samples ?? []) {
    self.set(id, (self.get(id) ?? 0) + 1);
  }
  const agg = new Map();
  for (const [id, n] of nodes) {
    const s = self.get(id) ?? 0;
    if (!s) continue;
    const url = (n.callFrame.url || '').replace(/^.*\/(src|node_modules)\//, '$1/');
    const key = `${n.callFrame.functionName || '(anon)'} @ ${url}:${n.callFrame.lineNumber}`;
    agg.set(key, (agg.get(key) ?? 0) + s);
  }
  const sorted = [...agg.entries()].sort((a, b) => b[1] - a[1]);
  console.log(`samples: ${total} (~${(total * 0.1 / 1000).toFixed(2)}s)`);
  console.log('top self-time (ms):');
  for (const [k, v] of sorted.slice(0, 30)) {
    console.log(`  ${(v * 0.1).toFixed(1).padStart(8)}  ${k}`);
  }

  // also aggregate by url (src file) for a coarser map
  const byUrl = new Map();
  for (const n of nodes) {
    const s = self.get(n.id) ?? 0;
    if (!s) continue;
    const url = (n.callFrame.url || '').replace(/^.*\/(src|node_modules|three)\//, '$1/');
    byUrl.set(url, (byUrl.get(url) ?? 0) + s);
  }
  console.log('\nby file:');
  for (const [k, v] of [...byUrl.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`  ${(v * 0.1).toFixed(1).padStart(8)}  ${k}`);
  }
} finally {
  await browser.close();
}
