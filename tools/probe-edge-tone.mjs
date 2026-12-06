/**
 * P297f edge-tone probe: what does the boundary actually LOOK like?
 *
 * The bound itself is verified (probe-play-bound: body stops on ±1930, fog
 * ramp reaches 1). But the screenshots from that run came back nearly BLACK at
 * the clamp, on a bright midday frame (the 600 m control shot is daylight).
 * So either the opaque fog card is painting black instead of sky colour, or
 * something else at the rim (far shell / camera inside terrain) is covering the
 * frame. This probe separates the two:
 *
 *   node tools/run-probe.mjs 180 node tools/probe-edge-tone.mjs
 *
 * For each station it screenshots the same view with `__edgeFogForce` pinned to
 * 0 / 0.55 / 1 and reports the mean sRGB of the central crop. Reading the ramp
 * with the card OFF tells us whether the scene behind it is alive (mean > 30)
 * and whether the card's own colour is sane (0 → sky-ish, 1 → sky-ish, not 0).
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync('.shots', { recursive: true });

const STATIONS = [
  { label: 'mid600', x: 600, z: 0 },
  { label: 'edge1930', x: 1930, z: 0 },
  { label: 'edge1930n', x: 0, z: 1930 },
];

const stat = async (path) => {
  const s = await sharp(path)
    .extract({ left: 262, top: 138, width: 500, height: 300 })
    .stats();
  const [r, g, b] = s.channels.map((c) => Math.round(c.mean));
  return { rgb: [r, g, b], lum: Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b) };
};

const browser = await chromium.launch({ channel: 'chromium', headless: false });
const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 140)));

await page.goto(`${URL_BASE}/?preset=low`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 300; i++) {
  if (await page.evaluate(() => Boolean(window.__laas?.ready))) break;
  await page.waitForTimeout(500);
}
await page.click('#play');
await page.waitForTimeout(600);
await page.mouse.click(512, 300);
await page.evaluate(() => {
  window.__laas.settle?.(8);
  window.terrafront?.freezeTruth?.(true);
});

const rows = [];
for (const st of STATIONS) {
  await page.evaluate(({ x, z }) => {
    window.terrafront.teleport(x, z);
    const cy = window.__laasDbg.engine.camera.position.y;
    // look outward (away from the origin) so the frame is rim scenery
    const yaw = Math.atan2(-Math.sign(x), -Math.sign(z) || 0) || 0;
    window.__laas.setPose({ p: [x, cy, z], yaw: Number.isFinite(yaw) ? yaw : 0, pitch: 0 });
    window.__laas.settle?.(3);
  }, { x: st.x, z: st.z });

  for (const force of [0, 0.55, 1]) {
    await page.evaluate((f) => {
      window.__edgeFogForce = f;
      window.__laas.settle?.(2);
    }, force);
    const p = `.shots/edge-tone-${stamp}-${st.label}-f${force}.png`;
    await page.screenshot({ path: p });
    const s = await stat(p);
    const live = await page.evaluate(() => ({
      edge: window.__edgeFogValue ?? null,
      cam: [window.__laasDbg.engine.camera.position.x, window.__laasDbg.engine.camera.position.z]
        .map((v) => Number(v.toFixed(1))),
    }));
    rows.push({ station: st.label, force, edge: live.edge, cam: live.cam, ...s, shot: p });
  }
}
await page.evaluate(() => { delete window.__edgeFogForce; });
await browser.close();

console.log(JSON.stringify({ rows, errors: errors.slice(0, 4) }, null, 2));
