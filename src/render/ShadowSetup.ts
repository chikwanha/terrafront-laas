/**
 * Sun shadows: 4-cascade CSM (texel-snapped by CSMShadowNode) with a PCSS
 * contact-hardening filter — blocker search (raw depth) → penumbra estimate →
 * Vogel-disk PCF at the penumbra radius. Screen-space contact shadows live in
 * the post stack and pick up what cascade resolution can't.
 */

import type { DirectionalLight, PerspectiveCamera, Texture } from 'three';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { CachedCsmShadowNode } from './CsmCached';
import { applyWorldMetricBias, nearHeavySplits } from './ShadowBias';
import {
  Fn,
  If,
  float,
  interleavedGradientNoise,
  positionWorld,
  reference,
  screenCoordinate,
  texture,
  vogelDiskSample,
} from 'three/tsl';
import type { NF, NV2, NV4 } from '../gpu/TSLTypes';

const BLOCKER_TAPS = 6;
const PCF_TAPS = 9;
/**
 * Penumbra is WORLD-metric: tan of the artistic sun angular radius (~0.6°,
 * slightly wider than the real 0.27° disc). The old texel-metric cap meant
 * a fixed 14-texel blur per cascade — ≈21 m of mush in the far cascade, so
 * every crown shadow at distance became a giant soft blob (user-reported).
 */
const SUN_TAN = 0.011;
const MIN_PENUMBRA_M = 0.05;
const MAX_PENUMBRA_M = 3.0;

interface ShadowFilterInputs {
  depthTexture: Texture;
  shadowCoord: NV4;
  shadow: object;
  depthLayer: number;
}

/**
 * PCSS filter, same calling convention as three's built-in shadow filters.
 * NOTE: typed loosely — the harness passes a plain object at build time.
 */
export const pcssFilter = Fn((inputs: unknown) => {
  const { depthTexture, shadowCoord, shadow } = inputs as ShadowFilterInputs;
  const mapSize = reference('mapSize', 'vec2', shadow);
  const radius = reference('radius', 'float', shadow);
  const cam = (shadow as { camera?: object }).camera ?? {};
  // cascade ortho extent + depth range → world-metric conversions
  const camL = reference('left', 'float', cam);
  const camR = reference('right', 'float', cam);
  const camN = reference('near', 'float', cam);
  const camF = reference('far', 'float', cam);
  const span = camR.sub(camL).max(1); // world meters across the map
  const depthRange = camF.sub(camN).max(1); // world meters across depth 0..1
  const texel = float(1).div(mapSize.x);
  const phi = interleavedGradientNoise(screenCoordinate.xy).mul(6.28318530718);

  const receiver = shadowCoord.z;

  // --- blocker search (raw depth reads) -------------------------------------
  const searchR = texel.mul(6).mul(radius.max(1));
  const blockerSum = float(0).toVar();
  const blockerCount = float(0).toVar();
  for (let i = 0; i < BLOCKER_TAPS; i++) {
    const tap = vogelDiskSample(float(i), float(BLOCKER_TAPS), phi) as unknown as NV2;
    const uv = shadowCoord.xy.add(tap.mul(searchR));
    const d = texture(depthTexture, uv).x;
    const isBlocker = d.lessThan(receiver.sub(1e-4));
    blockerSum.addAssign(isBlocker.select(d, float(0)));
    blockerCount.addAssign(isBlocker.select(float(1), float(0)));
  }

  const result = float(1).toVar();
  const avgBlocker = blockerSum.div(blockerCount);
  // sun-disk penumbra: world gap × tan(sun radius), clamped in METERS,
  // then to uv via the cascade span — consistent blur across cascades
  const gapM = receiver.sub(avgBlocker).mul(depthRange);
  // P268: the raw-depth blocker test (`d < receiver - 1e-4`) also matches the
  // RECEIVER'S OWN shadow texel at grazing angles — its depth differs by far
  // less than one cascade texel. PCSS then treats that self-hit as an occluder
  // and its 9-tap PCF paints ragged PURE-BLACK patches on curved surfaces
  // (soldier armour, green mob capsules, dusk tree crowns). The hardware
  // compare handles sub-texel self-shadow via bias; a genuine occluder is at
  // least a few millimetres of world depth away. Reject the self-hit case.
  // `?pcssnoguard=1` restores the old behaviour for A/B.
  const noguard = new URLSearchParams(location.search).get('pcssnoguard') === '1';
  const validBlocker = noguard
    ? blockerCount.greaterThan(0.5)
    : blockerCount.greaterThan(0.5).and(gapM.greaterThan(0.012));
  If(validBlocker, () => {
    const penumbraM = gapM.mul(SUN_TAN).clamp(MIN_PENUMBRA_M, MAX_PENUMBRA_M);
    const penumbra = penumbraM
      .div(span)
      .max(texel.mul(0.75))
      .mul(radius.max(1));
    const sum = float(0).toVar();
    for (let i = 0; i < PCF_TAPS; i++) {
      const tap = vogelDiskSample(float(i), float(PCF_TAPS), phi) as unknown as NV2;
      const uv = shadowCoord.xy.add(tap.mul(penumbra));
      sum.addAssign(texture(depthTexture, uv).compare(receiver) as unknown as NF);
    }
    result.assign(sum.div(PCF_TAPS));
  });
  return result;
});

export interface ShadowRig {
  csm: CSMShadowNode;
}

/**
 * @param cloudShadow optional world-space sun-transmittance factor (clouds):
 * multiplied into the filter result so it gates ONLY direct sun light.
 */
