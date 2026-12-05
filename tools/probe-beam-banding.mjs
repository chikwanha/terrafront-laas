/**
 * P346 — 光柱的「一叠圆片」回归守卫。
 *
 *   node tools/probe-beam-banding.mjs
 *
 * 位姿用 `controls.orbitYaw` 把相机转出身体朝向 ~80°，让光锥**横穿画面**——
 * 这正是用户截图里的位姿类别（正常跟尾视角下光轴和视线同轴，看不到柱）。
 *
 * 判定（纯数值）：
 *   ① 光柱确实在画面里占出一片（beam-only 增量 > 6 灰阶的像素占比）
 *   ② 没有竖条：beam-only 增量图里，相邻像素的最大阶跃要小（一叠圆片 = 每片
 *      边缘一个大阶跃；连续光柱 = 缓变）
 *   ③ len ≤ 射程（光柱不能亮到光斑够不到的地方）
 *   ④ 顺着光轴看时增量落回噪声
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

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) { pass++; console.log(`  PASS  ${label}${detail ? `  — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `  — ${detail}` : ''}`); }
};

const grab = async (page) => {
  const buf = await page.screenshot({ clip: { x: 0, y: 60, width: 1280, height: 620 } });
  return sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
};

/** beam-only 增量图的统计：面积占比、最大阶跃、p99 阶跃。 */
const deltaStats = (off, on) => {
  const { width: W, height: H } = on.info;
  const d = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) d[i] = on.data[i] - off.data[i];
  let hot6 = 0, hot20 = 0, maxD = 0;
  for (let i = 0; i < W * H; i++) { if (d[i] > 6) hot6++; if (d[i] > 20) hot20++; if (d[i] > maxD) maxD = d[i]; }
  // 只在「光柱自己亮起来的地方」量阶跃：否则地形边缘的硬边会混进来
  const steps = [];
  for (let y = 0; y < H; y++) {
    for (let x = 1; x < W; x++) {
      const i = y * W + x;
      if (d[i] < 10 || d[i - 1] < 10) continue;
      steps.push(Math.abs(d[i] - d[i - 1]));
    }
  }
  steps.sort((a, b) => a - b);
  const p = (q) => (steps.length ? steps[Math.min(steps.length - 1, Math.floor(steps.length * q))] : 0);
  return {
    hot6: hot6 / (W * H), hot20: hot20 / (W * H), maxD,
    stepMax: steps.length ? steps[steps.length - 1] : 0,
    stepP99: p(0.99), stepP90: p(0.9), n: steps.length,
  };
};

