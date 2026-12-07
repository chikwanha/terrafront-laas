/** P388b (owner: "应该是丧尸的转身速度太灵敏（特别是跟踪/攻击玩家时）").
 *
 *  Sampled per frame over the bodies that are actually CHASING the player:
 *    - per-frame |Δyaw| of the DRAWN yaw, in degrees (twitch = big deltas)
 *    - per-frame |Δyaw| of the WIRE yaw (what the authority decided)
 *    - fraction of frames whose drawn yaw jumps more than 10 / 25 deg
 *    - raw traces of the three twitchiest bodies: yaw, gap heading, wire yaw
 */
import { chromium } from 'playwright';

const SECONDS = Number(process.env.SAMPLE_SECONDS ?? 8);
const FOLLOW_M = Number(process.env.NEAR_M ?? 25);
/** Mobs spawn all over the island and converge on the player, so the crowd the
 *  owner is describing only exists after the walk-in. 15 s puts ~dozens of
 *  bodies inside 25 m, which is the "扎堆" case. */
const WAIT_MS = Number(process.env.WAIT_MS ?? 15000);

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});

const q = (arr, p) => {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1)))];
};
const st = (arr) => `${q(arr, 0.5).toFixed(1)}/${q(arr, 0.9).toFixed(1)}/${q(arr, 0.99).toFixed(1)}/${q(arr, 1).toFixed(1)}`;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  await page.goto('http://127.0.0.1:8791/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => window.__laas?.ready, null, { timeout: 240000 });
  await page.getByRole('button', { name: '进入战场' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  await page.waitForTimeout(WAIT_MS);
  await page.mouse.click(640, 360);

  await page.evaluate(({ secs, followM }) => {
    const deg = (r) => r * 180 / Math.PI;
    const wrap = (a) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
    const T = window.terrafront;
    const f = T.mobs;
    const tracked = new Map();
    const W = { t0: performance.now(), frames: 0 };
    window.__turn = W;
    const tick = () => {
      try {
        W.frames++;
        const me = T.me;
        for (const s of f.slots) {
          if (!s.active || s.deadMix > 0.05) continue;
          const dMe = Math.hypot(s.x - me.x, s.z - me.z);
          if (dMe > followM || s.speed < 0.2) continue;   // chasers only
          const m = T.net.mobs.get(s.id);
          let r = tracked.get(s.id);
          if (!r) {
            r = { id: s.id, dMe, drawn: [], wire: [], gapA: [], trace: [], yawPrev: s.yaw, wirePrev: m ? m.yaw : s.yaw };
            tracked.set(s.id, r);
          }
          const dy = Math.abs(deg(wrap(s.yaw - r.yawPrev)));
          r.drawn.push(dy);
          if (m) r.wire.push(Math.abs(deg(wrap(m.yaw - r.wirePrev))));
          if (m) {
            const dx = m.x - s.x, dz = m.z - s.z;
            if (Math.hypot(dx, dz) > 1e-4) r.gapA.push(Math.abs(deg(wrap(Math.atan2(-dx, -dz) - s.yaw))));
          }
          if (r.trace.length < 80) {
            r.trace.push(`${deg(s.yaw).toFixed(0)}|${m ? deg(m.yaw).toFixed(0) : '-'}|${s.speed.toFixed(2)}`);
          }
          r.yawPrev = s.yaw;
          if (m) r.wirePrev = m.yaw;
          r.dMe = dMe;
        }
        W.tracked = tracked;
        if (performance.now() - W.t0 < secs * 1000) requestAnimationFrame(tick); else W.done = true;
      } catch (e) { W.err = String((e && e.stack) || e); W.done = true; }
    };
    requestAnimationFrame(tick);
  }, { secs: SECONDS, followM: FOLLOW_M });

  // An idle player is a straight-line walk for every chaser, which cannot show a
  // turn. Strafe left/right so the bearing to the player actually sweeps — that is
  // the "跟踪/攻击玩家" case the owner reported.
  const sampling = page.waitForFunction(() => window.__turn?.done, null, { timeout: (SECONDS + 90) * 1000 });
  const t0 = Date.now();
  let key = 'KeyA';
  while (Date.now() - t0 < SECONDS * 1000 + 400) {
    await page.keyboard.down(key);
    await page.waitForTimeout(1100);
    await page.keyboard.up(key);
    key = key === 'KeyA' ? 'KeyD' : 'KeyA';
  }
  await sampling;
  const raw = await page.evaluate(() => {
    const W = window.__turn;
    const span = (performance.now() - W.t0) / 1000;
    if (W.err) return { span, frames: W.frames, bodies: [], err: W.err };
    const bodies = [];
    for (const r of W.tracked.values()) {
      if (r.drawn.length < 20) continue;
      bodies.push({ id: r.id, dMe: r.dMe, drawn: r.drawn, wire: r.wire, gap: r.gapA, trace: r.trace });
    }
    return { span, frames: W.frames, bodies };
  });
  if (raw.err) throw new Error('in-page sampler: ' + raw.err);

  const drawn = raw.bodies.flatMap((b) => b.drawn);
  const wire = raw.bodies.flatMap((b) => b.wire);
  const gap = raw.bodies.flatMap((b) => b.gap);
  const crowd = raw.bodies.filter((b) => b.dMe <= 3).flatMap((b) => b.drawn);
  const over = (arr, t) => 100 * arr.filter((v) => v > t).length / Math.max(1, arr.length);

  console.log(`[turn] span=${raw.span.toFixed(1)}s fps=${(raw.frames / raw.span).toFixed(1)} chasers(<${FOLLOW_M}m)=${raw.bodies.length}`);
  console.log(`[turn] drawn dYaw/frame deg p50/p90/p99/max = ${st(drawn)}  >10deg=${over(drawn, 10).toFixed(1)}%  >25deg=${over(drawn, 25).toFixed(1)}%`);
  console.log(`[turn] wire  dYaw/frame deg p50/p90/p99/max = ${st(wire)}  >10deg=${over(wire, 10).toFixed(1)}%  >25deg=${over(wire, 25).toFixed(1)}%`);
  console.log(`[turn] |gap-heading - drawn| deg p50/p90/p99/max = ${st(gap)}`);
  console.log(`[turn] crowd(<=3m) bodies=${raw.bodies.filter((b) => b.dMe <= 3).length} drawn dYaw p50/p90/p99/max = ${st(crowd)} >10deg=${over(crowd, 10).toFixed(1)}%`);

  const worst = [...raw.bodies].sort((a, b) => q(b.drawn, 1) - q(a.drawn, 1)).slice(0, 3);
  for (const b of worst) {
    console.log(`[turn] worst id=${b.id} d=${b.dMe.toFixed(1)}m max=${q(b.drawn, 1).toFixed(0)}deg p99=${q(b.drawn, 0.99).toFixed(0)}deg`);
    console.log(`   drawn|wire|speed x80: ${b.trace.join(' ')}`);
  }
  console.log(`[turn] errors=${errs.length}`);
} finally {
  await browser.close();
}
