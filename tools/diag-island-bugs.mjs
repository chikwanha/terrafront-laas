/**
 * diag-island-bugs.mjs — 两个 bug 的取证脚本（临时诊断工具）。
 *   1) island 世界的树实例数 vs 默认世界
 *   2) 小地图箭头方向 vs 实际按 W 的移动方向
 *
 * HEADED Chrome + d3d11：headless SwiftShader 在本机拿不到 WebGPU adapter。
 */
import { chromium } from 'playwright';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: [
    '--no-sandbox', '--no-first-run', '--window-position=40,40',
    '--use-angle=d3d11',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ],
});

const probe = async (name, url) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.setDefaultTimeout(240000);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  for (let i = 0; i < 480; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready || window.__laas?.error != null))) break;
    await page.waitForTimeout(500);
  }
  const err = await page.evaluate(() => window.__laas?.error ?? null);
  if (err) { console.log(name, 'BOOT FAIL', err); await page.close(); return; }
  await page.locator('#play').click();
  await page.waitForSelector('#hud:not(.hidden)', { timeout: 10000 });
  await page.mouse.click(640, 360);
  await page.waitForTimeout(1500);

  const snap = () => page.evaluate(() => {
    const e = window.__laasDbg.engine;
    const pose = window.__laas.getPose();
    const f = e.camera.getWorldDirection(new (e.camera.position.constructor)());
    return {
      p: pose.p,
      yaw: pose.yaw,
      fwd: [f.x, f.y, f.z],
      counters: { ...e.stats.counters },
      caption: document.getElementById('minimap-caption')?.textContent ?? null,
    };
  });
  const before = await snap();
  await page.keyboard.down('w');
  await page.waitForTimeout(1800);
  await page.keyboard.up('w');
  const after = await snap();

  const dp = [after.p[0] - before.p[0], after.p[2] - before.p[2]];
  const fwd2 = [before.fwd[0], before.fwd[2]];
  const dot = dp[0] * fwd2[0] + dp[1] * fwd2[1];
  const moveLen = Math.hypot(...dp);
  const fwdLen = Math.hypot(...fwd2);
  console.log(`\n=== ${name} (${url}) ===`);
  console.log('counters:', JSON.stringify(before.counters, null, 2));
  console.log('pose before:', JSON.stringify(before.p), 'yaw:', before.yaw.toFixed(3));
  console.log('camera fwd (x,z):', JSON.stringify(fwd2.map(n => +n.toFixed(3))));
  console.log('move dp (x,z):', JSON.stringify(dp.map(n => +n.toFixed(3))), 'len', moveLen.toFixed(3));
  console.log('dot(fwd, dp) =', dot.toFixed(4), 'cos =', (dot / Math.max(1e-6, moveLen * fwdLen)).toFixed(3));
  console.log('caption:', after.caption);
  console.log('errors:', errors.length, errors.slice(-5).join(' | '));
  await page.close();
};

try {
  await probe('ISLAND', 'http://127.0.0.1:8791/?world=island');
  await probe('DEFAULT', 'http://127.0.0.1:8792/');
} finally {
  await browser.close();
}
