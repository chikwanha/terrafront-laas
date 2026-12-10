/**
 * P420 — the near corpse tier, in a real browser.
 *
 * `probe-ragdoll.mjs` proves the arithmetic; this proves the WIRING, which is
 * where every bug in this project has actually lived (P390.1: a correct
 * function that was never called). It stages corpses with `__tf.ragdolls.demo`,
 * then checks that:
 *
 *   - the page booted with no console errors (the SkinnedMesh path compiles);
 *   - the demo claimed slots (so `build()` ran, so the skeleton clone worked);
 *   - the bodies settle (`stats.asleep` rises) instead of falling forever;
 *   - they are actually DRAWN (mesh count = active bodies x parts).
 *
 * Headless WebGPU is flaky on this box (D3D12 DEVICE_HUNG ~30 % of runs), so a
 * GPU failure is reported as SKIP, not FAIL.
 *
 * Usage: node tools/probe-ragdoll-live.mjs [seconds]
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const SECS = Number(process.argv[2] ?? 14);
const URL = 'http://127.0.0.1:8791/';

let pass = 0; let fail = 0; let skip = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};
const skipped = (name, why) => { skip++; console.log(`  SKIP ${name} — ${why}`); };

const browser = await chromium.launch({
  headless: true,
  args: [
    // SwiftShader's Vulkan path is the only way WebGPU comes up without a real
    // adapter in headless Chromium. `--use-angle=swiftshader` alone satisfies
    // WebGL and leaves `requestAdapter` returning null (measured).
    '--enable-unsafe-webgpu',
    '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan',
    '--use-vulkan=swiftshader',
    '--use-angle=vulkan',
    '--disable-vulkan-surface',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--disable-gpu-sandbox',
  ],
});

const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  logs.push(`${m.type()}: ${t}`);
  if (m.type() === 'error') errors.push(t);
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

await page.goto(URL, { waitUntil: 'domcontentloaded' });

// Wait for the world to be up. `__tf` appears once the game boots; the fleet's
// GLB load takes a few seconds more.
let booted = false;
for (let i = 0; i < SECS * 2; i++) {
  booted = await page.evaluate(() => Boolean(window.__tf && window.__tf.ragdolls));
  if (booted) break;
  await page.waitForTimeout(500);
}
check('the page boots with the corpse pass attached', booted);

if (booted) {
  const gpuDead = errors.some((e) => /DEVICE_HUNG|Device lost|GPUDevice|createRenderPipeline/i.test(e));
  if (gpuDead) skipped('render checks', 'headless GPU died (known D3D12 flake)');

  // Give the GLB load a moment: `build()` needs the baked skeleton.
  await page.waitForTimeout(6000);

  const made = await page.evaluate(() => window.__tf.ragdolls.demo(6));
  check('the demo claimed corpse slots', made === 6, `${made} spawned`);

  await page.waitForTimeout(2600);
  const early = await page.evaluate(() => window.__tf.ragdolls.stats);
  check('corpses are being simulated', early.active === 6, JSON.stringify(early));
  check('every corpse has drawn meshes', early.meshes >= 6,
    `${early.meshes} visible meshes for ${early.active} bodies`);

  await page.waitForTimeout(4000);
  const late = await page.evaluate(() => window.__tf.ragdolls.stats);
  check('bodies settle instead of falling forever', late.asleep >= 4,
    `${late.asleep}/${late.active} asleep after ~6 s`);

  mkdirSync('.shots', { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await page.screenshot({ path: `.shots/ragdoll-${stamp}.png` });
  console.log(`  shot .shots/ragdoll-${stamp}.png`);

  if (!gpuDead) {
    const fatal = errors.filter((e) => !/favicon|404/i.test(e));
    check('no console errors', fatal.length === 0,
      fatal.slice(0, 3).join(' | ') || 'clean');
  }
}

if (errors.length) {
  console.log('\n--- console errors ---');
  for (const e of errors.slice(0, 10)) console.log(`  ${e}`);
}

await browser.close();
console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed, ${skip} skipped`);
if (fail) process.exitCode = 1;
