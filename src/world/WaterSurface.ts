/**
 * WaterSurface — camera-following water clipmap (Phase 6).
 *
 * Six concentric square grids (128×128 cells, cell 1.5 m → 48 m) share one
 * geometry; each level snaps to a 2-cell lattice and renders the hydrology
 * water surface (Heightfield.waterY) through WaterMaterial. A level discards
 * fragments inside the next-finer level's exact world rect, so coverage is
 * seamless without geometric stitching: every level samples the SAME
 * bilinear field, so boundary mismatches are sub-millimeter.
 *
 * Dry cells hold waterY ≈ bed − 2 m, so the sheet dives under the terrain
 * everywhere there is no water — those fragments lose the depth test and
 * cost nothing. Shorelines are the bilinear crossing between wet and dry
 * texels, feathered by the material's depth-based opacity.
 *
 * Island world only: the clipmap stops at ±WORLD_HALF (its inWorld mask), so
 * an extra static sheet carries the SAME material out to the horizon. Its
 * mask is the exact complement of the clipmap's and it samples the same
 * (clamped, therefore flat) border texel, so the world edge is invisible.
 */

import { BufferAttribute, BufferGeometry, Group, Mesh, Vector2, Vector4 } from 'three';
import type { PerspectiveCamera } from 'three';
import type { StorageTexture } from 'three/webgpu';import type { ProbeGI } from '../gpu/passes/ProbeGI';
import type { NV2, NV4 } from '../gpu/TSLTypes';
import { waterMaterial, type WaterLevelHandles } from '../render/WaterMaterial';
import type { Atmosphere } from '../sky/Atmosphere';
import type { Heightfield } from './Heightfield';
import { runiform } from '../gpu/RenderUniform';
import { WORLD_HALF } from './WorldConst';

const CELLS = 128; // cells per level edge (verts = CELLS+1)
const LEVEL_CELL = [1.5, 3, 6, 12, 24, 48]; // m — outermost spans ±3.07 km

/** island ocean sheet: half extent of the first ring — the material's world
 *  mask cuts at exactly this coordinate, so it is also a grid line */
const OCEAN_EDGE = WORLD_HALF - 4;
/** rings double outward from OCEAN_EDGE: 2044 m · 2^11 ≈ 4.19e6 m, far beyond
 *  the island camera's far plane (1e6 m — see TerrainScene), so what the far
 *  plane clips is always sheet, never the sheet's own edge */
const OCEAN_RINGS = 11;

