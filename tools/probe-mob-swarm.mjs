/**
 * P360 regression probe: the 1000-body population.
 *
 * Checks, in one session, in an order chosen so the player is still alive when
 * the shot goes out (a stationary body in a 1 000-mob crowd is on a clock):
 *   1. population  — `net.mobs` really holds ~1k rows and the near tier ~100
 *   2. far hit     — a round fired at a body 150–400 m away lands. This is the
 *                    owner's "very distant enemies must still be hittable"
 *                    requirement: the far tier is position-thinned on the wire,
 *                    and the hit path must not inherit that thinning.
 *   3. cost        — frame time with the crowd up, measured as an in-page A/B
 *                    against the same scene with the pool hidden (P356: cross-
 *                    page numbers are not comparable).
 *
 * Run: node tools/run-probe.mjs 240 node tools/probe-mob-swarm.mjs
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const WAIT_FILL_MS = Number(process.env.FILL_MS ?? 9000);
const FAR_MIN = Number(process.env.FAR_MIN ?? 150);
const FAR_MAX = Number(process.env.FAR_MAX ?? 420);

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
  // Enter the room without clicking the start card (P300 QA hook).
  await page.evaluate(() => window.terrafront?.enterRoom?.());
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  // Record impacts so a missed far shot can be told apart from a round that
  // never left (or one that hit a trunk on the way).
  await page.evaluate(() => {
    window.__impacts = [];
    const net = window.terrafront.net;
    const prev = net.onImpact;
    net.onImpact = (m) => {
      window.__impacts.push({ o: m.o, v: m.v, s: m.s });
      if (window.__impacts.length > 40) window.__impacts.shift();
      prev?.(m);
    };
  });

  console.log(`[swarm] filling for ${WAIT_FILL_MS} ms ...`);
  await page.waitForTimeout(WAIT_FILL_MS);

  // --- 1. population --------------------------------------------------------
  const pop = await page.evaluate(() => {
    const net = window.terrafront.net;
    let alive = 0;
    let near = 0;
    let far = 0;
    const me = window.terrafront.me;
    for (const m of net.mobs.values()) {
      if (!m.alive) continue;
      alive++;
      const d = Math.hypot(m.x - me.x, m.z - me.z);
      if (d < 150) near++;
      else far++;
    }
    return { total: net.mobs.size, alive, near, far };
  });
  console.log('[swarm] population', JSON.stringify(pop));

  // --- 2. far hit -----------------------------------------------------------
  const h0 = await health();
  const me0 = h0.roster?.[0];
  if (!me0 || me0.dead) {
    console.log('[swarm] player dead/absent — far-hit skipped');
  } else {
    const pick = await page.evaluate(({ lo, hi }) => {
      const net = window.terrafront.net;
      const me = window.terrafront.me;
      // Terrain occlusion is the dominant reason a 220 m shot misses: the map
      // is forested ridges, and a round that clips a hill never reaches the
      // body. Filter candidates by a 24-step line-of-sight over the heightfield
      // so the "far hit" verdict tests the WIRE, not the scenery.
      const eyeY = me.y + 1.58;
      const clearLine = (t) => {
        const steps = 24;
        for (let i = 1; i < steps; i++) {
          const f = i / steps;
          const x = me.x + (t.x - me.x) * f;
          const z = me.z + (t.z - me.z) * f;
          const lineY = eyeY + ((t.y + 1.02) - eyeY) * f;
          const g = window.__laas.groundProbe?.(x, z)?.ground;
          if (g != null && g > lineY - 0.4) return false;
        }
        return true;
      };
      let best = null;
      let any = null;
      for (const m of net.mobs.values()) {
        if (!m.alive) continue;
        const d = Math.hypot(m.x - me.x, m.z - me.z);
        if (d < lo || d > hi) continue;
        if (!any || Math.abs(d - 220) < Math.abs(any.d - 220)) any = { id: m.id, x: m.x, y: m.y, z: m.z, hp: m.hp, d: +d.toFixed(1) };
        if (!clearLine(m)) continue;
        if (!best || Math.abs(d - 220) < Math.abs(best.d - 220)) {
          best = { id: m.id, x: m.x, y: m.y, z: m.z, hp: m.hp, d: +d.toFixed(1) };
        }
      }
      return best ?? (any ? { ...any, occluded: true } : null);
    }, { lo: FAR_MIN, hi: FAR_MAX });
    console.log('[swarm] far target', JSON.stringify(pick));

    if (pick) {
      // Diagnostic fan: the target sits on a ridge (the island's relief is
      // ~220 m), so the elevation term is large and the client/server body-Y
      // agreement is the thing being tested. Sweep wide enough to bracket it.
      const fan = (process.env.FAN ?? '-0.012,-0.009,-0.006,-0.003,0,0.003,0.006,0.009,0.012,0.015,0.018,0.021').split(',').map(Number);
      let landed = false;
      for (const off of fan) {
        const b0 = await health();
        if (!b0.roster?.[0] || b0.roster[0].dead) {
          console.log('[swarm] player down before far volley finished');
          break;
        }
        // Re-solve every round: the body walks 1.2 m in the 1.1 s a shot takes
        // to be judged, which at 220 m is several body widths of aim error if
        // one solution is reused (the first version of this probe did exactly
        // that and reported a false failure).
        //
        // No manual drop term: the authority runs the round through
        // `solveLaunchDir`, which already lifts the barrel for gravity. Adding
        // another ½·g·t² by hand double-compensates and is itself a miss.
        const solved = await page.evaluate(({ target, off }) => {
          const me = window.terrafront.me;
          const t = window.terrafront.net.mobs.get(target.id);
          const tx = t ? t.x : target.x;
          const ty = t ? t.y : target.y;
          const tz = t ? t.z : target.z;
          const eye = 1.58;
          const dx = tx - me.x;
          const dz = tz - me.z;
          const dist = Math.hypot(dx, dz);
          const dy = (ty + 1.02) - (me.y + eye);
          const yaw = Math.atan2(-dx, -dz);
          // P239: in this rig a NEGATIVE pitch looks UP. The first version of
          // this probe used the plain atan2 sign and fired every round several
          // metres over the target's head (the impacts landed 400 m out, past
          // the ridge the mob was standing under).
          const pitch = -Math.atan2(dy, dist) + off;
          window.__laas.setPose?.({ p: [me.x, me.y, me.z], yaw, pitch });
          window.terrafront.net.sendInput({
            mx: 0, mz: 0, yaw, pitch, sprint: false, fire: false,
            shot: 1, reload: false, aiming: false, torch: false, muzzle: null,
          });
          return { dist: +dist.toFixed(1), dy: +dy.toFixed(1), my: +me.y.toFixed(1), ty: +ty.toFixed(1), pitch: +pitch.toFixed(4) };
        }, { target: pick, off });
        await page.waitForTimeout(700);
        const b1 = await health();
        const imp = await page.evaluate(() => {
          const list = window.__impacts ?? [];
          return list[list.length - 1] ?? null;
        });
        const srvY = b1.roster?.[0]?.pos?.[1];
        console.log(`[swarm] far off=${off.toFixed(3)} d=${solved.dist} dy=${solved.dy} my=${solved.my}(srv ${srvY}) ty=${solved.ty} pitch=${solved.pitch} shots ${b0.shots}->${b1.shots} hits ${b0.hits}->${b1.hits} imp=${JSON.stringify(imp?.o)} s=${imp?.s ?? '-'} v=${imp?.v ?? '-'}`);
        if ((b1.hits ?? 0) > (b0.hits ?? 0)) landed = true;
      }
      console.log(`[swarm] VERDICT far-hit ${landed ? 'PASS' : 'FAIL'} @${pick.d} m`);
    }
  }

  // --- 3. cost: in-page A/B against the same scene with the pool hidden ------
  const perf = await page.evaluate(async () => {
    const sample = async (n) => {
      const stamps = [];
      let last = performance.now();
      await new Promise((res) => {
        let k = 0;
        const step = () => {
          const now = performance.now();
          stamps.push(now - last);
          last = now;
          if (++k >= n) return res();
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      stamps.sort((a, b) => a - b);
      return stamps[Math.floor(stamps.length / 2)];
    };
    const group = window.terrafront.mobs.group;
    const round = [];
    for (let i = 0; i < 3; i++) {
      group.visible = false;
      const off = await sample(70);
      group.visible = true;
      const on = await sample(70);
      round.push({ off, on });
    }
    const med = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const info = window.terrafront?.engine?.renderer?.info;
    return {
      medOnMs: +med(round.map((r) => r.on)).toFixed(2),
      medOffMs: +med(round.map((r) => r.off)).toFixed(2),
      fpsOn: +(1000 / med(round.map((r) => r.on))).toFixed(1),
      fpsOff: +(1000 / med(round.map((r) => r.off))).toFixed(1),
      rounds: round.map((r) => ({ on: +r.on.toFixed(2), off: +r.off.toFixed(2) })),
      drawCalls: info?.render?.calls ?? null,
      triangles: info?.render?.triangles ?? null,
      pool: window.terrafront.mobs.count,
    };
  });
  console.log('[swarm] frame AB', JSON.stringify(perf));

  console.log(`[swarm] VERDICT population ${pop.alive >= 900 ? 'PASS' : 'FAIL'} (alive=${pop.alive}), near>=80 ${pop.near >= 80 ? 'PASS' : 'FAIL'} (near=${pop.near})`);
  console.log(`[swarm] VERDICT cost mob delta ${(perf.medOnMs - perf.medOffMs).toFixed(2)} ms (on ${perf.medOnMs} / off ${perf.medOffMs})`);
} finally {
  await browser.close();
}
