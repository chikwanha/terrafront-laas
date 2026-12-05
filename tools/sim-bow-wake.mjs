/**
 * Offline twin of the FootRipple compute kernel — bow-wave geometry without a
 * browser.
 *
 *   node tools/sim-bow-wake.mjs
 *
 * Why: the wave equation in FootRipple.ts is a handful of lines of arithmetic,
 * but the only way to see what it produces was to build, launch a headed
 * browser, walk a corridor and squint at a contact sheet. A V-shaped wake is a
 * geometry question — "does the cone exist and at what angle" — so it is
 * cheaper and far more conclusive to run the SAME update on the CPU, dump the
 * height/foam fields as PNGs, and measure the arm angle directly.
 *
 * Everything here mirrors src/render/FootRipple.ts + the stamp calls in
 * src/game/TerrafrontGame.ts. If you change a constant there, change it here
 * (the constants are imported where the module can be imported without a GPU,
 * otherwise duplicated and marked).
 *
 * Output: .shots/sim-bow-<tag>-{h,foam}.png and a printed arm-angle estimate.
 * Env: SPEED (m/s, default 1.45), DEPTH (m, default 0.3), C (wave speed m/s,
 *      default 0.55), HALF (damping half-life s, default 2.0), SECONDS.
 */
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';

const PATCH = 32;
const RES = 256;
const CELL = PATCH / RES;
const DT = 1 / 60;
const SPEED = Number(process.env.SPEED ?? 1.45);
const DEPTH = Number(process.env.DEPTH ?? 0.3);
const C = Number(process.env.C ?? 0.55);
const HALF = Number(process.env.HALF ?? 2.0);
const SECONDS = Number(process.env.SECONDS ?? 6);
const BOW = Number(process.env.BOW ?? 1); // 0 disables the pile-up stamp
/** scale on the body depression (negative = pushes water down) */
const BODY = Number(process.env.BODY ?? 0.35);
/** scale on the bow pile-up */
const PILE = Number(process.env.PILE ?? 4);
/** how far ahead of the body centre the pile sits, in body radii */
const BOWOFF = Number(process.env.BOWOFF ?? 0.85);
/** pile radius, in body radii */
const PILER = Number(process.env.PILER ?? 0.75);
/** foam energy the pile deposits (0..1 scale) */
const PILEFOAM = Number(process.env.PILEFOAM ?? 0.3);
/** scale on the body stamp's foam energy */
const FOAMK = Number(process.env.FOAMK ?? 0.35);
/** 1 = include the per-footfall stamps (they are strong and can bury the arms) */
const FOOTFALL = Number(process.env.FOOTFALL ?? 1);
/** seconds between footfalls at this speed */
const STRIDE = Number(process.env.STRIDE ?? 0.5);
/** scale on the footfall depression */
const FOOTK = Number(process.env.FOOTK ?? 0.6);
const TAG = process.env.TAG ?? 'default';

const K = 2 * (C * DT / CELL) ** 2;
const VISC = 0.5 ** (DT / HALF);
const FOAM_PERSIST = 0.995;
const FOAM_FLOOR = 0.0008;
const FOAM_BREAK = 0.06;
const FOAM_CREST_H = 0.035;
const FOAM_CREST_RATE = 0.012;
const FOAM_MAX = 1.25;

const N = RES * RES;
let h = new Float32Array(N);
let v = new Float32Array(N);
let f = new Float32Array(N);
let h2 = new Float32Array(N);
let v2 = new Float32Array(N);
let f2 = new Float32Array(N);

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** capsule stamp, identical profile to the kernel */
function stamp(ax, az, bx, bz, radius, strength, foam) {
  const bax = bx - ax;
  const baz = bz - az;
  const bb = Math.max(1e-6, bax * bax + baz * baz);
  const r = Math.ceil(radius / CELL) + 1;
  for (let y = 0; y < RES; y++) {
    for (let x = 0; x < RES; x++) {
      const wx = (x / RES - 0.5) * PATCH;
      const wz = (y / RES - 0.5) * PATCH;
      const pax = wx - ax;
      const paz = wz - az;
      const t = Math.min(1, Math.max(0, (pax * bax + paz * baz) / bb));
      const d = Math.hypot(pax - bax * t, paz - baz * t);
      if (d >= radius) continue;
      const prof = 0.5 + 0.5 * Math.cos(Math.PI * (d / radius));
      const i = y * RES + x;
      h[i] += prof * strength;
      f[i] += prof * foam;
    }
  }
}

