/** P436b: scope enter/exit must not force-light a spent muzzle flash.
 *  Usage: node tools/run-probe.mjs 180 node tools/probe-flash-bodyhidden.mjs */
import { chromium } from 'playwright';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C://Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await chromium.launch({
  executablePath: CHROME, headless: false,
  args: ['--no-sandbox','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--ignore-gpu-blocklist','--enable-unsafe-webgpu','--autoplay-policy=no-user-gesture-required'],
});
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`); if (!ok) fails++; };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto(`${BASE}/?td=0&v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2000);
  await page.bringToFront();
  await page.evaluate(() => window.terrafront.freezeTruth(true));
  await page.keyboard.press('Digit2'); // MK14 (scoped-capable)
  await page.waitForTimeout(2300);

  const flash = () => page.evaluate(() => {
    const a = window.terrafront.meAvatar;
    const fx = a.muzzleFx ?? a['muzzleFx'];
    // muzzleFx is private; read via the group child meshes instead
    const g = a.group.children.find((c) => c.children?.some((m) => m.material?.transparent !== undefined && (m.name === 'cone' || m.name === 'star')) === true)
      ?? a.group.children[0];
    const meshes = [];
    g?.traverse?.((o) => { if (o.isMesh && o !== g) meshes.push({ name: o.name ?? o.type, vis: o.visible }); });
    return { bodyHidden: a.bodyHidden ?? null, meshes };
  });

  // better: reach fx through children scan by class name — fall back to traverse all
  const fxState = () => page.evaluate(() => {
    const a = window.terrafront.meAvatar;
    const found = [];
    a.group.traverse((o) => {
      if (o.isMesh) found.push({ vis: o.visible, mat: o.material?.type ?? '?' });
    });
    // the flash cone/star are the only meshes with additive-ish transparent material under group root[0]
    return found;
  });

  // Simpler, robust: assert via fx meshes visibility using three uuid tagging done here
  const flashVis = () => page.evaluate(() => {
    const a = window.terrafront.meAvatar;
    let lit = 0, total = 0;
    a.group.traverse((o) => {
      if (!o.isMesh) return;
      // flash meshes: MeshBasicMaterial with transparent && depthWrite false (cone/star)
      const m = o.material;
      if (m && m.transparent && m.depthWrite === false && m.blending === 2) { total++; if (o.visible) lit++; }
    });
    return { lit, total };
  });

  // 0. enter ADS first (wheel only responds while aiming)
  await page.evaluate(() => {
    const c = window.terrafront.controls;
    const canvas = document.querySelector('#app canvas');
    c.adsToggle = true;
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
  });
  await page.waitForFunction(() => window.terrafront.controls.aiming, null, { timeout: 15000 });
  await page.waitForTimeout(400);

  // 1. burn a flash, let it die out
  await page.evaluate(() => window.terrafront.meAvatar.triggerFire());
  await page.waitForTimeout(300);
  let s = await flashVis();
  check('flash mesh(s) found', s.total >= 2, `total=${s.total}`);
  check('flash out after burnout', s.lit === 0, `lit=${s.lit}`);

  // 2. enter scope, exit — spent flash must stay out
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => Boolean(window.terrafront.scope?.().scoped), null, { timeout: 15000 });
  await page.waitForTimeout(400);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => Boolean(!window.terrafront.scope?.().scoped), null, { timeout: 15000 });
  await page.waitForTimeout(400);
  s = await flashVis();
  check('exit scope: flash still out (P436b fix)', s.lit === 0, `lit=${s.lit}`);

  // 3. fire inside scope: no flash (body hidden)
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => Boolean(window.terrafront.scope?.().scoped), null, { timeout: 15000 });
  await page.waitForTimeout(200);
  await page.evaluate(() => window.terrafront.meAvatar.triggerFire());
  await page.waitForTimeout(120);
  s = await flashVis();
  check('scoped fire: no flash burst', s.lit === 0, `lit=${s.lit}`);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => Boolean(!window.terrafront.scope?.().scoped), null, { timeout: 15000 });

  // 4. fire after exit still works normally
  await page.evaluate(() => window.terrafront.meAvatar.triggerFire());
  await page.waitForTimeout(30); // flash lifetime is 75ms — check inside the burst
  s = await flashVis();
  check('normal fire after exit: flash lit', s.lit >= 1, `lit=${s.lit}`);

  console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
} catch (e) {
  console.log('PROBE ERR', e.message);
  process.exit(1);
} finally {
  await browser.close();
}
