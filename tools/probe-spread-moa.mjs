/**
 * P330 — the F1 panel's per-weapon spread MOA rows (基准 / 后坐 / 上限 / 弹丸锥).
 *
 *   node tools/probe-spread-moa.mjs
 *
 * What can go wrong, so what is checked:
 *   A. the rows do not exist or do not show the code ladder — the panel would
 *      look right while the guns still fire the old numbers;
 *   B. the slider changes the DRAWN circle only — `dispersion()` runs on both
 *      ends, so the authority has to see the same value (`/health.spreadMoa`);
 *   C. the ceiling does not actually clamp (the `max` row would be decoration);
 *   D. reset leaves one end tuned — the reticle would lie again after a reset.
 *
 * The client number is read from `__tf.xhair.disp` (the same budget the panel
 * prints); the authority number from `/health.spreadMoa`, added in P330 for
 * exactly this comparison.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const TOL = 0.15; // MOA; float32 in the projection + toFixed in the echo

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

  // Idempotent start: a previous run (or the owner's own tuning) may have left
  // overrides on the authority, and this probe asserts against the CODE ladder.
  await page.evaluate(() => document.querySelector('#qa-panel [data-act="moa-reset"]')?.click());
  await page.waitForTimeout(700);

  // ------------------------------------------------------------------ A: rows
  console.log('\nA. rows exist and show the code ladder');
  const keys = ['carbine', 'rifle', 'smg', 'shotgun'].flatMap((w) => [
    `moa.${w}.base`, `moa.${w}.recoil`, `moa.${w}.max`,
    ...(w === 'shotgun' ? [`moa.${w}.cone`] : []),
  ]);
  const shown = {};
  for (const k of keys) shown[k] = await dr(k);
  const missing = keys.filter((k) => shown[k] === null);
  check(missing.length === 0, `all ${keys.length} rows rendered`, missing.join(', '));
  const s0 = await health();
  for (const w of ['carbine', 'rifle', 'smg', 'shotgun']) {
    check(nearRow(shown[`moa.${w}.base`], s0[w].base, 0.1), `${w} base matches the authority`, `${shown[`moa.${w}.base`]} vs ${s0[w].base}`);
    check(nearRow(shown[`moa.${w}.recoil`], s0[w].recoil, 0.1), `${w} recoil matches the authority`, `${shown[`moa.${w}.recoil`]} vs ${s0[w].recoil}`);
    check(shown[`moa.${w}.max`] === 0, `${w} ceiling defaults to 0 (不限)`, String(shown[`moa.${w}.max`]));
  }
  check(nearRow(shown['moa.shotgun.cone'], s0.shotgun.cone, 0.5), 'shotgun pellet cone row matches', `${shown['moa.shotgun.cone']} vs ${s0.shotgun.cone}`);
  console.log('   ' + (await moaLine()).split('\n').join('\n   '));

  // -------------------------------------------------------------- B: base row
  console.log('\nB. 基准 row moves the cone AND the authority');
  const base0 = (await disp()).mech;
  await set('moa.carbine.base', 10);
  const d1 = await disp();
  const s1 = await health();
  check(near(d1.mech, 10, 0.2), 'client cone: mech = the slider value', `${base0} -> ${d1.mech}`);
  check(near(s1.carbine.base, 10), 'authority firmware: carbine base = 10', String(s1.carbine.base));
  check(near(s1.rifle.base, s0.rifle.base), 'other guns untouched', `rifle ${s1.rifle.base}`);

  // ------------------------------------------------------------ C: ceiling
  console.log('\nC. 上限 row clamps the cone (base 30, well past either ceiling)');
  await set('moa.carbine.base', 30);
  await set('moa.carbine.max', 60); // ceiling above the natural cone first
  const free = await disp();
  await set('moa.carbine.max', 15); // then well below it
  const clamped = await disp();
  const s2 = await health();
  check(free.total > 29, 'ceiling 60 does not bite a 30 MOA base', `total ${free.total.toFixed(1)}`);
  check(clamped.total <= 15.05, 'ceiling 15 clamps the total', `total ${clamped.total.toFixed(1)}`);
  check(clamped.cappedMoa > 0, 'the clamp is reported to the panel', `cappedMoa ${clamped.cappedMoa}`);
  check(near(s2.carbine.max, 15), 'authority ceiling = 15', String(s2.carbine.max));
  // The two rows share one range on purpose (owner: same ceiling for 每发后坐),
  // so the top of the recoil slider must actually be reachable.
  await set('moa.carbine.recoil', 300);
  const sTop = await health();
  check(near(sTop.carbine.recoil, 300), 'recoil row reaches 300 MOA', String(sTop.carbine.recoil));
  check((await dr('moa.carbine.recoil')) === 300, 'recoil thumb sits at 300', String(await dr('moa.carbine.recoil')));
  const stat = await budget();
  console.log('   budget: ' + stat.split('\n').find((l) => l.startsWith('cone')));

  // -------------------------------------------------------------- D: reset
  console.log('\nD. reset returns BOTH ends to the code ladder');
  await page.evaluate(() => {
    document.querySelector('#qa-panel [data-act="moa-reset"]').click();
  });
  await page.waitForTimeout(500);
  const d3 = await disp();
  const s3 = await health();
  check(near(s3.carbine.base, s0.carbine.base), 'authority base restored', `${s3.carbine.base} vs ${s0.carbine.base}`);
  check(near(s3.carbine.recoil, s0.carbine.recoil), 'authority recoil restored', `${s3.carbine.recoil} vs ${s0.carbine.recoil}`);
  check(s3.carbine.max === 0, 'authority ceiling back to 不限', String(s3.carbine.max));
  check(near(d3.mech, s0.carbine.base, 0.2), 'client mech restored', String(d3.mech));
  const thumb = await dr('moa.carbine.base');
  check(nearRow(thumb, s0.carbine.base, 0.1), 'row thumb back on the default', String(thumb));

  console.log('\nE. console');
  const fatal = errors.filter((e) => !/WebGL|GPU stall|deprecated|fallback|WebGPU/i.test(e));
  check(fatal.length === 0, 'no page errors', fatal.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
