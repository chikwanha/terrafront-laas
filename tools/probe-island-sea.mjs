#!/usr/bin/env node
/**
 * probe-island-sea.mjs — island open-sea QA: world-edge seam + horizon.
 *
 * Boots `?world=island`, forces the clock to daylight, parks the god-mode
 * camera at the overview pose (0, sea+900, 2000) looking 24° down and at a low
 * seaward pose, writes a PNG for each, then decodes the overview PNG and
 * measures the pixels on BOTH sides of the world edge (clipmap side vs ocean
 * sheet side) plus the column between the sea and the horizon.
 *
 * Usage: node tools/run-probe.mjs 180 node tools/probe-island-sea.mjs
 * Env:   BASE (default http://127.0.0.1:8791 — dist + room server),
 *        OUT (default .shots), SETTLE (frames per shot, default 20), W/H
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const OUT = process.env.OUT ?? '.shots';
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

/** minimal 8-bit RGB/RGBA non-interlaced PNG decoder */
function decodePng(buf) {
  let p = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8) throw new Error('png: bit depth ' + body[8]);
      colorType = body[9];
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    p += 12 + len;
  }
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!ch) throw new Error('png: colour type ' + colorType);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const out = new Uint8Array(width * height * ch);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const f = raw[base];
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      let v = raw[base + 1 + i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (f !== 0) throw new Error('png: filter ' + f);
      cur[i] = v & 255;
    }
    out.set(cur, y * stride);
    prev = cur;
  }
  return { width, height, ch, data: out };
}

