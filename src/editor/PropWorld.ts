/**
 * PropWorld — the live (pre-bake) layer of placed props.
 *
 * Two lives for a prop in this project:
 *   1. EDIT time — it exists only here, as an instance in a per-kind
 *      `InstancedMesh`. It can be picked, lifted, rotated and deleted.
 *   2. BAKED — the editor exports the layout to `public/terrain/fixed-props.json`,
 *      and on the next boot `Scatter` appends those records into the same
 *      instance buffers the GPU-scattered vegetation uses. A placed tree then
 *      becomes one of the 190k trees: same materials, same LOD rings, same
 *      wind, same cull kernel — plus a row in the baked collision table.
 *
 * Instance bookkeeping is CPU-side on purpose. The red line in `AGENT.md`
 * ("no CPU per-instance updates") is about the scatter layer's 190k instances;
 * this layer is capped at PROP_CAP and rewritten only on user edits.
 */
import {
  BoxGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
} from 'three';
import type { BufferGeometry, Scene } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { PropKind } from './PropCatalog';

/** Hard ceiling for the live editor layer (the bake has no such limit). */
export const PROP_CAP = 2000;
/** Initial per-kind instance capacity; grows by doubling. */
const KIND_CAP = 64;

export interface PlacedProp {
  id: number;
  kind: string;
  x: number;
  y: number;
  z: number;
  /** radians */
  yaw: number;
  /** uniform scale */
  scale: number;
}

interface Batch {
  kind: PropKind;
  /** one mesh per part of the kind (a tree = bark + cards) */
  meshes: InstancedMesh[];
  props: PlacedProp[];
  cap: number;
}

const UP = new Vector3(0, 1, 0);
const _m = new Matrix4();
const _pos = new Vector3();
const _quat = new Quaternion();
const _scale = new Vector3();

export class PropWorld {
  private batches = new Map<string, Batch>();
  private byId = new Map<number, PlacedProp>();
  private nextId = 1;

  /** Selection box — unlit wireframe, drawn over the world. */
  private readonly marker: Mesh;
  /** Ghost preview root, rebuilt when the palette selection changes. */
  private readonly ghost: Group;
  private ghostFor: string | null = null;

  /** metrics for the HUD / probes */
  readonly counters = { placed: 0 };

