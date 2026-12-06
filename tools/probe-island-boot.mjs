/**
 * probe-island-boot.mjs — M0 acceptance: `?world=island` boots into the island,
 * and `/` still boots the default LAAS world unchanged.
 *
 * WORLD=island now boots a COPY of the default map with a sea cut around it
 * (the earlier Python-baked island was parked). Checks:
 *   - no console errors / pageerrors
 *   - the engine reports a heightfield whose res/simRes match the bin
 *   - the centre is byte-identical to laas-heightmap.bin (it IS a copy)
 *   - all bearings meet deep water and clampToWorld pulls back from the sea
 *   - the player spawns on dry ground inside the coast
 *   - the frame loop is actually advancing
 *
 * WORLD=laas is the no-regression check for the default world: it must load
 * `laas-heightmap.bin` (simRes 1024), keep the bin↔GPU-readback drift at or
 * below the measured pre-change baseline (0.0583 m), and still spawn inside
 * the 470 m play disc. Baseline measured by `git stash` + rebuild + this probe.
 *
 * Usage: node tools/probe-island-boot.mjs
 * Env:   BASE (default http://127.0.0.1:8791), WORLD=island|laas (default island)
 *
 * Launch flags matter on this machine: the bundled headless Chromium with the
 * SwiftShader flags returns NO WebGPU adapter here ("requestAdapter returned
 * null"), so the default path is HEADED system Chrome on the real GPU
 * (--use-angle=d3d11) — the same configuration the project's other probes use.
 * A run that boots on a software adapter reports "0 errors" while the game loop
 * never starts, which is a false negative, not a pass.
 */
import fs from 'node:fs';
import { chromium } from 'playwright';
import { installHeightmap } from '../src/shared/heightmap.js';
import { setWorld, clampToWorld } from '../src/shared/terrain.js';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const WORLD = process.env.WORLD ?? 'island';
const HEADED = process.env.HEADED !== '0';

