/**
 * Procedural stones — a port of the painted-valley reference's
 * `dressing.js stoneGeometry` (P146): "a lumpy ball with a few flat faces
 * broken off it, lying on its widest side".
 *
 * Why shared: the CLIENT renders the displaced mesh, and the SERVER bakes the
 * collision hull from THE SAME shape function, so rounds stop where the stone
 * actually is without any wire traffic (the same contract as trunkTable.js).
 * Pure JS on purpose — the server must not import three.
 *
 * SHAPE. An icosphere's directions map through `shape()`:
 *   1. a noisy radius (low-frequency lumps + high-frequency grit) — verbatim
 *      from the reference, including the seed offsets;
 *   2. y squashed to 72% so the stone lies on its widest side;
 *   3. three random plane cuts — the "broken-off faces", points past each
 *      plane projected back onto it;
 *   4. the underside clamped flat-ish (−0.3) so it sits like a field stone.
 * Normals are analytic: slope sampled from two nearby tangent points, which
 * keeps the broken facets crisp without flat-shading.
 *
 * HULL. Collision planes from a fixed 32-direction set (12 dodecahedron + 20
 * icosahedron face normals), each plane at the max vertex support. That is a
 * conservative outer hull — a bullet stops here first, then `surfaceHit()`
 * marches it onto the REAL shape surface (same `shape()` function), so the
 * impact point, the decal and the visible mesh all agree even in concavities.
 */

const TAU = Math.PI * 2;
/** Circumradius the reference stone is normalised to (the old rock's radius,
 *  so walking spheres and broad-phase bounds keep their tuning). */
export const STONE_R = 0.9;
/** How deep the stone's underside is buried below the terrain (metres). The
 *  old dodecahedron bottom sat ~0.17 under ground at the same lift. */
export const STONE_BURY = 0.17;

export const STONE_VARIANT_COUNT = 3;
const STONE_SEEDS = [101, 202, 303];

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth value noise over space, 0 to 1 — verbatim from the reference. */
function noise3(x, y, z, seed) {
  const h = (i, j, k) => {
    let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 2147483647) ^ Math.imul(seed, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const s = (t) => t * t * (3 - 2 * t);
  const fx = s(x - ix);
  const fy = s(y - iy);
  const fz = s(z - iz);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(h(ix, iy, iz), h(ix + 1, iy, iz), fx), l(h(ix, iy + 1, iz), h(ix + 1, iy + 1, iz), fx), fy),
    l(l(h(ix, iy, iz + 1), h(ix + 1, iy, iz + 1), fx), l(h(ix, iy + 1, iz + 1), h(ix + 1, iy + 1, iz + 1), fx), fy),
    fz,
  );
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Unit icosphere subdivided `freq` times (shared verts + triangle list). */
function icosphere(freq) {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(norm3);
  let faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let f = 0; f < freq; f++) {
    const cache = new Map();
    const mid = (a, b) => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      let m = cache.get(key);
      if (m === undefined) {
        const va = verts[a];
        const vb = verts[b];
        m = verts.length;
        verts.push(norm3([(va[0] + vb[0]) / 2, (va[1] + vb[1]) / 2, (va[2] + vb[2]) / 2]));
        cache.set(key, m);
      }
      return m;
    };
    const next = [];
    for (const [a, b, c] of faces) {
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  return { verts, faces };
}

/** The 32 hull directions: the 12 dodecahedron face normals (the dual the old
 *  rock used) plus the 20 icosahedron face normals — a near-uniform sweep. */
const HULL_DIRS = (() => {
  const dirs = [];
  const PHI = (1 + Math.sqrt(5)) / 2;
  const a = 1 / Math.hypot(1, PHI);
  for (const s0 of [-1, 1]) for (const s1 of [-1, 1]) {
    dirs.push([0, s0 * PHI * a, s1 * a]);
    dirs.push([s0 * PHI * a, s1 * a, 0]);
    dirs.push([s1 * a, 0, s0 * PHI * a]);
  }
  for (const f of icosphere(0).faces) {
    const p = icosphere(0).verts;
    const [A, B, C] = [p[f[0]], p[f[1]], p[f[2]]];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const n = norm3([uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]);
    // outward: a unit sphere's face centroid must have dot ≥ 0 with its normal
    const cx = (A[0] + B[0] + C[0]) / 3;
    const cy = (A[1] + B[1] + C[1]) / 3;
    const cz = (A[2] + B[2] + C[2]) / 3;
    if (n[0] * cx + n[1] * cy + n[2] * cz < 0) n[0] = -n[0], n[1] = -n[1], n[2] = -n[2];
    dirs.push(n);
  }
  return dirs;
})();

/** Build one stone variant. `freq` = icosphere tessellation: 3 for the client
 *  mesh (642 verts, crisp lumps), 2 for a mobile mesh (same continuous shape,
 *  coarser grid — the hull planes always come from a freq-3 build, so they
 *  stay conservative for every mesh). */
