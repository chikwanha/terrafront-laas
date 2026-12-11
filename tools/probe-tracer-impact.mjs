/**
 * 曳光轨迹 vs 弹着点：量两者到底差多少米，以及差在锥内还是锥外。
 *
 *   node tools/run-probe.mjs 240 node tools/probe-tracer-impact.mjs [n]
 *
 * 数据来源：
 *   - 本地曳光：包一层 `tracers.launch`（记 from/dir）与 `tracers.update`
 *     （飞行体被回收时读 `head.position`，那是它被夹到的停点 ex/ey/ez）；
 *   - 权威弹着：`__tf.shotLog`（服务端 impact 广播来的 x/y/z + along/off）。
 * 每轮单发，按时间顺序 1:1 配对。判据：
 *   |stop - impact| 与 "该距离上的锥半径" 比较 —— 锥内 = 两端各自掷骰的正常偏差；
 *   系统性大于锥 = 起点/方向/速度真的分家了。
 */
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const N = Number(process.argv[2] ?? 6);
const PITCH = Number(process.env.PITCH ?? 0);

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(2500);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
    window.__tf.debug.allTracers(true);
  });
  await page.waitForTimeout(900);

  // Teleport onto the spawn clearing and level the view so the round has
  // several hundred metres of ground to land on. The roster is empty for the
  // first second after a restart, so poll for the body before moving it.
  let me0 = null;
  for (let i = 0; i < 20 && !me0; i++) {
    const h = await (await fetch(`${BASE}/health`)).json();
    me0 = h.roster?.[0] ?? null;
    if (!me0) await page.waitForTimeout(300);
  }
  if (me0) await fetch(`${BASE}/tp?id=${me0.id}&x=0&z=0`);
  await page.waitForTimeout(1500);
  await page.evaluate((pitch) => {
    // The top-down rig owns yaw/pitch while it is on; turn it off so the third
    // person sight line can be pointed at something hundreds of metres away.
    if (window.terrafront.topDown) window.terrafront.topDown.enabled = false;
    window.terrafront.controls.yaw = 0;
    window.terrafront.controls.pitch = pitch;
  }, PITCH);
  await page.waitForTimeout(400);

  await page.evaluate(() => {
    const t = window.terrafront.tracers;
    window.__tl = { launch: [], stop: [] };
    const origLaunch = t.launch.bind(t);
    t.launch = (from, dir, speed, id, isTracer, drag) => {
      if (isTracer) window.__tl.launch.push({ from: [from.x, from.y, from.z], dir: [dir.x, dir.y, dir.z], speed, drag, t: performance.now() });
      return origLaunch(from, dir, speed, id, isTracer, drag);
    };
    const origUpdate = t.update.bind(t);
    t.update = (dt, targets) => {
      const prev = [];
      for (const f of t.flights) prev.push({ f, x: f.x, y: f.y, z: f.z, dist: f.dist });
      origUpdate(dt, targets);
      const alive = new Set(t.flights);
      for (const p of prev) {
        if (alive.has(p.f)) continue;
        const h = p.f.head.position;
        window.__tl.stop.push({ stop: [h.x, h.y, h.z], last: [p.x, p.y, p.z], dist: p.f.dist, id: p.f.id, t: performance.now() });
      }
    };
  });

  const HOLD = Number(process.env.HOLD ?? 0);
  const tap = async () => {
    await page.evaluate(() => {
      document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    });
    await page.waitForTimeout(HOLD > 0 ? HOLD : 120);
    await page.evaluate(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    });
  };

  for (let i = 0; i < N; i++) {
    await tap();
    await page.waitForTimeout(1100); // cone relaxes back to base between rounds
  }
  await page.waitForTimeout(800);

  const data = await page.evaluate(() => ({
    tl: window.__tl,
    shotLog: window.__tf.shotLog.map((s) => ({ ...s })),
    fireLog: window.__tf.xhair.fireLog.map((f) => ({ ...f })),
    me: { x: window.__tf.me.x, y: window.__tf.me.y, z: window.__tf.me.z },
  }));

  const shots = data.shotLog.filter((s) => s.t > data.tl.launch[0]?.t - 2000);
  console.log(`玩家 ${data.me.x.toFixed(1)},${data.me.y.toFixed(1)},${data.me.z.toFixed(1)}  pitch ${PITCH}`);
  console.log(`曳光 launch ${data.tl.launch.length} / stop ${data.tl.stop.length} / shotLog ${data.shotLog.length}`);
  console.log('\n #  射程(m)   |stop-impact|(m)  沿弹道(m)  横向(m)  竖直(m)   锥半径(m)  倍率');
  const pairs = Math.min(data.tl.launch.length, data.tl.stop.length, shots.length);
  let worst = 0;
  let sum = 0;
  for (let i = 0; i < pairs; i++) {
    const L = data.tl.launch[i];
    const S = data.tl.stop[i];
    const I = shots[i];
    const dx = S.stop[0] - I.x;
    const dy = S.stop[1] - I.y;
    const dz = S.stop[2] - I.z;
    const miss = Math.hypot(dx, dy, dz);
    // decompose in the launch frame: `along` = same distance as the authority,
    // across/vertical = the perpendicular residual.
    const d = L.dir;
    const alongErr = dx * d[0] + dy * d[1] + dz * d[2];
    const px = dx - d[0] * alongErr;
    const py = dy - d[1] * alongErr;
    const pz = dz - d[2] * alongErr;
    const lateral = Math.hypot(px, pz);
    const vertical = py;
    // cone radius in metres at the round's own flight distance
    const coneMoa = (I.rf ?? I.r ?? 0) / (data.fireLog[0]?.ringPx ? 1 : 1); // filled below
    const rad = (I.along ?? 0) * 0; // placeholder, replaced by ring MOA below
    const moa = data.fireLog[i]?.ringMoa ?? 0;
    const coneR = (moa * 0.0002908882) * (S.dist || 0);
    worst = Math.max(worst, miss);
    sum += miss;
    console.log(` ${String(i + 1).padStart(2)}  ${(S.dist).toFixed(0).padStart(7)}  ${miss.toFixed(2).padStart(14)}`
      + `  ${alongErr.toFixed(2).padStart(9)}  ${lateral.toFixed(2).padStart(7)}  ${vertical.toFixed(2).padStart(7)}`
      + `  ${coneR.toFixed(2).padStart(9)}  ${(coneR > 1e-6 ? (miss / coneR).toFixed(2) : '-').padStart(5)}`
      + `   ringMoa ${moa.toFixed(1)}  dist-along ${(S.dist - (I.along ?? 0)).toFixed(1)}`);
  }
  if (pairs) console.log(`\n平均偏差 ${(sum / pairs).toFixed(2)} m / 最大 ${worst.toFixed(2)} m`);
  console.log('launch[0]', JSON.stringify(data.tl.launch[0]));
  console.log('stop[0]  ', JSON.stringify(data.tl.stop[0]));
  console.log('shot[0]  ', JSON.stringify(shots[0]));
} finally {
  await browser.close();
}
