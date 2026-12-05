/**
 * P335 — 开火门控的朝向阈值是不是真的在管事，以及它卡在哪个角上。
 *
 *   node tools/probe-face-gate.mjs
 *
 * 门控有两级（客户端；服务端不校验朝向）：
 *   ① `raiseT >= 1`          抬枪时间到了没有（面板 `fire.raiseMs`）
 *   ② `faceErr <= faceGateRad` 身体朝向有没有跟上准星（面板 `fire.faceGate`）
 *
 * 本工具只验 ②：把 yaw 一次跳 30°，按住开火 700 ms，让身体在后面追；
 * 同一段物理过程跑两遍，只改阈值（5° 与 49°）。判定依据是
 * `__tf.xhair.faceOk`（每帧由同一个 predicate 写入）与 `fireLog` 的发数时间。
 *
 * 期望：
 *   - 阈值 49°：yaw 一跳就开火，`faceOk` 为真的样本里 faceDeg 最大 ≈ 30。
 *   - 阈值 5° ：要等身体追到 5° 内才开火，`faceOk` 为真的样本 faceDeg ≤ 6，
 *               且首发时间明显晚于 49° 那一轮。
 *   - `faceOk` 为真的任何样本都不会超过自己的阈值（+1° 容差）。
 */
import { chromium } from 'playwright';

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
  await page.waitForTimeout(1200);

  const gate = () => page.evaluate(() => window.terrafront.faceGateDeg());
  const atRest = await page.evaluate(() => ({
    gate: window.terrafront.faceGateDeg(),
    faceDeg: window.__tf.xhair.faceDeg,
    ok: window.__tf.xhair.faceOk,
  }));
  console.log(`静止：阈值 ${atRest.gate}°，实际差角 ${atRest.faceDeg.toFixed(1)}°，门控 ${atRest.ok ? '开' : '关'}`);
  check(atRest.gate === 49, '默认阈值 = 49°', `${atRest.gate}`);
  // 静立时身体不主动追视线（poseYaw 的 `want` 只在冲刺/瞄具/开火/移动>0.4 时才
  // 取值），所以这里的差角可以停在任意小于阈值的角上——这一条只验「门控开着」。
  check(atRest.ok && atRest.faceDeg <= 49.5, '静立时门控是开的', `${atRest.faceDeg.toFixed(1)}°`);

  /**
   * 一轮实验：抬枪 → 按住开火 → yaw 跳 30° → 采样 700 ms。
   * 鼠标必须真实按下，`controls.fire` 每帧被 rawFire 覆盖，写 JS 变量没用。
   */
  const round = async (gateDeg) => {
    await page.evaluate((g) => window.terrafront.setFaceGateDeg(g), gateDeg);
    await page.mouse.down({ button: 'right' });   // ADS
    await page.waitForTimeout(260);               // 抬枪（raiseReady 0.1 s）
    await page.mouse.down({ button: 'left' });    // 开火

    const out = await page.evaluate(async () => {
      const tf = window.terrafront;
      const c = tf.controls;
      const log = window.__tf.xhair.fireLog;
      const before = log.length ? log[log.length - 1].at : 0;
      c.yaw += (30 * Math.PI) / 180;              // 身体开始落后 30°
      const samples = [];
      const t0 = performance.now();
      await new Promise((res) => {
        const step = () => {
          const d = performance.now() - t0;
          samples.push({ t: d, d: window.__tf.xhair.faceDeg, ok: window.__tf.xhair.faceOk });
          if (d < 700) requestAnimationFrame(step); else res();
        };
        requestAnimationFrame(step);
      });
      const after = log.length ? log[log.length - 1].at : 0;
      const shots = log.filter((f) => f.at > before).length;
      return { gate: tf.faceGateDeg(), samples, shots, before, after };
    });

    await page.mouse.up({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(220);

    const open = out.samples.filter((s) => s.ok);
    const maxOpen = open.length ? Math.max(...open.map((s) => s.d)) : 0;
    const startDeg = out.samples[0]?.d ?? 0;
    return { ...out, open: open.length, maxOpen, startDeg };
  };

  console.log('\n阈值 49°（宽松）：');
  const wide = await round(49);
  check(wide.startDeg > 25, 'yaw 跳 30° 后身体确实落后', `${wide.startDeg.toFixed(1)}°`);
  check(wide.shots > 0, '宽松阈值下能开火', `${wide.shots} 发`);
  check(wide.maxOpen > 25 && wide.maxOpen <= 50, '门控为真时的差角贴着自己的阈值', `最大 ${wide.maxOpen.toFixed(1)}°`);

  console.log('\n阈值 5°（严格）：');
  const tight = await round(5);
  check(tight.startDeg > 25, '同一跳变，起点一致', `${tight.startDeg.toFixed(1)}°`);
  check(tight.shots > 0, '身体追上后仍能开火（不是把开火焊死）', `${tight.shots} 发`);
  check(tight.maxOpen <= 6.5, '门控为真时差角 ≤ 阈值 + 容差', `最大 ${tight.maxOpen.toFixed(1)}°`);
  // 帧数不可比（两轮帧率不同），比的是「门控为真时的最大差角」被压下去多少。
  check(wide.maxOpen - tight.maxOpen > 20, '严格阈值把可开火的角度窗口压窄了',
    `${wide.maxOpen.toFixed(0)}° → ${tight.maxOpen.toFixed(0)}°`);

  console.log('\n俯仰门控（P336）：');
  // 先把朝向门控放开，避免上一轮的 yaw 残差干扰这一段。
  await page.evaluate(() => window.terrafront.setFaceGateDeg(180));
  const DEG = Math.PI / 180;

  /** 按住左键 420 ms，看有没有新发（fireLog 只记真正解算过的发）。 */
  const holdShots = async () => {
    const before = await page.evaluate(() => {
      const l = window.__tf.xhair.fireLog;
      return l.length ? l[l.length - 1].at : 0;
    });
    await page.mouse.down({ button: 'left' });
    await page.waitForTimeout(420);
    await page.mouse.up({ button: 'left' });
    await page.waitForTimeout(160);
    return page.evaluate((b) => {
      const l = window.__tf.xhair.fireLog;
      return l.filter((f) => f.at > b).length;
    }, before);
  };

  // 抬射上限可以放开到 60° 以上，并把相机顶到 −50°（脊柱只到 35°，差 15°）。
  await page.evaluate((d) => {
    window.terrafront.setElevationLimitDeg(70);
    window.terrafront.controls.pitch = -50 * d;
  }, DEG);
  await page.waitForTimeout(220);
  const atLimit = await page.evaluate((d) => ({
    pitchDeg: (window.terrafront.controls.pitch / d),
    err: window.__tf.xhair.pitchDeg,
    ok: window.__tf.xhair.pitchOk,
    health: null,
  }), DEG);
  check(Math.abs(atLimit.pitchDeg + 50) < 2, '抬射上限放开后相机能到 −50°', `${atLimit.pitchDeg.toFixed(1)}°`);

  await page.evaluate(() => window.terrafront.setPitchGateDeg(30));
  const authBefore = await page.evaluate(() => fetch('/health').then((r) => r.json()).then((j) => j.shots));
  const loosePitch = await holdShots();
  check(loosePitch > 0, '30° 俯仰容差放行 15° 的脊柱超差', `${loosePitch} 发`);
  // 客户端放行不等于权威收下：`elevBlocked` 会用服务端自己的窗口丢掉这些发。
  const authAfter = await page.evaluate(() => fetch('/health').then((r) => r.json()).then((j) => j.shots));
  check(authAfter - authBefore >= 2, '权威也接受了 50° 抬射的弹（elev 包生效）',
    `shots ${authBefore} → ${authAfter}`);

  await page.evaluate(() => window.terrafront.setPitchGateDeg(5));
  const tightPitch = await holdShots();
  check(tightPitch === 0, '5° 俯仰容差拒绝同一姿态', `${tightPitch} 发`);

  // 回到脊柱能跟到的角度，0° 容差也应该放行。
  await page.evaluate((d) => { window.terrafront.controls.pitch = -20 * d; }, DEG);
  await page.waitForTimeout(160);
  await page.evaluate(() => window.terrafront.setPitchGateDeg(0));
  const inside = await holdShots();
  check(inside > 0, '脊柱行程内 0° 容差仍能开火', `${inside} 发`);

  console.log('\n恢复与回读：');
  await page.evaluate((d) => {
    window.terrafront.setPitchGateDeg(30);
    window.terrafront.setElevationLimitDeg(38);
    window.terrafront.setDepressionLimitDeg(60);
    window.terrafront.controls.pitch = 0.26;
    window.terrafront.setFaceGateDeg(49);
  }, DEG);
  await page.waitForTimeout(260);
  const health = await page.evaluate(() => fetch('/health').then((r) => r.json()));
  check(health.elev?.up === 38 && health.elev?.down === 60, '瞄准窗口已同步到权威',
    `${health.elev?.up}/${health.elev?.down}`);
  const back = await gate();
  check(back === 49, '阈值恢复 49°', `${back}`);
  const clamped = await page.evaluate(() => {
    window.terrafront.setFaceGateDeg(999);
    const hi = window.terrafront.faceGateDeg();
    window.terrafront.setFaceGateDeg(-5);
    const lo = window.terrafront.faceGateDeg();
    window.terrafront.setFaceGateDeg(49);
    return { hi, lo };
  });
  check(clamped.hi === 180 && clamped.lo === 1, '越界被夹到 1..180°', `${clamped.lo}..${clamped.hi}`);

  const errs = await page.evaluate(() => (window.__laas?.errors ?? []).length);
  check(errs === 0, '零 console 错误', `${errs}`);
} finally {
  await browser.close();
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} 项通过 / ${fail} 项失败`);
process.exit(fail === 0 ? 0 : 1);
