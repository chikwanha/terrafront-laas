/**
 * P332 — the F1 panel's per-weapon spread group (基准 / 最大 / N95 / 恢复 / 重置 /
 * 弹丸锥) and the doc's saturation curve behind it.
 *
 *   node tools/probe-spread-moa.mjs
 *
 * What can go wrong, so what is checked:
 *   A. the dropdown does not group the rows, or a row is missing / disagrees with
 *      the authority — the panel would look right while the guns fire other
 *      numbers;
 *   B. a slider moves the DRAWN circle only — `dispersion()` runs on both ends,
 *      so `/health.spreadMoa` has to see it;
 *   C. the curve is not the doc's S(n) = Base + (Max−Base)(1−e^(−3n/N95)) — N95
 *      would be decoration;
 *   D. `max` does not clamp a stance-widened cone (base 30 + hold > max);
 *   E. reset leaves one end tuned — the reticle would lie again after a reset;
 *   F. the FIRST round of a burst still eats one round of bloom (P331) — the
 *      whole point of the rework is that it does not.
 *
 * Client numbers come from `__tf.xhair` (the budget the panel prints); authority
 * numbers from `/health.spreadMoa`, which echoes the six parameters plus S(1)
 * and S(8) so this probe never has to trust its own copy of the formula.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TOL = 0.15; // MOA; float32 in the projection + toFixed in the echo
const GUNS = ['carbine', 'rifle', 'smg', 'shotgun'];

let failures = 0;
const check = (ok, label, detail) => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
};
const health = () => fetch(`${BASE}/health`).then((r) => r.json()).then((d) => d.spreadMoa);
const near = (a, b, tol = TOL) => Math.abs(a - b) <= tol;
/** A range input can only DISPLAY multiples of its step, so a 2.51 default reads
 *  as 2.5 while the model keeps 2.51. Compare at the row's own resolution. */
