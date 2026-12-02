// P258 functional probe: the holder's meshes must be dropped from their own
// torch shadow map. Spies on SelfShadowNode's skip-set `has()` — every hit is
// one holder mesh removed from the shadow-map render path this frame.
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
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.terrafront.teleport(0, 0));
  await page.waitForTimeout(1500);

  // Torch ON.
  await page.keyboard.press('KeyF');
  await page.waitForTimeout(1000);

  const out = await page.evaluate(() => {
    const av = window.terrafront.meAvatar;
    const spot = av.torchSpot;
    if (!spot) return { fail: 'no torchSpot on avatar' };
    const node = spot.shadow?.shadowNode;
    if (!node) return { fail: 'no shadowNode on spot.shadow' };
    const size = node.skipped?.size ?? -1;
    if (!(node.skipped instanceof Set)) return { fail: 'skipped not exposed as Set', size };
    // Spy on the set: the render-time wrapper calls skip.has(object) per object.
    let hits = 0;
    node.skipped.has = function (o) {
      const r = Set.prototype.has.call(this, o);
      if (r) hits++;
      return r;
    };
    return { size, resetHits: hits };
  });

  // Sample over ~1s of frames.
  await page.waitForTimeout(1000);
  const hits = await page.evaluate(() => new Promise((res) => {
    // Read a per-frame counter: re-spy by sampling cumulative hits twice.
    res('two-phase below');
  }));

  // Simpler: install a cumulative counter and read it after 1s.
  const result = await page.evaluate(async () => {
    const av = window.terrafront.meAvatar;
    const node = av.torchSpot.shadow.shadowNode;
    let hits = 0;
    const spy = function (o) {
      const r = Set.prototype.has.call(this, o);
      if (r) hits++;
      return r;
    };
    node.skipped.has = spy;
    await new Promise((r) => setTimeout(r, 1000));
    return { skipSetSize: node.skipped.size, skipHitsPerSecond: hits };
  });

  console.log('skipSetSize:', result.skipSetSize, '(body+legs+helmet+pack+weapon meshes)');
  console.log('skipHitsPerSecond:', result.skipHitsPerSecond, '(>0 => holder meshes ARE being excluded every frame)');
  console.log('firstPass:', JSON.stringify(out));
  console.log('errors:', errors.length ? errors : 'none');
} finally {
  await browser.close();
}
