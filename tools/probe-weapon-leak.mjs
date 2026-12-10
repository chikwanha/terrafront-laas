// P432: does a weapon swap leak GPU materials?
// KPI = number of DISTINCT materials reachable from the scene graph, sampled
// after each of 7 swaps (Digit4/3/2/1 cycled 1.75x). Swap keypresses are 2.6 s
// apart: a swap owns the hands for 1.95 s and the server refuses faster ones
// (probe-weapon-preload.mjs lesson). The swap is verified through /health's
// roster `weapon` so a refused request cannot be mistaken for a sample.
// Geometries are counted as the CONTROL arm: Mesh.clone shares the template's
// geometry, so geometry must stay flat in BOTH arms — if it moves, the probe
// itself is broken.
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 140)));

await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(3000);

const count = () => page.evaluate(() => {
  const scene = window.__laasDbg.engine.scene;
  const mats = new Set(), geos = new Set();
  scene.traverse((o) => {
    const m = o.material;
    if (!m) return;
    if (Array.isArray(m)) m.forEach((x) => x && mats.add(x));
    else mats.add(m);
    if (o.geometry) geos.add(o.geometry);
  });
  const tf = window.__tf;
  return { mats: mats.size, geos: geos.size, shadowLive: tf?.selfShadowLive ?? null };
});

const samples = [{ phase: 'boot', ...await count() }];
console.log('KPI: mats/geos must stay flat (scene-reachable, per-weapon sets are constants);');
console.log('     shadowLive (P432 counter) must return to its boot value after each cycle and NEVER grow.');
const SLOTS = ['Digit4', 'Digit3', 'Digit2', 'Digit1'];
for (let i = 0; i < 7; i++) {
  await page.keyboard.press(SLOTS[i % 4]);
  await page.waitForTimeout(2600);
  const weapon = await (await fetch(`${BASE}/health`)).json();
  const roster = Object.values(weapon.roster ?? weapon.players ?? {})[0] ?? {};
  samples.push({ phase: `swap${i + 1}:${roster.weapon ?? '?'}`, ...await count() });
}
for (const s of samples) console.log(JSON.stringify(s));
writeFileSync('.shots/p432-leak.json', JSON.stringify(samples, null, 1));
await browser.close();
