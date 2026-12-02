/**
 * Moon albedo map audit (P250): does the NASA LRO texture actually reach the
 * disc? Aims the camera at the moon with the crosshair hidden, then flips
 * `setMoonMap(false/true)` on the SAME frame — any pixel difference outside
 * the HUD is the map rendering. Also dumps the boot log line and zooms the
 * disc so the maria (dark patches) can be judged by eye.
 *
 *   node tools/probe-moon-map.mjs [stamp]
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run1';
const DAY = Number(process.env.DAY ?? 207);
const HOURS = Number(process.env.HOURS ?? 21);

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(120000);
const logs = [];
page.on('console', (m) => logs.push(m.text().slice(0, 160)));
page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message.slice(0, 200)));

await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined,
  { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => { window.__laas.onTimePacket = () => {}; });

const g = await page.evaluate(async ({ hours, day }) => {
  const dbg = window.__laasDbg;
  dbg.dayNight.speed = 0;
  dbg.dayNight.dayOfYear = day;
  dbg.dayNight.latitudeDeg = 12;
  await window.__laas.setTimeOfDay(hours);
  await window.__laas.settle?.(50);
  const ss = dbg.sunSky;
  const az = (Math.atan2(ss.moonDirWorld.z, ss.moonDirWorld.x) * 180) / Math.PI;
  const el = (Math.asin(ss.moonDirWorld.y) * 180) / Math.PI;
  const me = window.terrafront.me;
  window.__laas.setPose?.({
    p: [me.x, me.y + 2, me.z],
    yaw: ((270 - az) * Math.PI) / 180,
    pitch: (-Math.PI / 2) * (el / 90),
  });
  // hide the crosshair + HUD so the disc is unobstructed
  for (const id of ['crosshair', 'hud', 'panel']) {
    const e = document.getElementById(id);
    if (e) e.style.display = 'none';
  }
  await window.__laas.settle?.(120);
  return { az: +az.toFixed(1), el: +el.toFixed(1), illum: +ss.moonIllum.toFixed(3), phase: +ss.moonPhase.toFixed(3) };
}, { hours: HOURS, day: DAY });

const texStatus = await page.evaluate(async () => {
  const r = await fetch('/tex/moon_1024.jpg', { method: 'HEAD' });
  return { status: r.status, len: r.headers.get('content-length') };
});

const files = {};
for (const mode of ['off', 'on']) {
  await page.evaluate(async (on) => {
    window.__laasDbg.sunSky.atmosphere.setMoonMap(on, 1);
    await window.__laas.settle?.(40);
  }, mode === 'on');
  await page.waitForTimeout(350);
  const f = `shots/moonmap_${mode}_${stamp}.png`;
  await page.screenshot({ path: f });
  files[mode] = f;
}
await page.evaluate(() => window.__laasDbg.sunSky.atmosphere.setMoonMap(true, 1));

// disc-centred zoom on the 'on' frame
const { data, info } = await sharp(files.on).raw().toBuffer({ resolveWithObject: true });
let best = -1, bx = 0, by = 0;
for (let y = 80; y < info.height - 120; y++) {
  for (let x = 200; x < info.width - 200; x++) {
    const i = (y * info.width + x) * 3;
    const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (l > best) { best = l; bx = x; by = y; }
  }
}
await sharp(files.on)
  .extract({ left: Math.max(0, bx - 40), top: Math.max(0, by - 40), width: 80, height: 80 })
  .resize(640)
  .png()
  .toFile(`shots/moonmap_zoom_${stamp}.png`);

// A/B difference inside a disc-sized box around the moon
const box = { left: Math.max(0, bx - 24), top: Math.max(0, by - 24), width: 48, height: 48 };
const a = await sharp(files.off).extract(box).raw().toBuffer();
const b = await sharp(files.on).extract(box).raw().toBuffer();
let sum = 0, mx = 0;
for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; if (d > mx) mx = d; }

console.log(JSON.stringify({ ...g, texStatus, moonAt: [bx, by], diffMean: +(sum / a.length).toFixed(2), diffMax: mx, file: files.on }));
console.log('[logs]', JSON.stringify(logs.filter((l) => /lunar|moon|error/i.test(l)).slice(0, 6)));
await browser.close();
