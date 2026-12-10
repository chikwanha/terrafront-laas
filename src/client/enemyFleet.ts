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
 * LOD: the man's body is an offline meshoptimizer pass (24,960 -> 4,690
 * vertices) that keeps skinning; the two women are the owner's exports as-is.
 * That is what makes 1 024 animated bodies affordable. Bodies ship NO clips:
 * `src/shared/motions.js` is the animation library and `zombiePose.js` retargets
 * it onto each rig at load time (P389).
 */
import {
  ClampToEdgeWrapping,
  BackSide,
  Color,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  FloatType,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  NearestFilter,
  Quaternion,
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
  uniform,
  uv,
  vec3,
  vec4,
} from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BufferAttribute } from 'three/webgpu';
import { xraySettings } from './occlusion.js';
import {
  ENEMY_ATTACK_ANIM_SECONDS, ENEMY_BODIES, ENEMY_CLIP,
  ENEMY_FALL_SECONDS, ENEMY_FALL_YAW_SPREAD,
  ENEMY_MOVE_EPSILON, ENEMY_SPRINT_MIN, ENEMY_TURN_RATE, enemyBodyIndex,
  enemyBodyScale, idNoise, wrapAngle,
} from '../shared/enemies.js';
import {
  MOTIONS, MOTION_KEYS, SLOT_CLIPS, enemyMotion,
} from '../shared/motions.js';
import {
  framePose, linkRig, makeSampler, makeTarget,
  loadMotionRigs, measureGroundSpeed,
} from '../shared/zombiePose.js';

/**
 * P389: three bodies, one motion library.
 *
 * Every body is baked from the SAME motion GLBs through `zombiePose.js`'s
 * retarget, so a clip edit is a file swap and the three rigs cannot drift apart.
 * The bodies ship no clips of their own any more (`body_man.glb` is the owner's
 * `zombie_man_1.glb` decimated by `tools/make-body-lod.mjs`, the two women are
 * his exports verbatim).
 */
const BODY_URLS = [
  '/models/zombie/body_man.glb',
  '/models/zombie/body_woman_1.glb',
  '/models/zombie/body_woman_2.glb',
];
const BODY_RIGS: ('man' | 'woman')[] = ['man', 'woman', 'woman'];
const BAKING_FPS = 15;

/**
 * The four ROLES of the state machine — idle / walk / attack / death — and
 * nothing else. P390: a role is no longer a clip index. A role is a POOL, and
 * each mob stores the pool index it picked (`enemyMotion(id)`, salted by role)
 * in `slot.cIdle .. slot.cDeath`. Every comparison below that asks "is this the
 * walk clip" goes through those fields, never through `ROLE`.
 */
const ROLE = ENEMY_CLIP;
/** P389: crossfade length, seconds. Every clip change (idle->walk, walk->attack,
 *  anything->death) is a fade between two baked poses instead of a hard cut — the
 *  "各动画衔接会跳" the owner reported. 0.22 s is long enough to hide a pose
 *  difference, short enough that an attack still feels instant. */
const FADE_SECONDS = 0.22;

const ALIVE_COLOR = new Color(0xb9c4a6);
const DEAD_COLOR = new Color(0x6b6f66);
/**
 * P372: the hit flash. It used to tint the whole body a saturated orange for
 * 0.18 s — the same read as the old ember spark, and at night it made every hit
 * look like the zombie had caught fire. Blood now carries the impact, so this
 * is only a short dark-red confirmation: 0.1 s at just over half strength.
 */
const HIT_COLOR = new Color(0xc9412c);
const HIT_FLASH_SECONDS = 0.1;
const HIT_FLASH_STRENGTH = 0.55;

/** Pool size. ENEMY_MAX_TOTAL is 1024; headroom covers late corpse despawns. */
export const ENEMY_POOL_CAPACITY = 1400;

/**
 * P410 — x-ray silhouettes. A body whose overhead view is under canopy (and
 * which the PLAYER can still see) is drawn twice more with the depth test off:
 * a slightly inflated back-face shell (the ring) plus a translucent front-face
 * fill (the ghost), both in one flat colour. Same skinned position node, same
 * instance buffers — the per-instance strength rides `zColor.w`, so a slot
 * write is all it takes and unflagged bodies cost only discarded fragments.
 */
const ENEMY_XRAY_COLOR = '#ff5a48';
const XRAY_SHELL_ALPHA = 0.9;
const xrayShellAlpha = uniform(XRAY_SHELL_ALPHA);
const xrayFillAlpha = uniform(0.3);
/** Radial inflate factor about the body's mid-height axis (1 = as authored). */
const xrayInflate = uniform(1.06);

/** Push the F1 knobs into the shaders. Called by the panel and at boot. */
export function syncEnemyXrayUniforms(): void {
  const s = xraySettings;
  (xrayShellAlpha as unknown as { value: number }).value = XRAY_SHELL_ALPHA;
  (xrayFillAlpha as unknown as { value: number }).value = s.fill;
  (xrayInflate as unknown as { value: number }).value = 1 + s.width;
}

/** P387: one drawable slice of a variant — all meshes that shared a source
 *  material, merged. A body ships 1..n of these; each gets its own draw call
 *  over the variant's shared instance attributes. */
interface Part {
  geometry: any;
  material: any;
}

interface Assets {
  /** P376: this rig's bone count (54 man / 71 woman) — the bone texture is
   *  sized per rig, not by a global constant. */
  boneCount: number;
  /** All parts merged. CPU bone-bounds queries only; never drawn. */
  geometry: any;
  /** Per-material slices that are actually drawn. */
  parts: Part[];
  boneTex: DataTexture;
  clipTex: DataTexture;
  /** P390: authored length of every POOL clip, seconds. Indexed by pool index
   *  (`MOTION_KEYS`), which is also the row of `clipTex` and the value the
   *  instance attribute carries — one index space, no per-role translation. */
  motionSeconds: number[];
  /** P390: which motion key each pool index is (diagnostics only). */
  motionNames: string[];
  /** P390: one-shot (clamps on its last frame) per pool index. */
  motionOneShot: boolean[];
  /** P431: one-shot clamp time per pool index, seconds. 0 = use the clip's
   *  authored length. Death clips hold at their lowest baked frame because the
   *  GLB's last frame is the standing bind pose. */
  motionHold: number[];
  /** P389: measured ground speed of each pool clip, in BIND units per second —
   *  following the feet (`measureGroundSpeed`). Non-locomotion clips are 0. The
   *  playback rate is `moveSpeed / (ground * drawnScale)`, which is the whole
   *  foot-planting contract; it is read at the mob's OWN walk index, because two
   *  mobs of the same body may now be walking with different clips. */
  motionGround: number[];
  /** P372: bind->posed normalisation, applied after skinning in the shader. */
  uScale: any;
  uOffset: any;
  /** Tallest posed frame in bind space, metres (the normalisation reference). */
  posedHeight: number;
  /** P376: tallest frame AFTER normalisation — the drawn ceiling. */
  maxDrawnHeight: number;
  /** Height the T-pose (bind pose) is drawn at after normalisation, metres.
   *  P378: this IS the model's bind height (man 1.834 m, woman 1.733 m), i.e.
   *  the number a modelling tool reports. P386: the drawn idle is shorter than
   *  this because the idle clip is a crouch — that is not a scale error. */
  standingHeight: number;
  /** P420: the still-loaded GLTF scene + its skeleton, so `ragdoll.ts` can build
   *  independent SkinnedMeshes that share this body's geometry and bone order.
   *  Nothing else reads it — the instanced fleet draws from `parts`. */
  scene: any;
  skeleton: any;
  /** P420: first bone-texture row and frame count of each POOL clip, so a
   *  corpse can be frozen on `clip` at `time` without re-baking anything. */
  motionRowBase: number[];
  motionRowCount: number[];
  /** P422: BIND-space bone world matrices (`rootInv * bone.matrixWorld`), in
   *  skeleton order. `skin = boneWorld * bindWorld` is what turns a solver pose
   *  back into the skin matrices the vertex shader multiplies, and skin * bindWorld
   *  -1 recovers the bone world of a baked frame. */
  bindWorld: Matrix4[];
  /** P422: bone parent index in skeleton order, -1 for roots. The ragdoll's joint
   *  chain is this array, filtered to the capsule bones. */
  boneParent: Int32Array;
  /** P422: which name map `ENEMY_HIT_CAPSULE_SPEC` resolves against. */
  rig: 'man' | 'woman';
}

let shared: Promise<Assets[]> | null = null;

