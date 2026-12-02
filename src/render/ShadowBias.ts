/**
 * World-metric CSM bias.
 *
 * three r18x changed `shadow.normalBias` to WORLD METRES: ShadowNode does
 * `shadowPositionWorld.add(normalWorld.mul(normalBias))`. This project had
 * inherited the WebGL-era texel-unit number `normalBias = 2.2` — i.e. a two
 * metre push along the receiver's normal — plus `bias = -0.00012` against a
 * 7740 m cascade depth range (≈0.93 m of depth offset). Both were chosen when
 * cascade 0 covered 873 m of light space (42 cm texels), where such offsets
 * only hid acne on the coarse terrain shadow proxy.
 *
 * What that cost (user-reported "角色模型的落影和被投影效果没做好"): a 1.8 m actor
 * never received its own contact shadow — the ground sampled the map 2.2 m
 * ABOVE the feet, the body's self-shadow sample landed outside the silhouette,
 * and a 42 cm texel cannot resolve a limb anyway. Probe: `tools/probe-avatar-
 * shadow3.mjs` renders the soldier on bare terrain with the old values → NO
 * shadow at all; with the values below → a clean body silhouette welded to the
 * feet.
 *
 * Rule: every cascade gets bias proportional to ITS OWN texel size, expressed
 * in world metres and converted back to normalized depth with that cascade's
 * own (far - near). Near cascades are then free to be millimetre-accurate while
 * the 3 m-texel far cascade keeps exactly the conservative offsets it needs.
 */
import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';

/** depth offset, in texels of the cascade's own map */
const BIAS_TEXELS = 0.6;
/** receiver push along the normal, in texels — world metres at use site */
const NORMAL_TEXELS = 1.2;
const MIN_BIAS_M = 0.015;
/** upper bound only guards absurd `?csmfar`/single-cascade debug settings; the
 *  3.4 m-texel far cascade lands on ≈2 m, i.e. between the old constant 0.93 m
 *  (too small for its texels) and the old per-cascade 3.7 m (too eager). */
const MAX_BIAS_M = 4.0;
const MIN_NORMAL_M = 0.02;
const MAX_NORMAL_M = 2.2;

interface ShadowCamLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  near: number;
  far: number;
}

interface ShadowLike {
  camera: ShadowCamLike;
  mapSize: { width: number; height: number };
  bias: number;
  normalBias: number;
}

/** Recompute per-cascade bias/normalBias from each cascade's texel size.
 *  Cheap and idempotent — safe to call from updateFrustums (the only event
 *  that changes a cascade's extent) and to no-op before the node is initialised. */
export function applyWorldMetricBias(csm: CSMShadowNode): void {
  const lights = (csm as unknown as { lights?: { shadow?: ShadowLike }[] }).lights;
  if (!lights) return;
  for (const lw of lights) {
    const shadow = lw.shadow;
    if (!shadow) continue;
    const cam = shadow.camera;
    const span = cam.right - cam.left;
    const depthRange = cam.far - cam.near;
    const map = shadow.mapSize.width;
    if (!(span > 0) || !(depthRange > 0) || !(map > 0)) continue;
    const texelM = span / map;
    const biasM = Math.min(MAX_BIAS_M, Math.max(MIN_BIAS_M, texelM * BIAS_TEXELS));
    const normalM = Math.min(MAX_NORMAL_M, Math.max(MIN_NORMAL_M, texelM * NORMAL_TEXELS));
    // negative = pull the receiver towards the light (fewer self-shadow acne)
    const bias = -biasM / depthRange;
    if (shadow.bias !== bias) shadow.bias = bias;
    if (shadow.normalBias !== normalM) shadow.normalBias = normalM;
  }
}

/** Nearest tessellation of the near field, in metres from the camera.
 *  Anything past the last entry is the far cascade (maxFar). These are
 *  deliberately geometric: the third-person camera lives 3.4 m behind the
 *  actor, so 18 m is the whole "player + surroundings" zone at ~2 cm texels,
 *  while the 260 m→3200 m jump keeps mountains and forest walls in one cheap
 *  coarse cascade. */
export const NEAR_BREAKS = [18, 70, 260];

/** CSM `mode:'custom'` callback — `breaks` are normalized by `far`. */
export function nearHeavySplits(
  amount: number,
  near: number,
  far: number,
  target: number[],
  breaks: readonly number[] = NEAR_BREAKS,
): void {
  target.length = 0;
  const cap = far * 0.995;
  let prev = Math.max(near * 2, 0.5);
  for (let i = 0; i < amount - 1; i++) {
    let v = Math.min(breaks[i] ?? cap, cap);
    // keep the ratios strictly increasing even for absurd maxFar settings
    if (v <= prev) v = Math.min(cap, prev * 2);
    target.push(v / far);
    prev = v;
  }
  target.push(1);
}