const px = (img, x, y) => {
  const i = (y * img.width + x) * img.ch;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
};
const fmt = (c) => `(${c.map((v) => String(v).padStart(3, ' ')).join(',')})`;
const diff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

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
      await probe.goto(`${BASE}/health`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      const info = await probe.evaluate(async () => {
        const gpu = navigator.gpu;
        if (!gpu) return { ok: false, why: 'no navigator.gpu' };
        const a = await gpu.requestAdapter();
        if (!a) return { ok: false, why: 'requestAdapter returned null' };
        const i = a.info ?? (a.requestAdapterInfo ? await a.requestAdapterInfo() : null);
        return { ok: true, vendor: i?.vendor ?? null, description: i?.description ?? null };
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

try {
  const url = `${BASE}/?world=island`;
  console.log(`[probe] ${recipe} opening ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 });

  let ready = false;
  for (let i = 0; i < 1600; i++) {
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

  console.log(
    `[probe] camera: ${await page.evaluate(() => {
      const c = window.__laasDbg?.engine?.camera;
      return c ? JSON.stringify({ near: c.near, far: c.far, fov: c.fov }) : 'n/a';
    })}`,
  );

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
    await page.waitForTimeout(1000);
  }
  console.log(
    `[probe] sky: ${await page.evaluate(() => {
      const s = window.__laasDbg?.sunSky;
      return s ? JSON.stringify({ tod: s.timeOfDay, sunY: s.sunDirWorld?.y }) : 'n/a';
    })}`,
  );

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
      setCam(px_, py_, pz_, tx, ty, tz) {
        window.__laas.flyCamEnabled?.(false);
        cam.position.set(px_, py_, pz_);
        cam.lookAt(tx, ty, tz);
        cam.updateMatrixWorld();
        window.__laas.flyCamEnabled?.(true);
        return { pos: [px_, py_, pz_].map((v) => +v.toFixed(1)) };
      },
      /** world → canvas pixel (the 16:9 frame box fills a 16:9 viewport) */
      project(x, y, z) {
        const v = new V3(x, y, z).project(cam);
        return [(v.x * 0.5 + 0.5) * innerWidth, (1 - (v.y * 0.5 + 0.5)) * innerHeight];
      },
    };
  });

  const shot = async (name, settle = SETTLE) => {
    await page.evaluate(async (n) => { await window.__laas?.settle?.(n); }, settle);
    await page.waitForTimeout(2000);
    const file = `${OUT}/island_sea_${name}_${STAMP}.png`;
    const buf = await page.screenshot({ path: file });
    console.log(`[shot] ${name} → ${file}`);
    return { file, img: decodePng(Buffer.from(buf)) };
  };

  // ---- overview: (0, sea+900, 2000) looking 24° down -------------------------
  const ov = await page.evaluate(() => {
    const sea = window.__laasDbg.engine.heightfield.seaLevel;
    const alt = 900;
    const dist = 2000;
    const pitch = (24 * Math.PI) / 180;
    const pose = window.__probe.setCam(0, sea + alt, dist, 0, sea, dist - alt / Math.tan(pitch));
    // the world edge straight ahead of the camera, on the water
    const edge = window.__probe.project(0, sea, -2044);
    const horizon = window.__probe.project(0, sea, -4e6);
    return { sea, pose, edge, horizon };
  });
  console.log(`[pose] overview ${JSON.stringify(ov)}`);
  const overview = await shot('overview', SETTLE + 10);

  // ---- seam: pixels just inside / just outside the world edge ----------------
  const ex = Math.round(ov.edge[0]);
  const ey = Math.round(ov.edge[1]);
  console.log(`[seam] world edge at canvas (${ex}, ${ey}); column scan x=${ex}`);
  for (let y = ey - 6; y <= ey + 6; y++) {
    console.log(`[seam] y=${y} ${fmt(px(overview.img, ex, y))}`);
  }
  let worst = 0;
  for (let dx = -40; dx <= 40; dx += 8) {
    const a = px(overview.img, ex + dx, ey - 4);
    const b = px(overview.img, ex + dx, ey + 4);
    worst = Math.max(worst, diff(a, b));
  }
  console.log(`[seam] max channel delta across the edge (±4 px, x±40): ${worst}`);

  // ---- horizon: column from the top of the frame down into the sea -----------
  const hy = Math.round(ov.horizon[1]);
  console.log(`[horizon] geometric horizon at canvas y=${hy}; column x=${ex}`);
  for (let y = Math.max(0, hy - 40); y <= Math.min(H - 1, hy + 60); y += 4) {
    console.log(`[horizon] y=${y} ${fmt(px(overview.img, ex, y))}`);
  }

  // ---- low seaward pose: 30 m over the water, looking out to sea -------------
  const low = await page.evaluate(() => {
    const P = window.__probe;
    const sea = window.__laasDbg.engine.heightfield.seaLevel;
    const px_ = 0;
    const pz_ = 800;
    const py_ = Math.max(P.ground(px_, pz_), sea) + 30;
    const pose = P.setCam(px_, py_, pz_, 0, sea, 8000);
    const edge = P.project(0, sea, 2044);
    const horizon = P.project(0, sea, 4e6);
    return { sea, pose, edge, horizon, ground: P.ground(px_, pz_) };
  });
  console.log(`[pose] low ${JSON.stringify(low)}`);
  const lowShot = await shot('low', SETTLE);
  const lx = Math.round(low.edge[0]);
  const ly = Math.round(low.edge[1]);
  const lhy = Math.round(low.horizon[1]);
  console.log(`[low] world edge at (${lx}, ${ly}), horizon at y=${lhy}`);
  for (let y = Math.max(0, lhy - 20); y <= Math.min(H - 1, ly + 20); y += 4) {
    console.log(`[low] y=${y} ${fmt(px(lowShot.img, lx, y))}`);
  }

  // ---- beach (the reference low pose from probe-island-shots) ----------------
  const beach = await page.evaluate(() => {
    const P = window.__probe;
    const sea = window.__laasDbg.engine.heightfield.seaLevel;
    const deg = (Math.atan2(320, -540) * 180) / Math.PI;
    const r = P.shoreRadius(deg);
    const a = (deg * Math.PI) / 180;
    const nx = Math.cos(a);
    const nz = Math.sin(a);
    const tx = -Math.sin(a);
    const tz = Math.cos(a);
    const rc = r - 12;
    const px_ = nx * rc;
    const pz_ = nz * rc;
    const py_ = Math.max(P.ground(px_, pz_), sea) + 1.7;
    return { deg: +deg.toFixed(1), shoreRadius: r, pose: P.setCam(px_, py_, pz_, px_ + tx * 35 + nx * 20, sea + 0.2, pz_ + tz * 35 + nz * 20) };
  });
  console.log(`[pose] beach ${JSON.stringify(beach)}`);
  await shot('beach', SETTLE);

  const frameA = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  await page.waitForTimeout(2000);
  const frameB = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  console.log(`[probe] frame loop ${frameA} → ${frameB}`);
} finally {
  const errors = logs.filter((l) => l.type === 'error' || l.type === 'pageerror');
  const warnings = logs.filter((l) => l.type === 'warning');
  const shaderish = logs.filter((l) => /shader|pipeline|wgsl|compile|validation/i.test(l.text));
  console.log(`\n[console] ${logs.length} messages, ${errors.length} errors, ${warnings.length} warnings`);
  for (const e of errors.slice(0, 30)) console.log(`[${e.type}] ${e.text.slice(0, 1200)}`);
  for (const w of warnings.slice(0, 30)) console.log(`[warning] ${w.text.slice(0, 600)}`);
  for (const s of shaderish.slice(0, 30)) console.log(`[shader] ${s.text.slice(0, 600)}`);
  await browser.close();
}