/** P376: one instanced draw per body type. Each variant owns its own instance
 *  attributes; a mob's slot stores which variant and which local index it uses. */
interface Variant {
  assets: Assets;
  /** One per part, all sharing xform/anim/tint. */
  geos: InstancedBufferGeometry[];
  xform: InstancedBufferAttribute;
  anim: InstancedBufferAttribute;
  tint: InstancedBufferAttribute;
  free: number[];
  /** Highest local index ever handed out — bounds the vertex shader's work. */
  high: number;
}

/**
 * P372: `m` with its scale removed (rotation + translation only). See the note
 * at the bake site — a skinned mesh node's transform must not scale its own
 * geometry, because the bone matrices are authored in the skeleton's space.
 */
function offlineNodeTransform(m: Matrix4, out: Matrix4): Matrix4 {
  const p = new Vector3();
  const q = new Quaternion();
  const s = new Vector3();
  m.decompose(p, q, s);
  return out.compose(p, q, new Vector3(1, 1, 1));
}

/**
 * P389: bake one body from the shared motion library.
 *
 * What this does not do any more, compared with P387: it never plays a clip on
 * the body itself. Every clip is evaluated on its SOURCE rig (the 71-bone
 * motion skeleton) and resampled onto this body's bones by `zombiePose.js`, so
 * a Mixamo rig and two differently-scaled UE rigs all read the same files.
 */
function loadAssets(kind: number, motions: Map<string, any>): Promise<Assets> {
  return (async () => {
    const loader = new GLTFLoader();
    const body = ENEMY_BODIES[enemyBodyIndex(kind)];
    const model = await loader.loadAsync(BODY_URLS[enemyBodyIndex(kind)]);

    model.scene.updateMatrixWorld(true);
    const rootInv = model.scene.matrixWorld.clone().invert();
    const meshes: any[] = [];
    model.scene.traverse((o: any) => { if (o.isSkinnedMesh) meshes.push(o); });
    if (!meshes.length) throw new Error('zombie GLB has no skinned mesh');

    // Bake each mesh node's bind transform into its vertices. From here on a
    // bone matrix is `rootInv * bone.world * inverse(rootInv * bone.bindWorld)`
    // and acts directly on the baked vertex — no bindMatrix in the shader.
    //
    // P372: the SCALE of the skinned mesh node is dropped, not baked. This GLB
    // ships its body nodes at scale 1.24 while the skeleton is at 1.0, and the
    // glTF spec is explicit that a skinned mesh node's own transform must be
    // ignored — the skeleton owns the pose. Baking it in (the old behaviour)
    // fed bone matrices that live in a 1.0-space a body 24 % too large, so every
    // joint displaced its geometry 24 % too far: measured, the arms swung out to
    // a 1.52 m span instead of 0.94 m. That deformation is what the hit boxes
    // were being compared against.
    // P387: GROUP BY MATERIAL. A body can be several skinned meshes with several
    // albedos (both women are); merging them into one geometry and keeping
    // `meshes[0].material` paints every part with the first part's atlas. Each
    // material gets its own draw call over the SAME instance attributes.
    const byMat = new Map<string, { srcMat: any; geoms: any[] }>();
    for (const mesh of meshes) {
      const g = mesh.geometry.clone();
      const world = new Matrix4();
      offlineNodeTransform(mesh.matrixWorld, world);
      g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, world));
      if (!g.index) {
        // mergeGeometries needs a common indexed layout.
        const n = g.getAttribute('position').count;
        const idx = new Uint32Array(n);
        for (let i = 0; i < n; i++) idx[i] = i;
        g.setIndex(new BufferAttribute(idx, 1));
      }
      const key = mesh.material?.uuid ?? 'none';
      let entry = byMat.get(key);
      if (!entry) { entry = { srcMat: mesh.material, geoms: [] }; byMat.set(key, entry); }
      entry.geoms.push(g);
    }

    // Two influences per vertex is plenty for a stylized zombie and halves the
    // vertex-stage texture reads (16 -> up to 8). Done per part, then merged.
    const compressSkin = (g: any) => {
      const si = g.getAttribute('skinIndex');
      const sw = g.getAttribute('skinWeight');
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
    };

    const parts: Part[] = [];
    for (const { srcMat, geoms } of byMat.values()) {
      const g = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
      if (!g) throw new Error('zombie part merge failed');
      compressSkin(g);
      g.computeBoundingBox();
      parts.push({
        geometry: g,
        material: new MeshStandardNodeMaterial({
          color: 0xffffff,
          map: srcMat?.map ?? null,
          normalMap: srcMat?.normalMap ?? null,
          roughness: srcMat?.roughness ?? 0.92,
          metalness: 0,
          side: DoubleSide,
        }),
      });
    }

    // One merged copy stays around for the CPU-side bounds queries (bind height,
    // tallest posed frame). It is never drawn.
    const geometry = parts.length === 1 ? parts[0].geometry : mergeGeometries(parts.map((p) => p.geometry), false);
    if (!geometry) throw new Error('zombie mesh merge failed');
    geometry.computeBoundingBox();

    // P389: the bone axis of the bone texture must be the SKELETON's order,
    // because `skinIndex` addresses that array. (Traversal order is not
    // guaranteed to match the skin's joint list.)
    const skeletonBones: any[] = meshes[0].skeleton.bones;
    const target = makeTarget(model.scene, rootInv, skeletonBones,
      { rig: BODY_RIGS[enemyBodyIndex(kind)], height: body.bindHeight });
    const boneCount = target.boneCount;

    const frames: Float32Array[] = [];
    const metadata: number[] = [];
    const motionSeconds: number[] = [];
    const motionNames: string[] = [];
    const motionOneShot: boolean[] = [];
    const motionHold: number[] = [];
    const motionGround: number[] = [];
    const motionRowBase: number[] = [];
    const motionRowCount: number[] = [];
    let rows = 0;
    // P390: bake the WHOLE pool, in pool order, for every body. Two reasons:
    // the clip index lives in a per-instance attribute, so a mob can only be
    // given one of these rows; and the table has to line up with `hitcaps.bin`
    // (HBC6), which is written in this same order by the offline bake.
    for (let ci = 0; ci < MOTION_KEYS.length; ci++) {
      const key = MOTION_KEYS[ci];
      const def = MOTIONS[key];
      const src = motions.get(key);
      if (!src) throw new Error(`motion "${key}" was not loaded`);
      const links = linkRig(target, src, BODY_RIGS[enemyBodyIndex(kind)]);
      const sampler = makeSampler(target, src, links);
      motionNames.push(key);
      motionSeconds.push(src.duration);
      motionOneShot.push(!def.loop);
      motionHold.push(typeof (def as any).hold === 'number' && (def as any).hold > 0
        ? Math.min((def as any).hold, src.duration) : 0);
      // P405: sprint clips carry a ground speed too (per-clip stride).
      motionGround.push(def.slot === 'walk' || def.slot === 'stride' || def.slot === 'sprint'
        ? measureGroundSpeed(src, target, links, sampler).speed
        : 0);
      const count = Math.ceil(src.duration * BAKING_FPS) + 1;
      const arr = new Float32Array(count * boneCount * 16);
      const stride = boneCount * 16;
      for (let f = 0; f < count; f++) {
        // `framePose` writes the skin matrices the vertex shader multiplies:
        // skin = [Rd · R_bind | p] · IBM, per bone, in skeleton order.
        framePose(src, target, links, sampler, f / BAKING_FPS,
          arr.subarray(f * stride, (f + 1) * stride));
      }
      frames.push(arr);
      metadata.push(rows, src.loop ? count - 1 : count, BAKING_FPS, src.loop ? 0 : 1);
      motionRowBase.push(rows);
      motionRowCount.push(count);
      rows += count;
    }
    const boneData = new Float32Array(rows * boneCount * 4 * 4);
    for (let c = 0; c < frames.length; c++) {
      const src = frames[c];
      const count = src.length / (boneCount * 16);
      const base = metadata[c * 4];
      for (let f = 0; f < count; f++) {
        for (let b = 0; b < boneCount; b++) {
          const from = (f * boneCount + b) * 16;
          const to = ((base + f) * boneCount * 4 + b * 4) * 4;
          boneData.set(src.subarray(from, from + 16), to);
        }
      }
    }
    const boneTex = new DataTexture(boneData, boneCount * 4, rows, RGBAFormat, FloatType);
    boneTex.minFilter = NearestFilter;
    boneTex.magFilter = NearestFilter;
    boneTex.wrapS = ClampToEdgeWrapping;
    boneTex.wrapT = ClampToEdgeWrapping;
    boneTex.generateMipmaps = false;
    boneTex.flipY = false;
    boneTex.needsUpdate = true;

    // P390: one row per POOL clip — the shader indexes this with `zAnim.x`.
    const clipTex = new DataTexture(new Float32Array(metadata), 1, MOTION_KEYS.length, RGBAFormat, FloatType);
    clipTex.minFilter = NearestFilter;
    clipTex.magFilter = NearestFilter;
    clipTex.wrapS = ClampToEdgeWrapping;
    clipTex.wrapT = ClampToEdgeWrapping;
    clipTex.generateMipmaps = false;
    clipTex.flipY = false;
    clipTex.needsUpdate = true;

    // P378 (owner: "建模软件里量到的 2.27 m 才是我要的默认"). A modelling
    // tool shows the GLB's BIND pose, but the game always renders an ANIMATION
    // frame: the crouched idle is only 1.403 / 1.593 m against a 1.834 / 1.733 m
    // T-pose. P377 left uScale at 1, so the owner still saw a body smaller than
    // the file.
    //
    // P386 (owner: "身高 1.7–1.8 m 随机，以 T-pose 为准"): the denominator is the
    // BIND bbox, not the idle frame. P378 divided by the idle frame, which means
    // its "target height" was really the crouched height — a 2.274 m target drew
    // a 2.97 m T-pose. Dividing by the bind bbox makes `targetHeight` mean
    // exactly what a modelling tool reports, and the per-body roll (a uniform
    // multiplier in the instance attribute) then scales the drawn body AND its
    // baked hit capsules by the same number.
    // Scale/offset are applied AFTER skinning — the only correct order: a bone
    // matrix maps bind-space metres, so feeding it a scaled vertex shifts joints.
    const frameCount = Math.max(1, Math.floor(boneData.length / (boneCount * 16)));
    let tallestRaw = 0;
    for (let row = 0; row < frameCount; row++) {
      const b = skinnedBounds(geometry, boneData, row, boneCount, boneCount);
      const h = b.maxY - b.minY;
      if (h > tallestRaw) tallestRaw = h;
    }
    const row0 = metadata[0];
    const pose = skinnedBounds(geometry, boneData, row0, boneCount, boneCount);
    const bindBox = geometry.boundingBox;
    const bindHeight = Math.max(1e-3, bindBox.max.y - bindBox.min.y);
    const scaleValue = body.bindHeight / bindHeight;
    // shader: n = skinned * uScale + uOffset — ground/centre AFTER scaling.
    const nOffset = new Vector3(
      -((pose.minX + pose.maxX) * 0.5) * scaleValue,
      -pose.minY * scaleValue,
      -((pose.minZ + pose.maxZ) * 0.5) * scaleValue,
    );
    const uScale = uniform(scaleValue);
    const uOffset = uniform(nOffset);

    const standingHeight = body.bindHeight;
    const posedHeight = tallestRaw * scaleValue;
    return { boneCount, geometry, parts, boneTex, clipTex,
      motionSeconds, motionNames, motionOneShot, motionHold, motionGround,
      motionRowBase, motionRowCount,
      scene: model.scene, skeleton: meshes[0].skeleton,
      bindWorld: target.bindWorld, boneParent: target.parent,
      rig: BODY_RIGS[enemyBodyIndex(kind)],
      uScale, uOffset,
      posedHeight, standingHeight,
      maxDrawnHeight: posedHeight };
  })().catch((err) => {
    console.warn('[zombie] GLB load/bake failed:', err);
    throw err;
  });
}

