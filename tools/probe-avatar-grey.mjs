// P273: is the "grey avatar" a side effect of the P269 dark fill?
// A/B the fill value on ONE frozen dusk session and report, inside the
// character's projected bbox: pure-black count (holes), mean saturation
// (greyness) and luminance spread (contrast).
import { chromium } from 'playwright';
import sharp from 'sharp';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const HOUR = Number(process.env.HOUR ?? 18.08);
const VARIANTS = (process.env.VARIANTS ?? '0,0.016,0.04').split(',');

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});

async function measure(file, box) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  let n = 0, black = 0, sumL = 0, sumL2 = 0, sumSat = 0, sumV = 0;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const i = (y * info.width + x) * ch;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      n++;
      if (r < 14 && g < 14 && b < 14) black++;
      sumL += L; sumL2 += L * L; sumV += L;
      sumSat += mx > 0 ? (mx - mn) / mx : 0;
    }
  }
  const mean = sumL / n;
  return {
    black,
    mean: +mean.toFixed(1),
    sd: +Math.sqrt(Math.max(0, sumL2 / n - mean * mean)).toFixed(1),
    sat: +(sumSat / n).toFixed(3),
  };
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  try { const q = await page.$('#play'); if (q) await q.click({ timeout: 5000 }); } catch {}

  await page.evaluate(() => {
    window.__laas.onTimePacket = () => {};
    window.__laasDbg.dayNight.speed = 0;
    window.__laasDbg.dayNight.dayOfYear = 207;
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(200, 200);
  });
  await page.evaluate(async (h) => {
    await window.__laas.setTimeOfDay(h);
    await window.__laas.setPose?.({ p: [200, 3, 200], yaw: 4.0, pitch: 0.02 });
    await window.__laas.settle?.(40);
  }, HOUR);

  // Character bbox from the real mesh bounds, projected to screen.
  const box = await page.evaluate(() => {
    const av = window.terrafront.meAvatar;
    if (!av) return null;
    const cam = window.__laasDbg.engine?.camera ?? window.__laasDbg.camera ?? null;
    if (!cam) return { error: 'no camera', dbg: Object.keys(window.__laasDbg) };
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    av.group.updateWorldMatrix(true, true);
    av.group.traverse((o) => {
      if (!o.isMesh || !o.geometry?.boundingBox) return;
      const bb = o.geometry.boundingBox;
      for (let k = 0; k < 8; k++) {
        const p = new o.position.constructor(
          k & 1 ? bb.max.x : bb.min.x,
          k & 2 ? bb.max.y : bb.min.y,
          k & 4 ? bb.max.z : bb.min.z,
        ).applyMatrix4(o.matrixWorld).project(cam);
        const sx = (p.x * 0.5 + 0.5) * 1280, sy = (-p.y * 0.5 + 0.5) * 720;
        if (sx < x0) x0 = sx; if (sx > x1) x1 = sx;
        if (sy < y0) y0 = sy; if (sy > y1) y1 = sy;
      }
    });
    if (x1 < x0) return null;
    return { x0: Math.max(0, Math.round(x0)), y0: Math.max(0, Math.round(y0)), x1: Math.min(1279, Math.round(x1)), y1: Math.min(719, Math.round(y1)) };
  });
  console.log('avatar bbox', JSON.stringify(box));
  if (!box || box.error) { console.log('no bbox — abort'); process.exit(0); }

  for (const v of VARIANTS) {
    const r = await page.evaluate(async (fill) => {
      const av = window.terrafront.meAvatar;
      const mats = new Set();
      av.group.traverse((o) => { if (o.isMesh && o.material?.emissive && o.material?.color) mats.add(o.material); });
      for (const m of mats) { m.emissive.copy(m.color).multiplyScalar(fill); m.emissiveIntensity = 1; }
      await window.__laas.settle?.(15);
      return { mats: mats.size };
    }, Number(v));
    const f = `shots/avgrey_h${String(HOUR).replace('.', 'p')}_f${String(v).replace('.', 'p')}.png`;
    await page.screenshot({ path: f });
    console.log(`fill=${v.padEnd(6)} mats=${r.mats} ${JSON.stringify(await measure(f, box))} ${f}`);
  }
} finally {
  await browser.close();
}
