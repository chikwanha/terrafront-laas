/**
 * P343 — 屏幕空间手电光柱（移植 terrafront SkySystem.torchBeam）。
 *
 *   node tools/probe-torch-screenspace.mjs
 *
 * 判定（全部是数值，不看图）：
 *   ① 本地玩家 mesh 锥体不再可见（本地走屏幕空间，mesh 只留给远端）
 *   ② `__tf.beam` 被逐帧喂值：on=true、gain>0、tan≈tan(14.9°)、len≤射程
 *   ③ 关灯后 gain=0（整条 shader 分支跳过，不是靠 opacity）
 *   ④ 夜里抬头 35° 时，画面中央带的平均亮度在开灯后明显上升
 *      （光柱打在空气/天空上；光斑在画面外，所以这条测的是柱不是斑）
 *   ⑤ 射程 60 → 20，len 跟着掉（说明长度来自 SpotLight 的 throw，不是常数）
 *   ⑥ 零 console 错误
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

let pass = 0;
let fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`); }
};

/** 整帧（去掉 HUD 边角）里被点亮了多少：平均亮度 + 明显变亮的像素占比。 */
const beamArea = async (page) => {
  const buf = await page.screenshot({ clip: { x: 120, y: 40, width: 1040, height: 620 } });
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  return { data, info };
};
const stats = (off, on) => {
  let sum = 0;
  let hot = 0;
  let n = 0;
  for (let i = 0; i < on.data.length; i += on.info.channels) {
    const a = 0.2126 * off.data[i] + 0.7152 * off.data[i + 1] + 0.0722 * off.data[i + 2];
    const b = 0.2126 * on.data[i] + 0.7152 * on.data[i + 1] + 0.0722 * on.data[i + 2];
    sum += b - a;
    if (b - a > 6) hot++;
    n++;
  }
  return { dMean: sum / n, hotFrac: hot / n };
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(2600);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(1000);

  await page.waitForTimeout(1200);

  const setRow = async (key, v) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`input[data-key="${k}"]`);
      if (!el) throw new Error(`missing row ${k}`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(350);
  };
  const beam = () => page.evaluate(() => {
    const b = window.__tf.beam;
    return { on: b.on, gain: +b.gain.toFixed(5), tan: +b.tan.toFixed(4), len: +b.len.toFixed(2) };
  });

  // 夜里 23 点、时间冻结（dn.* 行不落盘，不会污染 debug-settings.json）
  await setRow('dn.speed', 0);
  await setRow('dn.hours', 23);
  await page.waitForTimeout(900);

  console.log('\n本地 mesh 锥体（应已让位给屏幕空间）：');
  const meshVis = await page.evaluate(() => Boolean(window.__tf.avatar.torchBeam?.visible));
  check(meshVis === false, '本地锥形网格不可见', `visible = ${meshVis}`);

  console.log('\n抬头 29°（走路时手电沿身体朝向、保持水平 → 光锥横穿视野）：');
  const pitchSign = await page.evaluate(() => {
    window.terrafront.controls.pitch = 0.50;
    return 1;
  });
  await page.waitForTimeout(400);
  let dirY = await page.evaluate(() => window.__tf.camera.getWorldDirection(new (window.__tf.camera.position.constructor)()).y);
  if (dirY < 0.2) {
    await page.evaluate(() => { window.terrafront.controls.pitch = -0.50; });
    await page.waitForTimeout(400);
    dirY = await page.evaluate(() => window.__tf.camera.getWorldDirection(new (window.__tf.camera.position.constructor)()).y);
  }
  check(dirY > 0.2, '相机确实朝上（光斑在画面外）', `dir.y = ${dirY.toFixed(2)} (pitchSign ${pitchSign})`);

  console.log('\n关灯测底噪：');
  const off = await beam();
  check(off.on === false || off.gain === 0, '关灯时 gain = 0', `on=${off.on} gain=${off.gain}`);
  const offFrame = await beamArea(page);

  console.log('\n开灯：');
  await page.keyboard.press('f');
  await page.waitForTimeout(900);
  const on = await beam();
  check(on.on === true && on.gain > 0, '光柱数据被逐帧喂到合成里', `gain=${on.gain}`);
  check(Math.abs(on.tan - Math.tan((14.9 * Math.PI) / 180)) < 0.005, '半角来自 SpotLight 的活值', `tan=${on.tan}`);
  check(on.len > 1 && on.len <= 60.5, '长度 = 射线命中/射程，不是常数', `len=${on.len.toFixed(1)}`);
  const onFrame = await beamArea(page);
  const st = stats(offFrame, onFrame);
  console.log(`    整帧平均 +${st.dMean.toFixed(2)} /255，变亮>6 的像素占 ${(st.hotFrac * 100).toFixed(2)}%`);
  check(st.hotFrac > 0.01, '开灯后有一片区域被光锥点亮（不是整屏发灰）', `${(st.hotFrac * 100).toFixed(2)}%`);

  console.log('\n射程 60 → 20：');
  await setRow('torch.range', 20);
  await page.waitForTimeout(900);
  const near = await beam();
  check(near.len <= 20.5, '长度跟着射程掉', `len=${near.len.toFixed(1)}`);
  await setRow('torch.range', 60);

  // WebGPU 在无 GPU 回退 WebGL2 时会打一条 console.error，属环境噪声
  const real = errs.filter((t) => !/WebGPU|webgpu|swiftshader|Fallback/i.test(t));
  check(real.length === 0, '零 console 错误', real.slice(0, 2).join(' | '));

  // 复原：关灯、时间流速、视角
  await page.keyboard.press('f');
  await setRow('dn.speed', 6);
  await page.evaluate(() => { window.terrafront.controls.pitch = 0; });
  // 面板值会 debounce 落盘，等它写完再关浏览器（否则存档停在探针中途的值）
  await page.waitForTimeout(1200);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
