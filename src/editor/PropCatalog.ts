/**
 * PropCatalog — the palette the editor paints with.
 *
 * Every entry is real project geometry, not a stand-in: trees and shrubs are
 * the SAME `PoolPart` geometries the GPU scatter draws, and their materials are
 * the same factories (`barkTexturedMaterial` / `foliageCardMaterial`), just
 * without the instancing layer. `Forests` attaches the per-instance transform
 * in `instanceVeg()` — the part's `make()` never touches `gbase` or the compact
 * list, which is exactly why these materials can be handed to a plain
 * `InstancedMesh`.
 *
 * Geometry level: trees use the R2 (far) build. R0 is the 100k-triangle hero
 * mesh and R1 is still tens of thousands; a palette of hundreds of placed trees
 * has to live at R2 or the frame budget is gone. Visually identical at the
 * distance a layout is judged from.
 *
 * Parts that ship `consts` (flowers' `petc`, deadwood's `wdim`) need those
 * vertex attributes materialised here — `Forests.geoWithBase` is what normally
 * writes them, and this path bypasses it.
 */
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { VegLib, VegPool, PoolPart } from '../vegetation/VegLibrary';
import { VegClass } from '../gpu/passes/Scatter';
import { buildFence, buildHouse } from './HouseBuilder';

export type PropGroup = 'tree' | 'shrub' | 'stone' | 'building';

export interface PropPart {
  geo: BufferGeometry;
  make: () => MeshStandardNodeMaterial;
  castShadow: boolean;
}

export interface PropKind {
  id: string;
  /** Chinese label for the palette card */
  zh: string;
  group: PropGroup;
  parts: PropPart[];
  /** pick cylinder / collision footprint */
  radius: number;
  height: number;
  /** scatter class + variant this kind bakes into, when it has one */
  cls: number;
  variant: number;
  /** trees must not stand in water; rocks may */
  allowWet: boolean;
}

/** Materialise the per-part vertex constants `geWithBase` would have written. */
function geoWithConsts(src: BufferGeometry, consts?: Record<string, number[]>): BufferGeometry {
  if (!consts) return src;
  const n = src.attributes.position?.count ?? 0;
  for (const [name, v] of Object.entries(consts)) {
    if (src.getAttribute(name)) continue;
    const arr = new Float32Array(n * v.length);
    for (let i = 0; i < n; i++) arr.set(v, i * v.length);
    src.setAttribute(name, new BufferAttribute(arr, v.length));
  }
  return src;
}

const partsOf = (pool: VegPool | undefined, level: 'r1' | 'r2'): PropPart[] => {
  if (!pool) return [];
  const src = (level === 'r2' ? (pool.r2 ?? pool.r1) : pool.r1) ?? [];
  return src.map((p: PoolPart) => ({
    geo: geoWithConsts(p.geo, p.consts),
    make: p.make,
    castShadow: p.castShadow,
  }));
};

const KIND_TABLE: { id: string; zh: string; cls: number; level: 'r1' | 'r2'; allowWet: boolean }[] = [
  { id: 'spruce', zh: '云杉', cls: VegClass.Spruce, level: 'r2', allowWet: false },
  { id: 'pine', zh: '松树', cls: VegClass.Pine, level: 'r2', allowWet: false },
  { id: 'beech', zh: '山毛榉', cls: VegClass.Beech, level: 'r2', allowWet: false },
  { id: 'birch', zh: '白桦', cls: VegClass.Birch, level: 'r2', allowWet: false },
  { id: 'karst', zh: '喀斯特', cls: VegClass.KarstGnarl, level: 'r2', allowWet: false },
  { id: 'snag', zh: '枯木', cls: VegClass.Snag, level: 'r2', allowWet: false },
  { id: 'hazel', zh: '榛丛', cls: VegClass.BushHazel, level: 'r1', allowWet: false },
  { id: 'pinkbush', zh: '花灌木', cls: VegClass.BushPink, level: 'r1', allowWet: false },
  { id: 'juniper', zh: '杜松', cls: VegClass.Juniper, level: 'r1', allowWet: false },
  { id: 'fern', zh: '蕨类', cls: VegClass.Fern, level: 'r1', allowWet: true },
  { id: 'boulder', zh: '大石', cls: VegClass.Boulder, level: 'r1', allowWet: true },
  { id: 'slab', zh: '石板', cls: VegClass.Slab, level: 'r1', allowWet: true },
  { id: 'stone', zh: '石头', cls: VegClass.StoneL, level: 'r1', allowWet: true },
];