export function setupSunShadows(
  sun: DirectionalLight,
  camera: PerspectiveCamera,
  cloudShadow?: (wxz: NV2) => NF,
  opts?: { maxFar?: number; lightMargin?: number },
): ShadowRig {
  // perf attribution: ?ablate=shadows (no casting) | pcss (default filter)
  const ablate = new Set(
    (new URLSearchParams(window.location.search).get('ablate') ?? '').split(','),
  );
  if (ablate.has('shadows')) {
    sun.castShadow = false;
    return { csm: null as unknown as CSMShadowNode };
  }
  // ?csmfar=N — cascade budget in metres. The vegetation caster cull is
  // frustum-driven, so a shorter budget drops whole instance groups (one draw
  // call each) AND sharpens the near cascades; this is the highest-leverage
  // single number for shadow cost. ?csmmargin=N likewise for lightMargin.
  const sq = new URLSearchParams(window.location.search);
  const qnum = (k: string, d: number): number => {
    const v = Number(sq.get(k));
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  const maxFar = opts?.maxFar ?? qnum('csmfar', 3200);
  const lightMargin = opts?.lightMargin ?? qnum('csmmargin', 700);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  // Seeds only: CSMShadowNode CLONES this shadow per cascade and the clones are
  // then re-biased from their own texel size every refit (see ShadowBias.ts).
  // The old pair (-0.00012 / 2.2 texels-as-metres) was tuned for 42 cm texels
  // and erased a 1.8 m actor's shadow outright — do not restore it.
  sun.shadow.bias = -0.00002;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 1.15;
  // CSMShadowNode CLONES this shadow per cascade — its camera near/far are
  // inherited as the cascade depth range. The DirectionalLight default
  // (near .5, far 500) is shorter than the lightMargin alone, so every
  // cascade rendered an EMPTY map: zero shadows anywhere, no errors (the
  // official webgpu_shadowmap_csm example sets these explicitly).
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = lightMargin + maxFar * 2.2;

  if (!ablate.has('pcss')) {
    const gate = ablate.has('cloudshadow') ? undefined : cloudShadow;
    const filter = gate
      ? Fn((inputs: unknown) => {
          const base = (pcssFilter as unknown as (i: unknown) => NF)(inputs);
          // clamp + self-equality guard: a single NaN from the cloud-shadow
          // sample poisons the multiply and erases ALL cast shadows
          const c = gate(positionWorld.xz);
          const safe = c.equal(c).select(c.clamp(0, 1), float(1));
          return base.mul(safe);
        })
      : pcssFilter;
    (sun.shadow as unknown as { filterNode: unknown }).filterNode = filter;
  }

  // shadow-debug bisects: ?csmcasc=1 single cascade, ?csmfade=0 hard splits,
  // ?shadowcache=0 re-renders every cascade every frame (perf A/B)
  const q = new URLSearchParams(window.location.search);
  // Near-heavy tessellation by default: ?csmsplit=practical restores three's
  // practical split, ?csmnear=12,50,200 retunes the near field (metres).
  const nearBreaks = (q.get('csmnear') ?? '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  const csmOpts = {
    cascades: Math.max(1, Math.min(4, Number(q.get('csmcasc') ?? 4))),
    maxFar,
    mode: (q.get('csmsplit') === 'practical' ? 'practical' : 'custom') as 'practical' | 'custom',
    lightMargin,
    customSplitsCallback: (amount: number, near: number, far: number, target: number[]): void =>
      nearHeavySplits(amount, near, far, target, nearBreaks.length > 0 ? nearBreaks : undefined),
  };
  const csm =
    q.get('shadowcache') === '0'
      ? new CSMShadowNode(sun, csmOpts)
      : new CachedCsmShadowNode(sun, csmOpts);
  csm.fade = q.get('csmfade') !== '0';
  // Per-cascade, world-metric bias (ShadowBias.ts). updateFrustums is the only
  // event that changes a cascade's extent, so it is the only place that has to
  // re-derive it — the instance-level wrapper covers both node classes, the
  // lazy first fit inside CSMShadowNode._init, and this file's own refresh().
  const refit = csm.updateFrustums.bind(csm);
  csm.updateFrustums = (): void => {
    refit();
    applyWorldMetricBias(csm);
  };
  (sun.shadow as unknown as { shadowNode: unknown }).shadowNode = csm;

  // CSMShadowNode contract: the APP must call updateFrustums() after camera
  // changes. Two traps bit us (no-shadows-anywhere, user-reported twice):
  // (1) its lazy _init samples camera.projectionMatrix at first material
  // build — under TRAA that matrix is mid-jitter (setViewOffset) and at boot
  // can be degenerate → NaN cascade extents cached forever; (2) nothing ever
  // recomputes them. Refresh with the jitter STRIPPED, verify the extents
  // came out finite, and retry until they do; re-run on resize.
  const extentsOk = (): boolean => {
    const l0 = (
      csm as unknown as { lights?: { shadow?: { camera?: { left?: number } } }[] }
    ).lights?.[0]?.shadow?.camera?.left;
    return typeof l0 === 'number' && Number.isFinite(l0);
  };
  const refresh = (): void => {
    const cam = (csm as unknown as { camera: PerspectiveCamera | null }).camera;
    if (!cam) return;
    // strip TRAA's per-frame jitter offset before deriving cascade frusta —
    // TRAA re-applies it on its next updateBefore
    if ((cam as unknown as { view?: { enabled?: boolean } }).view?.enabled) {
      cam.clearViewOffset();
    }
    cam.updateProjectionMatrix();
    csm.updateFrustums();
  };
  window.addEventListener('resize', refresh);
  const armRefresh = (): void => {
    refresh();
    if (!extentsOk()) requestAnimationFrame(armRefresh);
  };
  requestAnimationFrame(armRefresh);
  void camera;
  return { csm };
}
