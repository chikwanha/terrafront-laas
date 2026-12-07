/**
 * P385 — runtime reader for the baked hit-capsule table.
 *
 * One representation, and it is the one shipped shooters use: a capsule per
 * bone, stored as its AXIS two endpoints plus a scalar radius, in the body's
 * own frame. The authority tests a round against the axis segment (distance <=
 * radius); the QA wireframe draws the same two endpoints. Valve stores hitboxes
 * as `{bone, box, radius}` in bone space and Unreal gives every bone of a
 * PhysicsAsset a capsule — this file is the same idea with the bone transform
 * already applied by the offline bake, so neither side needs a skeleton.
 *
 * File (HBC6):
 *   'HBC6' | u16 fps | u16 variants | u16 clips | u16 caps
 *   per variant:
 *     u16 capCount, then capCount * 7 f32  [ax,ay,az, bx,by,bz, r]  (idle f0)
 *     per clip:  f32 ground | u16 frameCount | u8 oneShot | u8 reserved
 *                then frameCount * capCount * 6 f32 [ax..bz]
 *
 * Format history, because two of these were silent-corruption bugs:
 *
 *   HBC4  the 7 coarse clip slots of the pre-P389 state machine.
 *   HBC5  P389: added one `f32 walkGround` per VARIANT, because the authority
 *         had to advance the walk phase at `speed / (walkGround * bodyScale)`
 *         and that number is a retargeted measurement, not a constant.
 *   HBC6  P390: the pool is per ROLE and per MOB now, so each clip carries its
 *         own `ground` and its own `oneShot` flag, and the clip count is the
 *         size of the whole motion pool (`motions.js`). A single per-variant
 *         walk speed stopped being expressible the moment two walk clips could
 *         be picked per mob — mixing them would slide the feet of whichever
 *         mob drew the other one.
 *
 * Older tables are rejected with a readable message. Silently mixing them would
 * put the wireframe and the authority on different geometry — the exact class of
 * bug this rewrite removes.
 */

import { ENEMY_HIT_CAPSULE_SPEC } from './enemies.js';
import { MOTION_INDEX } from './motions.js';

/** Endpoints only: the radius is static per capsule and lives in the header. */
export const HIT_CAPSULE_FLOATS = 6;
export const HIT_STATIC_FLOATS = 7; // ax,ay,az,bx,by,bz,r

/**
 * First pool index of each role — what a probe means by "show me the walk
 * clip". This is NOT what any mob plays: a mob's four indices come from
 * `enemyMotion(id)` in `motions.js`. Use these only where a single concrete
 * clip is needed (diagnostics, fallbacks).
 */
export const HIT_CLIP_FIRST = {
  idle: MOTION_INDEX.idle1,
  walk: MOTION_INDEX.walkMid,
  attack: MOTION_INDEX.attack1,
  death: MOTION_INDEX.death1,
};

export function parseHitCaps(buffer) {
  // Node hands a Buffer whose .buffer may be a larger slab; the browser hands an
  // ArrayBuffer. Normalise to a view that starts at byte 0 of THIS file.
  const ab = buffer.buffer === undefined
    ? buffer
    : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const dv = new DataView(ab, 0, ab.byteLength);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'HBC6') {
    throw new Error(`hitcaps: expected HBC6, got "${magic}" — re-run tools/bake-hit-capsules.mjs`);
  }
  const fps = dv.getUint16(4, true);
  const variants = dv.getUint16(6, true);
  const clips = dv.getUint16(8, true);
  const caps = dv.getUint16(10, true);
  let p = 12;
  const table = { magic, fps, clips, caps, variants: [] };
  for (let v = 0; v < variants; v++) {
    const capCount = dv.getUint16(p, true);
    p += 2;
    const stat = new Float32Array(capCount * HIT_STATIC_FLOATS);
    for (let i = 0; i < stat.length; i++) {
      stat[i] = dv.getFloat32(p, true);
      p += 4;
    }
    const cs = [];
    for (let c = 0; c < clips; c++) {
      const ground = dv.getFloat32(p, true);
      p += 4;
      const count = dv.getUint16(p, true);
      p += 2;
      const oneShot = dv.getUint8(p) !== 0;
      p += 2; // oneShot + reserved
      const data = new Float32Array(count * capCount * HIT_CAPSULE_FLOATS);
      for (let i = 0; i < data.length; i++) {
        data[i] = dv.getFloat32(p, true);
        p += 4;
      }
      cs.push({ count, data, ground, oneShot });
    }
    table.variants.push({ caps: capCount, stat, clips: cs });
  }
  if (p !== ab.byteLength) {
    throw new Error(`hitcaps length mismatch: parsed ${p} of ${ab.byteLength}`);
  }
  return table;
}

