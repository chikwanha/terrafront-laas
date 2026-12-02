// P262 live probe: measure the LOCAL player's predicted-position speed wobble
// while walking at constant input, plus the authority-truth gap that the
// correction low-pass keeps closing. Ideal constant walk: speed CV ~0.
// Stutter shows up as high-frequency speed ripples (correction tugs).
import { chromium } from 'playwright';

const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';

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
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  const play = await page.$('#play');
  if (play) await play.click();
  await page.mouse.move(640, 360);
  await page.waitForTimeout(4000);

  // Open ground, then walk straight forward for ~3.5 s recording every frame.
  await page.evaluate(() => window.terrafront.teleport(30, 40));
  await page.waitForTimeout(1500);

  await page.keyboard.down('w');
  await page.waitForTimeout(500); // let acceleration settle
  await page.evaluate(() => {
    window.__mv = [];
    const rec = () => {
      const me = window.terrafront.me;
      const truth = window.terrafront.net.players.get(window.terrafront.net.id);
      window.__mv.push({
        t: performance.now(),
        x: me.x, z: me.z, vx: me.vx, vz: me.vz,
        tx: truth ? truth.x : NaN, tz: truth ? truth.z : NaN,
      });
      window.__mvRaf = requestAnimationFrame(rec);
    };
    window.__mvRaf = requestAnimationFrame(rec);
  });
  await page.waitForTimeout(3000);
  await page.keyboard.up('w');
  await page.evaluate(() => cancelAnimationFrame(window.__mvRaf));

  const out = await page.evaluate(() => window.__mv);
  // Frame-to-frame predicted speed (m/s) + truth gap distance.
  const speeds = [];
  const gaps = [];
  for (let i = 1; i < out.length; i++) {
    const dt = (out[i].t - out[i - 1].t) / 1000;
    if (dt <= 0 || dt > 0.1) continue;
    speeds.push(Math.hypot(out[i].x - out[i - 1].x, out[i].z - out[i - 1].z) / dt);
    gaps.push(Math.hypot(out[i].tx - out[i].x, out[i].tz - out[i].z));
  }
  const sorted = [...speeds].sort((a, b) => a - b);
  const q = (a, p) => a[Math.floor(p * (a.length - 1))];
  const med = q(sorted, 0.5);
  // high-frequency ripple: |v[i]-v[i-1]| RMS after removing slow trend (median filter over 30)
  const ripple = [];
  for (let i = 1; i < speeds.length; i++) ripple.push(Math.abs(speeds[i] - speeds[i - 1]));
  ripple.sort((a, b) => a - b);
  const gapsSorted = [...gaps].sort((a, b) => a - b);

  console.log('frames analyzed:', speeds.length);
  console.log('predicted speed m/s p05/p50/p95:', q(sorted, 0.05).toFixed(2), med.toFixed(2), q(sorted, 0.95).toFixed(2));
  console.log('speed CV (p95-p05)/p50:', ((q(sorted, 0.95) - q(sorted, 0.05)) / med).toFixed(3));
  console.log('frame-to-frame |dv| RMS-ish p50/p95 m/s:', q(ripple, 0.5).toFixed(3), q(ripple, 0.95).toFixed(3));
  console.log('truth-gap distance m p50/p95/max:', q(gapsSorted, 0.5).toFixed(2), q(gapsSorted, 0.95).toFixed(2), gapsSorted[gapsSorted.length - 1].toFixed(2));
  console.log('errors:', errors.length ? errors : 'none');
} finally {
  await browser.close();
}
