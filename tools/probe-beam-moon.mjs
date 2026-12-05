/**
 * P342 — 光柱在「无月夜」为什么不见了 + 侧看时的合成问题取证。
 *
 *   node tools/probe-beam-moon.mjs
 *
 * 两次同机位、同视角（相机与身体差 90°，即**侧面**看光柱）：
 *   ① day172 满月夜  ② day187 新月夜
 * 打印 torchBeam.visible / spot intensity，各存一张图。
 *
 * 时间走 net.sendTime，不碰面板（面板行会写 debug-settings.json）。
 */
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const W = 1280;
const H = 720;

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const shot = async (page, tag) => {
  const png = `.shots/p342_${tag}.png`;
  await page.screenshot({ path: png });
  return png;
};

try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(3000);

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
  await page.waitForTimeout(1800);

  const read = () => page.evaluate(() => {
    const a = window.__tf.avatar;
    return {
      wanted: a.torchWanted, dead: a.dead,
      intensity: +(a.torchSpot?.intensity ?? -1).toFixed(1),
      beamVisible: Boolean(a.torchBeam?.visible),
      beamScale: a.torchBeam ? +a.torchBeam.scale.z.toFixed(2) : null,
      yaw: +window.terrafront.controls.yaw.toFixed(2),
    };
  });

  // 相机转到侧面（只转一次）：静立时 poseYaw 不跟随（P335），所以身体仍朝
  // 原方向，相机从侧面看光柱。上一版把它写在 run() 里，第二次又 +90°，
  // 结果第二张是正对角色正面 —— 两张图不可比。
  const baseYaw = await page.evaluate(() => window.terrafront.controls.yaw);
  await page.evaluate((y) => {
    const c = window.terrafront.controls;
    c.pitch = 0.05;
    c.yaw = y + Math.PI / 2;
  }, baseYaw);
  await page.waitForTimeout(1000);

  const run = async (tag, day) => {
    await page.evaluate((d) => window.__tf.net.sendTime({ h: 23, s: 0, d }), day);
    await page.waitForTimeout(2600);
    const s = await read();
    const png = await shot(page, tag);
    console.log(`\n[${tag}] day=${day}  lamp=${s.intensity} cd  beam.visible=${s.beamVisible}  scale.z=${s.beamScale}`);
    console.log(`  yaw=${s.yaw}  → ${png}`);
    return s;
  };

  // 开灯
  await page.keyboard.press('f');
  await page.waitForTimeout(900);

  const full = await run('fullmoon', 172);
  const nw = await run('newmoon', 187);

  console.log('\n对比：');
  console.log(`  满月 beam.visible=${full.beamVisible}  scale=${full.beamScale}`);
  console.log(`  新月 beam.visible=${nw.beamVisible}  scale=${nw.beamScale}`);
  if (!full.beamVisible && !nw.beamVisible) console.log('  → 两个夜晚都没开（不是月亮的事，是开关/状态）');
  else if (full.beamVisible && !nw.beamVisible) console.log('  → 只有新月关掉，和月光/曝光相关');
  else console.log('  → 网格都在，消失是"看不见"（亮度/曝光），不是 visible=false');

  await page.evaluate(() => window.__tf.net.sendTime({ h: 10.5, s: 6, d: 207 }));
  await page.waitForTimeout(400);
} finally {
  await browser.close();
}