/** Static (idle frame 0) capsules of one variant, as plain objects. The radius
 *  never animates — a bone transform is rigid — so it is stored once. */
export function staticCapsOf(table, variant) {
  const v = table?.variants?.[variant];
  if (!v) return null;
  const out = [];
  for (let i = 0; i < v.caps; i++) {
    const o = i * HIT_STATIC_FLOATS;
    out.push({
      ax: v.stat[o], ay: v.stat[o + 1], az: v.stat[o + 2],
      bx: v.stat[o + 3], by: v.stat[o + 4], bz: v.stat[o + 5],
      r: v.stat[o + 6],
    });
  }
  return out;
}

/**
 * Capsules of one variant merged with the gameplay fields (zone / mult / head)
 * from `ENEMY_HIT_CAPSULE_SPEC`. The spec's ORDER is the table's order, so the
 * geometry can stay rig-specific while damage stays identical for every body.
 */
export function hitCapsFor(table, variant) {
  const geo = staticCapsOf(table, variant);
  if (!geo) return null;
  return geo.map((c, i) => {
    const sp = ENEMY_HIT_CAPSULE_SPEC[i] ?? {};
    return {
      ...c,
      zone: sp.zone ?? 1,
      mult: sp.mult ?? 1,
      head: !!sp.head,
      id: sp.id ?? `cap${i}`,
    };
  });
}

/**
 * Length in seconds of one baked clip of one variant. `1` if the slot is
 * missing, so a corrupt table can never push Infinity into a phase.
 */
export function clipSecondsOf(table, variant, clip) {
  const cs = table?.variants?.[variant]?.clips?.[clip];
  return cs && cs.count > 0 ? cs.count / table.fps : 1;
}

/** Whether a pool clip is a one-shot (clamps on its last frame) — an authored
 *  property, baked next to the poses. */
export function isOneShot(table, variant, clip) {
  return !!table?.variants?.[variant]?.clips?.[clip]?.oneShot;
}

/** Measured ground speed of a pool clip in BIND units per second. Only walk
 *  clips are measured; everything else reports 0. */
export function groundSpeedOf(table, variant, clip) {
  const g = table?.variants?.[variant]?.clips?.[clip]?.ground;
  return Number.isFinite(g) ? g : 0;
}

/**
 * Sample one frame's capsule endpoints into `out` (caps * 6 floats, reusable).
 * `t` is seconds into the clip. Loops wrap; one-shots clamp to their last
 * frame, matching the GPU's clampWhenFinished behaviour.
 */
export function sampleHitCaps(table, variant, clip, t, out) {
  const v = table.variants[variant];
  const n = v ? v.caps : 0;
  const result = out ?? new Float32Array(n * HIT_CAPSULE_FLOATS);
  const cs = v?.clips[clip];
  if (!cs || cs.count === 0) {
    result.fill(0);
    return result;
  }
  let f = Math.floor(t * table.fps);
  if (!Number.isFinite(f)) f = 0;
  if (cs.oneShot) {
    if (f < 0) f = 0;
    else if (f >= cs.count) f = cs.count - 1;
  } else {
    f = ((f % cs.count) + cs.count) % cs.count;
  }
  const base = f * n * HIT_CAPSULE_FLOATS;
  result.set(cs.data.subarray(base, base + n * HIT_CAPSULE_FLOATS));
  return result;
}
