/**
 * P346 — 光柱里的「一叠圆片」到底是哪个子系统画的？
 *
 *   node tools/probe-beam-discs.mjs
 *
 * 手法：`?torchfx=beam` 只留屏幕空间光柱（关镜头光晕）、`?torchfx=flare`
 * 只留光晕（关光柱）。同一机位各拍一张，取水平亮度剖面，数**局部极大值**：
 * 连续的光柱是 1 个峰，一叠圆片是 5~9 个峰。全部是数值判定，不做目视判读。
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

/** 水平剖面：把一条横带按列求和，去掉低频趋势后数峰。 */
const profile = async (page) => {
  const buf = await page.screenshot({ clip: { x: 0, y: 120, width: 1280, height: 300 } });
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const col = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) col[x] += data[y * width + x];
  }
  for (let x = 0; x < width; x++) col[x] /= height;

  // 去趋势：减去宽度 161 px 的滑动平均，只留「斑」而不是「坡」
  const K = 80;
  const detr = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    let s = 0;
    let n = 0;
    for (let d = -K; d <= K; d++) {
      const i = x + d;
      if (i >= 0 && i < width) { s += col[i]; n++; }
    }
    detr[x] = col[x] - s / n;
  }
  let max = 0;
  for (let x = 0; x < width; x++) max = Math.max(max, detr[x]);
  // 峰：比左右 24 px 都高，且高度 > 最大值的 12%
  const peaks = [];
  for (let x = 24; x < width - 24; x++) {
    if (detr[x] < max * 0.12) continue;
    let ok = true;
    for (let d = 1; d <= 24; d++) {
      if (detr[x - d] > detr[x] || detr[x + d] > detr[x]) { ok = false; break; }
    }
    if (ok) {
      if (peaks.length && x - peaks[peaks.length - 1] < 30) {
        if (detr[x] > detr[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = x;
      } else peaks.push(x);
    }
  }
  return { peaks, max, col, detr };
};

const run = async (torchfx) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/?preset=low&seed=1&torchfx=${torchfx}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(2600);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(1500);

  const setRow = async (key, v) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`input[data-key="${k}"]`);
      if (!el) throw new Error(`missing row ${k}`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(320);
  };
  await setRow('dn.speed', 0);
  await setRow('dn.hours', 23);
  await page.waitForTimeout(800);
  // 灯常亮
  await page.keyboard.press('f');
  await page.waitForTimeout(900);
  // 视线转出光轴，让光锥横穿画面（和用户截图同一个位姿类别）
  await page.evaluate(() => { window.terrafront.controls.pitch = 0.55; });
  await page.waitForTimeout(1200);

  const info = await page.evaluate(() => {
    const c = window.__tf.camera;
    const b = window.__tf.beam;
    const d = c.getWorldDirection(new (c.position.constructor)());
    const cos = d.x * b.dx + d.y * b.dy + d.z * b.dz;
    return {
      ang: Math.acos(Math.min(Math.max(cos, -1), 1)) * 180 / Math.PI,
      gain: +b.gain.toFixed(5),
      len: +b.len.toFixed(1),
      tan: +b.tan.toFixed(4),
      axis: [+b.dx.toFixed(3), +b.dy.toFixed(3), +b.dz.toFixed(3)],
      apex: [+b.ax.toFixed(2), +b.ay.toFixed(2), +b.az.toFixed(2)],
      cam: [+c.position.x.toFixed(2), +c.position.y.toFixed(2), +c.position.z.toFixed(2)],
    };
  });

  await page.waitForTimeout(900);
  const p1 = await profile(page);
  await page.waitForTimeout(900);
  const p2 = await profile(page);

  await page.evaluate(() => { window.terrafront.controls.pitch = 0; });
  await page.waitForTimeout(600);
  await page.keyboard.press('f');
  await setRow('dn.speed', 6);
  await page.waitForTimeout(1200);
  await page.close();

  return { torchfx, info, peaks: p1.peaks, peaks2: p2.peaks, max: p1.max, col: p1.col };
};

try {
  for (const fx of ['beam', 'flare', 'none']) {
    const r = await run(fx);
    console.log(`\n=== torchfx=${fx} ===`);
    console.log(`  cam=${r.info.cam} apex=${r.info.apex} axis=${r.info.axis} 夹角=${r.info.ang.toFixed(1)}° gain=${r.info.gain} len=${r.info.len} tan=${r.info.tan}`);
    console.log(`  峰值(第1帧) n=${r.peaks.length}  ${JSON.stringify(r.peaks)}`);
    console.log(`  峰值(第2帧) n=${r.peaks2.length}  ${JSON.stringify(r.peaks2)}`);
    const prof = Array.from(r.col).filter((_, i) => i % 40 === 0).map((v) => v.toFixed(0));
    console.log(`  列和(每 40 px): ${prof.join(' ')}`);
  }
} finally {
  await browser.close();
}
