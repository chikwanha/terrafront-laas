/**
 * Heightfield — owner of all terrain GPU state. Orchestrates the generation
 * passes (synthesis → erosion → hydrology → classification) and exposes
 * buffers/textures + TSL sampling helpers to the rest of the engine.
 *
 * Layout: row-major res×res grids; texel (x,y) ↔ world
 * ((x+0.5)/res − 0.5)·WORLD_SIZE on both axes (x→world x, y→world z).
 */

import { FloatType, HalfFloatType, LinearFilter, NearestFilter, RedFormat } from 'three';
import type { ComputeNode, Renderer } from 'three/webgpu';
import { StorageTexture } from 'three/webgpu';
import {
  Fn,
  If,
  Return,
  clamp,
  float,
  floor,
  fract,
  instanceIndex,
  instancedArray,
  mix,
  texture,
  textureStore,
  uvec2,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { LaasParams } from '../core/Params';
import type { WorldSeed } from '../core/Seed';
import { ISLAND_SEA_LEVEL } from '../shared/island-coast.js';
import { bilerpFloatBuffer, uvToGrid } from '../gpu/BufferSample';
import { bakeNoiseTextures } from '../gpu/passes/NoiseBake';
import type { NF, NI, NV2, NV3 } from '../gpu/TSLTypes';
import { runBiomeSnow } from '../gpu/passes/BiomeSnow';
import { runErosion } from '../gpu/passes/Erosion';
import { runFlowRivers, type FlowResult } from '../gpu/passes/FlowRivers';
import {
  runHeightSynthesis,
  type FloatBuffer,
  type SynthesisResult,
} from '../gpu/passes/HeightSynthesis';
import { makeMacroParams, type MacroParams } from './MacroMap';
import {
  LAKE_LEVEL,
  RELIEF_SCALE,
  WORLD_SIZE,
  qualityConfig,
  type QualityConfig,
} from './WorldConst';

export type ProgressFn = (p: number, msg: string) => void;

export class Heightfield {
  readonly cfg: QualityConfig;
  readonly mp: MacroParams;
  readonly res: number;

  /** final height (m), res×res storage buffer — single source of truth */
  readonly height: SynthesisResult['height'];
  readonly hardness: SynthesisResult['hardness'];
  /** pre-erosion copy kept for the ?scene=terrain split view */
  preErosion: FloatBuffer | null = null;
  /** erosion by-products at sim res (moisture/soil hints for later passes) */
  simWater: FloatBuffer | null = null;
  simSediment: FloatBuffer | null = null;
  simRes = 0;
  /** hydrology outputs at sim res */
  flow: FlowResult | null = null;
  /** renderable water surface (m) at sim res: carved bed + riverDepth at
   *  water cells; DRY cells hold simBed − 2 so bilinear shorelines cut
   *  below the banks (f32 buffer — f16 textures quantize ~1 m up here) */
  waterY: FloatBuffer | null = null;
  /** min-reduced waterY (simRes/8) for FAR clipmap levels: coarse vertices
   *  sampling the full field stretch one wet texel across a whole 48 m
   *  cell — "mountains half covered in water" from afar. The min makes
   *  distance conservative: narrow channels vanish, lakes survive. */
  waterYFar: FloatBuffer | null = null;
  waterFarRes = 0;
  /** rgba16f at sim res: moisture, flowStrength, riverDepth, waterSurface W */
  fieldsTex: StorageTexture | null = null;
  /** rgba8 at full res: biomeId/8, snow, vegDensity, rockExposure */
  biomeTex: StorageTexture | null = null;
  /** CPU height mirror for camera clamping / tools (filled by readback) */
  cpuHeights: Float32Array | null = null;
  /** CPU waterY mirror (sim res) — underwater camera guard */
  cpuWaterY: Float32Array | null = null;
  /** baked-world sea level (m) — null for the synthesised default world */
  seaLevel: number | null = null;

  /** r32float height texture (nearest-sample / textureLoad only) */
  readonly heightTex: StorageTexture;
  /** rgba16f: xyz = world-space normal, w = slope (rise/run) */
  readonly normalTex: StorageTexture;
  /** baked tileable noise (see NoiseBake channel map) — materials sample these */
  noiseA: StorageTexture | null = null;
  noiseB: StorageTexture | null = null;

  private constructor(
    cfg: QualityConfig,
    mp: MacroParams,
    synth: SynthesisResult,
    heightTex: StorageTexture,
    normalTex: StorageTexture,
  ) {
    this.cfg = cfg;
    this.mp = mp;
    this.res = synth.res;
    this.height = synth.height;
    this.hardness = synth.hardness;
    this.heightTex = heightTex;
    this.normalTex = normalTex;
  }

  static async generate(
    renderer: Renderer,
    params: LaasParams,
    seed: WorldSeed,
    progress: ProgressFn,
  ): Promise<Heightfield> {
    const cfg = qualityConfig(params.preset);
    const mp = makeMacroParams(seed);

    progress(0.04, `地形：生成 ${cfg.heightRes}² 高度场`);
    const synth = await runHeightSynthesis(renderer, cfg.heightRes, mp);

    const heightTex = new StorageTexture(cfg.heightRes, cfg.heightRes);
    heightTex.type = FloatType;
    heightTex.format = RedFormat;
    heightTex.magFilter = NearestFilter;
    heightTex.minFilter = NearestFilter;
    heightTex.generateMipmaps = false;

    const normalTex = new StorageTexture(cfg.heightRes, cfg.heightRes);
    normalTex.type = HalfFloatType;
    // Nearest-sampled normals turn every texel into a facet; on a grazing slope
    // that reads as a regular row of pleats. Linear costs nothing and matches
    // what the height grid actually resolves (2 m for laas, 1 m for the island).
    normalTex.magFilter = LinearFilter;
    normalTex.minFilter = LinearFilter;
    normalTex.generateMipmaps = false;

    const hf = new Heightfield(cfg, mp, synth, heightTex, normalTex);

    const noise = await bakeNoiseTextures(renderer);
    hf.noiseA = noise.texA;
    hf.noiseB = noise.texB;

    // --- erosion at sim res, then detail-preserving compose back to full res --
    progress(0.08, `地形：生成 ${cfg.simRes}² 侵蚀网格`);
    const synthSim = await runHeightSynthesis(renderer, cfg.simRes, mp);

    progress(0.1, `地形：侵蚀（${cfg.erosionIters} 轮）`);
    const erosion = await runErosion(renderer, synthSim.height, synthSim.hardness, {
      res: cfg.simRes,
      texel: WORLD_SIZE / cfg.simRes,
      iters: cfg.erosionIters,
      onProgress: (d, t) => progress(0.1 + 0.45 * (d / t), `地形：侵蚀 ${d}/${t}`),
    });
    hf.simWater = erosion.water;
    hf.simSediment = erosion.sediment;
    hf.simRes = cfg.simRes;

    // hydrology BEFORE compose: river carve must reach the full-res field
    hf.flow = await runFlowRivers(renderer, erosion.eroded, erosion.water, {
      res: cfg.simRes,
      texel: WORLD_SIZE / cfg.simRes,
      seed: seed.sub('hydrology'),
      mp,
      hardness: synthSim.hardness,
      onProgress: (msg, frac) => progress(0.55 + frac * 0.12, msg),
    });

    // water render surface from the CARVED sim bed (runFlowRivers mutates
    // erosion.eroded in place: carve + talus relax)
    hf.waterY = await Heightfield.buildWaterY(
      renderer,
      erosion.eroded,
      hf.flow.waterYRaw,
      cfg.simRes,
    );
    hf.waterFarRes = Math.floor(cfg.simRes / 8);
    hf.waterYFar = await Heightfield.reduceWaterY(renderer, hf.waterY, cfg.simRes, 8);

    progress(0.7, '地形：合成侵蚀场');
    await hf.composeEroded(renderer, synthSim.height, erosion.eroded);

    progress(0.76, `地形：压缩起伏 ×${RELIEF_SCALE}`);
    await hf.compressRelief(renderer);

    progress(0.82, '地形：推导贴图');
    await hf.rebuildDerivedMaps(renderer);
    await hf.buildFieldsTex(renderer);

    progress(0.88, '地形：生态与积雪分类');
    if (!hf.fieldsTex) throw new Error('fieldsTex missing before biome pass');
    hf.biomeTex = await runBiomeSnow(renderer, hf.height, {
      res: hf.res,
      mp,
      normalTex: hf.normalTex,
      fieldsTex: hf.fieldsTex,
    });

    progress(0.93, '地形：回读高度给相机');
    const ab = await renderer.getArrayBufferAsync(hf.height.value);
    hf.cpuHeights = new Float32Array(ab);
    const wab = await renderer.getArrayBufferAsync(hf.waterY.value);
    hf.cpuWaterY = new Float32Array(wab);
    return hf;
  }

  /**
   * Baked-world path (island preset): install an ALREADY-FINAL heightfield and
   * water surface straight from `public/terrain/island-heightmap.bin`, skipping
   * synthesis / erosion / hydrology / relief compression entirely.
   *
   * Why a separate path instead of a flag in `generate()`: LAAS's default world
   * is GPU-synthesised, and `generate()` must keep behaving identically for it
   * (AGENT_BUILD_PLAN §2.1 — the island may not touch the default world). The
   * island bin is the default map copied verbatim inside the coast and cut down
   * to sea outside it (`tools/make-coast-island.mjs`), so there is nothing to
   * synthesise or erode; re-running erosion would rewrite the copied terrain.
   *
   * `heights` and `water` are the LAASHM01 payloads, both row-major with
   * `index = z*res + x` and world origin at the grid centre — i.e. exactly the
   * layout `heightmap.js` samples on the CPU, so the GPU and the authoritative
   * server agree to the texel.
   *
   * `water` already encodes dry cells as "3×3 neighbourhood-min bed − 2 m"
   * (done by the baker), so it is installed verbatim: rewriting it here would
   * double-apply that rule.
   */
  static async fromBaked(
    renderer: Renderer,
    params: LaasParams,
    seed: WorldSeed,
    progress: ProgressFn,
    baked: {
      heights: Float32Array;
      water: Float32Array;
      res: number;
      simRes: number;
      worldSize: number;
    },
  ): Promise<Heightfield> {
    const { res, simRes, worldSize } = baked;
    if (baked.heights.length !== res * res) {
      throw new Error(`fromBaked: heights ${baked.heights.length} !== ${res}²`);
    }
    if (baked.water.length !== simRes * simRes) {
      throw new Error(`fromBaked: water ${baked.water.length} !== ${simRes}²`);
    }
    if (worldSize !== WORLD_SIZE) {
      // Every uv conversion in the engine (uvFromWorld, Scatter, TerrainTiles)
      // hardcodes WORLD_SIZE; a different world size would silently shear the
      // whole world. Fail loudly rather than render a plausible-looking lie.
      throw new Error(`fromBaked: worldSize ${worldSize} !== engine WORLD_SIZE ${WORLD_SIZE}`);
    }

    const cfg: QualityConfig = { heightRes: res, simRes, erosionIters: 0, tileVerts: 49 };
    const mp = makeMacroParams(seed);

    progress(0.04, `地形：载入烘焙高度场 ${res}²`);

    // CPU arrays straight into storage buffers (instancedArray accepts a
    // TypedArray and uploads it — no compute pass needed).
    const height = instancedArray(baked.heights as Float32Array<ArrayBuffer>, 'float');
    const hardness = instancedArray(new Float32Array(res * res).fill(0.5), 'float');
    const waterY = instancedArray(baked.water as Float32Array<ArrayBuffer>, 'float');

    const heightTex = new StorageTexture(res, res);
    heightTex.type = FloatType;
    heightTex.format = RedFormat;
    heightTex.magFilter = NearestFilter;
    heightTex.minFilter = NearestFilter;
    heightTex.generateMipmaps = false;

    const normalTex = new StorageTexture(res, res);
    normalTex.type = HalfFloatType;
    // see the synth path: nearest normals = per-texel facets
    normalTex.magFilter = LinearFilter;
    normalTex.minFilter = LinearFilter;
    normalTex.generateMipmaps = false;

    const hf = new Heightfield(cfg, mp, { height, hardness, res }, heightTex, normalTex);
    hf.simRes = simRes;
    hf.waterY = waterY;
    hf.cpuHeights = baked.heights;
    hf.cpuWaterY = baked.water;
    hf.seaLevel = ISLAND_SEA_LEVEL;

    const noise = await bakeNoiseTextures(renderer);
    hf.noiseA = noise.texA;
    hf.noiseB = noise.texB;

    progress(0.3, '地形：远景水面归约');
    hf.waterFarRes = Math.floor(simRes / 8);
    hf.waterYFar = await Heightfield.reduceWaterY(renderer, waterY, simRes, 8);

    progress(0.5, '地形：推导法线与坡度');
    await hf.rebuildDerivedMaps(renderer);

    progress(0.7, '地形：水文场');
    hf.flow = Heightfield.buildBakedFlow(baked.heights, res, baked.water, simRes);
    await hf.buildFieldsTex(renderer);

    progress(0.85, '地形：生态与积雪分类');
    if (!hf.fieldsTex) throw new Error('fieldsTex missing before biome pass');
    hf.biomeTex = await runBiomeSnow(renderer, hf.height, {
      res: hf.res,
      mp,
      normalTex: hf.normalTex,
      fieldsTex: hf.fieldsTex,
      seaLevel: hf.seaLevel,
    });

    progress(1, '地形就绪');
    return hf;
  }

  /**
   * Hydrology fields for a baked world, computed on the CPU from the baked
   * arrays and uploaded as typed arrays (no compute kernel needed — the baked
   * world has no simulated flow to derive them from):
   *   - waterSurface: the baked water level where wet, else the ground
   *   - riverDepth:   water depth (m), 0 on dry cells
   *   - moisture:     wet cells → 1, dry cells → 0.35
   *   - flowStrength / flowDir: derived from the water-surface gradient, so
   *     the island's rivers actually flow (0 on the flat sea / flat lake)
   *   - waterYRaw:    the baked surface, −1e4 where dry (same sentinel as the
   *                   simulated path, so nothing downstream needs a branch)
   *
   * TWO traps here, both of which silently zeroed every tree in the island:
   *  1. `heights` is a RES² array (2048²) while `water` is SIM² (1024²).
   *     Indexing both with `i < sim²` reads only the first quarter of the
   *     heightmap, pairing each cell with the wrong ground. Sample the height
   *     array bilinearly at the sim cell's world position instead.
   *  2. Both baked arrays are ALREADY relief-compressed (they come straight
   *     from the default world's cpu mirror). `buildFieldsTex()` compresses
   *     `waterSurface` once more, so undo RELIEF_SCALE here first — otherwise
   *     every shoreline reads as metres of standing water and scatter rejects
   *     the whole island.
   */
  private static buildBakedFlow(
    heights: Float32Array,
    heightRes: number,
    water: Float32Array,
    simRes: number,
  ): FlowResult {
    const count = simRes * simRes;
    const drySentinel = -1e4;
    const expand = (v: number): number => (v - LAKE_LEVEL) / RELIEF_SCALE + LAKE_LEVEL;

    const waterSurface = new Float32Array(count);
    const flowStrength = new Float32Array(count);
    const riverDepth = new Float32Array(count);
    const flowDir = new Float32Array(count * 2);
    const moisture = new Float32Array(count);
    const waterYRaw = new Float32Array(count);
    // expanded water surface + wet flags, kept for the gradient pass below
    const wExp = new Float32Array(count);
    const wet = new Uint8Array(count);

    for (let y = 0; y < simRes; y++) {
      // sim-cell centre → continuous grid coords on the full-res heightfield
      const gy = Math.min(Math.max(((y + 0.5) / simRes) * heightRes - 0.5, 0), heightRes - 1);
      const y0 = Math.floor(gy);
      const fy = gy - y0;
      const y1 = Math.min(y0 + 1, heightRes - 1);
      for (let x = 0; x < simRes; x++) {
        const gx = Math.min(Math.max(((x + 0.5) / simRes) * heightRes - 0.5, 0), heightRes - 1);
        const x0 = Math.floor(gx);
        const fx = gx - x0;
        const x1 = Math.min(x0 + 1, heightRes - 1);
        const row0 = y0 * heightRes;
        const row1 = y1 * heightRes;
        const hBaked =
          (heights[row0 + x0] * (1 - fx) + heights[row0 + x1] * fx) * (1 - fy) +
          (heights[row1 + x0] * (1 - fx) + heights[row1 + x1] * fx) * fy;
        // undo the compression applied before the bin was baked
        const i = y * simRes + x;
        const h = expand(hBaked);
        const w = expand(water[i]);
        const depth = w - h;
        const isWet = depth > 0.02;
        wExp[i] = w;
        wet[i] = isWet ? 1 : 0;
        waterSurface[i] = isWet ? w : h;
        waterYRaw[i] = isWet ? w : drySentinel;
        riverDepth[i] = isWet ? depth : 0;
        moisture[i] = isWet ? 1 : 0.35;
      }
    }

    // Flow field: water-surface gradient over a ±2-cell stencil (8 m at the
    // island's 4 m sim texel). A neighbour that is NOT wet contributes the
    // cell's own water value, so a shoreline never prints a fake gradient.
    const texel = WORLD_SIZE / simRes;
    const span = 4 * texel; // metres between the two stencil samples
    for (let y = 0; y < simRes; y++) {
      for (let x = 0; x < simRes; x++) {
        const i = y * simRes + x;
        if (!wet[i]) continue;
        const wC = wExp[i];
        const at = (xx: number, yy: number): number => {
          if (xx < 0 || yy < 0 || xx >= simRes || yy >= simRes) return wC;
          const ni = yy * simRes + xx;
          return wet[ni] ? wExp[ni] : wC;
        };
        const gx = (at(x + 2, y) - at(x - 2, y)) / span;
        const gy = (at(x, y + 2) - at(x, y - 2)) / span;
        const g = Math.hypot(gx, gy);
        // flat sea / flat lake stay calm
        if (g < 0.0015) continue;
        const speed = Math.min(1, g * 12);
        flowDir[i * 2] = (-gx / g) * speed;
        flowDir[i * 2 + 1] = (-gy / g) * speed;
        flowStrength[i] = Math.min(1, speed * 1.3);
      }
    }

    return {
      waterSurface: instancedArray(waterSurface, 'float'),
      flowStrength: instancedArray(flowStrength, 'float'),
      riverDepth: instancedArray(riverDepth, 'float'),
      flowDir: instancedArray(flowDir, 'vec2'),
      moisture: instancedArray(moisture, 'float'),
      waterYRaw: instancedArray(waterYRaw, 'float'),
    };
  }

  /** CPU height lookup (bilinear) — camera clamping, bookmarks, tools */
  heightAtCpu(x: number, z: number): number {
    const hts = this.cpuHeights;
    if (!hts) return 0;
    const res = this.res;
    const gx = Math.min(Math.max(((x / WORLD_SIZE) + 0.5) * res - 0.5, 0), res - 1.001);
    const gz = Math.min(Math.max(((z / WORLD_SIZE) + 0.5) * res - 0.5, 0), res - 1.001);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const fx = gx - x0;
    const fz = gz - z0;
    const i = (xx: number, zz: number): number => hts[Math.min(zz, res - 1) * res + Math.min(xx, res - 1)] ?? 0;
    const a = i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx;
    const b = i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx;
    return a * (1 - fz) + b * fz;
  }

  /** CPU waterY lookup (bilinear, sim res) — dry cells sit ~2 m below the
   *  bed, so `max(ground, waterYAtCpu + ε)` is a safe camera floor */
  waterYAtCpu(x: number, z: number): number {
    const wy = this.cpuWaterY;
    if (!wy) return -1e4;
    const res = this.simRes;
    const gx = Math.min(Math.max(((x / WORLD_SIZE) + 0.5) * res - 0.5, 0), res - 1.001);
    const gz = Math.min(Math.max(((z / WORLD_SIZE) + 0.5) * res - 0.5, 0), res - 1.001);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const fx = gx - x0;
    const fz = gz - z0;
    const i = (xx: number, zz: number): number => wy[Math.min(zz, res - 1) * res + Math.min(xx, res - 1)] ?? -1e4;
    const a = i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx;
    const b = i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx;
    return a * (1 - fz) + b * fz;
  }

  private static async buildWaterY(
    renderer: Renderer,
    bed: FloatBuffer,
    waterYRaw: FloatBuffer,
    res: number,
  ): Promise<FloatBuffer> {
    const out = instancedArray(res * res, 'float');
    const wet = instancedArray(res * res, 'float');
    const kernel = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(res * res), () => {
        Return();
      });
      // Hydrology already decided where open water exists (waterYRaw: pond
      // fill level / river surface / −1e4 dry sentinel). Here: encode DRY
      // cells as 3×3 NEIGHBORHOOD-MIN bed − 2 — a raised bank texel at
      // bankBed−2 can still sit ABOVE the channel's water level, and the
      // bilinear then builds standing water walls up every bank (user-
      // reported "spikes"). With the min, wet→dry spans always cross under
      // the waterline.
      const x = i.mod(res).toInt();
      const y = i.div(res).toInt();
      const xm = clamp(float(x).sub(1), 0, res - 1).toInt();
      const xp = clamp(float(x).add(1), 0, res - 1).toInt();
      const ym = clamp(float(y).sub(1), 0, res - 1).toInt();
      const yp = clamp(float(y).add(1), 0, res - 1).toInt();
      const b = bed.element(i).toVar();
      const hl = bed.element(y.mul(res).add(xm)).toVar();
      const hr = bed.element(y.mul(res).add(xp)).toVar();
      const hd = bed.element(ym.mul(res).add(x)).toVar();
      const hu = bed.element(yp.mul(res).add(x)).toVar();
      const d00 = bed.element(ym.mul(res).add(xm));
      const d10 = bed.element(ym.mul(res).add(xp));
      const d01 = bed.element(yp.mul(res).add(xm));
      const d11 = bed.element(yp.mul(res).add(xp));
      const bMin = b
        .min(hl).min(hr).min(hd).min(hu)
        .min(d00).min(d10).min(d01).min(d11);
      const raw = waterYRaw.element(i);
      const isWet = raw.greaterThan(-1e3);
      wet.element(i).assign(isWet.select(float(1), float(0)));
      out.element(i).assign(isWet.select(raw, bMin.sub(2)));
    })().compute(res * res);
    kernel.setName('waterY');
    await renderer.computeAsync(kernel);

    // smooth WET cells toward their wet neighbors: steep cascade reaches
    // otherwise render as 2 m staircase shards — real chutes are slides.
    // Dry cells and lake flats are untouched (neighbors equal the mean).
    const tmp = instancedArray(res * res, 'float');
    const mkSmooth = (src: FloatBuffer, dst: FloatBuffer): ComputeNode => {
      const k = Fn(() => {
        const i = instanceIndex;
        If(i.greaterThanEqual(res * res), () => {
          Return();
        });
        const x = i.mod(res).toInt();
        const y = i.div(res).toInt();
        const xm = clamp(float(x).sub(1), 0, res - 1).toInt();
        const xp = clamp(float(x).add(1), 0, res - 1).toInt();
        const ym = clamp(float(y).sub(1), 0, res - 1).toInt();
        const yp = clamp(float(y).add(1), 0, res - 1).toInt();
        const c = src.element(i).toVar();
        const sum = c.toVar();
        const wsum = float(1).toVar();
        for (const [ox, oy] of [[xm, y], [xp, y], [x, ym], [x, yp]] as const) {
          const ni = (oy as NI).mul(res).add(ox as NI);
          const wn = wet.element(ni);
          sum.addAssign(src.element(ni).mul(wn));
          wsum.addAssign(wn);
        }
        const sm = sum.div(wsum);
        dst.element(i).assign(wet.element(i).greaterThan(0.5).select(sm, c));
      })().compute(res * res);
      k.setName('waterYSmooth');
      return k;
    };
    for (let it = 0; it < 2; it++) {
      await renderer.computeAsync([mkSmooth(out, tmp), mkSmooth(tmp, out)]);
    }

    // WET-TO-WET cliff cut: adjacent ponds can legitimately fill at levels
    // a meter+ apart; across their (sub-texel) divide the bilinear+smoothed
    // surface renders a steep dark water RAMP — a hovering slab from afar
    // (user-class artifact found at the twin lake). Water never ramps:
    // where the gradient BETWEEN WET CELLS exceeds ~0.35, sink the cell to
    // dry. Shorelines are untouched (their neighbor is dry, not wet).
    const texel = WORLD_SIZE / res;
    const cliffK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(res * res), () => {
        Return();
      });
      const x = i.mod(res).toInt();
      const y = i.div(res).toInt();
      const xm = clamp(float(x).sub(1), 0, res - 1).toInt();
      const xp = clamp(float(x).add(1), 0, res - 1).toInt();
      const ym = clamp(float(y).sub(1), 0, res - 1).toInt();
      const yp = clamp(float(y).add(1), 0, res - 1).toInt();
      const c = out.element(i).toVar();
      const dMax = float(0).toVar();
      for (const [ox, oy] of [[xm, y], [xp, y], [x, ym], [x, yp]] as const) {
        const ni = (oy as NI).mul(res).add(ox as NI);
        const wn = wet.element(ni);
        dMax.assign(dMax.max(c.sub(out.element(ni)).abs().mul(wn)));
      }
      const isWet = wet.element(i).greaterThan(0.5);
      const cliff = dMax.div(texel).greaterThan(0.35);
      tmp.element(i).assign(
        isWet.and(cliff).select(bed.element(i).sub(2), c),
      );
    })().compute(res * res);
    cliffK.setName('waterYCliffCut');
    const copyK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(res * res), () => {
        Return();
      });
      out.element(i).assign(tmp.element(i));
    })().compute(res * res);
    copyK.setName('waterYCopy');
    await renderer.computeAsync([cliffK, copyK]);
    return out;
  }

  private static async reduceWaterY(
    renderer: Renderer,
    src: FloatBuffer,
    res: number,
    factor: number,
  ): Promise<FloatBuffer> {
    const farRes = Math.floor(res / factor);
    const out = instancedArray(farRes * farRes, 'float');
    const kernel = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(farRes * farRes), () => {
        Return();
      });
      const bx = i.mod(farRes).mul(factor).toInt();
      const by = i.div(farRes).mul(factor).toInt();
      // Plain conservative MIN. Known limitation (diagnosed at the twin
      // lake, 2026-06-12): shore-overlapping blocks dip toward the dry
      // sentinel, so a low grazing view across a LARGE lake shows a thin
      // dark band at its far rim. Alternatives tried and rejected:
      // max-of-wet domes over river inlets; min-of-wet lenses where wide
      // inlet rivers meet the lake (two legitimate wet levels bridge
      // across 16 m far-texels). The real fix is a per-water-body far
      // field or the planar-lake pass (logged in STATUS) — at ≥384 m the
      // min's dip is the least-bad behavior and shore ramps fade out in
      // the material on the NEAR levels where they would be obvious.
      const mn = float(1e9).toVar();
      for (let oy = 0; oy < factor; oy++) {
        for (let ox = 0; ox < factor; ox++) {
          const idx = by.add(oy).mul(res).add(bx.add(ox));
          mn.assign(mn.min(src.element(idx)));
        }
      }
      out.element(i).assign(mn);
    })().compute(farRes * farRes);
    kernel.setName('waterYFar');
    await renderer.computeAsync(kernel);
    return out;
  }

  /** bilinear water-surface sample (vertex/fragment safe — buffer reads) */
  sampleWaterY(p: NV2): NF {
    const wy = this.waterY;
    if (!wy) throw new Error('waterY not built');
    const uv = clamp(this.uvFromWorld(p), 0, 1);
    return bilerpFloatBuffer(wy, this.simRes, uvToGrid(uv, this.simRes));
  }

  /** same, from the min-reduced far field (distant clipmap levels) */
  sampleWaterYFar(p: NV2): NF {
    const wy = this.waterYFar;
    if (!wy) throw new Error('waterYFar not built');
    const uv = clamp(this.uvFromWorld(p), 0, 1);
    return bilerpFloatBuffer(wy, this.waterFarRes, uvToGrid(uv, this.waterFarRes));
  }

  /** nearest-texel waterY (compute kernels: veg/debris water gating) */
  sampleWaterYNearest(p: NV2): NF {
    const wy = this.waterY;
    if (!wy) throw new Error('waterY not built');
    const res = this.simRes;
    const g = clamp(this.uvFromWorld(p), 0, 1).mul(res);
    const x = clamp(floor(g.x), 0, res - 1).toInt();
    const y = clamp(floor(g.y), 0, res - 1).toInt();
    return wy.element(y.mul(res).add(x));
  }

  /** pack sim-res hydrology fields into a filterable rgba16f texture */
  private async buildFieldsTex(renderer: Renderer): Promise<void> {
    const flow = this.flow;
    if (!flow) return;
    const res = this.simRes;
    const tex = new StorageTexture(res, res);
    tex.type = HalfFloatType;
    tex.generateMipmaps = false;
    const kernel = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(res * res), () => {
        Return();
      });
      const x = i.mod(res);
      const y = i.div(res);
      textureStore(
        tex,
        uvec2(x.toUint(), y.toUint()),
        vec4(
          flow.moisture.element(i),
          flow.flowStrength.element(i),
          flow.riverDepth.element(i),
          flow.waterSurface.element(i).sub(LAKE_LEVEL).mul(RELIEF_SCALE).add(LAKE_LEVEL),
        ),
      ).toWriteOnly();
    })().compute(res * res);
    kernel.setName('fieldsTexPack');
    await renderer.computeAsync(kernel);
    this.fieldsTex = tex;
  }

  /**
   * height ← upsample(eroded_sim) + (height_full − upsample(preSim)).
   * Keeps full-res synthesis micro-detail riding on the eroded macro field.
   * Also snapshots the pre-erosion full-res height for the split view.
   */
  private async composeEroded(
    renderer: Renderer,
    preSim: FloatBuffer,
    erodedSim: FloatBuffer,
  ): Promise<void> {
    const res = this.res;
    const simRes = this.simRes;
    const pre = instancedArray(res * res, 'float');
    const kernel = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(res * res), () => {
        Return();
      });
      const x = i.mod(res);
      const y = i.div(res);
      const h = this.height.element(i).toVar();
      pre.element(i).assign(h);
      const uv = vec2(float(x).add(0.5), float(y).add(0.5)).div(res);
      const g = uvToGrid(uv, simRes);
      const macroEroded = bilerpFloatBuffer(erodedSim, simRes, g);
      const macroPre = bilerpFloatBuffer(preSim, simRes, g);
      this.height.element(i).assign(macroEroded.add(h.sub(macroPre)));
    })().compute(res * res);
    kernel.setName('erosionCompose');
    await renderer.computeAsync(kernel);
    this.preErosion = pre;
  }

  /**
   * Compress all baked elevations around LAKE_LEVEL. Runs after the source-
   * space erosion/hydrology/compose, and before derived maps, fields packing,
   * biome classification and CPU readback — every downstream consumer sees
   * the same compressed relief, including the far shell (TerrainTiles) and
   * the baked gameplay heightmap.
   *
   * `flow.riverDepth` deliberately stays in its original classification
   * scale: it is a channel-strength hint used by scatter/material gates, not
   * a geometric elevation. `flow.waterSurface` IS compressed (fields.w) so
   * `standing = W − h` remains meaningful for vegetation.
   */
  private async compressRelief(renderer: Renderer): Promise<void> {
    const scale = async (buf: FloatBuffer, count: number, name: string) => {
      const k = Fn(() => {
        const i = instanceIndex;
        If(i.greaterThanEqual(count), () => {
          Return();
        });
        const h = buf.element(i);
        h.assign(h.sub(LAKE_LEVEL).mul(RELIEF_SCALE).add(LAKE_LEVEL));
      })().compute(count);
      k.setName(name);
      await renderer.computeAsync(k);
    };
    const full = this.res * this.res;
    await scale(this.height, full, 'reliefCompress_height');
    if (this.preErosion) await scale(this.preErosion, full, 'reliefCompress_preErosion');
    if (this.waterY) await scale(this.waterY, this.simRes * this.simRes, 'reliefCompress_waterY');
    if (this.waterYFar) {
      await scale(this.waterYFar, this.waterFarRes * this.waterFarRes, 'reliefCompress_waterYFar');
    }
  }

  /** height buffer → height texture + central-difference normals/slope */
  async rebuildDerivedMaps(renderer: Renderer): Promise<void> {
    const res = this.res;
    const height = this.height;
    const texel = WORLD_SIZE / res;
    const kernel = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(res * res), () => {
        Return();
      });
      const x = i.mod(res).toInt();
      const y = i.div(res).toInt();
      const xm = clamp(float(x).sub(1), 0, res - 1).toInt();
      const xp = clamp(float(x).add(1), 0, res - 1).toInt();
      const ym = clamp(float(y).sub(1), 0, res - 1).toInt();
      const yp = clamp(float(y).add(1), 0, res - 1).toInt();
      const h = height.element(i).toVar();
      const hl = height.element(y.mul(res).add(xm)).toVar();
      const hr = height.element(y.mul(res).add(xp)).toVar();
      const hd = height.element(ym.mul(res).add(x)).toVar();
      const hu = height.element(yp.mul(res).add(x)).toVar();
      const n = vec3(hl.sub(hr), float(texel * 2), hd.sub(hu)).normalize();
      const slope = vec2(hl.sub(hr), hd.sub(hu)).length().div(texel * 2);
      textureStore(this.heightTex, uvec2(x.toUint(), y.toUint()), vec4(h, 0, 0, 1)).toWriteOnly();
      textureStore(
        this.normalTex,
        uvec2(x.toUint(), y.toUint()),
        vec4(n, slope),
      ).toWriteOnly();
    })().compute(res * res);
    kernel.setName('terrainDerivedMaps');
    await renderer.computeAsync(kernel);
  }

  /** world xz (m) → uv in [0,1]² over the height grid */
  uvFromWorld(p: NV2): NV2 {
    return p.div(WORLD_SIZE).add(0.5);
  }

  /**
   * Manual-bilinear height sample from the storage buffer (vertex-stage safe;
   * r32float textures are not filterable).
   */
  sampleHeight(p: NV2): NF {
    return this.sampleHeightFrom(this.height, p);
  }

  /** nearest-cell height read — for cost-insensitive paths (shadow casting) */
  sampleHeightNearest(p: NV2): NF {
    const res = this.res;
    const uv = this.uvFromWorld(p);
    const g = clamp(uv, 0, 1).mul(res);
    const x = clamp(floor(g.x), 0, res - 1).toInt();
    const y = clamp(floor(g.y), 0, res - 1).toInt();
    return this.height.element(y.mul(res).add(x));
  }

  /** same, from an arbitrary res×res float buffer (e.g. preErosion) */
  sampleHeightFrom(buf: FloatBuffer, p: NV2): NF {
    const res = this.res;
    const uv = this.uvFromWorld(p);
    const g = clamp(uv, 0, 1).mul(res).sub(0.5);
    const i0 = floor(g);
    const f = fract(g);
    const x0 = clamp(i0.x, 0, res - 1).toInt();
    const y0 = clamp(i0.y, 0, res - 1).toInt();
    const x1 = clamp(i0.x.add(1), 0, res - 1).toInt();
    const y1 = clamp(i0.y.add(1), 0, res - 1).toInt();
    const h00 = buf.element(y0.mul(res).add(x0));
    const h10 = buf.element(y0.mul(res).add(x1));
    const h01 = buf.element(y1.mul(res).add(x0));
    const h11 = buf.element(y1.mul(res).add(x1));
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
  }

  /** filtered normal+slope sample (fragment stage) */
  sampleNormalSlope(p: NV2): { normal: NV3; slope: NF } {
    const t = texture(this.normalTex, this.uvFromWorld(p));
    return { normal: t.xyz.normalize(), slope: t.w };
  }
}
