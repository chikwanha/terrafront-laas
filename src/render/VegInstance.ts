/**
 * VegInstance — turns a Phase-4 vegetation material into a GPU-driven
 * instanced draw: per-instance transform (pos/scale/yaw/lean-shear) is read
 * from the scatter buffers through a cull-compacted index list, LOD ring
 * transitions are dithered (IGN screen noise vs distance fade), and a small
 * per-instance tint breaks population uniformity beyond the per-vertex vdata
 * jitter (per-instance variation law).
 *
 * Normals skip the yaw rotation deliberately: trunk normals are quasi-radial
 * and card normals are crown-sphere-bent (also radial), so rotating positions
 * but not normals is visually lossless at ring distances. Lean shear ≤ ~7° —
 * likewise skipped for normals.
 */

import { DoubleSide, Vector3 } from 'three';
import type { PerspectiveCamera } from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import type { StorageBufferNode } from 'three/webgpu';
import {
  Fn,
  attribute,
  bool,
  clamp,
  float,
  frontFacing,
  instanceIndex,
  interleavedGradientNoise,
  mix,
  normalLocal,
  positionLocal,
  screenCoordinate,
  smoothstep,
  uint,
  uniform,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import type { NB, NF, NU, NV3, NV4 } from '../gpu/TSLTypes';
import { vegWindOffset, windContext, type WindBind } from './Wind';
import { runiform } from '../gpu/RenderUniform';

/**
 * Main-camera position for LOD-ring fades. NEVER use TSL `cameraPosition`
 * for fade distances: the shadow pass binds it to the CASCADE shadow camera
 * (~lightMargin = 700 m from everything), which pushes every ring past its
 * fade-out → the dither discards 100% of veg fragments in every cascade map
 * → vegetation casts no shadows anywhere while the main view looks perfect.
 * A uniform keeps the discard pattern identical across passes.
 */
export const vegViewPos = runiform(new Vector3());

/** per-frame update (Forests.update) — feeds every ring-fade distance */
export function updateVegViewPos(camera: PerspectiveCamera): void {
  (vegViewPos as unknown as { value: Vector3 }).value.copy(camera.position);
}

/**
 * LOD ring distances as LIVE uniforms (P280).
 *
 * They used to be module constants baked into both the cull kernel and every
 * material's dither fade. That made the only frame-time lever on vegetation —
 * how far the cheap impostor is allowed to start — untestable: changing it
 * needed a page reload, and this machine's cross-load frame rate drifts by up
 * to 2×, so no A/B could be trusted. As uniforms the ring boundary can be
 * moved while the scene runs: the cull kernel reclassifies instances and the
 * fade moves with it in the same frame, so the dither partition stays exact.
 *
 * Anything reading one of these must read ALL of them from here — a cull ring
 * that disagrees with its material's fade distance leaves pixels that neither
 * ring draws (see applyDitherFade).
 *
 * DELIBERATELY plain `uniform()`, not `runiform()`: these are read by the cull
 * COMPUTE kernel, and runiform's renderGroup gate only refreshes uniforms on
 * the render path — a value written after boot never reached the kernel, which
 * made the first live-LOD build look inert (ring classification did not move
 * while the material fades did). `vegetation/Forests.ts`'s own kernel uniforms
 * (camU, planesU) are plain uniform() for the same reason.
 */
export const vegLodR1 = uniform(150);
export const vegLodR2 = uniform(460);
export const vegLodExR1 = uniform(120);

/** push a scale (1 = shipped distances) into all three ring boundaries */
export function setVegLodScale(scale: number): void {
  (vegLodR1 as unknown as { value: number }).value = 150 * scale;
  (vegLodR2 as unknown as { value: number }).value = 460 * scale;
  (vegLodExR1 as unknown as { value: number }).value = 120 * scale;
}

/** ?lodscale=0.6 — set once at boot; the panel drives it afterwards */
(() => {
  const v = Number(new URLSearchParams(window.location.search).get('lodscale'));
  if (Number.isFinite(v) && v > 0.15) setVegLodScale(Math.min(v, 2));
})();

export interface RingFade {
  /** dither IN as distance exceeds this (far ring of a boundary) */
  fadeInAt?: number | NF;
  /** dither OUT as distance exceeds this (near ring of a boundary) */
  fadeOutAt?: number | NF;
  band: number;
  /** override band width for the fade-in edge (asymmetric boundaries) */
  inBand?: number;
}

export interface InstanceBinding {
  bufA: StorageBufferNode<'vec4'>;
  bufB: StorageBufferNode<'vec4'>;
  compact: StorageBufferNode<'uint'>;
  /**
   * P313: the draw's region start in the compact list used to be a per-material
   * uniform (`groupBase`), which forced one material per draw (250 of them).
   * It is now the per-geometry vertex attribute `gbase` (see `geoWithBase`),
   * so materials collapse to one per species×part×fade and every group shares
   * them. Cost: one 4-byte attribute per vertex; the win is per-material state
   * (bind group + uniform buffer + pipeline lookup) at ~11 us per collapsed
   * material, measured in P284 / P312.
   */
  fade?: RingFade | null;
  /** per-instance tint strength (0 disables) */
  tint?: number;
  /**
   * wind response (undefined = rigid: rocks, deadfall, shadow proxies).
   * Uses the baked vdata flex/phase, so only living vegetation should
   * opt in.
   */
  wind?: WindBind;
  /**
   * P395: opt into the top-down canopy clear-out. The crown sphere of every
   * instance is tested against the camera → player sight line in the VERTEX
   * stage and dithered away when it covers it. Crown centre/radius come from
   * the per-geometry `canopyY`/`canopyR` attributes (computed from each part's
   * bbox), so one shared material still fits every species.
   *
   * P398: `'self'` is the understory variant — instead of the whole sight line
   * it only clears the crowns that wrap the PLAYER (distance from the chest to
   * the crown sphere), so a knee-high bush keeps its solid silhouette everywhere
   * except the one you are standing inside. Blanket-fading shrubs punched
   * dithered holes in the forest floor and read as "the bush is dissolving".
   */
  canopy?: boolean | 'self';
}

/**
 * P395 — top-down canopy clear-out uniforms. The camera end of the sight line
 * is `vegViewPos` (main camera, never the shadow cascade camera), the player
 * end is `canopyEye`; `canopyGain` is the eased 0..1 enable so switching view
 * modes dissolves instead of popping, and `canopyInner/Outer` are the clear
 * radius (crown edge → fully kept) in metres.
 */
export const canopyEye = uniform(new Vector3());
export const canopyGain = uniform(0);
export const canopyInner = uniform(1.2);
export const canopyOuter = uniform(9);
/** P398: understory self-bubble — metres of crown clearance from the player's
 *  chest at which a shrub/fern is fully back to opaque. 0 disables it. */
export const canopySelf = uniform(1.8);

/**
 * P411 — the clear-out is a TRANSLUCENT cut, not a hole.
 * `canopyAlpha` is the fraction of a crown's pixels that keep drawing where
 * the camera→player line pierces it: 1 = solid as authored, 0 = the old P395
 * full dissolve. Dithered, not blended — instanced vegetation has no draw
 * order, so real alpha would sort-break against every neighbouring crown.
 * Crowns that merely come NEAR the line fade back to solid over
 * `canopyInner..canopyOuter`, so the cut reads as a soft veil, not a mask.
 */
export const canopyAlpha = uniform(0.35);

/**
 * Live knobs for the P411 translucent occluders (F1 panel). `enabled` gates the
 * eased gain in TerrafrontGame; `alpha` is pushed into `canopyAlpha` per frame.
 */
export const canopySettings = {
  /** Master switch — only active inside the overhead view (the gain eases). */
  enabled: true,
  /** Pixels that survive where the sight line is pierced (0..1). */
  alpha: 0.35,
};

/** push the panel's opacity into the shader */
export function setCanopyAlpha(v: number): void {
  (canopyAlpha as unknown as { value: number }).value = Math.min(1, Math.max(0, v));
}

/** per-frame: player chest, the far end of the clear-out sight line */
export function setCanopyFocus(x: number, y: number, z: number): void {
  (canopyEye as unknown as { value: Vector3 }).value.set(x, y, z);
}

/** 0 = off, 1 = full clear-out; the caller eases this over a few frames */
export function setCanopyGain(v: number): void {
  (canopyGain as unknown as { value: number }).value = v;
}

export function canopyKnobs(): { inner: number; outer: number; self: number } {
  return {
    inner: (canopyInner as unknown as { value: number }).value,
    outer: (canopyOuter as unknown as { value: number }).value,
    self: (canopySelf as unknown as { value: number }).value,
  };
}

export function setCanopyKnobs(inner: number, outer: number, self?: number): void {
  (canopyInner as unknown as { value: number }).value = Math.max(0, inner);
  (canopyOuter as unknown as { value: number }).value = Math.max(inner + 0.5, outer);
  if (self !== undefined) {
    (canopySelf as unknown as { value: number }).value = Math.max(0, self);
  }
}

/**
 * Translucent-cut an occluder out of the camera's way. Returns the fraction of
 * pixels that still draw: `canopyAlpha` (P411 — a veil, not a hole) inside the
 * clear radius, eased back to solid at its edge, so a trunk crossing the line
 * turns see-through instead of popping out of existence.
 *
 * RETURNED, not applied: it is folded into the ring fade's own varying (see
 * applyDitherFade). A second varying here pushes the card material past
 * WebGPU's 16-variable limit and the whole pipeline silently goes invalid.
 */
function canopyKeep(origin: NV3, scale: NF, selfOnly: boolean): NF {
  const yAttr = attribute('canopyY', 'float') as unknown as NF;
  const rAttr = attribute('canopyR', 'float') as unknown as NF;
  // P411: the floor of the cut — how much of the occluder survives.
  const floor = canopyAlpha as unknown as NF;
  // crown centre: instance origin + crownY (scaled)
  const centre = origin.add(vec3(0, yAttr.mul(scale), 0));
  const r = rAttr.mul(scale);
  if (selfOnly) {
    // P398 understory: radial test around the player only. The band is built by
    // hand instead of smoothstep(0.35, canopySelf, ·) because `canopySelf` is a
    // live knob: at 0 the edges invert and WGSL's smoothstep is undefined.
    // `gate` makes 0 mean OFF (0 = no understory clear-out at all), not "only
    // the crowns that already contain the chest".
    const gap = centre.sub(canopyEye as unknown as NV3).length().sub(r);
    const band = (canopySelf as unknown as NF).sub(0.35).max(0.01);
    const u = gap.sub(0.35).div(band).clamp(0, 1) as NF;
    const gate = smoothstep(float(0), float(0.06), canopySelf as unknown as NF) as NF;
    const kept = mix(floor, float(1), smoothstep(float(0), float(1), u) as NF) as NF;
    return mix(float(1), kept, gate.mul(canopyGain as unknown as NF)) as unknown as NF;
  }
  const camP = vegViewPos as unknown as NV3;
  const seg = (canopyEye as unknown as NV3).sub(camP).toVar();
  const len2 = seg.dot(seg).max(1e-3);
  const t = clamp(centre.sub(camP).dot(seg).div(len2), 0, 1);
  const closest = camP.add(seg.mul(t));
  // distance from the crown surface to the sight line (negative = pierced)
  const clear = centre.sub(closest).length().sub(r);
  const kept = mix(floor, float(1), smoothstep(canopyInner, canopyOuter, clear) as NF) as NF;
  return mix(float(1), kept, canopyGain) as unknown as NF;
}

/** cheap pcg-ish hash of the instance slot → 0..1 (pure expression) */
export function slotHash(slot: NU, salt: number): NF {
  const a = slot.add(uint(salt)).mul(uint(747796405)).add(uint(2891336453));
  const b = a.shiftRight(a.shiftRight(uint(28)).add(uint(4))).bitXor(a).mul(uint(277803737));
  const c = b.shiftRight(uint(22)).bitXor(b);
  return float(c.bitAnd(uint(0xffffff))).div(16777216);
}

export interface FetchedInstance {
  /** (x, y, z, scale) */
  A: NV4;
  /** (yaw, leanX, leanZ, idF) */
  B: NV4;
  slot: NU;
}

/** vertex-stage fetch of the instance record through the compact list */
export function fetchInstance(bind: InstanceBinding): FetchedInstance {
  // P313: region start comes from the geometry (per-draw vertex constant)
  const base = uint(attribute('gbase', 'float') as unknown as NF);
  const slot = bind.compact.element(
    instanceIndex.add(base as unknown as NU),
  ) as unknown as NU;
  return {
    A: bind.bufA.element(slot) as unknown as NV4,
    B: bind.bufB.element(slot) as unknown as NV4,
    slot,
  };
}

/**
 * Dithered LOD crossfade: discard by IGN screen noise vs distance fade.
 * Lives in maskNode so it runs in the MAIN pass only — the shadow pass picks
 * maskShadowNode instead (pinned in instanceVeg). Fading casters with the
 * same IGN pattern leaves correlated texel holes in the cascade maps where
 * NEITHER ring writes depth, and shadows visibly thin at every ring band.
 *
 * COMPLEMENTARY partition: the OUTGOING ring of a boundary draws where
 * IGN < fadeOut, the INCOMING ring where IGN >= 1 − fadeIn. With matching
 * band widths fadeOut + fadeIn = 1 at every distance, so the two rings split
 * the pixel set exactly — every pixel shows exactly one LOD through the
 * band. Masking both edges with the SAME comparison (the old bug) made the
 * incoming ring's pixels a subset of the outgoing's: at the 50/50 crossover
 * half the pixels drew NEITHER ring = transparent hole bands around the
 * camera.
 */
export function applyDitherFade(
  mat: MeshStandardNodeMaterial,
  dist: NF,
  fade: RingFade,
  /** P395: extra per-instance keep factor (canopy clear-out), folded into the
   *  same varyings — a separate mask would need a 17th fragment variable. */
  extraKeep?: NF | null,
): void {
  const ign = interleavedGradientNoise(screenCoordinate.xy);
  let draw: NB | null = null;
  if (fade.fadeInAt !== undefined) {
    const b = fade.inBand ?? fade.band;
    const at = typeof fade.fadeInAt === 'number' ? float(fade.fadeInAt) : fade.fadeInAt;
    let fIn = smoothstep(at.sub(b), at.add(b), dist) as NF;
    if (extraKeep) fIn = fIn.mul(extraKeep) as NF;
    const fInV = varying(fIn);
    draw = ign.greaterThanEqual(float(1).sub(fInV));
  }
  if (fade.fadeOutAt !== undefined) {
    const at = typeof fade.fadeOutAt === 'number' ? float(fade.fadeOutAt) : fade.fadeOutAt;
    let fOut = float(1).sub(smoothstep(at.sub(fade.band), at.add(fade.band), dist)) as NF;
    if (extraKeep) fOut = fOut.mul(extraKeep) as NF;
    const fOutV = varying(fOut);
    const c = ign.lessThan(fOutV);
    draw = draw ? (draw.and(c) as NB) : c;
  }
  if (draw) mat.maskNode = draw as unknown as typeof mat.maskNode;
}

/** per-instance hue/value jitter on top of the per-vertex vdata jitter */
export function applyInstanceTint(
  mat: MeshStandardNodeMaterial,
  slot: NU,
  tintK: number,
): void {
  if (tintK <= 0) return;
  const h1 = varying(slotHash(slot, 17));
  const h2 = varying(slotHash(slot, 91));
  const warmCool = mix(
    vec3(1 + tintK, 1, 1 - tintK * 0.8),
    vec3(1 - tintK * 0.8, 1, 1 + tintK),
    h1,
  );
  const value = h2.mul(tintK * 1.6).add(1 - tintK * 0.8);
  const prev = mat.colorNode as unknown as NV3 | null;
  if (prev) mat.colorNode = prev.mul(warmCool).mul(value);
}

export interface InstancedHandles {
  /** world-space instance origin (vertex stage) */
  origin: NV3;
  slot: NU;
  dist: NF;
}

/**
 * Rewires `mat` for compacted-indirect instancing (transform + fade + tint).
 * Returns vertex-stage handles for callers building further on top.
 */
export function instanceVeg(
  mat: MeshStandardNodeMaterial,
  bind: InstanceBinding,
): InstancedHandles {
  const { A, B, slot } = fetchInstance(bind);

  const c = B.x.cos();
  const s = B.x.sin();
  const ls = positionLocal.mul(A.w);
  const rx = ls.x.mul(c).add(ls.z.mul(s));
  const rz = ls.z.mul(c).sub(ls.x.mul(s));
  // lean as shear: keeps the base planted, tips the crown
  const px = rx.add(B.y.mul(ls.y));
  const pz = rz.add(B.z.mul(ls.y));
  const dist = A.xyz.sub(vegViewPos as unknown as NV3).length();
  let wpos = vec3(px, ls.y, pz).add(A.xyz);
  // hierarchical wind (Phase 6): lean + natural-frequency sway + lagged
  // branch motion + aperiodic flutter via the baked vdata flex/phase. Same
  // node feeds castShadowPositionNode below — shadows sway with their trees.
  if (bind.wind && windContext()) {
    wpos = wpos.add(
      vegWindOffset({
        origin: A.xyz,
        localY: ls.y,
        scale: A.w,
        instPhase: slotHash(slot, 211),
        dist,
        bind: bind.wind,
      }),
    ) as typeof wpos;
  }
  // Normals MUST rotate with the instance (same mechanism as three's
  // InstanceNode: assign normalLocal before returning the position). With
  // unrotated normals a yawed trunk is lit from the wrong side — reads as
  // inverted faces ("seeing the far side of the trunk").
  mat.positionNode = Fn(() => {
    const n = vec3(
      normalLocal.x.mul(c).add(normalLocal.z.mul(s)),
      normalLocal.y,
      normalLocal.z.mul(c).sub(normalLocal.x.mul(s)),
    ).toVar();
    normalLocal.assign(n);
    return wpos;
  })();
  // shadow-map pass builds its own position pipeline — feed it the same
  // instance transform or casters render at the pool origin
  (mat as unknown as { castShadowPositionNode: unknown }).castShadowPositionNode = wpos;

  const f = bind.fade;
  const hasFade = !!f && (f.fadeInAt !== undefined || f.fadeOutAt !== undefined);
  // P395: canopy clear-out is computed in the vertex stage and folded into the
  // ring fade's varyings (see canopyKeep). Trees always carry a ring fade, so
  // the `else` branch below is the safety net for a future fade-less tree part.
  const keep = bind.canopy ? canopyKeep(A.xyz, A.w, bind.canopy === 'self') : null;
  if (hasFade) {
    applyDitherFade(mat, dist, f, keep);
  } else if (keep) {
    const ign = interleavedGradientNoise(screenCoordinate.xy);
    const vis = ign.lessThan(varying(keep));
    mat.maskNode = vis as unknown as typeof mat.maskNode;
  }
  applyInstanceTint(mat, slot, bind.tint ?? 0.12);

  // ?facedbg=1 — winding diagnosis: front faces green, back faces red
  if (new URLSearchParams(window.location.search).get('facedbg') === '1') {
    mat.colorNode = frontFacing.select(vec4(0, 1, 0, 1), vec4(1, 0, 0, 1));
    mat.side = DoubleSide;
  }

  // Shadow-pass contract: three derives the caster's alpha from colorNode.a
  // and copies alphaTest over — a vec3 colorNode yields a bogus alpha below
  // the threshold and every shadow fragment silently discards. Pin alpha=1
  // and express alpha-tested cutouts through maskShadowNode instead.
  // maskShadowNode is ALWAYS set when a ring fade exists: it overrides
  // maskNode in the shadow pass, so casters keep full density through LOD
  // bands (the union of both rings' geometry — no shadow thinning).
  //
  // Caster cutout threshold runs HIGH (0.45 vs the visual alphaTest): a
  // crown's shadow is the union of many card cutouts along the sun ray, so
  // the silhouette stays solid, while the half-transparent card gradients
  // stop stamping airtight slabs into the cascade maps — the noon forest
  // floor gets its dappled sun pools back (?shadcut=N to tune).
  const rgb = mat.colorNode as unknown as NV3 | null;
  if (rgb) mat.colorNode = vec4(rgb, 1);
  const op = mat.opacityNode as unknown as NF | null;
  if (op) {
    const cut = Number(
      new URLSearchParams(window.location.search).get('shadcut') ?? 0.35,
    );
    (mat as unknown as { maskShadowNode: unknown }).maskShadowNode = op.greaterThan(
      Math.max(mat.alphaTest, Number.isFinite(cut) ? cut : 0.35),
    );
  } else if (mat.maskNode) {
    (mat as unknown as { maskShadowNode: unknown }).maskShadowNode = bool(true);
  }

  return { origin: A.xyz, slot, dist };
}
