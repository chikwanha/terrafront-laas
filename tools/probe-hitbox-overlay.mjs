/** P380: verify the QA hit-box overlay is both live and actually VISIBLE.
 *  The wireframe must (a) read the authority tier tables, (b) draw real fat
 *  lines, (c) put coloured pixels on screen, (d) flash the resolved tier. */
import { chromium } from 'playwright';
import sharp from 'sharp';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
function countColour(buf) {
  return sharp(buf).raw().toBuffer().then((d) => {
    let red = 0, blue = 0, yellow = 0;
    for (let i = 0; i + 2 < d.length; i += 3) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (r > 140 && g < 120 && b < 120 && r - g > 50) red++;
      if (b > 140 && g > 130 && r < 150 && b - r > 50) blue++;
      if (r > 150 && g > 130 && b < 130 && r - b > 60 && g - b > 40) yellow++;
    }
    return { red, blue, yellow };
  });
}
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 240)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 240)); });
  await page.goto('http://127.0.0.1:8791/?hitbox=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => window.__laas?.ready, null, { timeout: 240000 });
  await page.getByRole('button', { name: '进入战场' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  await page.waitForTimeout(2500);

  const r = await page.evaluate(() => {
    const T = window.terrafront;
    const g = T.engine.scene.getObjectByName('qa-hitboxes');
    const layers = g ? g.children.map((c) => ({
      kind: c.type,
      color: c.material.color.getHexString(),
      width: c.material.linewidth,
      segs: c.geometry.instanceCount,
      visible: c.visible,
      depthTest: c.material.depthTest,
    })) : [];
    return { on: T.hitboxes(), groupVisible: g?.visible, layers, mobs: T.mobs.count,
      bundle: performance.getEntriesByType('resource').filter((x) => x.name.endsWith('.js')).map((x) => x.name.split('/').pop()) };
  });
  const onPixels = await countColour(await page.screenshot());
  await page.evaluate(() => window.terrafront.hitboxes(false));
  await page.waitForTimeout(450);
  const offPixels = await countColour(await page.screenshot());
  const delta = {
    red: onPixels.red - offPixels.red,
    blue: onPixels.blue - offPixels.blue,
    yellow: onPixels.yellow - offPixels.yellow,
  };

  await page.evaluate(() => window.terrafront.hitboxes(true));
  await page.waitForTimeout(250);
  const flashed = await page.evaluate(() => {
    const T = window.terrafront;
    const cam = T.engine.camera.position;
    let best = null, bestD = Infinity;
    for (const m of T.mobs.values()) {
      if (!m.alive) continue;
      const d = (m.x - cam.x) ** 2 + (m.z - cam.z) ** 2;
      if (d < bestD) { bestD = d; best = m; }
    }
    if (best) T.net.onMobHit?.({ id: best.id, by: -1, hp: 99, k: 1, z: 0 });
    return !!best;
  });
  await page.waitForTimeout(200);
  const flashSegs = await page.evaluate(() => {
    const g = window.terrafront.engine.scene.getObjectByName('qa-hitboxes');
    return g.children[3].geometry.instanceCount;
  });
  const totalSegs = r.layers.reduce((a, l) => a + l.segs, 0);
  const visible = delta.red + delta.blue + delta.yellow;
  console.log(JSON.stringify({ ...r, delta, visiblePixels: visible, flashSegs, flashed,
    errors: errs.length,
    verdict: r.on && r.layers.length === 4 && r.layers.every((l) => l.kind === 'LineSegments2'
      && l.width >= 3 && l.depthTest === false) && totalSegs > 500 && visible > 1500
      && flashed && flashSegs > 0 && errs.length === 0 ? 'PASS' : 'FAIL' }));
  if (errs.length) console.log(errs.slice(0, 5).join('\n'));
} finally { await browser.close(); }
