/**
 * FPS sanity probe: is `?preset=low` slower than the bare URL?
 *
 *   node tools/probe-fps.mjs
 *
 * Answer on this build: NO. `src/main.ts` forces `params.preset = 'low'`
 * unconditionally (the baked heightmap is 2048²), so the query param is a
 * no-op — both URLs run the same grid. Measured numbers are printed side by
 * side so a real regression can be told apart from the machine's TDR flake.
 */
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const CASES = ['/?', '/?preset=low'];
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 3);

async function run(path) {
  const browser = await chromium.launch({
    channel: 'chromium',
    headless: false,
    // Chrome throttles rAF on occluded/backgrounded windows — with the IDE in
    // front the automation window reported 4–6 fps no matter what the build
    // was. These flags keep it at full rate so the number means something.
    args: [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1024, height: 576 } });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 160)}`));
  await page.goto(`${URL_BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  for (let i = 0; i < 300; i++) {
    if (await page.evaluate(() => Boolean(window.__laas?.ready))) break;
    await page.waitForTimeout(400);
  }
  await page.click('#play');
  await page.waitForTimeout(1200);
  await page.mouse.click(512, 300);
  const samples = [];
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(700);
    const s = await page.evaluate(() => ({
      fps: window.__laas?.stats?.fps ?? null,
      frameMs: window.__laas?.stats?.frameMs ?? null,
      preset: window.__laas?.params?.preset ?? null,
      err: window.__laas?.error ?? null,
      tris: window.__laas?.stats?.tris ?? null,
    }));
    samples.push(s);
    if (s.err) break;
  }
  await browser.close();
  return { path, samples, errors: errors.slice(0, 5) };
}

let out = null;
for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
  try {
    const results = [];
    for (const p of CASES) results.push(await run(p));
    const broken = results.some((r) =>
      r.samples.some((s) => s.err) || r.samples.length === 0 || r.samples.every((s) => s.fps == null),
    );
    out = { ok: !broken, attempt, results };
    if (!broken) break;
  } catch (e) {
    out = { ok: false, attempt, err: String(e).slice(0, 200) };
  }
  await new Promise((r) => setTimeout(r, 1500));
}
console.log(JSON.stringify(out, null, 2));
if (!out?.ok) process.exit(1);
