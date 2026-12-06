/**
 * Bake the default world's minimap backdrop.
 *
 * The island minimap is vector (a coastline polygon). The LAAS map is a baked
 * 4096 m heightfield with a baked water layer, so its minimap is a top-down
 * raster of exactly those two buffers — no GPU readback, no hand-drawn art, and
 * it can never drift out of sync with the terrain the player walks on.
 *
 *   node tools/bake-minimap.mjs
 *
 * Output: public/terrain/laas-minimap.png (1024², ~cell = 4 m).
 * Layout is fixed by the client: PNG row 0 is z = −MAP_HALF and column 0 is
 * x = −MAP_HALF, so canvas `centre + z*scale` (north = −z = up) lines up
 * without a flip.
 *
 * Colour ramp (sRGB, tuned against the in-game screenshots):
 *   water   shallow #4b8aa0 → deep #10303f at 12 m
 *   shore   #b9a97e sand up to 0.8 m above the waterline
 *   grass   #55603c → #6d7648, steeper slopes turn to rock #7c7a72
 *   peaks   #8e8c84 above 80 m, snow-free (the map has no snow)
 * Plus a NW hillshade so ridges read as relief instead of flat blobs.
 */
import { readFileSync, statSync } from 'node:fs';
import sharp from 'sharp';

const SRC = 'public/terrain/laas-heightmap.bin';
const OUT = 'public/terrain/laas-minimap.png';
/** Pixels per side; 4 m per pixel, i.e. the 2048 heightfield is halved. */
const SIZE = 1024;
/** P297: the playable square is ±PLAY_HALF (1940); the raster covers it plus a
 *  small sea rim so the shoreline at the rim is not clipped exactly on the edge. */
const MAP_HALF = 2048;

const buf = readFileSync(SRC);
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const res = dv.getUint32(12, true);
const simRes = dv.getUint32(16, true);
const worldSize = dv.getFloat32(20, true);
const flags = dv.getUint32(28, true);
const H = new Float32Array(buf.buffer.slice(buf.byteOffset + 40, buf.byteOffset + 40 + res * res * 4));
const W = (flags & 2)
  ? new Float32Array(buf.buffer.slice(buf.byteOffset + 40 + res * res * 4, buf.byteOffset + 40 + res * res * 4 + simRes * simRes * 4))
  : null;

const sample = (arr, n, x, z) => {
  const gx = Math.min(Math.max((x / worldSize + 0.5) * n - 0.5, 0), n - 1.001);
  const gz = Math.min(Math.max((z / worldSize + 0.5) * n - 0.5, 0), n - 1.001);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fz = gz - z0;
  const i = z0 * n + x0;
  const a = arr[i];
  const b = arr[i + 1];
  const c = arr[i + n];
  const d = arr[i + n + 1];
  return a * (1 - fx) * (1 - fz) + b * fx * (1 - fz) + c * (1 - fx) * fz + d * fx * fz;
};
const hAt = (x, z) => sample(H, res, x, z);
const wAt = (x, z) => (W ? sample(W, simRes, x, z) : 0);

const mix = (c0, c1, t) => [
  c0[0] + (c1[0] - c0[0]) * t,
  c0[1] + (c1[1] - c0[1]) * t,
  c0[2] + (c1[2] - c0[2]) * t,
];

const WATER_SHALLOW = [75, 138, 160];
const WATER_DEEP = [16, 48, 63];
const SAND = [185, 169, 126];
const GRASS_A = [85, 96, 60];
const GRASS_B = [109, 118, 72];
const ROCK = [124, 122, 114];
const PEAK = [142, 140, 132];

const px = Buffer.alloc(SIZE * SIZE * 3);
const step = (2 * MAP_HALF) / SIZE;
// NW sun, 35 deg above the horizon
const LX = -0.5;
const LZ = -0.5;
const LY = 0.7071;

for (let j = 0; j < SIZE; j++) {
  const z = -MAP_HALF + (j + 0.5) * step;
  for (let i = 0; i < SIZE; i++) {
    const x = -MAP_HALF + (i + 0.5) * step;
    const h = hAt(x, z);
    const w = wAt(x, z);
    const depth = w - h;

    let col;
    if (depth > 0) {
      col = mix(WATER_SHALLOW, WATER_DEEP, Math.min(1, depth / 12));
    } else {
      const above = -depth;
      // slope from the heightfield itself (2 m central difference)
      const e = 2;
      const gx = (hAt(x + e, z) - hAt(x - e, z)) / (2 * e);
      const gz = (hAt(x, z + e) - hAt(x, z - e)) / (2 * e);
      const grad = Math.hypot(gx, gz);
      // steepness 0..1 (atan-free, matches the "1 - 1/(1+g)" feel of the game)
      const steep = grad / (1 + grad);
      // grass varies with a cheap deterministic texture so it is not a flat fill
      const n = (Math.sin(x * 0.031) * Math.cos(z * 0.027) + 1) * 0.5;
      col = mix(GRASS_A, GRASS_B, n * 0.7 + Math.min(1, above / 26) * 0.3);
      // sand band along the waterline
      col = mix(SAND, col, Math.min(1, above / 0.8));
      // rock on steep faces and on the high ridges
      col = mix(col, ROCK, Math.min(1, Math.max(0, (steep - 0.34) / 0.22)));
      col = mix(col, PEAK, Math.min(1, Math.max(0, (above - 140) / 80)));
      // hillshade: normal from the same gradient
      const nx = -gx;
      const nz = -gz;
      const len = Math.hypot(nx, 1, nz);
      const shade = Math.max(0.52, Math.min(1.22, (nx * LX + LY + nz * LZ) / len * 1.35));
      col = [col[0] * shade, col[1] * shade, col[2] * shade];
    }

    // water gets a faint rim highlight so the shoreline reads at 4 m/px
    const o = (j * SIZE + i) * 3;
    px[o] = Math.max(0, Math.min(255, Math.round(col[0])));
    px[o + 1] = Math.max(0, Math.min(255, Math.round(col[1])));
    px[o + 2] = Math.max(0, Math.min(255, Math.round(col[2])));
  }
}

await sharp(px, { raw: { width: SIZE, height: SIZE, channels: 3 } })
  .png({ compressionLevel: 9, palette: true, colours: 200, dither: 0 })
  .toFile(OUT);
const { size } = statSync(OUT);
console.log(`wrote ${OUT} ${SIZE}x${SIZE} (${(size / 1024).toFixed(0)} KB) mapHalf=${MAP_HALF}`);
