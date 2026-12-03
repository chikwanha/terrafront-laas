// P303 diagnostic: find a vantage where a RIDGE hides the low sun, then shoot
// it. The "glow bleeds through the terrain" frame only reproduces when the sun
// is behind a ridge, so the pose cannot be guessed — scan the CPU heightfield
// for a point whose sun ray is blocked by 1–5°.
//
//   node tools/probe-ridge-occlusion.mjs [label]
//   ABLATE=froxels | haze | hazeocc  — same ablate plumbing as the game
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:8791';
const LABEL = process.argv[2] ?? 'a';
const ABLATE = process.env.ABLATE ? `&ablate=${process.env.ABLATE}` : '';
const HOUR = Number(process.env.HOUR ?? 18.25);
const PITCH = Number(process.env.PITCH ?? -0.03);
const MARGIN = Number(process.env.MARGIN ?? 2.5); // deg above the sun

const stamp = new Date()
  .toISOString()
  .replace(/[-:T]/g, '')
  .slice(0, 14);
const profile = process.env.TEMP + '/tf-ridge-profile';
fs.mkdirSync('.shots', { recursive: true });

const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto(`${BASE}/?probe=1${ABLATE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error), undefined, {
  timeout: 240000,
  polling: 300,
});
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => document.getElementById('hud')?.style.setProperty('display', 'none'));

const pick = await page.evaluate(async ({ HOUR, MARGIN }) => {
  window.__laas.onTimePacket = () => {};
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = 207;
  window.terrafront?.freezeTruth?.(true);
  await window.__laas.setTimeOfDay(HOUR);
  await window.__laas.settle?.(40);

  const s = dbg.sunSky;
  const hf = dbg.engine.heightfield;
  const sd = s.sunDirWorld;
  const hx = sd.x / Math.hypot(sd.x, sd.z);
  const hz = sd.z / Math.hypot(sd.x, sd.z);
  const sunEl = s.elevationDeg;
  // sight line must clear the ridge by a little, or the shot is all silhouette
  const want = sunEl + MARGIN;

  const cands = [];
  for (let x = -1200; x <= 1200; x += 80) {
    for (let z = -1200; z <= 1200; z += 80) {
      const h = hf.heightAtCpu(x, z);
      if (!(h > 175)) continue; // wetland / lake shore is all water in frame
      let block = -90;
      for (const d of [180, 360, 600, 900, 1300]) {
        const qx = x + hx * d;
        const qz = z + hz * d;
        if (Math.abs(qx) > 2040 || Math.abs(qz) > 2040) break;
        const a = (Math.atan2(hf.heightAtCpu(qx, qz) - (h + 1.7), d) * 180) / Math.PI;
        if (a > block) block = a;
      }
      if (block > want - 0.6 && block < want + 2.5) {
        // prefer low ground (valley mist pools there) and an open foreground
        cands.push({ x, z, h, block });
      }
    }
  }
  // closest to "just blocked" reads best: a ridge right on the sun's rim
  cands.sort((a, b) => Math.abs(a.block - (want + 0.8)) - Math.abs(b.block - (want + 0.8)));
  return { sunEl, az: s.azimuthDeg, cands: cands.slice(0, 6) };
}, { HOUR, MARGIN });

console.log(`sun el ${pick.sunEl.toFixed(2)} az ${pick.az} candidates ${pick.cands.length}`);
for (const c of pick.cands) console.log(`  (${c.x},${c.z}) h=${c.h.toFixed(1)} block=${c.block.toFixed(2)}deg`);
if (pick.cands.length === 0) {
  console.log('no vantage found — widen MARGIN');
  await ctx.close();
  process.exit(0);
}

const best = pick.cands[0];
const az = (pick.az * Math.PI) / 180;
// teleport (game-side, snaps to the rendered surface) then only steer — a
// hand-computed y from the CPU heightfield sits under the displaced mesh
await page.evaluate(
  async ({ x, z }) => {
    window.terrafront?.teleport?.(x, z);
    window.terrafront?.freezeTruth?.(true);
  },
  { x: best.x, z: best.z },
);
await page.waitForTimeout(1500);
await page.evaluate(
  async ({ yaw, pitch }) => {
    const me = window.__tf?.me;
    const p = me ? [me.x, me.y, me.z] : [0, 60, 0];
    window.__laas.setPose?.({ p, yaw, pitch });
    await window.__laas.settle?.(40);
  },
  { yaw: Math.atan2(-Math.cos(az), -Math.sin(az)), pitch: PITCH },
);

const file = `.shots/${stamp}_ridge_${LABEL}.png`;
await page.screenshot({ path: file });
console.log(`-> ${file}`);
await ctx.close();
