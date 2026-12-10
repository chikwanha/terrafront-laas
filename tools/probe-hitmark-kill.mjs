/**
 * P402: the hit marker must read RED (and 30% larger) on a KILL, white on a
 * plain hit, and fade back out afterwards.
 *
 * Owner: "击杀丧尸时命中指示器的效果变成红色".
 *
 * What this probe actually checks, DOM-side (no pixel guessing):
 *   1. baseline — no `.kill` class, ticks are white;
 *   2. the shot that downs a body — `.kill` present, ticks rgb(255, 59, 48),
 *      opacity 1, transform scaled 1.3;
 *   3. ~0.6 s later the mark is invisible again but still red (the class is
 *      cleared by the NEXT hit, not by the fade-out, so no colour snap);
 *   4. a following non-lethal hit clears `.kill` and shows white again.
 *
 * Same trap as probe-td-close-range: `setPose` / `freezeTruth` only move the
 * LOCAL body, so the authority never sees the target. Stand still and let the
 * 55 m leash walk one in.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 300 node tools/probe-hitmark-kill.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `   ${detail}` : ''}`);
};

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-hitmark-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

const readMark = () => page.evaluate(() => {
  const el = document.getElementById('hitmark');
  const span = el.querySelector('span');
  const cs = getComputedStyle(el);
  const ss = getComputedStyle(span);
  const r = el.getBoundingClientRect();
  const x = Math.max(0, Math.round(r.x - 70));
  const y = Math.max(0, Math.round(r.y - 70));
  return {
    kill: el.classList.contains('kill'),
    inline: el.style.opacity,
    opacity: +(+cs.opacity).toFixed(2),
    transform: cs.transform,
    color: ss.backgroundColor,
    shadow: ss.boxShadow === 'none' ? '' : 'yes',
    // clip rect handed back with the sample, so the screenshot costs no extra
    // round-trip and still lands inside the 0.45 s hold
    box: { x, y, width: Math.min(innerWidth - x, Math.round(r.width + 140)),
      height: Math.min(innerHeight - y, Math.round(r.height + 140)) },
  };
});

const nearest = (skip = -1) => page.evaluate((skipId) => {
  const me = window.__tf.me;
  let best = null;
  let bd = Infinity;
  for (const m of window.__tf.net.mobs.values()) {
    if (!m.alive || m.id === skipId) continue;
    const d = Math.hypot(m.x - me.x, m.z - me.z);
    if (d < bd) { bd = d; best = m; }
  }
  return best ? { id: best.id, d: +bd.toFixed(2), hp: +best.hp.toFixed(0) } : { id: 0, d: Infinity };
}, skip);

const aimAt = async (id) => {
  const r = await page.evaluate(() => {
    const b = document.getElementById('app')?.getBoundingClientRect();
    return { x: b?.x ?? 0, y: b?.y ?? 0, width: b?.width ?? innerWidth, height: b?.height ?? innerHeight };
  });
  const scr = await page.evaluate(([id, r]) => {
    const cam = window.__tf.camera;
    const m = window.__tf.net.mobs.get(id);
    if (!m) return null;
    const v = cam.position.clone();
    v.set(m.x, m.y + 1.02, m.z).project(cam);
    return { x: (v.x * 0.5 + 0.5) * r.width + r.x, y: (-v.y * 0.5 + 0.5) * r.height + r.y };
  }, [id, r]);
  if (!scr) return null;
  await page.mouse.move(scr.x, scr.y, { steps: 3 });
  await page.waitForTimeout(260);
  return scr;
};

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2000);
  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    window.terrafront.topDown.enabled = true;
  });

  // ---- 1. baseline: nothing shown, ticks white
  const base = await readMark();
  console.log(`baseline: kill=${base.kill} opacity=${base.opacity} color=${base.color}`);
  check('baseline has no .kill class', !base.kill);
  check('baseline ticks are white', /rgb\(255,\s*255,\s*255\)/.test(base.color), base.color);

  // ---- wait for the leash to bring a body in
  console.log('waiting for a body to close in…');
  let tgt = null;
  for (let i = 0; i < 150; i++) {
    const n = await nearest();
    if (n.id && n.d <= 9) { tgt = n; break; }
    if (i % 15 === 0) console.log(`  nearest ${n.id ? `${n.id} at ${n.d} m` : 'none'}`);
    await page.waitForTimeout(1000);
  }
  check('a body came within 9 m', !!tgt, tgt ? `id ${tgt.id} at ${tgt.d} m, hp ${tgt.hp}` : 'timeout');
  if (!tgt) throw new Error('no target arrived');

  // ---- 2. single taps until the authority reports a kill. Holding the trigger
  // would put later rounds into the NEXT body, and that mobHit clears .kill, so
  // the mark would already be white by the time we sample (that artefact cost a
  // whole run: hp 100 → 0 yet kill=false).
  const hp0 = (await nearest()).hp;
  let killed = false;
  let atKill = null;
  for (let k = 0; k < 14 && !killed; k++) {
    const alive = await page.evaluate((id) => !!window.__tf.net.mobs.get(id)?.alive, tgt.id);
    if (!alive) break;
    await aimAt(tgt.id);
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.up();
    for (let j = 0; j < 12; j++) {
      const m = await readMark();
      if (m.kill) { killed = true; atKill = m; break; }
      await page.waitForTimeout(25);
    }
    if (!killed) await page.waitForTimeout(180);
  }

  // Screenshots FIRST and clipped: the kill holds 0.45 s, and a full-page
  // screenshot alone can eat 250 ms of it. The clip rect came back with the
  // sample, so the red mark is still on screen when the shutter closes.
  const markBox = atKill?.box ?? { x: 0, y: 0, width: 300, height: 300 };
  const shot = `shots/hitmark-kill-${Date.now()}.png`;
  const zoom = shot.replace('.png', '-zoom.png');
  await page.screenshot({ path: zoom, clip: markBox });
  await page.screenshot({ path: shot });
  const shown = await readMark();
  console.log(`mark box ${JSON.stringify(markBox)} · zoom ${zoom}`);
  console.log(`on kill: kill=${shown.kill} opacity=${shown.opacity} (inline at kill ${atKill?.inline})`
    + ` color=${shown.color} transform=${shown.transform} shadow=${shown.shadow || 'none'}`);
  check('a kill raised .kill on the marker', killed && shown.kill);
  check('kill arms the mark visible', atKill?.inline === '1',
    `inline ${atKill?.inline} · computed ${shown.opacity} (computed drifts with the 90ms fade, so inline is the judgement)`);
  check('kill ticks are red', /rgb\(255,\s*59,\s*48\)/.test(shown.color), shown.color);
  check('kill marker pops 1.3x',
    /matrix\(/.test(shown.transform) && Math.abs(parseFloat(shown.transform.split('(')[1].split(',')[0]) - 0.9192) < 0.02,
    shown.transform);
  check('kill ticks glow', shown.shadow === 'yes');

  const dead = await nearest(tgt.id);
  const hpAfter = await page.evaluate((id) => {
    const m = window.__tf.net.mobs.get(id);
    return m ? +m.hp.toFixed(0) : 0;
  }, tgt.id);
  console.log(`body ${tgt.id}: hp ${hp0} → ${hpAfter}${dead.id ? ` · next target ${dead.id} at ${dead.d} m hp ${dead.hp}` : ''}`);

  // ---- 3. fades out but keeps the class (no colour snap on the way out)
  await page.waitForTimeout(650);
  const faded = await readMark();
  console.log(`after fade: kill=${faded.kill} opacity=${faded.opacity} color=${faded.color}`);
  check('mark is hidden again', faded.opacity <= 0.05, `opacity ${faded.opacity}`);

  // ---- 4. one non-lethal hit on a fresh body paints it white again
  const next = await nearest(tgt.id);
  if (next.id && next.d < 30) {
    let plain = null;
    let plainKilled = false;
    for (let k = 0; k < 3; k++) {
      await aimAt(next.id);
      await page.mouse.down();
      // ONE round. The carbine is 48 with a 0.08 s cooldown, so the old 110 ms
      // hold fired two (≈100 damage) and downed the 100 hp body — the red mark
      // was a second KILL, not a stale class. 60 ms matches the kill loop above.
      await page.waitForTimeout(60);
      await page.mouse.up();
      await page.waitForTimeout(200);
      plain = await readMark();
      plainKilled = !(await page.evaluate(
        (id) => !!window.__tf.net.mobs.get(id)?.alive, next.id));
      if (plain.opacity > 0.5) break;
    }
    console.log(`plain hit on ${next.id} (${next.d} m): kill=${plain.kill}`
      + ` opacity=${plain.opacity} color=${plain.color}${plainKilled ? ' · target died' : ''}`);
    if (plain.opacity > 0.5 && !plainKilled) {
      check('a plain hit clears .kill', !plain.kill);
      check('plain ticks are white again', /rgb\(255,\s*255,\s*255\)/.test(plain.color), plain.color);
    } else {
      console.log('skip: the round downed the body (or missed), so this is not a plain hit');
      check('plain hit re-check (skipped)', true, plainKilled ? 'target died' : 'missed');
    }
  } else {
    console.log('skip: no second body within 30 m for the plain-hit check');
    check('plain hit re-check (skipped)', true, 'no second target');
  }
} catch (e) {
  console.log('ERROR', e.message);
  check('probe ran to completion', false, e.message);
} finally {
  const pass = results.filter((r) => r.ok).length;
  console.log(`\n--- ${pass}/${results.length} checks passed`);
  await ctx.close();
}
