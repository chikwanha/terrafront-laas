/**
 * Live weapon-rig tuning, shared by every avatar and driven by the debug panel.
 *
 * The gun hangs off a bone through an anchor whose rest transform was measured
 * from the rig (see player.ts ATTACH_POS/ATTACH_QUAT). This module holds the
 * *offsets* a human drags on top of that measured pose, so "0" always means
 * "the pose the asset was calibrated to" — a reset restores the shipped look
 * instead of some arbitrary hand-local number.
 *
 * P157: one rig PER WEAPON TYPE. The panel got a weapon picker (SMG's dedicated
 * model does not share the MK14's barrel axis), so every type stores its own
 * offsets/scale/muzzle-nudge; `bone` stays a single shared choice (it is about
 * the hand, not the gun) through a module-level store all rigs delegate to.
 *
 * Offsets are expressed in the gun's own frame:
 *   position  model centimetres, +X = right of the barrel, +Y = up, +Z = back
 *   rotation  degrees, X = roll about the barrel, Y = pan, Z = tilt
 *
 * `version` is bumped on every change; each Avatar compares it with the version
 * it last applied for ITS OWN weapon type (rigFor(type).version), so a slider
 * drag on one gun does not wake the other three — and no subscriber list is
 * needed, nothing runs when idle.
 */
export type WeaponBone = 'right' | 'left' | 'chest';

export interface WeaponRig {
  /** Bone the anchor is parented to. Right hand is the calibrated default.
   *  Shared across types: reads/writes the module-level store. */
  bone: WeaponBone;
  /** Anchor offset from that bone's calibrated pose, centimetres. */
  px: number;
  py: number;
  pz: number;
  /** Extra anchor rotation, degrees, applied after the calibrated quaternion. */
  rx: number;
  ry: number;
  rz: number;
  /** Multiplies the per-slot weapon size (1 = the shipped look). */
  scale: number;
  /**
   * Muzzle-crown marker nudge, gun-frame centimetres (+Z = back toward the
   * shooter). The marker's shipped spot was measured from the GLB's barrel
   * axis, but a per-slot prop or a hand re-pose can still leave the flash a
   * hair off the bore — these sliders move the visual crown (and with it the
   * flash and tracer origin) without touching the gun mesh.
   */
  mtx: number;
  mty: number;
  mtz: number;
  version: number;
}

export const WEAPON_TYPES = ['carbine', 'rifle', 'smg', 'shotgun'] as const;
export type WeaponRigType = (typeof WEAPON_TYPES)[number];

export type RigOffsets = Omit<WeaponRig, 'bone' | 'version'>;

/**
 * P196: the calibrated defaults baked from the user's tuned export
 * (`terrafront_settings_20261129_175759.json`). Each gun has its own mount —
 * they no longer share one all-zero pose. These are the values a fresh client
 * (or a reset button) starts from, so the shipped build matches what was tuned
 * on the F1 panel without needing debug-settings.json or localStorage.
 */
export const WEAPON_RIG_DEFAULTS: Record<WeaponRigType, RigOffsets> = {
  carbine: { px: -14.95, py: 1.45, pz: -12.05, rx: 2, ry: 0, rz: 0, scale: 1, mtx: 0, mty: 0, mtz: 0 },
  rifle:   { px: -6.25,  py: 0.5,  pz: -9.15,   rx: 2, ry: 0, rz: 0, scale: 1, mtx: 0, mty: 0, mtz: 0 },
  smg:     { px: -31.35, py: 0.5,  pz: -14,     rx: 2, ry: 7, rz: 0, scale: 1.38, mtx: 0, mty: 0, mtz: 0 },
  shotgun: { px: -17.85, py: 0.5,  pz: -4.35,   rx: 2, ry: 0, rz: 0, scale: 1, mtx: 0, mty: 0, mtz: 0 },
};
/** Legacy alias for callers that want the carbine's calibration. */
export const WEAPON_RIG_DEFAULT = WEAPON_RIG_DEFAULTS.carbine;

/** The one shared mount-bone choice (panel: 挂载骨骼). */
const boneStore: { value: WeaponBone } = { value: 'right' };

const makeRig = (type: WeaponRigType): WeaponRig => ({
  ...WEAPON_RIG_DEFAULTS[type],
  version: 0,
  get bone() { return boneStore.value; },
  set bone(b: WeaponBone) { boneStore.value = b; },
} as WeaponRig);

export const weaponRigs: Record<WeaponRigType, WeaponRig> = {
  carbine: makeRig('carbine'),
  rifle: makeRig('rifle'),
  smg: makeRig('smg'),
  shotgun: makeRig('shotgun'),
};

/** The rig that drives THIS weapon type (carbine is the fallback for ''). */
export function rigFor(type: string | undefined | null): WeaponRig {
  if (type && type in weaponRigs) return weaponRigs[type as WeaponRigType];
  return weaponRigs.carbine;
}

/**
 * Nudge versions so Avatars re-apply on their next frame. With a type: only
 * that gun's holders wake. Without: every rig (a bone swap re-bases ALL guns).
 */
export function touchWeaponRig(type?: string): void {
  if (type && type in weaponRigs) {
    rigFor(type).version++;
    return;
  }
  for (const t of WEAPON_TYPES) weaponRigs[t].version++;
}

/** Back to that gun's calibrated hand pose + shipped size — one gun or all four. */
export function resetWeaponRig(type?: string): void {
  if (type && type in weaponRigs) Object.assign(rigFor(type), WEAPON_RIG_DEFAULTS[type as WeaponRigType]);
  else for (const t of WEAPON_TYPES) Object.assign(weaponRigs[t], WEAPON_RIG_DEFAULTS[t]);
  touchWeaponRig(type);
}
