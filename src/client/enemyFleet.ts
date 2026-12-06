/**
 * P361: instanced, GPU-skinned zombie crowd.
 *
 * The P360 fleet drew two capsules per mob. Here the authority population is
 * rendered with the downloaded Quaternius/ActionForge zombie GLB: one indexed
 * skinned mesh, one atlas material, one draw for the entire island.
 *
 * Every instance carries its own animation clock in `zAnim`. Bone matrices for
 * all clips are baked once into a float texture at load time (15 Hz). The
 * vertex shader fetches the four (normally two, top-2 weights repacked) bone
 * matrices for each vertex and skins it — no per-mob SkinnedMesh, no per-mob
 * AnimationMixer, no bone uploads during play.
 *
 * LOD: `zombie_lod.glb` is an offline meshoptimizer pass (24,960 -> 3,476
 * vertices) that keeps skinning + all clips. That is what makes 1 024 animated
 * bodies affordable. `zombie_anim.glb` adds the in-place idle/walk loops.
 */
import {
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  FloatType,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  NearestFilter,
  RGBAFormat,
  Vector3,
} from 'three/webgpu';
import {
  Fn,
  If,
  attribute,
  float,
  int,
  ivec2,
  mat4,
  mix,
  normalLocal,
  positionLocal,
  texture,
  textureLoad,
  uint,
  uv,
  vec3,
  vec4,
} from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AnimationMixer, LoopOnce } from 'three/webgpu';
import { ENEMY_HEIGHT } from '../shared/enemies.js';

const MODEL_URL = '/models/zombie/zombie_lod.glb';
const EXTRA_URL = '/models/zombie/zombie_anim.glb';

/** Bones in the supplied rig (both GLBs share it). */
const BONES = 54;
const BAKING_FPS = 15;

/** Slot layout: 0 idle, 1 walk, 2 attack, 3 death, 4 scream, 5 walk-alt.
 *  P362c: the moving attack was reverted — a swinging body is locked in place
 *  by the authority instead, so only the standing attack clip is needed. */
const CLIP_SPECS: { key: string; name: string; oneShot: boolean }[] = [
  { key: 'idle', name: 'zombie_idle_loop_fit', oneShot: false },
  { key: 'walk', name: 'zombie_walk_fwd_loop_fit', oneShot: false },
  { key: 'attack', name: 'zombie attack_fit', oneShot: true },
  { key: 'death', name: 'zombie death_fit', oneShot: true },
  { key: 'scream', name: 'zombie scream_fit', oneShot: true },
  { key: 'walkAlt', name: 'zombie walk_fit', oneShot: false },
];
const CLIP = { idle: 0, walk: 1, attack: 2, death: 3, scream: 4, walkAlt: 5 } as const;
const CLIP_SECONDS = [1.333, 1.333, 2.533, 2.8, 2.767, 4.0];

const ALIVE_COLOR = new Color(0xb9c4a6);
const DEAD_COLOR = new Color(0x6b6f66);
const HIT_COLOR = new Color(0xff6a52);

/** Pool size. ENEMY_MAX_TOTAL is 1024; headroom covers late corpse despawns. */
export const ENEMY_POOL_CAPACITY = 1400;

interface Assets {
  geometry: any;
  material: any;
  boneTex: DataTexture;
  clipTex: DataTexture;
  clipNames: string[];
}

let shared: Promise<Assets> | null = null;

