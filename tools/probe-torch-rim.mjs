/**
 * P340 — 沿光柱看过去时那个"圆形轮廓"的量测工具。
 *
 *   node tools/probe-torch-rim.mjs
 *
 * 症状（用户截图）：夜里把手电对天空，与光柱同轴看，天上出现一个带清晰
 * 圆边的亮盘。根因是网格锥是个**壳**：视线越接近锥的轮廓（θ→α），命中的
 * 面越远，`axial` 在最后 ~1.3° 内从 0.10 掉到 0 —— 十几像素的台阶，眼睛
 * 就读成"一圈轮廓"，而盘内还是亮的。
 *
 * 修法：① 近轴切掉（sinAxis < 8.6° 归零，P177 的"一偏就出现"不受影响）；
 *       ② 按"相机→片元角度 / 实时半角"羽化轮廓，让 alpha 在几何边缘之前、
 *          以零斜率归零，任何视角都不会画出边界。
 *
 * ⚠️ 这个探针只打印数值，不做硬断言：截图差分会被自动曝光污染 —— 光柱
 * 一亮，测光把整幅压暗，开/关差值会变成负数（实测 -6.5 灰阶）。判定要看
 * 人眼，数值只用来确认量级。
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const W = 1280;
const H = 720;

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

let seq = 0;
const gray = async (page) => {
  const png = `.shots/p340_${String(++seq).padStart(2, '0')}.png`;
  await page.screenshot({ path: png });
  const raw = `${png}.gray`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', png, '-vf', 'format=gray', '-f', 'rawvideo', raw]);
  const b = readFileSync(raw);
  if (b.length !== W * H) throw new Error(`unexpected frame ${b.length}`);
  return b;
};

const smoothstep = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(2600);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(900);

  const safe = await page.evaluate(() => {
    const mobs = [...(window.__tf.net?.mobs?.values() ?? [])].map((m) => [m.x, m.z]);
    let best = [0, 0];
    let bestD = -1;
    for (const r of [150, 260, 340]) {
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        let d = Infinity;
        for (const [mx, mz] of mobs) d = Math.min(d, Math.hypot(mx - x, mz - z));
        if (d > bestD) { bestD = d; best = [x, z]; }
      }
    }
    window.terrafront.teleport(best[0], best[1]);
    return { x: +best[0].toFixed(0), z: +best[1].toFixed(0), nearestMob: +bestD.toFixed(0) };
  });
  console.log(`传送点 (${safe.x}, ${safe.z})，最近怪 ${safe.nearestMob} m`);
  await page.waitForTimeout(1500);

  const setRow = async (key, v, wait = 300) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`input[data-key="${k}"]`);
      if (!el) throw new Error(`missing row ${k}`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(wait);
  };

  await setRow('dn.speed', 0, 200);
  await setRow('dn.hours', 23, 3400);

  await page.keyboard.press('f');
  await page.waitForTimeout(400);
  await page.evaluate(() => { window.terrafront.controls.pitch = -0.45; }); // 负 = 抬头
  await page.waitForTimeout(900);

  const pose = await page.evaluate(() => {
    const cam = window.__tf.camera;
    const b = window.__tf.avatar.torchBeam;
    if (!b) return { beam: false };
    const e = b.matrixWorld.elements;
    const dir = { x: -e[8], y: -e[9], z: -e[10] };
    const m = cam.matrixWorld.elements;
    const fwd = { x: -m[8], y: -m[9], z: -m[10] };
    const d = dir.x * fwd.x + dir.y * fwd.y + dir.z * fwd.z;
    return {
      beam: true, visible: b.visible, sz: +b.scale.z.toFixed(3),
      fov: cam.fov, sinAxis: Math.sqrt(Math.max(0, 1 - d * d)),
      dead: window.__tf.avatar.dead, hp: window.__tf.me?.hp,
    };
  });
  if (!pose.beam) throw new Error('no local torchBeam mesh');
  check(pose.visible === true, '开灯后网格锥可见', `${pose.visible}`);
  check(pose.sz > 0.1, '锥体有长度', `scale.z = ${pose.sz}`);

  const halfFov = (pose.fov * Math.PI) / 360;
  const radiusPx = (Math.tan((20.4 * Math.PI) / 180) / Math.tan(halfFov)) * (H / 2);
  const cut = smoothstep(0, 0.15, pose.sinAxis);
  console.log(`fov=${pose.fov.toFixed(1)} sinAxis=${pose.sinAxis.toFixed(3)} ` +
    `→ 近轴权重 ${cut.toFixed(3)}，盘半径≈${radiusPx.toFixed(0)}px`);
  console.log(`  轮廓羽化：0.80α 处 1.00，0.95α 处 ${(1 - smoothstep(0.80, 1.0, 0.95)).toFixed(2)}，α 处 0.00`);

  const hideBeam = (v) => page.evaluate((on) => {
    const b = window.__tf.avatar.torchBeam;
    if (b) b.visible = on;
  }, v);

  // 交替采样求均值：云在动，单帧差会被 0.2~0.5 灰阶的噪声吃掉。
  const N = 5;
  const accOn = new Float64Array(W * H);
  const accOff = new Float64Array(W * H);
  for (let i = 0; i < N; i++) {
    await hideBeam(true);
    await page.waitForTimeout(240);
    let b = await gray(page);
    for (let k = 0; k < b.length; k++) accOn[k] += b[k];
    await hideBeam(false);
    await page.waitForTimeout(240);
    b = await gray(page);
    for (let k = 0; k < b.length; k++) accOff[k] += b[k];
  }
  await hideBeam(true);

  const horizonY = 660;
  const ring = (a, b2, r0, r1) => {
    let s = 0, n = 0;
    const cx = W / 2, cy = H / 2;
    for (let y = 0; y < Math.min(horizonY, H); y++) {
      for (let x = 0; x < W; x++) {
        const r = Math.hypot(x - cx, y - cy);
        if (r < r0 || r >= r1) continue;
        s += a[y * W + x] - b2[y * W + x]; n++;
      }
    }
    return n ? s / n / N : NaN;
  };
  console.log('\n开灯-关灯（灰阶，含自动曝光污染，只看量级）：');
  let prof = '';
  for (let r = 0; r < 420; r += 60) prof += `${r}:${ring(accOn, accOff, r, r + 60).toFixed(2)} `;
  console.log(`  径向 ${prof}`);
  console.log(`  盘内 ${ring(accOn, accOff, 0, radiusPx * 0.55).toFixed(2)}  ` +
    `盘外 ${ring(accOn, accOff, radiusPx * 1.25, radiusPx * 1.55).toFixed(2)}`);

  const errs = await page.evaluate(() => (window.__laas?.errors ?? []).length);
  check(errs === 0, '零 console 错误', `${errs}`);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
