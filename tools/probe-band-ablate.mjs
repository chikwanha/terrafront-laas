// P271: compact ablation scorer for the dusk horizon ribbon. One line per
// variant: black pixel count inside the ribbon rect. (An earlier batch was
// invalid because a debug LUT view hijacked the background — always confirm a
// non-zero count for the base variant first.)
import { chromium } from 'playwright';
import sharp from 'sharp';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const QS = process.argv.slice(2);
const HOUR = Number(process.env.HOUR ?? 18);
const browser = await chromium.launch({ headless: false, executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
async function scan(file) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels; let n = 0, x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
  for (let y = 320; y < 376; y++) for (let x = 700; x < 1160; x++) {
    const i = (y * info.width + x) * ch;
    if (data[i] < 14 && data[i+1] < 14 && data[i+2] < 14) { n++; if (x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y; }
  }
  return { n, bbox: n ? [x0, y0, x1, y1] : null };
}
try {
  for (const qs of QS) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.goto(`http://127.0.0.1:8791/${qs}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.bringToFront();
      await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
      try { const q = await page.$('#play'); if (q) await q.click({ timeout: 5000 }); } catch {}
      await page.evaluate(async (HOUR) => {
        window.__laas.onTimePacket = () => {};
        window.__laasDbg.dayNight.speed = 0;
        window.__laasDbg.dayNight.dayOfYear = 207;
        window.__laasDbg.dayNight.latitudeDeg = 12;
        window.terrafront.freezeTruth(true);
        window.terrafront.teleport(200, 200);
        await window.__laas.setTimeOfDay(HOUR);
        await window.__laas.settle?.(35);
        await window.__laas.setPose?.({ p: [200, 3, 200], yaw: 1.6, pitch: 0.02 });
        await window.__laas.settle?.(25);
      }, HOUR);
      const f = `shots/p271ab_${(qs || 'base').replace(/[^a-z0-9]/gi, '_')}.png`;
      await page.screenshot({ path: f });
      console.log(`${qs.padEnd(34)} ${JSON.stringify(await scan(f))}`);
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