/** Single white-block material for the degradation case (no VegLib: ?ablate=veg). */
function blockout(): () => MeshStandardNodeMaterial {
  return () => new MeshStandardNodeMaterial({ color: 0x8c8c8c, roughness: 0.9, metalness: 0 });
}

/** 2 m cube placeholder used when the veg library was ablated away. */
function placeholderGeo(): BufferGeometry {
  const g = new BufferGeometry();
  const h = 1;
  const v = [
    -h, 0, -h, -h, 2, -h, h, 2, -h, h, 0, -h,
    h, 0, h, h, 2, h, -h, 2, h, -h, 0, h,
  ];
  const idx: number[] = [];
  const faces = [
    [0, 1, 2, 3], [4, 5, 6, 7], [0, 4, 7, 1], [3, 2, 5, 4], [1, 7, 6, 2], [0, 3, 4, 7],
  ];
  for (const f of faces) idx.push(f[0], f[1], f[2], f[0], f[2], f[3]);
  g.setAttribute('position', new BufferAttribute(new Float32Array(v), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Build the palette. `lib` is the SAME instance the scatter/Forests pipeline
 * built (baking it twice costs 13 s and two textures sets).
 */
export function buildCatalog(lib: VegLib | null): PropKind[] {
  const kinds: PropKind[] = [];
  const poolOf = (cls: number, variant = 0): VegPool | undefined =>
    lib?.pools.find((p) => p.cls === cls && p.variant === variant) ?? undefined;

  for (const t of KIND_TABLE) {
    const pool = poolOf(t.cls);
    const parts = partsOf(pool, t.level);
    if (parts.length === 0) {
      // Degraded (no library) — one grey box so the interaction still works.
      kinds.push({
        id: t.id, zh: t.zh, group: t.cls < 6 ? 'tree' : t.cls < 15 ? 'shrub' : 'stone',
        parts: [{ geo: placeholderGeo(), make: blockout(), castShadow: true }],
        radius: pool?.radius ?? 1.2, height: pool?.height ?? 4,
        cls: t.cls, variant: 0, allowWet: t.allowWet,
      });
      continue;
    }
    kinds.push({
      id: t.id,
      zh: t.zh,
      group: t.cls < 6 ? 'tree' : t.cls < 15 ? 'shrub' : 'stone',
      parts,
      radius: pool?.radius ?? 1.2,
      height: pool?.height ?? 4,
      cls: t.cls,
      variant: 0,
      allowWet: t.allowWet,
    });
  }

  // ---- buildings: code-generated, vertex-coloured ----
  const houseMat = (): MeshStandardNodeMaterial =>
    new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 });
  const small = buildHouse(0);
  const big = buildHouse(1);
  const fence = buildFence();
  kinds.push(
    {
      id: 'cabin', zh: '木屋', group: 'building',
      parts: [{ geo: small.geo, make: houseMat, castShadow: true }],
      radius: small.radius, height: small.height,
      cls: -1, variant: 0, allowWet: false,
    },
    {
      id: 'longhouse', zh: '长屋', group: 'building',
      parts: [{ geo: big.geo, make: houseMat, castShadow: true }],
      radius: big.radius, height: big.height,
      cls: -1, variant: 0, allowWet: false,
    },
    {
      id: 'fence', zh: '栅栏', group: 'building',
      parts: [{ geo: fence.geo, make: houseMat, castShadow: true }],
      radius: fence.radius, height: fence.height,
      cls: -1, variant: 0, allowWet: false,
    },
  );

  return kinds;
}
