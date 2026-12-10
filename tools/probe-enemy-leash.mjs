/**
 * P399 — the mob leash.
 *
 * Before the leash every body retargeted the nearest living player at ANY range,
 * so the whole 1024-strong population collapsed into one blob parked under
 * whoever had been online last; the next player spawned hundreds of metres away
 * and met nothing for minutes. Now a body only chases inside
 * `ENEMY_AGGRO_RADIUS` (55 m, or a few seconds after being shot) and otherwise
 * drifts back to its own patch.
 *
 * Asserted here, all on the wire data the client actually renders:
 *   1. bodies 100–300 m out do NOT close the distance (mean Δd ≥ −3 m / 20 s;
 *      the old always-chase pulled them in ~15 m, a runner ~45 m);
 *   2. bodies 30–50 m out DO close it (they are inside the aggro radius);
 *   3. one of them reaches claw range and takes health off the player.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 300 node tools/probe-enemy-leash.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-mobaudit-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text().slice(0, 200)); });

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `   ${detail}`}`);
};

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf?.me && window.__tf.net?.mobs?.size > 0,
    undefined, { timeout: 90000, polling: 300 });
  // The island refills 8 bodies a tick; wait for the standing population.
  await page.waitForFunction(() => window.__tf.net.mobs.size >= 1024, undefined, { timeout: 30000, polling: 300 })
    .catch(() => console.log('      NOTE  population did not reach 1024 in 30 s'));

  const snap = () => page.evaluate(() => {
    const me = window.__tf.me;
    const out = [];
    for (const m of window.__tf.net.mobs.values()) {
      if (!m.alive) continue;
      out.push({ id: m.id, d: Math.hypot(m.x - me.x, m.z - me.z) });
    }
    return { me: { x: me.x, z: me.z, hp: me.hp, dead: !!me.dead }, mobs: out };
  });

  await page.waitForTimeout(2000);
  const a = await snap();
  const byId = new Map(a.mobs.map((m) => [m.id, m.d]));
  const far0 = a.mobs.filter((m) => m.d > 100 && m.d < 300);
  const near0 = a.mobs.filter((m) => m.d > 30 && m.d < 50);
  console.log(`      sample: ${far0.length} bodies at 100–300 m · ${near0.length} at 30–50 m · hp ${a.me.hp}`);

  // 20 s of standing perfectly still, so every distance change is the AI's.
  await page.waitForTimeout(20000);
  const b = await snap();
  const delta = (list) => {
    let sum = 0;
    let n = 0;
    for (const m of list) {
      const now = b.mobs.find((x) => x.id === m.id);
      if (!now) continue;
      sum += now.d - m.d;
      n++;
    }
    return n ? sum / n : 0;
  };
  const farΔ = delta(far0);
  const nearΔ = delta(near0);
  console.log(`      mean Δdistance over 20 s: far ${farΔ.toFixed(1)} m · near ${nearΔ.toFixed(1)} m`);

  check('bodies past the aggro radius do not come looking for you',
    farΔ > -3,
    `${farΔ.toFixed(1)} m over 20 s (always-chase was ≈ −15 m)`);
  check('bodies inside the aggro radius do close in',
    nearΔ < -5,
    `${nearΔ.toFixed(1)} m over 20 s`);

  // ---------------------------------------------------- they actually arrive
  // Teleport next to a body so the last check does not spend a minute watching a
  // 45 m walk. Three candidates, because the closest one can be on the far side
  // of a boulder and stall there — that is pathing, not the leash.
  let closest = Infinity;
  let hit = false;
  let after = { hp: 100, dead: false };
  for (let c = 0; c < 3 && !hit; c++) {
    const placed = await page.evaluate((skip) => {
      const me = window.__tf.me;
      const list = [];
      for (const m of window.__tf.net.mobs.values()) {
        if (!m.alive) continue;
        list.push({ m, d: Math.hypot(m.x - me.x, m.z - me.z) });
      }
      list.sort((p, q) => p.d - q.d);
      const pick = list[skip];
      if (!pick) return false;
      const ang = Math.atan2(me.x - pick.m.x, me.z - pick.m.z);
      window.__laas.setPose({
        p: [pick.m.x + Math.sin(ang) * 7, pick.m.y + 0.4, pick.m.z + Math.cos(ang) * 7],
      });
      return true;
    }, c);
    if (!placed) break;
    await page.waitForTimeout(1200);

    for (let i = 0; i < 14; i++) {
      const s = await page.evaluate(() => {
        const me = window.__tf.me;
        let best = Infinity;
        for (const m of window.__tf.net.mobs.values()) {
          if (!m.alive) continue;
          const d = Math.hypot(m.x - me.x, m.z - me.z);
          if (d < best) best = d;
        }
        return { best, hp: me.hp, dead: !!me.dead };
      });
      closest = Math.min(closest, s.best);
      if (s.hp < 100 || s.dead) { hit = true; break; }
      await page.waitForTimeout(1000);
    }
    after = await page.evaluate(() => ({ hp: window.__tf.me.hp, dead: !!window.__tf.me.dead }));
    console.log(`      candidate ${c}: closest ${closest.toFixed(2)} m · hp ${after.hp}${after.dead ? ' (down)' : ''}`);
    if (hit) break;
  }
  await page.screenshot({ path: `shots/enemy-leash-${Date.now()}.png` });
  check('the body walks up to claw range', closest <= 2.2, `${closest.toFixed(2)} m`);
  check('and the claw takes health off the player', hit, `hp ${after.hp}${after.dead ? ' · player down' : ''}`);
} catch (err) {
  console.log('ERROR', err?.message ?? err);
  fail++;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await ctx.close();
}
