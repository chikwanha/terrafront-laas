/**
 * Enemy (zombie) numbers and the authority-owned step. Mirrors `movement.js`:
 * the ground, obstacles and world clamp are shared pure functions, so a mob
 * walks the same island as the players without pulling in three.js.
 *
 * P223: the first playable wave. Enemy ids live in a SEPARATE space from player
 * ids (see `ENEMY_ID_BASE` on the server) so a projectile hit can never be
 * mistaken for a player. Death leaves a corpse marker for the moment; the
 * ragdoll hook (`onEnemyDown`) is intentionally left as a pure event so a later
 * pass can attach Rapier bodies without touching the AI or the wire format.
 *
 * P360 (owner: "同屏 100+ 常驻、全图再高一个数量级、非常远的敌人也要能命中"):
 * the old 12-mob cap was a single flat pool simulated at 30 Hz with every pair
 * distance-tested. Scaling that to a thousand bodies is a CPU cliff, so the
 * population is now TIERED by distance from the nearest living player:
 *
 *   near (< 150 m)  every tick, full steering + separation + obstacle resolve
 *   mid  (150–340)  every 3rd tick, steering + obstacle resolve, no separation
 *   far  (>= 340)   every 8th tick, steering only
 *
 * Population is uniform over the 470 m play disc at ~1.5 mobs / 1000 m², which
 * is what puts ~105 bodies inside 150 m without any special-casing: "100 on
 * screen" is a consequence of density, not a second spawner.
 */

import { clampToWorld, ISLAND_RADIUS, terrainHeight, waterLevel } from './terrain.js';
import { MOB_BODY_RADIUS, PLAYER_BODY_RADIUS } from './playerHitbox.js';
import { slopeDegAt, SLOPE_SLIDE_MIN_DEG } from './movement.js';
import { resolveObstacles } from './obstacles.js';
// P405: the sprint speed is the measured stride of the clip THIS id drew, and
// the clip choice lives in the motion registry — so the gameplay numbers read
// from it. This import is a cycle (motions.js imports the id helpers from
// here), which is safe ONLY because neither module touches the other's
// bindings at evaluation time: everything below runs inside functions, and
// ESM/bundlers give function declarations their value during instantiation.
// If you ever add a top-level `MOTIONS[...]` read here, break the cycle first.
import { enemySprintSpeed } from './motions.js';

export const ENEMY_KIND = 1;
/**
 * P376: second visual variety. The authority tags a spawn with this kind so
 * every client renders the same model for the same id. ABILITIES ARE IDENTICAL
 * — HP, speed, damage, hit tiers and attack timing are untouched; the kind is
 * a pure skin selector, not a difficulty tier.
 *
 * P389 (owner: "另外加入 zombie_woman_2.glb 模型作为第二种女丧尸"): three bodies
 * now — 1 man, 2 woman_a, 3 woman_b — assigned by `enemyKindOf(id)`.
 */
export const ENEMY_KIND_WOMAN = 2;
export const ENEMY_KIND_WOMAN_2 = 3;
export const ENEMY_BODY_COUNT = 3;
/**
 * P389/P390: the ROLES of the state machine. Both the client's bone texture and
 * the authority's capsule file are indexed by pool index, NOT by these numbers
 * (HBC6); a role only says which pool a mob draws from.
 *
 * P404 (owner: "冲刺等我换一个动画再加入，现在改成只保留慢走和标准速度，移动
 * 速度要匹配动画步幅"): the sprint gait is GONE from the roles. It never had an
 * animation of its own — the authority drove 2.4 m/s off the walk cycles, whose
 * own feet travel 0.84–0.98 m/s, so the body was either skating or the clock
 * was wound to 2.6x. What is left is two speeds, and each one is a MEASURED
 * stride at rate 1:
 *
 *   walk    (慢走)     walk_slow          0.42 / 0.31 / 0.69 m/s  (man / A / B)
 *   stride  (标准速度) walk_mid, walk_mid2 0.92 / 0.91 / 0.98  and 0.84 / 0.96 / 0.86
 *
 * `ENEMY_SPEED` / `ENEMY_STRIDE_SPEED` below are the MEDIANS of those rows, and
 * the client's per-mob rate = speed/(ground*scale) lands at 0.61–1.35 (walk)
 * and 0.94–1.10 (stride) — i.e. every body plants its feet without the clock
 * being wound. A future sprint needs its own GLB, its own stride row, and its
 * own entry here; until then there is nothing to add.
 */
export const ENEMY_CLIP_ORDER = ['idle', 'walk', 'stride', 'sprint', 'attack', 'death'];
export const ENEMY_CLIP = { idle: 0, walk: 1, stride: 2, sprint: 3, attack: 4, death: 5 };
/**
 * 慢走, m/s — the `walk` pool (`zombie_walk_slow`) at rate 1, median of the
 * three bodies. The 4 s dragging shamble only carries its own feet 0.44 m of
 * bind space per second, so this is what "slow" actually is; the previous 0.75
 * was a number picked for feel and had to clock the small woman 2.4x to honour
 * it. All three bodies now sit inside 0.61x–1.35x, which no one reads as a
 * different cadence.
 *
 * It also settles the ladder: neither gait can catch a player walking at 1.8,
 * so distance is closed by a crowd's numbers, not by any one body's speed.
 */
export const ENEMY_SPEED = 0.42;
/**
 * 标准速度, m/s — the `stride` pool (`walk_mid` / `walk_mid2`) at rate 1,
 * median of the six measured rows. Those two cycles are authored at a normal
 * human walking pace and every body travels 0.84–0.98 m/s with them, so ONE
 * tier speed is enough here; the per-body rate only trims 6-10 %.
 */
export const ENEMY_STRIDE_SPEED = 0.91;
/**
 * P405 (owner 补了 `zombie_running_1/2.glb`): the sprint tier is BACK, now with
 * real animations. The speed is not a constant — it is the measured stride of
 * the clip THIS mob drew, at rate 1 (`enemySprintSpeed` in motions.js; running1
 * travels 3.5–3.8 m/s, running2 1.95–2.2 m/s, so one shared number would put
 * whichever clip lost the draw at a 0.7x or 1.5x clock). Everything about the
 * tier is still stride-matched: the clock sits at 1 and the feet land where the
 * body goes.
 *
 * Player walks 1.8 / sprints 4: only `running2` bodies can be walked away from
 * at a stroll, `running1` bodies force a sprint — which is the pressure a horde
 * is supposed to apply, gated behind `enemyCanSprint` (P419: 32 % of ids) and
 * the `ENEMY_RUN_RANGE` trigger so the island is not full of marathon runners.
 */
export const ENEMY_RUN_RANGE = 12;
/**
 * Speed above which the CLIENT plays the `sprint` clip, m/s. Both ends share
 * it: the authority steps at the sprint stride, the client reads the wire
 * speed. 1.5 sits between the fastest standard-walk state (0.91) and the
 * slowest sprint body (running2 woman_a at her short height roll, 1.89).
 */
