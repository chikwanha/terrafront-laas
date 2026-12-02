// P279e: one page, alternating toggles, median of repeated measurements.
// Earlier passes compared the SAME scene across different page loads and got
// 27 fps vs 45 fps for the same configuration — the browser/GPU state drifts.
// Only an in-page A/B, repeated and median-ed, is comparable.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const measure = (page, ms = 3500) => page.evaluate((dur) => new Promise((resolve) => {
  const t0 = performance.now();
  let frames = 0;
  const step = () => {
    frames++;
    if (performance.now() - t0 < dur) requestAnimationFrame(step);
    else {
      const el = performance.now() - t0;
      resolve(+(el / frames).toFixed(2));
    }
  };
  requestAnimationFrame(step);
}), ms);

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return +s[Math.floor(s.length / 2)].toFixed(2);
};

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  // THE trap that invalidated a day of numbers: __laas.ready is the MAIN MENU.
  // Every frame timed before this click is the title-card backdrop.
  await page.click('#play');
  await page.waitForTimeout(3000);

  const set = (what, on) => page.evaluate(([w, o]) => {
    const d = window.__laasDbg;
    if (w === 'grass') d.grassRing.group.visible = o;
    if (w === 'forests') d.forests.group.visible = o;
    if (w === 'water') d.water.group.visible = o;
  }, [what, on]);

  // cascades 4/3/2/1/0 — the panel's own vegetation-shadow budget knob
  const rounds = { base: [], casc3: [], casc2: [], casc1: [], casc0: [], forests: [] };
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => {
      const d = window.__laasDbg;
      d.grassRing.group.visible = true;
      d.forests.group.visible = true;
      d.water.group.visible = true;
    });
    await page.waitForTimeout(700);
    rounds.base.push(await measure(page));

    for (const n of [3, 2, 1, 0]) {
      await page.evaluate((c) => { window.__laasDbg.forests.setCasterCascades(c); }, n);
      await page.waitForTimeout(900);
      rounds[`casc${n}`].push(await measure(page));
    }

    await set('forests', false);
    await page.waitForTimeout(700);
    rounds.forests.push(await measure(page));

    await page.evaluate(() => {
      const d = window.__laasDbg;
      d.grassRing.group.visible = true;
      d.forests.group.visible = true;
      d.forests.setCasterCascades(4);
    });
    await page.waitForTimeout(600);
  }

  const base = median(rounds.base);
  console.log('frame ms (median of 3, same page, alternating)\n');
  for (const [k, v] of Object.entries(rounds)) {
    const ms = median(v);
    const delta = k === 'base' ? 0 : +(base - ms).toFixed(2);
    console.log(`  ${k.padEnd(13)} ${String(ms).padStart(6)} ms  ${k === 'base' ? '' : `(−${delta} ms when off)`}`);
  }
} finally {
  await browser.close();
}