function gridGeometry(): BufferGeometry {
  const n = CELLS + 1;
  const pos = new Float32Array(n * n * 3);
  const nrm = new Float32Array(n * n * 3);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const i = (z * n + x) * 3;
      pos[i] = x - CELLS / 2;
      pos[i + 1] = 0;
      pos[i + 2] = z - CELLS / 2;
      nrm[i + 1] = 1;
    }
  }
  const idx = new Uint32Array(CELLS * CELLS * 6);
  let k = 0;
  for (let z = 0; z < CELLS; z++) {
    for (let x = 0; x < CELLS; x++) {
      const a = z * n + x;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = d;
      idx[k++] = a; idx[k++] = d; idx[k++] = b;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nrm, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  return g;
}

interface Level {
  origin: { value: Vector2 };
  innerRect: { value: Vector4 };
  cell: number;
}

/**
 * Island ocean sheet: one tensor grid whose lines are OCEAN_EDGE·2^i, so the
 * world edge is a grid line (the mask cut lands on it exactly) and every
 * vertex of a cell that reaches outside the world samples the clamped border
 * texel — i.e. the whole sheet is flat at sea level. Y is shader-driven, so
 * the attribute's 0 is never drawn.
 */
function oceanGeometry(): BufferGeometry {
  const lines: number[] = [0];
  for (let i = 0; i <= OCEAN_RINGS; i++) {
    const v = OCEAN_EDGE * 2 ** i;
    lines.push(v, -v);
  }
  lines.sort((a, b) => a - b);
  const n = lines.length;
  const pos = new Float32Array(n * n * 3);
  const nrm = new Float32Array(n * n * 3);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const i = (z * n + x) * 3;
      pos[i] = lines[x] as number;
      pos[i + 1] = 0;
      pos[i + 2] = lines[z] as number;
      nrm[i + 1] = 1;
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let z = 0; z < n - 1; z++) {
    for (let x = 0; x < n - 1; x++) {
      const a = z * n + x;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = d;
      idx[k++] = a; idx[k++] = d; idx[k++] = b;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nrm, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  return g;
}

export class WaterSurface {
  readonly group = new Group();
  private readonly lvls: Level[] = [];
  private readonly geo: BufferGeometry;
  /** island only: the static open-ocean sheet (same material, world:'out') */
  private readonly ocean: { mesh: Mesh; handles: WaterLevelHandles } | null = null;
  /** Kept so `setAblate` can rebuild the six materials with a different term
   *  set (QA only: `tools/probe-fps-water-terms.mjs` measures the marginal GPU
   *  cost of each shader term inside ONE page, because opening a second page
   *  lets Chrome throttle the first and every cross-load number turns to noise). */
  private readonly src: {
    hf: Heightfield; atm: Atmosphere; canopyTex: StorageTexture | null; gi: ProbeGI | null;
  };

  constructor(
    hf: Heightfield,
    atm: Atmosphere,
    canopyTex: StorageTexture | null,
    gi: ProbeGI | null,
  ) {
    this.src = { hf, atm, canopyTex, gi };
    this.geo = gridGeometry();
    for (const cell of LEVEL_CELL) {
      const origin = runiform(new Vector2());
      const innerRect = runiform(new Vector4(1e9, 1e9, -1e9, -1e9));
      const lvl: Level = {
        origin: origin as unknown as Level['origin'],
        innerRect: innerRect as unknown as Level['innerRect'],
        cell,
      };
      const mat = waterMaterial(hf, atm, canopyTex, gi, {
        origin: lvl.origin as unknown as NV2,
        innerRect: lvl.innerRect as unknown as NV4,
        cell,
        far: cell >= 12, // ≥ ±384 m: min-reduced field
      }, new Set());
      const mesh = new Mesh(this.geo, mat);
      mesh.frustumCulled = false; // positions are shader-driven
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.userData.cell = cell;
      this.group.add(mesh);
      this.lvls.push(lvl);
    }
    // island: the clipmap above is masked to ±WORLD_HALF, so the open sea
    // beyond it is the SAME material on a static world-space sheet — no
    // second shading model, hence no colour seam at the world edge.
    if (hf.seaLevel != null) {
      const handles: WaterLevelHandles = {
        origin: runiform(new Vector2(0, 0)) as unknown as NV2,
        innerRect: runiform(new Vector4(1e9, 1e9, -1e9, -1e9)) as unknown as NV4,
        cell: 1, // geometry is already in world metres
        far: true,
        world: 'out',
      };
      const mesh = new Mesh(oceanGeometry(), waterMaterial(hf, atm, canopyTex, gi, handles, new Set()));
      mesh.frustumCulled = false; // positions are shader-driven
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.ocean = { mesh, handles };
    }
  }

  /** Rebuild one level's material for a given ablation set (mesh already exists). */
  private materialFor(lvl: Level, ablate: Set<string>): void {
    const { hf, atm, canopyTex, gi } = this.src;
    const mat = waterMaterial(hf, atm, canopyTex, gi, {
      origin: lvl.origin as unknown as NV2,
      innerRect: lvl.innerRect as unknown as NV4,
      cell: lvl.cell,
      far: lvl.cell >= 12,
    }, ablate);
    const mesh = this.group.children.find((o) => (o as Mesh).userData?.cell === lvl.cell) as Mesh | undefined;
    if (mesh) mesh.material = mat;
  }

  /**
   * QA: rebuild the six level materials with the given `?wablate=`-style term
   * set. Recompiles pipelines on the next frame (~1 s hitch) — measure after
   * letting it settle.
   */
  setAblate(flags: readonly string[]): void {
    const set = new Set(flags);
    for (const lvl of this.lvls) this.materialFor(lvl, set);
    if (this.ocean) {
      const { hf, atm, canopyTex, gi } = this.src;
      this.ocean.mesh.material = waterMaterial(hf, atm, canopyTex, gi, this.ocean.handles, set);
    }
  }

  update(cam: PerspectiveCamera): void {
    let prev: Vector4 | null = null;
    for (let i = 0; i < this.lvls.length; i++) {
      const lvl = this.lvls[i] as Level;
      const snap = lvl.cell * 2;
      const h = (CELLS / 2) * lvl.cell;
      let cx = cam.position.x;
      let cz = cam.position.z;
      // island: the ocean sheet is masked to OUTSIDE ±WORLD_HALF, so the
      // clipmap is the only water inside the world — and its reach is
      // ±(CELLS/2)·cell around the camera. Anchor the outermost level so its
      // rect always contains the world square, however far the camera strays
      // (the camera at z=2000 left the whole northern third of the world
      // without water, which exposed the sea bed). Finer levels stay
      // camera-centred: the union of all levels always covers the outermost
      // rect, because each level only cuts out the next-finer rect.
      if (this.ocean !== null && i === this.lvls.length - 1) {
        const anchor = h - WORLD_HALF - snap;
        if (anchor > 0) {
          cx = Math.min(Math.max(cx, -anchor), anchor);
          cz = Math.min(Math.max(cz, -anchor), anchor);
        }
      }
      const ox = Math.floor(cx / snap) * snap;
      const oz = Math.floor(cz / snap) * snap;
      lvl.origin.value.set(ox, oz);
      if (prev) lvl.innerRect.value.copy(prev);
      else lvl.innerRect.value.set(1e9, 1e9, -1e9, -1e9);
      prev = new Vector4(ox - h, oz - h, ox + h, oz + h);
    }
  }
}
