/**
 * Volumetric clouds — 2-layer raymarched Worley–Perlin density field:
 *  - 3D noise textures baked by compute (base 96³ perlin-worley, detail 32³)
 *  - cumulus layer in an altitude band that sits BELOW the high summits so
 *    vistas can look across/down onto cloud tops (reference: Witcher frame)
 *  - half-res raymarch in the post chain with temporal blue-noise jitter,
 *    Beer–Powder lighting, HG phase toward the sun, ambient from the sky LUT
 *  - cloud shadows: a top-down transmittance map sampled by the terrain
 *    material and the light shaft pass
 */

import { HalfFloatType, RedFormat, Vector2, Vector3 } from 'three';
import type { Renderer } from 'three/webgpu';
import { Storage3DTexture, StorageTexture } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  Return,
  clamp,
  exp,
  float,
  floor,
  instanceIndex,
  ivec2,
  mix,
  mx_fractal_noise_float,
  mx_worley_noise_float,
  pow,
  smoothstep,
  texture,
  texture3D,
  textureLoad,
  textureStore,
  uniform,
  uvec2,
  uvec3,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { NF, NI, NV2, NV3 } from '../gpu/TSLTypes';
import { windU } from '../render/Wind';
import { WORLD_SIZE } from '../world/WorldConst';
import type { Atmosphere } from './Atmosphere';
import { SUN_E } from './Atmosphere';

const BASE_RES = 96;
const DETAIL_RES = 32;
/**
 * Cloud-shadow transmittance map resolution. 768² × 20-step march was 6.6 ms —
 * the single biggest spike in the frame budget, and it fired every 2–2.5 s as
 * the sun drifted. 384² costs ~1.7 ms (a quarter of the pixels) and is still
 * 108 m per texel: cloud shadows are kilometre-scale blobs, the map is sampled
 * bilinearly, and nothing reads it at a finer scale than that.
 */
const SHADOW_RES = 384;
const WEATHER_RES = 512;
/** weather field world span (m) — tiles beyond this, far past the playable area */
const WEATHER_WORLD = 26000;
/** world span of one full traversal of the tiled base / detail noise (m) */
const BASE_TILE = 3600;
const DETAIL_TILE = 420;

/**
 * Mirror-repeat a normalized texture coordinate.
 *
 * `fract()` only tiles a volume that is *periodic*. These volumes are not —
 * fractal noise has no reason to agree with itself after 96 texels — so every
 * wrap was a step in density: a dead-straight crease cutting the deck, which is
 * what the owner photographed (camera stood 11 m from the x = 0 seam, and the
 * crease landed 4 px right of screen centre, exactly where that plane projects).
 * Mirroring is continuous through the wrap (both ends land on texture
 * coordinate 0), so the field joins itself and the step is gone.
 *
 * It runs 0 → 1 → 0 over one unit of `t`, i.e. the volume is traversed twice,
 * so callers pass `world / (2 * tile)`. For the first half-tile that mapping is
 * arithmetically identical to `fract(world / tile)`, so cloud shapes within
 * ±tile/2 of the origin — where the deck is tuned — are untouched.
 */
const mirrorRepeat = (t: NF): NF => float(1).sub(t.fract().mul(2).sub(1).abs());
const mirrorRepeat2 = (t: NV2): NV2 => vec2(1).sub(t.fract().mul(2).sub(1).abs());
/** cloud layer altitudes (m) — below the ~2000 m summits */
export const CLOUD_BOTTOM = 1250;
export const CLOUD_TOP = 1900;
const SHADOW_WORLD = WORLD_SIZE * 1.6;

