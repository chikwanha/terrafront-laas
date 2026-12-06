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
/**
 * Legacy 572 m square: the old crop of the 4096 m LAAS world (P297c measured
 * the scatter, see below — this is NOT the terrain edge any more). Kept only
 * because a few call sites still reference the "old map" for compatibility.
 */
export const WORLD_HALF = 572;
/**
 * P297c: the playable terrain is the WHOLE 4096 m baked world, not a 572 m
 * crop. Measured with `tools/probe-veg-extent.mjs` (reads the GPU scatter
 * buffers back): 90 894 trees spanning x,z ∈ [−2048, +2048] — the vegetation
 * dateline is the heightfield grid itself, and density RISES outward (25 707
 * trees in the 2000–2200 m radial bin vs 113 in 0–200 m). So a bound anywhere
 * inside ±2000 stops the player in the middle of a forest they can see.
 *
 * The bound is 1940, not 2048: `TerrainTiles` blends the analytic far shell in
 * over the last ~100 m (edgeBlend ramps at WORLD_HALF·0.95 = 1945), and the
 * shell's vertices sit deliberately below the tile mesh — standing on that
 * blend means feet in the ground. 1940 is the last square metre of PURE baked
 * tile terrain, so the stop lands on real ground with a real heightfield.
 *
 * P297: P268 had shrunk movement to a 470 m disc so the stop always read as
 * fog; owner asked for the bound to sit on the terrain edge instead, so
 * clampToWorld is a per-axis square clamp again. The boundary mist (PostStack)
 * keys off the same square distance with a 70 m band (P297b), so the fog card
 * arrives only in the last stretch — the cleared, walkable area really is the
 * whole world now.
 */
export const PLAY_HALF = 1940;
/**
 * Gameplay-radius (not the movement bound): spawn pickers and the enemy ring
 * stay in the central 470 m so density does not collapse when the map opens up.
 */
export const PLAY_RADIUS = 470;
/** Kept for API compatibility (enemy spawn ring uses it). */
export const ISLAND_RADIUS = PLAY_RADIUS;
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
 * World preset switch. `heightmap.js` holds ONE grid per process, so exactly
 * one world is active at a time; this flag lets the shared layer behave
 * differently per world WITHOUT touching the constants below (PLAY_RADIUS et al.
 * stay at their LAAS values — the island is not allowed to change them, see
 * AGENT_BUILD_PLAN §2.1).
 *
 * Set once at boot (client `main.ts`, server `index.mjs`) before any terrain
 * query. Default `laas` keeps every existing behaviour byte-for-byte.
 */
let worldId = 'laas';

/** Install the active world preset. Unknown ids fall back to `laas`. */
export function setWorld(id) {
  worldId = id === 'island' ? 'island' : 'laas';
}

/** Active world preset id. */
export function getWorld() {
  return worldId;
}

/** True when the island preset is active. */
export function isIslandWorld() {
  return worldId === 'island';
}

/**
 * Clamp a point inside the playable world.
 *
 * P297: the default world is a SQUARE again, ±PLAY_HALF — the movement bound
 * sits on the terrain edge (obstacles ±572, scatters ±560), so the player can
 * reach every metre of ground that actually exists and is never stopped in
 * the middle of clear, walked-on terrain (P268's complaint about the old
 * square was a disc 90 m inside the vegetation, not the square itself).
 * The boundary mist is square-matched (Chebyshev distance), so it still closes
 * before the stop.
 *
 * A target in water deeper than WALK_DEPTH is pulled back along the same ray
 * to the first wadeable point.
 *
 * ISLAND: there is no square. The island's own boundary is its coastline, and
 * the baked water layer already encodes "too deep to wade" — the deep-water
 * pull-back below is the whole boundary rule. Applying PLAY_HALF here would
 * fence the player out of most of a 3.6 km island.
 */
export function clampToWorld(x, z, margin = 8) {
  let cx = x;
  let cz = z;
  if (!isIslandWorld()) {
    const lim = PLAY_HALF - margin;
    cx = Math.min(lim, Math.max(-lim, x));
    cz = Math.min(lim, Math.max(-lim, z));
  }
  if (heightAt(cx, cz) >= waterAt(cx, cz) - WALK_DEPTH) return [cx, cz];
  const rr = Math.hypot(cx, cz);
  if (rr < 1e-6) return [0, 0];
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
