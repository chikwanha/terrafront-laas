// P293: does hitting an enemy stutter?
//
// Two candidate stalls are indistinguishable from the player's seat unless the
// probe separates them:
//   1. first ENGAGEMENT — an EnemyAvatar is created lazily the first time a mob
//      enters the snapshot; its geometry/materials/pipelines are brand new, so
//      the first frames that draw it pay upload + compile.
//   2. the HIT itself — flash tint, hit marker, flesh impact voice, kill toast.
//
// The probe therefore renders the mob for SETTLE ms before the first shot, then
// fires one authoritative round at a time and correlates every frame spike with
// the mobHit / impact / audio events that landed in the same window.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const ROUNDS = Number(process.env.ROUNDS ?? 8);
const GAP = Number(process.env.GAP ?? 900);
const SETTLE = Number(process.env.SETTLE ?? 2500);
const PITCH_OFFSET = Number(process.env.PITCH_OFFSET ?? 0);

const health = async () => (await fetch(`${BASE}/health`)).json();

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });

  const snap = () => page.evaluate(() => {
    const out = [];
    for (const v of window.terrafront.net.mobs.values()) if (v.alive) out.push({ id: v.id, hp: v.hp, x: +v.x.toFixed(2), y: +v.y.toFixed(2), z: +v.z.toFixed(2) });
    return out;
  });

  let h = await health();
  for (let i = 0; i < 30 && (!h.roster?.length || h.roster[0].dead); i++) {
    await page.waitForTimeout(1000);
    h = await health();
  }
  const me = h.roster?.[0];
  if (!me || me.dead) { console.log('player dead/absent — abort'); process.exit(0); }

  let target = null;
  for (let i = 0; i < 30 && !target; i++) {
    const px = Number((await health()).roster?.[0]?.pos?.[0] ?? me.pos[0]);
    const pz = Number((await health()).roster?.[0]?.pos?.[2] ?? me.pos[2]);
    target = (await snap()).map((m) => ({ ...m, d: Math.hypot(m.x - px, m.z - pz) })).sort((a, b) => a.d - b.d)[0] ?? null;
    if (!target) await page.waitForTimeout(1000);
  }
  if (!target) { console.log('no living mob — abort'); process.exit(0); }
  console.log('target', JSON.stringify(target));

  // Stand 6 m on the +z side; yaw 0 looks toward -z.
  const standX = target.x, standZ = target.z + 6;
  await fetch(`${BASE}/tp?id=${me.id}&x=${standX.toFixed(2)}&z=${standZ.toFixed(2)}`);
  await page.waitForTimeout(1000);

  // Let the mob be on screen and fully drawn before the first shot.
  await page.evaluate(({ x, z }) => {
    const g = window.__laas.groundProbe?.(x, z)?.ground ?? 0;
    window.__laas.setPose?.({ p: [x, g, z], yaw: 0, pitch: 0.08 });
  }, { x: standX, z: standZ });
  await page.waitForTimeout(SETTLE);

  await page.evaluate(() => {
    const log = { frames: [], events: [], long: [], t0: performance.now() };
    window.__hitlog = log;
    const now = () => +(performance.now() - log.t0).toFixed(1);
    let last = performance.now();
    const loop = () => {
      const t = performance.now();
      log.frames.push({ t: +(t - log.t0).toFixed(1), dt: +(t - last).toFixed(1) });
      last = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) log.long.push({ t: +(e.startTime - log.t0).toFixed(1), dur: +e.duration.toFixed(1) });
      }).observe({ type: 'longtask', buffered: false });
    } catch { /* older build */ }
    const net = window.terrafront.net;
    const prevHit = net.onMobHit;
    net.onMobHit = (m) => { log.events.push({ t: now(), k: 'mobHit', id: m.id, hp: m.hp }); return prevHit?.(m); };
    const prevImpact = net.onImpact;
    net.onImpact = (m) => { log.events.push({ t: now(), k: 'impact', v: m.v ?? 0 }); return prevImpact?.(m); };
    const audio = window.terrafront.audio;
    const prevAudio = audio.impact.bind(audio);
    audio.impact = (x, y, z, s) => { log.events.push({ t: now(), k: 'sfx', s }); return prevAudio(x, y, z, s); };
  });

  const report = [];
  for (let r = 0; r < ROUNDS; r++) {
    const cur = (await snap()).find((m) => m.id === target.id);
    if (!cur || cur.hp <= 0) { console.log(`round ${r}: target gone`); break; }
    // Track the mob: a mover would otherwise walk out of the aim line.
    const meNow = (await health()).roster?.[0];
    const px = Number(meNow.pos[0]), py = Number(meNow.pos[1]), pz = Number(meNow.pos[2]);
    const dx = cur.x - px, dz = cur.z - pz;
    const dist = Math.hypot(dx, dz);
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2((py + 1.58) - (cur.y + 1.02), Math.max(dist, 1)) + PITCH_OFFSET;
    // Free camera at the eye, matching the input aim, so the mob stays on screen
    // and its draw cost is inside the measurement.
    await page.evaluate(({ px, py, pz, yaw, pitch }) => {
      window.__laas.setPose?.({ p: [px, py + 1.58, pz], yaw, pitch });
    }, { px, py, pz, yaw, pitch });
    await page.waitForTimeout(160);

    const tMark = await page.evaluate(() => +(performance.now() - window.__hitlog.t0).toFixed(1));
    await page.evaluate(({ yaw, pitch }) => {
      window.terrafront.net.sendInput({
        mx: 0, mz: 0, yaw, pitch, sprint: false, fire: false,
        shot: 1, reload: false, aiming: false, torch: false, muzzle: null,
      });
    }, { yaw, pitch });
    await page.waitForTimeout(GAP);
    const after = (await snap()).find((m) => m.id === target.id);
    report.push({ round: r, t: tMark, hp: after?.hp, dist: +dist.toFixed(2), pitch: +pitch.toFixed(3) });
    console.log(`round ${r} t=${tMark} dist=${dist.toFixed(2)} pitch=${pitch.toFixed(3)} hp=${after?.hp}`);
  }

  const out = await page.evaluate(() => window.__hitlog);
  const hits = out.events.filter((e) => e.k === 'mobHit');
  console.log(`hits=${hits.length} sfx=${out.events.filter((e) => e.k === 'sfx').length} frames=${out.frames.length}`);
  console.log(`longtasks>50ms: ${out.long.length}${out.long.length ? ' -> ' + out.long.map((l) => `${l.t}:${l.dur}`).join(' ') : ''}`);

  const dts = out.frames.map((f) => f.dt).sort((a, b) => a - b);
  const q = (p) => dts[Math.min(dts.length - 1, Math.floor(dts.length * p))] ?? 0;
  console.log(`frame dt p50=${q(0.5)} p95=${q(0.95)} p99=${q(0.99)} max=${dts[dts.length - 1]}`);
  console.log('spikes >40 ms:');
  for (const f of out.frames.filter((x) => x.dt > 40)) console.log(`  @${f.t} dt=${f.dt}`);

  // Attribute every spike to the nearest event within 250 ms.
  console.log('spike attribution:');
  for (const f of out.frames.filter((x) => x.dt > 40)) {
    const near = out.events.filter((e) => Math.abs(e.t - f.t) < 250).map((e) => `${e.k}${e.s ? ':' + e.s : ''}${e.v !== undefined ? ':' + e.v : ''}@${e.t}`);
    console.log(`  @${f.t} dt=${f.dt} <- ${near.length ? near.join(', ') : 'no hit event'}`);
  }
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close();
}