export class Clouds {
  readonly baseNoise: Storage3DTexture;
  readonly detailNoise: Storage3DTexture;
  /** r: weather/coverage field (baked 3-oct fbm — hot path in the march) */
  readonly weatherMap: StorageTexture;
  /** r: transmittance toward the sun through the layer, top-down */
  readonly shadowMap: StorageTexture;
  readonly coverage = uniform(0.62);
  readonly density = uniform(0.85);
  private atmosphere: Atmosphere;
  private shadowKernel: Parameters<Renderer['computeAsync']>[0] | null = null;
  /** ?cloudflat=1 — constant density slab, bypasses noise textures (bisect) */
  private flatDebug = false;
  /**
   * Weather motion (Phase 6 / Pillar F "clouds evolve"): the whole field
   * translates downwind at cloud-layer speed; the detail erosion drifts
   * 1.35× faster, so masses churn instead of sliding as a rigid sheet.
   * CPU-owned clock (uniform) so the periodic shadow re-bake and the live
   * lookup agree exactly.
   */
  private readonly uTime = uniform(0);
  private readonly uDriftBase = uniform(new Vector2());
  /** night light: the moon's direction (unit) and its illuminated fraction */
  private readonly uMoonDir = uniform(new Vector3(0, -1, 0));
  private readonly uMoonIllum = uniform(0);
  private timeAcc = 0;
  private lastBakeT = -1e9;
  private readonly DRIFT_V = 22; // m/s at the cloud layer

  constructor(atmosphere: Atmosphere) {
    this.atmosphere = atmosphere;
    // tuning overrides: ?cov=0.6&cdens=1.2
    const q = new URLSearchParams(window.location.search);
    const covQ = Number(q.get('cov') ?? NaN);
    const densQ = Number(q.get('cdens') ?? NaN);
    if (Number.isFinite(covQ)) this.coverage.value = covQ;
    if (Number.isFinite(densQ)) this.density.value = densQ;
    this.flatDebug = q.get('cloudflat') === '1';
    this.baseNoise = new Storage3DTexture(BASE_RES, BASE_RES, BASE_RES);
    this.baseNoise.type = HalfFloatType;
    this.baseNoise.format = RedFormat;
    this.detailNoise = new Storage3DTexture(DETAIL_RES, DETAIL_RES, DETAIL_RES);
    this.detailNoise.type = HalfFloatType;
    this.detailNoise.format = RedFormat;
    this.shadowMap = new StorageTexture(SHADOW_RES, SHADOW_RES);
    this.shadowMap.type = HalfFloatType;
    this.shadowMap.generateMipmaps = false;
    this.weatherMap = new StorageTexture(WEATHER_RES, WEATHER_RES);
    this.weatherMap.type = HalfFloatType;
    this.weatherMap.generateMipmaps = false;
  }