function loadAll(): Promise<Assets[]> {
  if (!shared) {
    shared = (async () => {
      const loader = new GLTFLoader();
      // One copy of each motion, shared by all three bodies.
      const motions = await loadMotionRigs((url) => loader.loadAsync(url));
      return Promise.all(ENEMY_BODIES.map((_, i) => loadAssets(i + 1, motions)));
    })().catch((err) => {
      console.warn('[zombie] one of the body GLBs failed:', err);
      throw err;
    });
  }
  return shared;
}

/**
 * P372: bbox of a POSED frame, in bind space, computed on the CPU.
 *
 * The fleet used to normalise off the geometry's bind bbox — a T-pose 2.27 m
 * tall with the arms straight out. The drawn idle body is only ~1.71 m in that
 * space, so normalising off it shrank every zombie: the crown sat far BELOW
 * the authority's head volume. Measuring one baked frame (idle frame 0) gives
 * the silhouette the player actually sees. P377: no normalisation at all —
 * P378: this raw frame is the DENOMINATOR of the scale that lifts the standing
 * body to the model's bind-pose height (what a modelling tool displays).
 */
function skinnedBounds(
  geometry: any,
  boneData: Float32Array,
  row: number,
  boneCount: number,
  stride: number,
) {
  const p = geometry.getAttribute('position');
  const si = geometry.getAttribute('skinIndex');
  const sw = geometry.getAttribute('skinWeight');
  let minX = Infinity; let maxX = -Infinity;
  let minY = Infinity; let maxY = -Infinity;
  let minZ = Infinity; let maxZ = -Infinity;
  for (let i = 0; i < p.count; i++) {
    const px = p.getX(i); const py = p.getY(i); const pz = p.getZ(i);
    let x = 0; let y = 0; let z = 0;
    for (let k = 0; k < 4; k++) {
      const w = k === 0 ? sw.getX(i) : k === 1 ? sw.getY(i) : k === 2 ? sw.getZ(i) : sw.getW(i);
      if (w <= 0) continue;
      const b = k === 0 ? si.getX(i) : k === 1 ? si.getY(i) : k === 2 ? si.getZ(i) : si.getW(i);
      if (b >= boneCount) continue;
      const o = (row * stride * 4 + b * 4) * 4;
      x += (boneData[o] * px + boneData[o + 4] * py + boneData[o + 8] * pz + boneData[o + 12]) * w;
      y += (boneData[o + 1] * px + boneData[o + 5] * py + boneData[o + 9] * pz + boneData[o + 13]) * w;
      z += (boneData[o + 2] * px + boneData[o + 6] * py + boneData[o + 10] * pz + boneData[o + 14]) * w;
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

/**
 * World-space vertex position after skinning + instance yaw/translation.
 *
 * P389: this now spends two poses per vertex when — and only when — the body is
 * mid-transition. `zAnim.z` packs `clipIndex + fade` into one lane (integer part
 * = the clip being faded OUT, fraction = the remaining weight), so a steady
 * state costs exactly what it did before: the second sample sits behind an
 * `If(fade > 0)`, which is uniform across a whole instance and therefore
 * nearly free when nobody is fading.
 *
 * Why blend at all: switching clips by swapping the sampled frame is a hard cut
 * between two unrelated poses — "各动画衔接会跳". Blending the two skinned
 * positions is the cheapest correct answer here: mixing rigid matrices would
 * need 8 more texture fetches per bone, mixing the resulting positions needs the
 * same fetches but no per-bone algebra, and over a 0.22 s window the difference
 * is invisible.
 */
function skinnedPosition(assets: Assets, withNormal: boolean): any {
  const aXform = attribute('zXform', 'vec4') as any;
  const aAnim = attribute('zAnim', 'vec4') as any;
  const skinIdx = attribute('skinIndex', 'vec4') as any;
  const skinW = attribute('skinWeight', 'vec4') as any;

  return Fn(() => {
    const contact = aAnim.z as any;
    const oldClipF = contact.floor();
    /** 0 → 0.999, never 1: `writeSlot` caps it, because a weight of exactly 1
     *  would roll `floor` onto the NEXT clip and the first frame of every fade
     *  would read the wrong table row (or fall off the end for death). */
    const fadeW = contact.sub(oldClipF);
    /** Clip being drawn now. Its fractional part carries the faded-out clip's
     *  phase — per-instance state the shader has no other lane for. */
    const clipNew = aAnim.x.floor() as any;
    const oldPhase = aAnim.x.sub(clipNew).mul(4) as any;

    /** Frame row of `clip` sampled at `time` seconds. */
    const rowOf = (clip: any, time: any, meta: any): any => {
      const raw = time.mul(meta.z).floor();
      // Loop clips wrap; one-shots clamp to the last baked pose.
      return meta.x.add(mix(raw.mod(meta.y), raw.min(meta.y.sub(1)), meta.w));
    };
    const metaOf = (clip: any): any => textureLoad(assets.clipTex as any, ivec2(0, int(clip)), 0) as any;

    const metaNew = metaOf(clipNew);
    const rowNew = rowOf(clipNew, aAnim.y, metaNew);

    const boneAt = (row: any, index: any): any => {
      const col = index.mul(4);
      return mat4(
        textureLoad(assets.boneTex as any, ivec2(int(col), int(row)), 0) as any,
        textureLoad(assets.boneTex as any, ivec2(int(col.add(1)), int(row)), 0) as any,
        textureLoad(assets.boneTex as any, ivec2(int(col.add(2)), int(row)), 0) as any,
        textureLoad(assets.boneTex as any, ivec2(int(col.add(3)), int(row)), 0) as any,
      ) as any;
    };

    const p = vec4(positionLocal, 1) as any;
    /** Skinned position at one baked row. Two influences at most — see
     *  `compressSkin`; the z/w branches stay for un-compressed previews. */
    const skinAt = (row: any): any => {
      const bone = (index: any): any => boneAt(row, index);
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
      return acc;
    };

    const acc = skinAt(rowNew) as any;

    // The old clip's phase is SHIPPED (`zAnim.x` fraction), not derived from the
    // new clock: deriving it only looked right for loop→loop, and even there it
    // silently restarted the stride at phase 0 whenever the new clip was a
    // one-shot — the "衔接会跳" the crossfade was supposed to remove. A fade out
    // of a one-shot holds its last frame (1e6 clamps through `rowOf`).
    If(fadeW.greaterThan(0.001), () => {
      const metaOld = metaOf(oldClipF);
      const oldLen = metaOld.y.div(metaOld.z.add(0.0001));
      const oldTime = mix(oldPhase.mul(oldLen), float(1e6), metaOld.w);
      acc.assign(mix(acc, skinAt(rowOf(oldClipF, oldTime, metaOld)), fadeW));
    });

    // P372: normalise HERE, after the bones, never before them.
    // P386: `aAnim.w` carries the per-body height roll (1 = that variant's bind
    // size). A uniform factor on the already-normalised point keeps the feet on
    // the ground — uOffset puts the sole at y = 0 and 0 × k stays 0 — while the
    // authority multiplies the same k into its baked hit capsules.
    const n = vec3(acc.x, acc.y, acc.z).mul(assets.uScale).add(assets.uOffset).mul(aAnim.w) as any;

    // The rig faces +Z; game yaw 0 faces -Z. The extra PI aligns them.
    const yaw = aXform.w.add(Math.PI);
    const c = yaw.cos();
    const s = yaw.sin();
    const px = n.x.mul(c).add(n.z.mul(s));
    const pz = n.z.mul(c).sub(n.x.mul(s));

    if (withNormal) {
      // Dominant bone is enough for lighting; a second read of all four would
      // double the vertex cost for no readable gain at this geometry density.
      const nmAt = (row: any): any =>
        boneAt(row, uint(skinIdx.x)).mul(vec4(normalLocal, 0) as any).xyz.normalize() as any;
      const nm = nmAt(rowNew).toVar();
      If(fadeW.greaterThan(0.001), () => {
        const metaOld = metaOf(oldClipF);
        const oldLen = metaOld.y.div(metaOld.z.add(0.0001));
        const oldTime = mix(oldPhase.mul(oldLen), float(1e6), metaOld.w);
        nm.assign(mix(nm, nmAt(rowOf(oldClipF, oldTime, metaOld)), fadeW));
      });
      normalLocal.assign(vec3(nm.x.mul(c).add(nm.z.mul(s)), nm.y, nm.z.mul(c).sub(nm.x.mul(s))) as any);
    }
    return vec3(px.add(aXform.x), n.y.add(aXform.y), pz.add(aXform.z)) as any;
  })();
}

interface Slot {
  id: number;
  /** P376: which GLB draws this body and its index in that variant's pool. */
  variant: number;
  local: number;
  kind: number;
  x: number; y: number; z: number; yaw: number;
  speed: number;
  /** P389: playback clock of the locomotion clip, eased toward
   *  `speed / (groundSpeed * scale)` so a gait change reads as an acceleration
   *  instead of a cadence pop. */
  rate: number;
  /** P389: crossfade state. `fadeOld` is the clip being faded out, `fadeT` the
   *  seconds left of `FADE_SECONDS`, `fadePhase` the normalised phase that clip
   *  was frozen at when the switch happened. Packed into `zAnim.z` as
   *  `fadeOld + fadeT / FADE_SECONDS` (capped below 1) and into `zAnim.x`'s
   *  fraction as `fadePhase * 0.25`. */
  fadeOld: number;
  fadeT: number;
  fadePhase: number;
  /** P387: last position this slot received FROM THE WIRE, plus the clock at
   *  which it arrived. Speed is measured between these, never from the
   *  interpolation gap (see the note at the measurement site). */
  netX: number; netZ: number; netT: number;
  /** P390: the pool clip this mob plays in each role. Chosen once from the id
   *  (`enemyMotion`), never from the body — two men can idle differently. */
  cIdle: number;
  cWalk: number;
  cSprint: number;
  cAttack: number;
  cDeath: number;
  /** P390: this mob's own attack clip length, seconds. The authority's lock
   *  window is mapped onto it, so a 1.8 s swing and a 3.4 s swing both read as
   *  one committed swing while the drawn playback differs. */
  attackDur: number;
  /** Pool index currently drawn (see `skinnedPosition`) and its seconds. */
  clip: number;
  clipT: number;
  /** P367: remaining lock time reported by the authority — the ONE clock the
   *  attack phase is derived from. */
  attackT: number;
  /** P367: last swing id accepted, so a duplicate packet cannot restart a
   *  clip that is already playing. */
  attackSeq: number;
  flash: number;
  hue: number;
  deadMix: number;
  /** P386: per-body drawn-size multiplier (1 = the variant's bind size). Same
   *  number the authority stamps on the mob — derived from the id, not sent. */
  scale: number;
  /** P394: top-down occlusion factor, 0..1. Multiplied into the drawn scale so
   *  a body the player cannot see collapses (and its shadow with it) without
   *  touching `scale` — the hit-box overlay keeps the real capsules. */
  hide: number;
  /** P410: x-ray silhouette strength, 0..1, written into `zColor.w`. */
  xray: number;
  /** P420: this death's roll-away. `fallYaw` is the heading the corpse settles
   *  on (absolute, captured at the tick the dead flag arrives), `fallT` the 0..1
   *  progress of the roll, `deadSeen` the latch that makes the roll happen once
   *  per death instead of every frame. Cleared when the slot is reused. */
  fallYaw: number;
  fallT: number;
  deadSeen: boolean;
  /** P420: 1 = this instance is drawn, 0 = a ragdoll body has taken the corpse
   *  over. Multiplied into the drawn scale next to `hide`, so it collapses the
   *  instance without touching the slot's position — a top-down occlusion pass
   *  writing `hide` cannot resurrect it. */
  ghost: number;
  active: boolean;
}

/** One interpolated slot as the QA overlay sees it. `bodyScale` is the P386
 *  per-body height roll, so the wireframe capsules are drawn on the same body
 *  the GPU is drawing. */
/** P391: a solid body for `blockOutOfMobs` — position and ground height only. */
export interface Blocker {
  x: number;
  y: number;
  z: number;
}

export interface DebugSlot {
  id: number; x: number; y: number; z: number; yaw: number; kind: number;
  deadMix: number; clip: number; clipT: number; bodyScale: number;
  /** P394: occlusion factor written into the drawn scale this frame (1 = full). */
  hide: number;
}

export class EnemyFleet {
  readonly group = new Group();
  private variants: Variant[] = [];
  private slots: Slot[] = [];
  /** P412: per-variant "an instance attribute was written this frame" flags.
   *  Re-uploading a whole buffer because SOME slot moved was the old behaviour;
   *  a variant nobody wrote to now uploads nothing. */
  private readonly dirty = new Uint8Array(32);
  private slotOf = new Map<number, number>();
  private free: number[] = [];
  private color = new Color();
  private baseColor = new Color();
  private ready = false;
  private failed = false;
  /** P410: the shell/fill meshes, gated as a group by `xrayOn`. */
  private xrayMeshes: Mesh[] = [];
  private xrayOn = false;
  /** P387: monotonic clock (seconds) for packet-to-packet speed measurement. */
  private elapsed = 0;
  private assetInfo: {
    height: number;
    maxHeight: number;
    clipNames: string[];
    boneRows: number;
    variants: { height: number; maxHeight: number; boneRows: number; clipNames: string[] }[];
  } | null = null;
  /** Authority lock window for one swing (mirrors ENEMY_ATTACK_ANIM_SECONDS). */
  private readonly attackWindow = ENEMY_ATTACK_ANIM_SECONDS;

  constructor(private capacity = ENEMY_POOL_CAPACITY) {
    for (let i = 0; i < capacity; i++) {
      this.slots.push({
        id: -1, variant: 0, local: -1, kind: 1,
        x: 0, y: 0, z: 0, yaw: 0, speed: 0, rate: 1, fadeOld: 0, fadeT: 0, fadePhase: 0,
        cIdle: SLOT_CLIPS.idle[0] ?? 0, cWalk: SLOT_CLIPS.walk[0] ?? 0,
        cSprint: SLOT_CLIPS.sprint[0] ?? 0,
        cAttack: SLOT_CLIPS.attack[0] ?? 0, cDeath: SLOT_CLIPS.death[0] ?? 0,
        attackDur: ENEMY_ATTACK_ANIM_SECONDS,
        clip: SLOT_CLIPS.idle[0] ?? 0, clipT: 0, attackT: 0, attackSeq: 0,
        flash: 0, hue: 0, deadMix: 1, scale: 1, hide: 1, xray: 0, active: false,
        fallYaw: 0, fallT: 1, deadSeen: false, ghost: 1,
        netX: 0, netZ: 0, netT: 0,
      });
      this.free.push(capacity - 1 - i);
    }
  }

  async load(): Promise<void> {
    if (this.ready || this.failed) return;
    let all: Assets[];
    try {
      all = await loadAll();
    } catch {
      this.failed = true;
      return;
    }

    // WebGPU allows at most 8 vertex buffers. InstancedMesh would add
    // instanceMatrix + instanceColor on top of our 5 skinned attributes and 3
    // instance attributes — 10 and the pipeline fails to compile. A plain Mesh
    // over InstancedBufferGeometry gives the same draw with only 8 buffers.
    // P376: one such draw per body type; each owns its instance attributes.
    for (let ai = 0; ai < all.length; ai++) {
      const assets = all[ai];
      const xform = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
      const anim = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
      // P386: the w lane of zAnim is the per-body height roll — default 1, never
      // 0. A slot that has not been written yet (the pipeline-warmup body) would
      // otherwise collapse to a point.
      for (let i = 3; i < anim.array.length; i += 4) (anim.array as Float32Array)[i] = 1;
      // P410: tint grew a 4th lane — w is the x-ray silhouette strength. Still
      // one instance buffer (the 8-buffer vertex limit is untouched).
      const tint = new InstancedBufferAttribute(new Float32Array(this.capacity * 4).fill(1), 4);
      for (let i = 3; i < tint.array.length; i += 4) (tint.array as Float32Array)[i] = 0;
      for (const a of [xform, anim, tint]) a.setUsage(DynamicDrawUsage);

      const pos = skinnedPosition(assets, true);
      const shadowPos = skinnedPosition(assets, false);
      const geos: InstancedBufferGeometry[] = [];
      for (const part of assets.parts) {
        const src = part.geometry;
        const geo = new InstancedBufferGeometry();
        geo.index = src.index;
        for (const name of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) {
          geo.setAttribute(name, src.getAttribute(name));
        }
        geo.instanceCount = 1;
        // Every part reads the SAME three instance buffers, so one slot write
        // moves all of its slices together.
        geo.setAttribute('zXform', xform);
        geo.setAttribute('zAnim', anim);
        geo.setAttribute('zColor', tint);

        const mat = part.material;
        mat.positionNode = pos;
        (mat as any).castShadowPositionNode = shadowPos;
        // A part with an albedo multiplies it by the per-body tint (so hit
        // flashes and the hue roll still read); a part without one is pure tint.
        // P410: tint is vec4 now — w is the x-ray flag, rgb stays the tint.
        mat.colorNode = mat.map
          ? (texture(mat.map, uv() as any).rgb.mul((attribute('zColor', 'vec4') as any).xyz as any) as any)
          : ((attribute('zColor', 'vec4') as any).xyz as any);

        const mesh = new Mesh(geo, mat);
        mesh.frustumCulled = false;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        geos.push(geo);

        // P410: the two x-ray twins. Same geometry and instance buffers, flat
        // colour, depth test off so they paint over the canopy hiding the body.
        // The shell inflates radially about the body's mid-height axis; the fill
        // draws as authored. Alpha scales with `zColor.w`, so an unflagged slot
        // blends nothing.
        const zW = (attribute('zColor', 'vec4') as any).w;
        const aXform = attribute('zXform', 'vec4') as any;
        const aAnim = attribute('zAnim', 'vec4') as any;
        const centre = vec3(
          aXform.x,
          aXform.y.add(aAnim.w.mul(0.85)),
          aXform.z,
        ) as any;
        const shellMat = new MeshBasicNodeMaterial();
        shellMat.color.set(ENEMY_XRAY_COLOR);
        shellMat.transparent = true;
        shellMat.depthTest = false;
        shellMat.depthWrite = false;
        shellMat.side = BackSide;
        shellMat.fog = false;
        shellMat.opacityNode = zW.mul(xrayShellAlpha) as any;
        shellMat.positionNode = Fn(() => {
          const p = vec3(pos.x, pos.y, pos.z) as any;
          return p.sub(centre).mul(xrayInflate).add(centre);
        })() as any;
        const shell = new Mesh(geo, shellMat);
        shell.frustumCulled = false;
        shell.castShadow = false;
        shell.receiveShadow = false;
        shell.renderOrder = 30;
        this.group.add(shell);

        const fillMat = new MeshBasicNodeMaterial();
        fillMat.color.set(ENEMY_XRAY_COLOR);
        fillMat.transparent = true;
        fillMat.depthTest = false;
        fillMat.depthWrite = false;
        fillMat.side = FrontSide;
        fillMat.fog = false;
        fillMat.opacityNode = zW.mul(xrayFillAlpha) as any;
        const fill = new Mesh(geo, fillMat);
        fill.frustumCulled = false;
        fill.castShadow = false;
        fill.receiveShadow = false;
        fill.renderOrder = 31;
        this.group.add(fill);
        this.xrayMeshes.push(shell, fill);
      }

      for (let i = 0; i < this.capacity; i++) xform.setXYZW(i, 0, -1000, 0, 0);
      xform.needsUpdate = true;

      // P390: every body bakes the WHOLE attack pool now, and each mob plays
      // whichever swing its id picked. `writeSlot` maps the authority's lock
      // window onto THAT clip's length, so gameplay timing is identical for
      // every mob and only the drawn playback speed differs. Report the spread
      // once per body: it is a deliberate time-scale, not a drift.
      const atk = SLOT_CLIPS.attack.map((ci) => assets.motionSeconds[ci] || ENEMY_ATTACK_ANIM_SECONDS);
      console.info(`[zombie] ${BODY_URLS[ai].split('/').pop()} attack pool: `
        + atk.map((d) => `${d.toFixed(2)}s`).join(' / ')
        + ` over a ${this.attackWindow.toFixed(2)}s lock`);
      const free: number[] = [];
      for (let i = this.capacity - 1; i >= 0; i--) free.push(i);
      this.variants.push({ assets, geos, xform, anim, tint, free, high: 1 });
    }

    const first = this.variants[0].assets;
    this.assetInfo = {
      height: +first.standingHeight.toFixed(3),
      maxHeight: +first.maxDrawnHeight.toFixed(3),
      clipNames: first.motionNames,
      boneRows: first.boneTex.image.height,
      variants: this.variants.map((v) => ({
        height: +v.assets.standingHeight.toFixed(3),
        maxHeight: +v.assets.maxDrawnHeight.toFixed(3),
        boneRows: v.assets.boneTex.image.height,
        clipNames: v.assets.motionNames,
      })),
    };
    this.ready = true;
  }

  /** P389: authority kind -> variant index (0..2). Anything unknown (an old
   *  client's 4-field far row, a packet without a kind) falls back to the man. */
  private variantFor(kind: number | undefined): number {
    return enemyBodyIndex(kind ?? 1);
  }

  /** P376: release this slot's instance in its current variant. */
  private releaseLocal(s: Slot): void {
    if (s.local < 0) return;
    const v = this.variants[s.variant];
    if (v) {
      v.xform.setXYZW(s.local, 0, -1000, 0, 0);
      v.xform.needsUpdate = true;
      v.free.push(s.local);
    }
    s.local = -1;
  }

  /** P376: re-home a mob when the authority changes its kind, or on spawn.
   *  If the requested pool is full we use the other body rather than drop a
   *  visible enemy — the two rigs have identical abilities. */
  private setVariant(s: Slot, kind: number | undefined): boolean {
    const want = this.variantFor(kind);
    if (want === s.variant && s.local >= 0) { s.kind = kind ?? 1; return true; }
    this.releaseLocal(s);
    const v = this.variants[want];
    let idx = v.free.pop();
    let vi = want;
    if (idx === undefined) {
      vi = want === 0 ? 1 : 0;
      idx = this.variants[vi].free.pop();
      if (idx === undefined) return false;
    }
    s.variant = vi;
    s.local = idx;
    s.kind = kind ?? 1;
    const target = this.variants[vi];
    target.high = Math.max(target.high, idx + 1);
    for (const g of target.geos) g.instanceCount = target.high;
    this.assignMotion(s);
    return true;
  }

  /**
   * P390: which pool clips THIS mob plays. Id-derived and salted per role, so
   * two mobs of the same body no longer strike the same pose in unison; the
   * authority runs the identical function on the identical id, so nothing about
   * the choice needs to be sent.
   *
   * The walk index matters for gameplay as well as looks: the playback rate is
   * `speed / (ground * drawnScale)` and each walk clip has its OWN measured
   * ground speed, so a shared rate would slide the feet of every mob that drew
   * the other clip.
   */
  private assignMotion(s: Slot): void {
    const v = this.variants[s.variant];
    if (!v) return;
    const m = enemyMotion(s.id);
    s.cIdle = m.idle >= 0 ? m.idle : SLOT_CLIPS.idle[0] ?? 0;
    // P404: `m.walk` is already tier-resolved (slow pool or stride pool) by
    // `enemyMotion`, so there is no second gait choice on this side.
    // P405: `m.sprint` is -1-safe via the same fallback; a shambler stores its
    // walk clip there and can never reach the sprint branch anyway.
    s.cWalk = m.walk >= 0 ? m.walk : SLOT_CLIPS.walk[0] ?? 0;
    s.cSprint = m.sprint >= 0 ? m.sprint : SLOT_CLIPS.sprint[0] ?? 0;
    s.cAttack = m.attack >= 0 ? m.attack : SLOT_CLIPS.attack[0] ?? 0;
    s.cDeath = m.death >= 0 ? m.death : SLOT_CLIPS.death[0] ?? 0;
    s.attackDur = v.assets.motionSeconds[s.cAttack] || ENEMY_ATTACK_ANIM_SECONDS;
  }

  /** Short-lived flash on an authority-confirmed hit. */
  hit(id: number): void {
    const slot = this.slotOf.get(id);
    if (slot !== undefined) this.slots[slot].flash = HIT_FLASH_SECONDS;
  }

  /**
   * Server told us a mob swung; drive the attack clip.
   *
   * P367: `seq` is the authority's monotonic swing id. A packet that arrives
   * twice, or out of order after a stall, must NOT restart a clip that is
   * already playing — it would double-play the wind-up.
   */
  attack(id: number, seq = 0): void {
    const slot = this.slotOf.get(id);
    if (slot === undefined) return;
    const s = this.slots[slot];
    if (seq > 0 && seq <= s.attackSeq) return;
    s.attackSeq = seq;
    // P390: the local lock is this mob's OWN attack clip length, not a global
    // constant — the authority's window is the same size, and `writeSlot` maps
    // one onto the other.
    s.attackT = s.attackDur;
    // The clip restarts HERE rather than relying on a clip-index change:
    // `writeSlot` only resets `clipT` on a change, and the authority can
    // re-arm a swing while the previous one is still finishing.
    s.clip = s.cAttack;
    s.clipT = 0;
  }

  /** Compile the render + shadow pipelines behind the boot overlay. */
  async warmup(_scene: { add: (o: object) => void; remove: (o: object) => void }): Promise<void> {
    await this.load();
    if (!this.ready) return;
    // One temporary visible slot in each real pool compiles both pipelines;
    // building a second fleet would overwrite the live instance attributes.
    for (let vi = 0; vi < this.variants.length; vi++) {
      const v = this.variants[vi];
      v.xform.setXYZW(0, 0, 0, 0, 0);
      v.anim.setXYZW(0, SLOT_CLIPS.idle[0] ?? 0, 0, 0, 1);
      v.xform.needsUpdate = true;
      v.anim.needsUpdate = true;
    }
  }

  /** Hide the temporary warmup slot once the pipelines are cached, unless a
   *  live mob has already taken local index 0 in that variant. */
  clearWarmup(): void {
    if (!this.ready) return;
    for (let vi = 0; vi < this.variants.length; vi++) {
      if (this.slots.some((s) => s.active && s.variant === vi && s.local === 0)) continue;
      const v = this.variants[vi];
      v.xform.setXYZW(0, 0, -1000, 0, 0);
      v.xform.needsUpdate = true;
    }
  }

  sync(mobs: ReadonlyMap<number, {
    id: number; x: number; y: number; z: number; yaw: number; alive: boolean;
    kind?: number;
    /** P388: the authority's own `hypot(vx,vz)`, near tier only (9th field). */
    spd?: number;
    /** P388b: the row carried yaw (full rows do, 4-field far rows do not). */
    yawOk?: boolean;
  }>, dt: number): void {
    if (!this.ready || !this.variants.length) return;
    const k = 1 - Math.exp(-dt * 13);
    this.elapsed += dt;

    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active || mobs.has(s.id)) continue;
      s.deadMix += (1 - s.deadMix) * (1 - Math.exp(-dt * 9));
      if (s.deadMix > 0.985) {
        s.active = false;
        this.slotOf.delete(s.id);
        this.free.push(i);
        this.releaseLocal(s);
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
        if (!this.setVariant(s, m.kind)) {
          this.free.push(idx);
          continue;
        }
        s.x = m.x; s.y = m.y; s.z = m.z;
        s.yaw = m.yaw;
        s.speed = 0;
        s.rate = 1;
        s.fadeOld = 0;
        s.fadeT = 0;
        s.fadePhase = 0;
        s.netX = m.x; s.netZ = m.z; s.netT = this.elapsed;
        // `setVariant` already ran `assignMotion`, so `s.cIdle` is this mob's.
        s.clip = s.cIdle;
        s.clipT = 0;
        s.attackT = 0;
        s.attackSeq = 0;
        s.flash = 0;
        s.deadMix = m.alive ? 0 : 1;
        // P420: a reused slot starts with no roll pending; if the mob is already
        // a corpse when it first appears (a late snapshot row), the latch below
        // still fires on this same frame.
        s.fallT = 1;
        s.fallYaw = m.yaw;
        s.deadSeen = false;
        s.hue = ((m.id * 37) % 13) / 13 * 0.09 - 0.045;
        // P386: same roll the authority used, derived from the id alone.
        s.scale = enemyBodyScale(m.id);
        // A reused slot must not inherit the previous occupant's occlusion.
        s.hide = 1;
        // P421: nor its ghost flag. A corpse that aged out of the ragdoll pass
        // keeps `ghost = 0` (so it cannot pop back for its last frames), and a
        // new body landing in that slot would otherwise be drawn at scale 0 —
        // an invisible zombie.
        s.ghost = 1;
        s.active = true;
        this.slotOf.set(m.id, slot);
      }
      const s = this.slots[slot];
      // Far-tier snapshot rows omit `kind` and arrive as 1; when the near tier
      // refreshes, re-home the body without losing its animation phase.
      if (m.kind !== undefined && m.kind !== s.kind) this.setVariant(s, m.kind);
      const dx = m.x - s.x;
      const dz = m.z - s.z;
      s.x += dx * k;
      s.y += (m.y - s.y) * k;
      s.z += dz * k;
      // P388: the authority ships the speed it used to pick the clip, so the
      // near tier takes it verbatim. What this replaces: `hypot(Δ) / Δt` against
      // a 1 cm-quantised 30 Hz position stream sampled at ~29 fps. The frame
      // either contains one tick or two, so a 1.15 m/s walker read 0.7 on one
      // frame and 1.7 on the next — right on the gait threshold, which flipped
      // the clip 12,000 times in 12 s across the population.
      //
      // The far tier (4-field rows, no speed) still integrates position, but over
      // a window of at least `FAR_SPEED_WINDOW` — one whole 3.75 Hz row — instead
      // of a single interpolated frame.
      const wireSpd = m.spd;
      if (wireSpd !== undefined && Number.isFinite(wireSpd)) {
        s.speed = wireSpd;
        s.netX = m.x; s.netZ = m.z; s.netT = this.elapsed;
      } else {
        // Compatibility path for a server that sends no speed (both rows carry it
        // as of P388). Only advance the stamp on a frame that actually MOVED, or
        // the window closes on a tick where the position has not changed yet and
        // reads zero.
        const dtNet = this.elapsed - s.netT;
        const moved = Math.hypot(m.x - s.netX, m.z - s.netZ);
        if (moved > 1e-3 && dtNet >= 0.2) {
          s.speed = moved / dtNet;
          s.netX = m.x; s.netZ = m.z; s.netT = this.elapsed;
        } else if (moved <= 1e-3 && dtNet > 0.8) {
          s.speed = 0;
          s.netT = this.elapsed;
        }
      }
      // P388b: face the wire yaw. Steering by the DIRECTION of the interpolation
      // gap (what this did whenever `speed > 0.05`) is steering by noise: the gap
      // is a few millimetres, so a chaser 1 m from the player had a heading that
      // swung ±40° frame to frame while the authority's yaw stood still —
      // measured at 11°/frame p99, 139° max, and the drawn facing disagreed with
      // the hit capsules by up to 175°. Only the far tier, whose rows omit yaw,
      // still uses the travel direction; there the gap is a whole 0.3 m row.
      const gapLen = Math.hypot(dx, dz);
      // A far body that has finished interpolating has no heading information at
      // all (its row omits yaw, and the gap is zero) — hold the current facing
      // instead of snapping to the stale `m.yaw` it carried out of the near tier.
      const targetYaw = m.yawOk ? m.yaw
        : gapLen > 1e-4 ? Math.atan2(-dx, -dz) : s.yaw;
      const dy = wrapAngle(targetYaw - s.yaw);
      if (Math.abs(dy) > 1e-3) {
        // Rate ceiling: the authority's own turn rate, slightly relaxed so a client
        // that is a few degrees behind can close the gap — plus an ABSOLUTE
        // per-frame cap. The time-scaled term alone produced a 41° single-frame
        // catch-up after a long frame (dt 0.1 s × 2 × 3.6 rad/s = 0.72 rad), which
        // is the one thing still readable as a snap.
        const step = Math.min(Math.abs(dy) * k, ENEMY_TURN_RATE * 1.6 * dt, 0.16);
        s.yaw += Math.sign(dy) * step;
      }
      // P420: the moment this body dies, roll it off its charge vector so a pile
      // of corpses does not read as a row of clones falling the same way. The
      // roll is derived from the id (not the clock), so it cannot re-roll on a
      // reconnect, and it only ever fires once per death.
      if (m.alive) {
        s.deadSeen = false;
      } else if (!s.deadSeen) {
        s.deadSeen = true;
        s.fallT = 0;
        s.fallYaw = s.yaw + (idNoise(m.id, 11) * 2 - 1) * ENEMY_FALL_YAW_SPREAD;
        this.onCorpse?.(m.id, s.kind, s.x, s.y, s.z, s.yaw, s.scale, s.cDeath);
      }
      s.deadMix += ((m.alive ? 0 : 1) - s.deadMix) * (1 - Math.exp(-dt * 9));
      this.writeSlot(slot, dt);
    }

    for (let i = 0; i < this.variants.length; i++) {
      if (!this.dirty[i]) continue;
      this.dirty[i] = 0;
      const v = this.variants[i];
      v.xform.needsUpdate = true;
      v.anim.needsUpdate = true;
      v.tint.needsUpdate = true;
    }
    // P410: the twins cost a whole second skinned vertex pass over the pool, so
    // they only exist in the frame that actually outlines someone. Unflagged
    // frames keep them invisible — zero draw calls, zero vertex work.
    let anyX = false;
    for (const s of this.slots) {
      if (s.active && s.xray > 0) { anyX = true; break; }
    }
    if (anyX !== this.xrayOn) {
      this.xrayOn = anyX;
      for (const m of this.xrayMeshes) m.visible = anyX;
    }
  }

  private writeSlot(i: number, dt: number): void {
    const s = this.slots[i];
    const v = this.variants[s.variant];
    if (!v || s.local < 0) return;
    s.attackT = Math.max(0, s.attackT - dt);
    s.flash = Math.max(0, s.flash - dt);
    s.fadeT = Math.max(0, s.fadeT - dt);

    // P390: the state machine picks a ROLE, and the mob's own clip table turns
    // that role into a pool index. `role` is kept only to know which branch the
    // rate / phase maths belongs to.
    let role: number = ROLE.idle;
    let clip: number = s.cIdle;
    if (s.deadMix > 0.02) {
      role = ROLE.death; clip = s.cDeath;
    } else if (s.attackT > 0) {
      role = ROLE.attack; clip = s.cAttack;
    } else if (s.speed > ENEMY_SPRINT_MIN) {
      // P405: the sprint tier, keyed off the wire speed alone (the authority
      // steps at the drawn clip's own stride, so the clock below stays at 1).
      // Which running cycle this mob owns was settled in `assignMotion`.
      role = ROLE.sprint;
      clip = s.cSprint;
    } else if (s.speed > ENEMY_MOVE_EPSILON) {
      // P404: one locomotion role. Which of the two tiers this body walks in was
      // settled once, in `assignMotion`, from the id — the wire only carries the
      // speed, which the rate below converts into a clock.
      role = ROLE.walk;
      clip = s.cWalk;
    }

    // P389: foot planting. The clip advances `groundSpeed` bind-metres per second
    // of its own clock and the body is drawn at `bindHeight * scale`, so the
    // drawn ground speed is `groundSpeed * scale`; dividing the authority's move
    // speed by it makes the feet land where the body travels. This replaces the
    // old hand-tuned `speed / 1.15` clamp, which was a guess and slid at both
    // gaits. The ground speed is read at THIS mob's own index — the two tiers
    // hold three cycles and they do not travel the same distance, so a shared
    // number would slide every other body.
    //
    // P404: the tier speed IS the clip's own stride (`ENEMY_SPEED` /
    // `ENEMY_STRIDE_SPEED`), so this rate lands at 0.59–1.40 / 0.91–1.08 — a
    // trim, not a wind-up. `motionGround` used to be measured for the `walk`
    // slot only, which left the (then) sprint pool at ground 0 and pinned its
    // clock on the fallback 1: feet planted in bind space while the body moved
    // 2.4 m/s, i.e. pure skating. Both tiers are measured now.
    if (role === ROLE.walk || role === ROLE.sprint) {
      const gs = v.assets.motionGround[clip] || 0;
      const goal0 = gs > 1e-4 ? s.speed / (gs * s.scale) : 1;
      // Eased, so a body starting or stopping reads as an acceleration rather
      // than a cadence pop; clamped only as a sanity guard, not to hide sliding.
      const goal = Math.min(3.2, Math.max(0.35, goal0));
      s.rate += (goal - s.rate) * (1 - Math.exp(-dt * 8));
    } else {
      s.rate = 1;
    }

    if (clip !== s.clip) {
      // P389: every change is a crossfade, not a cut.
      //
      // The phase of the clip being faded OUT is captured HERE and shipped to the
      // vertex shader in the fractional part of `zAnim.x` — the shader cannot
      // remember a per-instance value and derives a wrong one if it tries.
      const oneShot = (c: number): boolean => v.assets.motionOneShot[c] === true;
      const prevLen = v.assets.motionSeconds[s.clip] || 0;
      s.fadePhase = !oneShot(s.clip) && prevLen > 0
        ? (s.clipT % prevLen) / prevLen
        : 0;
      s.fadeOld = s.clip;
      s.fadeT = FADE_SECONDS;
      s.clip = clip;
      // A one-shot always starts at zero (its phase came from the authority's
      // lock window or the death clock); a loop KEEPS the clock, so walk → idle →
      // walk resumes the stride instead of restarting it.
      if (oneShot(clip)) s.clipT = 0;
    }

    if (role === ROLE.attack) {
      // Map the authority's lock window onto this clip's full length.
      const played = 1 - s.attackT / s.attackDur;
      s.clipT = played * (v.assets.motionSeconds[s.cAttack] || s.attackDur);
    } else {
      s.clipT += dt * s.rate;
      // P412: wrap by THIS clip's length, not a fixed 60 s. 60 is not a multiple
      // of any pool clip length, so the old wrap dropped the phase and snapped
      // the stride once a minute. Wrapping by `len` is a no-op modulo `len`, so
      // the walk → idle → walk clock handoff stays continuous.
      //
      // P421: but only LOOPS may wrap. `P412` wrote this for locomotion and left
      // it applying to every clip, including one-shots: a 1.8–3.4 s death clip
      // that aged past `4 x length` snapped back to time 0, which for a death
      // clip is the STANDING first frame. With corpses living 15 s (P420) every
      // corpse replayed its death — reported as "倒地的尸体突然又站起来了". A
      // one-shot now holds its last frame, which is the prone pose everything
      // downstream (ragdoll contacts, corpse roll) already assumes.
      const wrapLen = v.assets.motionSeconds[s.clip] || 0;
      if (wrapLen > 0) {
        if (v.assets.motionOneShot[s.clip] === true) {
          // P431: death GLBs end on the standing bind frame, so their authored
          // length would resurrect the corpse. `hold` (when present) freezes the
          // one-shot at the lowest baked frame instead.
          const holdLen = v.assets.motionHold[s.clip] || 0;
          if (s.clipT > (holdLen || wrapLen)) s.clipT = holdLen || wrapLen;
        } else if (s.clipT > wrapLen * 4) {
          s.clipT -= wrapLen * Math.floor(s.clipT / wrapLen);
        }
      }
    }

    // P420: the drawn heading of a corpse is its charge yaw plus the roll,
    // eased in. `s.yaw` itself is left alone — it is the wire's value and the
    // noisy horde's own facing still has to agree with it while alive.
    if (s.deadSeen && s.fallT < 1) s.fallT = Math.min(1, s.fallT + dt / ENEMY_FALL_SECONDS);
    const drawYaw = s.deadSeen && s.fallT > 0
      ? s.yaw + wrapAngle(s.fallYaw - s.yaw) * (1 - (1 - s.fallT) ** 3)
      : s.yaw;
    v.xform.setXYZW(s.local, s.x, s.y, s.z, drawYaw);
    // P389: lane z packs the crossfade source and weight, lane x's fraction the
    // faded-out phase (see skinnedPosition). The weight is capped short of 1 so
    // `floor(z)` can never spill onto the next clip on the first frame.
    const fadeRatio = s.fadeT > 0 ? Math.min(s.fadeT / FADE_SECONDS, 0.999) : 0;
    const fade = fadeRatio > 0 ? s.fadeOld + fadeRatio : 0;
    v.anim.setXYZW(s.local, s.clip + fadeRatio * s.fadePhase * 0.25, s.clipT, fade, s.scale * s.hide * s.ghost);

    this.baseColor.copy(s.deadMix > 0.5 ? DEAD_COLOR : ALIVE_COLOR);
    this.baseColor.offsetHSL(s.hue, 0, 0);
    const flashMix = s.flash > 0 ? Math.min(1, s.flash / HIT_FLASH_SECONDS) * HIT_FLASH_STRENGTH : 0;
    this.color.copy(this.baseColor).lerp(HIT_COLOR, flashMix);
    v.tint.setXYZW(s.local, this.color.r, this.color.g, this.color.b, s.xray);
    this.dirty[s.variant] = 1;
  }

  get count(): number { return this.slotOf.size; }
  get size(): number { return this.slotOf.size; }

  /** P420: called ONCE per death, right after the fleet latches the roll. The
   *  ragdoll field listens here to promote a near corpse to its own mesh; the
   *  fleet keeps the slot (it is still the far-tier body and the fallback). */
  onCorpse: ((
    id: number, kind: number, x: number, y: number, z: number,
    yaw: number, scale: number, clip: number,
  ) => void) | null = null;

  /** P420: the body assets a corpse of `kind` is built from. Null before load. */
  ragdollSource(kind: number): Assets | null {
    const v = this.variants[enemyBodyIndex(kind)];
    return v ? v.assets : null;
  }

  /** P425: how long pool clip `clip` lasts for `kind`, seconds, or 0 if unknown.
   *  The near tier hands the body from the death animation to physics at a
   *  FRACTION of this, so a 1.8 s and a 3.4 s collapse hand over at the same
   *  point of the fall instead of at the same wall-clock age. */
  poseSeconds(kind: number, clip: number): number {
    const assets = this.ragdollSource(kind);
    if (!assets) return 0;
    const count = assets.motionRowCount[clip];
    if (!count || count < 2) return 0;
    return (count - 1) / BAKING_FPS;
  }

  /** P420: skin matrices of POOL clip `clip` at `time` seconds, copied into
   *  `out` in `boneCount * 16` Matrix4.elements order — exactly what a
   *  `Skeleton.boneMatrices` expects, because the bake already writes them that
   *  way (see `loadAssets`: one row is `boneCount * 16` contiguous floats). */
  poseMatrices(kind: number, clip: number, time: number, out: Float32Array): boolean {
    const assets = this.ragdollSource(kind);
    if (!assets) return false;
    const base = assets.motionRowBase[clip];
    const count = assets.motionRowCount[clip];
    if (base === undefined || !count) return false;
    const row = base + Math.min(count - 1, Math.max(0, Math.floor(time * BAKING_FPS)));
    const data = (assets.boneTex.image as any).data as Float32Array;
    const from = row * assets.boneCount * 16;
    out.set(data.subarray(from, from + assets.boneCount * 16));
    return true;
  }

  /**
   * P420: hand a corpse over to the ragdoll pass (0) or take it back (1).
   * Unlike `hide` this is not a view-mode factor — nothing else writes it, so a
   * body cannot flicker between the two pipelines.
   */
  setGhost(id: number, on: boolean): void {
    const slot = this.slotOf.get(id);
    if (slot === undefined) return;
    const v = on ? 0 : 1;
    const s = this.slots[slot];
    if (s.ghost !== v) s.ghost = v;
  }

  /**
   * P394: top-down occlusion factor for one mob, 1 = drawn as authored, 0 =
   * collapsed. Applied inside the next `sync`, so the collapse rides the shared
   * skinned vertex path (body and shadow together) instead of a second material
   * or a per-frame draw-call bookkeeping change.
   */
  setOcclusion(id: number, f: number): void {
    const slot = this.slotOf.get(id);
    if (slot === undefined) return;
    const s = this.slots[slot];
    const v = f <= 0 ? 0 : f >= 1 ? 1 : f;
    if (s.hide !== v) s.hide = v;
  }

  /** P394: left the top-down view — draw every body at full size again. */
  resetOcclusion(): void {
    for (const s of this.slots) {
      if (s.hide !== 1) s.hide = 1;
      if (s.xray !== 0) s.xray = 0;
    }
  }

  /** P410: x-ray silhouette strength for one mob, 0..1. Rides `zColor.w`, so
   *  the next `sync` ships it with the tint the same frame. */
  setXray(id: number, f: number): void {
    const slot = this.slotOf.get(id);
    if (slot === undefined) return;
    const s = this.slots[slot];
    const v = f <= 0 ? 0 : f >= 1 ? 1 : f;
    if (s.xray !== v) s.xray = v;
  }
  /** QA: baked height/clip inventory, so probes do not have to guess. */
  get info(): {
    height: number; maxHeight: number; clipNames: string[]; boneRows: number;
    variants: { height: number; maxHeight: number; boneRows: number; clipNames: string[] }[];
  } | null { return this.assetInfo; }

  /** P379: interpolated slot poses for the hit-box overlay. Includes the
   *  authority yaw/kind the wireframes need — `values()` deliberately hides
   *  both, since the minimap only wants x/z/alive. */
  debugSlots(): IterableIterator<DebugSlot> {
    const out: DebugSlot[] = [];
    for (const s of this.slots) {
      if (!s.active) continue;
      // P381: clip/clipT are the SAME phase the GPU samples the baked bone
      // texture with. The wireframe replays them against the identical
      // hit-capsule table the authority uses, so the drawn box tracks the
      // animated body instead of a frozen idle-pose silhouette.
      out.push({ id: s.id, x: s.x, y: s.y, z: s.z, yaw: s.yaw, kind: s.kind,
        deadMix: s.deadMix, clip: s.clip, clipT: s.clipT, bodyScale: s.scale,
        hide: s.hide });
    }
    return out.values();
  }

  /**
   * P391: live bodies near a point, for the player's walking block.
   *
   * Reuses `out` and only scans slots (the interpolation state), because this
   * runs every frame for the local player and a fresh array per frame is the
   * kind of churn that shows up as a GC sawtooth in frame time. `deadMix >= 0.5`
   * matches `values()`: a body that is already falling is walked over, not
   * blocked on.
   */
  blockersNear(x: number, z: number, out: Blocker[], radius = 4): Blocker[] {
    out.length = 0;
    const r2 = radius * radius;
    for (const s of this.slots) {
      if (!s.active || s.deadMix >= 0.5) continue;
      const dx = s.x - x;
      const dz = s.z - z;
      if (dx * dx + dz * dz > r2) continue;
      out.push({ x: s.x, y: s.y, z: s.z });
    }
    return out;
  }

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
