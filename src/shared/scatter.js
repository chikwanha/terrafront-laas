/**
 * Deterministic world scatter: trees and undergrowth, derived purely from the
 * terrain seed. Every player sees the same forest without sending any of it
 * over the wire — and P142 adds the third consumer: the SERVER, which needs the
 * same placements to give trunks and rocks real collision.
 *
 * The two generators below are VERBATIM copies of the loops that used to live
 * in `client/tree/forest.ts` (trees) and `client/plants.ts` (undergrowth). The
 * RNG is per-grid-cell and both generators draw from the same cell seed, so
 * the call ORDER inside each cell is load-bearing: do not insert or reorder a
 * `rand()` call without updating both consumers.
 *
 * Consumers:
 *   - `client/tree/forest.ts`  — renders the trees from `treePlacements()`.
 *   - `client/plants.ts`       — renders bushes/rocks/flowers from `plantScatter()`.
 *   - `shared/obstacles.js`    — collision volumes for movement and ballistics.
 */

import { fbm, rng } from './noise.js';
import { SEED, WORLD_HALF, reliefHeight, reliefSlope, terrainHeight } from './terrain.js';

/**
 * One tree, as the forest renderer and the collision layer both need it:
 * `{ id, x, y, z, yaw, scale, species, tint: [r, g, b] }` — species indexes
 * the client's SPECIES table (0 oak, 1 maple, 2 pine), tint is the crown
 * multiplier in 0..1.
 *
 * One undergrowth instance (bush, rock or flower):
 * `{ x, y, z, yaw, sx, sy, sz, hsl: [h, s, l] }` — hsl is exactly what
 * `Color.setHSL` received before the split.
 */

let cached = null;

/**
 * Build the whole scatter once per process. Deterministic in SEED, so the
 * client, every other client and the server all hold identical arrays.
 */
export function worldScatter() {
  if (cached) return cached;
  const trees = [];
  const bushes = [];
  const rocks = [];
  const flowers = [];

  const step = 9;
  const lim = WORLD_HALF - 12;
  // P224: keep the ORIGINAL grid lattice (-244 + 9k) and extend it in both
  // directions. Restarting at -lim would shift every cellSeed by one column and
  // re-randomise all 451 original trees/259 rocks — the island would look like
  // a different world. k=0..54 is the old 512 m map; negative/positive k are new.
  const anchor = -244;
  const kMin = Math.ceil((-lim - anchor) / step);
  const kMax = Math.floor((lim - anchor) / step);

  for (let kz = kMin; kz <= kMax; kz++) {
    const gz = anchor + kz * step;
    for (let kx = kMin; kx <= kMax; kx++) {
      const gx = anchor + kx * step;
      // Two INDEPENDENT rng streams per cell, both seeded with the cell key —
      // this replays the original files exactly: forest.ts and plants.ts each
      // built their own rng from the same seed and drew without knowing about
      // each other. One shared stream would desync the undergrowth whenever a
      // tree branch consumed draws (the thresholds also differ: 0.06 vs 0.05).
      const cellSeed = Math.round(gx * 13.37 + gz * 7.11) | 0 || 1;

      // ---- tree stream (verbatim forest.ts scatter) -------------------------
      const rt = rng(cellSeed);
      const jx = gx + (rt() - 0.5) * step;
      const jz = gz + (rt() - 0.5) * step;
      if (Math.hypot(jx, jz) < 13) continue;
      const y = terrainHeight(jx, jz);
      // P226: the waterline is expressed in old-metre terms, so it follows the
      // relief scale — otherwise halving the hills silently moves the tree line.
      if (y < reliefHeight(1.6)) continue;

      const e = 1.2;
      const gxs = (terrainHeight(jx + e, jz) - terrainHeight(jx - e, jz)) / (2 * e);
      const gzs = (terrainHeight(jx, jz + e) - terrainHeight(jx, jz - e)) / (2 * e);
      const g = Math.hypot(gxs, gzs);
      const slope = g / (1 + g);
      const patch = fbm(SEED + 555, jx * 0.011, jz * 0.011, 3) * 0.5 + 0.5;
      const rollT = rt();
      if (rollT < (patch > 0.55 ? 0.55 : 0.06) && slope < reliefSlope(0.45)) {
        const pick = rt();
        let species = pick < 0.46 ? 0 : pick < 0.82 ? 1 : 2;
        if (species === 2 && y < reliefHeight(6)) species = 1;
        trees.push({
          id: trees.length,
          x: jx, y, z: jz,
          yaw: rt() * Math.PI * 2,
          scale: 0.8 + rt() * 0.45,
          species,
          tint: [
            0.88 + rt() * 0.24,
            0.9 + rt() * 0.2,
            0.82 + rt() * 0.24,
          ],
        });
      }

      // ---- undergrowth stream (verbatim plants.ts) --------------------------
      const rp = rng(cellSeed);
      const pjx = gx + (rp() - 0.5) * step; // == jx, same seed
      const pjz = gz + (rp() - 0.5) * step;
      if (Math.hypot(pjx, pjz) < 13) continue;
      const py = terrainHeight(pjx, pjz);
      if (py < reliefHeight(1.6)) continue;

      const rollP = rp();
      const pSlope = rollP < 0.45 ? slope : 0;

      // Tree slots are owned by the forest; plants used a slightly NARROWER
      // skip threshold (0.05 vs 0.06), so a sliver of cells grew both a trunk
      // and a bush. Reproduced as-is: the scatter must stay byte-identical.
      if (rollP < (patch > 0.55 ? 0.55 : 0.05) && pSlope < reliefSlope(0.45)) continue;

      if (rollP < 0.62 && pSlope < reliefSlope(0.6)) {
        const s = 0.7 + rp() * 0.8;
        bushes.push({
          x: pjx, y: py, z: pjz,
          yaw: rp() * Math.PI * 2,
          sx: s * 1.2, sy: s * 0.8, sz: s * 1.2,
          hsl: [0.24 + rp() * 0.08, 0.5, 0.24 + rp() * 0.12],
        });
        continue;
      }

      if (rollP < 0.74) {
        const s = 0.5 + rp() * 1.3;
        rocks.push({
          x: pjx, y: py, z: pjz,
          yaw: rp() * Math.PI * 2,
          sx: s, sy: s * (0.6 + rp() * 0.7), sz: s,
          hsl: [0.08, 0.05 + rp() * 0.08, 0.3 + rp() * 0.2],
        });
        continue;
      }

      // Flowers: small, bright, always flat ground.
      if (pSlope < reliefSlope(0.3)) {
        const s = 0.6 + rp() * 0.9;
        flowers.push({
          x: pjx, y: py, z: pjz,
          yaw: rp() * Math.PI * 2,
          sx: s, sy: s, sz: s,
          hsl: [rp(), 0.7, 0.62],
        });
      }
    }
  }

  cached = { trees, bushes, rocks, flowers };
  return cached;
}
