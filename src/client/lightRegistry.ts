/**
 * P208: registry of every Light that should contribute to a SOLDIER's lighting.
 *
 * Why this exists: an avatar's torch is a SpotLight on its own shoulder, and a
 * shoulder lamp lights the world — not its owner. WebGPURenderer has no
 * per-light / per-object light filtering, so the exclusion is done per
 * MATERIAL: each avatar's soldier body gets a private `LightsNode` fed from
 * this registry minus its own spot (`material.lightsNode` overrides the
 * scene-wide node; the scene node keeps working for everything else).
 *
 * Every light in the scene MUST register here or soldiers stop receiving it:
 *   - main.ts      hemi (HemisphereLight), sun (DirectionalLight — the CSM
 *                  shadow node wraps this same light, cascades are shadows)
 *   - player.ts    buildTorch spot (one per avatar, remotes join lazily)
 *   - muzzleFx.ts  the local player's muzzle PointLight
 *   - tracers.ts   the shared tracer PointLight
 * NOT registered (and not wanted): unlit/additive materials ignore lights
 * anyway; weapon GLB materials are template-shared across avatars and cannot
 * be excluded per avatar — the torch lighting its own gun is realistic.
 *
 * Version counting: a new registration bumps `lightsVersion()`; each Avatar
 * polls that in setPose (one integer compare) and rebuilds its private node.
 * Rebuilds happen on exactly the rare events that already rebuild the
 * renderer's light pipelines (a remote's torch or a muzzle light joining).
 * Avatars are never removed in the current design (the remotes map only
 * grows), so there is deliberately no unregister — if a removal path ever
 * appears, it MUST also drop the light here or it keeps shading soldiers.
 */
import type { Light } from 'three/webgpu';

const lights: Light[] = [];
let version = 0;

export function registerLight(light: Light): void {
  if (lights.includes(light)) return;
  lights.push(light);
  version++;
}

export function registeredLights(): readonly Light[] {
  return lights;
}

export function lightsVersion(): number {
  return version;
}