export function buildStone(seed, freq = 3) {
  const random = mulberry(seed);
  // Three broken-off faces — directions and depths verbatim from the reference.
  const cuts = [];
  for (let i = 0; i < 3; i++) {
    const a = random() * TAU;
    const up = -0.2 + 1.1 * random();
    const ring = Math.sqrt(Math.max(0, 1 - up * up));
    cuts.push([Math.cos(a) * ring, up, Math.sin(a) * ring, 0.62 + 0.25 * random()]);
  }
  const shape = (x, y, z) => {
    const r = 0.78 + 0.34 * noise3(x * 1.4 + 9, y * 1.4, z * 1.4, seed) + 0.1 * noise3(x * 4.1, y * 4.1 + 3, z * 4.1, seed + 7);
    let px = x * r;
    let py = y * r * 0.72;
    let pz = z * r;
    for (const [nx, ny, nz, d] of cuts) {
      const over = px * nx + py * ny + pz * nz - d;
      if (over > 0) {
        px -= nx * over;
        py -= ny * over;
        pz -= nz * over;
      }
    }
    return [px, Math.max(py, -0.3), pz];
  };

  /** Analytic surface normal for a UNIT direction `v` (the same slope-by-two-
   *  tangent-samples recipe the vertex loop uses; uniform scale + y lift do
   *  not change the direction, so this works in scaled space as-is). */
  const normalAt = (v) => {
    const p = shape(v[0], v[1], v[2]);
    let t1 = [v[1], -v[0], 0];
    if (t1[0] * t1[0] + t1[1] * t1[1] < 1e-4) t1 = [1, 0, 0];
    t1 = norm3(t1);
    const t2 = norm3([
      v[1] * t1[2] - v[2] * t1[1],
      v[2] * t1[0] - v[0] * t1[2],
      v[0] * t1[1] - v[1] * t1[0],
    ]);
    const e = 0.045;
    const a = shape(...norm3([v[0] + t1[0] * e, v[1] + t1[1] * e, v[2] + t2[2] * e]));
    const b = shape(...norm3([v[0] + t2[0] * e, v[1] + t2[1] * e, v[2] + t2[2] * e]));
    const d1 = [a[0] - p[0], a[1] - p[1], a[2] - p[2]];
    const d2 = [b[0] - p[0], b[1] - p[1], b[2] - p[2]];
    let n = norm3([
      d1[1] * d2[2] - d1[2] * d2[1],
      d1[2] * d2[0] - d1[0] * d2[2],
      d1[0] * d2[1] - d1[1] * d2[0],
    ]);
    if (n[0] * v[0] + n[1] * v[1] + n[2] * v[2] < 0) n = [-n[0], -n[1], -n[2]];
    return n;
  };

  const { verts, faces } = icosphere(freq);
  const count = verts.length;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let maxR = 0;
  let minY = Infinity;
  for (let i = 0; i < count; i++) {
    const v = verts[i];
    const p = shape(v[0], v[1], v[2]);
    positions[i * 3] = p[0];
    positions[i * 3 + 1] = p[1];
    positions[i * 3 + 2] = p[2];
    maxR = Math.max(maxR, Math.hypot(p[0], p[1], p[2]));
    minY = Math.min(minY, p[1]);
    // its slope there — the shared analytic recipe (see normalAt above)
    const n = normalAt(v);
    normals[i * 3] = n[0];
    normals[i * 3 + 1] = n[1];
    normals[i * 3 + 2] = n[2];
  }
  // Normalise to STONE_R circumradius (keeps the walking-sphere tuning honest),
  // then bury the underside like the old rock sat.
  const k = STONE_R / maxR;
  const lift = STONE_BURY - minY * k;
  for (let i = 0; i < count; i++) {
    positions[i * 3] *= k;
    positions[i * 3 + 1] = positions[i * 3 + 1] * k + lift;
    positions[i * 3 + 2] *= k;
    // Albedo, baked per vertex from the reference's paint recipe: warm grey
    // mottling, lichen where the face turns to the sky, moss at the foot.
    const px = positions[i * 3];
    const py = positions[i * 3 + 1];
    const pz = positions[i * 3 + 2];
    const n1 = noise3(px * 0.9 + 4, py * 0.9, pz * 0.9, seed + 3);
    const n2 = noise3(px * 3.1, py * 3.1 + 2, pz * 3.1, seed + 5);
    const m = n2 * 0.6 + n1 * 0.4;
    let r = 0.36 + (0.54 - 0.36) * m;
    let g = 0.35 + (0.51 - 0.35) * m;
    let b = 0.33 + (0.45 - 0.33) * m;
    const nY = normals[i * 3 + 1];
    const lichen = smoothstep(0.52, 0.66, nY * 0.45 + n1 * 0.7) * 0.75;
    r += (0.42 - r) * lichen;
    g += (0.47 - g) * lichen;
    b += (0.2 - b) * lichen;
    const foot = (1 - smoothstep(0.0, 0.3, py)) * 0.7;
    r += (0.1 - r) * foot;
    g += (0.2 - g) * foot;
    b += (0.13 - b) * foot;
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  // Collision hull: plane offset = max vertex support along each direction.
  const planes = HULL_DIRS.map((n) => {
    let c = 0;
    for (let i = 0; i < count; i++) {
      const d = n[0] * positions[i * 3] + n[1] * positions[i * 3 + 1] + n[2] * positions[i * 3 + 2];
      if (d > c) c = d;
    }
    return { n, c };
  });
  const indices = new Uint16Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    indices[i * 3] = faces[i][0];
    indices[i * 3 + 1] = faces[i][1];
    indices[i * 3 + 2] = faces[i][2];
  }
  return { positions, normals, colors, indices, planes, lift, shape, normalAt, k };
}

