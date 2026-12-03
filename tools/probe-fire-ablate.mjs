/**
 * P302: idle vs firing delta under different ablate flags.
 *
 * Each session measures one render configuration; the fire-idle delta is
 * comparable across sessions even though the absolute baseline drifts.
 * Ammo is the constraint: a carbine magazine is ~2.6 s of fire, so each pair
 * is followed by a 2.6 s release so the auto-reload can finish.
 *
 * Usage: ABLATE=shadows node tools/probe-fire-ablate.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ABLATE = process.env.ABLATE ?? '';
const PAIRS = Number(process.env.PAIRS ?? 3);
const WIN = Number(process.env.WIN ?? 1300);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-fireabl-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

try {
  const flags = ['NODUST', 'NOSTREAK', 'NOSPARK', 'NOFLASH', 'NOFOV'].filter((k) => process.env[k]);
  for (const k of flags) await page.addInitScript((key) => { window['__ABL_' + key] = true; }, k);
  const url = `${BASE}/?v=${Date.now()}${ABLATE ? `&ablate=${ABLATE}` : ''}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2500);
  await page.evaluate(async () => {
    document.getElementById('hud')?.style.setProperty('display', 'none');
    window.__laas.onTimePacket = () => {};
    window.terrafront?.freezeTruth?.(true);
    const d = window.__laasDbg.dayNight;
    d.speed = 0; d.dayOfYear = 207;
    await window.__laas.setTimeOfDay(12);
    await window.__laas.settle?.(60);
    window.__laas.setPose?.({ p: [0, 260, 0], yaw: 0, pitch: 0 });
    await window.__laas.settle?.(40);
    window.__ft = []; window.__ftOn = false;
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      if (window.__ftOn) window.__ft.push(now - last);
      last = now; requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    // optional per-session ablate of one FX pool. The spawn functions are
    // patched (not just visibility): every spawn sets visible = true, so a
    // one-shot hide would be undone by the next shot.
    const tr = window.terrafront.tracers;
    const dust = [];
    const fx = [];
    tr.group.traverse((o) => { if (o.isMesh) (o.renderOrder === 6 ? dust : fx).push(o); });
    const mf = window.terrafront.meAvatar.muzzleFx;
    const mfMeshes = [];
    mf?.group?.traverse?.((o) => { if (o.isMesh) mfMeshes.push(o); });
    const pick = (name) => window['__ABL_' + name] === true;
    if (pick('NODUST')) {
      tr.spawnDust = () => {};
      dust.forEach((o) => { o.visible = false; });
    }
    if (pick('NOSTREAK')) {
      tr.launch = () => {};
      fx.forEach((o) => { o.visible = false; });
    }
    if (pick('NOSPARK')) {
      tr.puff = () => {};
    }
    if (pick('NOFLASH')) {
      if (mf) mf.fire = () => {};
      mfMeshes.forEach((o) => { o.visible = false; });
      const cls = mf ? Object.getPrototypeOf(mf).constructor : null;
      if (cls) cls.lightGain = 0;
    }
    if (pick('NOFOV')) {
      // P302: freeze the camera FOV. The recoil adds a 1 deg FOV punch per shot
      // and CachedCsmShadowNode.updateBefore() treats any fov change as a
      // frustum-shape change -> updateFrustums() -> invalidate() -> every
      // cascade re-renders. Freezing fov isolates that path.
      const cam = window.__laasDbg.engine.camera;
      const fixed = cam.fov;
      Object.defineProperty(cam, 'fov', {
        configurable: true,
        get: () => fixed,
        set: () => {},
      });
    }
  });

  const sample = async (ms) => {
    await page.evaluate(() => { window.__ft.length = 0; window.__ftOn = true; });
    await page.waitForTimeout(ms);
    return page.evaluate(() => {
      window.__ftOn = false;
      const a = window.__ft.slice(2).sort((x, y) => x - y);
      const n = a.length;
      const sum = a.reduce((s, v) => s + v, 0);
      return { n, mean: n ? sum / n : 0, p95: n ? a[Math.min(n - 1, Math.floor(n * 0.95))] : 0 };
    });
  };

  const A = [], B = [];
  for (let i = 0; i < PAIRS; i++) {
    await page.waitForTimeout(2700); // reload window
    A.push(await sample(WIN));
    await page.mouse.move(640, 380);
    await page.mouse.down();
    B.push(await sample(WIN));
    await page.mouse.up();
  }
  const dm = B.map((b, i) => b.mean - A[i].mean);
  console.log(`ablate[${ABLATE || 'none'}${flags.map((f) => '+' + f).join('')}]  idle ${A.map((a) => a.mean.toFixed(1)).join('/')}  fire ${B.map((b) => b.mean.toFixed(1)).join('/')}`
    + `  delta ${dm.map((v) => (v > 0 ? '+' : '') + v.toFixed(1)).join('/')}  median ${median(dm).toFixed(1)} ms`
    + `  p95 fire ${median(B.map((b) => b.p95)).toFixed(1)} ms`);
} finally {
  await ctx.close();
}