export const ENEMY_SPRINT_MIN = 1.5;
/**
 * P408 (owner: "少部分丧尸一开始就默认会冲刺"): share of bodies that are born
 * in the sprint tier. Independent of `enemyIsQuick` (salt 7) — rolling these out
 * of the quick pool only would make them 45% x 12% = 5% of the horde. Salt 8
 * keeps the roll uncorrelated with body, height and clip draws.
 *
 * "Born sprinting" means the body NEVER waits for `ENEMY_RUN_RANGE`: from its
 * first tick it steps at the measured stride of the running clip it drew,
 * whether the target is 6 m or 60 m away. It still needs a target (the 55 m
 * aggro radius) to actually chase — and it still walks back to its spawn if
 * there is nobody in range, so the island does not drain into one corner.
 */
export const ENEMY_BORN_SPRINT_SHARE = 0.12;
export function enemyBornSprinting(id) {
  // `idNoise`'s salts are a modular ADD of one hash (h = base*A + salt*B), so
  // neighbouring salts are NOT independent rolls. Using salt 8 on the bare id
  // put ALL 12% of born sprinters into the same running1 clip and excluded
  // every quickGait body — a horde of identical 3.7 m/s runners. XOR into a
  // different input space first; that breaks the affine relation.
  return idNoise((id | 0) ^ 0x5bd1e995, 8) < ENEMY_BORN_SPRINT_SHARE;
}
/**
 * P404 (owner: "不是每个丧尸都会激活快走", kept from P390): a body's gait is a
 * PROPERTY OF THE BODY, not of the moment. Some shamble, some walk at a normal
 * pace; a crowd where every member moves at one speed reads as one creature
 * with one mood. Because nothing switches at runtime there is no hysteresis, no
 * latch state and no gait flag on the wire — the authority steps at the tier
 * speed and the client gets that same number in `spd`.
 *
 * Deterministic in the id (a reconnect or a second client must not re-roll it)
 * and salted away from the body / height / clip rolls, so the gait is not
 * correlated with being tall or having a particular idle.
 */
export function enemyIsQuick(id) {
  return idNoise(id, 7) < 0.45;
}
/**
 * P419: sprinting is now a SECOND roll, separate from the walk gait. Before
 * this, every `quickGait` body (45 %) accelerated inside `ENEMY_RUN_RANGE`, so
 * nearly half the horde ran at the player — "slightly fewer runners" cannot be
 * expressed by shrinking `quickGait` without also turning standard walkers into
 * shamblers. This keeps the walk split untouched and gates only the sprint.
 *
 * Salt 9 + XOR: `idNoise` salts are a modular add of one hash, so adjacent
 * salts are affine, not independent. XOR first (same trick as born-sprint).
 */
export const ENEMY_SPRINT_SHARE = 0.32;
export function enemyCanSprint(id) {
  return idNoise((id | 0) ^ 0x27d4eb2d, 9) < ENEMY_SPRINT_SHARE;
}
/** Top speed of this body's gait, m/s. Used by `stepEnemy` and by anything that
 *  needs the tier speed without a mob in hand. */
export function enemyGaitSpeed(quick) {
  return quick ? ENEMY_STRIDE_SPEED : ENEMY_SPEED;
}
/**
 * Speed below which a body is standing, m/s — the one threshold the authority
 * (clip choice) and the client (walk vs idle) share. It sits between the
 * quietest moving state (the 0.55x walk-home drift of the slow tier, 0.23) and
 * the jitter of a body held still by its neighbours.
 */
export const ENEMY_MOVE_EPSILON = 0.18;
/**
 * P388b (owner: "应该是丧尸的转身速度太灵敏（特别是跟踪/攻击玩家时），看上去就
 * 鬼畜了"): the authority used to write `e.yaw = atan2(...)` outright every tick.
 * A bearing to a player standing 1 m away is a wildly sensitive input — half a
 * metre of strafe is 30° — and a body crowded by neighbours gets its bearing
 * recomputed against a player it is already touching. A hard turn-rate ceiling
 * is what a body has instead of a neck; it also makes the wire yaw a smooth
 * function, so the client can chase it without ever overshooting.
 *
 * 3.6 rad/s = 206°/s: a full about-face takes 0.87 s, still fast enough to keep
 * up with a strafing player at 4 m, slow enough that the mesh cannot vibrate.
 */
export const ENEMY_TURN_RATE = 3.6;

/** P420 — where a corpse ends up lying.
 *
 *  The death clips are authored face-down along the body's own forward axis, so
 *  before this every corpse on the island fell in exactly the direction it
 *  happened to be charging: a 60-body wipe read as a parade of identical bodies.
 *  A corpse now rolls up to ±70° off its charge vector as it goes down
 *  (`idNoise(id, 11)`, so a reconnect cannot re-roll the pose and no two ids in
 *  a pile share it). Past 70° the fall starts reading as "spun on the spot"
 *  rather than "went down", which is why the spread is capped and not a full
 *  turn: the body is dying where it stood, it is not a ragdoll yet in the far
 *  tier (`ragdoll.ts` owns the near one).
 *
 *  Both numbers are client-only: the authority's yaw is untouched, because a
 *  corpse no longer participates in steering, collision or the claw test — it is
 *  skipped by `if (e.dead) continue` before any of that. */
export const ENEMY_FALL_YAW_SPREAD = 1.22;
/** Seconds the corpse takes to settle onto its final heading. Tuned against the
 *  death clips' own pitch-over (~1.6-2.2 s): a shorter roll snaps the body
 *  sideways mid-fall, a longer one leaves it visibly twisting after it landed. */
export const ENEMY_FALL_SECONDS = 1.1;

/** Shortest signed angle from `cur` to `target`, radians in (-π, π]. */
export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
/**
 * Rotate `cur` toward `target` by at most `maxStep` radians. The 1e-3 dead zone
 * is what kills the micro-jitter: without it every 0.06° of bearing noise is a
 * new orientation written to the instance buffer.
 */
export function turnToward(cur, target, maxStep) {
  const d = wrapAngle(target - cur);
  if (Math.abs(d) <= 1e-3) return cur;
  return cur + Math.sign(d) * Math.min(Math.abs(d), Math.max(0, maxStep));
}
/**
 * P368 (owner: "加强伤害值…例如目前的丧尸HP100"): 80 → 100. The damage ladder in
 * `shared/weapons.js` is now anchored to this number — change it and every
 * shots-to-kill figure in that doc block moves with it.
 */
