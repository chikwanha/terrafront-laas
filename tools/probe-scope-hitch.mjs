/**
 * P436 diagnosis round 3: sample cpu.updateMs100 / cpu.submitMs100 +
 * PipelineWatch events around rifle scope toggles. Attributes the multi-second
 * freeze to game JS (update) vs three/WebGPU (submit = lazy pipeline compile).
 * Usage: node tools/run-probe.mjs 180 node tools/probe-scope-hitch.mjs
 */
import { chromium } from 'playwright';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C://Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await chromium.launch({
  executablePath: CHROME, headless: false,
  args: ['--no-sandbox','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--ignore-gpu-blocklist','--enable-unsafe-webgpu','--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  page.on('console', (m) => { const t = m.text(); if (/PIPELINE|pipeline/i.test(t)) console.log('[console]', t.slice(0, 200)); });
  await page.goto(`${BASE}/?td=0&v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2000);
  await page.bringToFront();
  await page.evaluate(() => {
    window.__frames = [];
    window.__tag = (s) => window.__frames.push({ tag: s, t: performance.now() });
    let last = performance.now();
    const tick = (now) => {
      const st = window.__laas.stats;
      const c = st?.counters ?? {};
      window.__frames.push({ t: now, dt: now - last,
        upd: (c['cpu.updateMs100'] ?? 0) / 100, sub: (c['cpu.submitMs100'] ?? 0) / 100,
        draws: st?.drawCalls ?? -1 });
      last = now;
      if (window.__frames.length < 20000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.evaluate(() => { window.terrafront.freezeTruth(true); window.__tag('freeze'); });
  await page.keyboard.press('Digit2');
  await page.waitForTimeout(2300);
  await page.bringToFront();
  await page.evaluate(() => {
    const c = window.terrafront.controls;
    const canvas = document.querySelector('#app canvas');
    c.adsToggle = true;
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
  });
  await page.waitForFunction(() => window.terrafront.controls.aiming, null, { timeout: 15000 });
  await page.waitForTimeout(600);
  await page.bringToFront();
  await page.evaluate(() => window.__tag('ads'));
  for (let i = 1; i <= 2; i++) {
    await page.evaluate((n) => window.__tag('enter' + n), i);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(() => Boolean(window.terrafront.scope?.().scoped), null, { timeout: 30000 });
    await page.evaluate((n) => window.__tag('entered' + n), i);
    await page.waitForTimeout(2000);
    await page.bringToFront();
    await page.evaluate((n) => window.__tag('exit' + n), i);
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => Boolean(!window.terrafront.scope?.().scoped), null, { timeout: 30000 });
    await page.evaluate((n) => window.__tag('exited' + n), i);
    await page.waitForTimeout(2000);
    await page.bringToFront();
  }
  await page.evaluate(() => window.__tag('done'));
  await page.waitForTimeout(600);
  const frames = await page.evaluate(() => window.__frames);
  let lastTag = 'start';
  for (const f of frames) {
    if (f.tag) { lastTag = f.tag; continue; }
    if (f.dt > 200) console.log(`[${lastTag}] dt=${f.dt.toFixed(0)}ms update=${f.upd.toFixed(1)}ms submit=${f.sub.toFixed(1)}ms draws=${f.draws}`);
  }
  const dts = frames.filter((f) => !f.tag).map((f) => f.dt).sort((a, b) => a - b);
  console.log(`frames=${dts.length} median=${dts[Math.floor(dts.length/2)]?.toFixed(1)}ms p90=${dts[Math.floor(dts.length*0.9)]?.toFixed(1)}ms`);
  process.exit(0);
} catch (e) { console.log('PROBE ERR', e.message); process.exit(1); }
finally { await browser.close(); }