const nearRow = (a, b, step) => Math.abs(a - b) <= step / 2 + 0.02;
const curve = (base, max, n95, n) => (n <= 0 ? base
  : Math.min(max, base + (max - base) * (1 - Math.exp(-3 * n / Math.max(0.5, n95)))));

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)));

  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(2500);

  // Open F1 the way the game does (keydown on window, code === 'F1').
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F1', bubbles: true }));
  });
  await page.waitForTimeout(400);

  const dr = async (key) => page.evaluate((k) => {
    const el = document.querySelector(`#qa-panel input[data-key="${k}"]`);
    return el ? Number(el.value) : null;
  }, key);
  const set = async (key, v) => {
    await page.evaluate(({ k, val }) => {
      const el = document.querySelector(`#qa-panel input[data-key="${k}"]`);
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { k: key, val: v });
    await page.waitForTimeout(350);
  };
  const disp = () => page.evaluate(() => window.__tf?.xhair?.disp ?? null);
  const moaLine = () => page.evaluate(() => document.getElementById('qa-moa')?.textContent ?? '');
  const budget = () => page.evaluate(() => document.querySelector('#qa-stat')?.textContent ?? '');
  const visibleBlocks = () => page.evaluate(() => Array.from(
    document.querySelectorAll('#qa-panel [data-moa-block]'),
  ).filter((el) => el.style.display !== 'none').map((el) => el.dataset.moaBlock));

  // Idempotent start: a previous run (or the owner's own tuning) may have left
  // overrides on the authority, and this probe asserts against the CODE ladder.
  await page.evaluate(() => document.querySelector('#qa-panel [data-act="moa-reset"]')?.click());
  await page.waitForTimeout(700);

  // ------------------------------------------------------- A: rows + dropdown
  console.log('\nA. dropdown groups the rows, one block at a time');
  const shownSel = await page.evaluate(() => document.getElementById('qa-moa-sel')?.value ?? null);
  const blocks = await visibleBlocks();
  check(shownSel === 'carbine', 'dropdown defaults to the first gun', String(shownSel));
  check(blocks.length === 1 && blocks[0] === 'carbine', 'exactly one block is visible', blocks.join(','));
  for (const w of GUNS) {
    await page.selectOption('#qa-moa-sel', w);
    await page.waitForTimeout(150);
    const vis = await visibleBlocks();
    const keys = [`moa.${w}.base`, `moa.${w}.max`, `moa.${w}.n95`,
      `moa.${w}.delay`, `moa.${w}.rate`, `moa.${w}.reset`];
    const present = [];
    for (const k of keys) present.push((await dr(k)) !== null);
    check(vis.length === 1 && vis[0] === w && present.every(Boolean),
      `${w}: 6 rows rendered, block alone`, `visible ${vis.join(',')} rows ${present.filter(Boolean).length}/6`);
  }
  await page.selectOption('#qa-moa-sel', 'shotgun');
  check((await dr('moa.shotgun.cone')) !== null, 'shotgun has its pellet-cone row');

  console.log('\nA2. rows agree with the authority');
  const s0 = await health();
  for (const w of GUNS) {
    await page.selectOption('#qa-moa-sel', w);
    check(nearRow(await dr(`moa.${w}.base`), s0[w].base, 0.1), `${w} base`, `${await dr(`moa.${w}.base`)} vs ${s0[w].base}`);
    check(nearRow(await dr(`moa.${w}.max`), s0[w].max, 1), `${w} max`, `${await dr(`moa.${w}.max`)} vs ${s0[w].max}`);
    check(nearRow(await dr(`moa.${w}.n95`), s0[w].n95, 0.5), `${w} N95`, `${await dr(`moa.${w}.n95`)} vs ${s0[w].n95}`);
    check(nearRow(await dr(`moa.${w}.delay`), s0[w].delay, 0.01), `${w} recovery delay`, String(s0[w].delay));
    check(nearRow(await dr(`moa.${w}.rate`), s0[w].rate, 5), `${w} recovery rate`, String(s0[w].rate));
    check(nearRow(await dr(`moa.${w}.reset`), s0[w].reset, 0.01), `${w} reset window`, String(s0[w].reset));
  }
  check(nearRow(await dr('moa.shotgun.cone'), s0.shotgun.cone, 0.5), 'shotgun cone', String(s0.shotgun.cone));
  console.log('   ' + (await moaLine()).split('\n').join('\n   '));

  // ------------------------------------------------------------ B: base row
  console.log('\nB. 基准 row moves the cone AND the authority');
  await page.selectOption('#qa-moa-sel', 'carbine');
  await set('moa.carbine.base', 10);
  const d1 = await disp();
  const s1 = await health();
  check(near(d1.mech, 10, 0.2), 'client cone: mech = the slider value', `${d1.mech}`);
  check(near(d1.curve, 10, 0.3), 'idle curve sits on the new base', `${d1.curve}`);
  check(near(s1.carbine.base, 10), 'authority base = 10', String(s1.carbine.base));
  check(near(s1.rifle.base, s0.rifle.base), 'other guns untouched', `rifle ${s1.rifle.base}`);

  // -------------------------------------------------------- C: curve shape
  console.log('\nC. the doc curve S(n) is what the authority echoes');
  await set('moa.carbine.base', 2.5);
  await set('moa.carbine.max', 120);
  await set('moa.carbine.n95', 8);
  const sC = await health();
  check(near(sC.carbine.s1, curve(2.5, 120, 8, 1), 0.05), 'S(1) = 39.25 MOA (doc §7)', String(sC.carbine.s1));
  check(near(sC.carbine.s8, curve(2.5, 120, 8, 8), 0.05), 'S(8) = 114.15 MOA (doc §7)', String(sC.carbine.s8));
  check(near(sC.rifle.s5, 209.12, 0.2), 'MK14 S(5) = 209.12 MOA (doc §7)', String(sC.rifle.s5));
  await set('moa.carbine.n95', 24);
  const sSlow = await health();
  check(sSlow.carbine.s8 < sC.carbine.s8 - 20, 'N95 24 slows the climb', `${sC.carbine.s8} -> ${sSlow.carbine.s8}`);
  check((await dr('moa.carbine.n95')) === 24, 'N95 thumb sits at 24', String(await dr('moa.carbine.n95')));
  await set('moa.carbine.n95', 8);

  // ------------------------------------------------------------- D: ceiling
  console.log('\nD. 最大 row is both the asymptote and the hard clamp');
  await set('moa.carbine.base', 30);
  await set('moa.carbine.max', 60);
  const free = await disp();
  await set('moa.carbine.max', 15);
  const clamped = await disp();
  const s2 = await health();
  check(free.total > 29, 'max 60 does not bite a 30 MOA base', `total ${free.total.toFixed(1)}`);
  check(clamped.total <= 15.05, 'max 15 clamps the stance-widened cone', `total ${clamped.total.toFixed(1)}`);
  check(clamped.cappedMoa > 0, 'the clamp is reported to the panel', `cappedMoa ${clamped.cappedMoa}`);
  check(near(s2.carbine.max, 15), 'authority max = 15', String(s2.carbine.max));
  const stat = await budget();
  console.log('   budget: ' + stat.split('\n').find((l) => l.startsWith('cone')));

  // -------------------------------------------------------------- E: reset
  console.log('\nE. reset returns BOTH ends to the code ladder');
  await page.evaluate(() => {
    document.querySelector('#qa-panel [data-act="moa-reset"]').click();
  });
  await page.waitForTimeout(500);
  const d3 = await disp();
  const s3 = await health();
  check(near(s3.carbine.base, s0.carbine.base), 'authority base restored', `${s3.carbine.base} vs ${s0.carbine.base}`);
  check(near(s3.carbine.max, s0.carbine.max), 'authority max restored', `${s3.carbine.max} vs ${s0.carbine.max}`);
  check(near(s3.carbine.n95, s0.carbine.n95), 'authority N95 restored', `${s3.carbine.n95} vs ${s0.carbine.n95}`);
  check(near(d3.mech, s0.carbine.base, 0.2), 'client mech restored', String(d3.mech));
  const thumb = await dr('moa.carbine.base');
  check(nearRow(thumb, s0.carbine.base, 0.1), 'row thumb back on the default', String(thumb));

  // ---------------------------------------------------- F: the P331 promise
  // Close the panel so the trigger is reachable, fake pointer lock (mouse.down
  // never reaches the canvas without it) and let the burst clock settle.
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F1', bubbles: true }));
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  await page.waitForTimeout(2200);
  console.log('\nF. the first round of a burst is pure base spread (P331)');
  const idle = await page.evaluate(() => ({
    curve: window.__tf.xhair.disp.curve,
    total: window.__tf.xhair.disp.total,
    mech: window.__tf.xhair.disp.mech,
    shots: window.__tf.me.spread.shots,
    n: window.__tf.xhair.fireLog.length,
  }));
  check(idle.shots === 0, 'burst clock is idle before the test', `shots ${idle.shots}`);
  check(near(idle.curve, s0.carbine.base, 0.3), 'idle curve = base', `${idle.curve}`);
  await page.evaluate(() => {
    document.querySelector('canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  });
  // The trigger is a HOLD: `fireRaiseReady` needs ~70 ms of stance before a
  // round is allowed out, and a 60 ms tap lands inside that window.
  await page.waitForTimeout(160);
  await page.evaluate(() => {
    document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
  });
  await page.waitForTimeout(700);
  // FIRST entry of the log, not the last: a 160 ms hold can cross the 0.08 s
  // cadence and fire a second round, and the promise under test is about #1.
  const shot = await page.evaluate(() => {
    const l = window.__tf.xhair.fireLog;
    return l.length ? { ...l[0] } : null;
  });
  check(Boolean(shot), 'a round was recorded', shot ? `spreadMoa ${shot.spreadMoa?.toFixed(2)}` : 'none');
  if (shot) {
    check(near(shot.spreadMoa ?? -1, s0.carbine.base, 0.5),
      'first round used Base, not Base + one bloom', `${shot.spreadMoa?.toFixed(2)} vs base ${s0.carbine.base}`);
    check(shot.burst === 0, 'burst counter was 0 at the trigger pull', String(shot.burst));
  }

  console.log('\nG. console');
  const fatal = errors.filter((e) => !/WebGL|GPU stall|deprecated|fallback|WebGPU/i.test(e));
  check(fatal.length === 0, 'no page errors', fatal.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