export const ENEMY_HP = 100;
/**
 * P386 (owner: "男丧身高 1.7–1.8 m 随机，以 T-pose 为准"): the reference is the
 * BIND POSE — the T-pose a modelling tool shows — and each male body rolls its
 * own height inside that window. The DENOMINATOR of the scale is the bind bbox,
 * not an animation frame: P378 divided by the crouched idle frame (1.403 m), so
 * its "2.274 m" was really the IDLE height and the body stood 2.97 m in T-pose.
 * Both rows below are measured bind bboxes of the shipped meshes (P389 split
 * the bodies from the clips, so these are `body_*.glb` — see ENEMY_BODIES):
 *   man      `body_man.glb`      1.834 m   (idle frame 1.34 m)
 *   woman A  `body_woman_1.glb`  0.688 m   (the export really is that small)
 *   woman B  `body_woman_2.glb`  1.967 m   (idle frame 1.26 m)
 * (2.274 m was the man's pre-bake number — `tools/bake-zombie-scale.mjs` shrank
 * his mesh to the skeleton's own units, which is why the bind height dropped.)
 * Scale lands AFTER skinning, never on the vertices; a uniform per-body
 * multiplier on top of it is the height roll, and the drawn body and its hit
 * capsules take the SAME multiplier, so the two cannot drift apart.
 *
 * `ENEMY_HEIGHT` is the tallest animated frame at the tallest roll — a
 * diagnostic upper bound, not a number any code resizes with.
 */
export const ENEMY_HEIGHT = 1.773;
/**
 * P389: one entry per body KIND (index = kind - 1). `bindHeight` is the T-pose
 * height measured in the same space `enemyFleet` bakes in (root-relative, node
 * scale dropped) with `tools/body-metrics.mjs` — man 1.834151, woman_a 0.687754
 * (the file is authored small; irrelevant, every body is normalised by this
 * number), woman_b 1.966679. `min`/`max` are the per-mob T-pose roll the owner
 * asked for, in metres.
 */
export const ENEMY_BODIES = [
  { label: 'man', bindHeight: 1.834151, heightMin: 1.70, heightMax: 1.80, hitTiers: 'man' },
  { label: 'woman_a', bindHeight: 0.687754, heightMin: 1.60, heightMax: 1.70, hitTiers: 'woman' },
  { label: 'woman_b', bindHeight: 1.966679, heightMin: 1.65, heightMax: 1.75, hitTiers: 'woman' },
];
/** Kept for the tools/probes that still name the two original bodies. */
export const ENEMY_BIND_HEIGHT = ENEMY_BODIES[0].bindHeight;
export const ENEMY_WOMAN_BIND_HEIGHT = ENEMY_BODIES[1].bindHeight;
/** Index into `ENEMY_BODIES` for an authority kind (1..3). */
export const enemyBodyIndex = (kind) => Math.min(ENEMY_BODY_COUNT, Math.max(1, kind | 0)) - 1;
/** Deterministic kind from a mob id: same id, same body, on every client. */
export const enemyKindOf = (id) => (Math.abs(id | 0) % ENEMY_BODY_COUNT) + 1;

/**
 * Deterministic 0..1 from a mob id: a reconnect must not re-roll the body.
 *
 * P390: `salt` gives INDEPENDENT rolls from the same id, which is how one mob
 * picks a body height AND an idle AND an attack AND a death without those four
 * choices correlating (an id that rolled a tall body would otherwise also roll
 * "the third idle" for every body). `salt === 0` is byte-for-byte the old
 * formula, so existing body heights do not change when this is used for the
 * motion pools.
 */
export function idNoise(id, salt = 0) {
  const base = (id | 0) ^ 0x9e3779b9;
  const h = salt === 0 ? base
    : (Math.imul(base, 0x9e3779b1) + Math.imul(salt | 0, 0x85ebca6b)) | 0;
  const x = Math.imul(h, 0x85ebca6b) >>> 0;
  return ((x >>> 8) & 0xffffff) / 0x1000000;
}

/**
 * P386: per-body height multiplier, 1 = that variant's bind height. The
 * authority stamps it on the mob and every client derives the SAME number from
 * the same id, so the wire format needs no new field and the two cannot
 * disagree — a client-only roll would put the hit capsules on a different body
 * than the one being drawn.
 */
export function enemyBodyScale(id) {
  const body = ENEMY_BODIES[enemyKindOf(id) - 1];
  return (body.heightMin + (body.heightMax - body.heightMin) * idNoise(id)) / body.bindHeight;
}
/**
 * P362: per-body-part hit tiers, stacked bottom to top like HIT_TIERS for
 * players. `zone`: 0 head, 1 torso, 2 limb; `mult` is the damage multiplier.
 * The shoulders tier is intentionally wider than the torso's upper edge so a
 * swing at an outstretched arm reads as a limb hit, not a whiff.
 *
 * P368/P369: the head multiplier is 5 (was 2) and it is ZOMBIE-ONLY — players
 * keep `HEAD_MULT = 2` in combat.js, and the two are never multiplied together
 * (see `stepRounds`: a mob hit uses `shotOut.mult` alone). 5 is what makes "one
 * round to the skull drops it" true for all three guns without inflating the
 * body numbers: carbine 48 → 240, rifle 96 → 480, SMG 26 → 130. It has to be 5
 * and not 4 because the SMG now rolls ±12 %: its floor is 22.88, and ×4 that is
 * 91.5 — one headshot in three would have failed. A single 14-damage pellet is
 * 70, so the shotgun still needs TWO pellets (140) exactly as the owner asked.
 */
/**
 * P372 (owner: "丧尸的命中盒跟视觉显示不是很符合"): body-part volumes that
 * actually follow the rendered silhouette.
 *
 * The old table was four SPHERES. A sphere is the same width side-on and
 * front-on, so a 0.72 m torso ball sat 25 cm of empty air off each flank and
 * 20 cm off the chest/back; the head ball's centre (1.62 m) was above the
 * drawn crown. The result read as "I shot past him and he died" / "I hit his
 * chest and nothing happened".
 *
 * The numbers below were MEASURED from the posed GLB, not guessed
 * (`tools/measure-zombie-silhouette.mjs` prints the per-5 cm half-width and
 * depth of the idle/walk/attack clips). Each entry is a vertical CAPSULE in the
 * body's own frame:
 *
 *   x, z   horizontal offset of the axis from the body centre, metres
 *          (+x = his right, +z = his front — the rig faces +Z before the
 *          shader's PI flip, which is why the offsets read "forward")
 *   y0,y1  axis span, metres above his feet
 *   rx,rz  horizontal radii — narrower front-to-back than side-to-side, which
 *          is what a chest actually is (CS:GO's 2015 capsule hitboxes follow the
 *          same rule: a hitbox must not poke out of the skin)
 *   head   the tier wins the priority tie (a head brush is never a body hit)
 *
 * Every number sits inside the skin on purpose (85–95 % coverage) — flush boxes
 * make edge shots feel like misses. The standing form is what is aimed at most
 * of the time; the attack frame stretches the mesh and a static box cannot
 * follow it, which is a deliberate trade-off.
 *
 * P368/P369 damage ladder is unchanged: head 5, torso 1.
 */
/**
 * P377: laid out against each model's NATIVE standing silhouette, not a
 * normalised one. The man table is the old 1.359 m table ×(1.403/1.359); the
 * woman table is the same anatomy ×(1.593/1.359). Measurements come from the
 * posed GLB (`measure-standing-box.mjs`), not from a guess. Capsule priority
 * and the damage ladder are unchanged: head 5, torso 1, limbs 0.75/0.65.
 *
 * The two tables differ only by the rigs' natural size. HP, speed, damage and
 * attack timing stay identical for both kinds, as before.
 */
