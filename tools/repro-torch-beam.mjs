// Offline numeric reproduction of the screen-space torch shaft.
// Two variants, same camera/beam, so before/after is a like-for-like compare:
//   old = P343-P345 (complement chord + axial-slab walk + per-tap falloff)
//   new = P346      (terrafront P181/P186/P188/P190/P203 verbatim)
//
// usage: node tools/repro-torch-beam.mjs [old|new] [offAxisDeg]

const W = 160, H = 90;

const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = V.len(a) || 1; return V.mul(a, 1 / l); },
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
};

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

const DECAY = 1.6, DECAY_REF = 4.0, G = 0.62, STEPS = 8;
const DESIGN_TAN = Math.tan((14.9 * Math.PI) / 180);
const TAN_HALF = DESIGN_TAN;
const RIM_ANGLE = 0.031, AXIS_BAND = 0.0203, AXIS_FAR = 0.3256, SELF_BODY = 0.6;
const TAP_SOFT = 0.35;

const variant = process.argv[2] ?? 'new';
const offAxis = Number(process.argv[3] ?? 90);

// ---- scene: flat ground at y = 0 ------------------------------------------
const FOVY = (60 * Math.PI) / 180;
const CAM = [0, 2.35, 0];
// Beam apex on the chest, 3.3 m in front of the camera along -Z.
const APEX = [0.10, 1.42, -3.30];
const LEN = 45;
// Beam axis: yawed `offAxis` degrees away from the view direction, horizontal.
const yaw = (offAxis * Math.PI) / 180;
const AXIS = V.norm([Math.sin(yaw), 0, -Math.cos(yaw)]);
const FWD = [0, 0, -1];
const RIGHT = [1, 0, 0];
const UP = [0, 1, 0];

const rayDir = (px, py) => {
  const ndcX = ((px + 0.5) / W) * 2 - 1;
  const ndcY = 1 - ((py + 0.5) / H) * 2;
  const ty = Math.tan(FOVY / 2);
  const tx = ty * (W / H);
  return V.norm(V.add(FWD, V.add(V.mul(RIGHT, ndcX * tx), V.mul(UP, ndcY * ty))));
};
const sceneDist = (rd) => {
  if (rd[1] < -1e-6) { const t = -CAM[1] / rd[1]; if (t > 0) return t; }
  return 1e5;
};

const evaluate = (px, py) => {
  const rd = rayDir(px, py);
  const tan = TAN_HALF, tan2 = tan * tan, len = LEN, dRef = DECAY_REF;
  const sd = sceneDist(rd);

  const co = V.sub(CAM, APEX);
  const dv = V.dot(rd, AXIS);
  const cv = V.dot(co, AXIS);
  const dPerp2 = Math.max(V.dot(rd, rd) - dv * dv, 0);
  const cPerp2 = Math.max(V.dot(co, co) - cv * cv, 0);
  const cd = V.dot(co, rd) - cv * dv;

  const A = dPerp2 - tan2 * dv * dv;
  const B = cd - tan2 * cv * dv;
  const C = cPerp2 - tan2 * cv * cv;
  const disc = B * B - A * C;
  const sq = Math.sqrt(Math.max(disc, 0));
  const den = Math.abs(A) < 1e-4 ? 1e-4 : A;
  const r0 = (-B - sq) / den, r1 = (-B + sq) / den;

  const dvS = Math.abs(dv) < 1e-5 ? 1e-5 : dv;
  const perpAxis = Math.abs(dv) < 1e-5;
  const slabIn = cv >= 0 && cv <= len;
  const s0 = -cv / dvS, s1 = (len - cv) / dvS;
  const lo = perpAxis ? (slabIn ? -1e5 : 1e5) : Math.min(s0, s1);
  const hi = perpAxis ? (slabIn ? 1e5 : -1e5) : Math.max(s0, s1);

  let chordV, tLo, tHi;
  if (variant === 'old') {
    const tA = Math.max(lo, 0);
    const tB = Math.min(hi, sd + 1.2);
    const slabLen = Math.max(tB - tA, 0);
    const oLo = Math.min(Math.max(Math.min(r0, r1), tA), tB);
    const oHi = Math.min(Math.max(Math.max(r0, r1), tA), tB);
    const overlap = Math.max(oHi - oLo, 0);
    chordV = A > 0 ? overlap : slabLen - overlap;
    tLo = tA; tHi = tB;
  } else {
    tLo = Math.max(Math.max(Math.min(r0, r1), lo), 0);
    tHi = Math.min(Math.min(Math.max(r0, r1), hi), sd);
    const chord = Math.max(tHi - tLo, 0);
    chordV = (A > 1e-4 && disc > 0) ? chord : 0;
  }

  // eyeOut
  let camWall;
  if (variant === 'old') {
    const insideAxial = cv > 0 && cv < len;
    camWall = insideAxial ? Math.sqrt(cPerp2) - tan * cv : Math.max(V.len(co), 0.001);
  } else {
    const insideAxial = cv > 0 && cv < len;
    const wallIn = Math.sqrt(cPerp2) - tan * clamp(cv, 0, len);
    camWall = insideAxial ? wallIn : (cv <= 0 ? V.len(co) : Math.sqrt(Math.max(cPerp2 + (cv - len) ** 2, 0)));
  }
  const eyeOut = smoothstep(-0.30, 0.70, camWall);

  let vis = 0;
  const taps = [];
  if (chordV > 0.02) {
    const seg = (tHi - tLo) / STEPS;
    let occl = 1;
    for (let i = 0; i < STEPS; i++) {
      const t = tLo + seg * (i + 0.5);
      const p = V.add(CAM, V.mul(rd, t));
      const w = Math.max(seg * 0.6, TAP_SOFT);
      const clear = 1 - smoothstep(-w, w, t - sd);
      const pRel = V.sub(p, APEX);
      const along = V.dot(pRel, AXIS);
      let v;
      if (variant === 'old') {
        const selfMask = 1 - smoothstep(0.9, 1.8, V.len(pRel));
        v = Math.max(clear, selfMask);
      } else {
        v = along < SELF_BODY ? 1 : clear;
      }
      const radial = Math.sqrt(Math.max(V.dot(pRel, pRel) - along * along, 0));
      const coneR = Math.max(tan * along, 0.02);
      const ratio = clamp(radial / coneR, 0, 1);
      const core = 1 - smoothstep(0.15, 1, ratio);
      let weight;
      if (variant === 'old') {
        const sTap = clamp(along, 0, len);
        const invD = Math.pow(dRef / Math.max(sTap, 0.25), DECAY);
        const cutT = clamp(1 - (sTap / len) ** 4, 0, 1);
        weight = core * invD * cutT * cutT;
      } else {
        weight = core;
      }
      vis += seg * occl * v * weight;
      occl *= v;
      taps.push({ t: +t.toFixed(1), along: +along.toFixed(1), core: +core.toFixed(2), v: +v.toFixed(2) });
    }
  }
  const visible = Math.min(vis, chordV);

  const g2 = G * G;
  const phase = Math.min(((g2 + 1) / (g2 + 1 + dv * 2 * G)) ** 1.5, 4);
  const angNorm = DESIGN_TAN / tan;
  let drop = 1, rim = 1, axisBlend = 1;
  if (variant === 'old') {
    // per-tap falloff already applied
  } else {
    const sMid = clamp(cv + (tLo + visible * 0.5) * dv, 0, len);
    drop = (dRef / Math.max(sMid, 0.25)) ** DECAY * clamp(1 - (sMid / len) ** 4, 0, 1) ** 2;
    rim = smoothstep(0, tan * 2 * RIM_ANGLE, A);
    const delta = Math.acos(clamp(dv, -1, 1));
    axisBlend = smoothstep(Math.atan(tan) + AXIS_BAND, Math.atan(tan) + AXIS_FAR, delta);
  }

  const out = visible * phase * eyeOut * angNorm * drop * rim * axisBlend;
  return { out, visible, chordV, vis, A, eyeOut, taps };
};

