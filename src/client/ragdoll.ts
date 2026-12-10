/**
 * P422 — the NEAR tier of the death system, now a REAL ragdoll (D pass).
 *
 * Owner: "按你说的做D".
 *
 * P420 built one rigid body out of a prone contact ring and moved the corpse as
 * a whole, keeping the skeleton on the last frame of the authored death clip.
 * The owner's report was precise: "还是在播放死亡动画，没有布娃娃效果". So the
 * near tier is now a joint chain:
 *
 *   - 18 capsules per body (exactly the capsules `bake-hit-capsules` already
 *     ships for hit detection, so the physics shape and the hitbox are the same
 *     shape by construction);
 *   - spherical joints at the shoulder / hip / knee / neck of the chain;
 *   - the skeleton is re-posed from the solver every frame, so limbs swing after
 *     the torso stops and a second blast spins the limb it hit.
 *
 * The FAR tier is untouched: 1024 bodies stay GPU-skinned instances and play the
 * death clip. Only corpses within `RAGDOLL_NEAR_M` of the viewer get a rig.
 *
 * Handover is one-way and latched (`EnemyFleet.onCorpse` fires once per death,
 * `setGhost` collapses the instance). If no slot is free the fleet keeps drawing
 * that corpse — the far tier is the fallback, never a conflict.
 *
 * Space bookkeeping, which is where this kind of code usually goes wrong:
 *
 *   bake  the GLB's own units. Bone world matrices and the skin matrices the
 *         fleet bakes live here (`skin = boneWorld_bake * bindWorld`).
 *   draw  bake through the shader's normalisation `N` (uniform scale + offset).
 *         This is what the corpse looks like in metres.
 *   world draw through the corpse placement `P` (position + yaw). Physics runs
 *         here, because the terrain heightfield is world space.
 *
 *   skin_i = inv(N) * inv(P) * bodyWorld_j * (offset_i * bindWorld_i)
 *            \_______ K _______/  \_ Q _/   \_____ M_i _____/
 *
 * `K` and `M_i` are constant per corpse; only `Q` moves. That is the whole
 * per-frame cost: one 4x4 multiply per bone.
 */
import {
  Bone,
  Color,
  DoubleSide,
  Group,
  Matrix4,
  MeshStandardNodeMaterial,
  Quaternion,
  SkinnedMesh,
  Skeleton,
  Vector3,
} from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  RAGDOLL_ENABLED,
  RAGDOLL_ANGULAR_DAMP, RAGDOLL_CORPSE_SECONDS, RAGDOLL_GRAVITY,
  RAGDOLL_LINEAR_DAMP, RAGDOLL_MASS,
  RAGDOLL_DRIVE_FLOOR, RAGDOLL_DRIVE_ROOT_SPEED, RAGDOLL_DRIVE_ROOT_TURN,
  RAGDOLL_DRIVE_DROP,
  RAGDOLL_SOLVER_ITERS,
  RAGDOLL_FREEZE_AGE, RAGDOLL_FREEZE_LIN, RAGDOLL_MAX_SPEED, RAGDOLL_PHYS_RADIUS,
  RAGDOLL_SPAWN_LIFT, RAGDOLL_HANDOVER_SECONDS,
  RAGDOLL_SETTLE_ANG, RAGDOLL_SETTLE_HOLD, RAGDOLL_SETTLE_LIN,
  RAGDOLL_STEP,
  buildRagdollRig, axisOfQuat, driveWeight, poseCapsules,
} from '../shared/ragdollRig.js';
import { ENEMY_HIT_CAPSULE_SPEC, enemyBodyIndex } from '../shared/enemies.js';
import { parseHitCaps, staticCapsOf } from '../shared/hitCaps.js';
import { heightAt } from '../shared/heightmap.js';
import { canonBone } from '../shared/zombiePose.js';
import type { EnemyFleet } from './enemyFleet.js';

/** Body colour while dead. The instanced fleet tints per slot; a corpse owns its
 *  own material, so the dead grey is baked in once. */
const CORPSE_COLOR = 0x8b8d7f;

/** P421: the instanced vertex path rotates the rig by `yaw + PI` because the
 *  model faces +Z and game yaw 0 faces -Z. A `SkinnedMesh` driven by an object
 *  matrix gets no such correction, so it is baked into the corpse placement. */
const MESH_YAW_OFFSET = Math.PI;

/** Per-body pools: a corpse must reuse the geometry and skeleton of its own
 *  kind, and there are three kinds, so four slots each round up to RAGDOLL_MAX. */
const SLOTS_PER_BODY = 4;

/** Corpses further than this from the viewer stay on the instanced path — the
 *  authority ships full rows out to 150 m, and without the gate the twelve rigs
 *  were always the far deaths. */
const RAGDOLL_NEAR_M = 35;

/** Terrain collider patch: half extent and sample step, metres. A corpse that
 *  slides off a 7 m patch keeps falling, which is why the patch is centred on the
 *  death spot and not on the camera. */
const GROUND_HALF_M = 7;
const GROUND_STEP_M = 0.45;


/** P421: a shove that arrived BEFORE the corpse existed. */
interface PendingShove {
  x: number; y: number; z: number;
  strength: number;
  zone: number;
  at: number;
}

/** Per-KIND constants: everything here is fixed by the body, not by the death. */
interface KindCache {
  boneCount: number;
  parent: Int32Array;
  /** Capsule list with bone indices resolved: `{ from, to, radius }`. */
  spec: { from: number; to: number; radius: number; zone: number }[];
  /** Which capsule index each zone (0 head, 1 torso, 2 limbs) should take a hit. */
  zoneBody: number[];
  /** `bindWorld⁻¹` per bone — the `boneInverses` the corpse skeleton needs. The
   *  baked rows are `boneWorld · bindWorld⁻¹` (zombiePose Wheel 3), so a
   *  Skeleton fed with these inverses reproduces exactly that row from a bone's
   *  world matrix. */
  ibm: Matrix4[];
}

interface Corpse {
  kind: number;
  root: Group;
  holder: Group;
  inner: Group;
  meshes: SkinnedMesh[];
  skeleton: Skeleton;
  bones: Bone[];
  /** Rapier bodies, one per capsule, in rig order. */
  bodies: RAPIER.RigidBody[];
  joints: RAPIER.ImpulseJoint[];
  /** P423: joint endpoints (indices into `bodies`), kept for the blow-up probe:
   *  the distance between two jointed capsules is the cheap tell that the solver
   *  has torn the chain apart. */
  jointA: number[];
  jointB: number[];
  /** P424 QA: the local joint anchors, for measuring joint stretch at runtime. */
  anchors: { a: number[]; b: number[] }[];
  ground: RAPIER.RigidBody | null;
  /** Per bone: which body carries it (-1 = no ancestor capsule). */
  attachBody: Int32Array;
  /** Per bone: `offset * bindWorld`; for a parentless bone, `P * N`. */
  m: Matrix4[];
  /** `inv(P * N)` — constant per corpse. */
  k: Matrix4;
  /** Scratch for `K * bodyWorld`. */
  kq: Matrix4[];
  /** P430: body-driven bone quaternions before the clip's local joint deltas
   *  are overlaid, so the second pass can blend back at promotion. */
  bodyQ: Quaternion[];
  /** P430: the root capsule's height on the death frame, to measure how far
   *  the speed-capped chain has actually followed the clip. */
  rootY0: number;
  /** P430: bone world quaternions at the death frame, in K-space. The
   *  reference's `initialBoneWorldQuaternions`, captured once per corpse. */
  q0: Quaternion[];
  /** P430: body world quaternions at the death frame, in K-space. */
  qb0: Quaternion[];
  /** P430: scratch for the CURRENT body quaternion in K-space. */
  qkNow: Quaternion[];
  /** P430: which capsule was built FROM this bone (-1 for a follower bone). */
  owner: Int32Array;
  /** P430: follower bone's rest position in its parent bone's K-space. */
  localPos: Vector3[];
  /** P430: bone parent indices from the baked rig. */
  boneParent: Int32Array;
  /** P430: false when bones are not stored parent-first; fall back to the
   *  P423 body-offset rule rather than reading a stale parent matrix. */
  parentOrdered: boolean;
  frame: Float32Array;
  mobId: number;
  age: number;
  /** P425: the physics placement height (`py`) and the draw offset that fades
   *  out over `RAGDOLL_HANDOVER_SECONDS` — `dy0 = feetY - py`, so the mesh is
   *  drawn exactly where the far tier left it on the frame of death. */
  py: number;
  dy0: number;
  /** P426: the death clip this corpse was built from, and its length in seconds.
   *  The clip is not PLAYED on the bodies any more — it is read as the drive's
   *  target pose (see `RAGDOLL_DRIVE_*`). */
  clip: number;
  clipSeconds: number;
  /** P426: the clip section the drive follows — `tgtStart` is where the body
   *  begins to go down, `tgtEnd` where it is lowest (see `clipFloor`). -1 = not
   *  yet computed. */
  tgtStart: number;
  tgtEnd: number;
  x: number;
  z: number;
  mass: number;
  nm: Matrix4 | null;
  pmat: Matrix4 | null;
  pn: Matrix4 | null;
  worldArr: Float32Array | null;
  /** P426: the target capsule transforms for this frame (`M*3` positions,
   *  `M*4` rotations) and the corpse age they were sampled at — rebuilt once per
   *  rendered frame, reused by every physics substep inside it. */
  tgtP: Float32Array;
  tgtQ: Float32Array;
  tgtAge: number;
  /** P426: `driveWeight(age) * driveScale`, cached for the QA hooks; and the
   *  multiplier a bullet uses to hand authority back to the solver. */
  driveW: number;
  driveScale: number;
  /** P426: the chain's root capsule (the pelvis: the only body that is nobody's
   *  child). Every capsule is KINEMATIC while the clip's collapse plays and
   *  Dynamic after — see `driveRoot`. */
  rootBody: number;
  /** P426: the clip's collapse is over and every capsule is Dynamic again. */
  promoted: boolean;
  /** P425: per-capsule physics half-height and radius (collider values), for the
   *  "no capsule below the terrain" clamp. */
  capHalf: number[];
  capR: number[];
  /** P424: seconds the whole chain has stayed under the settle thresholds, and
   *  whether the latch has already put it to sleep. */
  quiet: number;
  slept: boolean;
}

export class RagdollField {
  readonly group = new Group();
  private world: RAPIER.World | null = null;
  private readonly corpses: Corpse[] = [];
  private readonly byMob = new Map<number, Corpse>();
  private readonly pending = new Map<number, PendingShove>();
  private readonly kinds = new Map<number, KindCache>();
  /** P426: per kind+clip, the time the drive follows a death clip TO — the frame
   *  the body is lowest (see `clipFloor`). */
  private readonly clipLow = new Map<string, { start: number; end: number }>();
  /** P430 QA (default OFF): overlay the clip's local joint rotations on the
   *  solver-driven skin while the chain is being driven. Measured to jump the
   *  skin's orientation early in the fall, so it is NOT the shipped path;
   *  probes can A/B it via `__tf.ragdolls.field.clipSkin = true`. The shipped
   *  path is the case formula itself (below). */
  clipSkin = false;

