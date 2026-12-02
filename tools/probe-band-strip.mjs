// P271c: stop counting black pixels (auto-exposure makes the count incomparable
// across variants) and dump the actual sRGB values of a vertical strip straddling
// the horizon ribbon. Per-row mean over x in [850,950] at 18h, locked exposure.
// Usage: node tools/probe-band-strip.mjs [QS...]
import { chromium } from 'playwright';
import sharp from 'sharp';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HOUR = Number(process.env.HOUR ?? 18.0);
const VARIANTS = process.argv.slice(2);

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

async function rows(file) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  const out = [];
  for (let y = 316; y < 380; y++) {
    let r = 0, g = 0, b = 0, n = 0, nblk = 0;
    for (let x = 850; x < 950; x++) {
      const i = (y * info.width + x) * ch;
      r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
      if (data[i] < 14 && data[i + 1] < 14 && data[i + 2] < 14) nblk++;
    }
    out.push([y, Math.round(r / n), Math.round(g / n), Math.round(b / n), nblk]);
  }
  return out;
}

try {
  for (const qs of VARIANTS) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.goto(`http://127.0.0.1:8791/${qs}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.bringToFront();
      await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
      try { const q = await page.$('#play'); if (q) await q.click({ timeout: 5000 }); } catch {}
      await page.evaluate(async (hour) => {
        window.__laas.onTimePacket = () => {};
        window.__laasDbg.dayNight.speed = 0;
        window.__laasDbg.dayNight.dayOfYear = 207;
        window.__laasDbg.dayNight.latitudeDeg = 12;
        window.terrafront.freezeTruth(true);
        window.terrafront.teleport(200, 200);
        await window.__laas.setTimeOfDay(hour);
        await window.__laas.settle?.(35);
        await window.__laas.setPose?.({ p: [200, 3, 200], yaw: 1.6, pitch: 0.02 });
        await window.__laas.settle?.(25);
      }, HOUR);
      const f = `shots/p271c_${(qs || 'base').replace(/[^a-z0-9]/gi, '_')}.png`;
      await page.screenshot({ path: f });
      const rr = await rows(f);
      const black = rr.reduce((a, r) => a + r[4], 0);
      console.log(`\n### QS="${qs}"  blackPx(100col)=${black}`);
      for (const [y, r, g, b, nb] of rr) {
        const bar = '#'.repeat(Math.min(60, Math.round((r + g + b) / 3)));
        console.log(`  y=${y} rgb(${String(r).padStart(3)},${String(g).padStart(3)},${String(b).padStart(3)}) blk=${String(nb).padStart(3)} ${bar}`);
      }
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
