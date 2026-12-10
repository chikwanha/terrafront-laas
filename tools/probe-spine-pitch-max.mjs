/**
 * P337 — 脊柱俯仰行程（`aim.spineMax`）是不是真的在改骨骼，而不是只改了一个数。
 *
 *   node tools/probe-spine-pitch-max.mjs
 *
 * 这个值有三个消费者，必须一起动：
 *   ① `player.ts` 的骨骼 clamp：上躯干（spine/spine1/spine2/head）能转多少
 *   ② 开火门控的「超差量」：`pitchErr = |pitch − clamp(pitch, ±行程)|`
 *   ③ 观感：行程不够时枪停在胸口高度、准星却已经飞出去了（P328 有意接受）
 *
 * 判定不读代码里的数，读两个真实量：
 *   - `__tf.avatar.aimPitchInfo().pitch`  骨骼实际施加的俯仰（弧度）
 *   - `__tf.xhair.pitchDeg`               门控看到的超差（度）
 *
 * 期望（相机抬到 −50° 固定不动，只改行程）：
 *   行程 35 → 骨骼停在 35°，超差 15°
 *   行程 55 → 骨骼跟到 50°，超差 0°
 *   行程 20 → 骨骼停在 20°，超差 30°，配合 5° 容差应该打不出子弹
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

const DEG = Math.PI / 180;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(2600);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
    // Leave the cursor mode: `firePitchReady = tdView || ...` short-circuits the
    // elevation gate in top-down (the cursor IS the aim there), so the
    // "5° tolerance blocks the shot" check would always see a green gate.
    window.terrafront.topDown.enabled = false;
  });
  await page.waitForTimeout(1200);

  // P403: the torso pitch layer is now gated to "weapon up" — aiming or firing.
  // A lowered carry leaves the spine square to the ground, so a probe that only
  // sets `controls.pitch` would measure a layer that is switched off. Hold ADS
  // for the whole run: every assertion below is about the layer's RANGE, not
  // about the gate.
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(400);

  // 读一次「骨骼实际施加了多少度」+「门控看到的超差」。
  const sample = () => page.evaluate(() => {
    const info = window.__tf.avatar.aimPitchInfo();
    return {
      spine: window.terrafront.spinePitchMaxDeg(),
      boneDeg: +((info.pitch * 180) / Math.PI).toFixed(1),
      errDeg: +window.__tf.xhair.pitchDeg.toFixed(1),
      ok: window.__tf.xhair.pitchOk,
    };
  });

  console.log('默认值与面板行：');
  const atRest = await page.evaluate(() => ({
    spine: window.terrafront.spinePitchMaxDeg(),
    // 出生视角自带一点低头（约 0.26 rad），所以「静立」不等于零：比的是骨骼
    // 有没有跟到这个视角，而不是跟到 0。
    boneDeg: +((window.__tf.avatar.aimPitchInfo().pitch * 180) / Math.PI).toFixed(1),
    viewDeg: +((window.terrafront.controls.pitch * 180) / Math.PI).toFixed(1),
  }));
  check(atRest.spine === 35, '默认脊柱行程 = 35°', `${atRest.spine}`);
  check(Math.abs(atRest.boneDeg + atRest.viewDeg) < 2,
    '静立时骨骼跟到视角（不超行程就全额跟随）', `骨骼 ${atRest.boneDeg}° / 视角 ${atRest.viewDeg}°`);
  const row = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#debug-panel, .debug-panel, body *')];
    const hit = rows.find((n) => n.textContent?.trim() === '脊柱 俯仰行程 (°)');
    return Boolean(hit);
  });
  check(row, 'F1 面板有「脊柱 俯仰行程 (°)」行');

  // 相机抬到 −50°，抬射窗口放开到 70°，让它真能到那个角。
  await page.evaluate((d) => {
    window.terrafront.setElevationLimitDeg(70);
    window.terrafront.setFaceGateDeg(180);
    window.terrafront.setPitchGateDeg(30);
    window.terrafront.controls.pitch = -50 * d;
  }, DEG);
  await page.waitForTimeout(700);   // AIM_PITCH_SMOOTH=8（约 0.13 s 时间常数），700 ms 到 99%+

  console.log('\n行程 35°（默认）：');
  const s35 = await sample();
  check(Math.abs(s35.boneDeg - 35) < 1.5, '骨骼停在 35°', `${s35.boneDeg}°`);
  check(Math.abs(s35.errDeg - 15) < 1.5, '门控看到 15° 超差', `${s35.errDeg}°`);

  console.log('\n行程 55°（放开）：');
  await page.evaluate(() => window.terrafront.setSpinePitchMaxDeg(55));
  await page.waitForTimeout(420);
  const s55 = await sample();
  check(s55.spine === 55, '面板值回读 55', `${s55.spine}`);
  check(Math.abs(s55.boneDeg - 50) < 1.5, '相机只到 −50°，骨骼跟满 50°', `${s55.boneDeg}°`);
  check(s55.errDeg < 1, '超差归零（脊柱够用了）', `${s55.errDeg}°`);

  console.log('\n行程 20°（收窄）：');
  await page.evaluate(() => window.terrafront.setSpinePitchMaxDeg(20));
  await page.waitForTimeout(420);
  const s20 = await sample();
  check(Math.abs(s20.boneDeg - 20) < 1.5, '骨骼停在 20°', `${s20.boneDeg}°`);
  check(Math.abs(s20.errDeg - 30) < 1.5, '门控看到 30° 超差', `${s20.errDeg}°`);

  // 行程收窄本身就应该让「脊柱跟不上」变成真的，而不是靠门控假装。
  const holdShots = async () => {
    // P403: this probe holds ADS for the whole run, and ADS is rig-driven — the
    // rig rewrites `controls.pitch` to the mouse's angle (0 here), so the 30°
    // overhang this check needs never materialises and the shots went through.
    // Leave ADS for the shot window and re-assert the pitch the probe wanted.
    await page.mouse.up({ button: 'right' }).catch(() => {});
    await page.waitForTimeout(500);            // let the ADS exit finish morphing
    const pose = await page.evaluate(() => window.__laas.getPose());
    await page.evaluate(({ q, pitch }) => window.__laas.setPose({ p: q, pitch }), {
      q: pose.p, pitch: -50 * DEG,
    });
    await page.waitForTimeout(300);
    const diag = await page.evaluate(() => ({
      pitchDeg: +(window.terrafront.controls.pitch * 180 / Math.PI).toFixed(1),
      gateDeg: window.__tf.xhair.pitchDeg,
      gateOk: window.__tf.xhair.pitchOk,
      gateLimit: window.terrafront.pitchGateDeg(),
      topDown: !!window.terrafront.controls.topDown,
      spineMax: window.terrafront.spinePitchMaxDeg(),
    }));
    console.log(`    [diag] pitch ${diag.pitchDeg}° · err ${diag.gateDeg}° · limit ${diag.gateLimit}°`
      + ` · spineMax ${diag.spineMax}° · td ${diag.topDown} · ok=${diag.gateOk}`);
    const before = await page.evaluate(() => {
      const l = window.__tf.xhair.fireLog;
      return l.length ? l[l.length - 1].at : 0;
    });
    await page.mouse.down({ button: 'left' });
    await page.waitForTimeout(420);
    await page.mouse.up({ button: 'left' });
    await page.waitForTimeout(160);
    await page.mouse.down({ button: 'right' }).catch(() => {});
    const n = await page.evaluate((b) => {
      const l = window.__tf.xhair.fireLog;
      return l.filter((f) => f.at > b).length;
    }, before);
    await page.waitForTimeout(200);
    return n;
  };
  await page.evaluate(() => window.terrafront.setPitchGateDeg(5));
  const blocked = await holdShots();
  check(blocked === 0, '5° 容差 + 20° 行程 → 打不出子弹', `${blocked} 发`);

  // 行程 20° + 相机 50° = 超差 30°，正好压在默认容差上（边界上浮点说了算），
  // 所以「放宽」这一侧用 40°，测的是容差和行程是不是两个独立的数。
  await page.evaluate(() => window.terrafront.setPitchGateDeg(40));
  const loose = await holdShots();
  check(loose > 0, '容差放到 40° 又能开火', `${loose} 发`);

  console.log('\n越界夹取与恢复：');
  const clamp = await page.evaluate(() => {
    window.terrafront.setSpinePitchMaxDeg(999);
    const hi = window.terrafront.spinePitchMaxDeg();
    window.terrafront.setSpinePitchMaxDeg(-10);
    const lo = window.terrafront.spinePitchMaxDeg();
    window.terrafront.setSpinePitchMaxDeg(35);
    return { hi, lo };
  });
  check(clamp.hi === 80 && clamp.lo === 5, '越界夹到 5..80°', `${clamp.lo}..${clamp.hi}`);
  await page.evaluate((d) => {
    window.terrafront.controls.pitch = 0.26;
    window.terrafront.setElevationLimitDeg(38);
    window.terrafront.setPitchGateDeg(30);
    window.terrafront.setFaceGateDeg(49);
  }, DEG);
  await page.waitForTimeout(700);
  const back = await sample();
  check(back.spine === 35, '行程恢复 35°', `${back.spine}`);
  // 出生视角本来就低头 ~15°，恢复后骨骼应当精确回到 −视角（符号相反正是
  // 引擎 `pitch` 的定义），而不是回到 0。
  const backView = await page.evaluate(() => +((window.terrafront.controls.pitch * 180) / Math.PI).toFixed(1));
  check(Math.abs(back.boneDeg + backView) < 2, '骨骼回到视角角（不残留超差）',
    `骨骼 ${back.boneDeg}° / 视角 ${backView}°`);

  const errs = await page.evaluate(() => (window.__laas?.errors ?? []).length);
  check(errs === 0, '零 console 错误', `${errs}`);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
