/**
 * P417: empty-mag auto reload (owner: "武器弹量到0的时候好像不会自动换弹").
 *
 * The claim under test is narrow and it is the one that was broken: EMPTY THE MAG
 * AND LET GO OF THE TRIGGER. Before this the authority only reloaded when
 *   • another shot report arrived while ammo was 0, or
 *   • the client held `fire` with `magServer <= 0`,
 * so releasing the trigger on the last round left the gun dead until the player
 * pressed R. The client's own predicted latch was cancelled by the next `ammo`
 * packet (rl:0), so the HUD showed a full-empty gun and nothing happened.
 *
 * Sequence, twice (a second cycle proves the loop, not a one-off):
 *   1. hold LMB until `#ammo-mag` reads 0, then RELEASE;
 *   2. the reload bar must appear within 1 s without any key press;
 *   3. the magazine must come back full and the reserve must be 30 lighter;
 *   4. firing again must work (the gun is not stuck in a reload state).
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-auto-reload.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-autoreload-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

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
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2500);
  // Park the body so the swarm cannot interrupt the magazine with a claw.
  await page.evaluate(() => window.terrafront.freezeTruth?.(true));
  await page.waitForTimeout(400);

  const hud = () => page.evaluate(() => {
    const t = (id) => document.getElementById(id)?.textContent ?? '';
    return {
      mag: parseInt(t('ammo-mag'), 10),
      res: parseInt(t('ammo-res'), 10),
      bar: getComputedStyle(document.getElementById('reload-bar')).display,
      weapon: t('ammo-name'),
      alive: window.__tf.xhair !== undefined,
    };
  });
  const waitFor = async (fn, ms, step = 100) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await fn()) return Date.now() - t0;
      await page.waitForTimeout(step);
    }
    return -1;
  };

  const box = await page.evaluate(() => {
    const el = document.querySelector('canvas:not(#minimap)');
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) };
  });
  const CX = box.x + box.w * 0.45;
  const CY = box.y + box.h * 0.55;

  const start = await hud();
  console.log(`      weapon ${start.weapon} · mag ${start.mag} · reserve ${start.res}`);
  check('starts with a full magazine', start.mag > 0 && start.res > start.mag, `mag ${start.mag} / reserve ${start.res}`);

  for (let cycle = 1; cycle <= 2; cycle++) {
    const before = await hud();
    await page.mouse.move(CX + cycle, CY);
    await page.mouse.down();
    // Empty the magazine. Cooldown 0.08 s on the carbine, so 30 rounds is ~2.4 s;
    // the timeout is generous because the first shot waits for the aim gates.
    const emptied = await waitFor(async () => (await hud()).mag === 0, 12000, 120);
    await page.mouse.up();
    if (emptied < 0) {
      check(`cycle ${cycle}: the magazine emptied`, false, `mag stuck at ${(await hud()).mag}`);
      continue;
    }
    check(`cycle ${cycle}: the magazine emptied`, true, `${emptied} ms of fire · reserve ${before.res}`);

    // THE BUG: trigger released, no key pressed. The authority must start the
    // reload on its own and the HUD must say so.
    const barMs = await waitFor(async () => (await hud()).bar === 'block', 1200, 60);
    check(`cycle ${cycle}: reload starts with the trigger released`, barMs >= 0,
      barMs >= 0 ? `reload bar up after ${barMs} ms` : 'no reload bar within 1.2 s');

    const fullMs = await waitFor(async () => (await hud()).mag === start.mag, 5000, 100);
    const after = await hud();
    // The magazine is EMPTY when the reload starts (that is the whole point), so
    // the reload loads the full cap and the reserve pays for exactly `cap`.
    const take = start.mag;
    check(`cycle ${cycle}: the magazine refills`, fullMs >= 0 && after.mag === start.mag,
      `mag ${after.mag}/${start.mag} after ${fullMs} ms`);
    check(`cycle ${cycle}: the reserve pays for it`, after.res === before.res - take,
      `reserve ${before.res} → ${after.res} (want ${before.res - take})`);
    check(`cycle ${cycle}: the gun is out of the reload state`, after.bar !== 'block', `reload bar ${after.bar}`);

    // And it still fires afterwards: one click must cost exactly one round.
    await page.mouse.down();
    const shot = await waitFor(async () => (await hud()).mag < after.mag, 2000, 60);
    await page.mouse.up();
    await page.waitForTimeout(150);
    check(`cycle ${cycle}: it fires again after the reload`, shot >= 0,
      `mag ${after.mag} → ${(await hud()).mag}`);
  }
} catch (err) {
  console.log('ERROR', err?.message ?? err);
  fail++;
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  await ctx.close();
}