function step() {
  for (let y = 0; y < RES; y++) {
    const yn = (y + 1) % RES;
    const ys = (y + RES - 1) % RES;
    for (let x = 0; x < RES; x++) {
      const xe = (x + 1) % RES;
      const xw = (x + RES - 1) % RES;
      const i = y * RES + x;
      const hE = h[y * RES + xe];
      const hW = h[y * RES + xw];
      const hN = h[yn * RES + x];
      const hS = h[ys * RES + x];
      const avg = (hE + hW + hN + hS) * 0.25;
      let vv = v[i] + (avg - h[i]) * K * 2;
      vv *= VISC;
      let hh = h[i] + vv;
      let ff = f[i];
      const steep = Math.hypot(hE - hW, hN - hS) * 0.5;
      const breaking =
        smoothstep(FOAM_BREAK, FOAM_BREAK * 3, steep) *
        smoothstep(FOAM_CREST_H, FOAM_CREST_H * 2.5, hh);
      ff += breaking * FOAM_CREST_RATE;
      ff *= FOAM_PERSIST;
      ff = Math.min(FOAM_MAX, Math.max(0, ff - FOAM_FLOOR));
      const ex = Math.abs(x / RES - 0.5) * 2;
      const ey = Math.abs(y / RES - 0.5) * 2;
      const e2 = Math.max(ex * ex, ey * ey);
      const damp = 1 - e2 * e2 * 0.08;
      h2[i] = hh * damp;
      v2[i] = vv;
      f2[i] = ff * damp;
    }
  }
  [h, h2] = [h2, h];
  [v, v2] = [v2, v];
  [f, f2] = [f2, f];
}

async function dump(name, field, gain, bias = 0) {
  const buf = Buffer.alloc(RES * RES * 3);
  for (let i = 0; i < N; i++) {
    const g = Math.min(255, Math.max(0, (field[i] * gain + bias) * 255));
    buf[i * 3] = g;
    buf[i * 3 + 1] = g;
    buf[i * 3 + 2] = g;
  }
  mkdirSync('.shots', { recursive: true });
  await sharp(buf, { raw: { width: RES, height: RES, channels: 3 } })
    .resize(768, 768, { kernel: 'nearest' })
    .png()
    .toFile(`.shots/sim-bow-${TAG}-${name}.png`);
}

