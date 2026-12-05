/**
 * P341 — 夜里"整体变亮"归因探针。
 *
 *   node tools/probe-night-brightness.mjs
 *
 * 只回答一个问题：变亮是**环境**（不开灯也亮）还是**手电**（开灯才亮）。
 * 做法：固定 23:00 / 速度 0，同一机位拍三张全屏灰度 —— 关灯 A、开灯 B、
 * 再关灯 C —— 比较平均灰度。
 *
 *   A ≈ C           → 截图可重复（自动曝光没跑偏）
 *   A 本身就比白天暗很多 → 环境正常，问题在手电
 *   B − A 很大       → 手电（射程/亮度/光柱）是元凶
 *
 * ⚠️ 不改任何持久化设置：时间走 net.sendTime，不碰面板行（面板行会写
 * debug-settings.json，P340 的探针就是这么把用户的 23:00 / speed 0 写进
 * 存档的）。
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

let seq = 0;
const gray = async (page, tag) => {
  const png = `.shots/p341_${String(++seq).padStart(2, '0')}_${tag}.png`;
  await page.screenshot({ path: png });
  const raw = `${png}.gray`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', png, '-vf', 'format=gray', '-f', 'rawvideo', raw]);
  const b = readFileSync(raw);
  if (b.length !== W * H) throw new Error(`unexpected frame ${b.length}`);
  let sum = 0;
  for (let i = 0; i < b.length; i++) sum += b[i];
  return { mean: sum / b.length, png };
};

try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(3000);

  // 远离怪，免得站桩被打死（死了灯就灭，读数会假失败）
  const safe = await page.evaluate(() => {
    const mobs = [...(window.__tf?.net?.mobs?.values() ?? [])].map((m) => [m.x, m.z]);
    let best = [0, 0], bestD = -1;
    for (let x = -400; x <= 400; x += 40) {
      for (let z = -400; z <= 400; z += 40) {
        let d = 1e9;
        for (const [mx, mz] of mobs) d = Math.min(d, Math.hypot(mx - x, mz - z));
        if (d > bestD) { bestD = d; best = [x, z]; }
      }
    }
    return { x: best[0], z: best[1], nearestMob: +bestD.toFixed(0) };
  });
  console.log(`传送点 (${safe.x}, ${safe.z})，最近怪 ${safe.nearestMob} m`);
  await page.evaluate(({ x, z }) => window.terrafront.teleport(x, z), safe);
  await page.waitForTimeout(2000);

  // 夜间：走 net.sendTime，不写面板/存档
  await page.evaluate(() => window.__tf.net.sendTime({ h: 23, s: 0 }));
  await page.waitForTimeout(3000);
  await page.evaluate(() => { window.terrafront.controls.pitch = 0.12; window.terrafront.controls.yaw = 0.6; });
  await page.waitForTimeout(1200);

  const readState = () => page.evaluate(() => {
    const a = window.__tf.avatar;
    return {
      hours: window.__laas?.sky?.hours ?? null,
      sun: window.__laas?.sky?.sunElevationDeg ?? null,
      dead: a.dead, wanted: a.torchWanted,
      intensity: +(a.torchSpot?.intensity ?? -1).toFixed(1),
      range: +(a.torchSpot?.distance ?? -1).toFixed(1),
      beamVisible: Boolean(a.torchBeam?.visible),
      hp: window.__tf.me?.hp,
    };
  });

  const off1 = await readState();
  const A = await gray(page, 'torch-off');
  console.log(`关灯  sun=${off1.sun}° hours=${off1.hours} dead=${off1.dead} hp=${off1.hp}`);
  console.log(`      lamp=${off1.intensity} cd  range=${off1.range} m  beam.visible=${off1.beamVisible}`);
  console.log(`      平均灰度 ${A.mean.toFixed(2)}`);

  await page.keyboard.press('f');
  await page.waitForTimeout(1400);
  const on = await readState();
  const B = await gray(page, 'torch-on');
  console.log(`开灯  lamp=${on.intensity} cd  range=${on.range} m  beam.visible=${on.beamVisible}`);
  console.log(`      平均灰度 ${B.mean.toFixed(2)}`);

  await page.keyboard.press('f');
  await page.waitForTimeout(1400);
  const off2 = await readState();
  const C = await gray(page, 'torch-off-again');
  console.log(`再关  lamp=${off2.intensity} cd  beam.visible=${off2.beamVisible}`);
  console.log(`      平均灰度 ${C.mean.toFixed(2)}`);

  const repeat = Math.abs(C.mean - A.mean);
  const lampGain = B.mean - A.mean;
  console.log('\n判定：');
  console.log(`  关灯可重复性 |C−A| = ${repeat.toFixed(2)} 灰阶`);
  console.log(`  开灯增益    B−A = ${lampGain.toFixed(2)} 灰阶`);
  if (repeat > 3) console.log('  ⚠️ 两次关灯差太多，自动曝光还在收敛，数值只能当量级看');
  if (Math.abs(lampGain) < 1) console.log('  → 手电几乎不影响全屏平均（光斑面积小），"变亮"更可能是环境');
  else if (lampGain > 6) console.log('  → 手电/光柱是主要贡献');
  else console.log('  → 手电有贡献但不是全部');

  console.log('\n截图：', A.png, B.png, C.png);

  // 时间回默认，免得服务器内存停在 23:00（sendTime 不写存档，但会留在
  // 服务端 timeState 里，直到下次重启）
  await page.evaluate(() => window.__tf.net.sendTime({ h: 10.5, s: 6 }));
  await page.waitForTimeout(400);
} finally {
  await browser.close();
}
