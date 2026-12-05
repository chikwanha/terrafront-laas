/**
 * P338 — 手电射程/亮度是不是真的推到了 SpotLight 上，而不是只动了滑块。
 *
 *   node tools/probe-torch-range.mjs
 *
 * 射程一个标量喂四个消费者（P197 起的规矩）：SpotLight.distance、它的
 * shadow.camera.far、屏幕空间锥的轴向长度、远端网格锥的地面步进上限；亮度只喂
 * SpotLight.intensity（乘眼睛适应）。任何一处没跟上，光斑和可见光束就会分离——
 * 这是本项目反复踩过的一类 bug，所以这里读灯本身的属性，不读滑块。
 *
 * 判定：
 *   ① 默认射程 60 m（存档 debug-settings.json 里也必须是 60，否则会被覆盖回 40）
 *   ② 面板两行都存在
 *   ③ 按 F 点亮后 distance / far / intensity 立刻是活值
 *   ④ 面板改射程，下一帧灯跟上（不依赖任何状态切换 —— P197 的老坑）
 *   ⑤ 亮度翻倍，intensity 按同一比例翻倍（证明乘的是活值不是常数）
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

  const lamp = () => page.evaluate(() => {
    const s = window.__tf.avatar.torchSpot;
    return {
      present: Boolean(s),
      distance: s ? s.distance : null,
      far: s ? +s.shadow.camera.far.toFixed(2) : null,
      intensity: s ? +s.intensity.toFixed(2) : null,
      visible: s ? s.intensity > 0 : null,
    };
  });

  const inputVal = (key) => page.evaluate((k) =>
    Number(document.querySelector(`input[data-key="${k}"]`)?.value ?? NaN), key);
  const setRow = async (key, v) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`input[data-key="${k}"]`);
      if (!el) throw new Error(`missing row ${k}`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(260);
  };

  console.log('面板与默认值：');
  check(!Number.isNaN(await inputVal('torch.range')), 'F1 面板有 torch.range 行');
  check(!Number.isNaN(await inputVal('torch.gain')), 'F1 面板有 torch.gain 行');
  const dflt = await inputVal('torch.range');
  check(Math.abs(dflt - 60) < 0.01, '默认射程 = 60 m（没被存档覆盖回 40）', `${dflt}`);
  const maxRange = await page.evaluate(() =>
    Number(document.querySelector('input[data-key="torch.range"]')?.max ?? NaN));
  check(maxRange === 120, '滑块上限放宽到 120 m', `${maxRange}`);

  console.log('\n点亮：');
  await page.keyboard.press('f');
  await page.waitForTimeout(420);
  const lit = await lamp();
  check(lit.present, '本地角色身上有 SpotLight');
  check(lit.distance === 60, '灯自己的 distance = 60', `${lit.distance}`);
  check(lit.far === 60, '阴影相机 far 跟到 60', `${lit.far}`);
  check(lit.intensity > 0, '点亮后 intensity 非零', `${lit.intensity}`);

  console.log('\n射程是活值（不靠状态切换）：');
  await setRow('torch.range', 100);
  const wide = await lamp();
  check(wide.distance === 100, '改 100 → distance 立刻跟上', `${wide.distance}`);
  check(wide.far === 100, '阴影 far 同步 100', `${wide.far}`);
  await setRow('torch.range', 30);
  const short = await lamp();
  check(short.distance === 30, '改 30 也生效', `${short.distance}`);

  console.log('\n亮度是活值：');
  await setRow('torch.gain', 200);
  const g200 = await lamp();
  await setRow('torch.gain', 400);
  const g400 = await lamp();
  const ratio = g400.intensity / g200.intensity;
  check(Math.abs(ratio - 2) < 0.08, '亮度 200→400 让 intensity 翻倍',
    `${g200.intensity} → ${g400.intensity} (×${ratio.toFixed(3)})`);

  console.log('\n关灯与恢复：');
  await page.keyboard.press('f');
  await page.waitForTimeout(340);
  const off = await lamp();
  check(off.intensity === 0, '关灯后 intensity = 0（灯不离开场景）', `${off.intensity}`);

  await setRow('torch.range', 60);
  await setRow('torch.gain', 200);
  const back = await lamp();
  check(back.distance === 60, '射程恢复 60', `${back.distance}`);

  const errs = await page.evaluate(() => (window.__laas?.errors ?? []).length);
  check(errs === 0, '零 console 错误', `${errs}`);
} finally {
  await browser.close();
  console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}  (${pass} pass / ${fail} fail)`);
  if (fail > 0) process.exitCode = 1;
}
