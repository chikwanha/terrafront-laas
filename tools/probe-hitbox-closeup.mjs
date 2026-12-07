/**
 * P384 — visual acceptance: does the drawn capsule set actually sit on the
 * animated body? Stands the player 2.4 m in front of the nearest zombie with
 * the QA wireframe on and grabs three frames a third of a second apart, so the
 * capsule set is compared against DIFFERENT animation phases of one body.
 *
 * Output: .shots/<stamp>_hitcaps_0..2.png plus a JSON line with the clips the
 * frames were taken at and any console errors.
 *
 * Run: node tools/run-probe.mjs 200 node tools/probe-hitbox-closeup.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
mkdirSync('.shots', { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
const errs = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 240)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 240)); });
  const HITBOX = process.env.HITBOX !== '0';
  await page.goto(`${BASE}/?hitbox=${HITBOX ? 1 : 0}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => window.__laas?.ready, null, { timeout: 240000 });
  // The start card covers the viewport until it is clicked; `enterRoom` only
  // claims a body. Clicking is what hides it.
  await page.getByRole('button', { name: '进入战场' }).click({ timeout: 5000 }).catch(() => {});
  await page.evaluate(() => window.terrafront.enterRoom());
  await page.waitForFunction(() => window.terrafront?.net?.id > 0, null, { timeout: 60000 });
  await page.evaluate((on) => window.terrafront.hitboxes(on), HITBOX);
  // Without this the authority drags the body back to its own position within
  // one snapshot, so "teleport next to the nearest mob" landed 9 m away from
  // it and the subject came out thumbnail-sized. hp/alive still flow through.
  await page.evaluate(() => window.terrafront.freezeTruth?.(true));
  await page.evaluate((d) => { window.__hitProbeDist = d; }, Number(process.env.DIST ?? 3));
  // P387: KIND=2 frames the woman body only; default keeps "nearest anything".
  await page.evaluate((k) => { window.__hitProbeKind = k; }, Number(process.env.KIND ?? -1));
  // YAW_OFF swings the subject further off the player avatar, which otherwise
  // covers it at short range: the camera keeps the PLAYER centred.
  await page.evaluate((y) => { window.__hitProbeYaw = y; }, Number(process.env.YAW_OFF ?? 0.30));
  // let the population settle around the player
  await page.waitForFunction(() => window.terrafront.mobs.count > 8, null, { timeout: 60000 });

  // One page load, MANY frames: zombies walk, so the camera is re-aimed at the
  // nearest body before every shot. Each shot is ~120 ms apart, which gives a
  // strip of consecutive animation phases instead of one lucky frame per run.
  const locate = () => page.evaluate(() => {
    const T = window.terrafront;
    const me = T.me;
    let best = null;
    let bestD = Infinity;
    // `values()` hides kind (the minimap must not see it), so take the mapping
    // from debugSlots() and filter on that.
    const kindBy = new Map();
    for (const s of T.mobs.debugSlots()) kindBy.set(s.id, s.kind);
    const wantKind = Number(window.__hitProbeKind ?? -1);
    for (const m of T.mobs.values()) {
      if (!m.alive) continue;
      if (wantKind >= 0 && kindBy.get(m.id) !== wantKind) continue;
      const d = (m.x - me.x) ** 2 + (m.z - me.z) ** 2;
      if (d < bestD) { bestD = d; best = m; }
    }
    if (!best) return { ok: false };
    // Third-person camera keeps the PLAYER dead centre, so the subject has to
    // be BOTH beside him and inside the view cone. Park the player 1.7 m to the
    // mob's +X, face him, then swing the yaw ~16 deg off so the body lands in
    // the right third instead of behind the avatar (yaw 0 faces -Z; the offset
    // is what stops the player model from covering the subject).
    // DIST is the planar gap to the subject: 1.3 m fills the frame with a head,
    // 3.0 m shows the whole body plus its capsule set (what this probe is for).
    const dist = Number(window.__hitProbeDist ?? 3.0);
    const px = best.x + dist;
    const pz = best.z + 0.15;
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return { ok: false, why: 'nan pose' };
    T.teleport(px, pz);
    T.controls.yaw = Math.atan2(-(best.x - px), -(best.z - pz))
      + Number(window.__hitProbeYaw ?? 0.30);
    T.controls.pitch = -0.10;
    return { ok: true, id: best.id, kind: best.kind, px: +px.toFixed(2), pz: +pz.toFixed(2) };
  });

  const SHOTS = Number(process.env.SHOTS ?? 6);
  const GAP = Number(process.env.GAP_MS ?? 120);
  const shots = [];
  let setup = null;
  for (let i = 0; i < SHOTS; i++) {
    setup = await locate();
    // The boom camera eases toward the new pose; a 100 ms grab catches it still
    // 15 m away (that is why the body came out tiny). Wait for the camera to
    // actually arrive, then shoot.
    await page.waitForTimeout(GAP);
    const camInfo = await page.evaluate((mobId) => {
      const T = window.terrafront;
      const m = [...T.mobs.values()].find((x) => x.id === mobId);
      const me = T.me;
      return m ? {
        mobY: +m.y.toFixed(2),
        distMe: +Math.hypot(m.x - me.x, m.z - me.z).toFixed(2),
        meX: +me.x.toFixed(2),
        meZ: +me.z.toFixed(2),
      } : null;
    }, setup.id);
    setup.cam = camInfo;
    const info = await page.evaluate((mobId) => {
      const T = window.terrafront;
      const s = [...T.mobs.debugSlots()].find((x) => x.id === mobId);
      return s ? { clip: s.clip, clipT: +s.clipT.toFixed(3), deadMix: +s.deadMix.toFixed(2),
      bodyScale: +s.bodyScale.toFixed(4), drawnH: +(s.bodyScale * (s.kind === 2 ? 0.687754 : 1.834)).toFixed(3) } : null;
    }, setup.id);
    const name = `.shots/${stamp}_hitcaps_${i}.png`;
    await page.screenshot({ path: name });
    shots.push({ name, ...info });
  }
  console.log(JSON.stringify({ setup, shots, errors: errs.length }));
  if (errs.length) console.log(errs.slice(0, 4).join('\n'));
} finally {
  await browser.close();
}
