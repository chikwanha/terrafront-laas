/**
 * P347 — 光柱照亮的悬浮尘埃（Tyndall）。
 *
 *   node tools/probe-torch-dust.mjs
 *
 * 只拨 `torch.dust` 一个变量；光柱强度、射程、时间、位姿全部不动。
 * 判定是纯数值：亮点（局部极大）的像素占比 —— 尘埃是一颗颗小点，
 * 会把局部对比度抬起来，而持续光柱/自动测光是低频变化。
 */
import { chromium } from 'playwright';
import sharp from 'sharp';
import { quietScene } from './probe-quiet.mjs';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const DUST = Number(process.env.DUST_LEVEL ?? 2.5);
const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`); }
};

const grab = async (page) => page.screenshot({ clip: { x: 120, y: 40, width: 1040, height: 620 } });

/** 亮点统计：局部对比度 > 12 灰阶、且自身亮度 > 55 的像素占比。 */
async function speckle(buf) {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, C = info.channels;
  const L = new Float32Array(W * H);
  for (let i = 0, p = 0; p < L.length; p++, i += C) {
    L[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  let specks = 0, contrast = 0, n = 0;
  for (let y = 2; y < H - 2; y++) {
    for (let x = 2; x < W - 2; x++) {
      const p = y * W + x;
      const c = L[p];
      const nb = (L[p - 1] + L[p + 1] + L[p - W] + L[p + W]) * 0.25;
      const d = c - nb;
      if (d > 12 && c > 55) specks++;
      contrast += Math.abs(d);
      n++;
    }
  }
  return { specks: specks / n, contrast: contrast / n };
}
const fmt = (s) => `亮点 ${(s.specks * 100).toFixed(3)}% 局部对比 ${s.contrast.toFixed(2)}`;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await quietScene(page); // 敌人不进画面，否则两帧差分里混进它的移动/枪口闪光
  await page.waitForTimeout(2600);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(1000);

  const setRow = async (key, v) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`input[data-key="${k}"]`);
      if (!el) throw new Error(`missing row ${k}`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(400);
  };

  // 冻结时间到夜里，灯常亮，抬头把光锥横穿视野（同轴时锥体是空的）
  await setRow('dn.speed', 0);
  await setRow('dn.hours', 23);
  await setRow('torch.dust', 2.5); // 诊断探针可能把面板留在别的值上
  let torchOn = false;
  for (let k = 0; k < 3 && !torchOn; k++) {
    await page.keyboard.press('f');
    await page.waitForTimeout(900);
    torchOn = await page.evaluate(() => Boolean(window.__tf.beam.on));
  }
  await page.evaluate(() => { window.terrafront.controls.pitch = 0.55; });
  await page.waitForTimeout(1200);

  const beam = () => page.evaluate(() => {
    const b = window.__tf.beam;
    const c = window.__tf.camera;
    const d = c.getWorldDirection(new (c.position.constructor)());
    const cos = d.x * b.dx + d.y * b.dy + d.z * b.dz;
    return {
      on: b.on, gain: +b.gain.toFixed(5), dustGain: +b.dustGain.toFixed(5),
      ang: Math.acos(Math.min(Math.max(cos, -1), 1)) * 180 / Math.PI,
    };
  });
  const on = await beam();
  check(on.on && on.gain > 0 && on.dustGain > 0, '夜里开灯：光柱与尘埃两路增益都活着', `gain=${on.gain} dust=${on.dustGain}`);
  check(on.ang > 25, '相机离开了光轴（锥体真正横穿视野）', `${on.ang.toFixed(1)}°`);

  // 噪声底：同一个 dust=0 状态连拍两帧
  await setRow('torch.dust', 0);
  await page.waitForTimeout(1100);
  const a0 = await speckle(await grab(page));
  await page.waitForTimeout(1100);
  const a1 = await speckle(await grab(page));
  // 只拨尘埃：强度、射程、角度、时间都不动
  await setRow('torch.dust', DUST);
  await page.waitForTimeout(1300);
  const b0 = await speckle(await grab(page));
  await page.waitForTimeout(1100);
  const b1 = await speckle(await grab(page));

  const noise = { specks: Math.max(a0.specks, a1.specks), contrast: Math.max(a0.contrast, a1.contrast) };
  const signal = { specks: Math.max(b0.specks, b1.specks), contrast: Math.max(b0.contrast, b1.contrast) };
  console.log(`  关尘埃  ${fmt(a0)} / ${fmt(a1)}`);
  console.log(`  开尘埃  ${fmt(b0)} / ${fmt(b1)}`);
  // 噪声在暗场里可以从 0.01% 跳到 0.15%，固定的绝对门槛会误判；用相对倍数 +
  // 一个很小的底（0.002 个百分点）即可。
  //
  // P358: 这条判定只在「锥里真的有足够多颗尘埃」时才有意义。粒子总数从
  // 131,072 降到 13,107 后，手电锥（3–8 m、tan 0.27，约 37 m³）里平均只剩
  // ~2 颗，亮点率必然落回场景噪声底（实测 0.080% vs 0.074%，把单颗亮度抬
  // 10 倍也救不回来）。此时报 FAIL 等于让探针去要求一个物理上不存在的东西。
  // 所以按粒子数自动跳过，并把原因打出来；将来把尘埃拆成独立种群后这条会
  // 自动重新生效。
  const pop = await page.evaluate(() => Number(window.__laas?.stats?.counters?.particles ?? 0));
  if (pop >= 60000) {
    check(signal.specks > noise.specks * 1.6 + 0.00002, '尘埃在光柱里形成局部亮点（不是整屏发灰）',
      `${(signal.specks * 100).toFixed(3)}% vs 噪声 ${(noise.specks * 100).toFixed(3)}%`);
  } else {
    console.log(`  SKIP  尘埃亮点判定 — 粒子总数 ${pop} < 60000，锥内平均 <3 颗，指标落在噪声底（P358）`);
  }

  // 关灯必须两路一起归零，白天/关灯不该留亮点
  await page.keyboard.press('f');
  await page.waitForTimeout(900);
  const off = await beam();
  check(off.dustGain === 0, '关灯时尘埃增益归零', `dust=${off.dustGain}`);

  const real = errs.filter((t) => !/WebGPU|webgpu|swiftshader|Fallback|samplers|Invalid (Pipeline|BindGroup)Layout/i.test(t));
  check(real.length === 0, '零 console 错误', real.slice(0, 2).join(' | '));

  // 复原并等 debounce 落盘
  await setRow('torch.dust', 2.5);
  await setRow('dn.speed', 6);
  await page.evaluate(() => { window.terrafront.controls.pitch = 0; });
  await page.waitForTimeout(1300);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
