// P271: is the ribbon a sky artefact (only at dusk) or a surface that is merely
// unlit at dusk? Crop the same world direction at noon and at 18h.
import { chromium } from 'playwright';
import sharp from 'sharp';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HOURS = (process.env.HOURS ?? '12,17,18').split(',').map(Number);
const browser = await chromium.launch({ headless: false, executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto('http://127.0.0.1:8791/?lockexp=1', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  try { const q = await page.$('#play'); if (q) await q.click({ timeout: 5000 }); } catch {}
  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    window.__laasDbg.dayNight.speed = 0;
    window.__laasDbg.dayNight.dayOfYear = 207;
    window.__laasDbg.dayNight.latitudeDeg = 12;
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(200, 200);
    await window.__laas.setPose?.({ p: [200, 3, 200], yaw: 1.6, pitch: 0.02 });
    await window.__laas.settle?.(25);
  });
  for (const h of HOURS) {
    await page.evaluate(async (hour) => {
      await window.__laas.setTimeOfDay(hour);
      await window.__laas.settle?.(30);
    }, h);
    const f = `shots/p271h_${h}.png`;
    await page.screenshot({ path: f });
    await sharp(f).extract({ left: 540, top: 300, width: 640, height: 80 })
      .resize({ width: 1280, height: 160, kernel: 'nearest' }).png()
      .toFile(`shots/p271h_${h}_zoom.png`);
    console.log('saved', f);
  }
} finally { await browser.close(); }
