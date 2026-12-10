/**
 * P390 — the zombie motion library, as DATA with no three.js dependency.
 *
 * This file is the single place a new animation is registered. Everything
 * downstream is derived from it:
 *
 *   MOTIONS  ->  MOTION_KEYS   the pool ORDER, and the index a slot stores
 *            ->  SLOT_CLIPS    which pool indices each role may pick from
 *            ->  enemyMotion() which clip ONE mob (by id) actually plays
 *
 * The client bakes every pool clip onto every body, the offline capsule bake
 * writes the same clips in the same order, and the authority picks the same
 * indices from the same id. Adding `zombie_walk_mid3.glb` is therefore one line
 * here plus a file copy — no other file knows the clip exists. See
 * `tools/zombie-import.mjs`, which does the copy and prints the line.
 *
 * Two hard rules:
 *
 * 1. KEYS ARE APPEND-ONLY. `MOTION_KEYS` is `Object.keys(MOTIONS)`, and the
 *    index of a key IS the clip index in the bone texture, in `hitcaps.bin`
 *    (HBC6) and in `zAnim.x`. Reordering the table silently re-points every
 *    baked row — always add at the end and re-run the capsule bake.
 *
 * 2. `slot` is the ROLE a clip may fill, not the thing that is played. A slot
 *    holds a pool: every `slot: 'attack'` entry is a candidate swing for every
 *    body, and each mob picks one by id. `slot: null` keeps a clip in the
 *    library (so it is measured and could be named explicitly) without ever
 *    entering a pool.
 *
 * `clip` is the animation name inside the GLB. Leave it out (`null`) when the
 * file holds exactly one animation — `loadMotionRigs` then takes that one, which
 * is the normal case for these exports and removes a whole class of typo.
 */
import {
  ENEMY_STRIDE_SPEED, enemyBodyScale, enemyBornSprinting, enemyCanSprint, enemyIsQuick,
  enemyKindOf, idNoise,
} from './enemies.js';

export const MOTIONS = {
  idle1: { file: 'zombie_idle_1.glb', clip: 'zombie idle_fit', loop: true, slot: 'idle' },
  idle2: { file: 'zombie_idle_2.glb', clip: 'zombie_idle_loop_fit', loop: true, slot: 'idle' },
  idle3: { file: 'zombie_idle_3.glb', clip: 'Zombie Scratch Idle_fit', loop: true, slot: 'idle' },

  // P390b (owner): "慢走动画应该用 zombie_walk_slow，快走才用 zombie_walk_mid".
  //
  // P404 (owner: "冲刺等我换一个动画再加入，现在改成只保留慢走和标准速度，移动
  // 速度要匹配动画步幅"): the library now holds TWO walking tiers and no sprint.
  // The point of splitting them is that each tier's speed is the distance the
  // clip's own feet travel at rate 1 — measured on all three bodies with
  // `tools/stride-table.mjs` (world m/s, mid height roll):
  //
  //              man    woman_a  woman_b
  //   walkSlow   0.42    0.31     0.69     <- slot 'walk'   (慢走, ENEMY_SPEED 0.42)
  //   walkMid    0.92    0.91     0.98     <- slot 'stride' (标准速度, 0.91)
  //   walkMid2   0.84    0.96     0.86     <- slot 'stride'
  //
  // So `stride` is one tier speed for every body (6-10 % of clock trim), and
  // `walk` needs 0.61-1.35x, both of which read as one cadence. The sprint tier
  // that used to sit on walkMid at 2.4 m/s is gone: 2.6x those cycles was the
  // skate this replaces. Re-adding it means a dedicated GLB + its own row here.
  walkSlow: { file: 'zombie_walk_slow.glb', clip: 'zombie walk_fit', loop: true, slot: 'walk' },
  walkMid: { file: 'zombie_walk_mid.glb', clip: 'zombie_walk_fwd_loop_fit', loop: true, slot: 'stride' },
  walkMid2: { file: 'zombie_walk_mid2.glb', clip: 'UE4M Zombie Walk InPlace 01_fit', loop: true, slot: 'stride' },

  attack1: { file: 'zombie_attack_1.glb', clip: 'zombie_scratch_fit', loop: false, slot: 'attack' },
  attack2: { file: 'zombie_attack_2.glb', clip: 'zombie attack_fit', loop: false, slot: 'attack' },
  attack3: { file: 'zombie_attack_3.glb', clip: 'Zombie Kicking_fit', loop: false, slot: 'attack' },

  // P431: the last frame of BOTH death GLBs is the standing bind pose again
  // (measured `top` 1.52→1.61 m after a 0.02–0.19 m low frame). One-shots used
  // to clamp there, so an animation-only corpse eventually stood back up.
  // `hold` freezes the one-shot at its lowest baked frame instead, measured on
  // all three bodies: death1 2.33–2.40 s, death2 2.80–2.93 s.
  death1: { file: 'zombie_death_1.glb', clip: 'zombie death_fit', loop: false, slot: 'death', hold: 2.4 },
  death2: { file: 'zombie_death_2.glb', clip: 'Zombie Dying_fit', loop: false, slot: 'death', hold: 2.85 },

  // In the library, in no pool. `scream` is a one-off vocal pose with no role in
  // the state machine yet.
  scream: { file: 'zombie_scream_1.glb', clip: 'zombie scream_fit', loop: true, slot: null },

  // P405 (owner: 5 个新动作入库). Appended — order is the clip index everywhere.
  //   idle4     加入 idle 池（4 段可选）
  //   walkSlow2 加入 walk 池（慢走，2 段可选）
  //   walkMid3  加入 stride 池（标准，3 段可选）
  //   running1/2 是冲刺档的第一个真动画：`sprint` 池 + `ENEMY_SPRINT_SPEED`
  //   （等于这两段的实测步幅中位，见 enemies.js）。触发条件仍是身体的
  //   `quickGait` + 目标距离 < `ENEMY_RUN_RANGE`，不是"随时想跑就跑"。
  idle4: { file: 'zombie_idle_4.glb', clip: 'Drunk Idle_fit', loop: true, slot: 'idle' },
  walkSlow2: { file: 'zombie_walk_slow2.glb', clip: 'UE5 Zombie Walk InPlace 19_fit', loop: true, slot: 'walk' },
  walkMid3: { file: 'zombie_walk_mid3.glb', clip: 'Drunk Walk_fit', loop: true, slot: 'stride' },
  running1: { file: 'zombie_running_1.glb', clip: 'Running_fit', loop: true, slot: 'sprint' },
  running2: { file: 'zombie_running_2.glb', clip: 'Drunk Run Forward_fit', loop: true, slot: 'sprint' },
};

