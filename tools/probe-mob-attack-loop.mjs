/**
 * Diagnose "the zombie only swings once, then never animates again".
 *
 * Wraps EnemyFleet.attack() to count authority `mobAttack` packets, and polls
 * the live slot (clip index / clipT / attackT) at 100 ms so we can see whether
 * the second swing arrives at all and, if it does, whether the clip actually
 * restarts from frame 0.
 *
 * Usage: node tools/run-probe.mjs 200 node tools/probe-mob-attack-loop.mjs [port]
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
  page.on('console', (m) => { const t = m.text(); if (t.startsWith('[atk]')) console.log(t); });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready ?? window.terrafront), null, { timeout: 240000 });
  await page.evaluate(() => window.terrafront?.enterRoom?.());
  await page.waitForTimeout(3000);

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
  if (!me || !mob) { console.log('no target available'); process.exit(0); }
  console.log('player', me.id, 'hp', me.hp, '| mob', mob.id);

  await page.evaluate(() => {
    const f = window.terrafront.mobs;
    window.__atk = [];
    const orig = f.attack.bind(f);
    f.attack = (id, seq) => {
      window.__atk.push([Math.round(performance.now()), id, seq]);
      console.log('[atk] packet id=' + id + ' seq=' + seq);
      return orig(id, seq);
    };
    // P390: there is no single `attackClipDur` any more — each mob draws one of
    // three swings by id, so report the whole pool length per body instead.
    const pools = (f.variants ?? []).map((v) => v.assets.motionNames.length);
    console.log('[atk] window=' + f.attackWindow + ' poolClips=' + JSON.stringify(pools));
  });

  // Stand 1.0 m away on the mob's own ground.
  await fetch(`${BASE}/tp?id=${me.id}&x=${(mob.x + 1.0).toFixed(2)}&z=${mob.z.toFixed(2)}`);

  const samples = [];
  const t0 = Date.now();
  for (let i = 0; i < 130; i++) {
    await page.waitForTimeout(100);
    const s = await page.evaluate((mid) => {
      const fleet = window.terrafront.mobs;
      const slots = fleet.slots ?? [];
      const slot = slots.find((x) => x && x.active && x.id === mid);
      return {
        packets: (window.__atk ?? []).length,
        clip: slot ? slot.clip : -1,
        clipT: slot ? +slot.clipT.toFixed(3) : -1,
        attackT: slot ? +slot.attackT.toFixed(3) : -1,
        speed: slot ? +slot.speed.toFixed(2) : -1,
        yaw: slot ? +slot.yaw.toFixed(3) : 0,
      };
    }, mob.id).catch(() => null);
    if (!s) continue;
    samples.push({ t: ((Date.now() - t0) / 1000).toFixed(1), ...s });
  }

  // Compress: only print frames where the clip index or packet count changed.
  let lastKey = '';
  for (const s of samples) {
    const key = `${s.clip}|${s.packets}|${s.attackT > 0 ? 'A' : '-'}`;
    if (key !== lastKey) {
      console.log(`t=${s.t}s pkts=${s.packets} clip=${s.clip} clipT=${s.clipT} attackT=${s.attackT} speed=${s.speed}`);
      lastKey = key;
    }
  }
  const pkts = samples.length ? samples[samples.length - 1].packets : 0;
  const attacks = samples.filter((s) => s.clip === 2).length;
  console.log(`--- packets=${pkts} attackClipFrames=${attacks}/${samples.length}`);
  const times = await page.evaluate(() => (window.__atk ?? []).map((a) => a[0]));
  const gaps = times.slice(1).map((t, i) => (t - times[i]) / 1000);
  if (gaps.length) {
    console.log('swing gaps (s):', gaps.map((g) => g.toFixed(2)).join(' '));
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    console.log('mean gap', mean.toFixed(2), 's | min', Math.min(...gaps).toFixed(2), '| max', Math.max(...gaps).toFixed(2));
  }
  // Facing must be committed at wind-up: yaw must not change while attacking.
  let yawDrift = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].clip === 2 && samples[i - 1].clip === 2) {
      yawDrift = Math.max(yawDrift, Math.abs(samples[i].yaw - samples[i - 1].yaw));
    }
  }
  console.log('max yaw change inside a swing:', yawDrift.toFixed(3), 'rad');
  if (pkts >= 2) {
    const first = samples.findIndex((s) => s.clip === 2);
    const afterFirstEnd = samples.slice(first).findIndex((s, i) => i > 0 && s.clip !== 2);
    const second = samples.slice(afterFirstEnd + first).find((s) => s.clip === 2);
    console.log('second swing clipT at entry:', second ? second.clipT : 'never re-entered attack');
  } else {
    console.log('FAIL: authority sent only one mobAttack — client animation is not the culprit');
  }
} finally {
  await browser.close();
}
