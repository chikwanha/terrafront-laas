/**
 * P425 — record the corpse staging with the GAME'S OWN F9 recorder.
 *
 * `probe-corpse-pose` screenshots four instants; this one films the whole
 * collapse at 30 fps through `src/client/recorder.ts`, i.e. the exact path the
 * owner uses when pressing F9 on a live kill. Nothing is re-implemented here:
 * the F9 keydown is synthesised on `window`, the recorder answers with its own
 * indicator DOM, and the resulting blob is saved via Playwright's download
 * event.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-corpse-movie.mjs
 *
 * Env: REC_SECONDS (film length after the bodies appear, default 7).
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = '.shots';
const SECONDS = Number(process.env.REC_SECONDS ?? 7);
mkdirSync(SHOTS, { recursive: true });

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-corpse-movie`, {
  headless: false,
  executablePath: CHROME,
  acceptDownloads: true,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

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
  window.terrafront.topDown.enabled = false;
  document.getElementById('overlay').style.display = 'none';
});
await page.waitForTimeout(600);

// Toast text is the recorder's only error channel; keep the last one around so a
// failed start can be reported instead of just timing out.
const toastText = () => page.evaluate(() => {
  const els = [...document.querySelectorAll('div')].filter((d) => d.textContent
    && /录像|不支持/.test(d.textContent) && d.children.length === 0);
  return els.length ? els[els.length - 1].textContent : '';
});

const pressF9 = async (label) => {
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F9', key: 'F9', bubbles: true }));
  });
  console.log(`[rec] F9 (${label}) dispatched`);
};

// --- camera --------------------------------------------------------------
// Pitch the play camera DOWN before recording: from the player's shoulder the
// camera sees one body in front and none of the three around/behind, and tall
// grass hides whatever does lie down. `setFreeCam` is not on the QA surface, but
// `terrafront.controls.pitch` is writable; which sign looks down depends on the
// rig, so measure it (the camera rises when it is looking down).
const pitchSign = await page.evaluate(async () => {
  const terra = window.terrafront;
  const cam = window.__tf.camera;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const y0 = cam.position.y;
  terra.controls.pitch = -0.3;
  await wait(700);
  if (cam.position.y > y0 + 0.2) return -1;
  terra.controls.pitch = 0.3;
  await wait(700);
  return cam.position.y > y0 + 0.2 ? 1 : 0;
});
console.log('[rec] pitch sign', pitchSign);
// A 50 deg pitch at the normal 3.4 m boom frames barely 6 m of ground, i.e. one
// body of the four on a 9 m ring. Push the boom out so the whole ring fits.
const boom = await page.evaluate(() => {
  const cs = window.terrafront.camSettings;
  cs.hipBoom = 3.4;          // near the default: the rig narrows its own fov when the boom is long
  return [cs.hipBoom, cs.fov];
});
console.log('[rec] hipBoom', boom);
await page.waitForTimeout(1800); // let the rig finish easing to the new pitch/boom

// --- start ---------------------------------------------------------------
await pressF9('start');
try {
  await page.waitForFunction(() => {
    const el = document.getElementById('rec-indicator');
    return !!el && !el.classList.contains('hidden');
  }, undefined, { timeout: 6000, polling: 100 });
} catch {
  console.log('FAIL  the F9 recorder never started:', await toastText());
  await ctx.close();
  process.exit(1);
}
const meta = await page.evaluate(() => ({
  mime: document.getElementById('rec-indicator')?.textContent ?? '',
}));
console.log('[rec] indicator up,', JSON.stringify(meta));

// --- film ----------------------------------------------------------------
await page.waitForTimeout(400); // let the encoder settle before the bodies drop
const staged = await page.evaluate(() => {
  const tf = window.__tf;
  const field = tf.ragdolls.field;
  // The avatar stands in the middle of the ring and would block the far body.
  tf.avatar.group.visible = false;
  const made = tf.ragdolls.demo(4, 2);
  const cam = tf.camera;
  let cx = 0; let cz = 0; let n = 0;
  for (const c of field.corpses) {
    if (c.mobId < 0) continue;
    cx += c.root.position.x; cz += c.root.position.z; n++;
  }
  cx /= Math.max(1, n); cz /= Math.max(1, n);
  return {
    made, n, center: [cx, cz].map((v) => +v.toFixed(1)),
    
    cam: [cam.position.x, cam.position.y, cam.position.z].map((v) => +v.toFixed(1)),
    fov: +cam.fov.toFixed(0),
    bodies: field.corpses.filter((c) => c.mobId >= 0).map((c) => ({
      id: c.mobId, kind: c.kind,
      pos: [c.root.position.x - cam.position.x, c.root.position.z - cam.position.z]
        .map((v) => +v.toFixed(1)),
    })),
  };
});
console.log(`[rec] staged ${staged.made} bodies on the ring, filming ${SECONDS}s`);
console.log('[rec] center', JSON.stringify(staged.center), 'cam', JSON.stringify(staged.cam));
console.log('[rec] bodies', JSON.stringify(staged.bodies));

await page.waitForTimeout(SECONDS * 1000);

// --- stop ----------------------------------------------------------------
await pressF9('stop');
const download = await page.waitForEvent('download', { timeout: 45000 }).catch(() => null);
if (!download) {
  console.log('FAIL  no download after stop; indicator =',
    await page.evaluate(() => document.getElementById('rec-indicator')?.textContent ?? '(gone)'));
  await ctx.close();
  process.exit(1);
}
const suggested = download.suggestedFilename();
const out = `${SHOTS}/corpse-movie-${suggested.replace(/[^\w.-]/g, '_')}`;
await download.saveAs(out);
console.log('SAVED', out, 'suggested:', suggested);

const stats = await page.evaluate(() => {
  const f = window.__tf.ragdolls.field;
  return f.corpses.filter((c) => c.mobId >= 0).map((c) => {
    let span = 0;
    for (let i = 0; i < c.bodies.length; i++) {
      for (let j = i + 1; j < c.bodies.length; j++) {
        const a = c.bodies[i].translation(); const b = c.bodies[j].translation();
        span = Math.max(span, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      }
    }
    let top = -Infinity;
    for (const rb of c.bodies) {
      const p = rb.translation();
      const g = f.terrainY(p.x, p.z);
      if (g !== null) top = Math.max(top, p.y - g);
    }
    return { kind: c.kind, age: +c.age.toFixed(1), span: +span.toFixed(2), top: +top.toFixed(2) };
  });
});
console.log('end state', JSON.stringify(stats));
await ctx.close();
