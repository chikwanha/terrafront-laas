/**
 * Baked map-editor layout — the "fixed props" that join the default world.
 *
 * The editor writes `public/terrain/fixed-props.json` (the server mirrors it
 * into `dist/` so a restart picks it up without a rebuild). At boot this module
 * loads it and `Scatter` appends every record into the SAME instance buffers
 * the GPU scattered the 190k trees into — so a placed tree is not a second
 * system drawn next to the forest, it IS part of the forest: same pool
 * geometry, same cull kernel, same LOD rings, same wind.
 *
 * The collision side is baked separately (`tools/bake-props-obstacles.mjs`
 * appends trunk capsules / rock ellipsoids into `laas-obstacles.bin`), because
 * the server has no catalog and must read the same binary table as before.
 */

/** kind id → scatter class id (must match `VegClass` and the editor catalog) */
export const PROP_CLS = {
  spruce: 0,
  pine: 1,
  beech: 2,
  birch: 3,
  karst: 4,
  snag: 5,
  hazel: 8,
  pinkbush: 9,
  juniper: 10,
  fern: 11,
  boulder: 18,
  slab: 19,
  stone: 20,
};

/** Classes that only make sense as trees / understory / extras / stones. */
export const TREE_CLS = new Set([0, 1, 2, 3, 4, 5]);
export const UNDER_CLS = new Set([8, 9, 10, 11, 12, 13, 14]);
export const EXTRA_CLS = new Set([16, 17, 18, 19]);

/**
 * Physically-plausible height map for classes the scatter generates with its
 * own scale law. Used only for collision baking; the render path takes `scale`
 * from the record.
 */
export const KIND_META = {
  spruce: { trunkK: 0.017, radiusK: 0.16 },
  pine: { trunkK: 0.021, radiusK: 0.17 },
  beech: { trunkK: 0.024, radiusK: 0.24 },
  birch: { trunkK: 0.015, radiusK: 0.15 },
  karst: { trunkK: 0.045, radiusK: 0.3 },
  snag: { trunkK: 0.022, radiusK: 0.2 },
};

/**
 * Fetch the baked layout. Missing file (a world that has never been edited) is
 * a normal, silent case: the world simply has no fixed props.
 */
export async function loadFixedProps() {
  const res = await fetch('/terrain/fixed-props.json', { cache: 'no-store' });
  if (!res.ok) return [];
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A stale dist can serve index.html here; treat it as "no props".
    return [];
  }
  const list = Array.isArray(parsed?.props) ? parsed.props : [];
  const out = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const cls = PROP_CLS[p.kind];
    if (cls === undefined) continue; // buildings have no scatter class
    const x = Number(p.x);
    const y = Number(p.y);
    const z = Number(p.z);
    const yaw = Number(p.yaw);
    const scale = Number(p.scale);
    if (![x, y, z, yaw, scale].every(Number.isFinite)) continue;
    out.push({ cls, variant: 0, kind: p.kind, x, y, z, yaw, scale });
  }
  return out;
}

/**
 * Every baked record, as the EDITOR wants it — including kinds the scatter has
 * no class for (cabins, slabs). `loadFixedProps` above is the render path: it
 * drops anything without a scatter class because it can only be injected into
 * the vegetation buffers. The editor draws from `PropCatalog`, so a cabin is a
 * first-class prop there.
 *
 * Used by `?props=edit` boots only (docs/PLAN-editor-godmode.md §12).
 */
export async function loadFixedPropRecords() {
  const res = await fetch('/terrain/fixed-props.json', { cache: 'no-store' });
  if (!res.ok) return [];
  let parsed = null;
  try {
    parsed = JSON.parse(await res.text());
  } catch {
    return [];
  }
  const list = Array.isArray(parsed?.props) ? parsed.props : [];
  const out = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const kind = typeof p.kind === 'string' ? p.kind : null;
    if (!kind) continue;
    const x = Number(p.x);
    const y = Number(p.y);
    const z = Number(p.z);
    const yaw = Number(p.yaw);
    const scale = Number(p.scale);
    if (![x, y, z, yaw, scale].every(Number.isFinite)) continue;
    out.push({ id: out.length + 1, kind, x, y, z, yaw, scale });
  }
  return out;
}
