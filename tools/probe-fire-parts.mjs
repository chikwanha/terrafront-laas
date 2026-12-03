/**
 * P302: split the firing frame cost into its parts, without a magazine limit.
 *
 * Sustained fire lasts one magazine (~3 s), so interleaved A/B on the real
 * trigger is unreliable. Instead each part is exercised directly at a fixed
 * 10 Hz for a short window, and A/B windows are interleaved in one session:
 *
 *   fx    - tracers.impact() (16 dust cards + spark) 10/s, nothing else
 *   audio - audio.localShot() 10/s, no visuals
 *   anim  - meAvatar.triggerFire() 10/s, no FX, no audio
 *
 * Each number is the median per-pair frame-time delta against an idle window.
 * If fx+audio+anim adds up to the real firing delta, the projectile math and
 * the netcode are not the cost.
 *
 * Usage: node tools/probe-fire-parts.mjs [label]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const LABEL = process.argv[2] ?? 'run';
const WIN = Number(process.env.WIN ?? 1200);
const PAIRS = Number(process.env.PAIRS ?? 4);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-fireparts-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2500);

  await page.evaluate(async () => {
    document.getElementById('hud')?.style.setProperty('display', 'none');
    window.__laas.onTimePacket = () => {};
    window.terrafront?.freezeTruth?.(true);
    const d = window.__laasDbg.dayNight;
    d.speed = 0;
    d.dayOfYear = 207;
    await window.__laas.setTimeOfDay(12);
    await window.__laas.settle?.(60);
    window.__laas.setPose?.({ p: [0, 260, 0], yaw: 0, pitch: 0 });
    await window.__laas.settle?.(40);

    window.__ft = [];
    window.__ftOn = false;
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      if (window.__ftOn) window.__ft.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    // one Vector3 class to reuse
    window.__V3 = window.__laasDbg.engine.camera.position.constructor;

    // driver: call fn at HZ for the window
    window.__drive = (kind, hz, on) => {
      if (window.__timer) { clearInterval(window.__timer); window.__timer = null; }
      if (!on) return;
      const period = 1000 / hz;
      const tr = window.terrafront.tracers;
      const me = window.terrafront.meAvatar;
      const audio = window.terrafront.audio;
      let i = 0;
      window.__timer = setInterval(() => {
        i++;
        const p = new window.__V3(
          Math.sin(i * 0.7) * 6, 259.2, -12 - (i % 5) * 2,
        );
        if (kind === 'fx') tr.impact(p, false, 0);
        else if (kind === 'audio') audio.localShot('carbine');
        else if (kind === 'anim') me.triggerFire(0.086);
        else if (kind === 'flash') me.muzzleFx?.fire?.();
        else if (kind === 'tracer') {
          // straight ahead, slightly down: 10 rounds/s, same speed as carbine
          const dir = new window.__V3(0, -0.05, -1).normalize();
          tr.launch(p, dir, 780, 0, true);
        }
      }, period);
    };
  });

  const sample = async (ms) => {
    await page.evaluate(() => { window.__ft.length = 0; window.__ftOn = true; });
    await page.waitForTimeout(ms);
    return page.evaluate(() => {
      window.__ftOn = false;
      const a = window.__ft.slice(2).sort((x, y) => x - y);
      const n = a.length;
      const sum = a.reduce((s, v) => s + v, 0);
      return {
        n, mean: n ? sum / n : 0,
        p95: n ? a[Math.min(n - 1, Math.floor(n * 0.95))] : 0,
      };
    });
  };

  const runPart = async (kind, hz = 10) => {
    const A = [], B = [];
    for (let i = 0; i < PAIRS; i++) {
      await page.evaluate(() => window.__drive('none', 10, false));
      await page.waitForTimeout(200);
      A.push(await sample(WIN));
      await page.evaluate(({ kind, hz }) => window.__drive(kind, hz, true), { kind, hz });
      await page.waitForTimeout(200);
      B.push(await sample(WIN));
    }
    await page.evaluate(() => window.__drive('none', 10, false));
    const dm = B.map((b, i) => b.mean - A[i].mean);
    const base = median(A.map((a) => a.mean));
    const load = median(B.map((b) => b.mean));
    console.log(`${kind.padEnd(6)} @${hz}Hz  idle ${base.toFixed(1)} ms -> ${load.toFixed(1)} ms   delta median ${(median(dm) > 0 ? '+' : '') + median(dm).toFixed(1)} ms  (per pair ${dm.map((v) => (v > 0 ? '+' : '') + v.toFixed(1)).join(' ')} )`);
    return median(dm);
  };

  console.log(`\n[${LABEL}] per-part cost, ${PAIRS} interleaved pairs of ${WIN} ms`);
  const flash = await runPart('flash');
  const tracer = await runPart('tracer');
  const fx = await runPart('fx');
  const audio = await runPart('audio');
  const anim = await runPart('anim');
  console.log(`\nsum flash+tracer+fx+audio+anim = ${(flash + tracer + fx + audio + anim).toFixed(1)} ms`);
} finally {
  await ctx.close();
}
