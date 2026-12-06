/**
 * diag-minimap-arrow.mjs — 量小地图橙色箭头指向 vs 玩家实际移动方向。
 * 直接读 canvas 像素，不靠猜 yaw/canvas-rotate 约定。
 */
import { chromium } from 'playwright';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(240000);
  await page.goto('http://127.0.0.1:8791/?world=island', { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 480; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready || window.__laas?.error != null))) break;
    await page.waitForTimeout(500);
  }
  await page.locator('#play').click();
  await page.waitForSelector('#hud:not(.hidden)');
  await page.mouse.click(640, 360);
  await page.waitForTimeout(1000);

  // M 放大到 378 px，像素多好算
  await page.keyboard.press('m');
  await page.waitForTimeout(300);

  const read = () => page.evaluate(() => {
    const c = document.getElementById('minimap');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const W = c.width;
    let ax = 0, ay = 0, an = 0;       // 橙色箭头 (255,138,92) 质心
    const pts = [];
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (r > 225 && g > 115 && g < 165 && b > 70 && b < 120) {
          ax += x; ay += y; an++; pts.push([x, y]);
        }
      }
    }
    // 三角形质心在中心偏后；离质心最远的橙色像素才是尖端
    let tip = null, far = -1;
    if (an) {
      ax /= an; ay /= an;
      for (const [x, y] of pts) {
        const dd = (x - ax) ** 2 + (y - ay) ** 2;
        if (dd > far) { far = dd; tip = [x, y]; }
      }
    }
    const pose = window.__laas.getPose();
    const f = window.__laasDbg.engine.camera.getWorldDirection(
      new (window.__laasDbg.engine.camera.position.constructor)(),
    );
    return {
      W,
      arrow: an ? [ax, ay] : null,
      tip,
      arrowN: an,
      p: pose.p, yaw: pose.yaw,
      fwd: [f.x, f.z],
      caption: document.getElementById('minimap-caption').textContent,
    };
  });

  const a = await read();
  await page.keyboard.down('w');
  await page.waitForTimeout(2200);
  await page.keyboard.up('w');
  const b = await read();

  console.log('before:', JSON.stringify(a));
  console.log('after :', JSON.stringify(b));
  if (a.tip && b.tip) {
    const dpx = b.p[0] - a.p[0], dpz = b.p[2] - a.p[2];
    // 修正后的映射：sx = x*scale, sy = z*scale（−z 是北 → canvas y 减小 = 上）
    console.log('world move (x,z):', dpx.toFixed(2), dpz.toFixed(2));
    console.log('=> map move should be (sx,sy):', dpx.toFixed(2), dpz.toFixed(2));
    // 尖端相对橙色质心（三角形质心偏后，尖端 = 最远像素）
    const dx = a.tip[0] - a.arrow[0], dy = a.tip[1] - a.arrow[1];
    console.log('tip - centroid (canvas x,y):', dx.toFixed(2), dy.toFixed(2));
    console.log('=> arrow world dir (x,z):', dx.toFixed(2), dy.toFixed(2));
    // 两者都在 canvas 坐标下直接点乘
    const cos = (dpx * dx + dpz * dy) / (Math.hypot(dpx, dpz) * Math.hypot(dx, dy));
    console.log('cos(mapMove, arrowCanvas) =', cos.toFixed(3), cos > 0 ? 'SAME' : 'REVERSED');
  }
} finally {
  await browser.close();
}
