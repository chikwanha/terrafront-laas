/**
 * The world: ONE baked heightfield, shared by the renderer and the server.
 *
 * The derivative runs LAAS's GPU terrain (seeded synthesis + hydraulic
 * erosion). A GPU-less authoritative server cannot recompute that, so the
 * browser bakes the final CPU mirrors (hf.cpuHeights / hf.cpuWaterY) into
 * public/terrain/laas-heightmap.bin. Both sides install that file at boot via
 * heightmap.js; this module is the compatibility surface for the old
 * pure-function terrain API.
 *
 * `terrainHeight` is now a bilinear lookup into the baked grid, byte-for-byte
 * the same sampling Math as LAAS's Heightfield.heightAtCpu — no visual offset,
 * no second heightfield.
 */
import { heightAt, waterAt, isWet } from './heightmap.js';

export const SEED = 1; // LAAS default world seed (baked file carries its own seed)
/** Gameplay stays inside the central 1144 m of the 4096 m LAAS world. */
export const WORLD_HALF = 572;
/** Kept for API compatibility; LAAS has no single island radius. */
export const ISLAND_RADIUS = 470;
/** LAAS LAKE_LEVEL — reference only; walkable checks use the baked water grid. */
export const SEA_LEVEL = 142;
/** Feet may enter water this far below the baked water surface. */
export const WALK_DEPTH = 1.5;
export const WALK_MIN_HEIGHT = SEA_LEVEL - WALK_DEPTH;
export const SPAWN_R = 34;
export const GRASS_TILE = 32;
export const TERRAIN_STEP = 2;
export const TERRAIN_HEIGHT_SCALE = 1;
export const RIVER_DEPTH = 1.35;
export const TERRACE_RISE = 3;
export const TERRACE_HALF_W = 40;
export const VALLEY_OUTER_W = 170;

/** Heights are already final baked metres — no scaling needed. */
export function reliefHeight(h) {
  return h;
}
/** Slopes already come from the baked grid — no rescaling needed. */
export function reliefSlope(s) {
  return s;
}

/** Ground height in metres at world (x,z). */
export function terrainHeight(x, z) {
  return heightAt(x, z);
}

/** Water surface in metres at world (x,z); -Infinity outside the baked grid. */
export function waterLevel(x, z) {
  return waterAt(x, z);
}

/** True where the baked water surface is above the ground. */
export function waterCovered(x, z, eps = 0.02) {
  return isWet(x, z, eps);
}

/** Steepness 0..1 from the baked heightfield gradient. */
export function terrainSlope(x, z) {
  const e = 1.0;
  const dx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
  const dz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  const g = Math.hypot(dx, dz);
  return g / (1 + g);
}

/** Surface colour 0..1 rgb: grass, dry grass, rock, shore and seabed. */
export function terrainColor(x, z, h, slope, out) {
  const rock = Math.min(1, Math.max(0, (slope - 0.42) / 0.30));
  let r = 0.15 + 0.15 * rock;
  let g = 0.31 - 0.06 * rock;
  let b = 0.12 + 0.12 * rock;
  const water = waterAt(x, z);
  const shore = water > -Infinity && h < water + 0.6 ? 1 : 0;
  r = r * (1 - shore) + 0.62 * shore;
  g = g * (1 - shore) + 0.56 * shore;
  b = b * (1 - shore) + 0.4 * shore;
  const deep = water > -Infinity && h < water - 3 ? 1 : 0;
  r = r * (1 - deep) + 0.045 * deep;
  g = g * (1 - deep) + 0.12 * deep;
  b = b * (1 - deep) + 0.15 * deep;
  out[0] = r;
  out[1] = g;
  out[2] = b;
  return out;
}

/** How much grass grows here, 0..1, from a known slope and height. */
export function grassCover(x, z, slope, h) {
  const flat = Math.min(1, Math.max(0, (0.5 - slope) / 0.35));
  const water = waterAt(x, z);
  const wet = water === -Infinity ? 1 : Math.min(1, Math.max(0, (h - water) / 2.3));
  return flat * wet * 0.9;
}

/** How much grass grows here, 0..1. */
export function grassDensity(x, z) {
  return grassCover(x, z, terrainSlope(x, z), heightAt(x, z));
}

/**
 * Clamp a point inside the playable disc. A target in water deeper than
 * WALK_DEPTH is pulled back along the same ray to the first wadeable point.
 */
export function clampToWorld(x, z, margin = 8) {
  const lim = WORLD_HALF - margin;
  const cx = Math.min(lim, Math.max(-lim, x));
  const cz = Math.min(lim, Math.max(-lim, z));
  if (heightAt(cx, cz) >= waterAt(cx, cz) - WALK_DEPTH) return [cx, cz];
  const r = Math.hypot(cx, cz);
  if (r < 1e-6) return [0, 0];
  for (let k = 1; k <= 24; k++) {
    const f = 1 - k / 24;
    const tx = cx * f;
    const tz = cz * f;
    if (heightAt(tx, tz) >= waterAt(tx, tz) - WALK_DEPTH) return [tx, tz];
  }
  return [0, 0];
}

/** Read-only probes (no runtime effect) — kept for script compatibility. */
export const __debugRiver = () => ({ center: 0, width: 0 });
export const __debugTerraceTop = (x, z) => waterAt(x, z) + TERRACE_RISE;
export const __debugRiverDepth = (x, z) => Math.max(0, waterAt(x, z) - heightAt(x, z));
export const __debugCanyon = () => 0;