/**
 * P386: both tables were re-based to the new drawn size, because the space they
 * were measured in is "the idle pose as drawn". The old game drew that idle at
 * 2.274 m (man) / 1.733 m (woman); with the bind-based denominator the same
 * frame is drawn at 1.403 m / 1.593 m, so every entry is the old value ×
 * (new drawn idle / old drawn idle): man ×1.403/2.274 = 0.617, woman
 * ×1.593/1.733 = 0.919. Nothing was re-measured — the silhouette did not
 * change, only the number the game scales it to. Capsule priority and the
 * damage ladder are unchanged: head 5, torso 1, limbs 0.75/0.65.
 *
 * These tables are the FALLBACK path only (players/tools have no baked capsule
 * file); a zombie always carries the baked capsule set instead.
 */
export const ENEMY_HIT_TIERS = [
  // Ordered by PRIORITY (last touched wins): the torso must beat the arm
  // capsule at clavicle height, and the head must beat both at the shoulders.
  //
  // P387: regenerated in BIND space (soles at 0, body `ENEMY_BIND_HEIGHT` tall)
  // with `tools/derive-hit-tiers.mjs` — the same space the baked capsules live
  // in, so `bodyScale` moves both by the same factor. P386 left this table in
  // "idle drawn" space, 23 % shorter than the capsules it stands in for.
  // `ry` is the END-CAP radius (min of the two horizontal extents), not half the
  // box height: a stooped body's AABB is deep, and a big cap rounds past the
  // box ends into the neighbouring part.
  { x: -0.393, z: -0.146, y0: 0.238, y1: 1.456, rx: 0.407, ry: 0.293, rz: 0.293, head: false, zone: 2, mult: 0.75 }, // right arm
  { x:  0.446, z: -0.107, y0: 0.141, y1: 1.347, rx: 0.353, ry: 0.353, rz: 0.441, head: false, zone: 2, mult: 0.75 },  // left arm
  { x: -0.198, z: -0.253, y0: 0.000, y1: 0.953, rx: 0.214, ry: 0.214, rz: 0.282, head: false, zone: 2, mult: 0.65 }, // right leg
  { x:  0.184, z: -0.071, y0: 0.002, y1: 0.983, rx: 0.201, ry: 0.201, rz: 0.416, head: false, zone: 2, mult: 0.65 },  // left leg
  { x: -0.043, z: -0.112, y0: 0.913, y1: 1.526, rx: 0.283, ry: 0.283, rz: 0.448, head: false, zone: 1, mult: 1 },     // chest + belly
  { x: -0.148, z:  0.397, y0: 1.633, y1: 1.633, rx: 0.119, ry: 0.119, rz: 0.119, head: true,  zone: 0, mult: 5 },     // head (crown 1.796)
];

export const ENEMY_HIT_TIERS_WOMAN = [
  // P387: generated from the woman's own silhouette later rescaled nowhere —
  // the numbers below are hers. P389/P390: this table is only the FALLBACK on a
  // body without baked capsules (`e.hitCaps`); every live mob uses HBC6. Her
  // arms hang close to the torso in that pose, which is why the arm boxes are
  // narrow — that is the silhouette, not a typo.
  { x: -0.060, z:  0.015, y0: 0.375, y1: 0.531, rx: 0.024, ry: 0.024, rz: 0.101, head: false, zone: 2, mult: 0.75 }, // right arm
  { x:  0.059, z:  0.042, y0: 0.366, y1: 0.538, rx: 0.056, ry: 0.056, rz: 0.080, head: false, zone: 2, mult: 0.75 }, // left arm
  { x: -0.069, z: -0.059, y0: 0.002, y1: 0.377, rx: 0.079, ry: 0.059, rz: 0.059, head: false, zone: 2, mult: 0.65 }, // right leg
  { x:  0.075, z: -0.004, y0: 0.000, y1: 0.374, rx: 0.073, ry: 0.073, rz: 0.087, head: false, zone: 2, mult: 0.65 }, // left leg
  { x:  0.015, z: -0.047, y0: 0.320, y1: 0.591, rx: 0.066, ry: 0.066, rz: 0.076, head: false, zone: 1, mult: 1 },    // chest + belly
  { x: -0.015, z:  0.020, y0: 0.625, y1: 0.625, rx: 0.051, ry: 0.051, rz: 0.051, head: true,  zone: 0, mult: 5 },    // head (crown 0.676)
];

/**
 * P385 — the hit capsule SET: one capsule per bone, in body space, posed by the
 * bone. This is the industry construction, not an invention: Valve's hitbox
 * sets store `{bone, box, radius}` in bone space and carry it with the bone's
 * animated matrix; Unreal's PhysicsAsset puts one capsule/box on every bone of
 * the body. Both are correct for the same reason — the skin is driven by the
 * same bone matrices, so a rigid capsule attached to a bone cannot drift from
 * the drawn limb, and a joint (elbow, knee) is simply the shared endpoint of
 * two capsules. Nothing is fitted per frame, so nothing can drift.
 *
 * `bone`/`child` name the two JOINTS of the capsule (the bone's head and its
 * child's head); `kind:'sphere'` is a ball carried by the bone (head, hands),
 * where the joint is not the centre of the mass. `fallbackR` is used only when
 * the bone deforms too few vertices to measure a radius from.
 *
 * Order is the table index in `hitcaps.bin` (`ENEMY_HIT_CAPSULE_SPEC[i]`
 * describes capsule i for BOTH rigs), so combat.js can read zone/mult by
 * position while the geometry stays rig-specific.
 *

 *
 * Damage ladder unchanged: head 5, torso 1, arm 0.75, leg 0.65.
 */
