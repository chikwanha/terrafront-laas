#!/usr/bin/env node
/**
 * probe-island-shots.mjs — capture the island-world inspection shots.
 *
 * Boots `?world=island` (or the default world with WORLD=laas), forces the
 * authoritative clock to daylight, then parks the god-mode free camera at six
 * fixed viewpoints and writes a PNG for each. Also dumps every console
 * error/warning so a broken pipeline shows up in the log instead of only in
 * the pixels.
 *
 * Usage: node tools/run-probe.mjs 180 node tools/probe-island-shots.mjs
 * Env:   BASE (default http://127.0.0.1:8791), WORLD=island|laas (default island),
 *        OUT (default .shots), SHOTS=overview,beach,cliff,lake,mouth,minimap
 *        (default all), SETTLE (frames per shot, default 20), W/H (1280x720)
 *
 * Headless is tried first; if the adapter is null there (no GPU in this box)
 * it falls back to headed system Chrome with --use-angle=d3d11, which is the
 * configuration every other probe in this repo uses.
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const WORLD = process.env.WORLD ?? 'island';
const OUT = process.env.OUT ?? '.shots';
const ONLY = (process.env.SHOTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const want = (name) => ONLY.length === 0 || ONLY.includes(name);
const W = Number(process.env.W ?? 1280);
const H = Number(process.env.H ?? 720);
const SETTLE = Number(process.env.SETTLE ?? 20);

const d = new Date();
const pad = (n) => String(n).padStart(2, '0');
const STAMP =
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_` +
  `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ARGS = [
  '--no-sandbox',
  '--no-first-run',
  '--window-position=40,40',
  '--use-angle=d3d11',
  '--enable-unsafe-webgpu',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];
const RECIPES = [
  { name: 'headless', headless: true },
  { name: 'headed', headless: false },
];

fs.mkdirSync(OUT, { recursive: true });

/** first launch recipe that yields a WebGPU adapter */
async function openBrowser() {
  for (const r of RECIPES) {
    let browser = null;
    try {
      browser = await chromium.launch({
        headless: r.headless,
        executablePath: CHROME,
        args: ARGS,
      });
      const probe = await browser.newPage();
      // /health is a plain JSON document on the same secure origin — it boots
      // nothing, unlike the SPA fallback that any unknown path would serve.
      await probe.goto(`${BASE}/health`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      const info = await probe.evaluate(async () => {
        const gpu = navigator.gpu;
        if (!gpu) return { ok: false, why: 'no navigator.gpu' };
        const a = await gpu.requestAdapter();
        if (!a) return { ok: false, why: 'requestAdapter returned null' };
        const i = a.info ?? (a.requestAdapterInfo ? await a.requestAdapterInfo() : null);
        return {
          ok: true,
          vendor: i?.vendor ?? null,
          architecture: i?.architecture ?? null,
          device: i?.device ?? null,
          description: i?.description ?? null,
          fallback: a.isFallbackAdapter ?? null,
        };
      });
      await probe.close();
      if (info.ok) {
        console.log(`[probe] ${r.name} WebGPU adapter: ${JSON.stringify(info)}`);
        return { browser, recipe: r.name, adapter: info };
      }
      console.log(`[probe] ${r.name}: ${info.why}`);
      await browser.close();
    } catch (err) {
      console.log(`[probe] ${r.name} launch failed: ${err.message}`);
      if (browser) await browser.close().catch(() => undefined);
    }
  }
  throw new Error('no launch recipe produced a WebGPU adapter');
}

const { browser, recipe } = await openBrowser();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.setDefaultTimeout(600000);
const logs = [];
page.on('console', (m) => logs.push({ type: m.type(), text: m.text() }));
page.on('pageerror', (e) => logs.push({ type: 'pageerror', text: e.message }));

const shot = async (name, settle = SETTLE) => {
  const f0 = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  await page.evaluate(async (n) => { await window.__laas?.settle?.(n); }, settle);
  await page.waitForTimeout(2000);
  const after = await page.evaluate(() => {
    const cam = window.__laasDbg?.engine?.camera;
    const s = window.__laasDbg?.terrainTiles?.debugSnapshot?.();
    return {
      frame: window.__laas?.stats?.frame ?? 0,
      cam: cam ? [cam.position.x, cam.position.y, cam.position.z].map((v) => +v.toFixed(1)) : null,
      lod: s ? { camX: +s.camX.toFixed(0), camZ: +s.camZ.toFixed(0), tiles: s.tiles } : null,
    };
  });
  const file = `${OUT}/island_${name}_${STAMP}.png`;
  await page.screenshot({ path: file });
  console.log(`[shot] ${name} → ${file} (frames ${f0}→${after.frame}, cam ${JSON.stringify(after.cam)}, lod ${JSON.stringify(after.lod)})`);
  return file;
};

try {
  const extra = process.env.QUERY ? `&${process.env.QUERY}` : '';
  const url = `${BASE}/${WORLD === 'island' ? `?world=island${extra}` : ''}`;
  console.log(`[probe] ${recipe} opening ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 });

  let ready = false;
  for (let i = 0; i < 1200; i++) {
    ready = await page.evaluate(() => Boolean(window.__laas?.ready || window.__laas?.error != null));
    if (ready) break;
    if (i % 20 === 0) {
      const msg = await page.evaluate(() => window.__laas?.progressMsg ?? '');
      console.log(`[probe] booting ${i * 500}ms — ${msg}`);
    }
    await page.waitForTimeout(500);
  }
  const bootErr = await page.evaluate(() => window.__laas?.error ?? null);
  console.log(`[probe] boot ${bootErr ? `FAILED: ${bootErr}` : 'reached ready'}`);
  if (!ready || bootErr) throw new Error('boot did not complete');

  const hf = await page.evaluate(() => {
    const h = window.__laasDbg?.engine?.heightfield;
    if (!h) return null;
    return {
      res: h.res,
      simRes: h.simRes,
      seaLevel: h.seaLevel ?? null,
      waterAtLake: h.waterYAtCpu?.(-249, 164) ?? null,
      groundAtLake: h.heightAtCpu?.(-249, 164) ?? null,
      waterAtMouth: h.waterYAtCpu?.(-431, 345) ?? null,
      groundAtMouth: h.heightAtCpu?.(-431, 345) ?? null,
      waterFarOut: h.waterYAtCpu?.(0, 1500) ?? null,
      groundFarOut: h.heightAtCpu?.(0, 1500) ?? null,
      seaPlane: Boolean(window.__laasDbg?.terrainTiles?.seaPlane),
      counters: { ...(window.__laasDbg?.engine?.stats?.counters ?? {}) },
    };
  });
  console.log(`[probe] heightfield: ${JSON.stringify(hf)}`);

  // ---- daylight: the room server owns the clock, so ask it -------------------
  // `window.terrafront` spreads game.refs, so the net client is `terrafront.net`.
  const sent = await page.evaluate(() => {
    const n = window.terrafront?.net;
    if (!n?.sendTime) return false;
    n.sendTime({ h: 11, s: 0 });
    return true;
  });
  console.log(`[probe] clock patch sent: ${sent}`);
  for (let i = 0; i < 240; i++) {
    const tod = await page.evaluate(() => window.__laasDbg?.sunSky?.timeOfDay ?? null);
    if (tod !== null && Math.abs(tod - 11) < 0.3) break;
    if (i % 10 === 0) console.log(`[probe] waiting for 11:00, clock at ${tod}`);
    await page.waitForTimeout(1000);
  }
  const sky = await page.evaluate(() => {
    const s = window.__laasDbg?.sunSky;
    return s ? { tod: s.timeOfDay, sunY: s.sunDirWorld?.y, skyLevel: s.skyLevel } : null;
  });
  console.log(`[probe] sky: ${JSON.stringify(sky)}`);

  // ---- in-page helpers ------------------------------------------------------
  // The start card (#overlay) sits on top of the canvas until 进入战场 is
  // clicked; hide it for the terrain shots so the pixels are the world, and
  // put it back before the minimap shot (which needs the real click).
  await page.evaluate(() => {
    document.getElementById('overlay')?.style.setProperty('display', 'none');
  });
  await page.evaluate(() => {
    const h = window.__laasDbg.engine.heightfield;
    const cam = window.__laasDbg.engine.camera;
    const V3 = cam.position.constructor;
    const isLand = (x, z) => h.heightAtCpu(x, z) > h.waterYAtCpu(x, z) + 0.05;
    window.__probe = {
      ground: (x, z) => h.heightAtCpu(x, z),
      water: (x, z) => h.waterYAtCpu(x, z),
      /** outermost shore radius along a bearing; skips islets (<40 m of land) */
      shoreRadius(deg) {
        const a = (deg * Math.PI) / 180;
        const cx = Math.cos(a);
        const cz = Math.sin(a);
        for (let r = 1000; r > 40; r -= 2) {
          if (!isLand(cx * r, cz * r)) continue;
          let solid = true;
          for (let k = 0; k < 40; k += 4) {
            if (!isLand(cx * (r - k), cz * (r - k))) { solid = false; break; }
          }
          if (solid) return r;
        }
        return 0;
      },
      /** first land point marching from (x,z) along (dx,dz) */
      marchToLand(x, z, dx, dz, step = 1, max = 500) {
        for (let i = 0; i < max; i++) {
          const px = x + dx * step * i;
          const pz = z + dz * step * i;
          if (isLand(px, pz)) return [px, pz, i * step];
        }
        return null;
      },
      setCam(px, py, pz, tx, ty, tz) {
        window.__laas.flyCamEnabled?.(false);
        cam.position.set(px, py, pz);
        cam.lookAt(tx, ty, tz);
        cam.updateMatrixWorld();
        window.__laas.flyCamEnabled?.(true);
        const f = cam.getWorldDirection(new V3());
        return {
          pos: [px, py, pz].map((v) => +v.toFixed(1)),
          target: [tx, ty, tz].map((v) => +v.toFixed(1)),
          fwd: [f.x, f.y, f.z].map((v) => +v.toFixed(3)),
        };
      },
    };
  });

  // ---- 1. overview ----------------------------------------------------------
  if (want('overview')) {
    const o = await page.evaluate(() => {
      const sea = window.__laasDbg.engine.heightfield.seaLevel;
      const alt = 900;
      const dist = 2000;
      const pitch = (24 * Math.PI) / 180;
      return window.__probe.setCam(0, sea + alt, dist, 0, sea, dist - alt / Math.tan(pitch));
    });
    console.log(`[pose] overview ${JSON.stringify(o)}`);
    await shot('overview', SETTLE + 10);
  }

  // ---- 2. beach: south-west coast near (-540, 320) ---------------------------
  if (want('beach')) {
    const b = await page.evaluate(() => {
      const P = window.__probe;
      const sea = window.__laasDbg.engine.heightfield.seaLevel;
      const deg = (Math.atan2(320, -540) * 180) / Math.PI;
      const r = P.shoreRadius(deg);
      const a = (deg * Math.PI) / 180;
      const nx = Math.cos(a);
      const nz = Math.sin(a); // seaward
      const tx = -Math.sin(a);
      const tz = Math.cos(a); // along the shore
      const rc = r - 12;
      const px = nx * rc;
      const pz = nz * rc;
      const g = P.ground(px, pz);
      const py = Math.max(g, sea) + 1.7;
      // 35 m along the shore, 20 m seaward → the waterline runs diagonally
      // through the frame instead of hiding at the left edge.
      const cam = P.setCam(px, py, pz, px + tx * 35 + nx * 20, sea + 0.2, pz + tz * 35 + nz * 20);
      return { deg: +deg.toFixed(1), shoreRadius: r, groundAtCam: +g.toFixed(2), sea, cam };
    });
    console.log(`[pose] beach ${JSON.stringify(b)}`);
    await shot('beach');
    // same spot, 7 m up: the wet band / foam line reads from above
    const bt = await page.evaluate(() => {
      const P = window.__probe;
      const sea = window.__laasDbg.engine.heightfield.seaLevel;
      const deg = 150;
      const r = P.shoreRadius(deg);
      const a = (deg * Math.PI) / 180;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const tx = -Math.sin(a);
      const tz = Math.cos(a);
      const rc = r - 14;
      const px = nx * rc;
      const pz = nz * rc;
      const cam = P.setCam(px, P.ground(px, pz) + 7, pz, px + tx * 25 + nx * 16, sea, pz + tz * 25 + nz * 16);
      return { deg, shoreRadius: r, cam };
    });
    console.log(`[pose] beach_top ${JSON.stringify(bt)}`);
    await shot('beach_top');
  }

  // ---- 2b. the WIDEST sand band in the bin (south coast, bearing ~102°) ------
  if (want('beach_wide')) {
    const bw = await page.evaluate(() => {
      const P = window.__probe;
      const sea = window.__laasDbg.engine.heightfield.seaLevel;
      const deg = 102;
      const r = P.shoreRadius(deg);
      const a = (deg * Math.PI) / 180;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const tx = -Math.sin(a);
      const tz = Math.cos(a);
      const rc = r - 30;
      const px = nx * rc;
      const pz = nz * rc;
      const g = P.ground(px, pz);
      const cam = P.setCam(px, Math.max(g, sea) + 1.7, pz, px + tx * 45 + nx * 30, sea + 0.2, pz + tz * 45 + nz * 30);
      return { deg, shoreRadius: r, groundAtCam: +g.toFixed(2), sea, cam };
    });
    console.log(`[pose] beach_wide ${JSON.stringify(bw)}`);
    await shot('beach_wide');
  }

  // ---- 3. cliff coast: steepest bearing on the east / south-east coast -------
  if (want('cliff')) {
    const c = await page.evaluate(() => {
      const P = window.__probe;
      const sea = window.__laasDbg.engine.heightfield.seaLevel;
      let best = null;
      for (let deg = 0; deg <= 90; deg += 2) {
        const r = P.shoreRadius(deg);
        if (!r) continue;
        const a = (deg * Math.PI) / 180;
        const cx = Math.cos(a);
        const cz = Math.sin(a);
        const h1 = P.ground(cx * (r - 8), cz * (r - 8));
        const h2 = P.ground(cx * (r - 30), cz * (r - 30));
        const rise = h2 - h1;
        if (!best || rise > best.rise) best = { deg, r, h1, h2, rise };
      }
      if (!best) return null;
      const a = (best.deg * Math.PI) / 180;
      const cx = Math.cos(a);
      const cz = Math.sin(a);
      const rc = best.r + 70;
      const cam = P.setCam(cx * rc, sea + 6, cz * rc, cx * (best.r - 10), sea + 14, cz * (best.r - 10));
      return {
        deg: best.deg,
        shoreRadius: best.r,
        h8mIn: +best.h1.toFixed(1),
        h30mIn: +best.h2.toFixed(1),
        rise: +best.rise.toFixed(1),
        sea,
        cam,
      };
    });
    console.log(`[pose] cliff ${JSON.stringify(c)}`);
    await shot('cliff');
  }

  // ---- 4. lake: south shore looking north ----------------------------------
  if (want('lake')) {
    const l = await page.evaluate(() => {
      const P = window.__probe;
      const cx = -249;
      const cz = 164;
      const w = P.water(cx, cz);
      const g = P.ground(cx, cz);
      const land = P.marchToLand(cx, cz, 0, 1, 1, 500); // +z is south
      if (!land) return { water: w, ground: g, land: null };
      const px = land[0];
      const pz = land[1] + 5;
      const py = Math.max(P.ground(px, pz), w) + 1.7;
      const cam = P.setCam(px, py, pz, cx, w - 0.3, cz - 30);
      return {
        water: +w.toFixed(2),
        groundAtCentre: +g.toFixed(2),
        southShore: land.map((v) => +v.toFixed(1)),
        groundAtCam: +P.ground(px, pz).toFixed(2),
        cam,
      };
    });
    console.log(`[pose] lake ${JSON.stringify(l)}`);
    await shot('lake');
  }

  // ---- 4b. lake inlet: the river drops into the lake here. This is the
  // owner-reported "water hanging on the cliff" view; keep it as a regression
  // shot after grading the approach.
  if (want('lake_inlet')) {
    const li = await page.evaluate(() => {
      const P = window.__probe;
      const cam = P.setCam(-150, 200, 40, -215, 193.8, 105);
      return {
        waterAtInlet: +P.water(-190, 82).toFixed(2),
        groundAtInlet: +P.ground(-190, 82).toFixed(2),
        waterAtLake: +P.water(-249, 164).toFixed(2),
        cam,
      };
    });
    console.log(`[pose] lake_inlet ${JSON.stringify(li)}`);
    await shot('lake_inlet');
  }

  // ---- 5. river mouth: (-431, 345) looking inland up the channel ------------
  if (want('mouth')) {
    const m = await page.evaluate(() => {
      const P = window.__probe;
      const sea = window.__laasDbg.engine.heightfield.seaLevel;
      const px = -432;
      const pz = 356;
      const cam = P.setCam(px, sea + 5, pz, -419, sea + 0.5, 312);
      return {
        groundAtCam: +P.ground(px, pz).toFixed(2),
        waterAtCam: +P.water(px, pz).toFixed(2),
        groundAtMouth: +P.ground(-431, 345).toFixed(2),
        waterAtMouth: +P.water(-431, 345).toFixed(2),
        sea,
        cam,
      };
    });
    console.log(`[pose] mouth ${JSON.stringify(m)}`);
    await shot('mouth');
  }

  // ---- 6. minimap ------------------------------------------------------------
  if (want('minimap')) {
    await page.evaluate(() => {
      document.getElementById('overlay')?.style.removeProperty('display');
    });
    await page.locator('#play').click();
    await page.waitForSelector('#hud:not(.hidden)', { timeout: 30000 });
    await page.waitForFunction(() => (document.getElementById('minimap')?.width ?? 0) > 0, null, {
      timeout: 30000,
    });
    await page.waitForTimeout(3000);
    const small = `${OUT}/island_minimap_${STAMP}.png`;
    await page.screenshot({ path: small });
    console.log(`[shot] minimap → ${small}`);
    await page.keyboard.press('m');
    await page.waitForTimeout(2500);
    const big = `${OUT}/island_minimap_big_${STAMP}.png`;
    await page.screenshot({ path: big });
    const mm = await page.evaluate(() => {
      const c = document.getElementById('minimap');
      return {
        w: c?.width ?? 0,
        h: c?.height ?? 0,
        caption: document.getElementById('minimap-caption')?.textContent ?? null,
      };
    });
    console.log(`[shot] minimap (M) → ${big} ${JSON.stringify(mm)}`);
  }

  const frameA = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  await page.waitForTimeout(2000);
  const frameB = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  console.log(`[probe] frame loop ${frameA} → ${frameB}`);
} finally {
  const errors = logs.filter((l) => l.type === 'error' || l.type === 'pageerror');
  const warnings = logs.filter((l) => l.type === 'warning');
  const shaderish = logs.filter((l) =>
    /shader|pipeline|wgsl|compile|validation/i.test(l.text),
  );
  console.log(`\n[console] ${logs.length} messages, ${errors.length} errors, ${warnings.length} warnings`);
  if (errors.length) {
    console.log('--- errors ---');
    for (const e of errors.slice(0, 40)) console.log(`[${e.type}] ${e.text.slice(0, 1200)}`);
  }
  if (warnings.length) {
    console.log('--- warnings ---');
    for (const w of warnings.slice(0, 40)) console.log(`[warning] ${w.text.slice(0, 600)}`);
  }
  if (shaderish.length) {
    console.log('--- shader/pipeline mentions ---');
    for (const s of shaderish.slice(0, 40)) console.log(`[${s.type}] ${s.text.slice(0, 600)}`);
  }
  await browser.close();
}
