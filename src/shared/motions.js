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
import { idNoise } from './enemies.js';

export const MOTIONS = {
  idle1: { file: 'zombie_idle_1.glb', clip: 'zombie idle_fit', loop: true, slot: 'idle' },
  idle2: { file: 'zombie_idle_2.glb', clip: 'zombie_idle_loop_fit', loop: true, slot: 'idle' },
  idle3: { file: 'zombie_idle_3.glb', clip: 'Zombie Scratch Idle_fit', loop: true, slot: 'idle' },

  // P390b (owner): "慢走动画应该用 zombie_walk_slow，快走才用 zombie_walk_mid".
  // The two gaits are two DIFFERENT clips now, not one clip at two clocks. That
  // is what the measured ground speeds support: walk_slow travels 0.74 m/s of
  // ground across its 4 s cycle (a shamble the authority's 1.15 m/s walk only
  // has to clock 1.5x), while walk_mid travels 1.14 m/s (a 2.4 m/s sprint at
  // 2.1x). Driving the sprint off walk_slow would need 3.2x, right on the clamp.
  walkSlow: { file: 'zombie_walk_slow.glb', clip: 'zombie walk_fit', loop: true, slot: 'walk' },
  walkMid: { file: 'zombie_walk_mid.glb', clip: 'zombie_walk_fwd_loop_fit', loop: true, slot: 'run' },
  walkMid2: { file: 'zombie_walk_mid2.glb', clip: 'UE4M Zombie Walk InPlace 01_fit', loop: true, slot: 'run' },

  attack1: { file: 'zombie_attack_1.glb', clip: 'zombie_scratch_fit', loop: false, slot: 'attack' },
  attack2: { file: 'zombie_attack_2.glb', clip: 'zombie attack_fit', loop: false, slot: 'attack' },
  attack3: { file: 'zombie_attack_3.glb', clip: 'Zombie Kicking_fit', loop: false, slot: 'attack' },

  death1: { file: 'zombie_death_1.glb', clip: 'zombie death_fit', loop: false, slot: 'death' },
  death2: { file: 'zombie_death_2.glb', clip: 'Zombie Dying_fit', loop: false, slot: 'death' },

  // In the library, in no pool. `scream` is a one-off vocal pose with no role in
  // the state machine yet.
  scream: { file: 'zombie_scream_1.glb', clip: 'zombie scream_fit', loop: true, slot: null },
};

/** Pool order == clip index everywhere. Append only (rule 1 above). */
export const MOTION_KEYS = Object.keys(MOTIONS);

/** `key -> pool index`. */
export const MOTION_INDEX = Object.fromEntries(MOTION_KEYS.map((k, i) => [k, i]));

/** Role -> the pool indices a mob may draw from, in table order. Built from
 *  `slot` so registering a clip can never leave a pool out of date.
 *
 *  `walk` is the slow gait every mob has; `run` is the hurried one. Which mobs
 *  can enter `run` at all is a behaviour question (`enemyCanSprint` in
 *  enemies.js), not a pool question — a mob that never sprints still owns an
 *  index here, it just never draws it. */
export const SLOT_CLIPS = { idle: [], walk: [], run: [], attack: [], death: [] };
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
 */
export function enemyMotion(id) {
  const pick = (slot, salt) => {
    const pool = SLOT_CLIPS[slot];
    if (!pool.length) return -1;
    const n = Math.min(pool.length - 1, Math.floor(idNoise(id, salt) * pool.length));
    return pool[n];
  };
  return {
    idle: pick('idle', 1),
    walk: pick('walk', 2),
    run: pick('run', 5),
    attack: pick('attack', 3),
    death: pick('death', 4),
  };
}

/** Human-readable name of a pool index, for logs and probe output. */
export function motionKeyOf(index) {
  return MOTION_KEYS[index] ?? `#${index}`;
}
