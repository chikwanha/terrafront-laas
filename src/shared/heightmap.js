/**
 * Shared baked heightfield — the ONLY ground truth in the derivative.
 *
 * The LAAS renderer generates its terrain on the GPU (seeded synthesis +
 * hundreds of erosion iterations), so a GPU-less authoritative server cannot
 * recompute it. Instead the browser bakes hf.cpuHeights / hf.cpuWaterY into a
 * binary file (see tools/bake_heightmap.mjs) that both sides load:
 *
 *   magic 8B 'LAASHM01', version u32, res u32, simRes u32,
 *   worldSize f32, seed u32, flags u32, reserved u32   (40 byte header)
 *   heights: res*res f32, row-major, index = z*res + x
 *   water:   simRes*simRes f32 (only when flags bit1 set)
 *
 * World mapping matches Heightfield.heightAtCpu exactly: world origin is the
 * grid centre, UV = world / worldSize + 0.5, grid = UV*res - 0.5, bilinear.
 *
 * Install once at boot before any terrainHeight() call:
 *   installHeightmap(arrayBuffer)   // Node: fs.readFileSync(...).buffer slice
 *                                   // Browser: await fetch(url).then(r => r.arrayBuffer())
 */
const MAGIC = 'LAASHM01';
const HEADER_BYTES = 40;

let state = null;
let warned = false;

/** Install a baked heightmap buffer. Idempotent; throws on bad header. */
export function installHeightmap(buffer) {
  const ab = buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  if (ab.byteLength < HEADER_BYTES) throw new Error('heightmap: buffer too short');
  const dv = new DataView(ab);
  for (let i = 0; i < MAGIC.length; i++) {
    if (dv.getUint8(i) !== MAGIC.charCodeAt(i)) throw new Error('heightmap: bad magic');
  }
  const version = dv.getUint32(8, true);
  if (version !== 1) throw new Error(`heightmap: unsupported version ${version}`);
  const res = dv.getUint32(12, true);
  const simRes = dv.getUint32(16, true);
  const worldSize = dv.getFloat32(20, true);
  const seed = dv.getUint32(24, true);
  const flags = dv.getUint32(28, true);
  const hBytes = res * res * 4;
  const wBytes = simRes * simRes * 4;
  const need = HEADER_BYTES + hBytes + ((flags & 2) ? wBytes : 0);
  if (ab.byteLength !== need) {
    throw new Error(`heightmap: size mismatch ${ab.byteLength} !== ${need}`);
  }
  const heights = new Float32Array(ab, HEADER_BYTES, res * res);
  const water = (flags & 2) ? new Float32Array(ab, HEADER_BYTES + hBytes, simRes * simRes) : null;
  state = { res, simRes, worldSize, seed, heights, water };
  return { res, simRes, worldSize, seed };
}

/** True once installHeightmap() succeeded. */
export function heightmapReady() {
  return state !== null;
}

/** Raw metadata (throws if not installed). */
export function heightmapInfo() {
  if (!state) throw new Error('heightmap: not installed');
  return { res: state.res, simRes: state.simRes, worldSize: state.worldSize, seed: state.seed };
}

/**
 * The installed grids themselves (read-only — do not mutate).
 *
 * Needed by `Heightfield.fromBaked()`: the island world uploads these arrays to
 * the GPU verbatim instead of synthesising terrain, so the GPU field and this
 * CPU field are the same numbers rather than two independent heightfields.
 * Returns null before install.
 */
export function heightmapData() {
  if (!state) return null;
  return {
    heights: state.heights,
    water: state.water,
    res: state.res,
    simRes: state.simRes,
    worldSize: state.worldSize,
    seed: state.seed,
  };
}

function sample(buf, res, worldSize, x, z) {
  const gx = Math.min(Math.max((x / worldSize + 0.5) * res - 0.5, 0), res - 1.001);
  const gz = Math.min(Math.max((z / worldSize + 0.5) * res - 0.5, 0), res - 1.001);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fz = gz - z0;
  const i = (xx, zz) => buf[Math.min(zz, res - 1) * res + Math.min(xx, res - 1)] ?? 0;
  const a = i(x0, z0) * (1 - fx) + i(x0 + 1, z0) * fx;
  const b = i(x0, z0 + 1) * (1 - fx) + i(x0 + 1, z0 + 1) * fx;
  return a * (1 - fz) + b * fz;
}

function ensure() {
  if (!state) {
    if (!warned) {
      warned = true;
      // eslint-disable-next-line no-console
      console.warn('heightmap: queried before install — returning 0. Call installHeightmap() at boot.');
    }
    return false;
  }
  return true;
}

/** Ground height in metres at world (x,z). */
export function heightAt(x, z) {
  if (!ensure()) return 0;
  return sample(state.heights, state.res, state.worldSize, x, z);
}

/** Water surface height in metres at world (x,z). Dry cells encode bed-2. */
export function waterAt(x, z) {
  if (!ensure() || !state.water) return -Infinity;
  return sample(state.water, state.simRes, state.worldSize, x, z);
}

/** True where the baked water buffer is above the ground (river/lake). */
export function isWet(x, z, eps = 0.02) {
  return waterAt(x, z) > heightAt(x, z) + eps;
}
