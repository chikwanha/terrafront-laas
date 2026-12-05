/** P347 诊断：粒子到底有没有被画出来（?partdbg=1 绿色大四边形），纯数值。 */
import { chromium } from 'playwright';
import sharp from 'sharp';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const browser = await chromium.launch({ headless: false, executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  for (const dbg of [process.argv[2] ?? '1']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto(`${BASE}/?preset=low&seed=1&partdbg=${dbg}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
    await page.click('#play');
    await page.waitForTimeout(2600);
    if (dbg === '3') {
      const set = async (k, v) => page.evaluate(({ k, v }) => {
        const el = document.querySelector(`input[data-key="${k}"]`);
        el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true }));
      }, { k, v });
      await set('dn.speed', 0); await set('dn.hours', 23); await set('torch.dust', 4);
      await page.keyboard.press('f');
      await page.evaluate(() => { window.terrafront.controls.pitch = 0.55; });
      await page.waitForTimeout(1600);
    }
    const buf = await page.screenshot({ clip: { x: 120, y: 40, width: 1040, height: 620 } });
    const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    let green = 0, red = 0, bright = 0, n = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (g > 60 && g > r * 1.5 && g > b * 1.5) green++;
      if (r > 60 && r > g * 1.5 && r > b * 1.5) red++;
      if (r + g + b > 600) bright++;
      n++;
    }
    console.log(`partdbg=${dbg}  绿色 ${(green / n * 100).toFixed(3)}%  红色 ${(red / n * 100).toFixed(3)}%  高亮 ${(bright / n * 100).toFixed(3)}%`);
    await page.close();
  }
} finally { await browser.close(); }
