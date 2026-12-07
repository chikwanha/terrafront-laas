/**
 * GroundPick — screen point → point on the terrain.
 *
 * NOT a mesh raycast. The terrain is a CDLOD quadtree whose vertex layout
 * changes with distance every frame; intersecting it returns a point that
 * drifts by centimetres as the camera moves, and the same click would land in
 * a different place depending on LOD. The baked heightfield (`heightAt`, the
 * exact function the authority walks on) has no such ambiguity.
 *
 * Method: march the ray in world space, comparing ray.y against the ground at
 * that xz; the first sign change brackets the hit, then bisection refines it.
 * Step size grows with distance so a 600 m ray costs ~120 samples rather than
 * thousands, and the near field (where the cursor actually is while editing)
 * stays sub-metre accurate.
 */
import type { PerspectiveCamera } from 'three';
import { Vector3 } from 'three';
import { heightAt, isWet } from '../shared/heightmap.js';

/** The walkable half-extent of the world (shared/terrain.js PLAY_HALF). */
const PLAY_HALF = 1940;
const MIN_RANGE = 0.5;
const MAX_RANGE = 800;

export interface GroundHit {
  x: number;
  y: number;
  z: number;
  /** distance along the ray, metres */
  dist: number;
  /** true where the baked water surface stands above the ground */
  wet: boolean;
  /** terrain gradient, (dh/dx, dh/dz) — used for optional slope alignment */
  slopeX: number;
  slopeZ: number;
}

const origin = new Vector3();
const dir = new Vector3();
const far = new Vector3();

function groundAt(x: number, z: number): number {
  return heightAt(x, z);
}

function slope(x: number, z: number, e: number): [number, number] {
  return [
    (groundAt(x + e, z) - groundAt(x - e, z)) / (2 * e),
    (groundAt(x, z + e) - groundAt(x, z - e)) / (2 * e),
  ];
}

/**
 * `ndc` is normalised device coords (−1..1, +y up). Returns null when the ray
 * misses the world entirely (looking at the sky, or over the boundary).
 */
export function pickGround(camera: PerspectiveCamera, ndcX: number, ndcY: number): GroundHit | null {
  origin.setFromMatrixPosition(camera.matrixWorld);
  far.set(ndcX, ndcY, 0.5).unproject(camera).sub(origin);
  if (far.lengthSq() < 1e-8) return null;
  dir.copy(far).normalize();

  // Start just outside the near plane so a camera standing in a hillside does
  // not report a hit behind itself.
  let t = MIN_RANGE;
  const stepFor = (d: number): number => Math.max(0.4, Math.min(6, d * 0.02));

  let abovePrev = origin.y - groundAt(origin.x + dir.x * t, origin.z + dir.z * t);

  while (t < MAX_RANGE) {
    const dt = stepFor(t);
    t += dt;
    const x = origin.x + dir.x * t;
    const y = origin.y + dir.y * t;
    const z = origin.z + dir.z * t;

    // Outside the world: nothing to place on out there.
    if (Math.abs(x) > PLAY_HALF || Math.abs(z) > PLAY_HALF) return null;

    const above = y - groundAt(x, z);
    if (abovePrev > 0 && above <= 0) {
      // Bisect the bracketing interval: 8 halvings shrink a 6 m step to 2 cm.
      let lo = t - dt;
      let hi = t;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        const mx = origin.x + dir.x * mid;
        const my = origin.y + dir.y * mid;
        const mz = origin.z + dir.z * mid;
        if (my - groundAt(mx, mz) > 0) lo = mid;
        else hi = mid;
      }
      const ht = (lo + hi) * 0.5;
      const hx = origin.x + dir.x * ht;
      const hz = origin.z + dir.z * ht;
      const e = Math.max(0.5, ht * 0.01);
      const [sx, sz] = slope(hx, hz, e);
      return {
        x: hx,
        y: groundAt(hx, hz),
        z: hz,
        dist: ht,
        wet: isWet(hx, hz),
        slopeX: sx,
        slopeZ: sz,
      };
    }
    abovePrev = above;
  }
  return null;
}

/**
 * Ground height + slope at a world position, for re-seating a prop that is
 * lifted/dropped without a ray (e.g. after a terrain change).
 */
export function groundInfo(x: number, z: number): { y: number; slopeX: number; slopeZ: number; wet: boolean } {
  const [sx, sz] = slope(x, z, 0.6);
  return { y: groundAt(x, z), slopeX: sx, slopeZ: sz, wet: isWet(x, z) };
}