export const ENEMY_HIT_CAPSULE_SPEC = [
  // torso chain, bottom to top
  { id: 'pelvis', man: ['mixamorigHips', 'mixamorigSpine'], woman: ['pelvis', 'spine_01'], zone: 1, mult: 1, fallbackR: 0.15 },
  { id: 'spine', man: ['mixamorigSpine', 'mixamorigSpine1'], woman: ['spine_01', 'spine_02'], zone: 1, mult: 1, fallbackR: 0.14 },
  { id: 'chest', man: ['mixamorigSpine1', 'mixamorigSpine2'], woman: ['spine_02', 'spine_03'], zone: 1, mult: 1, fallbackR: 0.15 },
  { id: 'upperchest', man: ['mixamorigSpine2', 'mixamorigNeck'], woman: ['spine_03', 'neck_01'], zone: 1, mult: 1, fallbackR: 0.14 },
  { id: 'neck', man: ['mixamorigNeck', 'mixamorigHead'], woman: ['neck_01', 'Head'], zone: 1, mult: 1, fallbackR: 0.07 },
  { id: 'head', kind: 'sphere', man: ['mixamorigHead'], woman: ['Head'], head: true, zone: 0, mult: 5, fallbackR: 0.11 },
  // arms
  { id: 'upperarm_l', man: ['mixamorigLeftArm', 'mixamorigLeftForeArm'], woman: ['upperarm_l', 'lowerarm_l'], zone: 2, mult: 0.75, fallbackR: 0.06 },
  { id: 'forearm_l', man: ['mixamorigLeftForeArm', 'mixamorigLeftHand'], woman: ['lowerarm_l', 'hand_l'], zone: 2, mult: 0.75, fallbackR: 0.05 },
  // A hand is a CLAW here: palm -> middle fingertip, not a ball on the wrist.
  // A sphere centred on the palm left every finger outside the hitbox (a
  // fingertip sat up to 13 cm out, so a shot at a visible claw missed).
  { id: 'hand_l', man: ['mixamorigLeftHand', 'mixamorigLeftHandMiddle3'], woman: ['hand_l', 'middle_03_l'], zone: 2, mult: 0.75, fallbackR: 0.06, hand: true },
  { id: 'upperarm_r', man: ['mixamorigRightArm', 'mixamorigRightForeArm'], woman: ['upperarm_r', 'lowerarm_r'], zone: 2, mult: 0.75, fallbackR: 0.06 },
  { id: 'forearm_r', man: ['mixamorigRightForeArm', 'mixamorigRightHand'], woman: ['lowerarm_r', 'hand_r'], zone: 2, mult: 0.75, fallbackR: 0.05 },
  { id: 'hand_r', man: ['mixamorigRightHand', 'mixamorigRightHandMiddle3'], woman: ['hand_r', 'middle_03_r'], zone: 2, mult: 0.75, fallbackR: 0.06, hand: true },
  // legs
  { id: 'thigh_l', man: ['mixamorigLeftUpLeg', 'mixamorigLeftLeg'], woman: ['thigh_l', 'calf_l'], zone: 2, mult: 0.65, fallbackR: 0.10 },
  { id: 'calf_l', man: ['mixamorigLeftLeg', 'mixamorigLeftFoot'], woman: ['calf_l', 'foot_l'], zone: 2, mult: 0.65, fallbackR: 0.08 },
  { id: 'foot_l', man: ['mixamorigLeftFoot', 'mixamorigLeftToeBase'], woman: ['foot_l', 'ball_l'], zone: 2, mult: 0.65, fallbackR: 0.06, foot: true },
  { id: 'thigh_r', man: ['mixamorigRightUpLeg', 'mixamorigRightLeg'], woman: ['thigh_r', 'calf_r'], zone: 2, mult: 0.65, fallbackR: 0.10 },
  { id: 'calf_r', man: ['mixamorigRightLeg', 'mixamorigRightFoot'], woman: ['calf_r', 'foot_r'], zone: 2, mult: 0.65, fallbackR: 0.08 },
  { id: 'foot_r', man: ['mixamorigRightFoot', 'mixamorigRightToeBase'], woman: ['foot_r', 'ball_r'], zone: 2, mult: 0.65, fallbackR: 0.06, foot: true },
];

/** Centre-to-centre distance at which the mob STARTS a claw (commits the swing).
 *  P390 (owner: "现在距离玩家太远了，要近身一点才开始判断出抓"): 1.7 -> 1.15.
 *  At 1.7 the two bodies were still a forearm apart — an arm's length plus two
 *  capsule radii is ~1.2 m, so 1.7 meant a mob clawed the AIR in front of the
 *  player and the player read it as a phantom hit. 1.15 puts the wind-up inside
 *  actual touching distance. */
export const ENEMY_ATTACK_RANGE = 1.15;
/**
 * P390 (owner: "命中的距离可以比判断出抓的距离稍远一点"): the CONTACT test, run
 * when the swing's active frame lands — deliberately looser than the wind-up
 * range. The mob has stepped in during the wind-up (separation keeps pushing it
 * toward the target), and a player who backs off half a step during the swing
 * still ate the claw in the animation. 1.45 = 0.3 m of grace, which is about the
 * distance the mob closes between committing and connecting; beyond that the
 * swing misses, which is the dodge window this whole delayed-hit design exists
 * for.
 */
export const ENEMY_ATTACK_HIT_RANGE = 1.45;
/**
 * P419: forward lunge while a swing is committed. The body used to be planted
 * for the whole clip, so a player who simply kept walking backwards outran the
 * hit frame every time: the wind-up is 0.58–1.09 s (32 % of 1.8–3.4 s clips)
 * and 1.8 m/s of backpedal is 1–2 m of separation. The lunge closes at
 * `ENEMY_ATTACK_LUNGE_SPEED` along the direction locked at wind-up, capped at
 * `ENEMY_ATTACK_LUNGE_MAX` metres and stopped at body contact. A sprint still
 * outruns it; a strafe still dodges it because the direction is committed.
 */
export const ENEMY_ATTACK_LUNGE_SPEED = 2.4;
export const ENEMY_ATTACK_LUNGE_MAX = 1.8;
/**
 * P419: active frames around the scheduled contact. A single-tick test at the
 * hit frame was binary: the player either happened to be inside 1.45 m on that
 * exact 33 ms or the whole swing whiffed. Retesting for 0.12 s (≈4 ticks)
 * catches a body that is already moving through the claw, without reopening
 * the old "hit anywhere in the wind-up" hole — a player who left the pocket
 * early is still out of range when the window opens.
 */
export const ENEMY_ATTACK_HIT_GRACE = 0.12;
/**
 * P391: the same contact range, but expressed the way the test now runs —
 * from the MOB'S CENTRE to the PLAYER'S SURFACE. `clawConnects` subtracts the
 * body radius, so passing 1.45 there would reach 1.80 m centre-to-centre and
 * quietly undo P390's "closer" call (a 0.35 m wider phantom ring for free).
 * Subtracting here keeps the effective centre range exactly 1.45 while letting a
 * future change of `PLAYER_BODY_RADIUS` (a crouch, a bigger player model) move
 * the surface test without touching the authored number.
 */
export const ENEMY_CLAW_REACH = ENEMY_ATTACK_HIT_RANGE - PLAYER_BODY_RADIUS;
/**
 * P275: vertical tolerance for the claw. `ENEMY_ATTACK_RANGE` is a PLANAR test
 * (x/z only) and enemies are pinned to `terrainHeight`, so a mob in the riverbed
 * or at the foot of a cliff used to claw a player standing metres above it —
 * damage arriving from a body the victim cannot see or reach. One body height
 * covers every slope a mob can actually stand on and nothing else.
 */
export const ENEMY_ATTACK_HEIGHT = 1.8;
/**
 * P360: 12 -> 6. Seven bodies fit around one capsule, so a 100-mob crowd still
 * lands 7 claws at once; at 12 damage that was 84 HP per second against a
 * 100 HP player and the wave was unplayable. Six keeps a surrounded player on
 * ~7 s of life, which is long enough to shoot a hole and leave.
 */
export const ENEMY_ATTACK_DAMAGE = 6;
/**
 * Minimum re-swing gate. P367: this is now a FLOOR only — `nextAttack` takes
 * `max(cooldown, attackUntil + recovery + jitter)`, and since the clip is
 * 2.533 s the recovery term always wins. Raising the swing cadence therefore
 * means editing `ENEMY_ATTACK_RECOVERY`, not this value.
 */
