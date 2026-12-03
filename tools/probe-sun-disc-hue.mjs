/**
 * Sun-disc hue profile.
 *
 * The disc is drawn with ONE transmittance sample (the sun's own direction), so
 * every pixel of it is the same colour. Reality is a gradient: the lower limb
 * looks through a few extra kilometres of dense air, so it reads redder than the
 * top (AMS BAMS 2008: "a distinct color gradation from yellow at the top to red
 * at the bottom"). This probe measures the actual column through the disc so
 * the change can be judged by numbers, not by squinting.
 *
 *   node tools/probe-sun-disc-hue.mjs [stamp]
 *
 * Prints, per sun elevation: disc-centre sRGB + HSV, and the top / bottom row of
 * the disc. Saves the frames to shots/.
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';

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

const ABLATE = process.env.ABLATE ? `&ablate=${process.env.ABLATE}` : '';
await page.goto(`${BASE}/?probe=1${ABLATE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 240000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => {
  // the crosshair sits exactly where the disc does and its 0.88-white lines are
  // brighter than a low sun — every "brightest pixel" search landed on the reticle
  document.getElementById('hud')?.style.setProperty('display', 'none');
});
await page.evaluate(async () => {
  window.__laas.onTimePacket = () => {};
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = 207;
  window.terrafront?.freezeTruth?.(true);
  // open water, high enough that no ridge cuts the disc
  window.__laas.setPose?.({ p: [0, 400, 0], yaw: 0, pitch: 0 });
  await window.__laas.settle?.(30);
});

// hours picked so the sun sits at +8 / +4 / +1 / -0.3 deg with lat 12 / day 207
const TARGETS = (process.env.HOURS ?? '17.55,18.02,18.22,18.32').split(',').map(Number);

function hsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d > 1e-6) {
    if (mx === r) h = 60 * (((g - b) / d) % 6);
    else if (mx === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h, s: mx <= 0 ? 0 : d / mx, v: mx / 255 };
}

for (const h of TARGETS) {
  const m = await page.evaluate(async (hours) => {
    const dbg = window.__laasDbg;
    await window.__laas.setTimeOfDay(hours);
    await window.__laas.settle?.(60);
    const s = dbg.sunSky;
    const az = s.azimuthDeg * Math.PI / 180;
    const el = s.elevationDeg * Math.PI / 180;
    // camera forward is (-sin yaw, ·, -cos yaw); aim it at the sun
    const yaw = Math.atan2(-Math.cos(az), -Math.sin(az));
    // pitch is POSITIVE-looking-up in the camera rig: with pitch = -el the
    // horizon sat 50 px ABOVE centre, i.e. the camera was aiming at -el
    window.__laas.setPose?.({ p: [0, 400, 0], yaw, pitch: el });
    await window.__laas.settle?.(24);
    return { el: +s.elevationDeg.toFixed(2), az: +s.azimuthDeg.toFixed(1), sunI: +s.sun.intensity.toFixed(4), fov: +window.__laas.getPose().fov.toFixed(1) };
  }, h);

  const file = `shots/sundisc_${stamp}_h${h.toFixed(2)}_el${m.el}.png`;
  const buf = await page.screenshot({ type: 'png' });
  await sharp(buf).toFile(file);

  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, C = info.channels;
  const px = (x, y) => {
    const i = (y * W + x) * C;
    return [data[i], data[i + 1], data[i + 2]];
  };
  // brightest 9x9 block near the frame centre = disc centre
  let bx = W >> 1, by = H >> 1, best = -1;
  for (let y = (H >> 1) - 60; y <= (H >> 1) + 60; y += 3) {
    for (let x = (W >> 1) - 60; x <= (W >> 1) + 60; x += 3) {
      const [r, g, b] = px(x, y);
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (l > best) { best = l; bx = x; by = y; }
    }
  }
  const row = (dy) => {
    let r = 0, g = 0, b = 0, n = 0;
    for (let x = bx - 3; x <= bx + 3; x++) {
      const v = px(x, by + dy);
      r += v[0]; g += v[1]; b += v[2]; n++;
    }
    return [r / n, g / n, b / n];
  };
  const fmt = ([r, g, b]) => {
    const c = hsv(r, g, b);
    return `(${r.toFixed(0).padStart(3)},${g.toFixed(0).padStart(3)},${b.toFixed(0).padStart(3)}) ` +
      `H${c.h.toFixed(0).padStart(3)} S${c.s.toFixed(2)} V${c.v.toFixed(2)}`;
  };
  console.log(`\nel ${String(m.el).padStart(6)}  h=${h}  az=${m.az}  sunI=${m.sunI}  fov=${m.fov}  centre(${bx},${by})`);
  // vertical profile through the disc: -22 px is the top limb, +22 the bottom.
  // 2 px steps so a real gradient is visible as a monotone hue shift, not noise.
  for (let dy = -22; dy <= 22; dy += 2) {
    const c = row(dy);
    const s = hsv(c[0], c[1], c[2]);
    console.log(`  y${String(dy).padStart(4)}  ${fmt(c)}${2.5 < s.v && s.v > 0.97 && s.s < 0.08 ? '  <-clipped' : ''}`);
  }
  console.log(`  file ${file}`);
}

console.log(`\nconsole errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
await context.close();