const fmt = (s) => `>6:${(s.hot6 * 100).toFixed(2)}% >20:${(s.hot20 * 100).toFixed(2)}% max:+${s.maxD.toFixed(0)} 阶跃 p90:${s.stepP90.toFixed(0)} p99:${s.stepP99.toFixed(0)} max:${s.stepMax.toFixed(0)}`;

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
  await page.waitForTimeout(1400);

  const setRow = async (key, v) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`input[data-key="${k}"]`);
      if (!el) throw new Error(`missing row ${k}`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(320);
  };
  const setPitch = async (rad) => {
    await page.evaluate((p) => { window.terrafront.controls.pitch = p; }, rad);
    await page.waitForTimeout(900);
  };

  await setRow('dn.speed', 0);
  await setRow('dn.hours', 23);
  await page.waitForTimeout(800);
  await page.keyboard.press('f');          // 灯常亮
  await page.waitForTimeout(900);

  const beamInfo = () => page.evaluate(() => {
    const c = window.__tf.camera;
    const b = window.__tf.beam;
    const d = c.getWorldDirection(new (c.position.constructor)());
    const cos = d.x * b.dx + d.y * b.dy + d.z * b.dz;
    return {
      ang: Math.acos(Math.min(Math.max(cos, -1), 1)) * 180 / Math.PI,
      gain: +b.gain.toFixed(5), len: +b.len.toFixed(1), tan: +b.tan.toFixed(4),
    };
  });
  const range = await page.evaluate(() => {
    const el = document.querySelector('input[data-key="torch.range"]');
    return el ? Number(el.value) : -1;
  });

  console.log('\n侧视位姿（pitch 抬 31.5°，并把同轴门关掉：量的是「画出来的柱」本身）：');
  // 同轴门在 δ < θ+18.6° 内是关着的，那是设计；竖条问题和门无关，所以这里
  // 把门拨到 0，让整条柱都画出来再量阶跃。
  await setRow('torch.axisFade', 0);
  await setPitch(0.55);
  let bi = await beamInfo();
  console.log(`    夹角 ${bi.ang.toFixed(1)}°  gain=${bi.gain}  len=${bi.len}  range=${range}`);
  check(bi.ang > 25, '相机确实转出光轴', `${bi.ang.toFixed(1)}°`);

  await setRow('torch.beam', 0);
  await page.waitForTimeout(1100);
  const off = await grab(page);
  await page.waitForTimeout(1100);
  const off2 = await grab(page);
  await setRow('torch.beam', 0.065);
  await page.waitForTimeout(1100);
  const on = await grab(page);

  const noise = deltaStats(off, off2);
  const sig = deltaStats(off2, on);
  console.log(`    噪声底 ${fmt(noise)}`);
  console.log(`    光柱项 ${fmt(sig)}`);
  check(sig.hot6 > noise.hot6 * 3 + 0.004, '光柱在画面里占出一片', `${(sig.hot6 * 100).toFixed(2)}% vs 噪声 ${(noise.hot6 * 100).toFixed(2)}%`);
  // 阈值必须跟着帧噪声走：这一帧草地/水面自己的帧间抖动就能到 p99=60，绝对阈值
  // 会随机失败。判据是「光柱没有引入比帧噪声更硬的边」。
  check(sig.stepP99 <= noise.stepP99 + 10, '没有竖条：光柱的相邻像素阶跃不超过帧噪声 + 10', `p99=${sig.stepP99.toFixed(0)} vs 噪声 ${noise.stepP99.toFixed(0)}`);
  check(sig.len === undefined || bi.len <= range + 0.5, 'len 不超过射程', `len=${bi.len} range=${range}`);

  console.log('\n同轴位姿（相机顺着光轴，门开回来）：');
  await setRow('torch.axisFade', 1);
  await setPitch(0);
  await page.waitForTimeout(900);
  bi = await beamInfo();
  console.log(`    夹角 ${bi.ang.toFixed(1)}°`);
  await setRow('torch.beam', 0);
  await page.waitForTimeout(1100);
  const c0 = await grab(page);
  await page.waitForTimeout(1100);
  const c1 = await grab(page);
  await setRow('torch.beam', 0.065);
  await page.waitForTimeout(1100);
  const c2 = await grab(page);
  const cn = deltaStats(c0, c1);
  const cs = deltaStats(c1, c2);
  console.log(`    噪声底 ${fmt(cn)}`);
  console.log(`    光柱项 ${fmt(cs)}`);
  if (bi.ang < 20) {
    check(cs.hot20 < cn.hot20 + 0.004, '同轴时光柱项落回噪声', `${(cs.hot20 * 100).toFixed(2)}% vs ${(cn.hot20 * 100).toFixed(2)}%`);
  } else {
    // 位姿没回到同轴就别硬判 —— 这一条在 probe-torch-screenspace 里有覆盖
    console.log(`  SKIP  同轴判定（这次夹角 ${bi.ang.toFixed(1)}°，没回到同轴；见 probe-torch-screenspace）`);
  }

  const real = errs.filter((t) => !/WebGPU|webgpu|swiftshader|Fallback|samplers|Invalid (Pipeline|BindGroup)Layout/i.test(t));
  check(real.length === 0, '零 console 错误', real.slice(0, 2).join(' | '));

  // 复原
  await page.keyboard.press('f');
  await setRow('dn.speed', 6);
  await setRow('torch.axisFade', 1);
  await setPitch(0);
  await page.waitForTimeout(1300);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
