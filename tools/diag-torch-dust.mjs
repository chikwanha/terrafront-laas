/** P347 诊断：确认锥体描述符是否真的进了粒子材质；纯数值，不看图。 */
import { chromium } from 'playwright';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const browser = await chromium.launch({ headless: false, executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', (m) => { if (m.type() === 'error') console.log('ERR', m.text().slice(0, 160)); });
  await page.goto(`${BASE}/?preset=low&seed=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.click('#play');
  await page.waitForTimeout(2600);
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });
    document.dispatchEvent(new Event('pointerlockchange'));
  });
  const setRow = async (k, v) => page.evaluate(({ k, v }) => {
    const el = document.querySelector(`input[data-key="${k}"]`);
    el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true }));
  }, { k, v });
  await setRow('dn.speed', 0); await setRow('dn.hours', 23);
  await page.keyboard.press('f');
  await page.evaluate(() => { window.terrafront.controls.pitch = 0.55; });
  await page.waitForTimeout(1500);
  await setRow('torch.dust', 4);
  await page.waitForTimeout(1200);

  const info = await page.evaluate(() => {
    const d = window.__laasDbg;
    const out = { counters: d?.engine?.stats?.counters, particles: null, beam: window.__tf.beam };
    d?.engine?.scene?.traverse((o) => {
      if (o.isInstancedMesh && o.count > 100000) {
        const u = o.userData.torchDust;
        out.particles = {
          count: o.count, visible: o.visible, renderOrder: o.renderOrder,
          hasEmissiveNode: Boolean(o.material.emissiveNode),
          transparent: o.material.transparent,
          u: u ? {
            level: u.level.value, tan: u.tan.value, len: u.len.value, scale: u.scale,
            apex: u.apex.value.toArray(), axis: u.axis.value.toArray(),
          } : null,
        };
      }
    });
    return out;
  });
  console.log(JSON.stringify(info, (k, v) => typeof v === 'number' ? +v.toFixed(4) : v, 2));
} finally {
  await browser.close();
}
