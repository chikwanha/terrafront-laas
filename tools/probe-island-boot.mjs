/**
 * probe-island-boot.mjs — M0 acceptance: `?world=island` boots into the island,
 * and `/` still boots the default LAAS world unchanged.
 *
 * WORLD=island checks that the BAKED heightfield actually reaches the GPU and
 * the CPU:
 *   - no console errors / pageerrors
 *   - the engine reports a heightfield whose res matches the bin header
 *   - terrainHeight() at known POIs matches the design elevations
 *   - the player spawns on dry ground inside the island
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
import { chromium } from 'playwright';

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
    // The two worlds are told apart by simRes: the island bake is 2048/2048,
    // the default LAAS map is 2048/1024. If a future refactor ever makes the
    // island silently fall back to the default bin, this is the line that
    // catches it.
    const wantSim = WORLD === 'island' ? 2048 : 1024;
    say(hf.simRes === wantSim, `simRes ${wantSim} (got ${hf.simRes}) — ${WORLD} 高度图`);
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
    // Sample the same points the baker printed, through the RENDERER's CPU
    // mirror. (Do not import /src/shared/terrain.js from the page: the probe runs
    // against the built dist, where that path does not exist and the 404 comes
    // back as a MIME-type console error.)
    const samples = await page.evaluate(() => {
      const pts = [
        ['松溪村', 0, 0, 147.5],
        ['柳湾村', 330, 575, 169.1],
        ['石塘村', 600, -170, 170.5],
        ['风车山', -620, 720, 207.1],
        ['林中神殿', -820, -400, 176.5],
        // 机场随 owner 的"西移 100 m"决定从 (840,-450) 挪到 (740,-450)，
        // 目标高程也随新位置的地形变成 163.2。
        ['简易机场', 740, -450, 163.2],
        ['镜湖心', -20, 640, 158.0],
      ];
      const hfDbg = window.__laasDbg?.engine?.heightfield;
      return pts.map(([name, x, z, want]) => ({
        name,
        x,
        z,
        want,
        got: hfDbg?.heightAtCpu?.(x, z) ?? null,
        water: hfDbg?.waterYAtCpu?.(x, z) ?? null,
      }));
    });
    let worst = 0;
    for (const s of samples) {
      const ok = s.got !== null && Math.abs(s.got - s.want) <= 0.5;
      worst = Math.max(worst, Math.abs((s.got ?? 0) - s.want));
      say(ok, `${s.name} (${s.x},${s.z}) 高程 ${s.got?.toFixed?.(1)} (设计 ${s.want})`);
    }
    console.log(`[probe] 最大高程误差 ${worst.toFixed(2)} m`);

    // Where did the player end up? Must be dry land, inside the island.
    const pose = await page.evaluate(() => window.__laas?.getPose?.() ?? null);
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
      say(Math.hypot(p[0], p[2]) < 1800, '出生点在岛内');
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