  /** P424 QA: the last spawn, with the height the terrain patch used. A corpse
   *  whose `y` is nowhere near `patchY` is falling through a hole. */
  lastSpawn: { x: number; y: number; z: number; patchY: number } | null = null;

  /** P425 QA: what the ground fit had to correct on the last spawn, and which
   *  capsules it treated as ground-contact (`fit.dy` is the visual pop). */
  lastFit: Record<string, unknown> | null = null;

  /** P426 QA: the joint drive on the newest corpse — how fast its authority
   *  decayed and the pose it left physics in. `passed` is the age at which the
   *  weight fell under `RAGDOLL_DRIVE_FLOOR`; a body still standing at that
   *  moment is a clip problem (the authored collapse never got it down), not a
   *  drive problem. `top`/`span` are re-measured every frame, so a probe can
   *  watch the fall happen instead of only its end state. */
  lastDrive: {
    mob: number; clip: number; clipSeconds: number; passed: number | null;
    w: number; age: number; top: number; span: number;
    err: number; spin: number;
  } | null = null;

  /** P424 QA: the last time a corpse exceeded `RAGDOLL_MAX_SPEED`, with the joint
   *  stretch at that frame. A joint gap of metres means the chain was pulled
   *  apart rather than pushed by a contact. */
  lastBlowup: {
    age: number; speed: number; jointGap: number; bodyY: number; rootY: number;
  } | null = null;

  private clock = 0;
  /** P424: leftover of the fixed-timestep accumulator. */
  private acc = 0;
  private fleet: EnemyFleet | null = null;
  private anchor: (() => { x: number; z: number }) | null = null;
  private boot: Promise<void> | null = null;
  private radii: { r: number }[][] | null = null;
  /** P426: scratch for `driveTarget` — module state on the instance so a
   *  per-frame target rebuild allocates nothing. */
  private readonly tmp4 = new Matrix4();
  /** P426 QA: the two capsule axes `recordDrive` compares (`axisOfQuat`). */
  private readonly ax3a = [0, 0, 0];
  private readonly ax3b = [0, 0, 0];
  /** P431: OFF by default (see `RAGDOLL_ENABLED`). Runtime QA can still flip
   *  this once the field has been warmed; a cold field must be built with the
   *  constant set to true, because `attach` skips Rapier entirely when off. */
  enabled = RAGDOLL_ENABLED;
  /** P426: QA knob — multiplier on the joint drive's authority. 1 = shipped,
   *  0 = a limp chain. Lets one corpse be A/B'd in place (no reload, same
   *  frame), which is how we tell a drive problem from a contact problem. */
  poseScale = 1;


  attach(fleet: EnemyFleet, anchor?: () => { x: number; z: number }): void {
    this.fleet = fleet;
    this.anchor = anchor ?? null;
    // P431: with the pass off, do not even register the death hook — the fleet
    // keeps its own corpse and draws the baked clip to the end.
    if (!this.enabled) return;
    fleet.onCorpse = (id, kind, x, y, z, yaw, scale, clip) => {
      this.spawn(id, kind, x, y, z, yaw, scale, clip);
    };
    this.warm();
  }

  /** Load Rapier and the capsule radii once. Idempotent; failures disable the
   *  pass instead of breaking the game (the far tier is a complete fallback). */
  private warm(): Promise<void> {
    if (!this.enabled) return this.boot ?? Promise.resolve();
    if (!this.boot) {
      this.boot = (async () => {
        await RAPIER.init();
        if (typeof fetch === 'function') {
          try {
            const res = await fetch('/data/hitcaps.bin');
            if (res.ok) {
              const table = parseHitCaps(await res.arrayBuffer());
              this.radii = table.variants.map((_, v) => staticCapsOf(table, v) ?? []);
            }
          } catch {
            // Radii fall back to the authored `fallbackR`; physics still runs.
          }
        }
        const world = new RAPIER.World({ x: 0, y: RAGDOLL_GRAVITY, z: 0 });
        world.integrationParameters.numSolverIterations = RAGDOLL_SOLVER_ITERS;
        this.world = world;
      })().catch((err) => {
        console.warn('[ragdoll] Rapier failed to start — near tier disabled:', err);
        this.enabled = false;
      });
    }
    return this.boot;
  }

  /**
   * A hit landed on a corpse — shove it. `dir` is the shot direction in world
   * space, `zone` picks which capsule takes the impulse (0 head, 1 torso, 2 limb).
   *
   * P421: buffered when no corpse exists yet. `mobHit` arrives on the tick the hp
   * drops, but the `alive: 0` row that hands the body over arrives in the NEXT
   * snapshot, so the killing shot used to be dropped.
   */
  hit(id: number, dir: Vector3, strength: number, zone = 1): void {
    if (!this.enabled) return;
    const c = this.byMob.get(id);
    if (!c) {
      this.pending.set(id, {
        x: dir.x, y: dir.y, z: dir.z, strength, zone, at: this.clock,
      });
      if (this.pending.size > 32) {
        let oldest = -1; let oldestAt = Infinity;
        for (const [k, v] of this.pending) if (v.at < oldestAt) { oldest = k; oldestAt = v.at; }
        if (oldest >= 0) this.pending.delete(oldest);
      }
      return;
    }
    this.shove(c, dir.x, dir.y, dir.z, strength, zone);
  }

  private shove(
    c: Corpse, dx: number, dy: number, dz: number, strength: number, zone: number,
  ): void {
    const cache = this.kinds.get(c.kind);
    if (!cache || !c.bodies.length) return;
    const pick = cache.zoneBody[Math.max(0, Math.min(2, zone | 0))] ?? 0;
    // P426: a bullet outranks the animation — but only economically. Handing the
    // drive 75% less authority was measured to be worse than not touching it: the
    // shot body then free-falls out of the clip and lands on its own capsules
    // (`up` 0.95, still kneeling at 14 s). 0.6 lets the impulse decide WHERE the
    // body goes while the drive still carries it DOWN, which is the "一击杀就
    // 立即瘫软" the owner asked for without losing the fall.
    c.driveScale = Math.min(c.driveScale, 0.6);
    const body = c.bodies[pick];
    if (!body) return;
    // P424: un-latch. The chain may be frozen by the settle latch; the impulse
    // wakes the body it hits and the joint island wakes the rest, but the latch
    // state has to be cleared or `settle` never runs again and `stabilize` stays
    // off for the rest of this corpse's life.
    // P425: a frozen corpse is kinematic, so the impulse would be swallowed —
    // `thaw` puts it back on the dynamic solver first.
    this.thaw(c);
    const t = body.translation();
    body.applyImpulseAtPoint(
      { x: dx * strength, y: dy * strength, z: dz * strength },
      { x: t.x, y: t.y, z: t.z },
      true,
    );
  }

  /** Take a corpse over. Called from `EnemyFleet.onCorpse` on every death, and
   *  from `__tf.ragdolls.demo()` when staging the near tier by hand. */
  spawn(
    mobId: number, kind: number, x: number, y: number, z: number,
    yaw: number, scale: number, clip: number,
  ): void {
    if (!this.enabled || !this.fleet || !this.world) return;
    if (this.anchor) {
      const p = this.anchor();
      const ax = x - p.x; const az = z - p.z;
      if (ax * ax + az * az > RAGDOLL_NEAR_M * RAGDOLL_NEAR_M) return;
    }
    const assets = this.fleet.ragdollSource(kind);
    if (!assets) return;
    const cache = this.kindCache(kind, assets);
    if (!cache) return;

    const c = this.claim(kind, assets);
    if (!c) return; // no slot: the fleet keeps drawing this corpse (far tier)

    this.lastSpawn = { x, y, z, patchY: heightAt(x, z) };
    const n = cache.boneCount;
    // --- 1. the pose the body dies in ---------------------------------------
    // Frame 0 of the death clip is the standing frame every clip starts from,
    // and it is exactly what the far tier is drawing at this instant, so the
    // handover has nothing to jump between. The authored collapse is NOT played
    // here any more (that was C) — the chain is pulled into it instead, see 1b.
    if (!this.fleet.poseMatrices(kind, clip, 0, c.frame)) {
      this.release(c, false);
      return;
    }

    const vScale = ((assets.uScale as any).value ?? 1) * scale;
    const vOff = (assets.uOffset as any).value as Vector3;
    // N: bake -> drawn metres, exactly the shader's `skinned * uScale + uOffset`.
    const nm = new Matrix4().makeScale(vScale, vScale, vScale);
    nm.setPosition(vOff.x * scale, vOff.y * scale, vOff.z * scale);
    // P: corpse placement (feet on the terrain, heading locked at death).
    // P421: `+PI` because the rig faces +Z while game yaw 0 faces -Z.
    const pmat = new Matrix4().compose(
      new Vector3(x, y, z),
      new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw + MESH_YAW_OFFSET),
      new Vector3(1, 1, 1),
    );
    const pn = new Matrix4().multiplyMatrices(pmat, nm);
    // boneWorld_bake = skin * bindWorld; then draw and world.
    const worldArr = new Float32Array(n * 16);
    const tmp = new Matrix4();
    const bindW = assets.bindWorld as Matrix4[];

    /** Put the rig at world height `py` and fill `worldArr` with bone worlds. */
    const placeAt = (py: number): void => {
      pmat.setPosition(x, py, z);
      pn.multiplyMatrices(pmat, nm);
      c.k.copy(pn).invert();
      for (let i = 0; i < n; i++) {
        tmp.fromArray(c.frame, i * 16).multiply(bindW[i]).premultiply(pn);
        tmp.toArray(worldArr, i * 16);
      }
    };
    const buildRig = () => buildRagdollRig({
      world: worldArr, parent: cache.parent, spec: cache.spec,
      mass: RAGDOLL_MASS * scale,
    });

    // P425: the body is born ON the terrain, measured from its OWN capsules.
    // P424 lifted it above the highest point of a fixed ±0.7 m grid, which on a
    // slope is half a metre of uphill that the body never touches — the owner's
    // "死亡的时候会往上位移了一下". The capsules are the only thing that can
    // hit the ground, so the fit uses their footprint instead: lowest capsule
    // bottom vs highest ground under that capsule, then one shift.
    let py = Math.max(y, heightAt(x, z));
    placeAt(py);
    let rig = buildRig();
    const fit = this.fitHeight(rig.bodies);
    const dy = fit.dy;
    if (Math.abs(dy) > 1e-3) { py += dy; placeAt(py); rig = buildRig(); }
    // QA: what the fit actually had to correct, and which capsules it used.
    this.lastFit = {
      dy: +dy.toFixed(3), wanted: +fit.dy.toFixed(3),
      minBottom: +(fit.minBottom - (py - fit.dy)).toFixed(3),
      groundMax: +fit.groundMax.toFixed(3),
      low: fit.low,
      bodies: rig.bodies.map((b, i) => (fit.low.includes(i)
        ? { i, y: +(b.p[1] - py).toFixed(3), r: +b.radius.toFixed(3), h: +b.halfHeight.toFixed(3) }
        : null)).filter(Boolean),
    };

