/**
 * Visual A/B of "far cascades get no vegetation casters" (?vegcast=2).
 *
 * Same page, same camera: screenshot with the cascade-2/3 caster meshes visible
 * and hidden (`userData.vegCascade >= 2`, P301 tags). This shows exactly what
 * the +1.2 ms costs — if the two frames are indistinguishable, dropping them is
 * free frame time.
 *
 * Run: node tools/probe-vegcast-ab.mjs
 * Env: X/Z/YAW/PITCH (camera), OUT (prefix)
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

const URL_BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const VW = Number(process.env.VW ?? 1600);
const VH = Number(process.env.VH ?? 900);
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = process.env.OUT ?? 'vegcast';

mkdirSync('.shots', { recursive: true });

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: VW, height: VH } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });

  await page.goto(`${URL_BASE}/`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);
  await page.click('#play');
  await page.waitForTimeout(600);
  await page.mouse.click(Math.round(VW / 2), Math.round(VH / 2));
  const SUNH = Number(process.env.SUNH ?? 10);
  await page.evaluate((h) => {
    window.terrafront.net.sendTime({ h, s: 0, a: false });
    window.__laas.onTimePacket?.({ h, s: 0, lat: Number.NaN, d: Number.NaN, a: 0, az: Number.NaN, el: Number.NaN });
  }, SUNH);
  await page.waitForTimeout(4000);

  // A lake shore with trees behind it: tree shadows must read on grass there.
  const spot = await page.evaluate(() => {
    const hf = window.__laasDbg?.engine?.heightfield;
    const depthAt = (x, z) => hf.waterYAtCpu(x, z) - hf.heightAtCpu(x, z);
    let best = null;
    for (let r = 30; r < 220; r += 6) {
      for (let a = 0; a < 32; a++) {
        const th = (a / 32) * Math.PI * 2;
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        const dd = depthAt(x, z);
        if (dd < 0.2 || dd > 0.6) continue;
        let wet = 0;
        for (const [dx, dz] of [[15, 0], [-15, 0], [0, 15], [0, -15], [30, 0], [-30, 0]]) {
          if (depthAt(x + dx, z + dz) > 0.05) wet++;
        }
        if (!best || wet > best.wet) best = { x, z, wet };
      }
    }
    return best;
  });
  await page.evaluate(({ x, z }) => {
    window.terrafront.teleport(x, z);
    const c = window.terrafront.controls;
    c.orbitLatched = true;
    c.orbitYaw = 0.9;
    c.orbitPitch = 0.12;
  }, spot);
  await page.mouse.click(Math.round(VW / 2), Math.round(VH / 2));
  await page.waitForTimeout(9000);

  const setFar = (on) => page.evaluate((v) => {
    for (const o of window.__laasDbg.forests.group.children) {
      const c = o.userData?.vegCascade;
      if (typeof c === 'number' && c >= 2) o.visible = v;
    }
  }, on);

  await setFar(true);
  await page.waitForTimeout(1500);
  const a = `.shots/${OUT}-with-far.png`;
  await sharp(await page.screenshot()).toFile(a);

  await setFar(false);
  await page.waitForTimeout(1500);
  const b = `.shots/${OUT}-without-far.png`;
  await sharp(await page.screenshot()).toFile(b);
  await setFar(true);

  // diff map: red where they differ by > 6/255
  const [ia, ib] = await Promise.all([
    sharp(a).raw().toBuffer({ resolveWithObject: true }),
    sharp(b).raw().toBuffer({ resolveWithObject: true }),
  ]);
  const { width, height, channels } = ia.info;
  const diff = Buffer.alloc(width * height * 3);
  let changed = 0;
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    const d = Math.abs(ia.data[p] - ib.data[p]) + Math.abs(ia.data[p + 1] - ib.data[p + 1]) + Math.abs(ia.data[p + 2] - ib.data[p + 2]);
    const on = d > 18;
    if (on) changed++;
    diff[i * 3] = on ? 255 : Math.round(ia.data[p] * 0.25);
    diff[i * 3 + 1] = on ? 40 : Math.round(ia.data[p + 1] * 0.25);
    diff[i * 3 + 2] = on ? 40 : Math.round(ia.data[p + 2] * 0.25);
  }
  const c = `.shots/${OUT}-diff.png`;
  await sharp(diff, { raw: { width, height, channels: 3 } }).png().toFile(c);

  console.log(JSON.stringify({ a, b, diff: c, changedPct: +((changed / (width * height)) * 100).toFixed(2), errors }));
} finally {
  await browser.close();
}
