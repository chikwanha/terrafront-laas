/**
 * Procedural star panorama: the night sky's only "asset", and it is code.
 *
 * The map is equirectangular in EQUATORIAL coordinates — u = RA/360,
 * v = (90 − dec)/180. That choice is what makes the field behave: the shader
 * turns a world view direction into RA/dec through the local sidereal time
 * (see `dayNight.siderealHours`), so the sky rotates once per sidereal day with
 * the celestial pole at the right altitude for the current latitude, and the
 * Milky Way keeps its real ~63° tilt to the celestial equator instead of being
 * a decorative haze glued to the camera.
 *
 * A baked texture rather than a per-pixel procedural field because stars are
 * point sources: hashing them in the shader gives either shimmering aliasing or
 * fat blobs that swim when the camera moves. A 1-texel gaussian core sampled
 * through a linear filter is a stable 2–4 px star at any resolution, and the
 * magnitude spread is baked in instead of recomputed.
 *
 * No external asset, fixed seed: the sky above the world is the same sky every
 * boot and for every `?seed=` (a world seed has no business moving the stars).
 */

import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// --- galactic frame (J2000) --------------------------------------------------
// The band is drawn where the real one is: a great circle whose pole sits at
// RA 192.86°, dec +27.13°, plus a bulge toward the galactic centre.
const GAL_RA = 192.85948 * DEG;
const GAL_DEC = 27.12825 * DEG;
const GAL_POLE: readonly [number, number, number] = [
  Math.cos(GAL_DEC) * Math.cos(GAL_RA),
  Math.cos(GAL_DEC) * Math.sin(GAL_RA),
  Math.sin(GAL_DEC),
];
const GC_RA = 266.405 * DEG;
const GC_DEC = -28.936 * DEG;
const GAL_CENTER: readonly [number, number, number] = [
  Math.cos(GC_DEC) * Math.cos(GC_RA),
  Math.cos(GC_DEC) * Math.sin(GC_RA),
  Math.sin(GC_DEC),
];

// 4096×2048: a star is ~1 texel = 0.088°, i.e. about one screen pixel at
// 70° FOV. At 2048 the whole field was magnified 2× and read as soft blobs.
export const STAR_PANO_W = 4096;
export const STAR_PANO_H = 2048;

interface StarLayer {
  /** how many stars this layer tries to place (before the band boost) */
  count: number;
  /** linear peak radiance range for this layer */
  lo: number;
  hi: number;
  /** narrower PSF for the faint layers keeps bright stars dominant */
  sigma: number;
  /** extra density along the galactic plane */
  bandBoost: number;
}

const LAYERS: readonly StarLayer[] = [
  // naked-eye anchors: few, bright, slightly larger PSF
  { count: 320, lo: 0.18, hi: 0.7, sigma: 0.9, bandBoost: 1.8 },
  // the body of the field
  { count: 3200, lo: 0.04, hi: 0.18, sigma: 0.75, bandBoost: 2.4 },
  // unresolved dust: dense, dim, only visible away from the moon. Kept sparse
  // and slightly brighter on purpose — thousands of sub-pixel dots resolve as
  // film grain, not as a sky.
  { count: 4200, lo: 0.018, hi: 0.055, sigma: 0.6, bandBoost: 3.0 },
];

/** Deterministic PRNG — a fixed sky, not a per-session dice roll. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, y: number, z: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const fx = smooth(x - xi);
  const fy = smooth(y - yi);
  const fz = smooth(z - zi);
  const c000 = hash3(xi, yi, zi);
  const c100 = hash3(xi + 1, yi, zi);
  const c010 = hash3(xi, yi + 1, zi);
  const c110 = hash3(xi + 1, yi + 1, zi);
  const c001 = hash3(xi, yi, zi + 1);
  const c101 = hash3(xi + 1, yi, zi + 1);
  const c011 = hash3(xi, yi + 1, zi + 1);
  const c111 = hash3(xi + 1, yi + 1, zi + 1);
  const x00 = c000 + (c100 - c000) * fx;
  const x10 = c010 + (c110 - c010) * fx;
  const x01 = c001 + (c101 - c001) * fx;
  const x11 = c011 + (c111 - c011) * fx;
  const y0 = x00 + (x10 - x00) * fy;
  const y1 = x01 + (x11 - x01) * fy;
  return y0 + (y1 - y0) * fz;
}

function fbm3(x: number, y: number, z: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x;
  let fy = y;
  let fz = z;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(fx, fy, fz) * amp;
    norm += amp;
    amp *= 0.5;
    fx *= 2.03;
    fy *= 2.03;
    fz *= 2.03;
  }
  return sum / norm;
}

function srgbEncode(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export interface StarPano {
  texture: DataTexture;
  /** stars actually drawn — a sanity number for the QA probes */
  starCount: number;
}

