/**
 * Stream/lake water shading (Phase 6). One material per clipmap level of the
 * WaterSurface mesh (levels differ only in uniforms — pipeline is shared).
 *
 * Composition (all scene-linear, post stack tonemaps later):
 *   emissive = (1−foam) · mix(refraction, skyReflection, fresnel)
 *     refraction: viewportSharedTexture sampled at a ripple-refracted uv,
 *       depth-validated (samples landing on geometry IN FRONT of the water
 *       fall back to the straight uv), Beer–Lambert absorbed by the water
 *       column thickness from viewportDepthTexture, plus turbidity
 *       in-scatter tied to the sky so it tracks time-of-day.
 *     reflection: sky-view LUT along the reflected ray (streams reflect sky;
 *       lakes upgrade to a planar pass later in Phase 6).
 *   diffuse (colorNode) = foam albedo — lit by sun/CSM/GI like any surface,
 *     so foam in cliff shade goes properly dim.
 *   PBR spec from the scene sun (roughness ~0.05 + ripple normals) supplies
 *   glints with cast shadows; the emissive reflection is sky-dome only, so
 *   nothing double-counts.
 *
 * Ripples: two fbm-gradient layers advected along the hydrology flow field
 * with the classic two-phase flowmap blend (no sliding-texture artifact).
 * |flowDir| encodes speed and is ZERO in lakes — they fall back to a faint
 * breeze ripple. Normals come from NoiseBake's pre-derived d(fbm)/dxz, so a
 * ripple layer costs one texture fetch.
 */

import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  clamp,
  exp,
  float,
  fract,
  getScreenPosition,
  interleavedGradientNoise,
  mix,
  perspectiveDepthToViewZ,
  positionLocal,
  positionView,
  positionWorld,
  reflect,
  screenCoordinate,
  screenUV,
  smoothstep,
  texture,
  time,
  transformNormalToView,
  vec2,
  vec3,
  vec4,
  viewportDepthTexture,
  viewportSharedTexture,
} from 'three/tsl';
import type { StorageTexture } from 'three/webgpu';
import { PERIOD_FBM } from '../gpu/passes/NoiseBake';
import { bilerpVec2Buffer } from '../gpu/BufferSample';
import { canopyAt } from '../gpu/passes/Scatter';
import type { ProbeGI } from '../gpu/passes/ProbeGI';
import type { NF, NI, NV2, NV3, NV4 } from '../gpu/TSLTypes';
import type { Atmosphere } from '../sky/Atmosphere';
import type { Heightfield } from '../world/Heightfield';
import { WORLD_HALF } from '../world/WorldConst';
import { FOOT_RIPPLE_CELL, rippleField } from './FootRipple';

/** clear alpine water: absorption per meter (r dies first → teal depths) */
const SIGMA = { r: 0.42, g: 0.135, b: 0.095 };

/**
 * `?wablate=ssr,horizon,foam,ripple,gi` — per-term ablation for the water
 * fragment shader. Every term is a JS-time removal (the node graph simply does
 * not contain it), so the numbers are the real marginal cost of that term on
 * this GPU, not a uniform that the compiler folds away. Used by
 * `tools/probe-fps-water-terms.mjs`; leaving it off costs nothing.
 */
