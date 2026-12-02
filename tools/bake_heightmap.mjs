/**
 * Bake the LAAS GPU-generated heightfield into a binary heightmap that the
 * headless authoritative server (no GPU) can read. The browser already keeps
 * CPU mirrors (hf.cpuHeights / hf.cpuWaterY) after generation; we serialise
 * them via a Blob download so the multi-MB Float32Arrays never cross the CDP
 * JSON bridge.
 *
 * Format (little endian):
 *   magic 8B 'LAASHM01', version u32, res u32, simRes u32,
 *   worldSize f32, seed u32, flags u32 (bit0 heights, bit1 water), reserved u32
 *   -> 40 byte header, then heights (res*res f32), then water (simRes*simRes f32)
 *
 * Usage: node tools/bake_heightmap.mjs [outputPath]
 * Env: PRESET=low|high|ultra (default high), SEED=<uint32> (default 1),
 *      BASE_URL (default http://127.0.0.1:5173), CHROME_PATH.
 */
import { chromium } from 'playwright';
import { dirname, resolve } from 'node:path';
import { mkdirSync, renameSync } from 'node:fs';

const OUT = resolve(process.argv[2] ?? 'public/terrain/laas-heightmap.bin');
const PRESET = process.env.PRESET ?? 'high';
const SEED = Number(process.env.SEED ?? 1) >>> 0;
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const STAMP = new Date().toISOString().replace(/[:.]/g, '-');

const launchOpts = {
  headless: process.env.HEADED !== '1',
  ...(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {}),
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ],
};
// Bundled Chromium exposes a WebGPU adapter WITHOUT the SwiftShader ANGLE
// flags; forcing them makes requestAdapter() return null on this machine.
// The flags stay on for the default (no channel) path where they are needed.
if (!process.env.CHANNEL) {
  launchOpts.args.push(
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
  );
}
// Only pin a system Chrome when explicitly asked. The bundled playwright
// Chromium is the one that actually exposes a SwiftShader WebGPU adapter here.
if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch(launchOpts);

try {
  const page = await browser.newPage({ acceptDownloads: true });
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[console.error]', m.text());
  });

  const url = `${BASE}/?preset=${PRESET}&seed=${SEED}`;
  console.log(`[bake] opening ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

  let ready = false;
  for (let i = 0; i < 1200; i++) {
    ready = await page.evaluate(() => Boolean(window.__laas?.ready));
    if (ready) break;
    if (i % 40 === 0) {
      const msg = await page.evaluate(() => window.__laas?.progressMsg ?? '');
      console.log(`[bake] booting ${i * 500}ms ${msg}`);
    }
    await page.waitForTimeout(500);
  }
  if (!ready) throw new Error('LAAS never became ready');

  const info = await page.evaluate(() => {
    const hf = window.__laasDbg?.engine?.heightfield;
    if (!hf) return { error: 'no heightfield on __laasDbg.engine' };
    return {
      res: hf.res,
      simRes: hf.simRes,
      hLen: hf.cpuHeights?.length ?? 0,
      wLen: hf.cpuWaterY?.length ?? 0,
      sample00: hf.heightAtCpu?.(0, 0),
      sampleSpawn: hf.heightAtCpu?.(247, -20),
      water00: hf.waterYAtCpu?.(0, 0),
      worldSize: hf.worldSize ?? 4096,
    };
  });
  console.log('[bake] heightfield:', JSON.stringify(info));
  if (info.error || !info.hLen) throw new Error(info.error ?? 'empty cpuHeights');

  mkdirSync(dirname(OUT), { recursive: true });
  const tmp = `${OUT}.${STAMP}.tmp`;

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120000 }),
    page.evaluate(
      ({ res, simRes, seed, worldSize }) => {
        const hf = window.__laasDbg.engine.heightfield;
        const HEADER_BYTES = 40;
        const header = new ArrayBuffer(HEADER_BYTES);
        const dv = new DataView(header);
        const magic = 'LAASHM01';
        for (let i = 0; i < 8; i++) dv.setUint8(i, magic.charCodeAt(i));
        dv.setUint32(8, 1, true);
        dv.setUint32(12, res, true);
        dv.setUint32(16, simRes, true);
        dv.setFloat32(20, worldSize, true);
        dv.setUint32(24, seed >>> 0, true);
        dv.setUint32(28, 0b11, true); // heights + water
        dv.setUint32(32, 0, true);
        dv.setUint32(36, 0, true);
        const h = hf.cpuHeights;
        const w = hf.cpuWaterY;
        const blob = new Blob([header, h.buffer, w.buffer], {
          type: 'application/octet-stream',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `laas-heightmap-${res}.bin`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      },
      {
        res: info.res,
        simRes: info.simRes,
        seed: SEED,
        worldSize: info.worldSize,
      },
    ),
  ]);
  await download.saveAs(tmp);
  renameSync(tmp, OUT);
  console.log(`[bake] wrote ${OUT}`);
  console.log(
    `[bake] expected bytes = 40 + ${info.res}²*4 + ${info.simRes}²*4 = ` +
      `${40 + info.res * info.res * 4 + info.simRes * info.simRes * 4}`,
  );
} finally {
  await browser.close();
}
