/**
 * P331 — 首发弹着点 vs 准星圈：把「开火那一刻用的是多大的锥」量出来。
 *
 *   node tools/probe-first-shot.mjs
 *
 * 历史：P331 之前开火那一帧先 `me.burst += 1` 再解算（客户端 fire 分支、
 * 服务端 tick 的 shotQueue 分支都是先自增后解算），于是**首发就吃掉 1 发后坐**。
 * P332 已改为「先解算、后记账」（`noteShot` 在 `launchLocalRound` 之后），
 * 所以本工具现在是一次回归体检：每发记的 `spreadMoa` 应等于该发的 S(n)，
 * 首发应等于 Base。
 *
 * 数据来源是 `__tf.xhair`：
 *   gap        本帧画的圈的半径（px）          → /pxPerRad 得 MOA
 *   fireLog    最近 12 发的 { burst, ringMoa }  —— ringMoa 是该发真正用的锥
 * `shotLog[].rf` 是同一发记在弹着点上的环半径，可交叉验证。
 *
 * 这是诊断工具，不做 pass/fail：要不要「首发不吃后坐」是设计决定。
 */
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const MOA = 0.0002908882;

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(2600);
  await page.evaluate(() => {
    // 没有 pointer lock 时 mouse.down 到不了 canvas，开火标志永远不置位。
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(1800); // 等 burst 归零（呼吸会让圈小幅脉动）

  const snap = () => page.evaluate(() => ({
    gap: window.__tf.xhair.gap,
    px: window.__tf.xhair.pxPerRad,
    total: window.__tf.xhair.disp.total,
    burst: window.__tf.me.burst,
    log: window.__tf.xhair.fireLog.map((f) => ({
      burst: f.burst, ringMoa: f.ringMoa, spreadMoa: f.spreadMoa, speed: f.speed,
    })),
  }));

  const idle = await snap();
  const idleMoa = (idle.gap / idle.px) / MOA;
  console.log(`静止 burst ${idle.burst.toFixed(2)}：圈 ${idle.gap.toFixed(2)} px = ${idleMoa.toFixed(1)} MOA`
    + `（预算 total ${idle.total.toFixed(1)} MOA）`);

  // 按住 ~400 ms：低帧率下单帧点击会被吞掉，400 ms 至少跨 2–3 帧。
  await page.evaluate(() => {
    document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
  });
  await page.waitForTimeout(400);

  const after = await snap();
  if (!after.log.length) {
    console.log('没记录到开火（检查 #play 是否点了、canvas 是否拿到 pointer lock）');
  } else {
    console.log('\n #  burst  曲线S(n)  该发用的锥(MOA)  ×静止圈  备注');
    after.log.forEach((f, i) => {
      console.log(` ${i + 1}  ${String(f.burst).padStart(6)}  ${(f.spreadMoa ?? 0).toFixed(1).padStart(9)}  ${f.ringMoa.toFixed(1).padStart(14)}`
        + `  ${(f.ringMoa / idleMoa).toFixed(2).padStart(7)}x  ${i === 0 ? '← 首发' : ''}`);
    });
    const first = after.log[0];
    console.log(`\n首发 burst=${first.burst.toFixed(2)}，锥 ${first.ringMoa.toFixed(1)} MOA；`
      + `静止圈 ${idleMoa.toFixed(1)} MOA → 相差 ${(first.ringMoa / idleMoa).toFixed(2)}x`);
    console.log(first.burst === 0
      ? '  首发 burst=0：锥就是静止圈（P331 已修）。'
      : '  首发仍带着上一发的账（burst≠0），检查 noteShot 是否在解算之后。');
  }
} finally {
  await browser.close();
}
