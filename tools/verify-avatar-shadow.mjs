/**
 * Verify the world-metric CSM bias (ShadowBias.ts) end to end from the real
 * page, no runtime patching:
 *   - dump each cascade's span/texel/bias/normalBias,
 *   - shoot the local soldier on bare ground (cast shadow must be welded to the
 *     feet and body-shaped) and on grass,
 *   - shoot a rugged low-sun view to look for acne at the new near cascades,
 *   - fps with the near-heavy splits vs ?csmsplit=practical (perf guard).
 *
 *   node tools/verify-avatar-shadow.mjs [stamp]
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const stamp = process.argv[2] ?? 'run';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=20,20', '--disable-background-timer-throttling'],
});

async function open(query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text()); });
  await page.goto(`${BASE}/${query}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(
    () => window.__laas && (window.__laas.ready || window.__laas.error != null),
    undefined, { timeout: 240000, polling: 300 },
  );
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.evaluate(async () => { await window.__laas.settle?.(60); });
  await page.evaluate(() => {
    window.__laas.onTimePacket = () => {};
    window.__laasDbg.dayNight.speed = 0;
  });
  return { page, errors };
}

async function cascadeTable(page) {
  return page.evaluate(() => {
    const csm = window.__laasDbg.shadowRig.csm;
    return csm.lights.map((l) => {
      const s = l.shadow;
      const c = s.camera;
      const span = c.right - c.left;
      const texel = span / s.mapSize.width;
      return {
        spanM: +span.toFixed(1),
        texelCm: +(texel * 100).toFixed(2),
        biasM: +(Math.abs(s.bias) * (c.far - c.near)).toFixed(3),
        normalBiasM: +s.normalBias.toFixed(3),
      };
    });
  });
}

async function fps(page, secs = 3) {
  return page.evaluate(async (s) => {
    const st = window.__laas.stats;
    const f0 = st.frame;
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, s * 1000));
    return +((st.frame - f0) / ((performance.now() - t0) / 1000)).toFixed(1);
  }, secs);
}

// ---- 1. bare ground: is the contact shadow there at all? -------------------
{
  const { page, errors } = await open(`?probe=1&lockexp=1&seed=1&ablate=${process.env.ABLATE ?? 'grass,particles'}`);
  await page.evaluate(async () => { await window.__laas.setTimeOfDay(15.6); });
  await page.mouse.move(640, 360);
  await page.mouse.move(640, 430, { steps: 6 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: `shots/avverify_bare_${stamp}.png` });
  console.log('[bare] cascades', JSON.stringify(await cascadeTable(page)));
  console.log('[bare] fps', await fps(page));
  console.log('[bare] errors', JSON.stringify(errors.slice(0, 3)));
  await page.close();
}

// ---- 2. normal play view, two sun angles + low-sun acne --------------------
{
  const { page, errors } = await open('?probe=1&lockexp=1&seed=1');
  for (const [h, tag] of [[15.6, 'pm'], [17.4, 'dusk'], [7.0, 'am']]) {
    await page.evaluate(async (hh) => { await window.__laas.setTimeOfDay(hh); }, h);
    await page.mouse.move(640, 360);
    await page.mouse.move(640, 430, { steps: 6 });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: `shots/avverify_${tag}_${stamp}.png` });
    // look up/out over the landscape for acne streaks
    await page.mouse.move(640, 360);
    await page.mouse.move(640, 240, { steps: 6 });
    await page.waitForTimeout(900);
    await page.screenshot({ path: `shots/avverify_${tag}_wide_${stamp}.png` });
  }
  console.log('[play] cascades', JSON.stringify(await cascadeTable(page)));
  console.log('[play] fps', await fps(page));
  console.log('[play] errors', JSON.stringify(errors.slice(0, 3)));
  await page.close();
}

// ---- 3. perf guard: near-heavy vs practical splits ------------------------
{
  const { page } = await open('?probe=1&lockexp=1&seed=1&csmsplit=practical');
  console.log('[practical] fps', await fps(page));
  await page.close();
}

await browser.close();
