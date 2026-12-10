/**
 * P410 — CPU copy of the canopy coverage field.
 *
 * The GPU canopy map (Scatter.buildCanopyMap) is a 4 m/texel splat of every
 * tree crown, 0..1 coverage. Lighting reads it in shaders; the top-down x-ray
 * needs the SAME field on the CPU to ask "is the camera's sight line to this
 * body passing through leaves?". One boot-time readback of the accumulation
 * buffer (1024² × 4 B) fills this module; until it lands, coverage reads 0
 * (no x-ray, never a false positive).
 *
 * Deliberately NOT blurred twice / re-filtered: the CPU copy matches the GPU
 * field texel for texel, so the visual (what you cannot see through) and the
 * verdict (what gets outlined) always agree.
 */
import { WORLD_SIZE } from './WorldConst';

export const canopyCpu = {
  res: 0,
  world: WORLD_SIZE,
  data: null as Float32Array | null,
};

/** Called once by buildCanopyMap after the readback. */
export function setCanopyCpu(res: number, data: Float32Array): void {
  canopyCpu.res = res;
  canopyCpu.world = WORLD_SIZE;
  canopyCpu.data = data;
}

/** Bilinear coverage 0..1 at a world x/z; 0 when the field has not landed. */
export function canopyCoverageAt(x: number, z: number): number {
  const d = canopyCpu.data;
  const n = canopyCpu.res;
  if (!d || n < 2) return 0;
  const fx = (x / WORLD_SIZE + 0.5) * n - 0.5;
  const fz = (z / WORLD_SIZE + 0.5) * n - 0.5;
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const tx = fx - x0;
  const tz = fz - z0;
  const cl = (v: number) => (v < 0 ? 0 : v > n - 1 ? n - 1 : v);
  const a = cl(x0) + cl(z0) * n;
  const b = cl(x0 + 1) + cl(z0) * n;
  const c = cl(x0) + cl(z0 + 1) * n;
  const e = cl(x0 + 1) + cl(z0 + 1) * n;
  const top = d[a] + (d[b] - d[a]) * tx;
  const bot = d[c] + (d[e] - d[c]) * tx;
  return top + (bot - top) * tz;
}