    // --- 1a. P430: the reference's bone-sync initial state ------------------
    // `mattvb91/rapierjs-ragdoll` stores `initialBoneWorldQuaternions` once and
    // writes each bone as `bodyQuat × initialQuat`. Our 18 capsules are built
    // from 18 of the 54 bones; the other 36 are followers. Capture both in
    // K-space (`K = inv(P·N)`), the space `writePose` actually writes into.
    // Physics stays EXACTLY the P426 chain — only the skin writer changes.
    c.qb0.length = 0;
    c.qkNow.length = 0;
    c.owner.fill(-1);
    c.boneParent.set(cache.parent);
    c.parentOrdered = true;
    for (let i = 0; i < n; i++) if (cache.parent[i] >= i) c.parentOrdered = false;
    const bp = new Vector3(); const bq = new Quaternion(); const bs = new Vector3();
    const oneB = new Vector3(1, 1, 1);
    for (let j = 0; j < rig.bodies.length; j++) {
      const b = rig.bodies[j];
      tmp.compose(
        new Vector3(b.p[0], b.p[1], b.p[2]),
        new Quaternion(b.q[0], b.q[1], b.q[2], b.q[3]), oneB,
      ).premultiply(c.k);
      tmp.decompose(bp, bq, bs);
      c.qb0.push(bq.clone());
      c.qkNow.push(new Quaternion());
      c.owner[b.bone] = j;
    }
    const kW: Matrix4[] = [];
    for (let i = 0; i < n; i++) {
      const m = new Matrix4().fromArray(worldArr, i * 16).premultiply(c.k);
      m.decompose(bp, bq, bs);
      kW.push(m);
      c.q0[i] = bq.clone();
      c.localPos[i] = new Vector3();
    }
    const invParent = new Matrix4();
    for (let i = 0; i < n; i++) {
      if (c.owner[i] >= 0) continue;
      const p = cache.parent[i];
      if (p >= 0 && p < i) {
        invParent.copy(kW[p]).invert();
        c.localPos[i].setFromMatrixPosition(
          new Matrix4().multiplyMatrices(invParent, kW[i]));
      }
    }

    // --- 1b. the clip is a TARGET POSE, not a movie -------------------------
    // P426 replaces P425's stack (kinematic clip → velocity hand-over →
    // post-landing shape latch → driven topple) with the reference
    // architecture: every body is Dynamic from birth, and a damped angular drive
    // pulls it onto the clip's CURRENT frame, with its authority decaying to
    // zero over about a second. The clip is never played *on* the bodies, so
    // there is no hand-over frame, no kinematic phase, and no instant where
    // physics inherits a pose it cannot hold. See `RAGDOLL_DRIVE_*`.
    const clipSeconds = this.fleet.poseSeconds(kind, clip);
    c.clip = clip;
    c.clipSeconds = clipSeconds;
    c.x = x;
    c.z = z;
    c.mass = RAGDOLL_MASS * scale;
    c.nm = nm;
    c.pmat = pmat;
    c.pn = pn;
    c.worldArr = worldArr;
    c.tgtAge = -1;
    c.driveScale = 1;
    c.driveW = 1;
    // The target buffers are the capsule transforms of the pose the body dies
    // in — which is exactly what `placeAt` just wrote into `worldArr`, so the
    // first `driveTarget` has nothing to correct.
    const nb = rig.bodies.length;
    if (c.tgtP.length !== nb * 3 || c.tgtQ.length !== nb * 4) {
      c.tgtP = new Float32Array(nb * 3);
      c.tgtQ = new Float32Array(nb * 4);
    }