/**
 * Bicubic (Catmull–Rom) read of the coarse structure layer. Bilinear was
 * visibly blocky once magnified 4× — the Milky Way is a soft field, and its
 * artifacts read as "there is a grid in the sky".
 */
function sampleStruct(
  buf: Float32Array,
  sw: number,
  sh: number,
  u: number,
  v: number,
  out: [number, number, number],
): void {
  const fx = u * sw - 0.5;
  const fy = Math.min(sh - 1, Math.max(0, v * sh - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const wx = [catmull(tx + 1), catmull(tx), catmull(1 - tx), catmull(2 - tx)];
  const wy = [catmull(ty + 1), catmull(ty), catmull(1 - ty), catmull(2 - ty)];
  // accumulate in two passes so each texel is fetched once per row
  const row = [0, 0, 0];
  for (let c = 0; c < 3; c++) out[c] = 0;
  for (let j = 0; j < 4; j++) {
    const yy = Math.max(0, Math.min(sh - 1, y0 - 1 + j));
    row[0] = 0;
    row[1] = 0;
    row[2] = 0;
    for (let i = 0; i < 4; i++) {
      const xx = (((x0 - 1 + i) % sw) + sw) % sw;
      const w = wx[i] as number;
      const base = (yy * sw + xx) * 3;
      row[0] = (row[0] as number) + (buf[base] as number) * w;
      row[1] = (row[1] as number) + (buf[base + 1] as number) * w;
      row[2] = (row[2] as number) + (buf[base + 2] as number) * w;
    }
    const wyj = wy[j] as number;
    out[0] = (out[0] as number) + (row[0] as number) * wyj;
    out[1] = (out[1] as number) + (row[1] as number) * wyj;
    out[2] = (out[2] as number) + (row[2] as number) * wyj;
  }
}

/** Catmull–Rom kernel, support [-2, 2]. */
function catmull(x: number): number {
  const a = Math.abs(x);
  if (a < 1) return 1.5 * a * a * a - 2.5 * a * a + 1;
  if (a < 2) return -0.5 * a * a * a + 2.5 * a * a - 4 * a + 2;
  return 0;
}

/**
 * Bake the panorama. ~2M texels of structure upsampling plus ~15k star splats:
 * roughly 60–120 ms on a desktop CPU, so it is safe to do once at boot.
 */
export function bakeStarPano(w = STAR_PANO_W, h = STAR_PANO_H): StarPano {
  const rnd = mulberry32(0x5eed5c4f);

  // --- 1. low-frequency structure: Milky Way, dust lanes, nebulae ------------
  // Computed coarse (nothing in fBm has detail above 512×256 equirect), then
  // bilinearly upsampled; doing it at full res would cost ~1 s for no pixels.
  const sw = 1024;
  const sh = 512;
  const struct = new Float32Array(sw * sh * 3);
  for (let py = 0; py < sh; py++) {
    const dec = (90 - ((py + 0.5) / sh) * 180) * DEG;
    const cosDec = Math.cos(dec);
    const sinDec = Math.sin(dec);
    for (let px = 0; px < sw; px++) {
      const ra = ((px + 0.5) / sw) * TAU;
      const dx = cosDec * Math.cos(ra);
      const dy = cosDec * Math.sin(ra);
      const dz = sinDec;

      const g = dx * GAL_POLE[0] + dy * GAL_POLE[1] + dz * GAL_POLE[2];
      const band = Math.exp((-g * g) / (2 * 0.11 * 0.11));
      const spine = Math.exp((-g * g) / (2 * 0.05 * 0.05));
      const wide = Math.exp((-g * g) / (2 * 0.26 * 0.26));
      const clouds = fbm3(dx * 4.4 + 9.3, dy * 4.4 + 9.3, dz * 4.4 + 9.3, 4);
      const fine = fbm3(dx * 9.1 + 21.7, dy * 9.1 + 21.7, dz * 9.1 + 21.7, 3);
      const lane = fbm3(dx * 6.7 + 41.0, dy * 6.7 + 41.0, dz * 6.7 + 41.0, 3);
      const lanes = Math.max(0, Math.min(1, (lane - 0.40) / 0.22));
      const grain = fbm3(dx * 23.0 + 5.5, dy * 23.0 + 5.5, dz * 23.0 + 5.5, 3);
      const gal =
        (band * (0.22 + 1.05 * clouds) + spine * 0.55) *
          (0.66 + 0.55 * fine) *
          (0.70 + 0.60 * grain) *
          (1 - 0.9 * lanes) +
        wide * 0.012;

      const gc = Math.max(0, dx * GAL_CENTER[0] + dy * GAL_CENTER[1] + dz * GAL_CENTER[2]);
      const bulge = Math.pow(gc, 12) * band;
      const core = 0.55 + 0.45 * Math.min(1, bulge * 3);

      const neb = Math.max(0, Math.min(1, (fbm3(dx * 1.7 + 77, dy * 1.7 + 77, dz * 1.7 + 77, 3) - 0.55) / 0.3));
      const hue = fbm3(dx * 0.9 + 131, dy * 0.9 + 131, dz * 0.9 + 131, 2);

      // Near-neutral starlight: the bulge is warm, the outer band a touch cool.
      // Saturated blue was the first version's mistake — it read as fog, not sky.
      const tintR = 0.985 + 0.10 * core;
      const tintG = 0.965 + 0.03 * core;
      const tintB = 1.0 - 0.05 * core;

      const i = (py * sw + px) * 3;
      struct[i] = gal * 0.040 * tintR + neb * 0.008 * (1 - hue);
      struct[i + 1] = gal * 0.038 * tintG + neb * 0.006;
      struct[i + 2] = gal * 0.045 * tintB + neb * 0.007 * hue;
    }
  }

  // --- 2. assemble: structure + stars ---------------------------------------
  const acc = new Float32Array(w * h * 3);
  const sample: [number, number, number] = [0, 0, 0];
  for (let py = 0; py < h; py++) {
    const v = (py + 0.5) / h;
    for (let px = 0; px < w; px++) {
      const u = (px + 0.5) / w;
      sampleStruct(struct, sw, sh, u, v, sample);
      const i = (py * w + px) * 3;
      acc[i] = sample[0] as number;
      acc[i + 1] = sample[1] as number;
      acc[i + 2] = sample[2] as number;
    }
  }

  let starCount = 0;
  for (const layer of LAYERS) {
    for (let k = 0; k < layer.count; k++) {
      // uniform on the sphere → uniform in (RA, sin dec)
      const sinDec = 2 * rnd() - 1;
      const dec = Math.asin(Math.max(-1, Math.min(1, sinDec)));
      const ra = rnd() * TAU;
      const cosDec = Math.cos(dec);
      const dx = cosDec * Math.cos(ra);
      const dy = cosDec * Math.sin(ra);
      const dz = sinDec;

      // density: thin along the galactic plane (star formation lives there)
      const g = Math.abs(dx * GAL_POLE[0] + dy * GAL_POLE[1] + dz * GAL_POLE[2]);
      const band = Math.exp((-g * g) / (2 * 0.16 * 0.16));
      if (rnd() > Math.min(1, (0.55 + layer.bandBoost * band) / (0.55 + layer.bandBoost))) continue;

      // magnitude: a few bright, a long tail of faint
      const mag = Math.pow(rnd(), 2.4);
      const bright = layer.lo + (layer.hi - layer.lo) * mag;
      // colour: mostly white, cool and warm tails (B−V spread, not random RGB)
      const t = rnd();
      const cr = 0.78 + 0.22 * t;
      const cg = 0.86 + 0.04 * t;
      const cb = 1.0 - 0.26 * t;

      const fx = (ra / TAU) * w;
      const fy = (0.5 - dec / Math.PI) * h;
      const sigma = layer.sigma * (0.85 + 0.4 * mag);
      const inv = 1 / (2 * sigma * sigma);
      const R = 2;
      for (let dyi = -R; dyi <= R; dyi++) {
        const py = Math.round(fy) + dyi;
        if (py < 0 || py >= h) continue;
        for (let dxi = -R; dxi <= R; dxi++) {
          const px = (((Math.round(fx) + dxi) % w) + w) % w;
          const ddx = px - fx;
          // shortest wrap for the gaussian, so a star on the seam is round
          const wrapDx = ddx > w / 2 ? ddx - w : ddx < -w / 2 ? ddx + w : ddx;
          const ddy = py - fy;
          const wgt = Math.exp(-(wrapDx * wrapDx + ddy * ddy) * inv);
          if (wgt < 0.01) continue;
          const i = (py * w + px) * 3;
          acc[i] = (acc[i] as number) + bright * cr * wgt;
          acc[i + 1] = (acc[i + 1] as number) + bright * cg * wgt;
          acc[i + 2] = (acc[i + 2] as number) + bright * cb * wgt;
        }
      }
      starCount++;
    }
  }

  // --- 3. encode -------------------------------------------------------------
  const data = new Uint8Array(w * h * 4);
  for (let i = 0, n = w * h; i < n; i++) {
    data[i * 4] = Math.round(srgbEncode(acc[i * 3] as number) * 255);
    data[i * 4 + 1] = Math.round(srgbEncode(acc[i * 3 + 1] as number) * 255);
    data[i * 4 + 2] = Math.round(srgbEncode(acc[i * 3 + 2] as number) * 255);
    data[i * 4 + 3] = 255;
  }

  const texture = new DataTexture(data, w, h, RGBAFormat, UnsignedByteType);
  texture.name = 'starPano';
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;

  return { texture, starCount };
}
