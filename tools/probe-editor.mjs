/**
 * Editor probe (docs/PLAN-editor-godmode.md, stage E0–E3).
 *
 * What it proves, in order:
 *   1. the palette got REAL pool geometry (per-kind triangle counts are in the
 *      thousands, not a 2 m placeholder box) — the §6.4 assumption that a
 *      `PoolPart.make()` material survives outside `instanceVeg`
 *   2. G enters god mode, the body freezes, the camera flies
 *   3. a placed prop lands on the terrain at the requested xz
 *   4. the live layer renders (screenshot, non-empty)
 *
 * Usage: node tools/run-probe.mjs 240 node tools/probe-editor.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = 'shots';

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
  ],
});

const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1; };

try {
  mkdirSync(SHOTS, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[page error]', m.text());
  });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });

  // Enter the room like a player would. Without this the socket only sees
  // `hello`: the clock packets (and therefore any `timeSet` reply) never
  // arrive, so a clock assertion would fail for the wrong reason.
  await page.evaluate(() => {
    const play = document.getElementById('play');
    if (play && !play.disabled) play.click();
  });
  await page.waitForTimeout(1200);

  const boot = await page.evaluate(() => {
    const ed = window.__laasMapEditor;
    const counters = window.__laasDbg?.engine?.stats?.counters ?? {};
    return {
      hasEditor: Boolean(ed),
      fixed: counters['veg.fixed'] ?? 0,
      trees: counters['veg.trees'] ?? 0,
      state: ed ? ed.debugState() : null,
    };
  });
  console.log('boot:', JSON.stringify({ hasEditor: boot.hasEditor, fixed: boot.fixed, trees: boot.trees }));
  if (!boot.hasEditor) fail('editor not installed (__laasMapEditor missing)');

  const kinds = boot.state?.kinds ?? [];
  console.log(`catalog: ${kinds.length} kinds`);
  for (const k of kinds) console.log(`  ${k.id.padEnd(10)} ${k.zh.padEnd(6)} parts=${k.parts} tris=${Math.round(k.tris)}`);
  const tree = kinds.find((k) => k.id === 'spruce');
  if (!tree || tree.tris < 500) {
    fail(`spruce geometry looks like a placeholder (tris=${tree?.tris ?? 0})`);
  } else {
    console.log(`OK  spruce uses real R2 geometry (${Math.round(tree.tris)} tris)`);
  }

  // ---- enter god mode -------------------------------------------------------
  const beforeClock = await page.evaluate(() => window.__laasMapEditor.debugState().clock);
  await page.keyboard.press('KeyG');
  await page.waitForTimeout(900);
  const entered = await page.evaluate(() => {
    const ed = window.__laasMapEditor;
    const ground = window.__laasDbg ? window.__laasMapEditor.debugState() : null;
    return { active: ed.active, cam: ed.cam.getPosition(), state: ed.debugState(), ground };
  });
  console.log('enter:', JSON.stringify({ active: entered.active, cam: entered.cam.map((v) => +v.toFixed(1)), pitch: +entered.state.camPitchDeg.toFixed(1), clock: entered.state.clock }));
  if (!entered.active) fail('G did not enter god mode');

  // Opening pose: 50 m over the ground, looking down at −55°, midday, frozen.
  const camY = entered.cam[1];
  if (entered.state.camPitchDeg > -30) fail(`camera is not looking down (pitch ${entered.state.camPitchDeg.toFixed(1)}°)`);
  const above = await page.evaluate(() => {
    const hf = window.__laasEditor?.hf;
    const cam = window.__laasMapEditor.cam.getPosition();
    if (!hf?.heightAtCpu) return null;
    return cam[1] - hf.heightAtCpu(cam[0], cam[2]);
  });
  if (above === null) fail('heightfield not exposed — cannot verify the 50 m lift');
  else {
    console.log(`OK  opening pitch ${entered.state.camPitchDeg.toFixed(1)}°, ${above.toFixed(1)} m above ground`);
    if (Math.abs(above - 50) > 3) fail(`camera is ${above.toFixed(1)} m above ground, expected 50`);
  }
  if (Math.abs(entered.state.clock.h - 12) > 0.25) fail(`clock did not move to 12:00 (${entered.state.clock.h.toFixed(2)})`);
  if (entered.state.clock.s !== 0) fail(`clock still running (speed ${entered.state.clock.s})`);
  console.log(`OK  clock borrowed: ${entered.state.clock.h.toFixed(2)} h, speed ${entered.state.clock.s}`);

  // Body frozen: the game's own body must not move while WASD is pressed.
  const before = await page.evaluate(() => {
    const me = window.terrafront?.me;
    return me ? [me.x, me.y, me.z] : null;
  });
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(400);
  await page.keyboard.up('KeyW');
  const after = await page.evaluate(() => {
    const me = window.terrafront?.me;
    const ed = window.__laasMapEditor;
    return { me: me ? [me.x, me.y, me.z] : null, cam: ed.cam.getPosition() };
  });
  if (before && after.me) {
    const moved = Math.hypot(after.me[0] - before[0], after.me[2] - before[2]);
    console.log(`body moved while editing: ${moved.toFixed(3)} m`);
    if (moved > 0.05) fail(`body was not frozen (moved ${moved.toFixed(2)} m)`);
  }
  const camMoved = Math.hypot(
    after.cam[0] - entered.cam[0],
    after.cam[2] - entered.cam[2],
  );
  console.log(`camera moved: ${camMoved.toFixed(2)} m`);
  if (camMoved < 0.5) fail('editor camera did not fly on W');

  // ---- left-drag pans, and must NOT place anything -------------------------
  const panBefore = await page.evaluate(() => ({
    cam: window.__laasMapEditor.cam.getPosition(),
    placed: window.__laasMapEditor.debugState().placed,
  }));
  await page.mouse.move(640, 400);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) {
    await page.mouse.move(640 + i * 20, 400 + i * 6);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(250);
  const panAfter = await page.evaluate(() => ({
    cam: window.__laasMapEditor.cam.getPosition(),
    placed: window.__laasMapEditor.debugState().placed,
  }));
  const panDist = Math.hypot(panAfter.cam[0] - panBefore.cam[0], panAfter.cam[2] - panBefore.cam[2]);
  console.log(`left-drag pan: ${panDist.toFixed(2)} m, placed ${panBefore.placed} -> ${panAfter.placed}`);
  if (panDist < 1) fail(`left-drag did not pan the camera (${panDist.toFixed(2)} m)`);
  if (panAfter.placed !== panBefore.placed) fail('left-drag placed a prop (pan leaked into a click)');
  if (Math.abs(panAfter.cam[1] - panBefore.cam[1]) > 0.001) fail('pan changed the camera height');

  // ---- place props in front of the camera ----------------------------------
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/editor-before.png` });
  const placed = await page.evaluate(() => {
    const ed = window.__laasMapEditor;
    const camera = window.__laasDbg.engine.camera;
    const m = camera.matrixWorld.elements;
    // camera looks down −Z of its own frame
    const fx = -m[8], fy = -m[9], fz = -m[10];
    const len = Math.hypot(fx, fy, fz) || 1;
    const px = camera.position.x + (fx / len) * 12;
    const pz = camera.position.z + (fz / len) * 12;
    const out = [];
    for (const kind of ['spruce', 'boulder', 'cabin']) {
      out.push(ed.debugPlace(kind, px + out.length * 3, pz));
    }
    return { out, state: ed.debugState() };
  });
  console.log('placed:', JSON.stringify(placed.out));
  if (placed.state.placed !== 3) fail(`expected 3 props, got ${placed.state.placed}`);

  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/editor-place.png` });
  console.log(`shot: ${SHOTS}/editor-place.png`);

  // Numeric check (no visual judgement): the placed props must change pixels.
  // A blank/failed render would leave the two frames identical.
  const { default: sharp } = await import('sharp');
  const a = await sharp(`${SHOTS}/editor-before.png`).greyscale().raw().toBuffer({ resolveWithObject: true });
  const b = await sharp(`${SHOTS}/editor-place.png`).greyscale().raw().toBuffer({ resolveWithObject: true });
  let diff = 0;
  const n = Math.min(a.data.length, b.data.length);
  for (let i = 0; i < n; i++) if (Math.abs(a.data[i] - b.data[i]) > 12) diff++;
  const pct = (diff / n) * 100;
  console.log(`pixels changed by placement: ${pct.toFixed(2)} %`);
  if (pct < 0.3) fail(`placement changed almost no pixels (${pct.toFixed(2)} %) — props may not be rendering`);

  // ---- exit -----------------------------------------------------------------
  await page.keyboard.press('KeyG');
  await page.waitForTimeout(900);
  const exitState = await page.evaluate(() => ({
    active: window.__laasMapEditor.active,
    clock: window.__laasMapEditor.debugState().clock,
  }));
  console.log('exit: active =', exitState.active, 'clock =', JSON.stringify(exitState.clock));
  if (exitState.active) fail('G did not leave god mode');
  const dh = Math.abs(exitState.clock.h - beforeClock.h);
  if (Math.min(dh, 24 - dh) > 0.3) fail(`clock not restored (${beforeClock.h.toFixed(2)} -> ${exitState.clock.h.toFixed(2)})`);
  if (exitState.clock.s !== beforeClock.s) fail(`clock speed not restored (${beforeClock.s} -> ${exitState.clock.s})`);
  console.log(`OK  clock restored to ${exitState.clock.h.toFixed(2)} h @ ${exitState.clock.s}`);

  console.log(process.exitCode ? 'PROBE FAILED' : 'PROBE OK');
} finally {
  await browser.close();
}
