/**
 * P275: the claw got a height gate. This checks the gate did not close the door
 * on ordinary attacks: stand a player on the SAME ground as a mob, 1.0 m away,
 * and it must still draw blood within a couple of cooldowns.
 *
 * Usage: node tools/probe-mob-claw.mjs [port]
 */
import { chromium } from 'playwright';

const PORT = Number(process.argv[2] ?? 8791);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const health = async () => (await fetch(`${BASE}/health`)).json();

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });

  // Need one living mob; the spawner only runs with a player online, so wait.
  let me = null;
  let mob = null;
  for (let i = 0; i < 40; i++) {
    const h = await health();
    me = h.roster?.[0];
    const mobs = await page.evaluate(() =>
      [...(window.terrafront?.net?.mobs?.values() ?? [])].filter((m) => m.alive)
        .map((m) => ({ id: m.id, x: m.x, y: m.y, z: m.z })),
    ).catch(() => []);
    if (me && !me.dead && mobs.length) { mob = mobs[0]; break; }
    await page.waitForTimeout(1500);
  }
  if (!me || !mob) {
    console.log('no target available (player', JSON.stringify(me), 'mob', JSON.stringify(mob), ')');
    process.exit(0);
  }
  console.log('player', me.id, 'hp', me.hp, '| mob', mob.id, 'at', mob.x.toFixed(1), mob.y.toFixed(1), mob.z.toFixed(1));
  console.log('height difference at contact range:', Math.abs(Number(me.pos[1]) - mob.y).toFixed(2), 'm');

  // 1.0 m away on the mob's own ground: this is the case the gate must allow.
  await fetch(`${BASE}/tp?id=${me.id}&x=${(mob.x + 1.0).toFixed(2)}&z=${mob.z.toFixed(2)}`);
  const t0 = (await health()).roster?.[0];
  console.log('tp done, authoritative pos', JSON.stringify(t0?.pos), 'hp', t0?.hp);

  let hits = 0;
  let last = t0?.hp ?? 100;
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(500);
    const cur = (await health()).roster?.[0];
    if (!cur) break;
    if (cur.hp < last) { hits++; console.log(`  claw ${i}: hp ${last} -> ${cur.hp}`); }
    last = cur.hp;
    if (hits >= 2) break;
  }
  console.log(`claws taken: ${hits}`);
  console.log(hits >= 1 ? 'PASS (melee still reaches)' : 'FAIL (gate too tight? or mob never arrived)');
} finally {
  await browser.close();
}
