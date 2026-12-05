/**
 * P343/P344 — 屏幕空间手电光柱（移植 terrafront SkySystem.torchBeam）。
 *
 *   node tools/probe-torch-screenspace.mjs
 *
 * 判定（全部是数值，不看图）：
 *   ① 本地玩家 mesh 锥体不再可见（本地走屏幕空间，mesh 只留给远端）
 *   ② `__tf.beam` 被逐帧喂值：on=true、gain>0、tan≈tan(14.9°)、len≤射程
 *   ③ 关灯后 gain=0（整条 shader 分支跳过，不是靠 opacity）
 *   ④ 顺着光轴看（相机与光轴夹角 < 19°）时画面几乎不动 —— 光柱必须消失
 *   ⑤ 视线离开光轴 25° 以上时，整帧有一片区域被光锥点亮（柱，不是斑）
 *   ⑥ 射程 60 → 20，len 跟着掉（说明长度来自 SpotLight 的 throw，不是常数）
 *   ⑦ 零 console 错误
 */
import { chromium } from 'playwright';
import sharp from 'sharp';
import { quietScene } from './probe-quiet.mjs';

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
  let hot20 = 0;
  let maxD = 0;
  let n = 0;
  for (let i = 0; i < on.data.length; i += on.info.channels) {
    const a = 0.2126 * off.data[i] + 0.7152 * off.data[i + 1] + 0.0722 * off.data[i + 2];
    const b = 0.2126 * on.data[i] + 0.7152 * on.data[i + 1] + 0.0722 * on.data[i + 2];
    const d = b - a;
    sum += d;
    if (d > 6) hot++;
    if (d > 20) hot20++;
    if (d > maxD) maxD = d;
    n++;
  }
  return { dMean: sum / n, hotFrac: hot / n, hot20: hot20 / n, maxD };
};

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
  /** 相机视线与光轴的夹角（度）—— 同轴淡出就是按它判的，别用 pitch 代。 */
  const axisAngle = () => page.evaluate(() => {
    const c = window.__tf.camera;
    const b = window.__tf.beam;
    const d = c.getWorldDirection(new (c.position.constructor)());
    const cos = d.x * b.dx + d.y * b.dy + d.z * b.dz;
    return Math.acos(Math.min(Math.max(cos, -1), 1)) * 180 / Math.PI;
  });
  const setPitch = async (rad) => {
    await page.evaluate((p) => { window.terrafront.controls.pitch = p; }, rad);
    await page.waitForTimeout(700);
  };

  // 夜里 23 点、时间冻结（dn.* 行不落盘，不会污染 debug-settings.json）
  await setRow('dn.speed', 0);
  await setRow('dn.hours', 23);
  // P347: 这个探针只量连续光柱；把离散尘埃关掉，免得亮点/自动测光把低幅度
  // 的 beam 差分带偏。dust 自己有 probe-torch-dust.mjs。
  await setRow('torch.dust', 0);
  await page.waitForTimeout(900);

  console.log('\n本地 mesh 锥体（应已让位给屏幕空间）：');
  const meshVis = await page.evaluate(() => Boolean(window.__tf.avatar.torchBeam?.visible));
  check(meshVis === false, '本地锥形网格不可见', `visible = ${meshVis}`);

  /** 只动 `torch.beam` 一个变量，并且先量一次同状态的噪声底（草在摆、水在动、TAA
   *  在收敛，暗场里 1 s 也能抖出 >6 灰阶的单像素）。返回 {noise, sig}。 */
  const isolateBeam = async (target) => {
    await setRow('torch.beam', 0);
    await page.waitForTimeout(1100);
    const f1 = await beamArea(page);
    await page.waitForTimeout(1100);
    const f2 = await beamArea(page);
    await setRow('torch.beam', target);
    await page.waitForTimeout(1100);
    const f3 = await beamArea(page);
    return { noise: stats(f1, f2), sig: stats(f2, f3) };
  };
  const fmt = (s) => `>6:${(s.hotFrac * 100).toFixed(2)}% >20:${(s.hot20 * 100).toFixed(2)}% max:+${s.maxD.toFixed(0)}`;

  console.log('\n关灯测底噪：');
  const off = await beam();
  check(off.on === false || off.gain === 0, '关灯时 gain = 0', `on=${off.on} gain=${off.gain}`);

  // 灯保持常亮，后面只拨 `torch.beam`；关灯时光轴是上一帧的残值，量夹角会骗人。
  // 读到真正 on 才往下走 —— 偶发丢键会让后面 11 项全变成假失败。
  for (let k = 0; k < 3 && !((await beam()).on); k++) {
    await page.keyboard.press('f');
    await page.waitForTimeout(900);
  }
  const on = await beam();
  check(on.on === true && on.gain > 0, '光柱数据被逐帧喂到合成里', `gain=${on.gain}`);
  check(Math.abs(on.tan - Math.tan((14.9 * Math.PI) / 180)) < 0.005, '半角来自 SpotLight 的活值', `tan=${on.tan}`);
  check(on.len > 1 && on.len <= 60.5, '长度 = 射线命中/射程，不是常数', `len=${on.len.toFixed(1)}`);

  console.log('\n同轴视角（顺着光轴看，光柱应当消失）：');
  // 上一轮探针/手动操作可能把 pitch 留在别处；追尾相机会平滑跟随，写一次
  // 不够。写到位再判，避免把「位姿没复位」误判成光柱回归。
  let ang = 999;
  for (let k = 0; k < 4 && ang > 19; k++) {
    await setPitch(0);
    ang = await axisAngle();
  }
  check(ang < 19, '相机确实和光轴同轴', `夹角 ${ang.toFixed(1)}°`);
  const coax = await isolateBeam(0.065);
  console.log(`    噪声底 ${fmt(coax.noise)}`);
  console.log(`    光柱项 ${fmt(coax.sig)}`);
  // 绝对阈值会被帧噪声带偏：这一帧草地/水面的帧间抖动就有 1.3~4.5% 的 >20 灰阶
  // 像素，和「光柱有没有出现」是同一个量级。改成相对判据 —— 同轴时被点亮的面积
  // 必须和噪声同一量级（< 1.6 倍）。实测：宽门 1.76% vs 噪声 1.35%（1.30 倍），
  // 把门窄到 6° 后是 2.65% vs 0.42%（6.3 倍，亮环回来了）。
  check(coax.sig.hot20 < coax.noise.hot20 * 1.6 + 0.001, '同轴时光柱项与帧间噪声同量级（只剩地面光斑）', `${(coax.sig.hot20 * 100).toFixed(2)}% vs 噪声 ${(coax.noise.hot20 * 100).toFixed(2)}%`);

  console.log('\n把同轴淡出关掉（torch.axisFade = 0）：');
  await setRow('torch.axisFade', 0);
  const raw = await isolateBeam(0.065);
  console.log(`    噪声底 ${fmt(raw.noise)}`);
  console.log(`    光柱项 ${fmt(raw.sig)}`);
  // P346: 这里以前断言「关掉 gate 光柱就回来」。现在关掉也不会回来，而且这是对的：
  // 同轴时所有能碰到锥体的视线都落在 A ≤ 0 那一支（视线与锥壁的夹角小于半角），
  // 按 terrafront 的判据 chord 无意义、直接丢掉，所以整条柱是几何上空的，
  // 不是被 gate 掐掉的。P345 的补集写法能在这里画出东西，但那正是「一叠圆片」的来源。
  check(raw.sig.hot20 < 0.02, '同轴即使关掉 gate 也不出柱（A ≤ 0 分支本身为空，不是被门掐掉）', `${(raw.sig.hot20 * 100).toFixed(2)}%`);
  await setRow('torch.axisFade', 1);

  console.log('\n视线离开光轴（光锥横穿视野）：');
  // 走路时手电沿身体朝向、保持水平，所以抬头/低头就是把视线转出光轴
  let pitchSign = 1;
  await setPitch(0.55);
  ang = await axisAngle();
  if (ang < 25) {
    pitchSign = -1;
    await setPitch(-0.55);
    ang = await axisAngle();
  }
  check(ang > 25, '相机确实离开了光轴', `夹角 ${ang.toFixed(1)}° (pitchSign ${pitchSign})`);
  const lit = await isolateBeam(0.065);
  console.log(`    噪声底 ${fmt(lit.noise)}`);
  console.log(`    光柱项 ${fmt(lit.sig)}`);
  check(lit.sig.hot20 > lit.noise.hot20 + 0.01, '光柱在画面里占出一片（不是整屏发灰）', `${(lit.sig.hot20 * 100).toFixed(2)}% vs 噪声 ${(lit.noise.hot20 * 100).toFixed(2)}%`);

  console.log('\n射程 60 → 20：');
  await setRow('torch.range', 20);
  await page.waitForTimeout(900);
  const near = await beam();
  check(near.len <= 20.5, '长度跟着射程掉', `len=${near.len.toFixed(1)}`);
  await setRow('torch.range', 60);

  // WebGPU 在无 GPU 回退 WebGL2 时会打一条 console.error，属环境噪声；
  // 「17 samplers > 16」是 P343 之前就在的（avatar 的 MeshPhysical 变体），
  // 后续的 Invalid PipelineLayout / BindGroupLayout 都是它的级联，一并放过。
  const real = errs.filter((t) => !/WebGPU|webgpu|swiftshader|Fallback|samplers|Invalid (Pipeline|BindGroup)Layout/i.test(t));
  check(real.length === 0, '零 console 错误', real.slice(0, 2).join(' | '));

  // 复原：关灯、时间流速、视角
  await page.keyboard.press('f');
  await setRow('dn.speed', 6);
  await setRow('torch.dust', 2.5);
  await setPitch(0);
  // 面板值会 debounce 落盘，等它写完再关浏览器（否则存档停在探针中途的值）
  await page.waitForTimeout(1200);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