const cache = new Map();
/** Cached variant (seed order fixed: variant index = instance index % 3). */
export function stoneVariant(i, freq = 3) {
  const key = `${i % STONE_VARIANT_COUNT}:${freq}`;
  let s = cache.get(key);
  if (s === undefined) {
    s = buildStone(STONE_SEEDS[i % STONE_VARIANT_COUNT], freq);
    cache.set(key, s);
  }
  return s;
}

/**
 * Project a point that lies on (or just outside) the collision hull onto the
 * REAL stone surface, marching along `dir` (the bullet's local travel
 * direction) — the hull is a conservative convex shell, so in a concavity the
 * raw plane hit floats up to a lump's depth in front of the visible mesh and
 * bullet decals would hang in mid-air (P146b).
 *
 * `p` is in the stone's scaled+lifted local space (the same space as
 * `positions`); `dir` is unit length in that space.
 *
 * Exact path: ray vs the RENDERED mesh (the same positions/faces the client
 * draws), so the impact point and decal sit exactly where the player sees the
 * stone. Concavity-graze fallback (the ray slips between lumps without
 * entering the mesh): the closest point on the mesh to the hull hit — the
 * decal settles into the bottom of the hollow instead of hanging.
 *
 * Returns `{ p, n }` in the same local space (`n` the interpolated smooth
 * normal, matching the rendered normals attribute), or null if nothing
 * within the budget (the caller keeps the raw hull hit then).
 */