function loadAssets(): Promise<Assets> {
  if (shared) return shared;
  shared = (async () => {
    const loader = new GLTFLoader();
    const [model, extra] = await Promise.all([
      loader.loadAsync(MODEL_URL),
      loader.loadAsync(EXTRA_URL).catch(() => null),
    ]);

    const clips = new Map<string, any>();
    for (const c of [...model.animations, ...(extra?.animations ?? [])]) clips.set(c.name, c);

    model.scene.updateMatrixWorld(true);
    const rootInv = model.scene.matrixWorld.clone().invert();
    const meshes: any[] = [];
    model.scene.traverse((o: any) => { if (o.isSkinnedMesh) meshes.push(o); });
    if (!meshes.length) throw new Error('zombie GLB has no skinned mesh');

    // Bake each mesh node's bind transform into its vertices. From here on a
    // bone matrix is `rootInv * bone.world * inverse(rootInv * bone.bindWorld)`
    // and acts directly on the baked vertex — no bindMatrix in the shader.
    const parts = meshes.map((mesh) => {
      const g = mesh.geometry.clone();
      g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld));
      return g;
    });
    const geometry = mergeGeometries(parts, false);
    if (!geometry) throw new Error('zombie mesh merge failed');

    // Two influences per vertex is plenty for a stylized zombie and halves the
    // vertex-stage texture reads (16 -> up to 8).
    const si = geometry.getAttribute('skinIndex');
    const sw = geometry.getAttribute('skinWeight');
    for (let i = 0; i < sw.count; i++) {
      const w = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
      const j = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
      let a = 0;
      for (let k = 1; k < 4; k++) if (w[k] > w[a]) a = k;
      let b = (a + 1) % 4;
      for (let k = 0; k < 4; k++) if (k !== a && w[k] > w[b]) b = k;
      const sum = w[a] + w[b] || 1;
      si.setX(i, j[a]); si.setY(i, j[b]); si.setZ(i, 0); si.setW(i, 0);
      sw.setX(i, w[a] / sum); sw.setY(i, w[b] / sum); sw.setZ(i, 0); sw.setW(i, 0);
    }
    si.needsUpdate = true;
    sw.needsUpdate = true;

    geometry.computeBoundingBox();
    const bb = geometry.boundingBox;
    const height = bb.max.y - bb.min.y || 1;
    // P362: 1.75 m — same constant the authority's body-part hit tiers use.
    const scale = ENEMY_HEIGHT / height;
    geometry.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
    geometry.scale(scale, scale, scale);

    const srcMat: any = meshes[0].material;
    const material = new MeshStandardNodeMaterial({
      color: 0xffffff,
      map: srcMat.map ?? null,
      roughness: 0.92,
      metalness: 0,
      side: DoubleSide,
    });

    // A separate skeleton clone is driven by each clip. Nothing here renders.
    const rig: any = cloneSkeleton(model.scene);
    rig.updateMatrixWorld(true);
    let rigMesh: any = null;
    rig.traverse((o: any) => { if (o.isSkinnedMesh && !rigMesh) rigMesh = o; });
    const bones: any[] = rigMesh.skeleton.bones;
    const boneCount = Math.min(BONES, bones.length);
    const bindInv: Matrix4[] = [];
    const reference = meshes[0].skeleton.bones;
    for (let i = 0; i < boneCount; i++) {
      bindInv.push(new Matrix4().multiplyMatrices(rootInv, reference[i].matrixWorld).invert());
    }

    const frames: Float32Array[] = [];
    const metadata: number[] = [];
    let rows = 0;
    const m = new Matrix4();
    const mixer = new AnimationMixer(rig);
    for (const spec of CLIP_SPECS) {
      const clip = clips.get(spec.name);
      if (!clip) { frames.push(new Float32Array(0)); metadata.push(rows, 1, BAKING_FPS, 0); continue; }
      const count = Math.ceil(clip.duration * BAKING_FPS) + 1;
      const arr = new Float32Array(count * boneCount * 16);
      mixer.stopAllAction();
      const action = mixer.clipAction(clip);
      if (spec.oneShot) { action.setLoop(LoopOnce, 1); action.clampWhenFinished = true; }
      action.play();
      for (let f = 0; f < count; f++) {
        mixer.setTime(f / BAKING_FPS);
        rig.updateMatrixWorld(true);
        for (let b = 0; b < boneCount; b++) {
          m.multiplyMatrices(rootInv, bones[b].matrixWorld).multiply(bindInv[b]);
          arr.set(m.elements, (f * boneCount + b) * 16);
        }
      }
      frames.push(arr);
      metadata.push(rows, spec.oneShot ? count : count - 1, BAKING_FPS, spec.oneShot ? 1 : 0);
      rows += count;
    }
    mixer.stopAllAction();

    const boneData = new Float32Array(rows * BONES * 4 * 4);
    for (let c = 0; c < frames.length; c++) {
      const src = frames[c];
      const count = src.length / (boneCount * 16);
      const base = metadata[c * 4];
      for (let f = 0; f < count; f++) {
        for (let b = 0; b < boneCount; b++) {
          const from = (f * boneCount + b) * 16;
          const to = ((base + f) * BONES * 4 + b * 4) * 4;
          boneData.set(src.subarray(from, from + 16), to);
        }
      }
    }
    const boneTex = new DataTexture(boneData, BONES * 4, rows, RGBAFormat, FloatType);
    boneTex.minFilter = NearestFilter;
    boneTex.magFilter = NearestFilter;
    boneTex.wrapS = ClampToEdgeWrapping;
    boneTex.wrapT = ClampToEdgeWrapping;
    boneTex.generateMipmaps = false;
    boneTex.flipY = false;
    boneTex.needsUpdate = true;

    const clipTex = new DataTexture(new Float32Array(metadata), 1, CLIP_SPECS.length, RGBAFormat, FloatType);
    clipTex.minFilter = NearestFilter;
    clipTex.magFilter = NearestFilter;
    clipTex.wrapS = ClampToEdgeWrapping;
    clipTex.wrapT = ClampToEdgeWrapping;
    clipTex.generateMipmaps = false;
    clipTex.flipY = false;
    clipTex.needsUpdate = true;

    return { geometry, material, boneTex, clipTex,
      clipNames: CLIP_SPECS.filter((s) => clips.has(s.name)).map((s) => s.name) };
  })().catch((err) => {
    console.warn('[zombie] GLB load/bake failed:', err);
    throw err;
  });
  return shared;
}

