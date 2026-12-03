// P293: quantify what a brand-new enemy costs to draw.
//
// The enemy is the only runtime mesh in this scene built from a plain
// MeshStandardMaterial with no map and no skinning (everything else is a
// node material: terrain/foliage/guns/avatar). Its program cache key is
// therefore unique, so the pipeline does not exist until an enemy is drawn.
//
// This probe builds a REAL EnemyAvatar (stolen constructor, so geometry and
// material params are identical) but flips `flatShading`, which forces a fresh
// program key regardless of what is already on screen. That isolates the cost
// of compiling one enemy-shaped pipeline — which is exactly what a player pays
// the first time a zombie walks into view.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
// UNIQUE=1 flips flatShading so the program key is new no matter what has
// already been drawn — that measures compile cost. UNIQUE=0 (default) builds a
// normal enemy: delta 0 means the boot warm-up already paid for it.
const UNIQUE = process.env.UNIQUE === '1';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });

  // Wait for one mob so the EnemyAvatar class is available from a live instance.
  await page.waitForFunction(() => window.terrafront?.mobs?.size > 0, null, { timeout: 120000 });

  const result = await page.evaluate(async (UNIQUE) => {
    const refs = window.terrafront.refs ?? window.terrafront;
    const engine = refs.engine;
    const scene = engine.scene;
    const cam = engine.camera;
    const anyAvatar = [...window.terrafront.mobs.values()][0].avatar;
    const Ctor = anyAvatar.constructor;
    const renderer = engine.renderer;

    const frames = [];
    let last = performance.now();
    let stop = false;
    const loop = () => {
      const t = performance.now();
      frames.push(+(t - last).toFixed(1));
      last = t;
      if (!stop) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    await new Promise((r) => setTimeout(r, 600)); // baseline window

    const before = renderer.info.memory.programs;
    const t0 = performance.now();
    const e = new Ctor(9999);
    const dir = new (cam.position.constructor)();
    cam.getWorldDirection(dir);
    const px = cam.position.x + dir.x * 5;
    const pz = cam.position.z + dir.z * 5;
    // Unique program key, same shape as a real enemy material.
    for (const m of e.group.children) {
      if (!UNIQUE) continue;
      m.material = m.material.clone();
      m.material.flatShading = true;
      m.material.needsUpdate = true;
    }
    e.setPose(px, cam.position.y - 1.6, pz, 0, 0, 0.016, true);
    scene.add(e.group);
    const tAdd = performance.now();

    await new Promise((r) => setTimeout(r, 1200));
    stop = true;
    const after = renderer.info.memory.programs;
    const tEnd = performance.now();
    scene.remove(e.group);

    // Frame right after the add is the compile frame.
    const tail = frames.slice(-40);
    return {
      baselineMax: Math.max(...frames.slice(0, Math.floor(frames.length / 2))),
      addMs: +(tAdd - t0).toFixed(2),
      programsBefore: before,
      programsAfter: after,
      maxAfterAdd: Math.max(...tail),
      window: +(tEnd - tAdd).toFixed(0),
      head: frames.slice(-45, -20),
    };
  }, UNIQUE);

  console.log(JSON.stringify(result, null, 2));
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close();
}
