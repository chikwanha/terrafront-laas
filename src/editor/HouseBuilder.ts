/**
 * HouseBuilder — procedural timber cabin for the map editor.
 *
 * The repository ships zero assets, so a "house" prop has to be geometry the
 * code can build. This is a blockout cabin: stone footing, plank walls, a
 * gabled roof with an overhang, a door recess and window frames. Colour lives
 * in a per-vertex `color` attribute (three's `vertexColors` path), so one
 * material serves the whole model and the whole thing is ONE BufferGeometry —
 * which is what `InstancedMesh` needs.
 *
 * Deliberately a blockout: the editor decides whether a cabin belongs in the
 * world; the art pass comes after that decision.
 */
import { BufferAttribute, BufferGeometry } from 'three';

export interface BuiltHouse {
  geo: BufferGeometry;
  /** footprint radius (x/z) for pick + collision */
  radius: number;
  height: number;
}

const STONE: [number, number, number] = [0.42, 0.40, 0.37];
const PLANK: [number, number, number] = [0.46, 0.33, 0.22];
const PLANK_DARK: [number, number, number] = [0.35, 0.24, 0.16];
const ROOF: [number, number, number] = [0.28, 0.25, 0.24];
const TRIM: [number, number, number] = [0.20, 0.14, 0.10];

interface Sink {
  pos: number[];
  nrm: number[];
  col: number[];
  idx: number[];
}

/**
 * Axis-aligned box; 6 faces × 4 corner copies = 24 vertices, 36 indices.
 * Every face gets its own corner copies so normals stay flat.
 */
function pushBox(
  s: Sink,
  cx: number, cy: number, cz: number,
  sx: number, sy: number, sz: number,
  col: [number, number, number],
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const x0 = cx - hx, x1 = cx + hx;
  const y0 = cy - hy, y1 = cy + hy;
  const z0 = cz - hz, z1 = cz + hz;

  const quad = (
    a: [number, number, number], b: [number, number, number],
    c: [number, number, number], d: [number, number, number],
    nx: number, ny: number, nz: number,
  ): void => {
    const v0 = s.pos.length / 3;
    for (const p of [a, b, c, d]) {
      s.pos.push(p[0], p[1], p[2]);
      s.nrm.push(nx, ny, nz);
      s.col.push(col[0], col[1], col[2]);
    }
    s.idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
  };

  // −z (front), +z (back), −x, +x, +y (top), −y (bottom)
  quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], 0, 0, -1);
  quad([x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [x0, y0, z1], 0, 0, 1);
  quad([x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], -1, 0, 0);
  quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], 1, 0, 0);
  quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], 0, 1, 0);
  quad([x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], 0, -1, 0);
}

/**
 * Rotate the box just appended (last 24 vertices) about the line through
 * (cx, cy) parallel to Z — the roof pitch. `angle` > 0 raises the +x edge.
 */
function pitchLast(s: Sink, fromVertex: number, cx: number, cy: number, angle: number): void {
  const c = Math.cos(angle);
  const sn = Math.sin(angle);
  for (let i = fromVertex; i < s.pos.length / 3; i++) {
    const x = s.pos[i * 3] - cx;
    const y = s.pos[i * 3 + 1] - cy;
    s.pos[i * 3] = cx + x * c - y * sn;
    s.pos[i * 3 + 1] = cy + x * sn + y * c;
    const nx = s.nrm[i * 3];
    const ny = s.nrm[i * 3 + 1];
    s.nrm[i * 3] = nx * c - ny * sn;
    s.nrm[i * 3 + 1] = nx * sn + ny * c;
  }
}

/** Triangular prism spanning the full depth — the gable under the roof. */
function pushGable(
  s: Sink,
  cy: number, halfWidth: number, height: number, halfDepth: number,
  col: [number, number, number],
): void {
  const z0 = -halfDepth;
  const z1 = halfDepth;
  // front face
  let v = s.pos.length / 3;
  s.pos.push(-halfWidth, cy, z0, halfWidth, cy, z0, 0, cy + height, z0);
  for (let i = 0; i < 3; i++) {
    s.nrm.push(0, 0, -1);
    s.col.push(col[0], col[1], col[2]);
  }
  s.idx.push(v, v + 1, v + 2);
  // back face
  v = s.pos.length / 3;
  s.pos.push(halfWidth, cy, z1, -halfWidth, cy, z1, 0, cy + height, z1);
  for (let i = 0; i < 3; i++) {
    s.nrm.push(0, 0, 1);
    s.col.push(col[0], col[1], col[2]);
  }
  s.idx.push(v, v + 1, v + 2);
}