export const ENEMY_ATTACK_COOLDOWN = 1.2;
/**
 * P362c: duration of the client's standing attack clip (`zombie attack_fit`).
 * The authority locks a swinging body in place for exactly this long and holds
 * the next swing until it elapses, so the animation is always fully visible.
 * Keep in sync with `CLIP_SECONDS_FALLBACK` in client/enemyFleet.ts.
 *
 * P390: this is now a FALLBACK / UI constant only. Each mob draws one of three
 * swings from the pool (1.8 / 2.5 / 3.4 s) and the authority locks the body for
 * ITS OWN clip's length, read from the HBC6 table (`clipSecondsOf`). Anything
 * that needs "how long is a swing" must ask the table, not this number.
 */
export const ENEMY_ATTACK_ANIM_SECONDS = 2.533;
/**
 * P362d: seconds into the swing at which the claw actually connects. Damage is
 * no longer applied when the wind-up starts — the authority schedules it for
 * this frame, so the swing has a real dodge window and the hurt feedback lands
 * when the animation shows contact.
 *
 * P367: expressed as a FRACTION of the clip (industry frame-data practice: a
 * hit frame is a timeline position, not a magic number). Re-exporting the clip
 * now moves the contact point with it instead of silently mis-timing the hit.
 */
export const ENEMY_ATTACK_HIT_FRACTION = 0.32;
export const ENEMY_ATTACK_HIT_FRAME = ENEMY_ATTACK_ANIM_SECONDS * ENEMY_ATTACK_HIT_FRACTION;
/**
 * P367: recovery gap AFTER the swing clip ends, seconds. Frame-data convention
 * is startup -> active -> recovery, and recovery is the window the victim gets
 * to punish. Without it `nextAttack = attackUntil` re-armed the claw on the
 * very tick the clip finished, so a mob in range swung forever with no
 * readable rhythm and the player never got a beat to shoot back.
 */
export const ENEMY_ATTACK_RECOVERY = 0.45;
/**
 * P367: per-body recovery jitter, seconds. A crowd is spawned in batches, so
 * without a spread every mob in the disc enters recovery and re-swings on the
 * same tick — the whole horde pulses like one animation. Deterministic on the
 * id (not Math.random) so the authority and any replay agree.
 */
export const ENEMY_ATTACK_JITTER = 0.6;
/**
 * P360: hard cap on how many mobs may damage ONE player in the same tick. Nine
 * bodies can physically ring a capsule; without this the per-tick damage was
 * 9 × 6 = 54 and any crowd was an instant kill regardless of the per-mob value.
 * Three is the "you are genuinely surrounded" number and still survivable.
 */
export const ENEMY_ATTACK_CONCURRENT = 3;
/**
 * Keep mobs from stacking into one super-zombie (the upstream Z3D repulse).
 *
 * P419 (owner: "围攻时玩家会被堵住无法逃脱"): 1.6 -> 1.2. The old ring left
 * 1.6 m between neighbours, and a player needs 2 x 0.75 m to pass between two
 * bodies — every gap was a legal doorway. At 1.2 the same gap is 0.3 m short,
 * so a closed ring is actually closed. Still 0.4 m of air between two 0.4 m
 * bodies, so the horde does not turn into one overlapping mesh.
 */
export const ENEMY_SEPARATION = 1.2;
export const ENEMY_SEPARATION_FORCE = 1.4;
/**
 * P360b: per-victim claw throttle, seconds. `ENEMY_ATTACK_CONCURRENT` alone is
 * not enough at this population: it caps each TICK, but every body owns its own
 * `nextAttack`, so 30 ticks × 3 bodies is up to 90 hits a second from a crowd.
 * A single victim-side gate makes incoming melee damage a fixed ~8 DPS no
 * matter whether three bodies or three hundred are touching, which is the only
 * way a 100+ crowd stays survivable. Bodies still play their attack animation;
 * only the damage is gated.
 */
export const ENEMY_HIT_INTERVAL = 0.75;
/**
 * P360: mobs now populate the whole play disc instead of a fringe ring. The
 * ring was fine for 12 bodies arriving from the forest; a standing population
 * has to already be where the player is, otherwise "100 on screen" only becomes
 * true after several minutes of walking towards the noise.
 */
export const ENEMY_SPAWN_INNER = Math.round(ISLAND_RADIUS * 0.08);
export const ENEMY_SPAWN_OUTER = Math.round(ISLAND_RADIUS * 0.98);
/**
 * P409: the one-time opening population is spread over the CENTRE of the map,
 * not the whole play disc — the old full-disc ring left the middle empty and
 * the shoreline crowded. 12%..68% of the island radius is a broad central band
 * (~67..380 m on the default world): far enough that a spawn never lands in
 * the player's face, close enough that a short walk finds the horde.
 */
export const ENEMY_INITIAL_INNER = Math.round(ISLAND_RADIUS * 0.12);
export const ENEMY_INITIAL_OUTER = Math.round(ISLAND_RADIUS * 0.68);
/** Standing population the spawner refills towards, corpses included. */
export const ENEMY_MAX_TOTAL = 1024;
/**
 * P360: refill budget. Refilling one body per tick from 0 would take 34 s, and
 * a simultaneous wipe would leave the island empty for that whole window. Eight
 * per tick fills the disc in ~4 s and restores a wipe in under a second.
 */
export const ENEMY_SPAWN_BATCH = 8;
/** Distance tiers. See the header comment for the per-tier simulation stride. */
export const ENEMY_NEAR_RADIUS = 150;
export const ENEMY_MID_RADIUS = 340;
export const ENEMY_NEAR_STRIDE = 1;
export const ENEMY_MID_STRIDE = 3;
export const ENEMY_FAR_STRIDE = 8;
/** Corpses fade out after this many seconds.
 *
 *  P360: 6 -> 2.5, a 100-mob wipe at 6 s left 100 extra bodies in the near tier.
 *  P420 (owner: "先做 C，尸体停留 15 秒"): back up to 15 s. The near tier no
 *  longer cares — a corpse is skipped by `if (e.dead) continue` before it can
 *  enter the tier lists, so 15 s costs NOTHING per tick, only snapshot rows and
 *  a client pool slot. At a 2-4 kills/s pace that is ~30-60 bodies on screen,
 *  which is exactly the population the ragdoll pass (near) + procedural fall
 *  (far) are budgeted for. */
export const ENEMY_CORPSE_SECONDS = 15;
/** How close a wave may spawn to a living player. */
export const ENEMY_SPAWN_CLEARANCE = 45;
/**
 * P399: leash. Before this every body retargeted the nearest living player no
 * matter how far away that was, so the whole 1024-strong population slowly
 * collapsed into ONE blob parked wherever the last player had stood. The next
 * player spawned hundreds of metres from that blob and met nothing for minutes
 * ("开始游戏没怎么遇到丧尸"). Bodies now only take up a chase inside
 * `ENEMY_AGGRO_RADIUS` — or for `ENEMY_AGGRO_SECONDS` after being shot — and
 * otherwise drift back to the patch they spawned on, which keeps the population
 * spread over the island the way it was scattered.
 */