// ---- run -------------------------------------------------------------------
const grid = [];
let peak = 0;
for (let y = 0; y < H; y++) {
  const row = [];
  for (let x = 0; x < W; x++) { const r = evaluate(x, y); row.push(r); if (r.out > peak) peak = r.out; }
  grid.push(row);
}

const RAMP = ' .:-=+*#%@';
const art = (pick) => {
  const lines = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += RAMP[clamp(Math.round(Math.pow(clamp(pick(grid[y][x]), 0, 1), 0.45) * 9), 0, 9)];
    lines.push(s);
  }
  return lines.join('\n');
};

// 沿水平方向数「峰」：柱子被点亮的地方每段是一根竖条，一叠圆片 = 多根竖条
const rowPeaks = (yy) => {
  const row = grid[yy];
  const lit = row.map((r) => r.out / (peak || 1));
  const peaks = [];
  for (let x = 2; x < W - 2; x++) {
    if (lit[x] < 0.12) continue;
    if (lit[x] >= lit[x - 1] && lit[x] > lit[x + 1]) {
      if (!peaks.length || x - peaks[peaks.length - 1] > 2) peaks.push(x);
    }
  }
  return peaks;
};

// 确定性「横带分」：只数光柱**内部**的边缘 —— 两侧都亮着却出现大落差。
// 外轮廓的明暗交界不算（那是正常的羽化）。一叠圆片 = 内部一堆横带边界；
// 连续光柱 = 内部几乎为零。离线复现每次跑的数完全一样，不像实机探针会被
// 出生点和帧噪声带偏，所以这是 P346 的 before/after 硬指标。
let interior = 0;
let worst = 0;
for (let y = 0; y < H; y++) {
  for (let x = 1; x < W; x++) {
    const a = grid[y][x - 1].out / (peak || 1);
    const b = grid[y][x].out / (peak || 1);
    if (Math.min(a, b) < 0.12) continue;      // 外轮廓跳过
    const d = Math.abs(b - a);
    if (d > 0.04) interior++;
    if (d > worst) worst = d;
  }
}

console.log(`variant=${variant} offAxis=${offAxis}deg  peak=${peak.toExponential(3)}  interiorEdges=${interior}  worstInterior=${(worst * 100).toFixed(1)}%`);
console.log(art((r) => r.out / (peak || 1)));
console.log('\n水平扫描线上的峰（一叠圆片 => 多个峰；连续光柱 => 1 个）:');
for (const yy of [30, 38, 45, 52, 60]) {
  const p = rowPeaks(yy);
  console.log(`  y=${String(yy).padStart(2)}  n=${p.length}  x=${p.join(',')}`);
}
