/**
 * P361 probe: verify the downloaded zombie GLB actually replaced the capsules.
 *
 *  1. fleet is loaded (skinned geometry + float bone texture attached)
 *  2. animation clock advances per instance (not a frozen bind pose)
 *  3. browser console has no shader/pipeline errors
 *  4. in-page A/B frame cost of 1 000 animated bodies
 *
 * Run: node tools/run-probe.mjs 260 node tools/probe-zombie-model.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const FILL_MS = Number(process.env.FILL_MS ?? 9000);

mkdirSync('.shots', { recursive: true });
const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });
  await page.evaluate(() => window.terrafront?.enterRoom?.());
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  await page.getByRole('button', { name: '进入战场' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(FILL_MS);

  const state = await page.evaluate(() => {
    const f = window.terrafront.mobs;
    const mesh = f.mesh;
    const g = mesh?.geometry;
    const a = g?.getAttribute('zAnim');
    return {
      count: f.count,
      hasMesh: !!mesh,
      matType: mesh?.material?.type ?? null,
      verts: g?.getAttribute('position')?.count ?? 0,
      skinVerts: g?.getAttribute('skinIndex')?.count ?? 0,
      attribs: g ? Object.keys(g.attributes) : [],
      hasPositionNode: !!mesh?.material?.positionNode,
      hasShadowNode: !!mesh?.material?.castShadowPositionNode,
      xforms: g?.getAttribute('zXform')?.count ?? 0,
      animSample: a ? [a.getX(0), a.getY(0), a.getX(1), a.getY(1)] : null,
      info: f.info,
    };
  });
  console.log('[zombie] fleet', JSON.stringify(state));

  const t0 = state.animSample;
  await page.waitForTimeout(900);
  const t1 = await page.evaluate(() => {
    const a = window.terrafront.mobs.mesh?.geometry.getAttribute('zAnim');
    return a ? [a.getX(0), a.getY(0), a.getX(1), a.getY(1)] : null;
  });
  const advancing = !!t0 && !!t1 && (t1[1] !== t0[1] || t1[3] !== t0[3]);
  console.log(`[zombie] anim clock ${JSON.stringify(t0)} -> ${JSON.stringify(t1)} : ${advancing ? 'PASS' : 'FAIL'}`);

  // Force one moving body to swing and read back the clip index actually
  // written into the instance buffer (6 = baked walk+attack).
  const moveAtk = await page.evaluate(() => {
    const f = window.terrafront.mobs;
    for (const [id, slot] of f.slotOf) {
      const s = f.slots[slot];
      if (s && s.speed > 0.35 && s.deadMix < 0.05) {
        f.attack(id);
        // Drive the state machine directly: the next sync would overwrite the
        // measured speed from a thin far-tier packet and pick the idle attack.
        s.speed = 1.2;
        f.writeSlot(slot, 1 / 60);
        return { id, slot, speed: +s.speed.toFixed(2), clip: f.anim.getX(slot) };
      }
    }
    return null;
  });
  const moveAtkClip = moveAtk?.clip ?? null;
  console.log(`[zombie] moving attack ${JSON.stringify(moveAtk)} : ${moveAtkClip === 2 ? 'PASS' : 'SKIP'}`);

  // Close-up while the swing window is still open. Server packets would yank
  // a player teleport back within 2 frames, so instead PIN the chosen body's
  // render slot 4 m in front of the camera (client-side, QA-only) and re-pin
  // every frame so sync() cannot restore the server position before the shot.
  if (moveAtk) {
    const closeStamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    await page.evaluate(({ id }) => {
      const f = window.terrafront.mobs;
      const pose = window.terrafront.getPose();
      const slot = f.slotOf.get(id);
      const s = f.slots[slot];
      // yaw 0 faces -Z; ignore pitch (4 m ahead on foot-level ground).
      const px = pose.p[0] - Math.sin(pose.yaw) * 4;
      const pz = pose.p[2] - Math.cos(pose.yaw) * 4;
      const py = pose.p[1] - 1.55; // eye height -> ground
      const faceYaw = Math.atan2(-(pose.p[0] - px), -(pose.p[2] - pz));
      let last = performance.now();
      const pin = () => {
        const now = performance.now();
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        s.x = px; s.y = py; s.z = pz; s.yaw = faceYaw;
        s.speed = 1.2;
        f.attack(id);
        f.writeSlot(slot, dt);
        requestAnimationFrame(pin);
      };
      pin();
    }, { id: moveAtk.id });
    await page.waitForTimeout(700);
    await page.screenshot({ path: `.shots/zombie_walkatk_${closeStamp}.png` });
    console.log(`[zombie] closeup .shots/zombie_walkatk_${closeStamp}.png`);
  }

  const perf = await page.evaluate(async () => {
    const sample = async (n) => {
      const xs = [];
      let last = performance.now();
      await new Promise((res) => {
        let k = 0;
        const step = () => {
          const now = performance.now();
          xs.push(now - last);
          last = now;
          if (++k >= n) return res();
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      xs.sort((a, b) => a - b);
      return xs[Math.floor(xs.length / 2)];
    };
    const group = window.terrafront.mobs.group;
    const rounds = [];
    for (let i = 0; i < 3; i++) {
      group.visible = false;
      const off = await sample(70);
      group.visible = true;
      const on = await sample(70);
      rounds.push({ on: +on.toFixed(2), off: +off.toFixed(2) });
    }
    const med = (key) => rounds.map((r) => r[key]).sort((a, b) => a - b)[1];
    return { medOnMs: med('on'), medOffMs: med('off'), rounds };
  });
  console.log('[zombie] frame AB', JSON.stringify(perf));

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  await page.screenshot({ path: `.shots/zombie_model_${stamp}.png` });
  console.log(`[zombie] screenshot .shots/zombie_model_${stamp}.png`);
  console.log(`[zombie] console errors: ${errors.length}`);
  for (const e of errors.slice(0, 6)) console.log('  ' + e);
  // P362c: moving attack reverted — no walkAttack clip by design.
  const heightOk = Math.abs((state.info?.height ?? 0) - 1.75) < 0.01;
  console.log(`[zombie] VERDICT model ${state.verts > 3000 && state.skinVerts === state.verts && state.hasPositionNode ? 'PASS' : 'FAIL'}, anim ${advancing ? 'PASS' : 'FAIL'}, height ${heightOk ? 'PASS' : 'FAIL'}, console ${errors.length === 0 ? 'PASS' : 'FAIL'}`);
} finally {
  await browser.close();
}