    const world = this.world;
    c.bodies.length = 0;
    c.joints.length = 0;
    c.jointA.length = 0;
    c.jointB.length = 0;
    c.capHalf.length = 0;
    c.capR.length = 0;
    for (const b of rig.bodies) {
      // P425: the collider's half-height and radius, for the terrain clamp.
      c.capHalf.push(b.ball ? 0 : b.halfHeight);
      c.capR.push(b.radius * RAGDOLL_PHYS_RADIUS);
      // P426: DYNAMIC from birth, always. The drive decides how much of the
      // clip's pose the solver honours in the first second; after that it is a
      // plain ragdoll. A kinematic phase was tried in P425 and cost more than it
      // bought: bodies stepped as kinematic are ASLEEP, so the hand-over had to
      // remember `setBodyType(Dynamic, true)` + an explicit `wakeUp()` or the
      // chain hung in the air, motionless, forever.
      const rb = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(b.p[0], b.p[1], b.p[2])
          .setRotation({ x: b.q[0], y: b.q[1], z: b.q[2], w: b.q[3] })
          .setLinearDamping(RAGDOLL_LINEAR_DAMP)
          .setAngularDamping(RAGDOLL_ANGULAR_DAMP)
          // P424: the ground is a THIN trimesh patch (no thickness), and corpses
          // were caught 1-2 m under it with the surface raycast still right
          // there — the chain punched through a triangle edge and kept going.
          // CCD is the cheap fix; 18 bodies per near corpse is affordable.
          .setCcdEnabled(true),
      );
      // P424: slimmer than the hit capsule (see RAGDOLL_PHYS_RADIUS) — at full
      // width the limbs are born inside the torso and the solver tears the chain
      // apart trying to separate them.
      const pr = b.radius * RAGDOLL_PHYS_RADIUS;
      const desc = b.ball
        ? RAPIER.ColliderDesc.ball(pr)
        : RAPIER.ColliderDesc.capsule(Math.max(1e-3, b.halfHeight), pr);
      desc.setDensity(rig.density);
      // P424: 1.2, not 0.85. A corpse on a 30-40° slope was still sliding six
      // seconds after landing (13 mm of bone travel per frame, never settling);
      // a body in grass and dirt does not slide.
      desc.setFriction(1.2);
      desc.setRestitution(0.05);
      world.createCollider(desc, rb);
      c.bodies.push(rb);
    }
    for (const j of rig.joints) {
      const joint = world.createImpulseJoint(
        RAPIER.JointData.spherical(
          { x: j.a[0], y: j.a[1], z: j.a[2] },
          { x: j.b[0], y: j.b[1], z: j.b[2] },
        ),
        c.bodies[j.parent], c.bodies[j.child], true,
      );
      // Adjacent capsules overlap at the joint; letting them collide makes the
      // chain jitter instead of hang.
      joint.setContactsEnabled(false);
      c.joints.push(joint);
      // P423: Rapier's spherical joint has no angular limits (`setLimits` only
      // applies to prismatic/revolute), so keeping the chain human-shaped is
      // entirely up to the drive in `driveRoot`. These two arrays stay because
      // the blow-up probe measures joint stretch through them.
      c.jointA.push(j.parent);
      c.jointB.push(j.child);
      c.anchors.push({ a: j.a, b: j.b });
    }
    // P426: the pelvis is the one capsule that is nobody's child. It is not
    // driven on its own — see `driveRoot` for the joint-tearing that costs — but
    // it is the index the QA reads, and it is where the chain's pose comes from.
    {
      const isChild = new Uint8Array(c.bodies.length);
      for (const j of rig.joints) isChild[j.child] = 1;
      c.rootBody = 0;
      for (let i = 0; i < isChild.length; i++) {
        if (!isChild[i]) { c.rootBody = i; break; }
      }
      c.promoted = false;
      c.rootY0 = c.bodies[c.rootBody].translation().y;
      // P426: the WHOLE chain starts kinematic — see `driveRoot`. A kinematic
      // pelvis with dynamic limbs was tried and tears itself apart: the feet are
      // pinned by friction, the pelvis is not, and `probe-corpse-view` measured
      // `jointGap 0.131` plus a foot flung at 16 m/s before `freeze` locked the
      // corpse in mid-air. Moving every capsule together means the joints never
      // stretch, because nothing is being asked to hold two motions at once.
      for (const b of c.bodies) {
        const p = b.translation();
        const q = b.rotation();
        b.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, false);
        b.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
        b.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
      }
    }

    // --- 3. terrain ---------------------------------------------------------
    if (c.ground) { world.removeRigidBody(c.ground); c.ground = null; }
    c.ground = this.makeGround(x, z);

    // --- 4. per-bone attach, folded into one matrix each ---------------------
    // `writePose` emits `K · bodyWorld · m[i]` per bone as that bone's WORLD
    // matrix, and then lets `Skeleton.update()` flatten it with `bindWorld⁻¹`
    // into the baked skin row. P423: this replaced writing `boneMatrices`
    // directly — that array is a plain Float32Array reference the GPU copy is
    // made from once, so every corpse was skinned by all-zero matrices and had
    // no pixels at all (see `build`).
    const pnCopy = new Matrix4().copy(pn);
    for (let i = 0; i < n; i++) {
      c.attachBody[i] = rig.attach[i].body;
      c.m[i] = rig.attach[i].body >= 0
        // Body space -> bone, world space: the rig already captured this offset
        // in the pose the body dies in.
        ? new Matrix4().fromArray(rig.attach[i].offset)
        // Nothing above it: its world pose is `pn · skinRow · bindWorld`.
        : new Matrix4().fromArray(c.frame, i * 16).multiply(bindW[i]).premultiply(pnCopy);
    }

    // --- 5. bookkeeping -----------------------------------------------------
    c.mobId = mobId;
    c.age = 0;
    c.quiet = 0;
    c.slept = false;
    // P426: the drive's authority is per-death, not per-slot.
    c.driveScale = 1;
    c.tgtAge = -1;
    // P426: where in its own timeline the drive stops following this clip.
    c.tgtEnd = -1;
    // QA: `lastDrive` follows the newest corpse (the one a probe just killed).
    this.lastDrive = {
      mob: mobId, clip, clipSeconds: +clipSeconds.toFixed(2), passed: null,
      w: 1, age: 0, top: 1.6, span: 0.6, err: 0, spin: 0,
    };
    // P423: THE placement. `K = inv(pn)` folds the corpse's position and heading
    // OUT of the skin matrices, so something has to put them back — the root.
    // Without this every corpse in the world was drawn at the world origin:
    // measured `root.position = (0,0,0)` while the body's physics capsules sat
    // at (-218, 202, 65), which is exactly the owner's "打死丧尸模型会直接消失"
    // (the body is 300 m away under the sea, not invisible at all).
    c.root.position.set(x, py, z);
    c.py = py;
    // P425: the mesh is drawn at the height the far tier handed over at, and
    // eased up to the fitted physics height over `RAGDOLL_HANDOVER_SECONDS`
    // (see `writePose`) — the body must not appear to hop on the death frame.
    c.dy0 = y - py;
    c.root.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), yaw + MESH_YAW_OFFSET);
    const sxz = vScale / Math.max(1e-6, scale); // uScale alone, for the mesh
    (c.inner.scale as Vector3).setScalar(sxz * scale);
    c.inner.position.copy(vOff).multiplyScalar(scale);
    c.root.visible = true;
    c.meshes.forEach((m) => { m.visible = true; });

    this.byMob.set(mobId, c);
    this.fleet.setGhost(mobId, true);
    this.writePose(c);

    const queued = this.pending.get(mobId);
    this.pending.delete(mobId);
    // P426: nothing else is applied at birth. An unshot corpse used to get a
    // deterministic sideways `topple()` because a frame-0 body (a standing pose)
    // buckles straight down into a heap; the drive now carries the clip's own
    // collapse, which is authored to go over to one side, so the push would only
    // fight it.
    if (queued && this.clock - queued.at < 0.5) {
      this.shove(c, queued.x, queued.y, queued.z, queued.strength, queued.zone);
    }
  }

  /** Static collider patch of the terrain around (x, z). */
  private makeGround(x: number, z: number): RAPIER.RigidBody {
    const world = this.world!;
    const n = Math.round((GROUND_HALF_M * 2) / GROUND_STEP_M) + 1;
    const verts = new Float32Array(n * n * 3);
    for (let iz = 0; iz < n; iz++) {
      const wz = z - GROUND_HALF_M + iz * GROUND_STEP_M;
      for (let ix = 0; ix < n; ix++) {
        const wx = x - GROUND_HALF_M + ix * GROUND_STEP_M;
        const o = (iz * n + ix) * 3;
        verts[o] = wx;
        verts[o + 1] = heightAt(wx, wz);
        verts[o + 2] = wz;
      }
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let p = 0;
    for (let iz = 0; iz < n - 1; iz++) {
      for (let ix = 0; ix < n - 1; ix++) {
        const a = iz * n + ix; const b = a + 1; const cc = a + n; const d = cc + 1;
        idx[p++] = a; idx[p++] = cc; idx[p++] = b;
        idx[p++] = b; idx[p++] = cc; idx[p++] = d;
      }
    }
    const rb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    world.createCollider(
      RAPIER.ColliderDesc.trimesh(verts, idx).setFriction(1).setRestitution(0),
      rb,
    );
    return rb;
  }

  /** Per-kind constants. Null when the capsule spec cannot be resolved against
   *  this body's bones (a renamed rig) — the pass then stays on the far tier
   *  instead of building a rig with missing limbs. */
  private kindCache(kind: number, assets: any): KindCache | null {
    const hit = this.kinds.get(kind);
    if (hit) return hit;
    const bones = assets.skeleton.bones as any[];
    const names = bones.map((b) => canonBone(b.name));
    const find = (n: string): number => {
      const c = canonBone(n);
      let i = names.indexOf(c);
      if (i >= 0) return i;
      i = names.indexOf(`${c}armature`);
      if (i >= 0) return i;
      for (let k = 0; k < names.length; k++) if (names[k].startsWith(c)) return k;
      return -1;
    };
    const variant = enemyBodyIndex(kind);
    const radii = this.radii?.[variant] ?? null;
    const spec: KindCache['spec'] = [];
    const specIds: string[] = [];
    for (let i = 0; i < ENEMY_HIT_CAPSULE_SPEC.length; i++) {
      const s: any = ENEMY_HIT_CAPSULE_SPEC[i];
      const pair = s[assets.rig] as string[];
      const from = find(pair[0]);
      const to = pair.length > 1 ? find(pair[1]) : -1;
      if (from < 0) continue;
      const r = radii?.[i]?.r ?? s.fallbackR ?? 0.1;
      spec.push({ from, to, radius: r, zone: s.zone ?? 1 });
      specIds.push(s.id);
    }
    // A body missing its head or pelvis is not a body: refuse the rig.
    if (spec.length < 15) return null;
    // Zone -> capsule indices in RIG order (the resolved `spec` may be shorter
    // than the table if a bone failed to resolve, so indexing by table position
    // would point at the wrong body).
    const zoneBody = [-1, -1, -1];
    for (let i = 0; i < specIds.length; i++) {
      if (specIds[i] === 'head') zoneBody[0] = i;
      if (specIds[i] === 'chest') zoneBody[1] = i;
      if (zoneBody[2] < 0 && spec[i].zone === 2) zoneBody[2] = i;
    }
    if (zoneBody[1] < 0) zoneBody[1] = 0;
    if (zoneBody[2] < 0) zoneBody[2] = zoneBody[1];
    if (zoneBody[0] < 0) zoneBody[0] = 0;
    const cache: KindCache = {
      boneCount: assets.boneCount,
      parent: assets.boneParent,
      spec,
      zoneBody,
      ibm: (assets.bindWorld as Matrix4[]).map((m) => m.clone().invert()),
    };
    this.kinds.set(kind, cache);
    return cache;
  }

  /** Find a free slot for `kind`, or (only when this kind already holds
   *  SLOTS_PER_BODY rigs) free the oldest corpse of that kind.
   *
   *  P423: the first version recycled the oldest LIVE corpse of the kind before
   *  it ever checked the pool size, so the second death of a kind always stole
   *  the rig of the first one — measured: `__tf.ragdolls.demo(6)` (two corpses
   *  per kind) produced THREE active rigs. On screen that is the owner's report
   *  exactly: you kill a body, the corpse that was lying next to it disappears,
   *  and only one rig per body type ever exists. Pool growth has to come before
   *  recycling. */
  private claim(kind: number, assets: any): Corpse | null {
    const mine: Corpse[] = [];
    let victim: Corpse | null = null;
    for (const c of this.corpses) {
      if (c.kind !== kind) continue;
      if (c.mobId < 0) return c; // a built-but-free slot is always the cheapest
      mine.push(c);
      if (!victim || c.age > victim.age) victim = c;
    }
    if (mine.length < SLOTS_PER_BODY) {
      const built = this.build(kind, assets);
      if (built) this.corpses.push(built);
      return built;
    }
    if (victim) {
      this.release(victim);
      return victim;
    }
    return null;
  }

  private build(kind: number, assets: any): Corpse | null {
    const boneCount = assets.boneCount as number;
    const cache = this.kinds.get(kind);
    if (!cache) return null;
    const bones = cloneBones(assets.skeleton.bones as any[]);
    // P423: the skeleton is fed the BIND-WORLD inverses, so `Skeleton.update()`
    // turns each bone's world matrix back into exactly the baked skin row
    // (`boneWorld * bindWorld⁻¹`). See `writePose` — the corpse writes bone
    // world matrices and lets three do the flattening, because a hand-written
    // `boneMatrices` array does NOT reach the GPU in this build: `__tf.ragdolls
    // .demo(3)` reported 8 drawn parts / 32 draw calls, and forcing identity
    // matrices changed no pixel, i.e. the vertex shader was reading the zeros
    // the array had at construction time. Owner: "打死丧尸模型会直接消失".
    const skeleton = new Skeleton(bones, cache.ibm);
    const mats = (assets.parts as any[]).map((part) => {
      const m = new MeshStandardNodeMaterial();
      m.color = new Color(CORPSE_COLOR);
      m.map = part.material.map ?? null;
      m.normalMap = part.material.normalMap ?? null;
      m.roughness = part.material.roughness ?? 0.92;
      m.metalness = 0;
      m.side = DoubleSide;
      return m;
    });

    const root = new Group();
    const holder = new Group();
    const inner = new Group();
    root.add(holder);
    root.add(inner);
    const meshes: SkinnedMesh[] = [];
    for (let i = 0; i < assets.parts.length; i++) {
      const m = new SkinnedMesh(assets.parts[i].geometry, mats[i]);
      m.frustumCulled = false;
      // Identity bind matrix + `detached`: with three's default `attached` the
      // renderer recomputes `bindMatrixInverse = matrixWorld⁻¹` every frame, the
      // model matrix cancels itself out and the corpse sits at the origin.
      m.bind(skeleton, new Matrix4());
      m.bindMode = 'detached';
      m.castShadow = true;
      m.receiveShadow = true;
      inner.add(m);
      meshes.push(m);
    }
    // The bones are deliberately NOT parented into the scene graph. three walks
    // the tree every frame and would overwrite `matrixWorld` from the bind-pose
    // locals; the solver owns those matrices, so `Skeleton.update()` is the only
    // writer (it reads `bones[i].matrixWorld`, which costs one structure read).
    root.visible = false;
    this.group.add(root);

    return {
      kind, root, holder, inner, meshes, skeleton, bones,
      bodies: [], joints: [], jointA: [], jointB: [], anchors: [], ground: null,
      attachBody: new Int32Array(boneCount).fill(-1),
      m: new Array(boneCount),
      k: new Matrix4(),
      kq: new Array(boneCount),
      bodyQ: Array.from({ length: boneCount }, () => new Quaternion()),
      rootY0: 0,
      q0: new Array(boneCount),
      qb0: [],
      qkNow: [],
      owner: new Int32Array(boneCount).fill(-1),
      localPos: new Array(boneCount),
      boneParent: new Int32Array(boneCount).fill(-1),
      parentOrdered: true,
      frame: new Float32Array(boneCount * 16),
      mobId: -1, age: 0, quiet: 0, slept: false, py: 0, dy0: 0,
      clip: 0, clipSeconds: 0, tgtStart: 0, tgtEnd: -1, x: 0, z: 0, mass: 1,
      nm: null, pmat: null, pn: null, worldArr: null,
      tgtP: new Float32Array(3), tgtQ: new Float32Array(4), tgtAge: -1,
      driveW: 0, driveScale: 1, rootBody: 0,
      promoted: false,
      capHalf: [], capR: [],
    };
  }

  /**
   * Free a slot. `restoreGhost` decides what happens to the FAR-tier copy:
   *   - `true` (slot pressure): the instance must come back or a young corpse
   *     vanishes; it is holding the same death-clip pose, so it reads as a body
   *     that already fell.
   *   - `false` (natural expiry): leave it collapsed. Un-ghosting first draws the
   *     corpse a second time in the frame the mesh disappears — the "倒地的尸体
   *     又站起来" read.
   */
  private release(c: Corpse, restoreGhost = true): void {
    const world = this.world;
    if (world) {
      for (const b of c.bodies) world.removeRigidBody(b);
      if (c.ground) world.removeRigidBody(c.ground);
    }
    c.bodies.length = 0;
    c.joints.length = 0;
    c.jointA.length = 0;
    c.jointB.length = 0;
    c.anchors.length = 0;
    c.capHalf.length = 0;
    c.capR.length = 0;
    c.ground = null;
    c.quiet = 0;
    c.slept = false;
    if (c.mobId >= 0) {
      this.byMob.delete(c.mobId);
      this.pending.delete(c.mobId);
      if (restoreGhost) this.fleet?.setGhost(c.mobId, false);
      c.mobId = -1;
    }
    c.root.visible = false;
    c.meshes.forEach((m) => { m.visible = false; });
    c.py = 0;
    c.dy0 = 0;
  }

  /* P426: `stabilize` is gone. It was a joint-space spring holding a latched
   * shape so the chain would not curl into a ball over 15 s — a second spring,
   * aimed at a second target, fighting the same physics as the drive. With the
   * reference architecture there is nothing to hold: the drive's target IS the
   * clip's pose for this frame, and once its weight reaches zero the chain is a
   * plain ragdoll, which is what a corpse should be. If a resting chain starts
   * curling again (P423's 368 mm/frame pathology), the fix belongs in the
   * drive's tail, not in a second spring. */

  /** P424: the settle latch. A chain resting on a trimesh never reaches Rapier's
   *  own sleep threshold — measured 0/18 asleep after 12 s with 0.05-0.1 m/s of
   *  residual motion, i.e. a permanent ~2 mm/frame shimmer *plus* full solver
   *  cost for every rig. Once the whole chain has been under the thresholds for
   *  `RAGDOLL_SETTLE_HOLD`, put it to sleep by hand: bone travel drops to exactly
   *  0 and the island stops stepping. A later shot wakes it (`shove`). */
  private settle(c: Corpse, dt: number, age: number): void {
    // P426: no age gate any more — the drive IS the gate. Sleeping a body the
    // drive is still holding would freeze it mid-collapse. (P424 used a 1 s
    // minimum age for this, which is far too early for a 2.8 s clip.)
    if (c.slept || this.driveAuthority(c) > RAGDOLL_DRIVE_FLOOR) return;
    let lin2 = 0; let ang2 = 0;
    for (const b of c.bodies) {
      const v = b.linvel(); const w = b.angvel();
      const l = v.x * v.x + v.y * v.y + v.z * v.z;
      const a = w.x * w.x + w.y * w.y + w.z * w.z;
      if (l > lin2) lin2 = l;
      if (a > ang2) ang2 = a;
    }
    const lin = Math.sqrt(lin2);
    // Backstop: an old corpse creeping under the freeze speed is stopped even if
    // it never gets quiet enough for the tidy path below.
    if (age > RAGDOLL_FREEZE_AGE) {
      if (lin < RAGDOLL_FREEZE_LIN) { this.freeze(c); return; }
      // ... and an old corpse still sliding gets stopped anyway, as long as it is
      // actually down on the ground: a body that is falling off a cliff must keep
      // falling. Two seconds of slow sliding is not a fall, it is the corpse
      // refusing to let go, and the eye reads it as twitching.
      let cx = 0; let cz = 0; let yMin = Infinity;
      for (const b of c.bodies) {
        const t = b.translation();
        cx += t.x; cz += t.z;
        if (t.y < yMin) yMin = t.y;
      }
      cx /= Math.max(1, c.bodies.length); cz /= Math.max(1, c.bodies.length);
      const gy = this.groundY(cx, cz);
      if (gy !== null && yMin - gy < 1) { this.freeze(c); return; }
    }
    if (lin2 > RAGDOLL_SETTLE_LIN * RAGDOLL_SETTLE_LIN
      || ang2 > RAGDOLL_SETTLE_ANG * RAGDOLL_SETTLE_ANG) {
      c.quiet = 0;
      return;
    }
    c.quiet += dt;
    if (c.quiet < RAGDOLL_SETTLE_HOLD) return;
    this.freeze(c);
  }

  /** P424 QA: capture what a blow-up looks like the frame it is caught. */
  private recordBlowup(c: Corpse, speed: number): void {
    const pa = new Vector3(); const pb = new Vector3();
    let gap = 0;
    for (let j = 0; j < c.jointA.length; j++) {
      const A = c.bodies[c.jointA[j]]; const B = c.bodies[c.jointB[j]];
      if (!A || !B) continue;
      const ta = A.translation(); const qa = A.rotation();
      const tb = B.translation(); const qb = B.rotation();
      const ja = c.anchors[j];
      pa.set(ta.x, ta.y, ta.z);
      pb.set(tb.x, tb.y, tb.z);
      if (ja) {
        pa.add(new Vector3(ja.a[0], ja.a[1], ja.a[2]).applyQuaternion(
          new Quaternion(qa.x, qa.y, qa.z, qa.w)));
        pb.add(new Vector3(ja.b[0], ja.b[1], ja.b[2]).applyQuaternion(
          new Quaternion(qb.x, qb.y, qb.z, qb.w)));
      }
      gap = Math.max(gap, pa.distanceTo(pb));
    }
    const t0 = c.bodies[0]?.translation();
    this.lastBlowup = {
      age: +c.age.toFixed(2), speed: +speed.toFixed(2), jointGap: +gap.toFixed(3),
      bodyY: t0 ? +t0.y.toFixed(2) : 0, rootY: +c.root.position.y.toFixed(2),
    };
    console.warn('[ragdoll] blow-up', JSON.stringify(this.lastBlowup));
  }

  /** Put a settled corpse to sleep for good (until something hits it).
   *
   *  P425: `sleep()` alone is not enough on real terrain — a body frozen while a
   *  capsule is a few centimetres inside the ground is woken by the solver's
   *  penetration resolution the very next step and then never sleeps again:
   *  measured `slept` true but `0/18 asleep` and 2.3 mm/frame of creep, with
   *  `settle` short-circuited for the rest of the corpse's life. A kinematic body
   *  cannot be pushed or woken by contacts at all, which is exactly what a
   *  corpse lying on the ground should be. `thaw` puts it back. */
  private freeze(c: Corpse): void {
    for (const b of c.bodies) {
      // Zero first: a body asleep with 8 m/s on it wakes up with 8 m/s on it.
      b.setLinvel({ x: 0, y: 0, z: 0 }, false);
      b.setAngvel({ x: 0, y: 0, z: 0 }, false);
      b.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, false);
      b.sleep();
    }
    c.slept = true;
    c.quiet = 0;
  }

  /** P425: un-freeze a corpse that a bullet just hit, so it can be shoved. */
  private thaw(c: Corpse): void {
    if (!c.slept) { c.quiet = 0; return; }
    for (const b of c.bodies) {
      b.setBodyType(RAPIER.RigidBodyType.Dynamic, false);
      b.setLinvel({ x: 0, y: 0, z: 0 }, false);
      b.setAngvel({ x: 0, y: 0, z: 0 }, false);
      b.wakeUp();
    }
    c.slept = false;
    c.quiet = 0;
  }

  /** P425: no capsule may end a step below the terrain.
   *
   *  The ground is a THIN trimesh patch (a heightfield was tried, see P424): a
   *  capsule caught on a triangle edge slides between two triangles and the body
   *  sinks into the hill — measured yMin 0.39 m below the surface with a 0.60 m
   *  span, i.e. the corpse draws as a lump in the grass instead of a body, which
   *  is the owner's "经常躺不到地上". CCD catches fast tunnelling, not this slow
   *  grinding, so the field enforces the invariant itself: every step, lift the
   *  whole chain by whatever the worst capsule is short, and kill its downward
   *  velocity so it does not dive again. Rigid, so it reads as the body settling
   *  onto the ground rather than as one limb being pushed.
   */
  private unbury(c: Corpse): void {
    const n = c.bodies.length;
    let need = 0;
    for (let i = 0; i < n; i++) {
      const b = c.bodies[i];
      const t = b.translation();
      const q = b.rotation();
      const axisY = Math.abs(1 - 2 * (q.x * q.x + q.z * q.z));
      const bottom = t.y - (axisY * c.capHalf[i] + c.capR[i]);
      const deficit = heightAt(t.x, t.z) - bottom;
      if (deficit > need) need = deficit;
    }
    if (need <= 0.02) return;
    const up = Math.min(need - 0.02, 0.06);
    for (const b of c.bodies) {
      const t = b.translation();
      const v = b.linvel();
      b.setTranslation({ x: t.x, y: t.y + up, z: t.z }, true);
      if (v.y < 0) b.setLinvel({ x: v.x, y: 0, z: v.z }, true);
    }
  }

  /** P426: rebuild this corpse's TARGET capsule transforms from the death clip.
   *
   *  Called once per rendered frame (not per physics substep): the drive samples
   *  the clip at render rate and every substep inside that frame reuses the same
   *  target, which is also what makes the result independent of how many
   *  substeps the accumulator happened to run.
   *
   *  The clip is read at `c.age`, clamped to its own length by `poseMatrices`, so
   *  a corpse that outlives its clip simply holds the last frame. That is fine
   *  now: the drive has faded out well before the clip ends, so the last frame is
   *  a target nobody is steering towards any more.
   */
  private driveTarget(c: Corpse): void {
    const fleet = this.fleet;
    // Nothing is driving any more: the clip target is dead weight (and reading
    // the clip costs a pose build plus eighteen matrix products per frame).
    if (this.driveAuthority(c) < RAGDOLL_DRIVE_FLOOR) return;
    const assets = fleet?.ragdollSource(c.kind);
    const cache = this.kinds.get(c.kind);
    const nm = c.nm; const pmat = c.pmat; const pn = c.pn; const wa = c.worldArr;
    if (!fleet || !assets || !cache || !nm || !pmat || !pn || !wa) return;
    // P426: follow the clip's COLLAPSE SECTION only — from the frame the body
    // starts to go down to the frame it is lowest, offset by the corpse's age so
    // the fall begins on the death frame. See `clipFloor`.
    if (c.tgtEnd < 0) {
      const f = this.clipFloor(c.kind, c.clip);
      c.tgtStart = f.start;
      c.tgtEnd = f.end;
    }
    const t = Math.min(c.tgtStart + c.age, c.tgtEnd);
    if (c.tgtAge === t) return;
    if (!fleet.poseMatrices(c.kind, c.clip, t, c.frame)) return;
    c.tgtAge = t;
    pmat.setPosition(c.x, c.py, c.z);
    pn.multiplyMatrices(pmat, nm);
    const bones = c.bones.length;
    const bW = assets.bindWorld as Matrix4[];
    const tmp = this.tmp4;
    for (let i = 0; i < bones; i++) {
      tmp.fromArray(c.frame, i * 16).multiply(bW[i]).premultiply(pn);
      tmp.toArray(wa, i * 16);
    }
    poseCapsules(wa, cache.spec, c.tgtP, c.tgtQ);
    this.liftTarget(c);
  }

  /** P426: raise the clip's target pose until no capsule of it is inside the
   *  terrain.
   *
   *  While the chain is kinematic nothing pushes back, so the clip's lying pose
   *  can be half a metre under a slope; the moment it is handed to the solver,
   *  resolving that penetration flings a limb and trips the blow-up guard, which
   *  `freeze` answers by locking the corpse solid — measured on a live kill as
   *  `1.29 m above ground, 0.0 mm/frame`, a body frozen in mid-collapse, which
   *  reads exactly like "躺不到地上".
   *
   *  One uniform lift, not a per-capsule fit: the pose must stay the pose. It is
   *  the same trick as `unbury`, applied to the target instead of to bodies that
   *  are allowed to sink in the meantime.
   */
  private liftTarget(c: Corpse): void {
    const n = c.bodies.length;
    const p = c.tgtP;
    const q = c.tgtQ;
    let need = 0;
    for (let i = 0; i < n; i++) {
      // The capsule's own axis decides how far its end sits from its centre;
      // a horizontal one lies `radius` off the floor, not `half + radius`.
      const axisY = Math.abs(1 - 2 * (q[i * 4] * q[i * 4] + q[i * 4 + 2] * q[i * 4 + 2]));
      const bottom = p[i * 3 + 1] - (axisY * c.capHalf[i] + c.capR[i]);
      const deficit = heightAt(p[i * 3], p[i * 3 + 2]) - bottom;
      if (deficit > need) need = deficit;
    }
    if (need <= 0.01) return;
    for (let i = 0; i < n; i++) p[i * 3 + 1] += need;
  }

  /** P426: play the clip's COLLAPSE on the chain as a kinematic pose, then hand
   *  every capsule back to the solver at once.
   *
   *  ## Why the chain cannot be talked down, in one measurement each
   *
   *  - Springs on all 18 capsules (inertia-correct, 250 rad/s² capped): the chest
   *    sat at `up 0.99` for eight seconds against a 97° target. Removing the
   *    twist (a capsule is symmetric, so half the quaternion error is invisible
   *    spin — measured 2-3 rad/s of it) did not change the outcome.
   *  - Plus a position drive on the pelvis: the pelvis reached the clip's lying
   *    POSITION to 0.07 m — translation was never the problem — while its own
   *    axis stayed at 0.98 against a target of -0.14.
   *  - Plus a velocity servo on the pelvis (`setAngvel`, 7 rad/s): still 0.96.
   *  - Plus a kinematic PELVIS with dynamic limbs: the joints tore —
   *    `jointGap 0.131`, a foot flung at 16 m/s, `freeze` locking the corpse in
   *    mid-air.
   *
   *  `probe-torque-kick` rules the API out, so the answer is mechanical: a
   *  ragdoll standing in a death pose is a TRIPOD. Both feet are pinned by 1.2
   *  friction, the legs are a near-straight column from hip to foot, and every
   *  newton-metre of toppling torque is answered back through that column into
   *  the contact. Force cannot topple a tripod, it squats it — which is exactly
   *  the "0.72 m above ground, span 0.78 m" heap the owner complained about.
   *
   *  ## What this does instead
   *
   *  Every capsule is KinematicPositionBased while the clip's collapse plays, and
   *  is moved onto the clip's own capsule targets — one consistent pose, so no
   *  joint is ever asked to hold two motions and nothing can tear. Then, in one
   *  frame, all of them become Dynamic. That is the animation→physics blend, in
   *  its plainest form, and the reason it is safe here is `clipFloor`: the
   *  section being played ends on the frame where the body is LOWEST, so the
   *  hand-over happens with a body already on the ground rather than kneeling.
   *  P425 played the whole clip, handed over at the stand-up frame, and got a
   *  corpse that pushed itself back up — the section, not the mechanism, was the
   *  bug.
   *
   *  ## The rate limit
   *
   *  `driveTarget` starts the clip where the collapse begins, which is already
   *  ~0.7 m below a standing body. Going there in one frame is the "死亡的时候会
   *  往上/往下位移一下" the owner reported in P425, so each capsule chases its
   *  target at a capped speed and a capped turn rate. That turns the jump into a
   *  0.35 s slide, and it is the same warp a root-motion blend uses.
   */
  private driveRoot(c: Corpse, dt: number): void {
    const m = c.bodies.length;
    if (!m || c.promoted) return;
    // No target means `driveTarget` never got a pose (no clip, no cache, or the
    // QA `poseScale` knob is at 0). Driving towards the all-zero `tgtP` would
    // walk the corpse towards the world origin, so hand it straight back to the
    // solver instead and let it be a plain ragdoll.
    if (c.tgtEnd < 0) { this.promote(c); return; }
    // QA only (nothing is scaled by it): 1 while the chain is kinematic.
    c.driveW = this.driveAuthority(c);
    const win = Math.max(0.05, c.tgtEnd - c.tgtStart);
    const maxStep = RAGDOLL_DRIVE_ROOT_SPEED * dt;
    const maxTurn = RAGDOLL_DRIVE_ROOT_TURN * dt;
    let settled = true;
    for (let i = 0; i < m; i++) {
      const b = c.bodies[i];
      const p = b.translation();
      const q = b.rotation();
      // --- position -------------------------------------------------------
      let dx = c.tgtP[i * 3] - p.x;
      let dy = c.tgtP[i * 3 + 1] - p.y;
      let dz = c.tgtP[i * 3 + 2] - p.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 1e-5) {
        const s = Math.min(dist, maxStep) / dist;
        dx *= s; dy *= s; dz *= s;
      } else { dx = 0; dy = 0; dz = 0; }
      b.setNextKinematicTranslation({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
      if (dist > 0.12) settled = false;
      // --- rotation -------------------------------------------------------
      // The sign fix puts both quaternions on one hemisphere first; without it
      // an `a·b < 0` pair makes the shortest arc look like the long way round
      // and a limb spins 270° instead of 90°.
      let bx = c.tgtQ[i * 4]; let by = c.tgtQ[i * 4 + 1];
      let bz = c.tgtQ[i * 4 + 2]; let bw = c.tgtQ[i * 4 + 3];
      let dot = q.x * bx + q.y * by + q.z * bz + q.w * bw;
      if (dot < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; dot = -dot; }
      const ang = 2 * Math.acos(Math.min(1, dot));
      const t = ang > 1e-5 ? Math.min(ang, maxTurn) / ang : 1;
      let qx = q.x + (bx - q.x) * t;
      let qy = q.y + (by - q.y) * t;
      let qz = q.z + (bz - q.z) * t;
      let qw = q.w + (bw - q.w) * t;
      const ql = Math.hypot(qx, qy, qz, qw) || 1;
      qx /= ql; qy /= ql; qz /= ql; qw /= ql;
      b.setNextKinematicRotation({ x: qx, y: qy, z: qz, w: qw });
      if (ang > 0.30) settled = false;
    }
    // Hand over once the clip is spent AND the chain has caught up. The timeout
    // is the safety net: a capsule wedged against geometry may never close the
    // last centimetre, and a corpse must not stay kinematic forever.
    if ((c.age >= win && settled) || c.age > win + 1.5) this.promote(c);
  }

  /** P426: the clip's collapse is over — hand the whole chain to the solver.
   *
   *  By now the bodies are on the ground, so this is not the "hand-over" P425
   *  built a velocity latch and a pose latch around: a lying body that becomes
   *  dynamic simply stays there. It still needs the explicit `wakeUp()` — a body
   *  that has only ever been kinematic has never been stepped by the solver and
   *  is asleep, and P425 lost a whole day to a chain that hung motionless in the
   *  air for exactly this reason.
   */
  private promote(c: Corpse): void {
    c.promoted = true;
    for (const b of c.bodies) {
      b.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      b.wakeUp();
    }
  }

  /** P426 QA: how tall the death clip holds the body at every baked frame,
   *  metres over the spawn plane (the highest capsule over a rig placed with its
   *  feet at y = 0).
   *
   *  This is the number that decides where a clip is worth following TO. These
   *  clips do not end lying down: measured, clip 9 is 1.43 m at 0.4 s, dips to
   *  ~0.7 m around 1.8 s, and is back at 1.4 m on its last frame — a stagger into
   *  a kneel-and-push-up, not a collapse. A drive that follows the whole clip
   *  therefore stands the corpse back up, which is exactly what P425 hit from the
   *  other side. The drive must stop at the frame the body is LOWEST.
   */
  clipProfile(kind: number, clip: number): { t: number; top: number; span: number }[] {
    const fleet = this.fleet;
    const assets = fleet?.ragdollSource(kind);
    // The cache is normally built by the first spawn; a probe may ask before
    // anything has died, so build it on demand.
    const cache = assets ? (this.kinds.get(kind) ?? this.kindCache(kind, assets)) : null;
    if (!fleet || !assets || !cache) return [];
    const bones = assets.bindWorld.length;
    const frame = new Float32Array(bones * 16);
    const wa = new Float32Array(bones * 16);
    const pOut = new Float32Array(cache.spec.length * 3);
    const qOut = new Float32Array(cache.spec.length * 4);
    const vScale = (assets.uScale as any).value ?? 1;
    const vOff = (assets.uOffset as any).value as Vector3;
    const pn = new Matrix4().makeScale(vScale, vScale, vScale);
    pn.setPosition(vOff.x, vOff.y, vOff.z);
    const out: { t: number; top: number; span: number }[] = [];
    const sec = this.fleet.poseSeconds(kind, clip);
    // +1: `poseSeconds` is `(count - 1) / BAKING_FPS`, so the last baked row is
    // exactly `sec`, and leaving it out hid the single most important frame of
    // clip 9 — its last one, which stands the body back up at 1.42 m.
    const nf = Math.max(1, Math.round(sec * 15) + 1);
    const tmp = this.tmp4;
    const bW = assets.bindWorld as Matrix4[];
    for (let f = 0; f < nf; f++) {
      const t = f / 15;
      if (!fleet.poseMatrices(kind, clip, t, frame)) break;
      for (let i = 0; i < bones; i++) {
        tmp.fromArray(frame, i * 16).multiply(bW[i]).premultiply(pn);
        tmp.toArray(wa, i * 16);
      }
      poseCapsules(wa, cache.spec, pOut, qOut);
      let top = -Infinity;
      for (let i = 0; i < cache.spec.length; i++) {
        if (pOut[i * 3 + 1] > top) top = pOut[i * 3 + 1];
      }
      // How SPRAWLED the pose is. A clip can reach the ground bent into a ball
      // (a foetal curl is only 0.6 m of capsule spread for a 1.7 m body), and
      // holding that shape is what "curled into a ball" looks like on screen —
      // so the frame to stop on is chosen by span, not by height alone.
      let span = 0;
      for (let i = 0; i < cache.spec.length; i++) {
        for (let j = i + 1; j < cache.spec.length; j++) {
          const d = Math.hypot(
            pOut[i * 3] - pOut[j * 3],
            pOut[i * 3 + 1] - pOut[j * 3 + 1],
            pOut[i * 3 + 2] - pOut[j * 3 + 2],
          );
          if (d > span) span = d;
        }
      }
      out.push({ t: +t.toFixed(2), top: +top.toFixed(2), span: +span.toFixed(2) });
    }
    return out;
  }

  /** P426: the section of a death clip the drive follows — `[start, end]`, in
   *  clip seconds, where `start` is the frame the body begins to go DOWN and
   *  `end` is the frame it is lowest.
   *
   *  Both ends matter and neither is the clip's own ends:
   *
   *  - `end`: clip 9 measures 1.58 m standing, 0.19 m at 2.40 s, flat to 2.73 s,
   *    then **1.42 m on its last frame**. The tail stands the body back up (a
   *    get-up, or the exporter's return to bind), so following the whole clip
   *    lies the corpse down and then lifts it.
   *  - `start`: these clips stagger for 1.6-2.0 s before they fall. Starting at
   *    0 means the drive faithfully holds the body UPRIGHT for two seconds,
   *    which is the opposite of "一击杀就立即瘫软" — and by the time the clip
   *    actually falls, the drive's weight has already decayed (measured: target
   *    0.11 m, body still 1.37 m up at t=7 s).
   *
   *  Starting at the frame the body drops below `RAGDOLL_DRIVE_DROP` above its
   *  own landing height gives a 0.6-0.7 s authored collapse that begins on the
   *  death frame: the clip keeps its follow-through, the drive keeps its
   *  authority, and the body is on the ground before the weight runs out.
   *
   *  Derived from the pose profile, not hand-tuned, so it holds for all three
   *  kinds and any clip. Cached per kind+clip.
   */
  private clipFloor(kind: number, clip: number): { start: number; end: number } {
    const key = `${kind}:${clip}`;
    const hit = this.clipLow.get(key);
    if (hit) return hit;
    const prof = this.clipProfile(kind, clip);
    const sec = this.clipSeconds(kind, clip);
    let low = 0;
    for (let i = 1; i < prof.length; i++) if (prof[i].top < prof[low].top) low = i;
    const lowTop = prof[low].top;
    const lowT = prof[low].t;
    // The "standing" threshold has to be relative to the BODY: a fixed 0.9 m
    // never fires for a short, hunched kind (its whole profile spans 1.0 m), and
    // the drive then starts at clip time 0 and holds the corpse upright through
    // the stagger — measured `up` 0.95 for the whole 14 s on kind 2.
    //
    // A THIRD of the drop, not half: at half, clip 10's `start` landed on 1.07 s,
    // where the body is merely 0.1 m lower than standing, so the drive spent its
    // first 0.9 s faithfully holding a half-crouch and had no authority left for
    // the actual fall (measured `up` 0.79, `above` 1.08 m for 14 s). A third
    // lands on the frame where the body is genuinely on its way down.
    let maxTop = -Infinity;
    for (const p of prof) if (p.top > maxTop) maxTop = p.top;
    const drop = Math.min(RAGDOLL_DRIVE_DROP, (maxTop - lowTop) * 0.3);
    // Walk BACK from the lowest frame until the body is standing again; the
    // frame after that is where the collapse starts.
    let start = prof[0].t;
    for (let i = low - 1; i >= 0; i--) {
      start = prof[i].t;
      if (prof[i].top > lowTop + drop) break;
    }
    // Where to STOP following the clip. Two filters, both measured:
    //   1. only frames with the body on the ground (top within 0.12 m of the
    //      lowest) — this is what excludes clip 9's last frame, which stands the
    //      body back up at 1.42 m;
    //   2. among those, the most SPRAWLED one. A clip can reach the floor bent
    //      into a ball, and freezing that shape is the "蜷成一团" read; picking
    //      the widest frame instead holds the body lying open.
    let end = lowT;
    let bestSpan = -Infinity;
    for (const p of prof) {
      if (p.t < lowT - 1e-6 || p.top > lowTop + 0.12) continue;
      if (p.span > bestSpan) { bestSpan = p.span; end = p.t; }
    }
    const out = start < end ? { start, end } : { start: 0, end: sec };
    this.clipLow.set(key, out);
    return out;
  }

  /** P426: a death clip's length, straight off the bake table (seconds). */
  private clipSeconds(kind: number, clip: number): number {
    return this.fleet ? this.fleet.poseSeconds(kind, clip) : 0;
  }

  /** P426: the drive's weight for this corpse, i.e. `driveWeight(age)` scaled by
   *  whatever a shot took away from it and by the QA multiplier. */
  driveAuthority(c: Corpse): number {
    return driveWeight(c.age) * c.driveScale * this.poseScale;
  }

  /* P426: `knockStart` / `knockDrive` are gone, and with them the last piece of
   * P425's stack. They existed because a hand-over could leave a chain propped
   * up on its own capsules, and nothing in the solver wanted it on the ground.
   * With the drive, "get to the ground" is part of the target pose, so the
   * emergency is not needed: the weight reaches zero and the body falls. */

  /** Write the bone world matrices from the current solver transforms, then let
   *  the skeleton flatten them (`boneWorld · bindWorld⁻¹`, the baked row). */
  private writePose(c: Corpse): void {
    // P425: the handover. `K = inv(P·N)` folded the corpse's placement OUT of
    // the skin matrices, so `root` puts it back — and while `c.age` runs up to
    // `RAGDOLL_HANDOVER_SECONDS` it also carries the difference between where the
    // far tier drew this body and where its capsules actually rest.
    if (c.dy0 !== 0) {
      const k = Math.min(1, c.age / RAGDOLL_HANDOVER_SECONDS);
      c.root.position.y = c.py + c.dy0 * (1 - k);
    }
    const n = c.bones.length;
    const t = new Vector3();
    const r = new Quaternion();
    const one = new Vector3(1, 1, 1);
    const tmp = new Matrix4();
    // P430 scratch: body rotation delta, bone target quaternion, and the
    // position buffers used by the follower-bone rule.
    const qInv = new Quaternion();
    const qDelta = new Quaternion();
    const qTarget = new Quaternion();
    const wp = new Vector3(); const wq = new Quaternion(); const ws = new Vector3();
    const pp = new Vector3(); const pq = new Quaternion(); const ps = new Vector3();
    const cp = new Vector3(); const cq = new Quaternion(); const cs = new Vector3();
    const clipActive = this.clipSkin && !c.promoted && c.tgtEnd >= 0 && !!c.worldArr;
    // `K * bodyWorld` once per body, then one multiply per bone.
    for (let j = 0; j < c.bodies.length; j++) {
      const b = c.bodies[j];
      const p = b.translation(); const q = b.rotation();
      t.set(p.x, p.y, p.z);
      r.set(q.x, q.y, q.z, q.w);
      if (!c.kq[j]) c.kq[j] = new Matrix4();
      c.kq[j].compose(t, r, one).premultiply(c.k);
      c.kq[j].decompose(wp, c.qkNow[j], ws);
    }
    const kOnly = c.k;
    for (let i = 0; i < n; i++) {
      const j = c.attachBody[i];
      const hasRef = j >= 0 && c.kq[j] && c.q0[i] && c.qb0[j] && c.qkNow[j];
      if (!hasRef) {
        const base = j >= 0 && c.kq[j] ? c.kq[j] : kOnly;
        tmp.copy(base).multiply(c.m[i]);
        c.bones[i].matrixWorld.copy(tmp);
        continue;
      }
      // Case formula: the bone inherits its body's rotation DELTA from the
      // death frame, not a frozen full matrix. `qb0` is the body's own death
      // quaternion, so this is `bodyQuat × initialBoneWorldQuat` expressed in
      // the body's local frame — identical to the reference when the body was
      // born unrotated, and well-defined when (as here) it was not.
      qDelta.copy(c.qkNow[j]).multiply(qInv.copy(c.qb0[j]).invert());
      qTarget.copy(qDelta).multiply(c.q0[i]);
      if (c.owner[i] >= 0 || !c.parentOrdered) {
        // Driven bones keep the body-derived position: that is the whole point
        // of having one capsule per major bone.
        tmp.copy(c.kq[j]).multiply(c.m[i]);
        wp.setFromMatrixPosition(tmp);
      } else {
        // Follower bones (fingers, toes, clavicles) keep their death-frame
        // offset in the PARENT BONE's frame, the reference's "child bones keep
        // their rest offsets so the skinned mesh isn't stretched".
        const p = c.boneParent[i];
        if (p >= 0) {
          c.bones[p].matrixWorld.decompose(pp, pq, ps);
          wp.copy(c.localPos[i]).applyQuaternion(pq).add(pp);
        } else {
          wp.setFromMatrixPosition(c.kq[j]);
        }
      }
      tmp.compose(wp, qTarget, one);
      tmp.decompose(wp, c.bodyQ[i], ws);
      c.bones[i].matrixWorld.copy(tmp);
    }
    // P430: overlay the clip's LOCAL joint rotations on top of the solver-driven
    // pose. Absolute clip quaternions are unusable here — `quatFromUnitVectors`
    // picks an arbitrary twist for every capsule, so they differ by ~150° from
    // the solver's. Parent-relative rotations are twist-stable: they are the
    // articulation the 18 capsules lost when the 54-bone pose was compressed.
    // Positions stay with the solver, so there is no jump to a future frame.
    if (clipActive && c.parentOrdered) {
      const win = Math.max(0.05, c.tgtEnd - c.tgtStart);
      // The clip is sampled by AGE but the chain follows it under a speed cap.
      // Gate the overlay by how far the root capsule has ACTUALLY travelled,
      // or the skin snaps to the clip's collapsed pose on the death frame.
      const rb = c.bodies[c.rootBody] ?? c.bodies[0];
      const yT = c.tgtP[c.rootBody * 3 + 1];
      const drop = c.rootY0 - yT;
      const prog = drop > 0.05
        ? Math.min(1, Math.max(0, (c.rootY0 - rb.translation().y) / drop))
        : Math.min(1, c.age / win);
      const w = Math.min(1, prog * 4)
        * Math.min(1, Math.max(0, (win - c.age) / 0.15));
      if (w > 0) {
        for (let i = 0; i < n; i++) {
          const p = c.boneParent[i];
          if (p < 0 || !c.bodyQ[i]) continue;
          tmp.fromArray(c.worldArr, i * 16).decompose(cp, cq, cs);
          tmp.fromArray(c.worldArr, p * 16).decompose(pp, pq, ps);
          qDelta.copy(pq).invert().multiply(cq); // clip's local joint rotation
          c.bones[p].matrixWorld.decompose(pp, pq, ps);
          qTarget.copy(pq).multiply(qDelta);
          c.bodyQ[i].slerp(qTarget, w);
          c.bones[i].matrixWorld.decompose(wp, wq, ws);
          tmp.compose(wp, c.bodyQ[i], one);
          c.bones[i].matrixWorld.copy(tmp);
        }
      }
    }
    // P423: the native update also flags the data for upload. Calling it beats
    // hand-writing `boneMatrices`: only this path reaches the GPU.
    c.skeleton.update();
  }

  /** Advance the solver and re-pose every claimed corpse.
   *
   *  P424: fixed 60 Hz substeps. Handing Rapier the render frame's `dt` made the
   *  same resting chain jitter six times as much, because a fixed-step solver
   *  that gets a different Δt every step solves a different problem every step.
   *  The accumulator is capped at three substeps: past that the frame is already
   *  lost, and letting the corpses fall in slow motion is the honest answer. */
  update(dt: number): void {
    if (!this.enabled) return;
    this.clock += dt;
    if (!this.world) { this.warm(); return; }
    let live = 0;
    for (const c of this.corpses) if (c.mobId >= 0) live++;
    if (!live) { this.acc = 0; return; }

    const world = this.world;
    world.timestep = RAGDOLL_STEP;
    // P426: age first, then the clip target for this frame. The target is
    // sampled ONCE per rendered frame and every substep below drives towards
    // that same pose, which is what makes the result independent of how many
    // substeps the accumulator happened to run.
    for (const c of this.corpses) {
      if (c.mobId < 0) continue;
      c.age += dt;
      this.driveTarget(c);
      // P426: ONE call per frame, not per substep. A kinematic body reaches its
      // `next` transform in the step that follows, so re-issuing the same target
      // inside the substep loop would move the pelvis three times as far.
      this.driveRoot(c, dt);
    }
    this.acc = Math.min(this.acc + dt, RAGDOLL_STEP * 3);
    let steps = 0;
    while (this.acc >= RAGDOLL_STEP && steps < 3) {
      for (const c of this.corpses) {
        if (c.mobId < 0) continue;
        this.settle(c, RAGDOLL_STEP, c.age);
      }
      world.step();
      this.acc -= RAGDOLL_STEP;
      steps++;
    }
    if (!steps) return;

    for (const c of this.corpses) {
      if (c.mobId < 0) continue;
      // P424 sanity brake: a capsule past RAGDOLL_MAX_SPEED means the solve has
      // already gone wrong. Freeze the corpse where it is instead of letting a
      // shin fly 80 m and drag the whole body with it.
      // Runs even on a frozen corpse: a frozen chain can be woken by the ground
      // it is embedded in, and `slept` used to short-circuit the only thing
      // watching it.
      {
        const lim = RAGDOLL_MAX_SPEED * RAGDOLL_MAX_SPEED;
        for (const b of c.bodies) {
          const v = b.linvel();
          if (v.x * v.x + v.y * v.y + v.z * v.z > lim) {
            this.recordBlowup(c, Math.hypot(v.x, v.y, v.z));
            this.freeze(c);
            break;
          }
        }
      }
      if (!c.slept) this.unbury(c);
      this.writePose(c);
      this.recordDrive(c);
      if (c.age > RAGDOLL_CORPSE_SECONDS) this.release(c, false);
    }
  }

  /** P426 QA: keep `lastDrive` tracking the newest corpse, so a probe can watch
   *  one fall from the outside and read the drive's authority on the way down. */
  private recordDrive(c: Corpse): void {
    const d = this.lastDrive;
    if (!d || d.mob !== c.mobId) return;
    let top = -Infinity;
    let span = 0;
    // P426 QA: how far the drive still has to turn each capsule, and how fast
    // the solver is actually spinning them. If `err` is large while `spin` stays
    // near zero, the torque is not reaching the bodies at all.
    let err = 0;
    let spin = 0;
    for (let i = 0; i < c.bodies.length; i++) {
      const b = c.bodies[i];
      const a = b.translation();
      const h = a.y - heightAt(a.x, a.z);
      if (h > top) top = h;
      for (let j = i + 1; j < c.bodies.length; j++) {
        const bb = c.bodies[j].translation();
        span = Math.max(span, Math.hypot(a.x - bb.x, a.y - bb.y, a.z - bb.z));
      }
      const q = b.rotation();
      const tq = c.tgtQ;
      // Axis error, not quaternion error: the twist means nothing on a capsule
      // (see `axisError`), so including it made this number unreadable — it sat
      // at 110° while the body's tilt was actually in agreement.
      axisOfQuat([q.x, q.y, q.z, q.w], this.ax3a);
      axisOfQuat([tq[i * 4], tq[i * 4 + 1], tq[i * 4 + 2], tq[i * 4 + 3]], this.ax3b);
      const ca = this.ax3a; const tt = this.ax3b;
      const cos = Math.max(-1, Math.min(1, ca[0] * tt[0] + ca[1] * tt[1] + ca[2] * tt[2]));
      const ang = Math.acos(cos);
      if (ang > err) err = ang;
      const wv = b.angvel();
      const sp = Math.hypot(wv.x, wv.y, wv.z);
      if (sp > spin) spin = sp;
    }
    d.w = +c.driveW.toFixed(3);
    d.age = +c.age.toFixed(2);
    d.top = +top.toFixed(2);
    d.span = +span.toFixed(2);
    d.err = +err.toFixed(2);
    d.spin = +spin.toFixed(2);
    if (d.passed === null && d.w < RAGDOLL_DRIVE_FLOOR) d.passed = d.age;
  }

  /** P425: how far to raise a freshly built rig so its lowest capsule rests
   *  `RAGDOLL_SPAWN_LIFT` above the highest ground under that capsule.
   *
   *  The old fit used the ground at the death point plus the highest point of a
   *  fixed ±0.7 m grid, which is not where the body is: on a slope that grid
   *  reaches uphill and lifts the corpse into the air — the owner's "死亡的时候
   *  会往上位移了一下". A capsule can only touch ground inside its own footprint,
   *  so the fit samples exactly that: 3×3 points around each capsule's centre,
   *  stepped by its own reach.
   *
   *  The bottom of a capsule is not `y - halfHeight - radius`: a horizontal one
   *  lies `radius` off the floor, not `halfHeight + radius`. The axis tilt is
   *  taken from the body's quaternion (`|axis.y| = |1 - 2(x² + z²)|`).
   */
  private fitHeight(
    bodies: { p: number[]; q: number[]; radius: number; halfHeight: number; ball: boolean }[],
  ): { dy: number; minBottom: number; groundMax: number; low: number[] } {
    // Which capsules can actually touch the ground: only the ones near the
    // lowest point of the body. A standing corpse's torso is 1.5 m up, and
    // sampling the terrain around IT reached 0.4 m uphill and lifted the whole
    // body off its own feet (measured rootY 234.48 for terrain at 234.00).
    const bottoms = bodies.map((b) => {
      const half = b.ball ? 0 : b.halfHeight;
      const axisY = Math.abs(1 - 2 * (b.q[0] * b.q[0] + b.q[2] * b.q[2]));
      return b.p[1] - (axisY * half + b.radius);
    });
    let minBottom = Infinity;
    for (const v of bottoms) if (v < minBottom) minBottom = v;
    if (!Number.isFinite(minBottom)) {
      return { dy: 0, minBottom: 0, groundMax: 0, low: [] };
    }
    const low: number[] = [];
    // P425: each capsule is compared with the ground UNDER ITSELF, then the
    // smallest margin wins. Comparing the body's lowest capsule against the
    // highest ground of the whole footprint lifts a standing corpse by the
    // slope under the other foot — measured 0.14 m of pure slope on a dune,
    // which is the "会往上位移了一下". A body standing on a slope is not
    // floating: its uphill foot simply rests higher.
    let minSlack = Infinity;
    let groundMax = -Infinity;
    for (let i = 0; i < bodies.length; i++) {
      if (bottoms[i] > minBottom + 0.4) continue;
      low.push(i);
      const b = bodies[i];
      const step = Math.min(0.3, b.radius + (b.ball ? 0 : b.halfHeight));
      let g = heightAt(b.p[0], b.p[2]);
      for (let k = -1; k <= 1; k++) {
        for (let j = -1; j <= 1; j++) {
          const h = heightAt(b.p[0] + k * step, b.p[2] + j * step);
          if (h > g) g = h;
        }
      }
      const slack = bottoms[i] - g;
      if (slack < minSlack) minSlack = slack;
      if (g > groundMax) groundMax = g;
    }
    if (!Number.isFinite(minSlack)) {
      return { dy: 0, minBottom, groundMax: 0, low };
    }
    return {
      dy: RAGDOLL_SPAWN_LIFT - minSlack, minBottom, groundMax, low,
    };
  }

  /** P425 QA: the analytic terrain height. `groundY` raycasts the physics world,
   *  which also hits the corpse's own capsules — a probe asking "how high is this
   *  body off the ground" needs the terrain, not the first thing the ray meets. */
  terrainY(x: number, z: number): number {
    return heightAt(x, z);
  }

  /** P424 QA: the collision ground height under a world point, i.e. the height of
   *  the terrain patch the corpses actually rest on. `null` when the ray finds
   *  nothing — a corpse over a hole falls for its whole life, which is one of the
   *  ways "the body vanished" happens. */
  groundY(x: number, z: number): number | null {
    const w = this.world;
    if (!w) return null;
    const ray = new RAPIER.Ray({ x, y: 500, z }, { x: 0, y: -1, z: 0 });
    const hit = w.castRay(ray, 1000, true);
    return hit ? 500 - hit.timeOfImpact : null;
  }

  /** Diagnostics for the debug panel / probes. */
  get stats(): { active: number; asleep: number; meshes: number; bodies: number } {
    let active = 0; let asleep = 0; let meshes = 0; let bodies = 0;
    for (const c of this.corpses) {
      if (c.mobId < 0) continue;
      active++;
      bodies += c.bodies.length;
      let all = c.bodies.length > 0;
      for (const b of c.bodies) if (!b.isSleeping()) { all = false; break; }
      if (all) asleep++;
      meshes += c.meshes.filter((m) => m.visible).length;
    }
    return { active, asleep, meshes, bodies };
  }

  get capacity(): number { return this.corpses.length; }

  /** Bodies of one corpse, for probes; `null` when it has no rig. */
  debugBody(id: number): { x: number; y: number; z: number }[] | null {
    const c = this.byMob.get(id);
    if (!c) return null;
    return c.bodies.map((b) => {
      const t = b.translation();
      return { x: t.x, y: t.y, z: t.z };
    });
  }
}

/** Clone a skeleton's bone nodes only — no geometry, no materials, no meshes. */
function cloneBones(src: any[]): any[] {
  const map = new Map<any, any>();
  const out: any[] = [];
  for (const b of src) {
    const n = new Bone();
    n.name = b.name;
    n.position.copy(b.position);
    n.quaternion.copy(b.quaternion);
    n.scale.copy(b.scale);
    map.set(b, n);
    out.push(n);
  }
  for (let i = 0; i < src.length; i++) {
    const p = map.get(src[i].parent);
    if (p) p.add(out[i]);
  }
  return out;
}
