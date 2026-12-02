// P266c: attribute the dusk black patches on the soldier. Read the light
// registry from inside the page and force hemi/GI scales up to see if the
// black faces are simply unlit (no ambient reaching the avatar's lightsNode).
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  try {
    const play = await page.$('#play');
    if (play) await play.click({ timeout: 5000 });
  } catch { /* auto */ }
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; });
  await page.evaluate(async () => {
    window.__laasDbg.dayNight.speed = 0;
    window.__laasDbg.dayNight.dayOfYear = 207;
    window.terrafront.freezeTruth(true);
    window.terrafront.teleport(0, 0);
    await window.__laas.setTimeOfDay(18.0);
    window.__laas.setPose?.({ p: [0, 3, 0], yaw: 4.0, pitch: 0.02 });
    await window.__laas.settle?.(60);
  });

  const info = await page.evaluate(() => {
    const dbg = window.__laasDbg;
    const lights = [];
    dbg.engine.scene.traverse((o) => {
      if (o?.isLight) lights.push({ type: o.type, name: o.name || '', intensity: +Number(o.intensity ?? 0).toFixed(5) });
    });
    const soldierMats = [];
    dbg.engine.scene.traverse((o) => {
      if (o?.isMesh && o.material?.name === 'soldier') {
        const mat = o.material;
        soldierMats.push({
          hasLightsNode: !!mat.lightsNode,
          lightCount: mat.lightsNode?._lights?.length ?? null,
          lightTypes: mat.lightsNode?._lights?.map((l) => l.type) ?? null,
        });
      }
    });
    return { lights, soldierMats: soldierMats.slice(0, 3), sunSky: {
      hemi: +String(dbg.sunSky.hemi?.intensity).slice(0, 8),
      skyLevel: +String(dbg.sunSky.skyLevel).slice(0, 8),
      qaHemiScale: dbg.sunSky.qaHemiScale,
      nightAmbScale: dbg.sunSky.nightAmbScale,
      lightIsMoon: dbg.sunSky.lightIsMoon,
    } };
  });
  console.log(JSON.stringify(info, null, 2));

  // crank hemi up 30x and shoot again
  await page.evaluate(async () => {
    window.__laasDbg.sunSky.qaHemiScale = 1; window.__laasDbg.sunSky.nightAmbScale = 1;
    await window.__laas.settle?.(20);
  });
  await page.screenshot({ path: 'shots/dusk_defaultamb.png' });
  console.log('saved shots/dusk_defaultamb.png');
} finally {
  await browser.close();
}
