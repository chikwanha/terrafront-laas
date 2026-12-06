/**
 * P359 — is the cloud-shadow gate actually reaching the CSM cascades?
 *
 * setupSunShadows() puts a filter node on `sun.shadow.filterNode`, but
 * CSMShadowNode._init() does `light.shadow.clone()` per cascade and three's
 * LightShadow.copy() does NOT copy `filterNode`. So each cascade silently
 * falls back to the plain filter: no cloud gate, no PCSS override.
 *
 * This probe reads the live graph (no pixels needed) and prints a verdict.
 * The gate is OPT-IN (`?cloudshadow=1`) because of the 16-sampler cap — pass the
 * flag or the probe will (correctly) report the gate as absent.
 *   node tools/probe-cloudshadow-wiring.mjs
 */
import { chromium } from 'playwright';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);

await page.goto('http://127.0.0.1:8791/?probe=1&cloudshadow=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__laas && window.__laas.ready, undefined, {
  timeout: 240000,
  polling: 300,
});
await page.bringToFront();
await page.evaluate(async () => { await window.__laas.settle?.(10); });

const info = await page.evaluate(() => {
  const dbg = window.__laasDbg;
  const engine = dbg.engine;
  const sun = dbg.sunSky.sun;
  const csm = sun.shadow.shadowNode;
  const has = (v) => v !== undefined && v !== null;
  const nodeName = (v) => (has(v) ? (v.name || v.constructor?.name || typeof v) : 'undefined');
  return {
    rendererShadowMapType: engine.renderer.shadowMap?.type,
    sunFilterNode: nodeName(sun.shadow.filterNode),
    cascadeCount: csm?.lights?.length ?? 0,
    cascadeFilterNodes: (csm?.lights ?? []).map((l) => nodeName(l.shadow.filterNode)),
    cascadeMapSizes: (csm?.lights ?? []).map((l) => `${l.shadow.mapSize.width}x${l.shadow.mapSize.height}`),
    hasShadowAt: typeof dbg.clouds?.shadowAt === 'function',
    shadowMapName: dbg.clouds?.shadowMap?.name ?? 'n/a',
  };
});

const cascadesOk = info.cascadeFilterNodes.length > 0
  && info.cascadeFilterNodes.every((n) => n !== 'undefined');

console.log('--- cloud shadow wiring ---');
for (const [k, v] of Object.entries(info)) console.log(`${k}:`, JSON.stringify(v));
console.log('');
console.log(`sun.shadow.filterNode      : ${info.sunFilterNode}  ${info.sunFilterNode !== 'undefined' ? 'SET' : 'MISSING'}`);
console.log(`cascade shadows carry it   : ${cascadesOk ? 'YES' : 'NO  <-- gate is dropped by LightShadow.copy()'}`);
console.log(`cloud shadow map present   : ${info.hasShadowAt ? 'YES' : 'NO'}`);
if (errors.length) console.log('\nERRORS:\n' + errors.join('\n'));

await browser.close();
process.exit(cascadesOk && info.hasShadowAt ? 0 : 1);
