/**
 * Boot timeline probe: how long does each boot stage take, and is the heaviest
 * one the 21 MB heightmap fetch or the scene build?
 *
 *   node tools/probe-boot-timeline.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const profile = `${process.env.TEMP ?? 'C:/Windows/Temp'}/tf-boot-profile`;
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(2)}s`;

const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11'],
});
const page = context.pages()[0] ?? await context.newPage();
page.setDefaultTimeout(240000);
const bootLogs = [];
page.on('console', (m) => { if (m.text().startsWith('[boot]')) bootLogs.push(m.text()); });
page.on('pageerror', (e) => bootLogs.push(`[pageerror] ${e.message}`));

console.log(`${stamp()} goto`);
await page.goto(`${BASE}/?probe=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
console.log(`${stamp()} domcontentloaded`);

// Snap the boot screen early — this is the thing being verified, not the scene.
const shot = `${process.cwd()}/.shots/boot-${Date.now()}.png`;
setTimeout(() => { void page.screenshot({ path: shot }).catch(() => {}); }, 4000);

// Poll the boot progress the app mirrors onto window.__laas.
const seen = [];
let last = '';
let ready = false;
while (Date.now() - t0 < 240000) {
  const s = await page.evaluate(() => ({
    p: window.__laas?.progress ?? -1,
    m: window.__laas?.progressMsg ?? '',
    r: !!window.__laas?.ready,
    e: window.__laas?.error ?? null,
  }));
  const key = `${Math.round(s.p * 1000)}|${s.m}`;
  if (key !== last) {
    seen.push(`  ${stamp()}  ${(s.p * 100).toFixed(1).padStart(5)}%  ${s.m}`);
    last = key;
  }
  if (s.r || s.e) { ready = true; console.log(`${stamp()} ${s.r ? 'READY' : 'ERROR: ' + s.e}`); break; }
  await page.waitForTimeout(50);
}
if (!ready) console.log(`${stamp()} TIMEOUT waiting for ready`);

const res = await page.evaluate(() => performance.getEntriesByType('resource')
  .filter((r) => r.name.includes('/terrain/') || r.name.endsWith('.js') || r.name.endsWith('.bin'))
  .map((r) => ({ n: r.name.split('/').slice(-2).join('/'), ms: Math.round(r.duration), bytes: r.transferSize }))
  .sort((a, b) => b.ms - a.ms).slice(0, 12));

console.log('\nstages:');
console.log(seen.join('\n'));

// The whole point of the overlay is the hand-off: boot screen gone -> menu
// clickable -> HUD up. Assert it instead of eyeballing it.
await page.waitForTimeout(700);
const gate = await page.evaluate(() => {
  const boot = document.getElementById('boot');
  const overlay = document.getElementById('overlay');
  const hud = document.getElementById('hud');
  return {
    bootDisplay: boot ? getComputedStyle(boot).display : 'missing',
    bootHidden: boot ? boot.hidden : null,
    overlayVisible: overlay ? !overlay.classList.contains('hidden') : null,
    hudHidden: hud ? hud.classList.contains('hidden') : null,
  };
});
console.log('\nhand-off:');
console.log(`  #boot display=${gate.bootDisplay} hidden=${gate.bootHidden}`);
console.log(`  #overlay visible=${gate.overlayVisible}  #hud still hidden=${gate.hudHidden}`);
await page.click('#play').catch((e) => console.log(`  click #play failed: ${e.message}`));
await page.waitForTimeout(400);
const after = await page.evaluate(() => ({
  overlay: document.getElementById('overlay')?.classList.contains('hidden'),
  hud: !document.getElementById('hud')?.classList.contains('hidden'),
}));
console.log(`  after click: overlay hidden=${after.overlay}  hud shown=${after.hud}`);

console.log('\n[boot] stage markers:');
console.log(bootLogs.join('\n') || '  (none)');
console.log('\ntop resources (duration / transferSize):');
console.log(res.map((r) => `  ${String(r.ms).padStart(6)} ms  ${String(r.bytes).padStart(9)} B  ${r.n}`).join('\n'));
await context.close();