export const ENEMY_AGGRO_RADIUS = 55;
/** A body that takes damage keeps the chase this long, even if the shooter runs
 *  out of the radius — otherwise a long-range hit reads as if it never landed. */
export const ENEMY_AGGRO_SECONDS = 8;
/** Radius of the patch a body belongs to. Inside it, with no target, it stands. */
export const ENEMY_HOME_RADIUS = 15;
/** Walk-home speed as a fraction of `ENEMY_SPEED` — a drift, not a march. */
export const ENEMY_HOME_SPEED = 0.55;

export function makeEnemy(id, x, z, tick = 0) {
  // P389: one in three ids per body. Deterministic from the id so a
  // snap/reconnect never re-skins an existing mob.
  const kind = enemyKindOf(id);
  const body = ENEMY_BODIES[kind - 1];
  return {
    id,
    kind,
    x,
    z,
    y: terrainHeight(x, z),
    vx: 0,
    vz: 0,
    yaw: 0,
    /** P399: the patch this body belongs to. Its spawn point, and where it
     *  walks back to once no player is inside `ENEMY_AGGRO_RADIUS`. */
    hx: x,
    hz: z,
    /** P399: tick until which a body that was shot keeps chasing regardless. */
    aggroUntil: 0,
    /** P409: hearing is a SEPARATE leash override — the gunshot, not a hit,
     *  decides who this body chases. Kept apart from aggroUntil so a later hit
     *  cannot silently retarget a listener onto the nearest player. */
    hearUntil: 0,
    hearTo: null,
    hp: ENEMY_HP,
    /** P386: per-body drawn-size multiplier relative to this variant's bind
     *  height (1 = authored T-pose size). Derived from the id, so the client
     *  rolls the identical number without a wire field, and the hit capsules
     *  (which are baked in bind space) use it on the authority side. */
    bodyScale: enemyBodyScale(id),
    /** P390/P404: this body's permanent gait — 45 % of ids walk the standard
     *  `stride` pool, the rest shamble on `walk`. Derived from the id, so the
     *  client picks the same clip without a wire field; the speed it produces
     *  does travel, as `spd`. */
    quickGait: enemyIsQuick(id),
    /** P419: this body may enter the sprint tier inside ENEMY_RUN_RANGE. Its
     *  own roll (32 %), so "fewer runners" no longer means "fewer walkers". */
    canSprint: enemyCanSprint(id),
    /** P408: born-and-stays sprinting (12% of ids). Permanent, id-derived —
     *  no wire flag; the client sees it only as `spd` above ENEMY_SPRINT_MIN. */
    bornSprint: enemyBornSprinting(id),
    /** P362: body-part hitboxes travel with the authority body, so a client
     *  cannot choose its own headshot geometry. */
    // P389: fallback tiers are per RIG FAMILY (both women share the same bone
    // names); a zombie in the world carries baked capsules instead.
    hitTiers: body.hitTiers === 'man' ? ENEMY_HIT_TIERS : ENEMY_HIT_TIERS_WOMAN,
    dead: false,
    downAt: 0,
    nextAttack: tick + Math.round(ENEMY_ATTACK_COOLDOWN * 30),
    /** P362c: movement lock. While `tick < attackUntil` the body stands its
     *  ground so the claw animation reads — it may turn to face the target,
     *  but it may not walk, and it may not start another swing until this
     *  passes. Mirrors the client attack clip duration. */
    attackUntil: 0,
    /** P419: the committed forward dir and the distance already covered during
     *  this swing's lunge. Direction is locked at wind-up, exactly like yaw. */
    attackLungeX: 0,
    attackLungeZ: 0,
    attackLungeUntil: 0,
    attackLunged: 0,
    spawnTick: tick,
    /** P360: staggered far/mid simulation phase, so the 8-tick tier does not
     *  move the entire population on the same tick. */
    phase: id & 7,
  };
}

/**
 * Pick a dry point anywhere on the play disc, away from every living player.
 * Returns null when this draw cannot honour the constraints — the caller simply
 * skips the spawn, no fallback into the player's face.
 */
export function sampleEnemySpawn(
  players, radiusFn = Math.random,
  inner = ENEMY_SPAWN_INNER, outer = ENEMY_SPAWN_OUTER,
) {
  for (let i = 0; i < 12; i++) {
    const a = radiusFn() * Math.PI * 2;
    // sqrt keeps the samples area-uniform; a linear radius piles every mob into
    // the middle of the band.
    const r = Math.sqrt(radiusFn()) * (outer - inner) + inner;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (terrainHeight(x, z) < waterLevel(x, z) + 0.6) continue; // not in the water
    if (slopeDegAt(x, z) > SLOPE_SLIDE_MIN_DEG) continue; // would slide on spawn
    let clear = true;
    for (const p of players) {
      if (p.dead) continue;
      if (Math.hypot(p.x - x, p.z - z) < ENEMY_SPAWN_CLEARANCE) { clear = false; break; }
    }
    if (!clear) continue;
    const [ox, oz] = resolveObstacles(x, z, 0.4);
    return [ox, oz];
  }
  return null;
}

/**
 * One movement tick. `target` is the nearest living player record (or null);
 * `neighbors` is the local separation set — the caller supplies only the
 * 3 × 3 cells around this body (see `buildEnemyGrid` / `collectNeighbors`), so
 * a thousand mobs no longer cost a thousand squared distance tests.
 *
 * `solid` skips the obstacle pass for the far tier: those bodies are 340 m+
 * away, behind fog, and paying a two-pass trunk sweep for them is the single
 * most expensive thing the tiered AI would do.
 */
