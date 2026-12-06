/**
 * Diagnosis for probe-mob-swarm: is the far shot missing because of aim, or
 * because the server never resolved the round? Scans pitch, reports shot/hit
 * counters and the draw-call delta with the mob pool hidden.
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const health = async () => (await fetch(`${BASE}/health`)).json();

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });
  await page.evaluate(() => window.terrafront?.enterRoom?.());
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  await page.waitForTimeout(10000);

  // Draw-call delta with the pool hidden.
  const draws = await page.evaluate(async () => {
    const measure = async () => {
      let v = null;
      await new Promise((res) => requestAnimationFrame(() => {
        v = window.terrafront.engine.renderer.info.render.calls;
        res();
      }));
      return v;
    };
    const withMobs = await measure();
    window.terrafront.mobs.group.visible = false;
    await new Promise((r) => setTimeout(r, 120));
    const noMobs = await measure();
    window.terrafront.mobs.group.visible = true;
    return { withMobs, noMobs };
  });
  console.log('[diag] draw calls', JSON.stringify(draws));

  // Close-range control shot first: 30 m, analytic aim. Proves the wire path.
  const run = async (lo, hi, label) => {
    const h0 = await health();
    const me0 = h0.roster?.[0];
    if (!me0 || me0.dead) { console.log(`[diag] ${label}: player gone`); return; }
    const pick = await page.evaluate(({ lo, hi }) => {
      const net = window.terrafront.net;
      const me = window.terrafront.me;
      let best = null;
      for (const m of net.mobs.values()) {
        if (!m.alive) continue;
        const d = Math.hypot(m.x - me.x, m.z - me.z);
        if (d < lo || d > hi) continue;
        if (!best || Math.abs(d - (lo + hi) / 2) < Math.abs(best.d - (lo + hi) / 2)) {
          best = { id: m.id, x: m.x, y: m.y, z: m.z, d: +d.toFixed(1) };
        }
      }
      return best;
    }, { lo, hi });
    if (!pick) { console.log(`[diag] ${label}: no target in ${lo}-${hi} m`); return; }

    const me = h0.roster[0];
    const base = await page.evaluate(({ target, myY }) => {
      const dx = target.x - (window.terrafront.me.x);
      const dz = target.z - (window.terrafront.me.z);
      const dist = Math.hypot(dx, dz);
      const dy = (target.y + 1.02) - (myY + 1.58);
      return { dist, dy, yaw: Math.atan2(-dx, -dz) };
    }, { target: pick, myY: Number(me.pos[1]) });
    // Base bearing without drop, then a pitch fan around it.
    const basePitch = Math.atan2(base.dy, base.dist);
    console.log(`[diag] ${label}: target ${JSON.stringify(pick)} meY=${me.pos[1]} dist=${base.dist.toFixed(1)} dy=${base.dy.toFixed(2)} basePitch=${basePitch.toFixed(4)} yaw=${base.yaw.toFixed(3)}`);

    for (const off of [0, 0.004, 0.008, -0.004, 0.012]) {
      const pitch = basePitch + off;
      const b0 = await health();
      await page.evaluate(({ yaw, pitch }) => {
        const me = window.terrafront.me;
        window.__laas.setPose?.({ p: [me.x, me.y, me.z], yaw, pitch });
        window.terrafront.net.sendInput({
          mx: 0, mz: 0, yaw, pitch, sprint: false, fire: false,
          shot: 1, reload: false, aiming: false, torch: false, muzzle: null,
        });
      }, { yaw: base.yaw, pitch });
      await page.waitForTimeout(1100);
      const b1 = await health();
      console.log(`[diag] ${label} off=${off.toFixed(3)} shots ${b0.shots}->${b1.shots} hits ${b0.hits}->${b1.hits}`);
    }
  };

  await run(25, 45, 'near');
  await run(180, 300, 'far');
} finally {
  await browser.close();
}