function finish(s: Sink): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(s.pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(s.nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(s.col), 3));
  g.setIndex(s.idx);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** `variant` 0 is a 4.4 × 3.6 m hut, 1 a 6.2 × 4.6 m longhouse. */
export function buildHouse(variant: 0 | 1 = 0): BuiltHouse {
  const s: Sink = { pos: [], nrm: [], col: [], idx: [] };
  const wide = variant === 1;
  const w = wide ? 6.2 : 4.4;
  const d = wide ? 4.6 : 3.6;
  const wallH = wide ? 2.5 : 2.3;
  const roofH = wide ? 1.5 : 1.25;
  const y0 = 0.32;

  // stone footing, proud of the walls
  pushBox(s, 0, 0.16, 0, w + 0.35, 0.32, d + 0.35, STONE);
  // plank walls
  pushBox(s, 0, y0 + wallH * 0.5, -d * 0.5 + 0.06, w, wallH, 0.12, PLANK);
  pushBox(s, 0, y0 + wallH * 0.5, d * 0.5 - 0.06, w, wallH, 0.12, PLANK);
  pushBox(s, -w * 0.5 + 0.06, y0 + wallH * 0.5, 0, 0.12, wallH, d, PLANK_DARK);
  pushBox(s, w * 0.5 - 0.06, y0 + wallH * 0.5, 0, 0.12, wallH, d, PLANK_DARK);

  // door recess + window frames (dark insets read as openings at distance)
  pushBox(s, 0, y0 + 0.95, -d * 0.5 + 0.13, 0.95, 1.9, 0.05, TRIM);
  for (const sx of [-1, 1]) {
    pushBox(s, sx * w * 0.28, y0 + 1.45, -d * 0.5 + 0.13, 0.75, 0.7, 0.05, TRIM);
    pushBox(s, sx * w * 0.28, y0 + 1.45, d * 0.5 - 0.13, 0.75, 0.7, 0.05, TRIM);
  }

  // gable under the ridge
  pushGable(s, y0 + wallH, w * 0.5, roofH, d * 0.5, PLANK);

  // roof: two pitched slabs with an eave overhang
  const pitch = Math.atan2(roofH, w * 0.5);
  const slabLen = Math.hypot(w * 0.5, roofH) + 0.55;
  const slabW = d + 0.75;
  for (const side of [-1, 1]) {
    const from = s.pos.length / 3;
    const cxs = side * (w * 0.25 + 0.14);
    const cys = y0 + wallH + roofH * 0.5 + 0.03;
    pushBox(s, cxs, cys, 0, slabLen, 0.12, slabW, ROOF);
    // left half must drop outwards → +pitch on the −x side
    pitchLast(s, from, cxs, cys, -side * pitch);
  }
  // ridge cap
  pushBox(s, 0, y0 + wallH + roofH + 0.04, 0, 0.3, 0.12, slabW + 0.06, TRIM);

  // porch posts
  for (const sx of [-1, 1]) {
    pushBox(s, sx * (w * 0.5 - 0.25), y0 + 0.9, -d * 0.5 - 0.55, 0.14, 1.8, 0.14, PLANK_DARK);
  }

  return {
    geo: finish(s),
    radius: Math.max(w, d) * 0.55,
    height: y0 + wallH + roofH + 0.2,
  };
}

/** A short fence run, so a cabin can read as a homestead. */
export function buildFence(): BuiltHouse {
  const s: Sink = { pos: [], nrm: [], col: [], idx: [] };
  const posts = 5;
  const span = 3.6;
  for (let i = 0; i < posts; i++) {
    const x = -span * 0.5 + (span * i) / (posts - 1);
    pushBox(s, x, 0.55, 0, 0.11, 1.1, 0.11, PLANK_DARK);
  }
  pushBox(s, 0, 0.86, 0, span, 0.08, 0.05, PLANK);
  pushBox(s, 0, 0.52, 0, span, 0.08, 0.05, PLANK);
  return { geo: finish(s), radius: span * 0.5, height: 1.1 };
}
