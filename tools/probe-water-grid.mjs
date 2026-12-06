#!/usr/bin/env node
/**
 * probe-water-grid.mjs — open-water shots for the ripple-lattice check.
 *
 * Boots a world, forces 11:00, parks the god-mode free camera over the widest
 * open water it can find (a few metres up, looking out over the water) and
 * writes PNGs. Optional A/B: the same poses with the water ripple term ablated
 * (`__laasDbg.water.setAblate(['ripple'])`) so it is visible whether a pattern
 * on the surface comes from the ripple normals or from something else.
 *
 * Usage: node tools/run-probe.mjs 180 node tools/probe-water-grid.mjs
 * Env:   BASE (default http://127.0.0.1:8791), WORLD=island|laas (default island),
 *        OUT (default .shots), TAG (filename tag, default ''), W/H (1280x720),
 *        SETTLE (frames per shot, default 24), SHOTS=sea,mouth,sea_noripple,mouth_noripple
 *        (default sea,mouth), QUERY (extra query string, e.g. 'wablate=ripple')
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const WORLD = process.env.WORLD ?? 'island';
const OUT = process.env.OUT ?? '.shots';
const TAG = process.env.TAG ?? '';
const ONLY = (process.env.SHOTS ?? 'sea,mouth').split(',').map((s) => s.trim()).filter(Boolean);
const want = (name) => ONLY.includes(name);
const W = Number(process.env.W ?? 1280);
const H = Number(process.env.H ?? 720);
const SETTLE = Number(process.env.SETTLE ?? 24);
const EXTRA = process.env.QUERY ? `&${process.env.QUERY}` : '';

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

async function openBrowser() {
  for (const r of RECIPES) {
    let browser = null;
    try {
      browser = await chromium.launch({ headless: r.headless, executablePath: CHROME, args: ARGS });
      const probe = await browser.newPage();
      await probe.goto(`${BASE}/health`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      const info = await probe.evaluate(async () => {
        const gpu = navigator.gpu;
        if (!gpu) return { ok: false, why: 'no navigator.gpu' };
        const a = await gpu.requestAdapter();
        if (!a) return { ok: false, why: 'requestAdapter returned null' };
        return { ok: true, description: a.info?.description ?? null };
      });
      await probe.close();
      if (info.ok) {
        console.log(`[probe] ${r.name} WebGPU adapter: ${JSON.stringify(info)}`);
        return { browser, recipe: r.name };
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
    return {
      frame: window.__laas?.stats?.frame ?? 0,
      cam: cam ? [cam.position.x, cam.position.y, cam.position.z].map((v) => +v.toFixed(1)) : null,
    };
  });
  const file = `${OUT}/watergrid_${WORLD}_${name}${TAG ? `_${TAG}` : ''}_${STAMP}.png`;
  await page.screenshot({ path: file });
  console.log(`[shot] ${name} → ${file} (frames ${f0}→${after.frame}, cam ${JSON.stringify(after.cam)})`);
  return file;
};

try {
  const url = `${BASE}/${WORLD === 'island' ? `?world=island${EXTRA}` : `?${EXTRA.slice(1)}`}`;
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

  await page.evaluate(() => {
    document.getElementById('overlay')?.style.setProperty('display', 'none');
  });

  // ---- in-page helpers ------------------------------------------------------
  await page.evaluate(() => {
    const h = window.__laasDbg.engine.heightfield;
    const cam = window.__laasDbg.engine.camera;
    const V3 = cam.position.constructor;
    const depthAt = (x, z) => h.waterYAtCpu(x, z) - h.heightAtCpu(x, z);
    window.__probe = {
      depthAt,
      water: (x, z) => h.waterYAtCpu(x, z),
      ground: (x, z) => h.heightAtCpu(x, z),
      seaLevel: h.seaLevel ?? null,
      /** widest open water: the candidate with the most wet samples around it */
      findOpenWater(span = 1700, step = 60) {
        let best = null;
        for (let x = -span; x <= span; x += step) {
          for (let z = -span; z <= span; z += step) {
            if (depthAt(x, z) < 0.4) continue;
            let wet = 0;
            for (let r = 30; r <= 240; r += 30) {
              for (let a = 0; a < 12; a++) {
                const th = (a / 12) * Math.PI * 2;
                if (depthAt(x + Math.cos(th) * r, z + Math.sin(th) * r) > 0.2) wet++;
              }
            }
            if (!best || wet > best.wet) best = { x, z, wet, depth: +depthAt(x, z).toFixed(2) };
          }
        }
        return best;
      },
      /** bearing (rad) with the longest uninterrupted run of water from (x,z) */
      bestBearing(x, z) {
        let best = { th: 0, run: -1 };
        for (let a = 0; a < 48; a++) {
          const th = (a / 48) * Math.PI * 2;
          let run = 0;
          for (let r = 5; r <= 400; r += 5) {
            if (depthAt(x + Math.cos(th) * r, z + Math.sin(th) * r) > 0.15) run = r;
            else break;
          }
          if (run > best.run) best = { th, run };
        }
        return best;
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

  // ---- poses ---------------------------------------------------------------
  const poseSea = async () => {
    const s = await page.evaluate(() => {
      const P = window.__probe;
      const o = P.findOpenWater();
      if (!o) return null;
      const b = P.bestBearing(o.x, o.z);
      const w = P.water(o.x, o.z);
      const px = o.x;
      const pz = o.z;
      const py = w + 4;
      const tx = px + Math.cos(b.th) * 26;
      const tz = pz + Math.sin(b.th) * 26;
      return {
        open: o,
        bearing: +((b.th * 180) / Math.PI).toFixed(1),
        run: b.run,
        water: +w.toFixed(2),
        cam: P.setCam(px, py, pz, tx, w, tz),
      };
    });
    console.log(`[pose] sea ${JSON.stringify(s)}`);
    return s;
  };

  const poseMouth = async () => {
    const m = await page.evaluate(() => {
      const P = window.__probe;
      const sea = P.seaLevel;
      if (sea == null) return null;
      const px = -432;
      const pz = 356;
      return {
        sea,
        groundAtCam: +P.ground(px, pz).toFixed(2),
        waterAtCam: +P.water(px, pz).toFixed(2),
        cam: P.setCam(px, sea + 5, pz, -419, sea + 0.5, 312),
      };
    });
    console.log(`[pose] mouth ${JSON.stringify(m)}`);
    return m;
  };

  const ablate = (flags) => page.evaluate((f) => {
    window.__laasDbg?.water?.setAblate?.(f);
  }, flags);

  if (want('sea')) {
    await poseSea();
    await shot('sea');
  }
  if (want('mouth') && WORLD === 'island') {
    await poseMouth();
    await shot('mouth');
  }
  if (want('sea_noripple') || want('mouth_noripple')) {
    await ablate(['ripple']);
    await page.waitForTimeout(3000);
    if (want('sea_noripple')) {
      await poseSea();
      await shot('sea_noripple', SETTLE + 10);
    }
    if (want('mouth_noripple') && WORLD === 'island') {
      await poseMouth();
      await shot('mouth_noripple', SETTLE + 10);
    }
    await ablate([]);
  }

  const frameA = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  await page.waitForTimeout(2000);
  const frameB = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  console.log(`[probe] frame loop ${frameA} → ${frameB}`);
} finally {
  const errors = logs.filter((l) => l.type === 'error' || l.type === 'pageerror');
  const shaderish = logs.filter((l) => /shader|pipeline|wgsl|compile|validation/i.test(l.text));
  console.log(`\n[console] ${logs.length} messages, ${errors.length} errors`);
  for (const e of errors.slice(0, 30)) console.log(`[${e.type}] ${e.text.slice(0, 1200)}`);
  for (const s of shaderish.slice(0, 20)) console.log(`[shaderish] ${s.text.slice(0, 600)}`);
  await browser.close();
}
