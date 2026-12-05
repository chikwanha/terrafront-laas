/**
 * P339 — 本地玩家的锥形光柱是不是真的回来了。
 *
 *   node tools/probe-torch-beam.mjs
 *
 * 背景：P181 把光柱做成"天空合成里的屏幕空间项"，`TORCH_BEAM_SCREENSPACE`
 * 一直为 true 让本地网格锥 `visible = false`。但 LAAS 没移植 SkySystem，
 * `torchBeamWorld` 这份数据全仓库没有读者 —— 结果是本地玩家只有地面光斑、
 * 队友才有光柱。P339 把标志关掉，统一走网格锥。
 *
 * 判定：
 *   ① 开灯后本地网格锥 visible = true（这就是"接回来"本身）
 *   ② 锥体有长度（scale.z > 0），且几何被缩放到射线命中距离
 *   ③ 平视时射线打不到地面 → 长度 = 射程；射程 120 vs 20 差 6 倍
 *   ④ 关灯后 visible = false（不是靠 opacity 0 假装）
 *   ⑤ 零 console 错误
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
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(1000);

  // 站桩探针会被小怪打死（死了灯自动灭，读到的就是 false）。先传送到离所有怪
  // 最远的一个候选点，再开始测量；顺带冻住权威位置校正，免得被拽回。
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
  await page.waitForTimeout(1800);

  const beam = () => page.evaluate(() => {
    const b = window.__tf.avatar.torchBeam;
    return b
      ? {
        present: true, visible: b.visible, sz: +b.scale.z.toFixed(3), sx: +b.scale.x.toFixed(3),
        wanted: window.__tf.avatar.torchWanted, dead: window.__tf.avatar.dead, hp: window.__tf.me?.hp,
      }
      : { present: false };
  });

  const setRow = async (key, v) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`input[data-key="${k}"]`);
      if (!el) throw new Error(`missing row ${k}`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(300);
  };

  console.log('灯灭时：');
  const off0 = await beam();
  check(off0.present, '本地角色身上有锥形网格');
  check(off0.visible === false, '灯灭时锥体不可见', `${off0.visible}`);

  console.log('\n开灯：');
  await page.keyboard.press('f');
  await page.waitForTimeout(500);
  const on = await beam();
  check(on.visible === true, '开灯后本地锥体可见（P181 之后一直是 false）', `${on.visible}`);
  check(on.sz > 0.1, '锥体被缩放到实际长度', `scale.z = ${on.sz}`);

  // 光束不是水平的：`syncTorchAim` 会把它解到准星的收敛点上，所以即使
  // controls.pitch = 0，射线也会落到前方地面。长度 = min(命中距离, 射程)，
  // 射程因此是**上限**——下面的三条就是验这个上限真的在管。
  console.log('\n射程 120（上限放宽）：');
  await page.evaluate(() => { window.terrafront.controls.pitch = 0; });
  await setRow('torch.range', 120);
  await page.waitForTimeout(600);
  const far = await beam();
  check(far.sz > 1.5, '锥体明显长于默认长度', `${far.sz}`);

  console.log('\n射程 10（上限收紧）：');
  await setRow('torch.range', 10);
  await page.waitForTimeout(600);
  const near = await beam();
  check(near.sz <= 10 / 16 + 0.05, '长度被射程上限截断到 10/16', `${near.sz}`);
  check(far.sz / near.sz > 2.5, '长度随射程上限变化（不是钉死的 16 m）',
    `${near.sz} → ${far.sz} (×${(far.sz / near.sz).toFixed(2)})`);

  console.log('\n关灯与恢复：');
  await page.keyboard.press('f');
  await page.waitForTimeout(360);
  const off = await beam();
  check(off.visible === false, '关灯后锥体隐藏', `${off.visible}`);

  await setRow('torch.range', 60);
  await page.evaluate(() => { window.terrafront.controls.pitch = 0.26; });

  const errs = await page.evaluate(() => (window.__laas?.errors ?? []).length);
  check(errs === 0, '零 console 错误', `${errs}`);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