const browser = await chromium.launch({
  headless: !HEADED,
  ...(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' }),
  args: [
    '--no-sandbox',
    '--no-first-run',
    '--window-position=40,40',
    '--use-angle=d3d11',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ],
});

let failed = 0;
const say = (ok, msg) => {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${msg}`);
  if (!ok) failed++;
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  const logs = [];
  page.on('console', (m) => {
    const t = m.text();
    logs.push(`[${m.type()}] ${t}`);
    if (m.type() === 'error') errors.push(t);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.setDefaultTimeout(240000);

  const query = WORLD === 'island' ? 'world=island' : '';
  const url = `${BASE}/?${query}`;
  console.log(`[probe] opening ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });

  // Boot can take a while on SwiftShader (scene build + first-frame shader
  // compiles). Poll rather than sleep.
  let ready = false;
  for (let i = 0; i < 480; i++) {
    ready = await page.evaluate(
      () => Boolean(window.__laas?.ready || window.__laas?.error != null),
    );
    if (ready) break;
    if (i % 20 === 0) {
      const msg = await page.evaluate(() => window.__laas?.progressMsg ?? '');
      console.log(`[probe] booting ${i * 500}ms — ${msg}`);
    }
    await page.waitForTimeout(500);
  }
  const bootErr = await page.evaluate(() => window.__laas?.error ?? null);
  say(ready && !bootErr, `boot ${bootErr ? `failed: ${bootErr}` : 'reached ready'}`);
  if (!ready || bootErr) {
    console.log(logs.slice(-40).join('\n'));
    throw new Error('boot did not complete');
  }

  // The heightfield the RENDERER installed.
  const hf = await page.evaluate(() => {
    const h = window.__laasDbg?.engine?.heightfield;
    if (!h) return null;
    return {
      res: h.res,
      simRes: h.simRes,
      hasWater: Boolean(h.waterY),
      hasBiome: Boolean(h.biomeTex),
      hasFields: Boolean(h.fieldsTex),
      hasNormal: Boolean(h.normalTex),
      hasNoise: Boolean(h.noiseA && h.noiseB),
      hasFar: Boolean(h.waterYFar),
      cpuLen: h.cpuHeights?.length ?? 0,
    };
  });
  console.log('[probe] heightfield:', JSON.stringify(hf));
  say(Boolean(hf), 'renderer heightfield exists');
  if (hf) {
    say(hf.res === 2048, `heightfield res 2048 (got ${hf.res})`);
    // Both worlds now share the same 2048/1024 grid: the island is a copy of
    // the default map. simRes alone can no longer tell them apart; the island
    // branch below proves difference by sampling the cut sea and the centre.
    say(hf.simRes === 1024, `simRes 1024 (got ${hf.simRes}) — ${WORLD} 高度图`);
    say(hf.hasWater && hf.hasBiome && hf.hasFields && hf.hasNormal && hf.hasNoise && hf.hasFar,
      'all derived maps built (water/biome/fields/normal/noise/farWater)');
    say(hf.cpuLen === hf.res * hf.res, 'CPU mirror matches res²');
  }

  if (WORLD === 'laas') {
    // ---- Default-world regression ----------------------------------------
    // Do NOT assert island elevations here. Instead prove the renderer loaded
    // the DEFAULT bin and nothing about it moved: read the raw texel floats
    // straight off disk in Node, sample the renderer's CPU mirror at the
    // matching texel centres, and require an exact match.
    const fs = await import('node:fs');
    const crypto = await import('node:crypto');
    const bin = 'public/terrain/laas-heightmap.bin';
    const buf = fs.readFileSync(bin);
    const res = buf.readUInt32LE(12);
    const worldSize = buf.readFloatLE(20);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const stat = fs.statSync(bin);
    console.log(`[probe] ${bin} sha256=${sha.slice(0, 16)} mtime=${stat.mtime.toISOString()}`);
    say(buf.length === 40 + res * res * 4 + 1024 * 1024 * 4, `bin 字节数未变 (${buf.length})`);

    // texel i centre in world space, per heightmap.js: gx = (x/ws + 0.5)*res - 0.5
    const idx = [];
    for (let k = 0; k < 12; k++) {
      const i = Math.round(((k + 0.5) / 12) * res);
      const j = Math.round(((k * 7 + 3) % res));
      idx.push([i, j]);
    }
    const texel = (i, j) => {
      const x = ((i + 0.5) / res) * worldSize - worldSize / 2;
      const z = ((j + 0.5) / res) * worldSize - worldSize / 2;
      const want = buf.readFloatLE(40 + (j * res + i) * 4);
      return { x, z, want };
    };
    const probes = idx.map(([i, j]) => texel(i, j));
    const got = await page.evaluate(
      (ps) => ps.map((p) => ({
        h: window.__laasDbg?.engine?.heightfield?.heightAtCpu?.(p.x, p.z) ?? null,
      })),
      probes,
    );
    let worstBin = 0;
    probes.forEach((p, k) => {
      const g = got[k].h;
      const d = g === null ? Infinity : Math.abs(g - p.want);
      worstBin = Math.max(worstBin, d);
    });
    // NOT "exact match": in the default world `cpuHeights` is read back from the
    // GPU (Heightfield.generate), it does not come from this bin — the bin only
    // feeds the server. So bin↔GPU can never be bit-identical. The measured
    // drift on the pre-change baseline (git stash + rebuild + same probe) is
    // 0.0583 m; anything above that means the default terrain changed.
    const BIN_GPU_BASELINE = 0.0583;
    say(
      worstBin <= BIN_GPU_BASELINE + 0.005,
      `默认地形未变：bin↔GPU 回读漂移 ${worstBin.toFixed(4)} m (基线 ${BIN_GPU_BASELINE})`,
    );

    // Spawn must still sit inside the default world's 470 m play disc.
    const pose = await page.evaluate(() => window.__laas?.getPose?.() ?? null);
    if (pose) {
      const r = Math.hypot(pose.p[0], pose.p[2]);
      say(r < 470, `默认世界出生点在 PLAY_RADIUS 470 内 (r=${r.toFixed(0)})`);
    }
  } else {
    // The interior must still be a byte-for-byte copy of the default map.
    // The current generator deliberately re-cuts the river channels and the
    // valley lake, so sample points AWAY from those edits. These five texel
    // centres are untouched in the current bake; if a future river reroute
    // moves under one of them, pick another — do not relax the exact check.
    // Sample at texel CENTRES: heightAtCpu() bilinearly interpolates, while
    // the file holds one float per texel. Comparing a texel centre against a
    // nearest-neighbour read elsewhere reports a false ~2 m "difference".
    const dflt = fs.readFileSync('public/terrain/laas-heightmap.bin');
    const dres = dflt.readUInt32LE(12);
    const dws = dflt.readFloatLE(20);
    const centreIdx = [[1024, 1024], [1124, 1024], [1024, 924], [1174, 1174], [874, 874]];
    const centre = centreIdx.map(([i, j]) => [
      ((i + 0.5) / dres) * dws - dws / 2,
      ((j + 0.5) / dres) * dws - dws / 2,
    ]);
    const want = centreIdx.map(([i, j]) => dflt.readFloatLE(40 + (j * dres + i) * 4));
    const got = await page.evaluate((pts) => pts.map(([x, z]) =>
      window.__laasDbg?.engine?.heightfield?.heightAtCpu?.(x, z) ?? null), centre);
    let worst = 0;
    centre.forEach(([x, z], k) => {
      worst = Math.max(worst, got[k] === null ? Infinity : Math.abs(got[k] - want[k]));
    });
    say(worst <= 0.01, `内部非河谷地形是默认图的逐位副本 (${centre.length} 点，最大差 ${worst.toFixed(4)} m)`);

    // Boundary rule: install the same bin in this process and check the shore.
    // (Do NOT try to import /src/shared/terrain.js from the browser page — the
    // probe runs against dist, where that path 404s as a MIME-type console error.)
    const islandBin = fs.readFileSync('public/terrain/island-heightmap.bin');
    installHeightmap(islandBin);
    setWorld('island');
    // The island is an irregular polar coast, so a fixed ring is land in some
    // bearings and sea in others. Use the SAME generated coastline the minimap
    // draws: sample 300 m beyond each shore radius.
    const { ISLAND_COASTLINE } = await import('../src/shared/island-coast.js');
    let deepBearings = 0;
    for (const [deg, shore] of ISLAND_COASTLINE) {
      const a = deg * Math.PI / 180;
      const rr = shore + 300;
      const x = rr * Math.cos(a), z = rr * Math.sin(a);
      const [cx, cz] = clampToWorld(x, z, 10);
      if (Math.hypot(cx, cz) < rr - 30) deepBearings++;
    }
    say(deepBearings === ISLAND_COASTLINE.length,
      `全向海岸把外海拉回岸内 (${deepBearings}/${ISLAND_COASTLINE.length})`);
    // Lake is intentionally OUT: the old SW lake must now be open sea.
    const lake = await page.evaluate(() => {
      const h = window.__laasDbg?.engine?.heightfield;
      return {
        ground: h?.heightAtCpu?.(-1380, 1290) ?? null,
        water: h?.waterYAtCpu?.(-1380, 1290) ?? null,
      };
    });
    say(lake.ground !== null && lake.water - lake.ground > 4,
      `旧湖心 (-1380,1290) 已削成外海，水深 ${(lake.water - lake.ground).toFixed(2)} m`);

    // The minimap river overlay must exist and lie inside the island.
    // `ISLAND_RIVERS` is { main, river1..riverN }, each an array of runs.
    const { ISLAND_RIVERS, ISLAND_LAKE } = await import('../src/shared/island-rivers.js');
    const riverNames = Object.keys(ISLAND_RIVERS);
    const riverRuns = riverNames.flatMap((name) => ISLAND_RIVERS[name]);
    const riverPts = riverRuns.flat();
    // The generator now emits 2° steps (it used to be 5°). Derive the step
    // instead of hardcoding it, or every river point samples the wrong shore.
    const coastStep = ISLAND_COASTLINE[1][0] - ISLAND_COASTLINE[0][0];
    // River mouths are deliberately extended through the beach and a little
    // offshore (the estuary bed channel), so allow 30 m of overshoot; anything
    // beyond that means the centreline escaped the island.
    const outside = riverPts.filter(([x, z]) => {
      const deg = ((Math.atan2(z, x) * 180 / Math.PI) + 360) % 360;
      const k = Math.round(deg / coastStep) % ISLAND_COASTLINE.length;
      return Math.hypot(x, z) > ISLAND_COASTLINE[k][1] + 30;
    }).length;
    say(riverNames.length >= 2 && riverRuns.length >= 2 && riverPts.length > 30 && outside === 0,
      `小地图河道 ${riverNames.length} 条 / ${riverRuns.length} 段 / ${riverPts.length} 点，除入海口外全在岸内`);

    // The new valley lake is a central feature of the beautified island; the
    // old SW lake is gone, so this is the only inland water body to guard.
    const lakeX = ISLAND_LAKE.reduce((s, p) => s + p[0], 0) / ISLAND_LAKE.length;
    const lakeZ = ISLAND_LAKE.reduce((s, p) => s + p[1], 0) / ISLAND_LAKE.length;
    const newLake = await page.evaluate(([x, z]) => {
      const h = window.__laasDbg?.engine?.heightfield;
      return {
        ground: h?.heightAtCpu?.(x, z) ?? null,
        water: h?.waterYAtCpu?.(x, z) ?? null,
      };
    }, [lakeX, lakeZ]);
    say(ISLAND_LAKE.length > 20 && newLake.ground !== null && newLake.water - newLake.ground > 1.5,
      `谷湖 ${ISLAND_LAKE.length} 个轮廓点，中心水深 ${(newLake.water - newLake.ground).toFixed(2)} m`);

    const shore0 = ISLAND_COASTLINE[0][1];
    const [bx, bz] = clampToWorld(shore0 + 300, 0, 10);
    say(Math.hypot(bx, bz) < shore0 + 270 && Math.hypot(bx, bz) > 200,
      `外海 (${shore0 + 300},0) → (${bx.toFixed(0)}, ${bz.toFixed(0)})，不是 470 m 圆盘`);

    // Where did the player end up? Must be dry land, inside the coast.
    // getPose() is the CAMERA; the boom can hang over water while the body is
    // on dry sand, so read the authoritative body from window.terrafront.me.
    const pose = await page.evaluate(() => {
      const me = window.terrafront?.me;
      const cam = window.__laas?.getPose?.() ?? null;
      return me
        ? { p: [me.x, me.y, me.z], cam: cam?.p ?? null }
        : cam;
    });
    console.log('[probe] pose:', JSON.stringify(pose));
    if (pose) {
      const p = pose.p;
      const inside = await page.evaluate(([x, z]) => {
        const h = window.__laasDbg?.engine?.heightfield;
        return {
          ground: h?.heightAtCpu?.(x, z) ?? null,
          water: h?.waterYAtCpu?.(x, z) ?? null,
        };
      }, [p[0], p[2]]);
      const dry = inside.ground !== null && inside.ground > inside.water + 0.05;
      say(dry, `出生点 (${p[0].toFixed(0)}, ${p[2].toFixed(0)}) 是干地 `
        + `(地面 ${inside.ground?.toFixed?.(1)} / 水面 ${inside.water?.toFixed?.(1)})`);
      say(Math.hypot(p[0], p[2]) < 900, '出生点在海岸内');
    }
  }

  // Frame loop alive? (A hung loop is the classic SwiftShader false negative.)
  const f0 = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  await page.waitForTimeout(2000);
  const f1 = await page.evaluate(() => window.__laas?.stats?.frame ?? 0);
  say(f1 > f0, `帧循环在跑 (${f0} → ${f1})`);

  say(errors.length === 0, `console 零错误 (${errors.length})`);
  if (errors.length) console.log(errors.slice(0, 12).join('\n'));
} finally {
  await browser.close();
}

console.log('');
console.log(failed === 0 ? `ALL PASS (world=${WORLD})` : `${failed} FAIL (world=${WORLD})`);
process.exit(failed === 0 ? 0 : 1);