const WABLATE = new Set(
  (new URLSearchParams(window.location.search).get('wablate') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

/** flowmap cycles/s — shared by ripples, foam and the caustic advection */
export const FLOW_CYC = 0.45;

export interface WaterLevelHandles {
  /** snapped world origin of this clipmap level (uniform, updated per frame) */
  origin: NV2;
  /** world rect (minX, minZ, maxX, maxZ) of the next-finer level — discarded here */
  innerRect: NV4;
  /** cell size in meters (compile-time constant per level) */
  cell: number;
  /** coarse level → sample the min-reduced far field (narrow channels
   *  vanish at distance instead of stretching across whole cells) */
  far: boolean;
  /**
   * World-bounds mask: 'in' (default) keeps the clipmap levels inside
   * ±WORLD_HALF; 'out' keeps only what lies OUTSIDE it — the island's
   * open-ocean sheet, whose cut is the exact complement of the clipmap's, so
   * the two surfaces partition the plane at the world edge (no gap, no
   * overlap, identical shading on both sides).
   */
  world?: 'in' | 'out';
}

export function waterMaterial(
  hf: Heightfield,
  atm: Atmosphere,
  canopyTex: StorageTexture | null,
  gi: ProbeGI | null,
  lvl: WaterLevelHandles,
  ablate: Set<string> = WABLATE,
): MeshStandardNodeMaterial {
  const flow = hf.flow;
  const noiseA = hf.noiseA;
  if (!flow || !noiseA) throw new Error('waterMaterial needs hydrology + baked noise');

  const mat = new MeshStandardNodeMaterial();
  mat.transparent = true;
  mat.depthWrite = true;
  mat.metalness = 0;

  // ---- vertex: clipmap grid (cell units) → world water surface ----------------
  const sampleY = (q: NV2): NF => (lvl.far ? hf.sampleWaterYFar(q) : hf.sampleWaterY(q));
  const wxz = lvl.origin.add(positionLocal.xz.mul(lvl.cell));
  mat.positionNode = vec3(wxz.x, sampleY(wxz), wxz.y);

  // ---- inner-level cutout + hard world bounds ----------------------------------
  // Outside ±WORLD_HALF the field samples clamp to the border texel — a wet
  // border cell would extend an infinite water band into the far shell.
  const p = positionWorld.xz;
  const r = lvl.innerRect;
  const insideInner = p.x
    .greaterThan(r.x)
    .and(p.y.greaterThan(r.y))
    .and(p.x.lessThan(r.z))
    .and(p.y.lessThan(r.w));
  const inWorld = p.x.abs().lessThan(WORLD_HALF - 4).and(p.y.abs().lessThan(WORLD_HALF - 4));
  mat.maskNode = insideInner.not().and(lvl.world === 'out' ? inWorld.not() : inWorld);

  // ---- flow field --------------------------------------------------------------
  const simRes = hf.simRes;
  const g = clamp(positionWorld.xz.div(4096).add(0.5), 0, 1).mul(simRes).sub(0.5);
  const flowV = bilerpVec2Buffer(flow.flowDir, simRes, g);
  const spd = flowV.length();
  const fdir = flowV.div(spd.max(1e-4));

  // ---- ripple normal: two-phase flowmap over fbm gradients ---------------------
  const CYC = 0.45; // flowmap cycles/s
  const ph1 = fract(time.mul(CYC));
  const ph2 = fract(time.mul(CYC).add(0.5));
  const w2 = abs(ph1.sub(0.5)).mul(2);
  // advection velocity (m/s): rivers stream, lakes get a faint breeze drift
  const vel = fdir.mul(spd.mul(1.9)).add(vec2(0.045, 0.03));
  const gradAt = (s: number, off: NV2): NV2 =>
    (texture(noiseA, positionWorld.xz.sub(off).div(s * PERIOD_FBM)) as unknown as NV4).zw.div(s);
  const offA = vel.mul(ph1.div(CYC));
  const offB = vel.mul(ph2.div(CYC)).add(vec2(3.71, 1.13));
  const layer = (off: NV2): NV2 => gradAt(0.9, off).add(gradAt(3.4, off.mul(0.62)).mul(0.5));
  const grad = ablate.has('ripple')
    ? (vec2(0, 0) as NV2)
    : mix(layer(offA), layer(offB), w2);
  // baked fbm gradients are ±(3..10)/m at these scales — the old amp
  // (0.018+0.085·spd) tilted normals 8–30° everywhere, saturating fresnel
  // to ~1 and turning every stream into a sky mirror ("white sheet")
  const rippleAmp = float(0.007).add(spd.mul(0.028));
  let slope = grad.mul(rippleAmp);

  // ---- wading field (P285 + wake/foam revision) -----------------------------
  // A local 32 m height+foam field follows the player; the body and its feet
  // stamp capsules into it every step. Its slope is added to the flowmap ripple
  // normal so the reflection/refraction bends with the passing wave, not just
  // with the baked fbm. Finite differences at one field cell (32/256 = 0.125 m).
  // Only the near clipmap levels sample it: far levels use min-reduced water
  // and the player is never close enough to see a footfall there.
  // PURE EXPRESSION ONLY — TSL assign()/addAssign() need a Fn() stack, which
  // a material's node graph does not have (see AGENT.md gotcha #1).
  let wade0: NV4 | null = null;
  if (!lvl.far) {
    const fr = FOOT_RIPPLE_CELL;
    wade0 = rippleField(positionWorld.xz);
    const fh = wade0.x;
    const dhdx = rippleField(positionWorld.xz.add(vec2(fr, 0))).x.sub(fh).div(fr);
    const dhdz = rippleField(positionWorld.xz.add(vec2(0, fr))).x.sub(fh).div(fr);
    // wading waves are shallow (~0.1 m) but tightly curved, so the raw
    // gradient is large — clamp so a stamp tilts the surface ≤ ~35°. The
    // previous 0.13 gain left a 0.1 m footfall ring tilting the surface by
    // under 6°, which is invisible under a sky reflection: the rings simply
    // did not read at all.
    const fSlope = vec2(dhdx, dhdz).mul(0.42).clamp(-0.7, 0.7) as unknown as NV2;
    slope = slope.add(fSlope);
  }
  const n = vec3(slope.x.negate(), 1, slope.y.negate()).normalize();
  mat.normalNode = transformNormalToView(n);

  // ---- view / depth ------------------------------------------------------------
  const toCam = cameraPosition.sub(positionWorld);
  const dist = toCam.length();
  const viewDir = toCam.div(dist.max(1e-4));
  const fragZ = positionView.z; // negative

  // refraction uv: ripple-driven, shrinking with distance, depth-validated
  const refrK = clamp(float(9).div(dist.max(1)), 0.04, 1).mul(0.055);
  const ruv = screenUV.add(n.xz.mul(refrK));
  const zR = perspectiveDepthToViewZ(
    (viewportDepthTexture(ruv) as unknown as NV4).x,
    cameraNear,
    cameraFar,
  );
  const leaked = zR.greaterThan(fragZ.add(0.02)); // refr sample in FRONT of water
  const uvF = mix(ruv, screenUV, leaked.select(float(1), float(0)));
  const zScene = mix(
    zR,
    perspectiveDepthToViewZ(
      (viewportDepthTexture(screenUV) as unknown as NV4).x,
      cameraNear,
      cameraFar,
    ),
    leaked.select(float(1), float(0)),
  );
  const thick = fragZ.sub(zScene).max(0); // meters of water along the ray
  // vertical water column under this fragment (foam/shore feather)
  const vDepth = thick.mul(viewDir.y.abs().max(0.06));

  // ---- transmitted light --------------------------------------------------------
  const sceneCol = (viewportSharedTexture(uvF) as unknown as NV4).rgb;
  const absorb = thick.mul(1.25);
  const T = vec3(
    exp(absorb.mul(-SIGMA.r)),
    exp(absorb.mul(-SIGMA.g)),
    exp(absorb.mul(-SIGMA.b)),
  );
  // turbidity in-scatter follows the zenith sky → tracks time-of-day
  const inscat = atm.skyColor(vec3(0, 1, 0)).mul(vec3(0.013, 0.036, 0.032));
  const refr = sceneCol.mul(T).add(inscat.mul(vec3(1, 1, 1).sub(T)));

  // ---- reflection: screen-space march with sky fallback ---------------------------
  // Streams at grazing angles must reflect the far bank / trees (dark), not
  // bright horizon haze — sky-only reflection read as a white sheet. March
  // the opaque depth buffer along the reflected ray; misses fall back to
  // the sky-view LUT.
  const rdir = reflect(viewDir.negate(), vec3(n.x.mul(0.55), n.y, n.z.mul(0.55)).normalize());
  const reflection = Fn((): NV3 => {
    const dirV = cameraViewMatrix.mul(vec4(rdir, 0)).xyz;
    // far cap 28 m: a grazing lake reflects its far tree line — with a
    // 12 m cap the march died ~200 m short and the whole far band fell to
    // the FLAT probe fallback (read as a dark slab hovering on the lake)
    const stepLen = clamp(dist.mul(0.09), 0.25, 28);
    const jitter = interleavedGradientNoise(screenCoordinate.xy);
    const hit = float(0).toVar();
    const hitUv = vec2(0, 0).toVar();
    if (!ablate.has('ssr')) {
      Loop(18, ({ i }: { readonly i: NI }) => {
        const t = float(i).add(jitter).mul(stepLen);
        const pV = positionView.add(dirV.mul(t));
        const uvS = getScreenPosition(pV, cameraProjectionMatrix) as unknown as NV2;
        If(
          uvS.x.lessThan(0).or(uvS.x.greaterThan(1)).or(uvS.y.lessThan(0)).or(uvS.y.greaterThan(1)),
          () => {
            Break();
          },
        );
        const zS = perspectiveDepthToViewZ(
          (viewportDepthTexture(uvS) as unknown as NV4).x,
          cameraNear,
          cameraFar,
        );
        // hit: scene surface just in front of the ray point (viewZ is negative)
        If(
          zS.greaterThan(pV.z.add(0.06)).and(zS.lessThan(pV.z.add(stepLen.mul(2.6).add(0.7)))),
          () => {
            hit.assign(1);
            hitUv.assign(uvS);
            Break();
          },
        );
      });
    }
    // sky fallback (horizon-clamped so the LUT never samples below ground)
    const rdirUp = vec3(rdir.x, rdir.y.max(0.035), rdir.z).normalize();
    const sky = atm.skyColor(rdirUp);
    // CROWNED-HORIZON occlusion: when the SSR march misses, "sky" is only
    // correct if the reflected ray clears terrain AND tree crowns. March
    // the height field at log-spaced ranges with the canopy map raising
    // the tested horizon by crown height — one test covers both regimes:
    // steep gorge-stream rays get caught by overhead crowns (dark wall/
    // canopy mirror, scene1), grazing lake rays clear the far tree line
    // into open sky (a blanket canopy multiply here used to crush the
    // far-lake band to black). Occluded rays fall back to the probe field
    // toward the ray — it already encodes wall/canopy brightness.
    const horizonVis = float(1).toVar();
    if (!ablate.has('horizon')) {
      for (const dRay of [9, 24, 65, 180]) {
        const q = positionWorld.xz.add(rdir.xz.mul(dRay));
        const rayY = positionWorld.y.add(rdir.y.mul(dRay));
        let hQ = hf.sampleHeightNearest(q) as NF;
        if (canopyTex) {
          hQ = hQ.add(canopyAt(canopyTex, q).mul(16)) as NF;
        }
        // wide knee — a hard threshold printed razor-edged reflection bands
        horizonVis.mulAssign(smoothstep(-16, 7, rayY.sub(hQ)));
      }
    }
    const wallAmb = gi && !ablate.has('gi')
      ? (gi.irradiance(positionWorld, rdir).mul(0.65) as unknown as NV3)
      : (sky.mul(0.18) as unknown as NV3);
    // ripple-jittered blend breaks the residual banding at the transition
    const vJit = n.x.add(n.z).mul(0.18);
    const fallback = mix(wallAmb, sky as unknown as NV3, horizonVis.add(vJit).clamp(0, 1));
    // fade SSR toward the screen border so hits don't pop at the edge
    const e = hitUv.sub(0.5).abs().mul(2);
    const edgeFade = smoothstep(1.0, 0.82, e.x.max(e.y));
    const scene = (viewportSharedTexture(hitUv) as unknown as NV4).rgb;
    return mix(fallback, scene, hit.mul(edgeFade));
  })();
  const skyRefl = reflection as unknown as NV3;
  // fresnel on a FLATTENED normal (standard water practice): per-pixel
  // ripple tilt makes (1−cosθ)^5 explode at any view angle — reflectance
  // weight should follow the mean surface, the ripples only shape WHAT is
  // reflected (rdir above keeps the full normal)
  const nFres = vec3(n.x.mul(0.3), n.y, n.z.mul(0.3)).normalize();
  const cosT = clamp(viewDir.dot(nFres), 0.0, 1.0);
  const fres = float(0.02).add(float(0.98).mul(cosT.oneMinus().pow(5)));

  // ---- foam ----------------------------------------------------------------------
  // Two-phase advection like the ripple normals — a linearly time-advected
  // pattern slides coherently and its thresholded fbm level sets read as
  // sharp white stripes (user-reported). Two decorrelated scales multiply
  // into clumpy patches instead of bands.
  const foamUv = (off: NV2, s: number): NV2 => positionWorld.xz.sub(off).div(s * PERIOD_FBM);
  // EVERY octave must live inside the two-phase blend: phase A's offset
  // snaps to zero at its cycle wrap, and the blend only hides that for
  // terms weighted by w2 — a detail octave pinned to offA alone snapped
  // visibly once per cycle (user-reported "sharp stop in the loop").
  const fA = ablate.has('foam') ? (float(0.5) as NF) : (texture(noiseA, foamUv(offA, 0.55)) as unknown as NV4).y;
  const fB = ablate.has('foam') ? (float(0.5) as NF) : (texture(noiseA, foamUv(offB.mul(1.13), 0.55)) as unknown as NV4).y;
  const dA = ablate.has('foam') ? (float(0.5) as NF) : (texture(noiseA, foamUv(offA.mul(0.6), 0.21)) as unknown as NV4).y;
  const dB = ablate.has('foam') ? (float(0.5) as NF) : (texture(noiseA, foamUv(offB.mul(0.71), 0.21)) as unknown as NV4).y;
  // renormalize the crossfade variance — averaging two uncorrelated fields
  // flattens the pattern at blend midpoints and thresholded coverage pulses
  const varNorm = w2.mul(w2).add(w2.oneMinus().mul(w2.oneMinus())).sqrt();
  const fblend = mix(fA, fB, w2).sub(0.5).div(varNorm).add(0.5);
  const fDetail = mix(dA, dB, w2).sub(0.5).div(varNorm).add(0.5);
  const foamPat = smoothstep(0.42, 0.85, fblend.mul(0.62).add(fDetail.mul(0.38)));
  const shoreFoam = smoothstep(0.16, 0.03, vDepth).mul(0.42);
  // rapids key on the DROP of the water surface along flow (a large calm
  // river has high strength but no whitewater — slope is what froths).
  // Window starts at ~3% grade: a 1.5% start blanketed every gorge reach
  // in white (real streams run clear on smooth grades and froth at STEPS,
  // which survive in the smoothed field as locally steeper sub-reaches).
  const drop = sampleY(positionWorld.xz)
    .sub(sampleY(positionWorld.xz.add(fdir.mul(3))))
    .div(3);
  const rapidFoam = smoothstep(0.09, 0.24, drop).mul(smoothstep(0.18, 0.55, spd)).mul(0.8);
  let foam = clamp(shoreFoam.add(rapidFoam), 0, 1).mul(foamPat).clamp(0, 0.68) as NF;
  // Wading foam — three sources from the interaction field, all pure
  // expressions (no addAssign outside a Fn() stack, AGENT.md gotcha #1):
  //  · crest froth: the raised part of a wave froths, so it stays a MOVING
  //    ring instead of a patch glued to the feet;
  //  · stamp foam: the body/feet deposit energy where they enter the water;
  //  · the energy decays over ~2 s, so a waded path stays bubbly behind the
  //    player (Epic's "surface foam" layer — splash alone reads as talcum).
  //
  // COVERAGE, NOT BRIGHTNESS. Foam energy drives the THRESHOLD that the noise
  // has to clear, so a fresh stamp is a solid white mat, a half-decayed one is
  // lace with holes, and a nearly gone one is a scatter of specks. The
  // previous revision multiplied energy by the lace pattern, which paints a
  // uniform grey film at every energy — it read as fog lying on the water.
  // The lace also gets its OWN octave: the shore pattern's base feature is
  // 0.55 m (a puddle-sized blotch), wake foam is a 5–15 cm bubble mat.
  let wakeFoam: NF = float(0);
  if (!lvl.far && wade0) {
    const e = wade0.z;
    // Three octaves: 0.55 m blotches (the shore pattern, reused), 7.5 cm
    // bubble lace advected with the flow, and a static 2 cm bubble grain that
    // breaks the white into froth. The static octave is one fetch and cannot
    // slide, because it does not move — only the threshold over it does.
    const lA = ablate.has('foam') ? (float(0.5) as NF) : (texture(noiseA, foamUv(offA, 0.075)) as unknown as NV4).y;
    const lB = ablate.has('foam') ? (float(0.5) as NF) : (texture(noiseA, foamUv(offB.mul(1.13), 0.075)) as unknown as NV4).y;
    const grain = ablate.has('foam') ? (float(0.5) as NF) : (texture(noiseA, foamUv(vec2(0, 0), 0.021)) as unknown as NV4).y;
    const lace = mix(lA, lB, w2).sub(0.5).div(varNorm).add(0.5);
    const body = fblend.mul(0.62).add(fDetail.mul(0.38));
    const nz = lace.mul(0.42).add(body.mul(0.22)).add(grain.mul(0.36));
    // Threshold as a function of energy, calibrated against the noise's own
    // spread (mean 0.5, σ ≈ 0.10) so the VISIBLE foam lifetime matches the
    // energy half-life: e≈0.85 → ~70 % covered, 0.5 → ~35 %, 0.25 → ~12 %,
    // 0.1 → ~3 %. The first pass used a much steeper slope, which put a
    // half-decayed trail at 2 % coverage — the trail was gone 0.3 s after the
    // body passed, while the energy was still at 70 %. The trailing
    // smoothstep on e makes the foam reach exactly zero instead of leaving a
    // 1 % speckle floor everywhere. Energy is capped at 0.9 so the freshest
    // stamp tops out near 75 % coverage: a solid white mat reads as spilled
    // paint, and real foam always has holes.
    const th = float(0.72).sub(e.clamp(0, 0.9).mul(0.32));
    const cover = smoothstep(th, th.add(0.05), nz).mul(smoothstep(0.02, 0.12, e));
    // Crest froth on the raised part of a wave keeps the travelling ring
    // visible. It is broken by the same lace, so a ring reads as a line of
    // froth rather than a painted band.
    // P354: gain 11 → 8. With the field no longer dragged along with the body
    // (FootRipple.setCenter) the bow arms are real travelling crests, and at
    // gain 11 a 45 mm arm saturated the whole 0.4 m band to solid white — it
    // read as two painted stripes. At 8 only the top of the crest froths, so
    // the arm is a broken line again.
    const crest = wade0.x
      .max(0)
      .mul(8)
      .clamp(0, 0.68)
      .mul(float(0.35).add(lace.mul(0.65)));
    wakeFoam = cover.mul(0.8).add(crest).clamp(0, 0.92) as NF;
    foam = foam.add(wakeFoam).clamp(0, 0.95) as NF;
  }

  // ---- compose --------------------------------------------------------------------
  // Shore/rapid foam is a slightly dirty grey; freshly aerated wake foam is a
  // clean, cool white. Both are LIT (colorNode), never emissive.
  mat.colorNode = mix(vec3(0.74, 0.76, 0.74), vec3(0.86, 0.9, 0.92), wakeFoam).mul(foam);
  mat.emissiveNode = mix(refr, skyRefl, fres).mul(foam.oneMinus());
  mat.roughnessNode = mix(float(0.05), float(0.55), foam);
  // shoreline feather: mm-deep water fades out over the bed. ALSO fade
  // steep surface RAMPS: the field dives ~2 m to the dry sentinel past
  // every shoreline — across a FLAT far beach seen edge-on that dive
  // renders as a thick dark band hugging the shore (twin-lake artifact).
  // Hydrology gates real water to gentle slopes (rdGate), so any render
  // slope ≥ ~30° is a dive, never water.
  const eS = 2.0;
  const gWx = sampleY(positionWorld.xz.add(vec2(eS, 0)))
    .sub(sampleY(positionWorld.xz.sub(vec2(eS, 0))))
    .div(2 * eS);
  const gWz = sampleY(positionWorld.xz.add(vec2(0, eS)))
    .sub(sampleY(positionWorld.xz.sub(vec2(0, eS))))
    .div(2 * eS);
  // near levels only: far levels carry the min-reduction's shore dip by
  // design (see Heightfield.reduceWaterY) — fading it would expose the
  // dark silt bed as a rim band instead
  const rampK = lvl.far
    ? float(1)
    : smoothstep(0.55, 0.3, vec2(gWx, gWz).length());
  mat.opacityNode = smoothstep(0.004, 0.05, vDepth).mul(rampK).mul(0.985);

  // ?waterdbg=N — component probe ladder (1 foam, 2 fresnel, 3 refraction,
  // 4 reflection, 5 column thickness, 6 SSR hit/horizon mix)
  const dbg = Number(new URLSearchParams(window.location.search).get('waterdbg') ?? '0');
  if (dbg > 0) {
    const paint =
      dbg === 1
        ? vec3(foam)
        : dbg === 2
          ? vec3(fres)
          : dbg === 3
            ? refr
            : dbg === 4
              ? skyRefl
              : dbg === 5
                ? vec3(thick.mul(0.25), vDepth.mul(0.25), 0)
                : (skyRefl as NV3);
    mat.colorNode = vec3(0);
    mat.emissiveNode = paint;
    mat.opacityNode = float(1);
  }

  return mat;
}