/** World-space vertex position after skinned + instance yaw/translation. */
function skinnedPosition(assets: Assets, withNormal: boolean): any {
  const aXform = attribute('zXform', 'vec4') as any;
  const aAnim = attribute('zAnim', 'vec4') as any;
  const skinIdx = attribute('skinIndex', 'vec4') as any;
  const skinW = attribute('skinWeight', 'vec4') as any;

  return Fn(() => {
    const meta = textureLoad(assets.clipTex as any, ivec2(0, int(aAnim.x)), 0) as any;
    const rowBase = meta.x;
    const count = meta.y;
    const fps = meta.z;
    const oneShot = meta.w;
    const raw = aAnim.y.mul(fps).floor();
    // Loop clips wrap; one-shots clamp to the last baked pose.
    const frame = mix(raw.mod(count), raw.min(count.sub(1)), oneShot);

    const bone = (index: any): any => {
      const col = index.mul(4);
      return mat4(
        textureLoad(assets.boneTex as any, ivec2(int(col), int(rowBase.add(frame))), 0) as any,
        textureLoad(assets.boneTex as any, ivec2(int(col.add(1)), int(rowBase.add(frame))), 0) as any,
        textureLoad(assets.boneTex as any, ivec2(int(col.add(2)), int(rowBase.add(frame))), 0) as any,
        textureLoad(assets.boneTex as any, ivec2(int(col.add(3)), int(rowBase.add(frame))), 0) as any,
      ) as any;
    };

    const p = vec4(positionLocal, 1) as any;
    const acc = bone(uint(skinIdx.x)).mul(p).mul(skinW.x).toVar();
    If(skinW.y.greaterThan(0.0001), () => {
      acc.addAssign(bone(uint(skinIdx.y)).mul(p).mul(skinW.y));
    });
    If(skinW.z.greaterThan(0.0001), () => {
      acc.addAssign(bone(uint(skinIdx.z)).mul(p).mul(skinW.z));
    });
    If(skinW.w.greaterThan(0.0001), () => {
      acc.addAssign(bone(uint(skinIdx.w)).mul(p).mul(skinW.w));
    });

    // The rig faces +Z; game yaw 0 faces -Z. The extra PI aligns them.
    const yaw = aXform.w.add(Math.PI);
    const c = yaw.cos();
    const s = yaw.sin();
    const px = acc.x.mul(c).add(acc.z.mul(s));
    const pz = acc.z.mul(c).sub(acc.x.mul(s));

    if (withNormal) {
      // Dominant bone is enough for lighting; a second read of all four would
      // double the vertex cost for no readable gain at this geometry density.
      const nm = bone(uint(skinIdx.x)).mul(vec4(normalLocal, 0) as any).xyz.normalize() as any;
      normalLocal.assign(vec3(nm.x.mul(c).add(nm.z.mul(s)), nm.y, nm.z.mul(c).sub(nm.x.mul(s))) as any);
    }
    return vec3(px.add(aXform.x), acc.y.add(aXform.y), pz.add(aXform.z)) as any;
  })();
}

interface Slot {
  id: number;
  x: number; y: number; z: number; yaw: number;
  speed: number;
  clip: number;
  clipT: number;
  attackT: number;
  flash: number;
  hue: number;
  deadMix: number;
  active: boolean;
}

export class EnemyFleet {
  readonly group = new Group();
  private mesh: Mesh | null = null;
  private slots: Slot[] = [];
  private slotOf = new Map<number, number>();
  private free: number[] = [];
  private xform!: InstancedBufferAttribute;
  private anim!: InstancedBufferAttribute;
  private tint!: InstancedBufferAttribute;
  private color = new Color();
  private baseColor = new Color();
  private ready = false;
  private failed = false;
  private assetInfo: { height: number; clipNames: string[]; boneRows: number } | null = null;