export function surfaceHit(variant, px, py, pz, dx, dy, dz) {
  const s = stoneVariant(variant);
  const pos = s.positions;
  const nrm = s.normals;
  const faces = s.indices;
  const triCount = faces.length / 3;
  // A legit front-surface hit can only sit within the hull's local clearance
  // above the mesh (a hollow's depth, well under half a metre). A ray that
  // travels further before touching the mesh has slipped PAST a hollow and
  // would strike the OPPOSITE side — treat it as a graze and fall back to the
  // closest-point projection instead.
  const maxDist = 0.45;
  // Möller–Trumbore, ray o -> o + d*t against every triangle
  let bestT = Infinity;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let f0 = 0;
  let f1 = 0;
  let f2 = 0;
  for (let f = 0; f < triCount; f++) {
    const ia = faces[f * 3] * 3;
    const ib = faces[f * 3 + 1] * 3;
    const ic = faces[f * 3 + 2] * 3;
    const ax = pos[ia];
    const ay = pos[ia + 1];
    const az = pos[ia + 2];
    const e1x = pos[ib] - ax;
    const e1y = pos[ib + 1] - ay;
    const e1z = pos[ib + 2] - az;
    const e2x = pos[ic] - ax;
    const e2y = pos[ic + 1] - ay;
    const e2z = pos[ic + 2] - az;
    const px_ = dy * e2z - dz * e2y;
    const py_ = dz * e2x - dx * e2z;
    const pz_ = dx * e2y - dy * e2x;
    const det = e1x * px_ + e1y * py_ + e1z * pz_;
    if (det > -1e-9 && det < 1e-9) continue;
    const inv = 1 / det;
    const tx = px - ax;
    const ty = py - ay;
    const tz = pz - az;
    const u = (tx * px_ + ty * py_ + tz * pz_) * inv;
    if (u < -1e-4 || u > 1 + 1e-4) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < -1e-4 || u + v > 1 + 1e-4) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > 1e-4 && t < bestT) {
      bestT = t;
      b0 = 1 - u - v;
      b1 = u;
      b2 = v;
      f0 = ia;
      f1 = ib;
      f2 = ic;
    }
  }
  if (bestT < maxDist) {
    return {
      p: [px + dx * bestT, py + dy * bestT, pz + dz * bestT],
      n: [
        nrm[f0] * b0 + nrm[f1] * b1 + nrm[f2] * b2,
        nrm[f0 + 1] * b0 + nrm[f1 + 1] * b1 + nrm[f2 + 1] * b2,
        nrm[f0 + 2] * b0 + nrm[f1 + 2] * b1 + nrm[f2 + 2] * b2,
      ],
    };
  }
  // Fallback: closest point on the mesh to the hull hit (concavity graze —
  // the ray slipped past the lumps without entering the mesh).
  let bestD2 = Infinity;
  let cx = 0;
  let cy2 = 0;
  let cz = 0;
  let cf = -1;
  let cw0 = 0;
  let cw1 = 0;
  let cw2 = 0;
  for (let f = 0; f < triCount; f++) {
    const ia = faces[f * 3] * 3;
    const ib = faces[f * 3 + 1] * 3;
    const ic = faces[f * 3 + 2] * 3;
    const ax = pos[ia];
    const ay = pos[ia + 1];
    const az = pos[ia + 2];
    const bx = pos[ib];
    const by = pos[ib + 1];
    const bz = pos[ib + 2];
    const gx = pos[ic];
    const gy = pos[ic + 1];
    const gz = pos[ic + 2];
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = gx - ax;
    const acy = gy - ay;
    const acz = gz - az;
    const apx = px - ax;
    const apy = py - ay;
    const apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    // Ericson 5.1.5 closestPointOnTriangle — u/v are the barycentric weights
    // of vertices B/C relative to A (point = A + u·ab + v·ac)
    let u = 0;
    let v = 0;
    if (d1 <= 0 && d2 <= 0) {
      u = 0;
      v = 0; // vertex A
    } else {
      const bpx = px - bx;
      const bpy = py - by;
      const bpz = pz - bz;
      const d3 = abx * bpx + aby * bpy + abz * bpz;
      const d4 = acx * bpx + acy * bpy + acz * bpz;
      if (d3 >= 0 && d4 <= d3) {
        u = 1;
        v = 0; // vertex B
      } else {
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
          u = d1 / (d1 - d3);
          v = 0; // AB edge
        } else {
          const cpx = px - gx;
          const cpy = py - gy;
          const cpz = pz - gz;
          const d5 = abx * cpx + aby * cpy + abz * cpz;
          const d6 = acx * cpx + acy * cpy + acz * cpz;
          if (d6 >= 0 && d5 <= d6) {
            u = 0;
            v = 1; // vertex C
          } else {
            const vb = d5 * d2 - d1 * d6;
            if (vb <= 0 && d2 >= 0 && d6 <= 0) {
              u = 0;
              v = d2 / (d2 - d6); // AC edge
            } else {
              const va = d3 * d6 - d5 * d4;
              if (va <= 0 && d4 - d3 >= 0 && d3 - d2 <= 0) {
                u = 1 - (d4 - d3) / (d4 - d3 + (d5 - d6));
                v = 1 - u; // BC edge
              } else {
                const den = 1 / (va + vb + vc);
                u = vb * den;
                v = vc * den; // face interior
              }
            }
          }
        }
      }
    }
    // closest point = A + u*ab + v*ac (u,v barycentric of A/B/C weights)
    const wx = ax + u * abx + v * acx;
    const wy = ay + u * aby + v * acy;
    const wz = az + u * abz + v * acz;
    const ddx = px - wx;
    const ddy = py - wy;
    const ddz = pz - wz;
    const d2c = ddx * ddx + ddy * ddy + ddz * ddz;
    if (d2c < bestD2) {
      bestD2 = d2c;
      cx = wx;
      cy2 = wy;
      cz = wz;
      cf = f;
      cw0 = 1 - u - v;
      cw1 = u;
      cw2 = v;
    }
  }
  if (cf >= 0 && bestD2 < 0.1225) { // within ~35 cm of the hull hit — a real hollow floor
    const ia = faces[cf * 3] * 3;
    const ib = faces[cf * 3 + 1] * 3;
    const ic = faces[cf * 3 + 2] * 3;
    void ia;
    void ib;
    void ic;
    return {
      p: [cx, cy2, cz],
      n: [
        nrm[faces[cf * 3] * 3] * cw0 + nrm[faces[cf * 3 + 1] * 3] * cw1 + nrm[faces[cf * 3 + 2] * 3] * cw2,
        nrm[faces[cf * 3] * 3 + 1] * cw0 + nrm[faces[cf * 3 + 1] * 3 + 1] * cw1 + nrm[faces[cf * 3 + 2] * 3 + 1] * cw2,
        nrm[faces[cf * 3] * 3 + 2] * cw0 + nrm[faces[cf * 3 + 1] * 3 + 2] * cw1 + nrm[faces[cf * 3 + 2] * 3 + 2] * cw2,
      ],
    };
  }
  return null;
}