  async init(renderer: Renderer): Promise<void> {
    // --- base: perlin-worley remap (the volume itself is NOT periodic — the
    // sampler mirror-repeats it, see mirrorRepeat()) ---------------------------
    const N = BASE_RES;
    const baseK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(N * N * N), () => {
        Return();
      });
      const x = i.mod(N);
      const y = i.div(N).mod(N);
      const z = i.div(N * N);
      const p = vec3(float(x), float(y), float(z)).add(0.5).div(N);
      const pw = p.mul(4);
      const perlin = mx_fractal_noise_float(pw.mul(2), 4, 2.0, 0.55, 1).mul(0.5).add(0.5);
      const w0 = float(1).sub(clamp(mx_worley_noise_float(pw, 1), 0, 1));
      const w1 = float(1).sub(clamp(mx_worley_noise_float(pw.mul(2.03).add(19.7), 1), 0, 1));
      const w2 = float(1).sub(clamp(mx_worley_noise_float(pw.mul(4.01).add(47.3), 1), 0, 1));
      const wfbm = w0.mul(0.625).add(w1.mul(0.25)).add(w2.mul(0.125));
      // remap perlin by worley (Schneider-style perlin-worley)
      const pwv = clamp(perlin.sub(wfbm.oneMinus()).div(wfbm.max(1e-3)), 0, 1);
      textureStore(this.baseNoise, uvec3(x.toUint(), y.toUint(), z.toUint()), vec4(pwv, 0, 0, 1)).toWriteOnly();
    })().compute(N * N * N);
    baseK.setName('cloudBaseNoise');
    await renderer.computeAsync(baseK);

    const M = DETAIL_RES;
    const detailK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(M * M * M), () => {
        Return();
      });
      const x = i.mod(M);
      const y = i.div(M).mod(M);
      const z = i.div(M * M);
      const p = vec3(float(x), float(y), float(z)).add(0.5).div(M);
      const w0 = float(1).sub(clamp(mx_worley_noise_float(p.mul(3), 1), 0, 1));
      const w1 = float(1).sub(clamp(mx_worley_noise_float(p.mul(6.02).add(7.7), 1), 0, 1));
      const d = w0.mul(0.65).add(w1.mul(0.35));
      textureStore(this.detailNoise, uvec3(x.toUint(), y.toUint(), z.toUint()), vec4(d, 0, 0, 1)).toWriteOnly();
    })().compute(M * M * M);
    detailK.setName('cloudDetailNoise');
    await renderer.computeAsync(detailK);

    // --- weather field bake (wraps at WEATHER_WORLD) ---------------------------
    const W = WEATHER_RES;
    const weatherK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(W * W), () => {
        Return();
      });
      const x = i.mod(W);
      const y = i.div(W);
      const uv01 = vec2(float(x).add(0.5), float(y).add(0.5)).div(W);
      // periodic domain via worley/fractal over a wrapped circle would cost
      // more than it buys at this span; sample fbm directly (seam is 26 km out)
      const wUv = uv01.sub(0.5).mul(WEATHER_WORLD / 5200);
      const v = mx_fractal_noise_float(wUv, 3, 2.2, 0.5, 1).mul(0.5).add(0.5);
      textureStore(this.weatherMap, uvec2(x.toUint(), y.toUint()), vec4(v, 0, 0, 1)).toWriteOnly();
    })().compute(W * W);
    weatherK.setName('cloudWeather');
    await renderer.computeAsync(weatherK);

    // --- cloud shadow map kernel (re-run on sun/ToD change) -------------------
    const S = SHADOW_RES;
    const shadowK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(S * S), () => {
        Return();
      });
      const x = i.mod(S);
      const y = i.div(S);
      const wpos = vec2(float(x).add(0.5), float(y).add(0.5))
        .div(S)
        .sub(0.5)
        .mul(SHADOW_WORLD);
      // march vertically through the layer, accumulate optical depth; the
      // sun-angle offset is approximated by shifting with the sun direction
      const sunDir = this.atmosphere.sunDir;
      const STEPS = 20;
      const dh = (CLOUD_TOP - CLOUD_BOTTOM) / STEPS;
      const tau = float(0).toVar();
      Loop(STEPS, ({ i: si }: { readonly i: NI }) => {
        const h = float(si).add(0.5).mul(dh).add(CLOUD_BOTTOM);
        // shift sample along the sun's horizontal direction as we ascend
        const k = h.sub(CLOUD_BOTTOM).div(sunDir.y.abs().max(0.15));
        const sp = wpos.add(vec2(sunDir.x, sunDir.z).mul(k).negate());
        tau.addAssign(this.sampleDensity(vec3(sp.x, h, sp.y), false, true).mul(dh));
      });
      const trans = exp(tau.mul(-0.045));
      textureStore(this.shadowMap, uvec2(x.toUint(), y.toUint()), vec4(trans, 0, 0, 1)).toWriteOnly();
    })().compute(S * S);
    shadowK.setName('cloudShadowMap');
    this.shadowKernel = shadowK;
    await renderer.computeAsync(shadowK);
  }

  /** re-bake the shadow map (call after sun changes) */
  async refreshShadow(renderer: Renderer): Promise<void> {
    this.uDriftBase.value
      .set(windU.dir.value.x, windU.dir.value.y)
      .multiplyScalar(this.timeAcc * this.DRIFT_V);
    this.lastBakeT = this.timeAcc;
    if (this.shadowKernel) await renderer.computeAsync(this.shadowKernel);
  }

  /**
   * Night light rig. The cloud layer is lit by the SUN whenever it is up; once
   * it sets, the moon becomes the key light — including the self-shadow march,
   * so the lit limb of a cloud actually faces the moon. `illum` is the moon's
   * illuminated fraction, which is what makes a new-moon night cloudless-black
   * instead of a faintly glowing slab.
   */
  setMoon(dir: Vector3, illum: number): void {
    (this.uMoonDir.value as Vector3).copy(dir).normalize();
    this.uMoonIllum.value = illum;
  }

  /** per-frame: advance the weather clock; re-bake the drifted shadow ~2.5 s */
  tick(renderer: Renderer, dt: number): void {
    this.timeAcc += dt;
    this.uTime.value = this.timeAcc;
    if (this.timeAcc - this.lastBakeT > 2.5 && this.shadowKernel) {
      this.uDriftBase.value
        .set(windU.dir.value.x, windU.dir.value.y)
        .multiplyScalar(this.timeAcc * this.DRIFT_V);
      this.lastBakeT = this.timeAcc;
      renderer.compute(this.shadowKernel as Parameters<Renderer['compute']>[0]);
    }
  }

  /** downwind translation of the cloud field at time t (m) */
  private driftAt(t: NF): NV2 {
    return vec2(windU.dir as unknown as NV2).mul(t.mul(this.DRIFT_V));
  }

  /**
   * cloud density at a world position (m). detail=false for the shadow
   * march. `frozen=true` bakes with the drift FIXED at uDriftBase (the
   * shadow map re-bakes every few seconds; shadowAt applies the residual).
   */
  sampleDensity(wp: NV3, detail: boolean, frozen = false): NF {
    const hNorm = wp.y.sub(CLOUD_BOTTOM).div(CLOUD_TOP - CLOUD_BOTTOM);
    const inLayer = smoothstep(0, 0.12, hNorm).mul(smoothstep(1, 0.55, hNorm));
    if (this.flatDebug) return inLayer.mul(0.3).mul(float(this.density));
    const drift = frozen
      ? (vec2(this.uDriftBase) as unknown as NV2)
      : this.driftAt(this.uTime as unknown as NF);
    const xz = wp.xz.sub(drift);
    // weather/coverage field: large-scale variation breaks the layer into
    // cumulus masses with clear lanes (baked texture — fbm here was the
    // hottest math in the march: 40 steps × 4 sun taps × 3 octaves)
    const wUv = mirrorRepeat2(xz.div(WEATHER_WORLD * 2).add(0.25));
    // contrast-stretch: raw fbm hovers near 0.5 — dense cores + clear lanes
    // The shadow bake runs in COMPUTE: `texture()` (textureSample) is a
    // fragment-only WGSL op, so the weather field read there silently produced
    // 0 → covariage 0 → optical depth 0 → transmittance 1, i.e. a cloud shadow
    // map that was uniformly "full sun" and therefore invisible no matter how
    // many clouds the sky had. textureLoad has no stage restriction.
    const weatherRaw = frozen
      ? (textureLoad(this.weatherMap, ivec2(wUv.mul(WEATHER_RES).clamp(0, WEATHER_RES - 1)), 0) as unknown as { x: NF }).x
      : texture(this.weatherMap, wUv, 0).x;
    const weather = smoothstep(0.3, 0.78, weatherRaw);
    const cov = clamp(weather.sub(float(1).sub(float(this.coverage))), 0, 1).mul(2.2);
    const base = texture3D(
      this.baseNoise,
      vec3(
        mirrorRepeat(xz.x.div(BASE_TILE * 2)),
        wp.y.div(BASE_TILE),
        mirrorRepeat(xz.y.div(BASE_TILE * 2)),
      ),
      0,
    ).x;
    let dens = clamp(base.mul(cov).sub(float(0.32).mul(hNorm.add(0.45))), 0, 1).mul(inLayer);
    if (detail) {
      // detail erodes at a different drift rate — shapes churn, not slide
      const drift2 = frozen
        ? (vec2(this.uDriftBase) as unknown as NV2)
        : this.driftAt((this.uTime as unknown as NF).mul(1.35));
      const xz2 = wp.xz.sub(drift2);
      // y wraps too: 1250 m is 3.976 detail tiles, so `fract()` crossed a seam
      // 10 m above the cloud base and laid a horizontal crease along it.
      const det = texture3D(
        this.detailNoise,
        vec3(
          mirrorRepeat(xz2.x.div(DETAIL_TILE * 2)),
          mirrorRepeat(wp.y.div(DETAIL_TILE * 2)),
          mirrorRepeat(xz2.y.div(DETAIL_TILE * 2)),
        ),
        0,
      ).x;
      dens = clamp(dens.sub(det.mul(0.22).mul(float(1).sub(dens))), 0, 1);
    }
    return dens.mul(float(this.density));
  }

  /** sample the top-down cloud shadow transmittance at a world xz */
  shadowAt(wxz: NV2): NF {
    // shift by the drift accumulated since the last shadow bake (kept ≤ a
    // few seconds by tick() — the offset never nears the map border)
    const resid = this.driftAt(this.uTime as unknown as NF).sub(
      vec2(this.uDriftBase) as unknown as NV2,
    );
    const uv = wxz.sub(resid).div(SHADOW_WORLD).add(0.5);
    const inside = smoothstep(0.0, 0.02, uv.x)
      .mul(smoothstep(1.0, 0.98, uv.x))
      .mul(smoothstep(0.0, 0.02, uv.y))
      .mul(smoothstep(1.0, 0.98, uv.y));
    // P359: read with textureLoad + manual bilinear, NOT a sampled texture.
    // Every lit material pays this sample, and the actor materials already sit
    // at WebGPU's 16-samplers-per-fragment-stage cap — a sampled read pushed
    // them to 17 and their pipelines failed to compile (black soldier/weapons).
    const texel = uv.mul(SHADOW_RES).sub(0.5);
    const base = floor(texel);
    const frac = texel.sub(base);
    const fetch = (dx: number, dy: number): NF => {
      const ij = ivec2(base.add(vec2(dx, dy)).clamp(0, SHADOW_RES - 1));
      return (textureLoad(this.shadowMap, ij) as unknown as { x: NF }).x;
    };
    const t00 = fetch(0, 0);
    const t10 = fetch(1, 0);
    const t01 = fetch(0, 1);
    const t11 = fetch(1, 1);
    const t = mix(mix(t00, t10, frac.x), mix(t01, t11, frac.x), frac.y);
    return mix(float(1), t, inside);
  }

  /**
   * Raymarch the cloud layer for a view ray; returns rgb radiance + alpha.
   * Designed to run in the post chain after the scene (composited by depth).
   */
  march(camPos: NV3, dir: NV3, maxDistM: NF, jitter: NF): { color: NV3; alpha: NF } {
    const sunDir = this.atmosphere.sunDir.normalize();

    // ray-layer intersection (horizontal slab)
    const t0 = float(CLOUD_BOTTOM).sub(camPos.y).div(dir.y);
    const t1 = float(CLOUD_TOP).sub(camPos.y).div(dir.y);
    const tEnterRaw = t0.min(t1);
    const tExitRaw = t0.max(t1);
    const inside = camPos.y.greaterThan(CLOUD_BOTTOM).and(camPos.y.lessThan(CLOUD_TOP));
    const tEnter = inside.select(float(0), tEnterRaw.max(0));
    const tExit = tExitRaw.min(maxDistM).min(26000);

    const valid = tExit.greaterThan(tEnter).and(dir.y.abs().greaterThan(1e-4));

    const STEPS = 32;
    const seg = tExit.sub(tEnter).div(STEPS);
    const trans = float(1).toVar();
    const light = vec3(0).toVar();
    const ambient = this.atmosphere
      .skyColor(vec3(dir.x, dir.y.abs().max(0.25), dir.z))
      .mul(0.5)
      .add(this.atmosphere.skyColor(dir).mul(0.5));
    const nu = dir.dot(sunDir);
    // dual-lobe HG
    const g1 = 0.62;
    const g2 = -0.18;
    const hgAt = (cosT: NF, g: number): NF => {
      const gg = g * g;
      return float((1 - gg) / (4 * Math.PI)).div(
        pow(float(1 + gg).sub(clamp(cosT, -1, 1).mul(2 * g)), 1.5),
      );
    };
    // isotropic floor ≈ multiple scattering (clouds are never phase-black)
    const phase = hgAt(nu, g1).mul(0.75).add(hgAt(nu, g2).mul(0.25)).add(0.14);
    // ground-level sun colour arriving at the LAYER's altitude, not at sea
    // level: the slab floats ~1.5 km up, so it keeps catching direct light
    // until the sun is ~1.2° below the true horizon (earth curvature), then
    // falls into the planet's shadow.
    //
    // The clamp to [0,1] matters as much as the fade: the old code clamped mu
    // into [-1,1] and sampled the transmittance LUT anyway. A below-horizon sun
    // lands in that LUT's GRAZING column — the longest path, i.e. the reddest
    // value it holds (deep red, small but non-zero) — and × SUN_E*3.4 it painted
    // every night cloud the colour of lava.
    const cloudSunVis = smoothstep(-0.030, 0.004, sunDir.y);
    const beamRaw = this.atmosphere.sampleTransmittance(float(6360.35), clamp(sunDir.y, 0, 1));
    // Hue guard for the last few degrees of daylight: the extinction LUT at
    // grazing mu is essentially ONE channel (R ≈ 1e-3, G ≈ 1e-5, B ≈ 1e-7), so
    // ×SUN_E*3.4 the sunset clouds came out neon red. Real low-sun beams are
    // warm but not single-channel — multiple scattering and aerosols refill G/B.
    // Keep the red channel, pull the others up as the sun drops.
    const lowSun = float(1).sub(smoothstep(0.0, 0.16, sunDir.y));
    // P298: hue separation, not a brightness boost. At el +2 deg the deck was
    // measured at RGB 183/160/146 against a sky of 195/170/155 — i.e. exactly
    // as saturated as the sky it sits in, which is what reads as "grey". Real
    // sunset clouds are much FURTHER from neutral than the sky because they are
    // directly lit while the sky is scattered light. Pushing the ember's red up
    // and its G/B down (same luminance, wider spread) survives the AgX
    // highlight desaturation that a global brightness boost would not.
    const ember = vec3(beamRaw.x.mul(0.60), beamRaw.x.mul(0.155), beamRaw.x.mul(0.050));
    const sunT = mix(beamRaw, ember, lowSun.mul(0.92)).mul(cloudSunVis);

    // Night key light: the moon. Same treatment as the sun (transmittance at
    // the layer altitude, phase, illumination fraction) but a small fraction of
    // the budget, and biased blue because that is how a dark-adapted eye reads
    // it. 0.055·SUN_E was tuned against the OLD night exposure and, once the
    // meter stopped metering a black frame up to grey, turned every moonlit
    // deck into daytime cumulus — a white cloud next to a white disc is most of
    // why the night read as "the sun is still up".
    const moonDir = this.uMoonDir as unknown as NV3;
    const moonVis = smoothstep(-0.015, 0.03, moonDir.y);
    const moonT = this.atmosphere
      .sampleTransmittance(float(6360.35), clamp(moonDir.y, 0, 1))
      .mul(moonVis)
      .mul(this.uMoonIllum as unknown as NF)
      .mul(0.86);
    const phaseM = hgAt(dir.dot(moonDir), g1)
      .mul(0.75)
      .add(hgAt(dir.dot(moonDir), g2).mul(0.25))
      .add(0.14);
    const moonBeam = moonT.mul(phaseM).mul(SUN_E * 0.016).mul(vec3(0.58, 0.71, 1.0));
    // airglow: the night sky itself is never 0 (≈22 mag/arcsec²), so clouds
    // keep a barely-there silhouette instead of a hole in a black frame
    const airglow = vec3(0.32, 0.42, 0.7).mul(SUN_E * 0.0009);

    If(valid, () => {
      Loop(STEPS, ({ i: si }: { readonly i: NI }) => {
        const t = tEnter.add(float(si).add(jitter).mul(seg));
        const sp = camPos.add(dir.mul(t));
        const dens = this.sampleDensity(sp, true);
        If(dens.greaterThan(0.002), () => {
          // cheap sun occlusion: 3 coarse steps toward the sun
          const lTau = float(0).toVar();
          for (let ls = 1; ls <= 3; ls++) {
            const lp = sp.add(sunDir.mul(ls * 165));
            lTau.addAssign(this.sampleDensity(lp, false).mul(165));
          }
          const sunVis = exp(lTau.mul(-0.04));
          const powder = float(1).sub(exp(dens.mul(-22)));
          // ambient sees less sky toward the cloud base
          const hn = clamp(
            sp.y.sub(CLOUD_BOTTOM).div(CLOUD_TOP - CLOUD_BOTTOM),
            0,
            1,
          );
          // source radiance: sun (phase-weighted, self-occluded) + night moon
          // fill + sky ambient
          const S = sunT
            .mul(sunVis)
            .mul(phase)
            .mul(SUN_E * 3.4)
            .add(moonBeam.mul(sunVis))
            .add(airglow)
            .add(ambient.mul(hn.mul(0.55).add(0.45)).mul(0.38))
            .mul(powder.mul(0.75).add(0.25));
          const stepT = exp(dens.mul(seg).mul(-0.052));
          light.addAssign(S.mul(trans).mul(float(1).sub(stepT)));
          trans.mulAssign(stepT);
        });
      });
    });
    return { color: light, alpha: float(1).sub(trans) };
  }
}