  constructor(private capacity = ENEMY_POOL_CAPACITY) {
    for (let i = 0; i < capacity; i++) {
      this.slots.push({
        id: -1, x: 0, y: 0, z: 0, yaw: 0, speed: 0,
        clip: CLIP.idle, clipT: 0, attackT: 0, flash: 0, hue: 0, deadMix: 1, active: false,
      });
      this.free.push(capacity - 1 - i);
    }
  }

  async load(): Promise<void> {
    if (this.ready || this.failed) return;
    let assets: Assets;
    try {
      assets = await loadAssets();
    } catch {
      this.failed = true;
      return;
    }

    // WebGPU allows at most 8 vertex buffers. InstancedMesh would add
    // instanceMatrix + instanceColor on top of our 5 skinned attributes and 3
    // instance attributes — 10 and the pipeline fails to compile. A plain Mesh
    // over InstancedBufferGeometry gives the same draw with only 8 buffers.
    const src = assets.geometry;
    const geo = new InstancedBufferGeometry();
    geo.index = src.index;
    for (const name of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) {
      geo.setAttribute(name, src.getAttribute(name));
    }
    geo.instanceCount = this.capacity;
    this.xform = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
    this.anim = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
    this.tint = new InstancedBufferAttribute(new Float32Array(this.capacity * 3).fill(1), 3);
    for (const a of [this.xform, this.anim, this.tint]) a.setUsage(DynamicDrawUsage);
    geo.setAttribute('zXform', this.xform);
    geo.setAttribute('zAnim', this.anim);
    geo.setAttribute('zColor', this.tint);

    const pos = skinnedPosition(assets, true);
    const shadowPos = skinnedPosition(assets, false);
    assets.material.positionNode = pos;
    (assets.material as any).castShadowPositionNode = shadowPos;
    if (assets.material.map) {
      assets.material.colorNode = texture(assets.material.map, uv() as any).rgb.mul(attribute('zColor', 'vec3') as any) as any;
    }

    const mesh = new Mesh(geo, assets.material);
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    for (let i = 0; i < this.capacity; i++) this.xform.setXYZW(i, 0, -1000, 0, 0);
    this.xform.needsUpdate = true;
    this.mesh = mesh;
    this.group.add(mesh);
    src.computeBoundingBox();
    this.assetInfo = {
      height: +(src.boundingBox.max.y - src.boundingBox.min.y).toFixed(3),
      clipNames: assets.clipNames,
      boneRows: assets.boneTex.image.height,
    };
    this.ready = true;
  }

  /** Short-lived flash on an authority-confirmed hit. */
  hit(id: number): void {
    const slot = this.slotOf.get(id);
    if (slot !== undefined) this.slots[slot].flash = 0.18;
  }

  /** Server told us a mob swung; drive the attack clip. */
  attack(id: number): void {
    const slot = this.slotOf.get(id);
    if (slot !== undefined) this.slots[slot].attackT = CLIP_SECONDS[CLIP.attack];
  }

  /** Compile the render + shadow pipelines behind the boot overlay. */
  async warmup(_scene: { add: (o: object) => void; remove: (o: object) => void }): Promise<void> {
    await this.load();
    if (!this.ready) return;
    // Do NOT build a second fleet: the baked geometry/material are shared, and
    // a probe would overwrite the live instance attributes on that geometry.
    // One temporary visible slot in the real pool compiles both pipelines.
    this.xform.setXYZW(0, 0, 0, 0, 0);
    this.anim.setXYZW(0, CLIP.idle, 0, 0, 0);
    this.xform.needsUpdate = true;
    this.anim.needsUpdate = true;
  }

  /** Hide the temporary warmup slot once the pipelines are cached. */
  clearWarmup(): void {
    if (!this.ready) return;
    this.xform.setXYZW(0, 0, -1000, 0, 0);
    this.xform.needsUpdate = true;
  }