// ---- drive: a body walking +X through the middle of the patch --------------
// Same numbers as TerrafrontGame.ts (spd = min(1, speed/2.2), sub = min(1, depth/0.5)).
const spd = Math.min(1, SPEED / 2.2);
const sub = Math.min(1, DEPTH / 0.5);
const radius = 0.34 + sub * 0.16;
const startX = -10;
const steps = Math.round(SECONDS / DT);
let px = startX;
let pz = 0;
let maxH = 0;
let minH = 0;
for (let s = 0; s < steps; s++) {
  const moved = SPEED * DT;
  const nx = px + moved;
  const perMetre = moved / (2 * radius);
  stamp(px, pz, nx, pz, radius, -BODY * (0.09 + 0.11 * spd) * (0.3 + 0.7 * sub) * perMetre, FOAMK * (0.8 + 0.7 * spd) * sub * perMetre);
  if (BOW) {
    const bx = nx + radius * BOWOFF;
    stamp(bx, pz, bx, pz, radius * PILER, PILE * (0.07 + 0.1 * spd) * (0.3 + 0.7 * sub) * perMetre, PILEFOAM * sub * perMetre);
  }
  // per-footfall stamp, same numbers as the footHalf block in TerrafrontGame.ts
  if (FOOTFALL && s % Math.max(1, Math.round(STRIDE / DT)) === 0) {
    const gain = Math.min(1, SPEED / 2.2);
    const side = (s / Math.max(1, Math.round(STRIDE / DT))) % 2 === 0 ? 1 : -1;
    stamp(nx, pz + side * 0.12, nx, pz + side * 0.12, 0.42 + gain * 0.22,
      -FOOTK * (0.11 + 0.12 * gain) * (0.5 + 0.5 * sub), (0.6 + 0.5 * gain) * (0.5 + 0.5 * sub));
  }
  step();
  px = nx;
  for (let i = 0; i < N; i++) {
    if (h[i] > maxH) maxH = h[i];
    if (h[i] < minH) minH = h[i];
  }
  if (s === Math.round(steps * 0.5) || s === steps - 1) {
    await dump(`h-${s}`, h, 1 / 0.08, 0.5);
    await dump(`foam-${s}`, f, 1 / 0.9, 0);
    // what WaterMaterial actually paints as wake froth: the raised part of the
    // wave, `wade0.x.max(0).mul(11).clamp(0, 0.68)`
    const crest = new Float32Array(N);
    for (let i = 0; i < N; i++) crest[i] = Math.min(0.68, Math.max(0, h[i]) * 11) / 0.68;
    await dump(`crest-${s}`, crest, 1, 0);
    // ...and the whole wake foam the material composites: coverage from the
    // energy channel (thresholded against lace noise) plus the crest term.
    // The noise here is a stand-in — only the SHAPE matters, not the pattern.
    const mat = new Float32Array(N);
    for (let y = 0; y < RES; y++) {
      for (let x = 0; x < RES; x++) {
        const i = y * RES + x;
        const nz = 0.5 + 0.12 * (Math.sin(x * 0.9 + y * 0.7) * Math.sin(x * 0.31 - y * 0.53));
        const lace = 0.5 + 0.25 * Math.sin(x * 1.7 - y * 1.3);
        const e = f[i];
        const th = 0.72 - Math.min(0.9, e) * 0.32;
        const cover = smoothstep(th, th + 0.05, nz) * smoothstep(0.02, 0.12, e);
        const cr = Math.min(0.68, Math.max(0, h[i]) * 11) * (0.35 + lace * 0.65);
        mat[i] = Math.min(0.92, cover * 0.8 + cr);
      }
    }
    await dump(`mat-${s}`, mat, 1, 0);
  }
}

// ---- measure the arm angle ---------------------------------------------------
// Walk back from the body along -X; at each distance d find the lateral offset
// of the strongest |h| ridge outside the centreline. The arm angle is
// atan(offset / d). A ring field gives an offset that does NOT grow with d.
// `crest` is the strongest RAISED ridge at the same place — that is the part
// WaterMaterial turns into froth, and a wake whose arms are troughs shows
// nothing but dark dents.
const bodyX = px;
const bodyZ = pz;
const rows = [];
for (let d = 0.5; d <= 6; d += 0.5) {
  const gx = Math.round((bodyX - d) / CELL + RES / 2);
  if (gx < 2 || gx > RES - 3) continue;
  let best = 0;
  let bestOff = 0;
  let crest = -1;
  let crestOff = 0;
  for (let off = 0.3; off <= 3.5; off += CELL) {
    for (const sgn of [-1, 1]) {
      const gy = Math.round((bodyZ + sgn * off) / CELL + RES / 2);
      if (gy < 1 || gy > RES - 2) continue;
      const val = Math.abs(h[gy * RES + gx]);
      if (val > best) {
        best = val;
        bestOff = off;
      }
      if (h[gy * RES + gx] > crest) {
        crest = h[gy * RES + gx];
        crestOff = off;
      }
    }
  }
  rows.push({
    d,
    off: +bestOff.toFixed(2),
    amp: +(best * 1000).toFixed(1),
    deg: +((Math.atan(bestOff / d) * 180) / Math.PI).toFixed(1),
    crestMm: +(crest * 1000).toFixed(1),
    crestDeg: +((Math.atan(crestOff / d) * 180) / Math.PI).toFixed(1),
  });
}
console.log(JSON.stringify({ tag: TAG, C, HALF, K: +K.toFixed(5), VISC: +VISC.toFixed(5), SPEED, machDeg: +((Math.asin(Math.min(1, C / SPEED)) * 180) / Math.PI).toFixed(1), maxH: +maxH.toFixed(4), minH: +minH.toFixed(4), rows }, null, 1));