export function stepEnemy(e, target, neighbors, dt, solid = true) {
  if (e.dead) return e;
  let mx = 0;
  let mz = 0;
  // P387: distance to the player also picks the gait. `speed` is the top speed
  // this tick is allowed to reach; the separation force below only redirects,
  // so a runner still has to be pushed toward the target by this term.
  // P404: walk/stride is a per-body property (`enemyIsQuick`), not a reaction
  // to distance. P405: the sprint tier is the one distance reaction left, and
  // only a quickGait body has it — its speed is the drawn clip's own stride.
  let speed = enemyGaitSpeed(e.quickGait);
  if (target && !target.dead) {
    const dx = target.x - e.x;
    const dz = target.z - e.z;
    const d = Math.hypot(dx, dz) || 1;
    // P408: a born sprinter ignores the 12 m trigger entirely — it is already
    // running when the player first sees it. P419: everyone else needs BOTH
    // the sprint roll and ENEMY_RUN_RANGE; quickGait only sets the walk clip.
    if (e.bornSprint || (e.canSprint && d < ENEMY_RUN_RANGE)) speed = enemySprintSpeed(e.id);
    // Stop a hair short of the body so the attack range is reachable without
    // the two capsules occupying the same point. P390: `ENEMY_ATTACK_RANGE` is
    // 1.15 now, so the old `* 0.8` stop line (0.92 m) would park two bodies
    // inside each other; `- 0.1` keeps ~1.05 m, just inside the wind-up ring.
    if (d > ENEMY_ATTACK_RANGE - 0.1) {
      mx = dx / d;
      mz = dz / d;
    }
    // P388b: the bearing is the DESIRED facing, not the written one. See
    // ENEMY_TURN_RATE — a body turns at a finite rate, and the client chases
    // this same number, so a player who circles a mob cannot make it vibrate.
    const bearing = mx || mz ? Math.atan2(-mx, -mz) : Math.atan2(-dx, -dz);
    e.yaw = turnToward(e.yaw || 0, bearing, ENEMY_TURN_RATE * dt);
  } else if (e.hx !== undefined) {
    // P399: no target (nobody inside the aggro radius) — walk back to the patch
    // this body spawned on, at a drift. Mobs piled up by an earlier chase spread
    // themselves out again instead of camping one spot forever.
    const hx = e.hx - e.x;
    const hz = e.hz - e.z;
    const hd = Math.hypot(hx, hz);
    if (hd > ENEMY_HOME_RADIUS) {
      mx = hx / hd;
      mz = hz / hd;
      // P408: a born sprinter keeps its gait on the way home too — multiplying
      // the stride by HOME_SPEED would drop it under ENEMY_SPRINT_MIN and make
      // the client flip to the walking clip mid-stride.
      speed = e.bornSprint ? enemySprintSpeed(e.id) : enemyGaitSpeed(e.quickGait) * ENEMY_HOME_SPEED;
      e.yaw = turnToward(e.yaw || 0, Math.atan2(-mx, -mz), ENEMY_TURN_RATE * dt);
    }
  }
  if (neighbors) {
    let sx = 0;
    let sz = 0;
    for (const other of neighbors) {
      if (other.dead) continue;
      const dx = e.x - other.x;
      const dz = e.z - other.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 0.0001 && d2 < ENEMY_SEPARATION * ENEMY_SEPARATION) {
        const d = Math.sqrt(d2);
        sx += dx / d;
        sz += dz / d;
      }
    }
    mx += sx * ENEMY_SEPARATION_FORCE;
    mz += sz * ENEMY_SEPARATION_FORCE;
  }
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const k = 1 - Math.exp(-dt * (len > 0.05 ? 11 : 8));
  e.vx += (mx * speed - e.vx) * k;
  e.vz += (mz * speed - e.vz) * k;
  const [cx, cz] = clampToWorld(e.x + e.vx * dt, e.z + e.vz * dt, 10);
  if (cx !== e.x + e.vx * dt) e.vx = 0;
  if (cz !== e.z + e.vz * dt) e.vz = 0;
  e.x = cx;
  e.z = cz;
  if (solid) {
    const [ox, oz] = resolveObstacles(e.x, e.z, 0.4);
    e.x = ox;
    e.z = oz;
  }
  e.y = terrainHeight(e.x, e.z);
  return e;
}

/**
 * P419: one tick of the committed attack lunge. Called INSTEAD of `stepEnemy`
 * while the mob is inside its swing lock (the body may not steer during the
 * clip). It walks along the direction frozen at wind-up, stops one body radius
 * short of the victim, and counts the metres actually travelled so a wall or a
 * crowd cannot turn a 1.8 m lunge into an unlimited slide.
 *
 * The anim is in-place; the translation is the "step in" the old planted swing
 * was missing. A sprint still outruns 2.4 m/s, and a sidestep leaves the
 * committed line — those are the two dodges this deliberately keeps.
 */
export function lungeEnemy(e, target, dt) {
  if (e.dead || !target || target.dead) return e;
  const left = ENEMY_ATTACK_LUNGE_MAX - (e.attackLunged || 0);
  if (left <= 1e-6) return e;
  const stop = PLAYER_BODY_RADIUS + MOB_BODY_RADIUS + 0.02;
  const dx = target.x - e.x;
  const dz = target.z - e.z;
  const d = Math.hypot(dx, dz);
  if (d <= stop) return e;
  const step = Math.min(ENEMY_ATTACK_LUNGE_SPEED * dt, left, d - stop);
  if (step <= 1e-6) return e;
  const [cx, cz] = clampToWorld(
    e.x + (e.attackLungeX || 0) * step,
    e.z + (e.attackLungeZ || 0) * step, 10);
  const [ox, oz] = resolveObstacles(cx, cz, MOB_BODY_RADIUS);
  const moved = Math.hypot(ox - e.x, oz - e.z);
  e.x = ox;
  e.z = oz;
  e.y = terrainHeight(ox, oz);
  e.attackLunged = (e.attackLunged || 0) + moved;
  // The swing is a body action, not locomotion: no residual velocity, or the
  // next normal `stepEnemy` would inherit the lunge as a shove.
  e.vx = 0;
  e.vz = 0;
  return e;
}

/* ------------------------------------------------------------------ grid */

/** Cell side, metres. Equal to the separation diameter would be wrong: two
 *  bodies exactly `ENEMY_SEPARATION` apart land in adjacent cells, and we only
 *  scan 3 × 3, so the cell must be at least as large as the interaction radius.
 *  2 m covers it with margin and keeps the bucket count low. */
export const ENEMY_GRID_CELL = ENEMY_SEPARATION;

/**
 * Pack a cell coordinate pair into one integer key. Coordinates are clamped to
 * the play disc (± 470 m), so ± 300 cells at ~1.6 m — 641 values per axis, which
 * fits 1024 comfortably. No hashing: integer Map keys avoid string allocation
 * for every one of the thousand inserts per rebuild.
 */
const GRID_BIAS = 512;
const GRID_STRIDE = 1024;
export function gridKey(x, z) {
  const gx = Math.floor(x / ENEMY_GRID_CELL) + GRID_BIAS;
  const gz = Math.floor(z / ENEMY_GRID_CELL) + GRID_BIAS;
  return gx * GRID_STRIDE + gz;
}

/** Bucket every body in `list` by cell. One Map per batch per rebuild. */
export function buildEnemyGrid(list, grid = new Map()) {
  grid.clear();
  for (const e of list) {
    const key = gridKey(e.x, e.z);
    const bucket = grid.get(key);
    if (bucket) bucket.push(e);
    else grid.set(key, [e]);
  }
  return grid;
}

/**
 * Push the 3 × 3 neighbourhood of `e` into `out` (which is cleared first) and
 * return it. The returned array is a shared scratch owned by the caller — do
 * not hold it across a `stepEnemy` call if the caller reuses it.
 */
export function collectNeighbors(e, grid, out) {
  out.length = 0;
  const gx = Math.floor(e.x / ENEMY_GRID_CELL) + GRID_BIAS;
  const gz = Math.floor(e.z / ENEMY_GRID_CELL) + GRID_BIAS;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const bucket = grid.get((gx + dx) * GRID_STRIDE + (gz + dz));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const other = bucket[i];
        if (other !== e && !other.dead) out.push(other);
      }
    }
  }
  return out;
}
