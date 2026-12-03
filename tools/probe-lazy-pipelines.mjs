// P294: hunt the next lazy compile. Installs nothing — the game now arms its own
// program watch at boot — and simply performs the actions a player reaches for
// first (shoot ground, shoot toward cover, splash, kill a zombie, take a claw),
// then prints every program that three compiled mid-play with its frame cost.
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
  const errors = [];
  const warns = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 160));
    if (m.text().includes('[pipewatch]')) warns.push(m.text());
  });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });

  const snap = () => page.evaluate(() => {
    const w = window.__pipewatch;
    return { programs: w.programs, events: w.events.length, frames: w.frames, maxDt: w.maxDt };
  });
  const step = async (label, fn, waitMs = 900) => {
    const before = await snap();
    await fn();
    await page.waitForTimeout(waitMs);
    const after = await snap();
    console.log(`${label}: programs ${before.programs}->${after.programs} events+${after.events - before.events} maxDt=${after.maxDt}`);
  };

  console.log('armed at ready:', JSON.stringify(await snap()));

  // 1. Ground shots — tracers, muzzle, dirt dust (all warmed in P291/P292).
  await step('ground shots', async () => {
    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) {
        window.terrafront.net.sendInput({
          mx: 0, mz: 0, yaw: 0, pitch: 0.5, sprint: false, fire: false,
          shot: 1, reload: false, aiming: false, torch: false, muzzle: null,
        });
      }
    });
  }, 1400);

  // 2. Bullet-hole decal path (server only sends `s` 2/3 for tree/rock, so aim
  //    slightly up and let the round find whatever is out there).
  await step('upward shots (decal path)', async () => {
    await page.evaluate(() => {
      window.terrafront.net.sendInput({
        mx: 0, mz: 0, yaw: 0, pitch: -0.05, sprint: false, fire: false,
        shot: 2, reload: false, aiming: false, torch: false, muzzle: null,
      });
    });
  }, 1400);

  // 3. Foot splash — compute kernels + instanced material.
  await step('splash spawn', async () => {
    await page.evaluate(() => {
      const me = window.terrafront.net.me ?? window.terrafront.me;
      window.terrafront.splashSpawn(me.x, me.y - 0.2, me.z, 1);
    });
  }, 1200);

  // 4. Kill a zombie (enemy draw was pre-warmed in P293; the corpse + toast are not).
  const h = await health();
  const me = h.roster?.[0];
  const mobs = await page.evaluate(() => {
    const out = [];
    for (const v of window.terrafront.net.mobs.values()) if (v.alive) out.push({ id: v.id, x: +v.x.toFixed(2), y: +v.y.toFixed(2), z: +v.z.toFixed(2) });
    return out;
  });
  if (me && mobs.length) {
    const px = Number(me.pos[0]), pz = Number(me.pos[2]);
    const t = mobs.map((m) => ({ ...m, d: Math.hypot(m.x - px, m.z - pz) })).sort((a, b) => a.d - b.d)[0];
    await fetch(`${BASE}/tp?id=${me.id}&x=${t.x.toFixed(2)}&z=${(t.z + 4).toFixed(2)}`);
    await page.waitForTimeout(900);
    await step('kill zombie', async () => {
      for (let i = 0; i < 4; i++) {
        await page.evaluate(() => {
          window.terrafront.net.sendInput({
            mx: 0, mz: 0, yaw: 0, pitch: 0.3, sprint: false, fire: false,
            shot: 1, reload: false, aiming: false, torch: false, muzzle: null,
          });
        });
        await page.waitForTimeout(260);
      }
    }, 2200);
  } else {
    console.log('no living mob — skipped kill step');
  }

  const st = await page.evaluate(() => {
    const w = window.__pipewatch;
    return { programs: w.programs, frames: w.frames, maxDt: +w.maxDt.toFixed(1), events: w.events };
  });
  console.log(`final programs=${st.programs} frames=${st.frames} maxDt=${st.maxDt}`);
  console.log(`mid-play compiles: ${st.events.length}`);
  for (const e of st.events) console.log(`  t=${e.t} frameDt=${e.dt} +${e.dPrograms} programs (total ${e.programs}) draws=${e.drawCalls}`);
  console.log(`console warns: ${warns.length ? warns.join(' | ') : 'none'}`);
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close();
}