/** Pool order == clip index everywhere. Append only (rule 1 above). */
export const MOTION_KEYS = Object.keys(MOTIONS);

/** `key -> pool index`. */
export const MOTION_INDEX = Object.fromEntries(MOTION_KEYS.map((k, i) => [k, i]));

/** Role -> the pool indices a mob may draw from, in table order. Built from
 *  `slot` so registering a clip can never leave a pool out of date.
 *
 *  P404: `walk` is the slow shamble, `stride` the standard walk. A body belongs
 *  to ONE of them for its whole life (`enemyIsQuick` in enemies.js decides
 *  which), so the two are alternatives, not a ladder — until P405 added the
 *  `sprint` pool, which is the third tier a `quickGait` body takes when a target
 *  is close (`ENEMY_RUN_RANGE`). */
export const SLOT_CLIPS = { idle: [], walk: [], stride: [], sprint: [], attack: [], death: [] };
for (let i = 0; i < MOTION_KEYS.length; i++) {
  const slot = MOTIONS[MOTION_KEYS[i]].slot;
  if (slot && SLOT_CLIPS[slot]) SLOT_CLIPS[slot].push(i);
}

/**
 * Which clip ONE mob plays in each role, by pool index.
 *
 * Deterministic in the id and SALTED per slot (`idNoise(id, salt)`), so a
 * reconnect cannot re-roll the outfit, and two mobs that share an idle do not
 * automatically share a swing too. The authority and every client derive the
 * same four numbers from the same id — nothing about the choice goes on the
 * wire.
 *
 * Bodies are NOT part of the choice: all three rigs are retargeted from the same
 * files, so any clip fits any body. What the id also picks (in `enemyKindOf`)
 * is which body is drawn, and those two rolls are independent on purpose.
 *
 * P404: there is one `walk` entry and it means "the locomotion clip", drawn
 * from whichever tier this body belongs to. The client's state machine has no
 * gait branch any more — it walks with `cWalk` and the wire speed sets the rate.
 */
export function enemyMotion(id) {
  const pick = (slot, salt) => {
    const pool = SLOT_CLIPS[slot];
    if (!pool.length) return -1;
    const n = Math.min(pool.length - 1, Math.floor(idNoise(id, salt) * pool.length));
    return pool[n];
  };
  // P408: born sprinters fall back to the STANDARD walk (not the shamble) if
  // separation pushes their measured speed under ENEMY_SPRINT_MIN — never to a
  // 0.42 m/s clip that would read as a freeze at running pace.
  const born = enemyBornSprinting(id);
  const tier = born || enemyIsQuick(id) ? 'stride' : 'walk';
  return {
    idle: pick('idle', 1),
    walk: pick(tier, 2),
    // P405: only a body that can actually sprint owns a running clip. P408:
    // born sprinters own one regardless of the roll. P419: the <12 m trigger is
    // now its own 32 % roll (`enemyCanSprint`), not the 45 % quickGait crowd.
    sprint: born || enemyCanSprint(id) ? pick('sprint', 6) : pick(tier, 2),
    attack: pick('attack', 3),
    death: pick('death', 4),
  };
}

/** Human-readable name of a pool index, for logs and probe output. */
export function motionKeyOf(index) {
  return MOTION_KEYS[index] ?? `#${index}`;
}

/**
 * P405: measured ground speed (BIND units per second) of each sprint clip, per
 * body kind (man / woman_a / woman_b) — `tools/stride-table.mjs` output. The
 * two running cycles travel VERY different distances per stride (running1 is a
 * proper 3.7 m/s run, running2 a lumbering 2.1 m/s chase), so the tier speed
 * must follow the drawn clip instead of being one constant.
 *
 * World speed = row × `enemyBodyScale(id)`, the same per-mob height roll that
 * scales the drawn body and its capsules — so the clock sits at exactly 1 for
 * every sprinting mob. Keys must stay in lockstep with `MOTIONS` above (the
 * lookup is by key string; an unknown key falls back to the standard tier).
 */
const SPRINT_GROUND = {
  running1: [3.8520, 1.4613, 4.4196],
  running2: [2.2222, 0.8125, 2.5601],
};

/**
 * Top speed of ONE mob's sprint, m/s — the stride of the clip its id drew.
 * Called per tick by `stepEnemy` (enemies.js); a shambler's stored clip is its
 * walk clip (never sprinted), which has no row here, hence the fallback.
 */
export function enemySprintSpeed(id) {
  const row = SPRINT_GROUND[MOTION_KEYS[enemyMotion(id).sprint]];
  return row ? row[enemyKindOf(id) - 1] * enemyBodyScale(id) : ENEMY_STRIDE_SPEED;
}
