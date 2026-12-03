/**
 * Sunset cloud audit. Loads the scene twice — with clouds, then with
 * `?ablate=clouds` — at the exact same pose and hours, so differencing the two
 * frames tells us (a) which pixels are cloud and (b) what colour the cloud is
 * against the sky it covers. That is the only way to answer "is the cloud base
 * still grey at sunset" without eyeballing a JPEG.
 *
 *   node tools/probe-cloud-sunset.mjs [stamp] [--anti]
 *
 * Output: shots/cloudsun_<stamp>[_anti]_h<H>_el<E>.png (with clouds) plus
 *         shots/cloudsun_<stamp>[_anti]_h<H>_el<E>_nocloud.png (reference).
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';
const ANTI = process.argv.includes('--anti');
const HOURS = (process.env.HOURS ?? '18.15,18.45,18.70').split(',').map(Number);
// sun azimuth is +X-ish at this latitude/date; the measured warm side sits at
// yaw 1.5 rad, the earth's shadow sits 180 deg from it.
const YAW = (Number(process.env.YAW ?? (ANTI ? 1.5 + Math.PI : 1.5)) );
const PITCH = Number(process.env.PITCH ?? 0.30);

const profile = `${process.env.TEMP ?? 'C:/Windows/Temp'}/tf-twilight-profile`;
const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = context.pages()[0] ?? await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(180000);

async function boot(query) {
  await page.goto(`${BASE}/?probe=1&cov=${process.env.COV ?? 0.72}${query}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await page.waitForFunction(
    () => window.__laas && (window.__laas.ready || window.__laas.error != null),
    undefined, { timeout: 240000, polling: 300 },
  );
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.evaluate(async ({ yaw, pitch, P }) => {
    window.__laas.onTimePacket = () => {};
    window.terrafront?.freezeTruth?.(true);
    // 700 m: above the tallest ridge (the 140 m pose used for the sky-only
    // probe sits INSIDE the hillside at this azimuth and every frame comes back
    // as a brown blur).
    window.__laas.setPose?.({ p: P, yaw, pitch });
    // The deck drifts at 22 m/s from load, so two sessions put completely
    // different clouds overhead — an A/B that compares lighting ends up
    // comparing cloud layout. Zeroing the accumulator freezes the field at its
    // (deterministic) bake phase, which makes cloud probes reproducible.
    const c = window.__laasDbg?.clouds;
    if (c) { c.timeAcc = 0; c.lastBakeT = -1e9; }
    await window.__laas.settle?.(30);
  }, { yaw: YAW, pitch: PITCH, P: [0, Number(process.env.PY ?? 700), Number(process.env.PZ ?? 900)] });
}

async function shoot(tag, h) {
  const m = await page.evaluate(async (hours) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = 207;
    await window.__laas.setTimeOfDay(hours);
    await window.__laas.settle?.(60);
    const s = dbg.sunSky;
    return { el: +s.elevationDeg.toFixed(2), sky: +s.skyLevel.toFixed(3) };
  }, h);
  const base = `shots/cloudsun_${stamp}${ANTI ? '_anti' : ''}_h${h.toFixed(2)}_el${m.el}`;
  await page.screenshot({ path: `${base}${tag}.png` });
  console.log(`${base}${tag}.png  el=${m.el}  sky=${m.sky}`);
}

await boot('');
for (const h of HOURS) await shoot('', h);

await boot('&ablate=clouds');
for (const h of HOURS) await shoot('_nocloud', h);

console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
await context.close();
