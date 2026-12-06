/** P300/P301 end-to-end: join gating + F1 render tiers, in a real browser.
 *
 * Headed real Chrome (headless has no WebGPU adapter on this machine — see the
 * redline in AGENT.md). Uses http://127.0.0.1:8791: localhost is a secure
 * context, so `navigator.gpu` is there without the self-signed cert dance.
 *
 * 1. the boot overlay covers the start card while the world builds
 * 2. the client is NOT in the room before `#play` is clicked (P300 join gate)
 * 3. clicking it claims a seat: our id shows up in the snapshots
 * 4. `#qa-tier` has exactly 3 options and moving it changes the live levers
 *    (csm.maxFar / pixel ratio) and persists to localStorage
 */
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8791';
const fails = [];
const ok = (cond, label, extra = '') => {
  if (cond) console.log(`[tier] ok   ${label}${extra ? ` — ${extra}` : ''}`);
  else { console.log(`[tier] FAIL ${label}${extra ? ` — ${extra}` : ''}`); fails.push(label); }
};

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

console.log('[tier] loading', BASE);
await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 90000 });
const boot = await page.evaluate(() => {
  const b = document.getElementById('boot');
  return { exists: !!b, hidden: b?.hidden ?? null, display: b ? getComputedStyle(b).display : null, z: b ? getComputedStyle(b).zIndex : null };
});
ok(boot.exists && boot.display !== 'none', 'boot overlay covers the start card while loading', JSON.stringify(boot));

await page.waitForFunction(() => Boolean(window.__laas?.ready || window.__laas?.error), null, { timeout: 260000 });
const pre = await page.evaluate(() => {
  const t = window.terrafront;
  return {
    err: window.__laas?.error ?? null,
    label: document.getElementById('play')?.textContent ?? '',
    id: t?.net?.id ?? 0,
    inRoom: t ? t.net.players.has(t.net.id) : null,
    tier: document.getElementById('qa-tier')?.value ?? null,
    options: [...document.querySelectorAll('#qa-tier option')].map((o) => o.value),
  };
});
if (pre.err) { console.log('[tier] boot failed:', String(pre.err).slice(0, 200)); process.exit(2); }
ok(pre.label.includes('进入'), 'card turns into 进入战场 after boot', pre.label);
ok(pre.id > 0, 'hello assigned a client id before entering', `id=${pre.id}`);
ok(pre.inRoom === false, 'client is NOT in the room before clicking play');
ok(pre.options.join(',') === 'high,mid,low', 'F1 has exactly 3 render tiers', pre.options.join(','));
ok(pre.tier === 'high', 'default tier is high', String(pre.tier));

await page.locator('#play').click();
await page.waitForSelector('#hud:not(.hidden)', { timeout: 15000 });
const joined = await page.waitForFunction(() => {
  const t = window.terrafront;
  return t.net.players.has(t.net.id);
}, null, { timeout: 20000 }).then(() => true).catch(() => false);
ok(joined, 'clicking play put our id into the room snapshots');

const readLevers = () => page.evaluate(() => ({
  csmFar: window.__laasDbg?.shadowRig?.csm?.maxFar ?? null,
  dpr: window.__laasDbg?.engine?.renderer?.getPixelRatio?.() ?? null,
  resSlider: document.querySelector('input[data-key="res.scale"]')?.value ?? null,
  resInfo: document.getElementById('qa-res-info')?.textContent ?? '',
  storedTier: localStorage.getItem('laas.renderTier'),
  storedRes: localStorage.getItem('laas.resScale'),
}));
/** The panel starts hidden (F1 toggles it), so drive the select from JS. */
const setTier = (t) => page.evaluate((v) => {
  const sel = document.getElementById('qa-tier');
  sel.value = v;
  sel.dispatchEvent(new Event('change'));
}, t);
const dragRes = (pct) => page.evaluate((v) => {
  const el = document.querySelector('input[data-key="res.scale"]');
  el.value = String(v);
  el.dispatchEvent(new Event('input'));
}, pct);

const high = await readLevers();
await setTier('low');
await page.waitForTimeout(500);
const low = await readLevers();
await setTier('mid');
await page.waitForTimeout(500);
const mid = await readLevers();
const rows = await page.evaluate(() => ({
  cast: document.querySelector('input[data-key="veg.castCascades"]')?.value,
  lod: document.querySelector('input[data-key="veg.lodScale"]')?.value,
  res: document.querySelector('input[data-key="res.scale"]')?.value,
  info: document.getElementById('qa-tier-info')?.textContent ?? '',
}));

ok(high.csmFar === 3200, 'high tier shadow budget', String(high.csmFar));
ok(low.csmFar === 900, 'low tier shadow budget', String(low.csmFar));
ok(mid.csmFar === 1700, 'mid tier shadow budget', String(mid.csmFar));
ok(Number(high.resSlider) === 100, 'high tier renders at 100%', String(high.resSlider));
ok(Number(mid.resSlider) === 85, 'mid tier renders at 85%', String(mid.resSlider));
ok(Number(low.resSlider) === 70, 'low tier renders at 70%', String(low.resSlider));
ok(low.dpr < mid.dpr && mid.dpr < high.dpr, 'every tier step really shrinks the buffer',
  `${high.dpr} > ${mid.dpr} > ${low.dpr}`);
ok(/\d+×\d+ → 渲染 \d+×\d+（\d+%）/.test(high.resInfo), 'resolution line reads 画面 → 渲染 px', high.resInfo);
ok(low.storedTier === 'low' || mid.storedTier === 'mid', 'tier choice persisted', String(mid.storedTier));

// Manual override: one drag, independent of the preset, and it survives reload
// on its own key (localStorage, never the room-shared debug-settings.json).
await dragRes(55);
await page.waitForTimeout(300);
const manual = await readLevers();
ok(Number(manual.resSlider) === 55 && manual.storedRes === '0.55', 'manual 55% persists', JSON.stringify(manual.storedRes));
ok(Math.abs(manual.dpr - high.dpr * 0.55) < 1e-3, 'manual scale drives the pixel ratio', `${manual.dpr} vs ${high.dpr * 0.55}`);
ok(manual.resInfo.includes('55%'), 'line reports the manual scale', manual.resInfo);
// Picking a tier is one click for the whole preset — it overwrites the drag.
await setTier('mid');
await page.waitForTimeout(300);
const afterTier = await readLevers();
ok(Number(afterTier.resSlider) === 85, 'a tier change resets resolution to its preset', String(afterTier.resSlider));
ok(Number(rows.cast) === 2 && Number(rows.lod) === 0.85, 'slider rows mirror the mid tier', JSON.stringify(rows));
console.log('[tier] info line:', rows.info);
console.log('[tier] res line:', high.resInfo, '|', manual.resInfo);

await page.screenshot({ path: '.shots/20261206_tier_mid.png' });
// Visual check of the new group: open the F1 panel and shoot it.
await page.keyboard.press('F1');
await page.waitForTimeout(400);
const panelOpen = await page.evaluate(() => !document.getElementById('qa-panel')?.classList.contains('hidden'));
ok(panelOpen, 'F1 opens the panel');
await page.screenshot({ path: '.shots/20261206_tier_panel.png', clip: { x: 940, y: 0, width: 340, height: 720 } });
if (errors.length) console.log('[tier] console errors:', errors.slice(0, 5).join(' | '));
ok(errors.length === 0, 'no console errors');

await browser.close();
console.log(fails.length ? `[tier] FAILED: ${fails.join('; ')}` : '[tier] PASS');
process.exit(fails.length ? 1 : 0);