  sync(mobs: ReadonlyMap<number, { id: number; x: number; y: number; z: number; yaw: number; alive: boolean }>, dt: number): void {
    if (!this.ready || !this.mesh) return;
    const k = 1 - Math.exp(-dt * 13);

    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active || mobs.has(s.id)) continue;
      s.deadMix += (1 - s.deadMix) * (1 - Math.exp(-dt * 9));
      if (s.deadMix > 0.985) {
        s.active = false;
        this.slotOf.delete(s.id);
        this.free.push(i);
        this.xform.setXYZW(i, 0, -1000, 0, 0);
        continue;
      }
      this.writeSlot(i, dt);
    }

    for (const m of mobs.values()) {
      let slot = this.slotOf.get(m.id);
      if (slot === undefined) {
        const idx = this.free.pop();
        if (idx === undefined) continue;
        slot = idx;
        const s = this.slots[idx];
        s.id = m.id;
        s.x = m.x; s.y = m.y; s.z = m.z;
        s.yaw = m.yaw;
        s.speed = 0;
        s.clip = CLIP.idle;
        s.clipT = ((m.id * 37) % 97) / 97 * CLIP_SECONDS[CLIP.idle];
        s.attackT = 0;
        s.flash = 0;
        s.deadMix = m.alive ? 0 : 1;
        s.hue = ((m.id * 37) % 13) / 13 * 0.09 - 0.045;
        s.active = true;
        this.slotOf.set(m.id, slot);
      }
      const s = this.slots[slot];
      const dx = m.x - s.x;
      const dz = m.z - s.z;
      s.x += dx * k;
      s.y += (m.y - s.y) * k;
      s.z += dz * k;
      s.speed = Math.hypot(dx, dz) * k / Math.max(dt, 0.001);
      if (s.speed > 0.05) {
        const travelYaw = Math.atan2(-dx, -dz);
        let dy = travelYaw - s.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        s.yaw += dy * k;
      } else {
        let dy = m.yaw - s.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        s.yaw += dy * k;
      }
      s.deadMix += ((m.alive ? 0 : 1) - s.deadMix) * (1 - Math.exp(-dt * 9));
      this.writeSlot(slot, dt);
    }

    this.xform.needsUpdate = true;
    this.anim.needsUpdate = true;
    this.tint.needsUpdate = true;
  }

  private writeSlot(i: number, dt: number): void {
    const s = this.slots[i];
    s.attackT = Math.max(0, s.attackT - dt);
    s.flash = Math.max(0, s.flash - dt);

    let clip: number = CLIP.idle;
    let rate = 1;
    if (s.deadMix > 0.02) {
      clip = CLIP.death;
    } else if (s.attackT > 0) {
      // P362c: standing attack only. The authority plants the body for the
      // whole swing (ENEMY_ATTACK_ANIM_SECONDS), so a mob that shows this clip
      // is not walking away mid-animation.
      clip = CLIP.attack;
    } else if (s.speed > 0.28) {
      clip = CLIP.walk;
      rate = Math.min(1.35, Math.max(0.6, s.speed / 1.15));
    }
    if (clip !== s.clip) {
      s.clip = clip;
      // Re-entering a loop keeps a per-id offset so a crowd does not march in
      // lockstep. One-shots always start from their first frame.
      s.clipT = clip === CLIP.idle || clip === CLIP.walk
        ? ((s.id * 37) % 97) / 97 * CLIP_SECONDS[clip]
        : 0;
    }
    s.clipT += dt * rate;
    if (s.clipT > 60) s.clipT = 0;

    this.xform.setXYZW(i, s.x, s.y, s.z, s.yaw);
    this.anim.setXYZW(i, s.clip, s.clipT, 0, 0);

    this.baseColor.copy(s.deadMix > 0.5 ? DEAD_COLOR : ALIVE_COLOR);
    this.baseColor.offsetHSL(s.hue, 0, 0);
    const flashMix = s.flash > 0 ? Math.min(1, s.flash / 0.18) : 0;
    this.color.copy(this.baseColor).lerp(HIT_COLOR, flashMix);
    this.tint.setXYZ(i, this.color.r, this.color.g, this.color.b);
  }

  get count(): number { return this.slotOf.size; }
  get size(): number { return this.slotOf.size; }
  /** QA: baked height/clip inventory, so probes do not have to guess. */
  get info(): { height: number; clipNames: string[]; boneRows: number } | null { return this.assetInfo; }

  /** QA parity with the pre-instanced per-enemy Map. */
  values(): IterableIterator<{ id: number; x: number; y: number; z: number; alive: boolean }> {
    const out: { id: number; x: number; y: number; z: number; alive: boolean }[] = [];
    for (const s of this.slots) {
      if (!s.active) continue;
      out.push({ id: s.id, x: s.x, y: s.y, z: s.z, alive: s.deadMix < 0.5 });
    }
    return out.values();
  }
}
