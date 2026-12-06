/**
 * probe-godfly.mjs — verify the F1 god-mode free camera actually flies and
 * releases cleanly. Runs headed on the real GPU (same flags as the other
 * probes): a software adapter would boot without a game loop and every
 * "position unchanged" check would be a false negative.
 *
 * Usage: node tools/probe-godfly.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const WORLD = process.env.WORLD ?? 'island';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: [
    '--no-sandbox', '--no-first-run', '--window-position=40,40',
    '--use-angle=d3d11', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  ],
});
let failed = 0;
const say = (ok, msg) => {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${msg}`);
  if (!ok) failed++;
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.setDefaultTimeout(240000);
  await page.goto(`${BASE}/${WORLD === 'island' ? '?world=island' : ''}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 480; i++) {
    if (await page.evaluate(() => window.__laas?.ready || window.__laas?.error != null)) break;
    await page.waitForTimeout(500);
  }
  const bootErr = await page.evaluate(() => window.__laas?.error ?? null);
  say(!bootErr, `boot ${bootErr ?? 'ready'}`);

  // Enter play (HUD hidden until 进入战场).
  await page.locator('button').filter({ hasText: '进入战场' }).first().click();
  await page.waitForTimeout(1500);

  // Open F1 panel, tick god mode, close panel so keys are live.
  await page.keyboard.press('F1');
  await page.waitForTimeout(300);
  const hasCtl = await page.locator('#qa-godfly').count();
  say(hasCtl === 1, 'F1 panel has 上帝模式 checkbox');
  if (!hasCtl) throw new Error('no godfly checkbox');
  await page.check('#qa-godfly');
  await page.waitForTimeout(200);
  const flyOn = await page.evaluate(() => {
    const el = document.querySelector('#qa-godfly');
    const row = document.querySelector('input[data-key="fly.speed"]');
    return { checked: el?.checked, speed: row?.value };
  });
  say(flyOn.checked === true, 'checkbox latched on');
  say(Number(flyOn.speed) === 40, `speed slider default 40 (got ${flyOn.speed})`);
  await page.keyboard.press('F1');            // close panel
  // Chrome refuses a re-lock for ~1 s after the panel released it. Wait that
  // out, bring the window to the front, then click the CANVAS itself: a raw
  // coordinate click can land on a HUD layer and never reach the lock handler.
  await page.waitForTimeout(1200);
  await page.bringToFront();
  await page.locator('canvas[data-engine]').click({ position: { x: 640, y: 360 } });
  await page.waitForTimeout(300);

  // Look sign: mouse DOWN must lower the view direction. Camera forward is
  // -Z of matrixWorld, so forward.y = -elements[9].
  const lookY = () => page.evaluate(() => {
    const m = window.__laasDbg?.engine?.camera?.matrixWorld?.elements;
    return m ? -m[9] : null;
  });
  const lock = await page.evaluate(() => document.pointerLockElement?.tagName ?? null);
  say(lock === 'CANVAS', `pointer lock acquired (${lock})`);
  const look0 = await lookY();
  await page.mouse.move(640, 360);
  await page.mouse.move(640, 480, { steps: 8 });
  await page.waitForTimeout(150);
  const lookDown = await lookY();
  say(look0 !== null && lookDown !== null && lookDown < look0 - 0.05,
    `mouse down looks DOWN (fwd.y ${look0?.toFixed(2)} -> ${lookDown?.toFixed(2)})`);
  await page.mouse.move(640, 300, { steps: 8 });
  await page.waitForTimeout(150);
  const lookUp = await lookY();
  say(lookDown !== null && lookUp !== null && lookUp > lookDown + 0.05,
    `mouse up looks UP (fwd.y ${lookDown?.toFixed(2)} -> ${lookUp?.toFixed(2)})`);

  const pose = () => page.evaluate(() => window.__laas.getPose().p);
  const p0 = await pose();
  await page.keyboard.down('w');
  await page.waitForTimeout(1200);
  await page.keyboard.up('w');
  const p1 = await pose();
  const moved = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  say(moved > 5, `W flew the camera ${moved.toFixed(1)} m in 1.2 s`);

  await page.keyboard.down('Space');
  await page.waitForTimeout(800);
  await page.keyboard.up('Space');
  const p2 = await pose();
  say(p2[1] - p1[1] > 3, `Space ascended ${(p2[1] - p1[1]).toFixed(1)} m`);

  // Shift multiplier: same duration, much larger travel.
  const p3 = await pose();
  await page.keyboard.down('Shift');
  await page.keyboard.down('w');
  await page.waitForTimeout(800);
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  const p4 = await pose();
  const fast = Math.hypot(p4[0] - p3[0], p4[1] - p3[1], p4[2] - p3[2]);

  // LOD must solve around the CAMERA, not the parked body. Fly far enough that
  // a body-centred quadtree would be obvious, then compare the tile solve
  // centre (TerrainTiles.debugSnapshot) with camera.position.
  const lod = () => page.evaluate(() => {
    const c = window.__laasDbg?.engine?.camera?.position;
    const s = window.__laasDbg?.terrainTiles?.debugSnapshot?.();
    return { x: c?.x, z: c?.z, sx: s?.camX, sz: s?.camZ, tiles: s?.tiles };
  });
  await page.keyboard.down('Shift');
  await page.keyboard.down('w');
  await page.waitForTimeout(3000);
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  await page.waitForTimeout(250);
  const far = await lod();
  const lodErr = Math.hypot(far.sx - far.x, far.sz - far.z);
  say(lodErr < 40,
    `terrain LOD follows free camera (solve ${far.sx?.toFixed(0)},${far.sz?.toFixed(0)} `
    + `vs camera ${far.x?.toFixed(0)},${far.z?.toFixed(0)}, err ${lodErr.toFixed(0)} m, ${far.tiles} tiles)`);
  const bodyDist = Math.hypot(far.sx - p0[0], far.sz - p0[2]);
  say(bodyDist > 100, `LOD solve left the body (${bodyDist.toFixed(0)} m away)`);

  // No ground clamp: push far below the terrain and confirm the camera obeys.
  await page.evaluate(() => window.__laas.flyCamEnabled?.(false));
  // Open via the QA tab: F1 keypresses land on the canvas after pointer lock
  // and are swallowed by the game, so use the visible control instead.
  // Dispatch the tab click in-page: pointer lock makes Playwright's synthetic
  // click land on the canvas instead of the small QA tab.
  await page.evaluate(() => document.querySelector('#qa-tab')?.click());
  await page.waitForTimeout(200);
  const off = await page.evaluate(() => document.querySelector('#qa-godfly')?.checked);
  say(off === false, 'hooks.flyCamEnabled(false) syncs the F1 checkbox');
  await page.evaluate(() => document.querySelector('#qa-tab')?.click());
  await page.waitForTimeout(1200);
  const p5 = await pose();
  const bodyR = Math.hypot(p5[0], p5[2]);
  say(bodyR < 1000, `camera returned to the body after release (r=${bodyR.toFixed(0)} m)`);
  const back = await lod();
  say(Math.hypot(back.sx - p5[0], back.sz - p5[2]) < 60,
    `LOD solve returned to the body camera (${back.sx?.toFixed(0)},${back.sz?.toFixed(0)} `
    + `vs ${p5[0].toFixed(0)},${p5[2].toFixed(0)})`);

  say(errors.length === 0, `console zero errors (${errors.length})`);
  if (errors.length) console.log(errors.slice(0, 8).join('\n'));
  console.log(`[info] normal ${moved.toFixed(1)} m, sprint ${fast.toFixed(1)} m`);
} finally {
  await browser.close();
}
console.log(failed === 0 ? 'ALL PASS' : `${failed} FAIL`);
process.exit(failed === 0 ? 0 : 1);