  constructor(
    private readonly scene: Scene,
    private readonly catalog: PropKind[],
  ) {
    const g = new BoxGeometry(1, 1, 1);
    const mm = new MeshBasicNodeMaterial({
      color: 0xffcc33,
      wireframe: true,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    this.marker = new Mesh(g, mm);
    this.marker.visible = false;
    this.marker.renderOrder = 999;
    scene.add(this.marker);

    this.ghost = new Group();
    this.ghost.visible = false;
    this.ghost.renderOrder = 998;
    scene.add(this.ghost);
  }

  kindOf(id: string): PropKind | undefined {
    return this.catalog.find((k) => k.id === id);
  }

  /** ---- live layer ------------------------------------------------------- */

  private ensureBatch(kind: PropKind): Batch {
    const found = this.batches.get(kind.id);
    if (found) return found;
    const batch: Batch = { kind, meshes: [], props: [], cap: KIND_CAP };
    this.buildMeshes(batch);
    this.batches.set(kind.id, batch);
    return batch;
  }

  private buildMeshes(batch: Batch): void {
    for (const part of batch.kind.parts) {
      const mesh = new InstancedMesh(part.geo, part.make(), batch.cap);
      mesh.castShadow = part.castShadow;
      mesh.receiveShadow = true;
      // An InstancedMesh's bounds are computed from ONE instance at the origin;
      // with props spread over 4 km three would cull the whole batch as soon as
      // the origin leaves the frustum. 2000 instances is nothing to test.
      mesh.frustumCulled = false;
      // Park every unused slot at zero scale so garbage never draws.
      for (let i = 0; i < batch.cap; i++) {
        _m.compose(_pos.set(0, -10000, 0), _quat.identity(), _scale.setScalar(0));
        mesh.setMatrixAt(i, _m);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.count = batch.props.length;
      this.scene.add(mesh);
      batch.meshes.push(mesh);
    }
  }

  private rebuild(batch: Batch): void {
    const n = batch.props.length;
    if (n > batch.cap) {
      // Grow: dispose the old meshes, allocate double, re-add.
      for (const m of batch.meshes) {
        this.scene.remove(m);
        m.dispose();
      }
      batch.meshes = [];
      while (batch.cap < n) batch.cap *= 2;
      this.buildMeshes(batch);
    }
    for (let i = 0; i < n; i++) {
      const p = batch.props[i];
      _m.compose(
        _pos.set(p.x, p.y, p.z),
        _quat.setFromAxisAngle(UP, p.yaw),
        _scale.setScalar(p.scale),
      );
      for (const m of batch.meshes) m.setMatrixAt(i, _m);
    }
    for (const m of batch.meshes) {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
    }
    this.counters.placed = this.byId.size;
  }

  add(kindId: string, x: number, y: number, z: number, yaw: number, scale: number): PlacedProp | null {
    const kind = this.kindOf(kindId);
    if (!kind) return null;
    if (this.byId.size >= PROP_CAP) return null;
    const prop: PlacedProp = { id: this.nextId++, kind: kindId, x, y, z, yaw, scale };
    const batch = this.ensureBatch(kind);
    batch.props.push(prop);
    this.byId.set(prop.id, prop);
    this.rebuild(batch);
    return prop;
  }

  remove(id: number): boolean {
    const prop = this.byId.get(id);
    if (!prop) return false;
    const batch = this.batches.get(prop.kind);
    if (batch) {
      const i = batch.props.findIndex((p) => p.id === id);
      if (i >= 0) batch.props.splice(i, 1);
      this.rebuild(batch);
    }
    this.byId.delete(id);
    if (this.selection?.id === id) this.select(null);
    this.counters.placed = this.byId.size;
    return true;
  }

  move(id: number, x: number, y: number, z: number): void {
    const prop = this.byId.get(id);
    if (!prop) return;
    prop.x = x; prop.y = y; prop.z = z;
    const batch = this.batches.get(prop.kind);
    if (batch) this.rebuild(batch);
    if (this.selection?.id === id) this.select(prop);
  }

  rotate(id: number, dYaw: number): void {
    const prop = this.byId.get(id);
    if (!prop) return;
    prop.yaw += dYaw;
    const batch = this.batches.get(prop.kind);
    if (batch) this.rebuild(batch);
  }

  get(id: number): PlacedProp | undefined {
    return this.byId.get(id);
  }

  list(): PlacedProp[] {
    return [...this.byId.values()];
  }

  count(): number {
    return this.byId.size;
  }

  /** Replace the whole live layer (server sync / load). */
  load(props: PlacedProp[]): void {
    for (const batch of this.batches.values()) {
      for (const m of batch.meshes) {
        this.scene.remove(m);
        m.dispose();
      }
    }
    this.batches.clear();
    this.byId.clear();
    this.nextId = 1;
    this.select(null);
    for (const p of props) {
      const kind = this.kindOf(p.kind);
      if (!kind) continue;
      const copy: PlacedProp = { ...p, id: p.id };
      const batch = this.ensureBatch(kind);
      batch.props.push(copy);
      this.byId.set(copy.id, copy);
      this.nextId = Math.max(this.nextId, copy.id + 1);
      this.rebuild(batch);
    }
    this.counters.placed = this.byId.size;
  }

  clear(): void {
    this.load([]);
  }

  /** ---- selection -------------------------------------------------------- */

  selection: PlacedProp | null = null;

  select(prop: PlacedProp | null): void {
    this.selection = prop;
    if (!prop) {
      this.marker.visible = false;
      return;
    }
    const kind = this.kindOf(prop.kind);
    if (!kind) return;
    this.marker.visible = true;
    this.marker.position.set(prop.x, prop.y + (kind.height * prop.scale) * 0.5, prop.z);
    this.marker.scale.set(
      kind.radius * 2 * prop.scale,
      kind.height * prop.scale,
      kind.radius * 2 * prop.scale,
    );
    this.marker.rotation.set(0, prop.yaw, 0);
  }

  /**
   * Nearest prop whose vertical cylinder the ray enters. Analytic, because
   * `intersectObjects` over high-poly vegetation would cost more than the
   * frame it is called in — and the cylinder is what the collision bake will
   * use, so picking and walking agree.
   */
  pick(origin: Vector3, dir: Vector3, maxDist: number): PlacedProp | null {
    let best: PlacedProp | null = null;
    let bestT = maxDist;
    for (const prop of this.byId.values()) {
      const kind = this.kindOf(prop.kind);
      if (!kind) continue;
      const r = Math.max(0.25, kind.radius * prop.scale);
      const h = Math.max(0.3, kind.height * prop.scale);
      const ox = origin.x - prop.x;
      const oz = origin.z - prop.z;
      const a = dir.x * dir.x + dir.z * dir.z;
      if (a < 1e-6) continue;
      const b = 2 * (ox * dir.x + oz * dir.z);
      const c = ox * ox + oz * oz - r * r;
      const disc = b * b - 4 * a * c;
      if (disc < 0) continue;
      const sq = Math.sqrt(disc);
      let t = (-b - sq) / (2 * a);
      if (t < 0) t = (-b + sq) / (2 * a);
      if (t < 0 || t > bestT) continue;
      const y = origin.y + dir.y * t;
      // Allow a little slack at the base so a click on the trunk's foot lands.
      if (y < prop.y - 0.25 || y > prop.y + h + 0.25) continue;
      best = prop;
      bestT = t;
    }
    return best;
  }

  /** ---- ghost preview ---------------------------------------------------- */

  setGhostKind(kindId: string | null): void {
    if (kindId === this.ghostFor) return;
    this.ghostFor = kindId;
    while (this.ghost.children.length > 0) {
      const child = this.ghost.children[0] as Mesh;
      this.ghost.remove(child);
      child.geometry = child.geometry;
    }
    if (!kindId) {
      this.ghost.visible = false;
      return;
    }
    const kind = this.kindOf(kindId);
    if (!kind) return;
    for (const part of kind.parts) {
      const mat = part.make();
      // Ghost look: translucent, no shadow, always visible through terrain.
      mat.transparent = true;
      mat.opacity = 0.55;
      mat.depthTest = false;
      const mesh = new Mesh(part.geo as BufferGeometry, mat);
      mesh.castShadow = false;
      mesh.renderOrder = 998;
      this.ghost.add(mesh);
    }
    this.ghost.visible = false;
  }

  showGhost(x: number, y: number, z: number, yaw: number, scale: number, valid: boolean): void {
    this.ghost.visible = false;
    if (!this.ghostFor) return;
    this.ghost.visible = true;
    this.ghost.position.set(x, y, z);
    this.ghost.rotation.set(0, yaw, 0);
    this.ghost.scale.setScalar(scale);
    for (const child of this.ghost.children) {
      const mat = (child as Mesh).material as MeshBasicNodeMaterial | MeshBasicNodeMaterial;
      // Tint by validity without rebuilding materials: red = wet/forbidden.
      (mat as unknown as { color?: { setRGB?: (r: number, g: number, b: number) => void } }).color
        ?.setRGB?.(valid ? 1 : 0.9, valid ? 1 : 0.25, valid ? 1 : 0.2);
      mat.opacity = valid ? 0.55 : 0.4;
    }
  }

  hideGhost(): void {
    this.ghost.visible = false;
  }
}
