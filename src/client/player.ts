/**
 * A soldier: a skinned model with a rifle attached to the right hand, plus a
 * capsule stand-in when the model cannot be fetched.
 *
 * MODEL: /models/soldier_v2/soldier.glb —— the ActionForge-processed Vanguard
 * soldier (Sketchfab source), 66 Mixamo joints named `mixamorig:<Bone>_<NN>`,
 * authored in centimetres (183 units tall). Materials arrive as
 * KHR_materials_pbrSpecularGlossiness, so scripts/prep_soldier_v2.mjs converts
 * them to metal/rough first —— without that step three.js renders it white.
 *
 * ANIMATION: /models/soldier_v2/anim.glb —— 19 in-place clips, authored in
 * METRES against a separate copy of the same skeleton. Two consequences handled
 * here (see prepareClips):
 *   - only `.quaternion` tracks are kept, so the two rigs' differing rest
 *     translations cannot leak in;
 *   - the hips translation track is kept (it carries the authored stance height
 *     and the death sink) and scaled *100 to model centimetres.
 *
 * WEAPON: one static GLB (`models/weapons/mk14.glb`, low-poly MK14 EBR) serves
 * every weapon slot, parented to `mixamorigRightHand_035` through an anchor
 * whose quaternion is measured from the rig (see ATTACH_QUAT): it puts the gun's
 * -Z muzzle on the model's +Z and its +Y on the model's +Y in the aim pose.
 * The asset is authored in metres with its pivot on the pistol grip
 * (scripts/prep_mk14.mjs rebases it and merges 55 parts into 9) inside a
 * centimetre rig, hence the 1/MODEL_SCALE holder.
 *
 * RIG COORDINATES (verified from the exported GLB):
 *   - model faces +Z (toe delta z = +8 cm) -> MODEL_YAW = PI puts it on the
 *     game's -Z forward;
 *   - feet at y ≈ 0 -> MODEL_GROUND_OFFSET = 0;
 *   - 183 units tall -> MODEL_SCALE 0.01 gives 1.83 m.
 */
import {
  AnimationClip,
  AnimationMixer,
  BoxGeometry,
  CapsuleGeometry,
  Color,
  Euler,
  Group,
  LoopOnce,
  LoopRepeat,
  LightsNode,
  Mesh,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  Matrix4,
  Object3D,
  Quaternion,
  SkinnedMesh,
  SphereGeometry,
  SpotLight,
  Texture,
  TextureLoader,
  SRGBColorSpace,
  Vector3,
  AddEquation,
  CustomBlending,
  FrontSide,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ConeGeometry,
  MeshBasicNodeMaterial,
  BackSide,
  VectorKeyframeTrack,
  type AnimationAction,
  type Camera,
  type KeyframeTrack,
  Material,
} from 'three/webgpu';
import { LensflareElement, LensflareMesh } from 'three/addons/objects/LensflareMesh.js';
import { acos, clamp, dot, exp, float, fract, mix, modelViewMatrix, normalize, positionLocal, positionView, positionWorld, pow, sin, smoothstep, tan, uniform, vec3, vec4 } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { xraySettings } from './occlusion.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PLAYER_SPEED, RESPAWN_SECONDS, spinePitchMaxRad } from '../shared/movement.js';
import {
  SWITCH_DRAW_DELAY,
  SWITCH_IN_SECONDS,
  SWITCH_OUT_SECONDS,
  SWITCH_PUT_AWAY_EARLY,
} from '../shared/weapons.js';
import { castSegment, muzzleOffset } from '../shared/combat.js';

import { MuzzleFx } from './muzzleFx.js';
import { SelfShadowNode } from './selfShadowNode.js';
import { lightsVersion, registeredLights, registerLight } from './lightRegistry.js';
import { torchAirDust } from './sky/atmosphere.js';
import { rigFor, WEAPON_TYPES, type WeaponBone } from './weaponRig.js';

const PALETTE = [
  0xf2b134, 0x5ad1ff, 0xff7a7a, 0x8ef0a3, 0xc79bff, 0xffd166, 0x4ecdc4, 0xff9ff3,
];

export function tintFor(id: number): Color {
  return new Color(PALETTE[id % PALETTE.length]);
}

/**
 * P269 dark-albedo fill — **retired in P273**, kept behind `?darkfill=` only.
 *
 * History: at 18.08h the soldier showed large jagged PURE-BLACK patches with a
 * bright rim. The visible cause was the GLB's near-black atlas cells backed by
 * a dusk HemisphereLight of only ~0.02. The fix was a flat, albedo-proportional
 * emissive floor, and it *worked* — but it lifts the dark end by the same
 * fraction across the whole body, and the AgX curve then squashes the result:
 * measured on one frozen 18.08h session inside the character's screen bbox,
 * 0 -> 0.016 moved black px 303 -> 15 but also
 *     luminance sd 33.3 -> 23.7 (-29%, contrast) and
 *     saturation   0.325 -> 0.275 (-15%).
 * That is exactly what the user reported as "the character went grey" — and
 * dropping 0.02 -> 0.016 only shrank the effect, it did not remove it.
 *
 * What actually retired it: P268 (PCSS self-hit guard) and P272 (NaN in the
 * grade). With those in place, `fill = 0` at 12 / 16 / 18.08h leaves the armour
 * with its camo, its shadow and its colour, and the residual "black" pixels are
 * dark camo cloth (~0.2% of the body, no ragged shape), not holes. So the fill
 * costs 29% of the character's contrast to fix a problem that no longer exists.
 *
 * Default 0. `?darkfill=0.016` restores the old behaviour for A/B. Note the
 * early-out: with fill 0 this must NOT touch `emissive`, or a GLB material that
 * ships its own emissive would have it wiped.
 */
const AVATAR_DARK_FILL = (() => {
  const v = new URLSearchParams(location.search).get('darkfill');
  return v === null ? 0 : Math.max(0, Number(v) || 0);
})();

function applyDarkFill(c: MeshStandardNodeMaterial): void {
  if (AVATAR_DARK_FILL <= 0) return;
  c.emissive.copy(c.color).multiplyScalar(AVATAR_DARK_FILL);
}

const MODEL_URL = '/models/soldier_v2/soldier.glb';
const ANIM_URL = '/models/soldier_v2/anim.glb';
/** Optional backpedal clip (scripts/prep_back.mjs); absent = twist-only. */
const ANIM_BACK_URL = '/models/soldier_v2/anim_back.glb';
/** Optional side-step clips (scripts/prep_strafe.mjs); absent = twist-only. */
const ANIM_STRAFE_URL = '/models/soldier_v2/anim_strafe.glb';
/** P416: `anim_walk.glb`（`Walk Forward_fit` / 更早的 `Walk With Rifle_fit`）不再加载。
 *  普通走与战术走共用 `anim.glb` 里的 `rifle aiming walking_fit`，多拉一份 88 KB 的
 *  替代走路动画没有意义。文件留在磁盘上（git 跟踪），换回来只需恢复这一个 loadAsync
 *  和 CLIPS.walk 的名字。 */
/**
 * Animated weapon swap (P171). One single-clip GLB re-exported from ActionForge,
 * already retargeted onto this rig, in place, animation only: "Rifle Pull Out" —
 * the rifle comes up from the hip. It is CYCLIC (2.03 s; the last key wraps back
 * to the low pose), so it is trimmed at the end of its travel before use.
 *
 * P177 (2026-11-29, user call): the put-away is this same clip played BACKWARDS
 * instead of the authored "Rifle Put Away" take. One gesture mirrored in time
 * means the out phase ends on exactly the pose the in phase starts from — the
 * boundary no longer hides a ~10 cm hand jump behind the empty-handed beat — and
 * there is only one swap animation to keep in sync with the rig.
 */
const ANIM_SWITCH_IN_URL = '/models/soldier_v2/anim_switch_in.glb';
/**
 * Playback rate that makes a clip's planted foot travel at `speed`, i.e. that
 * keeps the ground and the animation in agreement (P120).
 *
 * Every locomotion clip declares the ground speed its own stride is authored at,
 * and every branch that plays one goes through here. Raise PLAYER_SPEED or
 * SPRINT_MULT in shared/movement.js and the animation retimes itself instead of
 * skating — there is no per-clip hand tuning left to forget.
 *
 * `min`/`max` only guard the ends of the ramp. Below `min` the cycle stops
 * reading as a step (the body is still accelerating out of idle); above `max`
 * the cadence stops reading as human, which is where a walk-authority clip
 * under a sprint has to give up and slide (see RUN_TIME_MAX).
 */
const strideRate = (speed: number, stride: number, min: number, max: number) =>
  Math.min(max, Math.max(min, speed / stride));

/** 普通行走没有自己的 stride 常数了（P416）。
 *
 *  用户叫停了 `Walk Forward_fit`（ActionForge 从 Mixamo FBX 转的那条），普通行走改回
 *  举枪走的 `rifle aiming walking_fit`（1.367 s，实测 1.00 m/s），于是普通走与战术走是
 *  **同一个 clip、同一个 action**：步幅一律走 `AIM_WALK_STRIDE`，两档之间根本没有
 *  clip 切换 —— 之前 walk <-> aimWalk 的姿态差（垂手放枪 vs 举枪贴腮）与 seek 残差
 *  一起消失，那正是"过渡跳变"的根源。`anim_walk.glb` 留在磁盘上作为备份资产，不再加载。
 */
/**
 * Below this speed (m/s) the walk is replaced by the stand. It used to be a
 * fraction of PLAYER_SPEED (0.3 -> 0.6 m/s), which is where the complaint
 * "the character drifts at low stick input without any walk animation" came
 * from: a gamepad's smallest usable push is the 0.16 deadzone, i.e. 0.48 m/s
 * once PLAYER_SPEED is 3, and anything under 0.6 m/s was therefore sliding along
 * in the idle pose. The walk now owns everything above a hair of real speed.
 *
 * P122b raised 0.1 -> 0.25: the coast tail below the gate is where the walk
 * clip crawls at its floor timeScale, which is exactly the slow-motion look the
 * stop had. 0.25 keeps a 0.07 m/s margin under the 0.32 m/s deadzone floor so
 * the smallest push still walks, while cutting the crawl to ~0.1 s.
 */
const IDLE_SPEED = 0.25;
/** Walk playback clamps. The floor is the idle gate over the stride (0.25 /
 *  1.00 = 0.25), so even a barely-pushed stick walks at the ground speed it is
 *  asking for instead of skating; anything lower only bites at the very bottom
 *  of the band.
 *
 *  The ceiling has to reach the TOP of the walk band, which is the sprint
 *  handover (RUN_HANDOVER 1.5 -> 2.7 m/s / 1.00 = 2.7) rather than the stick's
 *  own top speed — the slope curve can push a walker past PLAYER_SPEED.
 *  Clamping lower would make that stretch a skate, the exact failure the whole
 *  strideRate scheme exists to prevent. 2.9 leaves headroom. */
const WALK_TIME_MIN = 0.25;
const WALK_TIME_MAX = 2.9;
/** Ground speed `rifle aiming walking_fit`'s stride implies (m/s). Measured on
 *  both ankles, 1 cm contact band, 720 samples per cycle: 0.99 (L) / 1.00 (R),
 *  toes 1.01-1.02 — the cleanest table in the rig.
 *
 *  P416: this is now THE walk stride, not just the tactical one. Plain
 *  locomotion plays the same clip (see the note where `WALK_STRIDE` used to be),
 *  so walk, tactical walk and the moving-fire legs all share one number, one
 *  rate formula and one phase. PLAYER_SPEED dropped to 1.8 in the same change —
 *  the clip is authored at 1.00, and 1.8 plays it at 1.8x, a brisk 2.6 steps/s
 *  without skating. Moving fire still borrows these legs outright. */
const AIM_WALK_STRIDE = 1.0;
/** Ground speed `sprint forward_fit`'s stride implies at timeScale 1 (m/s):
 *  a 0.50 s cycle, measured by scripts/verify_run_stride.mjs as the median
 *  backwards travel of the foot over its *contact* frames (a sprint has flight
 *  phases, so "the lower toe" also samples the swinging leg and reads ~4% low).
 *  The game sprints at PLAYER_SPEED * SPRINT_MULT = 5.4 m/s, so the clip has to
 *  play at ~0.76. The old hand-tuned ramp capped it at 1.15, which dragged the
 *  planted foot backwards at 3.7 m/s under a 4.4 m/s body — the sprint read as
 *  a treadmill. Playback is derived from the measured stride instead. */
const RUN_STRIDE = 7.08;
/** Sprint playback clamps. Below 0.55 the cycle stops reading as a run while
 *  the body accelerates through the walk->run handover; 1.6 is above anything
 *  the current movement code can ask for (5.4 / 7.08 = 0.76). */
const RUN_TIME_MIN = 0.55;
const RUN_TIME_MAX = 1.6;
/** `anim_reloadwalk.glb` (scripts/prep_reload_walk.mjs, the walk_Reload.fbx
 *  retarget) is gone for good: an entire 4.1 s walk cycle carrying one mag swap
 *  read as a fast-forwarded shuffle, and it was replaced by the layered reload
 *  (P114). The baked GLB was deleted on 2026-11-28; the prep script still
 *  regenerates it from `E:\Downloads\walk_Reload.fbx` if it is ever wanted. */
/** `anim_idle.glb`（scripts/prep_idle.mjs 的 Mixamo 重定向 idle）同样只剩脚本：
 *  待机用 anim.glb 自带的 `Rifle Idle_fit`，烘焙产物已于 2026-11-28 删除。 */
/** Authored in centimetres (183.2 units tall) -> 0.01 gives 1.83 m. */
const MODEL_SCALE = 0.01;
/** Metres -> model units, for the weapon GLBs and the hips track. */
const M_TO_UNITS = 1 / MODEL_SCALE;
/**
 * P410: the players' x-ray silhouette — a cyan ghost (enemies run warm red in
 * enemyFleet), the two colours reading instantly as "friendly / hostile".
 */
const AVATAR_XRAY_COLOR = '#4fd1ff';
const AVATAR_XRAY_SHELL_ALPHA = 0.9;
/** The rig faces +Z; forwardOf() points -Z, so turn it 180°. */
const MODEL_YAW = Math.PI;
/** Feet already sit at y ≈ 0 in the exported rig. */
const MODEL_GROUND_OFFSET = 0;
/** Team colour is applied as a mild wash over the base-colour texture. */
const TINT_MIX = 0.62;
const FADE = 0.16;
/**
 * Idle <-> tactical stance. Kept as its own knob because the trigger gate in
 * TerrafrontGame measures exactly this: `raiseT` reaches 1 the instant the
 * body should be shouldered, and the rifle must not look like it is still on
 * the sling when the first round leaves. Drive both from one number
 * (`setStandAimFade`) so the gate can never outrun the animation.
 */
let standAimFade = 0.1;
export function setStandAimFade(seconds: number): void {
  standAimFade = Math.max(0.02, Math.min(0.4, seconds));
}
/**
 * P238: in/out of the weapon-down carry. Slower than a gait change on purpose —
 * the arms travel from the carry to the thigh and back, and at 0.16 s that arc
 * reads as a snap. The state itself is already debounced by the probe's
 * hysteresis (1.0 / 1.3 m), so this cannot flicker against a wall.
 */
const LOW_CARRY_FADE = 0.26;
/**
 * P239: inside the stowed carry the idle/walk choice needs its own margin.
 * Squeezing along cover holds the (already smoothed) speed right around
 * `IDLE_SPEED`, and the bare comparison then alternates idle legs and walk legs
 * every few frames — each flip restarts the 0.26 s cross-fade, which reads as
 * the body shivering. Enter the walk clearly above the threshold, drop back to
 * the stand only clearly below it, and hold in between.
 */
const LOW_CARRY_WALK_ENTER = 1.3;
const LOW_CARRY_IDLE_EXIT = 0.7;
const FIRE_FADE = 0.05;
/**
 * P433: the aim<->fire boundary is 3 mm (clips share the stance pose), but the
 * idle<->fire boundary carries a ~21 cm hand gap. A 50 ms cross-fade there
 * reads as a one-frame snap — the reported "hands twitch once after firing".
 * The raise stays quick (it happens ON the shot), the put-down is slower and
 * reads as lowering the rifle. Both flow through the single `fade` that drives
 * fadeIn(next) AND fadeOut(active), so out/in durations stay equal — which the
 * PropertyMixer needs: whenever the writers' total weight dips below 1 it
 * pulls the bone toward the saved bind pose.
 */
const FIRE_IDLE_IN = 0.15;
const FIRE_IDLE_OUT = 0.25;
/**
 * P415/P433: the moving-fire torso layer (fireUpper) and the base swap
 * (aimWalk <-> aimWalkLegs) run on the SAME frame, so their fade durations
 * must match exactly — an outgoing arms track that dies before the incoming
 * layer fills in drops the total weight below 1 and yanks the hands to the
 * bind pose for a few frames (measured 15-20 cm/frame at the window close).
 */
const MOVE_FIRE_FADE_IN = 0.12;
const MOVE_FIRE_FADE_OUT = 0.24;
/** Right-hand bone, e.g. `mixamorigRightHand_035` (digits share the prefix). */
const HAND_BONE = /^mixamorigRightHand_\d+$/;
/** Optional alternative hosts for the anchor (debug panel bone picker). */
const LEFT_HAND_BONE = /^mixamorigLeftHand_\d+$/;
const CHEST_BONE = /^mixamorigSpine2_\d+$/;
/** Top of the pitch chain. Rotating the head's own joint (rather than the neck)
 *  keeps the neck skin from folding when the aim is steep. */
const HEAD_BONE = /^mixamorigHead_\d+$/;
/**
 * Aim pitch (P134). The camera allows ~±65°, but a human spine tops out well
 * before that: clamp the torso to ±35°, split it down the chain, and let the
 * gun/hand inherit it instead of rotating `weaponAnchor` separately (which
 * would detach the muzzle from the hands).
 *
 * P337: the 35° is now the live `spinePitchMaxRad()` in shared/movement.js
 * (F1 row `aim.spineMax`), because the trigger gate reads the same number —
 * two copies would drift apart the moment either one moved.
 */
const AIM_PITCH_SMOOTH = 8;
/** Shares must sum to 1: spine 4.9°, spine1 10.9°, spine2 13°, head 6.3° at
 *  the 35° limit. Pelvis gets 0 — tipping it drags the planted feet. */
const PITCH_SHARE: [number, number, number, number] = [0.14, 0.31, 0.37, 0.18];
/** The twist chain: pelvis carries the legs, the three spine bones unwind it
 *  (CHEST_BONE is the top one, also the weapon anchor's optional host). */
const HIPS_BONE = /^mixamorigHips_\d+$/;
const SPINE_BONE = /^mixamorigSpine_\d+$/;
const SPINE1_BONE = /^mixamorigSpine1_\d+$/;
const UPLEG_L_BONE = /^mixamorigLeftUpLeg_\d+$/;
const UPLEG_R_BONE = /^mixamorigRightUpLeg_\d+$/;
const HIPS_POSITION = /^mixamorigHips_\d+\.position$/;
/** P204: the ankles, sampled for the stride-gait signature (see strideTables). */
const FOOT_L_BONE = /^mixamorigLeftFoot_\d+$/;
const FOOT_R_BONE = /^mixamorigRightFoot_\d+$/;
/**
 * P204: stride-gait signature resolution. Each stride clip is sampled at this
 * many loop positions, recording both ankle positions in the skeleton root's
 * local space; swapping stride clips then seeks the incoming clip to the
 * sample that best matches the outgoing pose instead of `reset()`ing to time 0
 * (which snapped the feet mid-stride twice per single-shot click). 72 samples
 * ≈ 5° of loop — far under a footstep (~1.7 m of travel) and cheap to search
 * (72×6 floats).
 */
const STRIDE_TABLE_STEPS = 72;
/**
 * How much of the leg-vs-aim offset the pelvis takes, the rest going to the
 * thighs. Full pelvis (1) keeps the hip crease clean but swings the chest — and
 * the gun — 7 cm sideways at a 90° strafe; thighs-only (0) pins the aim but
 * crushes the hip crease. Half/half: 45° at each joint, 3.6 cm of chest drift
 * (0.6° at the 3.3 m ADS boom) — see scripts/verify_leg_twist.mjs.
 */
const PELVIS_SHARE = 0.5;
/** Pelvis-vs-aim separation. A real waist tops out near 45°; past ~110° the
 *  twist reads as a broken back, so the legs are allowed to drift from the
 *  travel direction rather than the torso from the crosshair. */
const MAX_TWIST = (110 * Math.PI) / 180;
/**
 * Past this foot-vs-aim angle the backpedal clip replaces the twist: a 180°
 * turn cannot be faked by rotating bones without looking like a broken back,
 * and a real stride backwards is what the source clip is for.
 *
 * Lowered from 150° to 100° (P113): between the two gates the clip was still a
 * forward walk being dragged backwards, with the twist pinned at its 110° stop,
 * so the feet tracked 10-40° off the travel direction — 135° (S+A) is the worst
 * case and the one the report was about. From 100° on the backpedal stride is
 * rotated to the travel direction by the twist instead (see setPose), which is
 * the same mechanism a 90° strafe already uses, just with the clip reversed.
 */
const BACK_ARC = (100 * Math.PI) / 180;
/** Ground speed the backpedal clip's stride implies (m/s): the planted foot
 *  travels backwards at this rate in the exported clip, so the body has to move
 *  at the same rate for the feet not to skate. Measured by
 *  scripts/verify_backwalk.mjs; playback is rescaled from it. */
const BACK_STRIDE = 1.11;
const BACK_TIME_MAX = 1.9;
/**
 * Side-step band. A 90° strafe is the one case the pelvis twist cannot fake:
 * rotating a FORWARD stride by 90° swings the legs across the body, so the feet
 * point at the aim and tread sideways. Past this angle (and below BACK_ARC) the
 * dedicated Strafe clips take over — they tread where they face, and the twist
 * only has to correct the diagonal remainder, exactly like the backpedal.
 *
 * 55° leaves the forward walk in charge of everything up to a half-side step,
 * where a turned forward stride still reads fine. The 12° of hysteresis are the
 * same idea as BACK_ARC's.
 */
const STRAFE_ARC = (55 * Math.PI) / 180;
/** Rig-frame heading of the two clips (+90° = the character's left, which is
 *  the same sign `moveRel` uses). */
const STRAFE_YAW = Math.PI / 2;
/** Ground speed each clip's stride implies (m/s), measured by
 *  scripts/verify_strafe.mjs. They differ because the two source takes do. */
const STRAFE_STRIDE_L = 1.39;
const STRAFE_STRIDE_R = 0.76;
const STRAFE_TIME_MAX = 1.9;
/** Above this fraction of PLAYER_SPEED the walking reload replaces the stand. */
const RELOAD_MOVE_RATIO = 0.03;
/**
 * Walk -> sprint clip handover, as a multiple of PLAYER_SPEED.
 *
 * This used to be 1.05, i.e. "anything above a walk". That only worked while
 * the walk clip sat well under the body speed (1.13 m/s clip under a 1.8 m/s
 * body): the slope curve multiplies the top speed by up to
 * `SLOPE_DOWN_FACTOR`, so a downhill walker reached ratio ~1.4 and played the
 * sprint clip — the old sprint stride then clamped at its 0.55 floor and
 * skated. Then, while the walk clip was authored AT the body speed (P414/P415),
 * 1.05 sat inside the everyday band (flat = 1.0, any grade = up to 1.4) and the
 * clip flipped walk <-> sprint every few frames, so it went to 1.35.
 *
 * P416: the walk clip is 1.00 m/s under a 1.8 m/s body again, and the sprint is
 * PLAYER_SPEED * 3.0. 1.5 keeps the whole slope-gained walk band on the walk
 * clip (ratio tops out at 1.4, rate 2.52 < WALK_TIME_MAX 2.9) and hands over
 * halfway to the sprint, where the sprint clip's own 7.08 m/s stride is right.
 */
const RUN_HANDOVER = 1.5;
/** Cross-fade for the upper-body reload layer, in seconds. Short: it sits on
 *  top of a running walk, so any longer reads as the arms lagging the body. */
const UPPER_FADE = 0.12;
/**
 * P175: how long the *last* frame of a weapon swap takes to hand the arms back
 * to the normal action. The swap clip ends clamped on its final pose while the
 * base was still the legs-only stand, so dropping the overlay at UPPER_FADE
 * (0.12 s) read as the rifle snapping out of the hands. This is a one-off
 * settle, so it may be slower than an ordinary layer fade.
 */
const SWITCH_END_FADE = 0.32;
/**
 * Tracks the lower layer owns while reloading on the move: the pelvis and both
 * whole legs. The upper layer is the standing reload clip minus these, so the
 * two never write the same bone and no weight juggling is needed.
 */
const LEG_TRACK = /^mixamorig(Hips|LeftUpLeg|RightUpLeg|LeftLeg|RightLeg|LeftFoot|RightFoot|LeftToeBase|RightToeBase)_\d+\./;
const UP = new Vector3(0, 1, 0);
const RIGHT = new Vector3(1, 0, 0);
const SHOOT_HOLD = 0.32;
/** Above this fraction of PLAYER_SPEED the moving-fire clip takes over. */
const MOVE_FIRE_RATIO = 0.03;
/**
 * A corpse stays until the server's respawn tick. The death clip is 3.43 s and
 * its fall settles by ~2.4 s (hips 0.99 -> 0.24 model units); LoopOnce +
 * `clampWhenFinished` holds the lying pose for the rest of the window, so a
 * 10 s respawn simply means a corpse that lies there until the body comes back.
 * (P140: the server used to respawn in 2.5 TICKS, so the clip was cut at ~0.1 s
 * and nobody ever saw the fall.)
 */
const DEATH_HOLD = RESPAWN_SECONDS;

/** Wrap an angle into (-π, π]. */
function wrapPi(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Hand-local weapon pose, measured from the rig in the aim pose:
 *   Q_attach = Q_hand(aim)⁻¹ · Ry(π)
 * which maps the gun's -Z (muzzle) onto the model's +Z, +Y onto +Y and +X onto
 * -X. Hard-coding it keeps the barrel straight down-range whatever the hand's
 * rest roll happens to be (the Sketchfab export does not share REWARD's).
 */
const ATTACH_QUAT: [number, number, number, number] = [-0.5176, -0.4429, -0.5333, -0.5015];
/** ...and the grip sits this far from the hand bone origin (model units). */
const ATTACH_POS: [number, number, number] = [4.22, -1.28, 10.27];
/**
 * Calibrated pose above is the base; `weaponRig` (debug panel) adds its own
 * offsets on top and can also reparent the anchor to another bone. Because the
 * base is re-derived per bone (see measurePose), switching bones keeps the gun
 * where the hand would hold it instead of jumping into the floor.
 */
/** One visual per slot: MK14 (rifle/shotgun), MP5 (smg), M4A1 (carbine). */
const WEAPON_SIZE: Record<string, number> = { carbine: 1, rifle: 1, smg: 0.92, shotgun: 1.02 };
/**
 * Muzzle crown in the gun's own metre frame, measured off the GLB accessors
 * (P130/P144/P150n/P183/P191): the bore-axis y and the muzzle-tip z ahead of the
 * grip pivot. Per slot since P150n — SMG has its own sub_machine_gun.glb
 * (bore 0.099 m, muzzle 0.218 m), CARBINE the CS2 M4A1 since P183 (0.1194 /
 * 0.7001), and SHOTGUN the Kel-Tec KS7 since P191 (0.0419 / 0.3321, measured
 * on the skinned world vertices — see scripts/prep_ks7.mjs). Only the RIFLE
 * slot still rides the MK14 EBR (0.0935 / 0.834). A child Object3D sits here
 * inside the weapon holder, so the spark and the tracer's first pixel follow
 * every pose the animation and the weapon sliders produce.
 */
const MUZZLE_TIPS: Record<string, [number, number, number]> = {
  carbine: [0, 0.1194, -0.7001], // measured off m4a1.glb (scripts/prep_m4a1.mjs)
  rifle: [0, 0.0935, -0.834],
  shotgun: [0, 0.0419, -0.3321], // measured off ks7.glb (scripts/prep_ks7.mjs)
  smg: [0, 0.099, -0.218], // measured off smg.glb (scripts/prep_smg.mjs)
};

/** Clip names as exported by ActionForge (the `_fit` suffix is theirs). */
const CLIPS = {
  /** 角色自带的持枪待机（与 aim/walk 同一套 ActionForge 动画，站姿一致）。 */
  idle: 'Rifle Idle_fit',
  aim: 'rifle aiming idle_fit',
  /**
   * 战术姿态（举枪）的走。P416 起它也是普通行走的 clip：用户在看过
   * `Walk Forward_fit` 的效果后要求退回这条动画，而普通走与战术走共用同一个 clip
   * 之后，两档之间不再有任何 clip 切换，也就没有过渡跳变（见文件顶部 WALK_STRIDE 处的
   * 注释）。`anim_walk.glb` 留在磁盘上作备份，不再加载。
   */
  aimWalk: 'rifle aiming walking_fit',
  /** 普通行走：与 aimWalk 同一条 clip（P416），walk/aimWalk 解析到同一个 action。 */
  walk: 'rifle aiming walking_fit',
  run: 'sprint forward_fit',
  /** Short recoil-only kick (0.27 s), used while standing still. */
  fire: 'firing rifle_fit',
  /** Full-body fire cycle with footwork (1 s), used while moving. */
  fireMove: 'Firing Rifle_fit',
  reload: 'reloading_fit',
  death: 'death from the front_fit',
  /** Retargeted Mixamo backpedal (scripts/prep_back.mjs). Only used when the
   *  body is pinned to the crosshair while the feet travel backwards. */
  back: 'Backwalk_fit',
  /** Retargeted Mixamo side-steps (scripts/prep_strafe.mjs). Same deal at ±90°:
   *  the clip does the treading, the twist only fixes the diagonal. */
  strafeL: 'StrafeLeft_fit',
  strafeR: 'StrafeRight_fit',
  /** Animated swap (P171): lower the old gun / raise the new one. */
  switchOut: 'Rifle Put Away_fit',
  switchIn: 'Rifle Pull Out_fit',
} as const;

/**
 * Where the draw clip's travel ends, in seconds (P171). Measured on the rig:
 * the take runs 2.03 s and keeps easing into the raised pose right to its last
 * key — the hand has all but settled by 1.95 s (under 4 cm of travel in the
 * final 150 ms). Cutting there gives the phase an exact length; the pose is
 * already the "gun up" one that aiming starts from.
 *
 * P177: the put-away is the SAME trimmed clip reversed, so it needs no end of
 * its own — its first frame is this pose and its last is frame 0 of the draw.
 *
 * P172/P173: the shared phase windows are this tail scaled by
 * `SWITCH_TIME_SCALE`, so the gesture runs at 2x the authored speed.
 * Retime the clip and the shared tail constant together.
 */
const SWITCH_IN_CLIP_END = 1.95;

const WHITE = new Color(0xffffff);

/**
 * three 0.184's NodeMaterial.copy() copies every node slot from the source.
 * A GLTF MeshStandardMaterial has none of them, so the slots become `undefined`
 * instead of the constructor's `null` and setup() crashes on fragmentNode /
 * mrtNode / colorNode. Restore only the slots the source could not provide.
 */
function sanitizeNodeCopy(c: MeshStandardNodeMaterial): void {
  const slots = [
    'envNode', 'aoNode', 'colorNode', 'normalNode', 'opacityNode',
    'backdropNode', 'backdropAlphaNode', 'alphaTestNode', 'maskNode',
    'maskShadowNode', 'positionNode', 'geometryNode', 'depthNode',
    'receivedShadowPositionNode', 'castShadowPositionNode',
    'receivedShadowNode', 'castShadowNode', 'outputNode', 'mrtNode',
    'fragmentNode', 'vertexNode', 'contextNode',
  ] as const;
  const any = c as unknown as Record<string, unknown>;
  for (const k of slots) if (any[k] === undefined) any[k] = null;
}

/**
 * three 0.184's `Material.copy()` only carries blend/depth/stencil state — it
 * does NOT copy a single texture slot or any PBR scalar. The upstream comment
 * claiming otherwise ("NodeMaterial.copy walks every prototype setter") is
 * wrong for this three version, and the result was every avatar and every
 * weapon rendering as flat untextured plastic: `src.map` was a 1024² atlas,
 * `clone.map` came out null.
 *
 * `MeshStandardMaterial.copy()` / `MeshPhysicalMaterial.copy()` DO carry them,
 * so run the source's own copy implementation against the node-material
 * instance first. The `target.copy()` that follows then adds the node slots
 * (which `Material.copy` cannot touch) without clearing anything.
 */
function copyMaterialSlots(target: MeshStandardNodeMaterial, src: Material): void {
  const proto = Object.getPrototypeOf(src) as { copy?: (s: Material) => void } | null;
  if (proto?.copy && proto.copy !== Material.prototype.copy) proto.copy.call(target, src);
  target.copy(src as unknown as MeshStandardNodeMaterial);
}

/** Shared template; every avatar clones it (geometry and textures stay shared). */
let template: { scene: Object3D; clips: AnimationClip[] } | null = null;
let templateFailed = false;
let loading: Promise<void> | null = null;

/**
 * Load the glTF once. Safe to call before any Avatar exists; failure is survivable.
 *
 * The animation GLB is authored against its own copy of the skeleton (in
 * metres), so its tracks are reduced to what transfers cleanly: rotations for
 * every bone, plus the hips translation rescaled to the model's units.
 */
export function preloadAvatarModel(): Promise<void> {
  // The gun is a separate 1 MB GLB. Fetch it alongside the soldier (3.4 MB) so
  // the first built avatar already has the real rifle instead of flashing the
  // procedural placeholder for a few hundred ms. Idempotent: later calls are a
  // no-op once the template is in.
  // P277: fetch EVERY slot's GLB, not just the default. Only the default used
  // to be preloaded, so the first switch to a slot that had never been fetched
  // (`smg` in practice — 143 KB, so the wrong model only flashed for a frame or
  // two) built the procedural block-gun and swapped it for the real GLB once the
  // load finished. Idempotent: `preloadWeapon` is a no-op once the URL is cached.
  for (const type of WEAPON_TYPES) void preloadWeapon(type);
  if (template || templateFailed) return Promise.resolve();
  if (loading) return loading;
  loading = Promise.all([
    new GLTFLoader().loadAsync(MODEL_URL),
    new GLTFLoader().loadAsync(ANIM_URL),
    // Optional: without it `pick('Backwalk_fit')` misses and animate() keeps
    // using the walk clip plus the pelvis twist (pre-P111 behaviour).
    new GLTFLoader().loadAsync(ANIM_BACK_URL).catch(() => null),
    // Same for the side-steps: missing file = a 90° strafe falls back to the
    // turned forward walk.
    new GLTFLoader().loadAsync(ANIM_STRAFE_URL).catch(() => null),
    // And the plain walk: missing file = the aiming walk doubles as locomotion
    // (which is what it did before, so the fallback is the old behaviour).
    // P416: not requested any more — the aiming walk IS the plain walk now.
    // Animated weapon swap (P171/P177); absent = the old instant mesh swap.
    new GLTFLoader().loadAsync(ANIM_SWITCH_IN_URL).catch(() => null),
  ])
    .then(([model, anim, back, strafe, switchIn]) => {
      const clips = prepareClips(anim.animations);
      if (!clips.length) console.warn('[avatar] anim.glb 没有可用 clip');
      if (back) clips.push(...prepareClips(back.animations));
      else console.warn('[avatar] anim_back.glb 缺失，倒退仍用扭转方案');
      if (strafe) clips.push(...prepareClips(strafe.animations));
      else console.warn('[avatar] anim_strafe.glb 缺失，侧移仍用扭转方案');
      // P171/P177: trimmed at the end of its travel (the source is cyclic), then
      // mirrored in time to become the put-away. Both phases are the same length,
      // so the shared timings below are a single number.
      if (switchIn) {
        const drawn = prepareClips(switchIn.animations).map((c) => trimClip(c, SWITCH_IN_CLIP_END));
        clips.push(...drawn);
        clips.push(...drawn.map((c) => reverseClip(c, CLIPS.switchOut)));
      } else {
        console.warn('[avatar] 换枪动画缺失，切换回退为瞬间换枪');
      }
      template = { scene: model.scene, clips };
    })
    .catch((err) => {
      templateFailed = true;
      console.warn('[avatar] soldier_v2 加载失败，回退到胶囊占位：', err);
    });
  return loading;
}

function prepareClips(clips: AnimationClip[]): AnimationClip[] {
  return clips.map((clip) => {
    const tracks: KeyframeTrack[] = [];
    for (const track of clip.tracks) {
      if (!track.name.endsWith('.quaternion')) continue;
      tracks.push(track);
    }
    const hips = clip.tracks.find((t) => HIPS_POSITION.test(t.name));
    if (hips) {
      // The clip is in metres while the model is in centimetres: scale, but
      // keep the authored height (that is what keeps the feet planted and lets
      // the death clips sink to the ground).
      const values = Float32Array.from(hips.values, (v) => v * M_TO_UNITS);
      tracks.push(new VectorKeyframeTrack(hips.name, Array.from(hips.times), Array.from(values)));
    }
    return new AnimationClip(clip.name, clip.duration, tracks);
  });
}

/**
 * Cut a clip at `end` seconds (P171). Used to give the draw phase an exact
 * length: the take keeps easing into the raised pose through its last key, and
 * `LoopOnce` + `clampWhenFinished` holds whatever frame the clip ends on. The
 * reversed copy inherits the same cut, so the two phases stay exact mirrors.
 */
function trimClip(clip: AnimationClip, end: number): AnimationClip {
  const tracks = clip.tracks.map((track) => {
    const keys = track.times.length;
    const stride = keys ? track.values.length / keys : 1;
    let n = keys;
    while (n > 0 && track.times[n - 1] > end) n--;
    // Array.from, not subarray: prepareClips() hands back both typed arrays (the
    // authored quaternion tracks) and plain ones (its rebuilt hips track).
    const times = Array.from(track.times).slice(0, n);
    const values = Array.from(track.values).slice(0, n * stride);
    // Same concrete class as the source (Quaternion/Vector/Number track).
    const Ctor = track.constructor as new (name: string, times: number[], values: number[]) => KeyframeTrack;
    return new Ctor(track.name, times, values);
  }).filter((t) => t.times.length > 0);
  return new AnimationClip(clip.name, end, tracks);
}

/**
 * The same clip played backwards (P177): key order flipped and times mirrored
 * around the duration, so pose(t) == source(duration - t). Used to build the
 * put-away out of the draw — the two phases then meet on the *identical* pose
 * at the swap boundary, and the whole gesture is one animation mirrored.
 *
 * Keys are only reordered, never edited, so quaternion slerp sees exactly the
 * same neighbour pairs as the forward clip (no sign flips needed). Indexing
 * instead of subarray for the same reason trimClip uses Array.from.
 */
function reverseClip(clip: AnimationClip, name: string): AnimationClip {
  const dur = clip.duration;
  const tracks = clip.tracks.map((track) => {
    const keys = track.times.length;
    const stride = keys ? track.values.length / keys : 1;
    const times: number[] = new Array(keys);
    const values: number[] = new Array(keys * stride);
    for (let i = 0; i < keys; i++) {
      const j = keys - 1 - i;
      times[i] = dur - track.times[j];
      for (let c = 0; c < stride; c++) values[i * stride + c] = track.values[j * stride + c];
    }
    const Ctor = track.constructor as new (name: string, times: number[], values: number[]) => KeyframeTrack;
    return new Ctor(track.name, times, values);
  }).filter((t) => t.times.length > 0);
  return new AnimationClip(name, dur, tracks);
}

// No fake contact-shadow disc: the skinned body casts a real CSM shadow onto
// the terrain now that receiveShadow is on for the body itself, so a painted
// blob under the feet would only double-darken the ground.

const gunMat = new MeshStandardNodeMaterial({ color: 0x2b2f36, roughness: 0.55, metalness: 0.35 });

/** Procedural rifle (fallback when the weapon GLB is missing). Points -Z. */
const gunGeo = (() => {
  const parts: BoxGeometry[] = [];
  const part = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0) => {
    const g = new BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx);
    g.translate(x, y, z);
    parts.push(g);
  };
  part(0.06, 0.13, 0.22, 0, -0.01, 0.14);
  part(0.07, 0.10, 0.34, 0, 0.02, -0.05);
  part(0.028, 0.028, 0.34, 0, 0.03, -0.38);
  part(0.045, 0.16, 0.09, 0, -0.10, -0.02, 0.18);
  part(0.05, 0.13, 0.07, 0, -0.09, 0.10, -0.3);
  part(0.03, 0.04, 0.06, 0, 0.095, -0.10);
  const merged = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  return merged;
})();

/** One cloned rig, its mixer and every action the state machine can pick. */
interface Rig {
  mixer: AnimationMixer;
  idle: AnimationAction;
  aim: AnimationAction;
  /** Plain locomotion (a lowered carry). */
  walk: AnimationAction;
  /** The tactical stance's walk — the aiming clips — borrowed right after a shot. */
  aimWalk: AnimationAction;
  run: AnimationAction;
  fire: AnimationAction;
  /** P415: the moving-fire cycle with pelvis+legs stripped. Played over the
   *  tactical walk's legs, so a held trigger never changes the cadence — the
   *  whole-body cycle strides 1.58 m/s against the aiming walk's 1.00. The
   *  whole-body action is no longer built at all; `fireMove` survives only as
   *  the clip this layer is cut from. */
  fireUpper: AnimationAction | null;
  reload: AnimationAction;
  death: AnimationAction;
  /** Retargeted backpedal; null when anim_back.glb did not load. */
  back: AnimationAction | null;
  /** Retargeted side-steps; null when anim_strafe.glb did not load. */
  strafeL: AnimationAction | null;
  strafeR: AnimationAction | null;
  /** The standing reload clip with the pelvis and legs stripped: played at full
   *  weight on top of a walk cycle it gives reload arms on walking legs (P114). */
  reloadUpper: AnimationAction | null;
  /** The same walk/run cycles cut down to pelvis + legs, i.e. the other half of
   *  the pair above. Identical stride, only used while the layer is on. */
  walkLegs: AnimationAction;
  runLegs: AnimationAction;
  aimWalkLegs: AnimationAction;
  /** Side-steps cut down to pelvis + legs, so a reload can ride on them too. */
  strafeLegsL: AnimationAction | null;
  strafeLegsR: AnimationAction | null;
  /** The backpedal cut down to pelvis + legs: a retreat under a reload treads
   *  backwards like the bare backpedal instead of a forward walk turned 110°. */
  backLegs: AnimationAction | null;
  /** P171: the swap clips with pelvis+legs stripped, so they ride the same
   *  8-way bases locomotion does; null when the swap GLBs did not load. */
  switchOut: AnimationAction | null;
  switchIn: AnimationAction | null;
  /** P238: the weapon-down carry — the put-away clip's end pose frozen to one
   *  key, upper body only, held while the legs walk. */
  lowUpper: AnimationAction | null;
  /** Idle cut down to pelvis + legs: the base a swap plays on while standing. */
  idleLegs: AnimationAction | null;
  active: AnimationAction;
  hand: Object3D | null;
  /** Twist chain (see updateTwist): pelvis + spine bones, plus both thighs. */
  hips: Object3D | null;
  spine: Object3D | null;
  spine1: Object3D | null;
  spine2: Object3D | null;
  head: Object3D | null;
  upLegL: Object3D | null;
  upLegR: Object3D | null;
  /** Ankles — the wading layer reads the lower one as the planted foot. */
  footL: Object3D | null;
  footR: Object3D | null;
}

/** Held guns: per-slot GLBs, cloned per avatar. SMG in P150n (prep_smg.mjs),
 *  CARBINE → CS2 M4A1 in P183 (prep_m4a1.mjs), SHOTGUN → Kel-Tec KS7 in P191
 *  (prep_ks7.mjs, 12-bone pose baked + textures kept); only RIFLE shares MK14. */
const WEAPON_URLS: Record<string, string> = {
  carbine: '/models/weapons/m4a1.glb',
  shotgun: '/models/weapons/ks7.glb',
  smg: '/models/weapons/smg.glb',
};
const WEAPON_URL_DEFAULT = '/models/weapons/mk14.glb';
const weaponTemplates = new Map<string, Object3D>();
const weaponLoads = new Map<string, Promise<void>>();

function weaponURLFor(type: string): string {
  return WEAPON_URLS[type] ?? WEAPON_URL_DEFAULT;
}

function preloadWeapon(type = ''): Promise<void> {
  const url = weaponURLFor(type);
  if (weaponTemplates.has(url)) return Promise.resolve();
  let p = weaponLoads.get(url);
  if (!p) {
    p = new GLTFLoader().loadAsync(url)
      .then((gltf) => { weaponTemplates.set(url, gltf.scene); weaponLoads.delete(url); })
      .catch((err) => { console.warn('[avatar] 武器模型加载失败:', url, err); weaponLoads.delete(url); });
    weaponLoads.set(url, p);
  }
  return p;
}

function weaponTemplateFor(type: string): Object3D | null {
  return weaponTemplates.get(weaponURLFor(type)) ?? null;
}

const dark = new MeshStandardNodeMaterial({ color: 0x272c33, roughness: 0.72, metalness: 0.15 });

// ---- P146: chest flashlight -------------------------------------------------
// One SpotLight per avatar plus an additive beam cone so the beam reads as a
// beam in dusty air, not just a pool of light. The spot casts REAL shadows
// (occluders between the chest and a wall put the wall in shade). Lights must
// never be added/removed or hidden at runtime: the WebGPU renderer rebuilds
// its lighting pipeline when the light set changes, which would hitch on every
// toggle — so the spot always exists and "off" is just intensity 0.
const TORCH_COLOR = 0xfff3dc;
/** Half-angle of the cone, radians (0.19 ≈ 11° — a real handheld torch's
 *  useful beam is 10-25° full angle; the old 0.46 (26° half) floodlit a
 *  52° slice of the meadow, P148). P208 bake: the tuned export says 14.9°. */
const TORCH_ANGLE = (14.9 * Math.PI) / 180;
/** P180: the spot's own throw. The old 22 m read as a short throw against the
 *  tuned export (P208 bake): the panel settled on 40 m. The renderer's
 *  distance window fades to zero here, so pool and beam end together.
 *  P338: 40 -> 60 (owner: "手电照射距离有点近"). This is the WINDOW, not the
 *  brightness curve: decay 1.6 means the far edge is dim either way, so the
 *  lamp went 140 -> 200 cd in the same round and both are panel rows now. */
const TORCH_DISTANCE = 60;
/** Candela: the WebGPU renderer is physical, so a handheld torch is strong.
 *  P338: live (`torchIntensity`), because throwing the window 1.5x further
 *  without more flux just moves the darkness 20 m out. */
const TORCH_INTENSITY = 200;
/** P180: DESIGN length of the cone geometry. The mesh is uniformly scaled per
 *  frame to the distance where the beam axis actually meets the ground (see
 *  `syncTorchBeamLength`), which keeps cone and light footprint locked on any
 *  slope; this value is only the upper bound. */
const TORCH_BEAM_LEN = 16;
/** P180: opacity fade length as a FRACTION of the throw, not a fixed number of
 *  metres. The mesh is scaled every frame, and the material multiplies local z
 *  by that scale, so the profile has to be metric — but a constant 16 m made the
 *  shaft end at 16 m while the pool reached 40 (P339: with the throw at 60 m the
 *  mismatch became a visible "光柱比光斑短"). 0.45 keeps the old look at the old
 *  range (40 → 18 m, was 16) and lets the shaft grow with the panel. */
/** P342: how far the medium reaches, as a fraction of the throw. Was 0.45
 *  (27 m at the 60 m throw) — with a real extinction curve the shaft would end
 *  well short of the pool it is supposed to be inside. 0.75 keeps the lit air
 *  roughly aligned with the lit ground. */
const TORCH_BEAM_FADE_RATIO = 0.75;
/** P178: the shared origin of the SpotLight and the volumetric cone, in the
 *  anchor's frame. Both MUST start at the same point or the cone is shifted
 *  along (and therefore scaled against) the light's own boundary cone — the
 *  "slight offset between the beam and the lit area" the user reported. */
const TORCH_BEAM_Z = 0.12;/** P181 designed a screen-space shaft inside the old Terrafront SkySystem.
 *  That whole system was NOT ported to LAAS (see src/client/sky/atmosphere.ts:
 *  only `torchAirDust` survives as a shim), so the flag had been true while
 *  nothing consumed `torchBeamWorld` — the local avatar drew NO shaft at all and
 *  only remotes did (P339). Back to the mesh: it is the one path that exists.
 *  The mesh/mesh-vs-spot drift P181 worried about is already handled by
 *  `syncTorchBeamLength` marching the same ray the spot's shadow sees. */
/** P343: the screen-space shaft is back. The whole path lives in
 *  `PostStack.setTorchBeam` now (ported verbatim from terrafront's
 *  SkySystem.torchBeam), fed from `torchBeamWorld` by TerrafrontGame once per
 *  frame — apex, axis, half-angle and throw are the SpotLight's own, so the
 *  shaft and the lit pool cannot drift. The local avatar's mesh cone is hidden;
 *  remotes keep the mesh (one beam in the composite, by design). */
const TORCH_BEAM_SCREENSPACE = true;
/** One-shot build stamp, see publishTorchBeam. */
let beamStamped = false;

/** P181: live world-space cone descriptor, refilled every frame by the LOCAL
 *  avatar and handed to the composite. One beam only — see the SkySystem setter
 *  for why remotes stay on the mesh. `len` is the SPOT's own throw, not the old
 *  16 m mesh length: a shaft that stops short of the light's reach leaves the
 *  pool glowing past the end of the beam, which reads as a vertical mismatch on
 *  any slope. */
export const torchBeamWorld = {
  on: false,
  ax: 0, ay: 0, az: 0,
  dx: 0, dy: 0, dz: -1,
  tan: Math.tan(TORCH_ANGLE),
  len: TORCH_DISTANCE,
  color: TORCH_COLOR,
  gain: 0,
  /** P347: the same adaptation/daylight gate as `gain`, but with the dust
   *  master instead of the shaft master — consumed by the GPU particle pass. */
  dustGain: 0,
};

/** P209: castSegment's target list for the beam-axis march — NO player bodies:
 *  a teammate walking into the torch cone must not behead the whole shaft.
 *  Trunks, rocks and terrain are what the spot's real shadow already honours. */
const BEAM_TARGETS: { id: number; x: number; y: number; z: number; dead: boolean }[] = [];
/** Dedicated out object — castSegment's default is the SHARED `shotOut`, and
 *  writing that from a light march would clobber an aim/bullet trace running
 *  in the same frame. */
const beamCastOut = { dist: 0, target: 0, head: false, zone: 1, mult: 1, kind: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 };

/** P209: distance along the beam axis to the first terrain/trunk/rock hit, or
 *  -1 when the axis reaches `maxT` clear. Truncating the shaft here is what
 *  stops the cone glowing through trees and rocks: the SpotLight's shadow map
 *  already darkens the pool past the occluder, so a full-length shaft read as
 *  "the beam passes through the tree" while its pool did not. */
function torchAxisHit(o: Vector3, d: Vector3, maxT: number): number {
  return castSegment(
    o.x, o.y, o.z,
    o.x + d.x * maxT, o.y + d.y * maxT, o.z + d.z * maxT,
    BEAM_TARGETS, beamCastOut, 0, 1.2,
  );
}
/** P150d: the torch mount point, in BODY frame (m, forward is -Z).
 *  P150i: pulled back to the collarbone — the old -0.3 forward push (a
 *  P149-era "keep the lens clear of the chest mesh" leftover) put the glare
 *  sprite 30 cm OUTSIDE the silhouette in profile views: a floating dot.
 *  P150k: raised to the right shoulder (shoulder-lamp mount): +x = right
 *  arm side, 1.44 m ≈ shoulder joint height on the 1.83 m rig, -0.1 = a
 *  touch forward of the shoulder so the beam clears the upper arm.
 *  P150l: debug-panel adjustable — same mutable-object + version pattern as
 *  `weaponRig`: sliders mutate the fields, `touchTorchMount` bumps the
 *  version, every Avatar re-applies on its next frame. */
export const TORCH_MOUNT_DEFAULT = { x: -0.185, y: 1.475, z: -0.195 };
export const torchMount = { ...TORCH_MOUNT_DEFAULT, version: 0 };
export function touchTorchMount(): void {
  torchMount.version++;
}
export function resetTorchMount(): void {
  Object.assign(torchMount, TORCH_MOUNT_DEFAULT);
  touchTorchMount();
}

/**
 * Beam cone material — a TSL port of pmndrs/drei's SpotLightMaterial (MIT,
 * github.com/pmndrs/drei, src/materials/SpotLightMaterial.tsx), which itself
 * follows John Chapman's "Good Enough Volumetrics for Spotlights" (2013),
 * reworked in P149 into a simplified dust-scattering model. Physics anchor:
 * a visible volumetric shaft is light scattered by suspended aerosols — its
 * brightness scales with the density of the medium, and in clean air a
 * handheld torch is nearly invisible. So the alpha is composed of:
 *   dust   — `torchAirDust` (the aerial-perspective fog strength, the SAME
 *     medium) mapped to a 12% clean-air floor, instead of the old constant.
 *     Dragging the air-fog slider now physically dims/brightens the shaft.
 *   axial  — quadratic decay `saturate(1 - dist/len)^2` (drei's vertex
 *     attenuation raised to the square): scattered flux thins out along the
 *     beam, brightest right where it leaves the body, gone by the tip. The
 *     old linear ramp read as a hard plastic tube end-to-end.
 *   angle  — drei's fragment rim feather `pow(|Nv.z|, anglePower)`, power
 *     raised 2.5 → 4: a wider dark band at the silhouette is exactly the
 *     羽化 the old version lacked. The TPS camera rides ~13° off the beam
 *     axis where pow(0.44, 4) ≈ 0.037 — faint, but the shooter still sees
 *     their own shaft once opacity and dust are accounted for.
 * Deviations kept from P147b:
 *   - drei's optional depth-buffer soft-particle fade is skipped: wiring the
 *     scene depth texture into a per-avatar material would fight this
 *     project's own composite pipeline, and depthTest already clips the cone
 *     against terrain (and against the wearer's chest — the apex is placed
 *     just inside the body so the light visibly emerges from it, P149).
 *   - dither: a smooth low-alpha additive gradient quantises into stepped
 *     contours in an 8-bit framebuffer; ±1 LSB of world-anchored hash noise
 *     breaks the banding without crawling as the camera moves.
 */
/** P342: extinction coefficient of the beam medium, 1/metre. This replaced the
 *  additive `TORCH_BEAM_OPACITY = 0.068`, which was a different quantity
 *  altogether: additive alpha says "how much light to ADD on top of whatever is
 *  behind", so the terrain behind the shaft got brighter and the whole thing
 *  read as glowing glass. A scattering medium instead says "how much of the
 *  background survives": alpha = 1 - exp(-sigma * chord). 0.026/m puts a
 *  side-on chord at 10 m (7.4 m of medium) at ~0.18 and at 30 m (22 m) at
 *  ~0.44 — visible at night, never a wall. */
const TORCH_BEAM_SIGMA = 0.026;
/** Scattering is brighter than the medium's own coverage (forward-scattered
 *  torch light), so the premultiplied rgb may exceed alpha slightly. 1.35 is
 *  the smallest value that still reads as "lit dust" rather than "grey fog". */
const TORCH_BEAM_BRIGHT = 1.35;
/** P342: axial falloff exponent. Was 2.8 for additive (a 0.068 level needs a
 *  steep tail or the far end smears); with a real medium the tail is already
 *  exponential, so 2.8 only made the shaft die at ~15 m of a 60 m throw. */
const TORCH_BEAM_OPACITY_AXIAL_POWER = 1.3;
/** P174/P175: master switch for the volumetric cone. Kept ON (the user wants
 *  the volumetric light itself); P175 answered "改合成方式" with "keep the
 *  geometry, just drop it another notch and feather harder" — so the level and
 *  falloff constants below carry the fix, not a different blend mode.
 *  `?torchfx=flare` hides it for an A/B without touching this. */
const TORCH_BEAM_VISUAL = true;
/** P177: side-on weighting, straight from the physics. The brightness of a
 *  scattering volume along a sight line is proportional to how much medium that
 *  line crosses; a ray cutting the cone at angle θ to its axis crosses a chord
 *  ∝ 1/sinθ, so radiance ∝ sinθ. Side-on (θ=90°) is the full read, along the
 *  axis it tends to 0 with no dead zone and no step — the cone starts showing
 *  the instant you swing off-axis (20°→0.34, 30°→0.50, 40°→0.64).
 *  This replaces the P171/P176 dead-zone ramp: that one was a tuning hack and
 *  the user kept finding it "too late". Exponent >1 pushes it later, <1 earlier. */
const TORCH_BEAM_SIDE_POWER = 1;
const TORCH_BEAM_DUST_MIN = 0.12; // clean-air floor when the air-fog is off
/** P181: the ONE level knob for the screen-space shaft. The composite returns
 *  chord-metres × sin(view angle) × axial tip fade × inverse-square, which peaks
 *  at ≈0.61 around 3 m out and dies by the 16 m tip; this scales that into HDR.
 *  0.08 puts the peak near 0.05 additive — the old mesh topped out at 0.068
 *  alpha, so the read is comparable. Turn this, nothing else. */
const TORCH_BEAM_GAIN = 0.065;

/**
 * P150g/P150j — how the torch reads around the clock. The LAMP stays constant
 * (one candela value, no per-consumer floors like the old P147c throttle that
 * jumped 25%↔100% across dawn); what changes is the OBSERVER: eye adaptation
 * (Weber's law — the perceived contrast of a fixed stimulus scales with
 * 1/L_adaptation, so at noon the same torch is far less visible than at
 * night). main.ts feeds the sun elevation into `setTorchAdaptation` each
 * frame as one smooth 1..TORCH_ADAPT_MIN curve; all three consumers multiply
 * it:
 *   spotlight — pool contrast vs the sun term drops with ambient;
 *   beam cone — additive blob vs bright backdrop (relative contrast);
 *   glare — additive sprite vs bright backdrop.
 * One shared curve (not the old three mismatched floors) keeps the ratios
 * consistent, and it is continuous so no toggle or dawn step reads as "the
 * lamp itself changed". The medium-density coupling (torchAirDust) is
 * separate and still applies to the beam only.
 */
export const TORCH_ADAPT_MIN = 0.08; // perceived strength left at high noon (P150m, was 0.12)
/** P196: the lens can still see the emitter in daylight even when the eye does
 *  not resolve the shaft or the pool. Glare gets its own floor instead of the
 *  beam's hard dayGate — 0.22 at noon keeps a small white point on screen, not
 *  the full moon-sized blob. Live slider `torch.flareDay` (0..0.6). */
export const torchFlareDayFloor = uniform(0.22);
/** P197: throw distance in metres. ONE scalar drives all four consumers —
 *  the SpotLight's range, its shadow camera's far plane, the screen-space
 *  cone's analytic length, and the remote mesh's ground-march ceiling. They
 *  must stay identical or the lit pool and the visible shaft drift apart
 *  again (the P178/P187 class of bugs). Half-angle stays fixed, so the pool
 *  and cone keep sharing the same boundary cone at every range. */
export const torchRange = uniform(TORCH_DISTANCE);
/** P338: live candela. Fifth member of the "one scalar" family — it is the only
 *  one with an exact physical meaning (the SpotLight's intensity in cd), so the
 *  panel shows candela rather than a 0..1 fudge. `applyTorch` no longer writes
 *  intensity at all: `syncTorchAim` does it every frame so a slider move lands
 *  without a state transition (the P197 bug, one parameter over). */
export const torchIntensity = uniform(TORCH_INTENSITY);
/** P343: live master level of the SCREEN-SPACE shaft (PostStack.setTorchBeam).
 *  terrafront's 0.065 was tuned against its own exposure chain; LAAS meters
 *  differently, so this is a panel row instead of a constant. It multiplies the
 *  whole scattered term, so it is the one knob for "how thick is the beam". */
export const torchBeamGain = uniform(TORCH_BEAM_GAIN);
/** P347: separate master for the dust motes the shaft lights up. The screen-space
 *  shaft is a continuous aerosol term; particles are discrete scatterers, and
 *  one knob cannot tune both (turning the shaft off must not kill the motes a
 *  muzzle flash lights). Mirrors the F1 row `torch.dust`. */
export const torchDustGain = uniform(2.5);
/** P344: how much the coaxial gate may dim the shaft — 0 keeps it visible while
 *  looking straight down the barrel, 1 (default) hides it. terrafront carries the
 *  same knob (`torch.axisFade`) for judging a beam from a fixed camera; kept
 *  because "is this the gate or the beam?" is the first question anyone asks. */
export let torchAxisFade = 1;
export function setTorchAxisFade(v: number): void {
  torchAxisFade = Math.min(Math.max(v, 0), 1);
}
/** P199: live half-angle, RADIANS (default TORCH_ANGLE = 0.19 ≈ 10.9°).
 *  Same "one scalar, four consumers" rule as the range: the SpotLight's own
 *  `angle` (three rebuilds the shadow camera's fov from it, see
 *  SpotLightShadow.updateMatrices), the screen-space cone's `tan`, and the
 *  remote mesh cone's radial scale. The spotlight's boundary cone is what the
 *  pool is clipped by, and every other piece is derived from this one number,
 *  so widening the angle cannot make the shaft leave the pool (P178/P187). */
export const torchAngle = uniform(TORCH_ANGLE);
const torchAdapt = uniform(1);
let torchAdaptLevel = 1;
/** P164 diagnostic: `?torchadapt=0..1` pins the adaptation level, ignoring the
 *  per-frame sun-elevation curve. A beam that stays bright at `?torchadapt=0`
 *  means the uniform never reaches the material; one that dies proves the
 *  curve path is fine. */
const torchAdaptOverride = (() => {
  const q = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('torchadapt');
  if (q === null) return null;
  const v = Number(q);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null;
})();
/** P182: F1-panel test switch. The whole torch rig (spot pool, shaft, glare) is
 *  multiplied by the eye-adaptation level, which sits at TORCH_ADAPT_MIN (0.08)
 *  for the entire daylit half of the clock — so between sunrise and sunset the
 *  torch is invisible AND the volumetric shaft is gated to exactly zero, on
 *  every build. Testing a beam change in the afternoon then reads as "nothing
 *  changed" no matter what the code does. This pins the level to 1 so the rig
 *  can be inspected at any in-game hour; it is deliberately session-only (a
 *  saved "night brightness in daylight" would silently misrepresent the look).
 */
let torchAdaptTest = false;
export function setTorchAdaptTest(on: boolean): void {
  torchAdaptTest = on;
  if (on) {
    torchAdaptLevel = 1;
    torchAdapt.value = 1;
  }
}
export function setTorchAdaptation(f: number) {
  const curve = f < 0 ? 0 : f > 1 ? 1 : f;
  const v = torchAdaptTest ? 1 : (torchAdaptOverride ?? curve);
  torchAdaptLevel = v;
  torchAdapt.value = v;
}

/** P180: live scale of the cone mesh (1 = the design TORCH_BEAM_LEN). Since the
 *  mesh is scaled uniformly to the ground hit, local z must be multiplied by
 *  this before the fade divides by TORCH_BEAM_FADE_LEN — otherwise the metric
 *  fade would stretch with the mesh and the beam would lose its density
 *  whenever it was shortened. */
const torchBeamScaleU = uniform(1);

/** P164 diagnostic: `?torchfx=beam` / `?torchfx=flare` / `?torchfx=none` keeps
 *  only the named pieces of the chest rig visible. A hard-edged pale wedge has
 *  been showing over the sky in daylight; this isolates beam vs flare in one
 *  reload without touching any default. Unset = everything on. */
const torchFxKeep = (() => {
  const q = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('torchfx');
  return q === null ? null : new Set(q.split(','));
})();
const torchFxOn = (name: string) => torchFxKeep === null || torchFxKeep.has(name);

const torchBeamMat = (() => {
  // P342: additive -> premultiplied alpha, DoubleSide -> FrontSide.
  // Additive can only ADD light, so whatever sat behind the shaft got brighter
  // and the shaft read as glowing glass; DoubleSide then added the far wall on
  // top of the near one and doubled it. A scattering medium does the opposite:
  // it attenuates the background (1 - alpha) and emits its own scattered light.
  // That is exactly what premultiplied alpha encodes (src = One, dst = OneMinus
  // SrcAlpha), so the shaft now OCCLUDES what is behind it instead of lifting it.
  const mat = new MeshBasicNodeMaterial({
    color: TORCH_COLOR,
    transparent: true,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
    blendEquation: AddEquation,
    depthWrite: false,
    side: FrontSide,
  });
  // Local z runs 0 (lens, buried in the chest) -> -TORCH_BEAM_LEN (tip).
  // P180: dist is in the geometry's LOCAL metres (0..TORCH_BEAM_LEN); the mesh
  // is scaled to the ground hit, so convert to world metres first and fade over
  // a length that follows the throw. The cone therefore always ends exactly on
  // the surface the light lands on, and the density near the torch never
  // changes. P339: the fade length used to be a constant 16 m, which pinned the
  // shaft to 16 m no matter how far the pool reached.
  const dist = positionLocal.z.negate().mul(torchBeamScaleU);
  const fadeLen = torchRange.mul(TORCH_BEAM_FADE_RATIO);
  const axial = clamp(float(1).sub(dist.div(fadeLen)), 0, 1).pow(TORCH_BEAM_OPACITY_AXIAL_POWER);
  // P167: soften the apex too — the first half-metre used to hit full opacity
  // right at the chest, which read as a bright spike off the body.
  const tipFade = smoothstep(0.05, 0.8, dist);
  // P342: the old `angular = pow(|normalView.z|, 1.8)` weight is GONE. It was a
  // fresnel-style term for additive blending — bright where the wall faces the
  // camera, dark at grazing angles — which is why the shaft vanished entirely
  // when seen from the side: a side-on cone wall has its normal perpendicular
  // to the sight line, so |normalView.z| = 0. A real medium has no such term;
  // density is a property of the air, not of the surface normal.
  // P149: visibility rides the aerial fog — one slider, one medium.
  const dust = mix(float(TORCH_BEAM_DUST_MIN), float(1), torchAirDust.min(1));
  const dNoise = fract(
    sin(dot(positionWorld, vec3(12.9898, 78.233, 37.719))).mul(43758.5453),
  );
  const dither = dNoise.sub(0.5).mul(0.016); // P167: 0.006 -> 0.016, finer grain to break the cone's banding
  // P161: per-fragment camera-distance fade. When the camera faces the lit
  // torch the cone wall passes within ~0.2 m of the lens — one flat 48-gon
  // segment patch then fills half the screen as a hard-edged pale slab (user
  // screenshot). Physical reading: from inside / right against the beam you
  // do not see the cone, you get glare — which the flare system owns. Fade
  // out fragments nearer than ~2.6 m (drei's volumetric spot does the same);
  // the normal behind-the-shoulder view sits past the ramp, so nothing dims.
  const nearFade = smoothstep(0.6, 2.6, positionView.z.negate());
  // P165: hard sunlit gate. The Weber curve already drops the beam to
  // TORCH_ADAPT_MIN (0.08) at noon, but a ~1% additive lift still draws a
  // HARD-edged wedge over the sky, and a hard edge is exactly what the eye
  // latches onto (user screenshots: pale triangle in broad daylight).
  // Physically the cone is invisible in daylight — so gate it out entirely
  // below the level the eye can resolve: adapt 0.08 (sun above +2°) -> 0,
  // dusk/twilight (>=0.45) -> 1, unchanged at night.
  const dayGate = smoothstep(0.10, 0.45, torchAdapt);
  // P177: physical side-on weight. |cos| between sight line and beam axis:
  // 1 = looking straight down the beam, 0 = side-on. Scattered radiance ∝ the
  // chord the sight line cuts through the cone ∝ 1/sin(theta), so the weight is
  // sin(theta) = sqrt(1 - cos^2) — no dead zone, no step, and it starts showing
  // the moment the view swings off-axis (20 deg -> 0.34, 40 deg -> 0.64).
  const beamDirView = modelViewMatrix.mul(vec4(0, 0, -1, 0)).xyz.normalize();
  const alongAxis = beamDirView.z.negate().abs();
  const sinAxis = float(1).sub(alongAxis.mul(alongAxis)).max(0).sqrt();
  // P340: the pure sin(θ) weight leaves a filled DISC with a crisp circular rim
  // when the sight line runs down the beam. Reason: the shell is hit at a
  // distance that blows up like 1/(α−θ), so `axial` drops from 0.10 to 0 over
  // the last ~1.3° before the silhouette — a 17 px step that the eye reads as an
  // outline, and the interior stays lit. Down the axis there is no shaft to
  // show (P177 already says "nearly invisible"), so cut the last few degrees
  // outright. Deliberately narrow: full weight is back by 8.6°, so the P177
  // "it appears the instant you swing off-axis" behaviour is untouched — this
  // is not the P171/P176 dead zone that was rejected for being too late.
  // The residual parallax when aiming at the sky is ~0.5°, i.e. ~30x down.
  const axisCut = smoothstep(float(0), float(0.15), sinAxis);
  const viewWeight = pow(sinAxis, TORCH_BEAM_SIDE_POWER).mul(axisCut);
  // P340: feather the cone's own silhouette, measured from the camera (i.e. in
  // screen space, which is where the rim is drawn). The axial fade alone cannot
  // do this: it approaches zero with a finite slope, so the glow ends on a
  // visible circle. This takes the alpha to zero *before* the geometric edge,
  // with zero slope, so no boundary can show at any view angle.
  // P342: 0.80 -> 0.94. The camera hangs ~3.4 m BEHIND the apex, so a far wall
  // fragment sits at fragAngle/torchAngle ≈ 0.93-0.95, not 1.0 — the old
  // threshold was erasing the far half of the shaft, which is the real reason
  // "the beam is missing at night" (nothing to do with the moon).
  const fragDir = normalize(positionView.xyz);
  const fragAngle = acos(clamp(dot(fragDir, beamDirView), float(-1), float(1)));
  const rimFeather = float(1).sub(smoothstep(float(0.94), float(1.0), fragAngle.div(torchAngle)));
  // P342: chord length of the sight line through the medium, in metres. The
  // cone's radius at axial distance `dist` is dist*tan(halfAngle); a ray
  // cutting the cone at angle θ to its axis crosses 2r/sinθ of medium. That is
  // the "how much fog did I look through" term the additive version never had —
  // it is what makes a thin shaft stay thin and a long diagonal read brighter.
  const radius = dist.mul(tan(torchAngle));
  const chord = radius.mul(2).div(sinAxis.max(0.10)).min(torchRange);
  const medium = axial
    .mul(dust)
    .mul(tipFade) // P167: apex softening
    .mul(rimFeather) // P340: no circular boundary at the cone's silhouette
    .mul(viewWeight) // P169: nearly invisible down the axis, full from the side
    .mul(torchAdapt) // P150j: eye adaptation (one shared curve, see above)
    .mul(dayGate) // P165: no beam at all in daylight
    .mul(nearFade);
  // Beer-Lambert: 1 - exp(-sigma * chord) is the fraction of the background the
  // medium hides. Multiply by BRIGHT because forward-scattered torch light is
  // brighter than the medium's own coverage; the premultiplied rgb is colour ×
  // this same alpha, so light and occlusion can never disagree.
  const tau = medium.mul(chord).mul(TORCH_BEAM_SIGMA);
  const alpha = float(1).sub(exp(tau.negate()))
    .mul(TORCH_BEAM_BRIGHT)
    .add(dither.mul(dayGate)) // dither must not leak past the gate
    .clamp(0, 0.85);
  const tint = new Color(TORCH_COLOR);
  mat.colorNode = vec3(tint.r, tint.g, tint.b).mul(alpha);
  mat.opacityNode = alpha;
  return mat;
})();

/** Beam cone: apex at the anchor (chest), widening forward along -Z. 48
 *  radial segments (drei ships 128) — the angular fade hides the polygonal
 *  silhouette, this just keeps the brightness ripple imperceptible.
 *  P178: the radius is EXACTLY the SpotLight's boundary cone (tan of the same
 *  TORCH_ANGLE, no artistic shrink). The old 0.92 factor made the volumetric
 *  cone 8% narrower than the light, so near the far end the lit ground showed a
 *  bright rim outside the beam — the mismatch the user noticed. */
const TORCH_BEAM_GEO = (() => {
  const g = new ConeGeometry(Math.tan(TORCH_ANGLE) * TORCH_BEAM_LEN, TORCH_BEAM_LEN, 48, 1, true);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, -TORCH_BEAM_LEN / 2);
  return g;
})();

// ---- P150c: lens glare (直视手电的炫光) -------------------------------------
/**
 * Staring into a torch lens produces a glare (lens scatter in the eye). The
 * flare's on-screen strength is computed per frame in `updateTorchGlare` as
 *   align^10 × facing × distAtt
 *   align  — how dead-centre the lens sits on screen; pow 10 (P150i, was 24)
 *     keeps the glare harsh well off-centre — real disability glare survives
 *     a ~25° averted gaze;
 *   facing — the lens must point back at the camera: a torch pointing away
 *     shows only its housing (and this term is what keeps the OWNER's own
 *     over-the-shoulder camera glare-free, since their lens points away);
 *   distAtt — solid-angle saturation inside 6 m, then a shallow (6/d)^0.7
 *     falloff (P150i, was 3.5/d which had a 30 m glare at 0.12): a point
 *     source stays blinding at night far beyond the old curve.
 * No day/night factor (P150g): the additive blob self-drowns against a
 * sunlit sky by relative contrast.
 */
const TORCH_GLARE_ALIGN_POWER = 10;
/** Scratch objects for the per-frame glare math (no per-frame allocation). */
const glareTemps = {
  lens: new Vector3(),
  cam: new Vector3(),
  fwd: new Vector3(),
  beam: new Vector3(),
  quat: new Quaternion(),
};

// ---- P150c: official lens-flare port ----------------------------------------
/**
 * The flare itself is three.js' OWN WebGPU lens flare (examples/jsm/objects/
 * LensflareMesh.js, shipped with the installed r187 — NodeMaterial/TSL based,
 * built exactly for WebGPURenderer), used the way the official
 * webgpu_lensflares example uses it: one big main-glow element at the lens
 * plus a chain of ring ghosts walking back across the screen (the ghosts sit
 * at `distance` fractions along the lens→screen-centre line). The addon also
 * does proper per-frame occlusion against the scene depth (a 16×16
 * framebuffer probe), so terrain and bodies already hide the flare — the
 * math below only gates it further.
 *
 * Textures: the official example ships lensflare0.png (main glow) and
 * lensflare3.png (ring ghost, ro.me assets, MIT). The sandbox blocked their
 * download, so `flareTexture()` paints faithful stand-ins; dropping the real
 * files into public/tex/lensflare/ switches to them automatically.
 */
const TORCH_FLARE_BASE_MAIN = 560; // main-glow pixels at full glare (P150i)
/** P168: the glare is plain WHITE, matching the lamp's light. The torch light
 *  itself is a near-white 0xfff3dc; the flare used to ride that same tint on
 *  top of a yellow-banded / green-skirted texture, which read as a sickly
 *  greenish halo. Glare is scattered light in the eye, so it whitens toward
 *  the core — pure white here, shape carried entirely by the texture alpha. */
const TORCH_FLARE_COLOR = 0xffffff;
/** P172: profile shaping for the whitened flare textures. The ro.me PNGs carry
 *  their shape in RGB (flat opaque alpha) with a VERY wide, nearly flat outer
 *  skirt — lensflare0 is still at 3.4% alpha at r=0.9, lensflare3 is a flat
 *  0.14 plateau out to r=0.2. Additive-blended as pure white, that skirt reads
 *  as a milky DISC with a visible round rim ("一圈白色轮廓") instead of a glow,
 *  because the warm amber it used to be dissolved into the night palette.
 *  Two knobs fix it at the source: a gamma <1.0 narrows the bright core and
 *  drops the skirt, and a radial feather guarantees the alpha dies well before
 *  the quad edge so no disc boundary can show. */
const TORCH_FLARE_ALPHA_GAMMA = 1.7; // lum^1.7: keeps the core, kills the flat skirt
const TORCH_FLARE_EDGE_FEATHER = 0.70; // alpha -> 0 between r=0.70 and r=1.0
/** The official webgpu_lensflares ghost chain (size@distance along the
 *  lens→screen-centre line), scaled by the glare level per frame. P150i:
 *  bases up ~1.3x so the ghost chain reads at night. */
const TORCH_FLARE_GHOSTS: Array<[number, number]> = [
  [80, 0.6], [90, 0.7], [150, 0.9], [90, 1.0],
];

/**
 * Painted stand-ins for lensflare0.png (warm-white core fading through a
 * yellow mid-band into a green-tinged skirt) and lensflare3.png (the thin
 * bright ring ghost), upgraded IN PLACE to the official ro.me textures
 * (MIT, three.js repo examples/textures/lensflare/) once they land in
 * public/tex/lensflare/ — the elements keep referencing these same Texture
 * objects, so swapping the image is enough. Until the files exist the probe
 * logs two 404s in the browser console; drop the files in and they stop.
 */
const flareTexMain = paintedGlowTexture();
const flareTexGhost = paintedRingTexture();
const flareLoader = new TextureLoader();
flareLoader.load('tex/lensflare/lensflare0.png', (t) => {
  whitenGlareTexture(flareTexMain, t.image); // P168: official shape, pure-white colour
}, undefined, () => { /* painted fallback stays */ });
flareLoader.load('tex/lensflare/lensflare3.png', (t) => {
  whitenGlareTexture(flareTexGhost, t.image);
}, undefined, () => { /* painted fallback stays */ });

/** Stand-in for lensflare0.png. P168: neutral white — the old gradient carried
 *  a yellow mid-band and a green skirt, which tinted the whole glare. */
function paintedGlowTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.72)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.26)');
  grad.addColorStop(0.72, 'rgba(255,255,255,0.08)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const t = new Texture(c);
  t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Stand-in for lensflare3.png: the thin bright ring ghost (neutral white). */
function paintedRingTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,255,255,0.6)';
  g.lineWidth = 7;
  g.beginPath();
  g.arc(64, 64, 44, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = 'rgba(255,255,255,0.06)';
  g.beginPath();
  g.arc(64, 64, 44, 0, Math.PI * 2);
  g.fill();
  const t = new Texture(c);
  t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** P168/P172: recolour a loaded flare texture to neutral white WITHOUT losing
 *  its shape. The ro.me PNGs encode the glow in RGB with a flat opaque alpha,
 *  so the luminance is moved into alpha and RGB is pushed to pure white — a
 *  plain "tint by element colour" cannot do this (multiplying only darkens).
 *  P172: the transfer is NOT linear any more — see
 *  TORCH_FLARE_ALPHA_GAMMA / TORCH_FLARE_EDGE_FEATHER for why the raw profile
 *  produced a visible white disc rim. */
function whitenGlareTexture(tex: Texture, src: CanvasImageSource & { width: number; height: number }) {
  try {
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const g = c.getContext('2d')!;
    g.drawImage(src, 0, 0);
    const img = g.getImageData(0, 0, c.width, c.height);
    const p = img.data;
    const cx = (c.width - 1) / 2;
    const cy = (c.height - 1) / 2;
    const invR = 1 / Math.hypot(cx, cy);
    for (let i = 0, k = 0; i < p.length; i += 4, k++) {
      const lum = (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) / 255;
      // P172: steeper than linear so the wide low-level skirt collapses — the
      // glow keeps its hot core and fades fast instead of filling its quad
      // with a flat haze.
      let a = Math.pow(lum, TORCH_FLARE_ALPHA_GAMMA);
      const x = k % c.width;
      const y = (k - x) / c.width;
      const r = Math.hypot(x - cx, y - cy) * invR;
      // P172: radial feather — smoothstep(1, FEATHER, r) hits 0 exactly at the
      // quad edge, so the element never shows a circular boundary.
      const t = Math.min(1, Math.max(0, (1 - r) / (1 - TORCH_FLARE_EDGE_FEATHER)));
      a *= t * t * (3 - 2 * t);
      p[i] = p[i + 1] = p[i + 2] = 255;
      p[i + 3] = Math.round(p[i + 3] * Math.min(1, a));
    }
    g.putImageData(img, 0, 0);
    tex.image = c;
    tex.needsUpdate = true;
  } catch {
    /* tainted canvas / no 2d context: keep the original texture */
  }
}

export class Avatar {
  readonly group = new Group();
  private readonly body = new Group();
  /** P394: last top-down occlusion factor written to `body.scale`. */
  private occFade = 1;
  // P410: x-ray silhouette twins (built lazily on first flagged frame — most
  // avatars are never under canopy, so most never pay for them).
  private xrayTwins: { mesh: SkinnedMesh | Mesh; alpha: { value: number }; shell: boolean }[] | null = null;
  private readonly tint: Color;
  private rig: Rig | null = null;
  /**
   * P204: ankle-pose tables (skeleton-root-local, hips bob included) for the
   * stride clips (walk family, run, the moving-fire cycle and their leg
   * halves), keyed by AnimationClip. A stride-clip swap seeks the incoming
   * action to the best-matching sample instead of time 0, so the feet never
   * snap mid-stride — the visible half of the single-shot footwork jitter
   * (see strideCarryTime).
   */
  private strideTables = new Map<AnimationClip, Float32Array>();
  private weaponAnchor: Group | null = null;
  /** Muzzle crown marker, a child of the weapon holder (see MUZZLE_TIP). */
  private muzzleNode: Object3D | null = null;
  private weaponVisual: Object3D | null = null;
  private weaponType = '';
  private muzzleFx: MuzzleFx;
  /** Local-player marker (also gates the prebuilt torch, see build()). */
  private withLight = false;
  // ---- P146: chest flashlight ----
  /** Wanted state from this avatar's owner (the snapshot or the local F key). */
  private torchWanted = false;
  private torchAnchor: Group | null = null;
  private torchSpot: SpotLight | null = null;
  // P210b: this avatar's torch shadow node skips the holder's own meshes
  // (see selfShadowNode.ts). The meshes are collected unconditionally as they
  // are built; the node joins when buildTorch creates the spot.
  private readonly selfShadowMeshes: Mesh[] = [];
  private selfShadow: SelfShadowNode | null = null;
  // P208: per-avatar soldier lighting — the body's materials share one
  // LightsNode that excludes this avatar's own torch spot (see soldierLights).
  private soldierMats: MeshStandardNodeMaterial[] = [];
  private soldierLightsNode: LightsNode | null = null;
  private soldierLightsVer = -1;
  // P355: body wetness (P351) was removed at the owner's request — the darkened
  // band below the wet line read as a decal, not as soaked cloth. Do not
  // reintroduce a material-level wet mask without a proper fabric-wicking look.
  // P208b: the held weapon joins the own-torch exclusion too. Its materials
  // are per-avatar clones of the shared GLB template materials (re-cloned on
  // every buildWeapon) — the template's own materials must stay untouched,
  // because every avatar renders them.
  private weaponMats: MeshStandardNodeMaterial[] = [];
  private torchBeam: Mesh | null = null;
  /** Lens flare (P150c, official LensflareMesh) + the elements whose sizes
   *  the per-frame glare math scales, and the smoothed glare level 0..1. */
  private torchFlare: LensflareMesh | null = null;
  private flareMain: LensflareElement | null = null;
  private flareGhosts: Array<{ el: LensflareElement; base: number }> = [];
  private glareLevel = 0;
  /** P150d: chest-bone bind frame as group→spine2-local, captured in buildRig
   *  before the mixer's first write — the only animation-independent moment,
   *  so the correction baked from it does not embed any pose. */
  private readonly torchRestMat = new Matrix4();
  private torchRestValid = false;
  /** Static chest-frame fix under the bone; the anchor stays body-frame. */
  private torchCorr: Group | null = null;
  private readonly torchTmpScale = new Vector3();
  /** Last `torchMount.version` this avatar applied (see applyTorchMount). */
  private torchVersion = -1;
  /** Smoothed beam tilt (rad, +tips up). See syncTorchAim P150f. */
  private torchPitch = 0;
  private readonly qTorchYaw = new Quaternion();
  private readonly qTorchTilt = new Quaternion();
  private readonly qTorchChain = new Quaternion();
  private readonly qTorchWorld = new Quaternion();
  /** P180: scratch for the terrain march that sizes the beam cone. */
  private readonly vBeamOrigin = new Vector3();
  private readonly vBeamDir = new Vector3();
  private beamLen = TORCH_BEAM_LEN;
  private beamLenFrame = 0;
  /** P209: the analytic shaft's axial cutoff — first terrain/trunk/rock hit
   *  along the beam axis, refreshed every 3rd frame (see publishTorchBeam). */
  private beamAxialLen = TORCH_DISTANCE;
  private torchBuilt = false;
  /** Bone the anchor currently hangs off (mirrors `weaponRig.bone`). */
  private weaponBone: WeaponBone = 'right';
  /** Bone-local pose the offsets are added to; re-measured on a bone swap. */
  private basePos = new Vector3(...ATTACH_POS);
  private baseQuat = new Quaternion(...ATTACH_QUAT);
  /** Last `weaponRig.version` this avatar applied (see applyWeaponRig). */
  private rigVersion = -1;
  /** Scratch for the panel's rotation offsets (degrees -> quaternion). */
  private readonly rigOffsets = new Quaternion();
  private readonly rigEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly rigTmpMat = new Matrix4();
  /** Applied pelvis-vs-aim twist, radians (smoothed in updateTwist). */
  private twist = 0;
  private readonly qParent = new Quaternion();
  private readonly qHips = new Quaternion();
  private readonly qWorld = new Quaternion();
  private readonly qFix = new Quaternion();
  private readonly qYaw = new Quaternion();
  private readonly qPitch = new Quaternion();
  private readonly qGroup = new Quaternion();
  /** Body-local +X expressed in world space: the pitch hinge must follow the
   *  body's yaw, or a turned character would tilt sideways (UE's mesh-space
   *  vs local-space additive trap). */
  private readonly pitchAxis = new Vector3();
  private readonly qChain: Object3D[] = [];
  /**
   * Post-mixer layers (yaw twist + aim pitch) write bone quaternions in place.
   * A finished `LoopOnce` action with `clampWhenFinished` stops being written
   * by the mixer, so those writes would stack on themselves every frame until
   * the next clip switch reset the bones — a visible one-frame torso snap.
   * Snapshot the mixer's own output and restore it before each update (P138b).
   */
  private readonly overlayBones: Object3D[] = [];
  private readonly overlayBase: Quaternion[] = [];
  private overlayCaptured = false;
  /** Smoothed aim pitch currently applied to the spine, radians (±`spinePitchMaxRad()`).
   *  Independent of the clip: `mixer.update` rewrites the bones every frame and
   *  this additive world-space rotation is re-applied right after it. */
  private aimPitch = 0;
  /** P325 QA scratch (aimPitchInfo). */
  private readonly qaHead = new Vector3();
  private readonly qaHips = new Vector3();
  private readonly qaInv = new Matrix4();
  private readonly qaUp = new Vector3();
  private readonly qaQuat = new Quaternion();
  /** Reused per-frame lists (no garbage at 120 fps). */
  private readonly twistSpine: Object3D[] = [];
  private readonly twistLegs: Object3D[] = [];
  private capsule: Group | null = null;
  private capsuleBody: Mesh | null = null;
  private bob = 0;
  private built = false;
  private speedSmoothed = 0;
  private kick = 0;
  private shootHold = 0;
  private fireRestart = false;
  private reloadHold = 0;
  private reloadDur = 1;
  /** P171: animated weapon swap. `switchPhaseOut` = lowering the outgoing gun,
   *  otherwise raising the incoming one; the mesh is rebuilt at the boundary. */
  private switchOn = false;
  private switchPhaseOut = false;
  private switchTo = '';
  /** Seconds left in the current phase. */
  private switchLeft = 0;
  /** The swap action currently faded in (out phase, then in phase). */
  private switchUpper: AnimationAction | null = null;
  /** P238: weapon-down carry (cover auto-holster). The upper body holds the
   *  stowed pose while the legs come from the ordinary locomotion base. */
  private lowCarry = false;
  /** P239: which side of the idle/walk gate the carry is on (own hysteresis). */
  private lowWalking = false;
  private lowUpperAction: AnimationAction | null = null;
  /** True on frames the swap owns the body. Read by the twist gate below:
   *  the swap changes the base clip, so the twist must snap like a reload's. */
  private switchActive = false;
  /** P176: the gun is hidden around the swap boundary (empty-handed beat). Kept
   *  as state because buildWeapon() can run from a late template load and would
   *  otherwise show the new rifle the instant the boundary builds it. */
  private gunHidden = false;
  private dead = false;
  private deathHold = 0;
  /** QA/visibility flag kept separate from death: main.ts reasserts it every
   *  frame, and must not undo the corpse's timed hide. */
  private visible = true;
  private aiming = false;
  /** P325: upper-body pitch is allowed (weapon in hand, on foot, alive). */
  private aimPitchOn = true;
  /** Feet travelling backwards while the body stays on the crosshair (P111). */
  private backpedal = false;
  /** Feet travelling sideways while the body stays on the crosshair (P115). */
  private strafing = false;
  /** +1 for the left side-step clip, -1 for the right, 0 when not strafing.
   *  `moveRel > 0` is the character's left, which is also StrafeLeft's heading. */
  private strafeDir = 0;
  /** Heading the base clip treads along, in the rig frame: 0 = walk/run/fire,
   *  π = backpedal, ±π/2 = side-step. The twist is fed `moveRel - baseYaw`, so
   *  a clip that already treads where the feet go needs no correction. */
  private baseYaw = 0;
  /** True while the reload branch owns the body (P112). */
  private reloadActive = false;
  /** True while the reload gesture rides on top of a walk cycle (P114). */
  private reloadUpperOn = false;
  /** The layer for the current reload was already started (see animate). */
  private upperStarted = false;
  /** P415: true while the moving-fire torso rides the tactical walk's legs,
   *  and whether that layer has been started for this trigger pull. */
  private fireUpperOn = false;
  private fireUpperStarted = false;
  /** Which clip currently owns the legs ({backpedal}{reload}{side}); a change
   *  means the twist target jumps and has to be snapped, not eased (P113). */
  private clipOwner = '';
  /** Normalised phase of the current leg clip, 0..1 (see `legCycles`). */
  private legRawPhase = 0;

  constructor(color: Color, withLight = false) {
    this.tint = color.clone();
    this.withLight = withLight;
    // Muzzle flash (see muzzleFx.ts): parented to the group like the old spark
    // and re-seated on the crown marker every frame (syncMuzzleFlash), so it
    // rides the barrel in group-local units and the holder's 100x scale cannot
    // inflate it. The lamp is LOCAL-PLAYER ONLY: remote shooters keep the star
    // and cone, but eight avatars each carrying a PointLight would multiply
    // every standard material's per-pixel light loop over the whole meadow.
    this.muzzleFx = new MuzzleFx(withLight);
    this.group.add(this.muzzleFx.group);
    this.group.add(this.body);
    if (templateFailed) this.buildCapsule();
  }

  setColor(color: Color) {
    this.tint.copy(color);
    this.applyTint();
  }

  /** QA hide toggle. Death owns its own visibility window; a per-frame
   *  `setVisible(true)` from main.ts must not resurrect a hidden corpse. */
  setVisible(v: boolean) {
    this.visible = v;
    this.group.visible = v && (!this.dead || this.deathHold > 0);
  }

  /** P436: scope hide — MESHES only, the group stays visible. Toggling the
   *  whole group yanks the muzzle PointLight (and a built torch SpotLight)
   *  out of three's lights node, and every lit pipeline in the scene then
   *  recompiles — a 2-7 s freeze on EVERY scope enter/exit (P436 probe:
   *  update 2 ms, submit 70 ms, rAF gap 7.4 s). Hiding meshes keeps the
   *  light graph stable so no pipeline ever rebuilds. */
  setBodyHidden(v: boolean) {
    if (this.bodyHidden === v) return;
    this.bodyHidden = v;
    // P436b: skip the muzzleFx subtree — cone/star visibility is owned by the
    // flash state machine (fire -> visible, 75 ms -> hidden). A blanket flip
    // on un-hide force-lit a spent flash and it never went out again.
    const fxRoot = this.muzzleFx.group;
    const underFx = (o: import('three').Object3D): boolean => {
      for (let p = o.parent; p; p = p.parent) if (p === fxRoot) return true;
      return false;
    };
    this.group.traverse((o) => {
      if ((o as import('three').Mesh).isMesh && !underFx(o)) o.visible = !v;
    });
    // A torch built/running while hidden would re-show its beam/flare meshes
    // (applyTorch writes them explicitly), so re-run it on every flip.
    if (this.torchBuilt) this.applyTorch();
  }
  private bodyHidden = false;

  /** Tactical stance: ADS, or the post-shot window main.ts feeds in. Picks the
   *  aiming idle/walk over the plain idle/Rifle Walk. */
  setAiming(active: boolean) { this.aiming = active; }

  /**
   * P394: top-down occlusion factor, 1 = normal, 0 = collapsed. Scales the BODY
   * group rather than toggling `group.visible`, so it cannot fight `setVisible`
   * (death hold, spawn flicker) and the attached torch keeps its place while the
   * silhouette shrinks away.
   */
  setOcclusion(f: number): void {
    const k = f <= 0 ? 0 : f >= 1 ? 1 : f;
    if (this.occFade === k) return;
    this.occFade = k;
    this.body.scale.setScalar(k);
  }

  /**
   * P410: top-down x-ray factor, 0..1. Twins (inflated back-face shell + flat
   * fill, both depth-test-off) are built on the first flagged frame and bound
   * to the SAME skeleton, so the outline rides every pose for free. The local
   * units are centimetres (MODEL_SCALE 0.01), so the shell push is width × 100.
   */
  setXray(f: number): void {
    const k = f <= 0 ? 0 : f >= 1 ? 1 : f;
    if (k <= 0.001) {
      if (this.xrayTwins) for (const t of this.xrayTwins) t.mesh.visible = false;
      return;
    }
    if (!this.xrayTwins) {
      if (!this.built) return;
      this.buildXrayTwins();
      if (!this.xrayTwins) return;
    }
    for (const t of this.xrayTwins) {
      t.alpha.value = k * (t.shell ? AVATAR_XRAY_SHELL_ALPHA : xraySettings.fill);
      t.mesh.visible = true;
    }
  }

  private buildXrayTwins(): void {
    const twins: { mesh: SkinnedMesh | Mesh; alpha: { value: number }; shell: boolean }[] = [];
    const sources: SkinnedMesh[] = [];
    this.body.traverse((o) => {
      const m = o as SkinnedMesh;
      // Skinned body parts ONLY. Plain meshes under the body are effects (the
      // torch beam cone, muzzle star, flare sprites) — inflating a beam twin
      // paints a ten-metre cone over the forest.
      if (m.isSkinnedMesh && m.geometry && m.material) sources.push(m);
    });
    const push = (src: SkinnedMesh, shell: boolean): void => {
      const mat = new MeshBasicNodeMaterial();
      mat.color.set(AVATAR_XRAY_COLOR);
      mat.transparent = true;
      mat.depthTest = false;
      mat.depthWrite = false;
      mat.fog = false;
      mat.side = shell ? BackSide : FrontSide;
      const alpha = uniform(0) as unknown as { value: number };
      mat.opacityNode = alpha as any;
      let twin: SkinnedMesh | Mesh;
      if (shell) {
        // Radial inflate about the body's mid-height point — the SAME trick the
        // enemy fleet uses, and deliberately NOT a normal push: the skinned
        // normal exploded into a giant blob here (bind-space normals do not
        // match the posed surface), while a relative inflate is scale-free.
        // The centre comes from the bind-pose bounding box, so the GLB's local
        // unit (this rig is metres despite MODEL_SCALE's cm comment) cannot
        // put the pivot in the sky again.
        if (!src.geometry.boundingBox) src.geometry.computeBoundingBox();
        const topY = src.geometry.boundingBox?.max.y ?? 1.8;
        const c = vec3(0, topY * 0.5, 0) as any;
        const k = 1 + xraySettings.width;
        mat.positionNode = c.add(positionLocal.sub(c).mul(k)) as any;
      }
      const sk = src;
      {
        const t: SkinnedMesh = new SkinnedMesh(sk.geometry, mat);
        t.bind(sk.skeleton, sk.bindMatrix);
        t.bindMode = sk.bindMode;
        twin = t;
      }
      twin.position.copy(src.position);
      twin.quaternion.copy(src.quaternion);
      twin.scale.copy(src.scale);
      twin.frustumCulled = false;
      twin.castShadow = false;
      twin.receiveShadow = false;
      twin.visible = false;
      twin.renderOrder = shell ? 32 : 33;
      (src.parent ?? this.body).add(twin);
      twins.push({ mesh: twin, alpha, shell });
    };
    for (const src of sources) {
      push(src, true);
      push(src, false);
    }
    this.xrayTwins = twins;
  }

  /**
   * P325 (owner: "腰射也要按归零做上半身俯仰") — the upper-body pitch layer used
   * to ride `aiming` (ADS / trigger / post-shot window), so a shooter standing
   * in the hip carry looked UP with a perfectly vertical spine: the barrel
   * pointed at the sky while the torso stayed square to the ground. The pitch
   * layer is now gated by "the weapon is ready" (alive, not sprinting, not
   * stowed against a wall), which the stance flag is a subset of.
   */
  setAimPitch(active: boolean) { this.aimPitchOn = active; }

  /**
   * P238: cover auto-holster. When the barrel has no room the rifle goes DOWN
   * to the stowed carry on the thigh and the walk cycle keeps the legs — the
   * "put the gun away and walk" state, not just a disabled trigger. Enabled by
   * main.ts from the same `wallHolstered` flag that gates fire and ADS, so the
   * visual and the mechanical state can never disagree.
   */
  setLowCarry(active: boolean) {
    // Every entry/exit starts the gait gate from the stand, so a stale "walking"
    // cannot leak across a holster the player never walked out of.
    if (active !== this.lowCarry) this.lowWalking = false;
    this.lowCarry = active;
  }

  /**
   * P238: QA readout for the stowed carry — is the state on, how far the layer
   * has faded in, and where the muzzle sits in world space. The muzzle height
   * is the honest check that the POSE changed (a carried carbine rides ~1.5 m,
   * the stowed one ~1.1 m); a weight alone would still read 1 on a dead layer.
   */
  lowCarryInfo() {
    return {
      on: this.lowCarry,
      weight: this.lowUpperAction ? this.lowUpperAction.getEffectiveWeight() : 0,
      muzzleY: this.muzzleNode
        ? this.muzzleNode.getWorldPosition(new Vector3()).y
        : null,
    };
  }

  /**
   * P325: QA readout for the upper-body pitch layer. `leanDeg` is the SIGNED
   * angle of hips→head inside the pelvis frame (positive = leaning back), so
   * the clip's own baseline cancels out and a "pitch" that never reached the
   * bones cannot masquerade as working.
   */
  /**
   * World position of the LOWER ankle — i.e. the foot that is planted on this
   * frame. The wading layer spawns its splash and stamps its ripple there
   * instead of at the body centre, which is what made both feet appear to
   * throw water from a point between the legs.
   *
   * Returns false when the rig has no leg bones (capsule avatars, or a rig
   * that failed to load); callers fall back to the body position.
   */
  plantedFoot(out: Vector3): boolean {
    const rig = this.rig;
    if (!rig?.footL || !rig?.footR) return false;
    rig.footL.updateWorldMatrix(true, false);
    rig.footR.updateWorldMatrix(true, false);
    const l = rig.footL.matrixWorld.elements;
    const r = rig.footR.matrixWorld.elements;
    const e = (l[13] ?? 0) <= (r[13] ?? 0) ? l : r;
    out.set(e[12] ?? 0, e[13] ?? 0, e[14] ?? 0);
    return true;
  }

  /**
   * World position of one ankle (0 = left, 1 = right). Used by the wading
   * interaction to keep a foam collar on EACH leg while it is in the water —
   * a single body-centred wake leaves both shins piercing a flat surface,
   * which is the main reason wading reads as "walking on water".
   * Returns false when the rig has no leg bones.
   */
  footWorld(side: 0 | 1, out: Vector3): boolean {
    const rig = this.rig;
    const bone = side === 0 ? rig?.footL : rig?.footR;
    if (!bone) return false;
    bone.updateWorldMatrix(true, false);
    const e = bone.matrixWorld.elements;
    out.set(e[12] ?? 0, e[13] ?? 0, e[14] ?? 0);
    return true;
  }

  aimPitchInfo() {
    const rig = this.rig;
    const base = {
      on: this.aimPitchOn,
      pitch: +this.aimPitch.toFixed(4),
      leanDeg: null as number | null,
      chestDeg: null as number | null,
    };
    if (!rig?.head || !rig.hips) return base;
    rig.hips.updateWorldMatrix(true, false);
    const h = rig.head.getWorldPosition(this.qaHead);
    const local = this.qaHips.copy(h).applyMatrix4(this.qaInv.copy(rig.hips.matrixWorld).invert());
    base.leanDeg = +((Math.atan2(local.z, local.y) * 180) / Math.PI).toFixed(2);
    // The spine chain is a curve, so the hips→head chord under-reports the
    // joint sum. `chestDeg` reads the top spine bone's OWN axis in world space:
    // for an upright rig that is world up, and every degree of pitch shows up
    // one-for-one in it.
    if (rig.spine2) {
      rig.spine2.updateWorldMatrix(true, false);
      const v = this.qaUp.set(0, 1, 0).applyQuaternion(rig.spine2.getWorldQuaternion(this.qaQuat));
      base.chestDeg = +((Math.atan2(v.z, v.y) * 180) / Math.PI).toFixed(2);
    }
    return base;
  }

  /** Equip a weapon GLB by type (carbine/rifle/smg/shotgun). */
  setWeapon(type: string) {
    if (!WEAPON_SIZE[type]) type = 'carbine';
    // P171: while the "lower the old gun" phase is running, the gun in the
    // hands belongs to the ANIMATION, not to the type the authority already
    // switched to. The swap's own boundary calls back in here a moment later.
    if (this.switchOn && this.switchPhaseOut && type === this.switchTo) return;
    if (this.weaponType === type && this.weaponAnchor) return;
    this.weaponType = type;
    if (!this.built) return;
    this.buildWeapon(type);
  }

  /**
   * P176: show/hide the held gun without touching its mount. The swap hides the
   * outgoing rifle a beat before the boundary and reveals the incoming one a
   * beat after, so the hand-over is not both guns trading places in one frame.
   */
  private setGunVisible(on: boolean) {
    this.gunHidden = !on;
    if (this.weaponAnchor) this.weaponAnchor.visible = on;
  }

  /**
   * Start the animated swap to `type` (P171). Returns false when it cannot run
   * — already swapping, dead, or the swap clips are missing — so the caller
   * falls back to an instant mesh swap instead of doing nothing.
   */
  startSwitch(type: string): boolean {
    if (!WEAPON_SIZE[type] || type === this.weaponType) return false;
    if (this.dead || this.switchOn) return false;
    if (!this.rig?.switchOut || !this.rig?.switchIn) return false;
    this.switchOn = true;
    this.switchPhaseOut = true;
    this.switchTo = type;
    this.switchLeft = SWITCH_OUT_SECONDS;
    return true;
  }

  setDead(dead: boolean) {
    if (this.dead === dead) return;
    this.dead = dead;
    if (dead) {
      this.deathHold = DEATH_HOLD;
      // P171: a swap in flight must not outlive the body — the death clip owns
      // the spine/arms now, and a clamped swap layer would keep fighting it.
      this.switchOn = false;
      this.switchPhaseOut = false;
      this.switchLeft = 0;
      this.switchUpper?.fadeOut(0.08);
      this.switchUpper = null;
      // P176: dying mid-swap must not leave the corpse (and the respawn after
      // it) holding an invisible rifle.
      this.setGunVisible(true);
      // A dead body must not inherit the last frame's aim/twist: both are
      // additive writes AFTER mixer.update, so they would bend the fall pose
      // (spine/hips) even though the death clip owns those bones now.
      this.twist = 0;
      this.aimPitch = 0;
      // A dropped torch stops lighting the scene the moment the body drops.
      this.applyTorch();
      this.group.visible = this.visible;
      if (this.rig?.death) {
        this.rig.death.reset().setLoop(LoopOnce, 1).play();
        this.rig.death.clampWhenFinished = true;
        this.rig.death.fadeIn(0.08);
        this.rig.active.fadeOut(0.1);
        this.rig.active = this.rig.death;
      } else {
        this.group.visible = false;
      }
    } else {
      this.deathHold = 0;
      this.group.visible = this.visible;
      // Respawn relights the torch if its owner still wants it on.
      this.applyTorch();
      if (this.rig) {
        this.rig.death?.stop();
        this.rig.active = this.rig.idle;
        this.rig.idle.reset().fadeIn(0.2).play();
      }
    }
  }

  triggerFire(cooldown = 0) {
    this.kick = 1;
    // The flash envelope starts here; its position/orientation are refreshed
    // every frame in syncMuzzleFlash from the crown marker's current pose.
    // P436b: no flash while the scope hides the body — a bare burst floating
    // in front of the lens reads as a bug, and the body meshes are gone anyway.
    if (!this.bodyHidden) this.muzzleFx.fire();
    // Hold the fire pose for a whole weapon cycle: with a slow weapon the gap
    // between rounds is longer than the recoil pulse, which would drop a moving
    // shooter back onto the walk clip between shots.
    this.shootHold = Math.max(SHOOT_HOLD, cooldown * 1.15);
    // Recoil clip is shorter than the fire interval, so each trigger press
    // restarts it instead of letting it clamp on the last frame.
    this.fireRestart = true;
  }

  setReloading(active: boolean, duration: number) {
    if (active) {
      this.reloadHold = duration;
      this.reloadDur = Math.max(0.5, duration);
    } else {
      this.reloadHold = 0;
    }
  }

  // ---- P146: chest flashlight ------------------------------------------------

  /** Toggle this avatar's chest torch. The state itself is authoritative-lite:
   *  it rides the input uplink, the server echoes it in the snapshot, and every
   *  client renders every avatar's light from that flag. Dead bodies go dark
   *  (see applyTorch) and relight on respawn without a new toggle. */
  setTorch(on: boolean) {
    if (this.torchWanted === on) return;
    this.torchWanted = on;
    if (this.built) {
      if (!this.torchBuilt) this.buildTorch();
      this.applyTorch();
    }
  }

  /** Chest rig: the spot (real shadows) plus the additive beam cone. Both hang
   *  off one anchor that setPose pitches with the aim. P150d: the anchor is
   *  parented to the chest bone (spine2) when the skeleton is available, so
   *  the light rides the chest through every clip, lean and twist; on the
   *  capsule fallback it stays a fixed body-frame offset. */
  private buildTorch() {
    if (this.torchBuilt) return;
    this.torchBuilt = true;
    const anchor = new Group();
    anchor.position.set(torchMount.x, torchMount.y, torchMount.z);
    const spot = new SpotLight(TORCH_COLOR, 0, Number(torchRange.value), Number(torchAngle.value), 0.5, 1.6);
    // P187: `new SpotLight()` starts at (0, 1, 0) — THREE copies DEFAULT_UP into
    // the position so a bare light shines down from above. Setting only
    // `position.z` therefore left the lamp ONE METRE above the beam apex, which
    // also skews the axis by 4° (target sits at z=-14). That is the whole reason
    // the pool and the cone never coincided: every earlier round tuned the cone,
    // and the cone was right — the LIGHT was displaced. Set all three.
    // P178: the light and the volumetric cone still share ONE origin, otherwise
    // the cone is translated along the axis relative to the light's boundary cone
    // and every radius ends up compared against the wrong distance.
    spot.position.set(0, 0, TORCH_BEAM_Z);
    spot.castShadow = true;
    spot.shadow.mapSize.set(512, 512);
    spot.shadow.camera.near = 0.3;
    spot.shadow.camera.far = Number(torchRange.value);
    spot.shadow.bias = -0.0006;
    // P210b: the holder must not cast a shadow from their own chest torch —
    // the light sits ON the body, so its shadow map sees the body at
    // near-zero distance and paints a huge dark blob ahead. The override is
    // per-light (same channel the CSM uses for the sun); meshes already
    // collected by build()/buildCapsule() are handed to the node.
    const selfShadow = new SelfShadowNode(spot);
    for (const m of this.selfShadowMeshes) selfShadow.own(m);
    this.selfShadow = selfShadow;
    (spot.shadow as unknown as { shadowNode: SelfShadowNode }).shadowNode = selfShadow;
    const target = new Object3D();
    target.position.set(0, 0, -14);
    spot.target = target;
    // P174: the cone is optional — see TORCH_BEAM_VISUAL. Hiding it does not
    // touch the spot light (ground pool, shadows) or the flare, so the torch
    // still reads: bright pool where it points, glare when you look into it.
    const showBeam = TORCH_BEAM_VISUAL || torchFxKeep?.has('beam') === true;
    const beam = showBeam ? new Mesh(TORCH_BEAM_GEO, torchBeamMat) : null;
    if (beam) {
      // P149/P178: the apex sits at the chest surface — the cone must READ as
      // emanating from the body, and the first few centimetres are swallowed by
      // the chest mesh's depth test. Kept in sync with the SpotLight origin so
      // cone and light share the same apex.
      beam.position.z = TORCH_BEAM_Z;
      beam.renderOrder = 5;
    }
    // Official WebGPU lens flare (P150c): main glow at the lens + the
    // official ghost chain. Element sizes are mutated per frame in
    // updateTorchGlare; the addon's own framebuffer occlusion probe handles
    // terrain/body hiding.
    const flare = new LensflareMesh();
    // P166: the addon IS a Mesh whose geometry is a -1..1 unit quad and whose
    // own material is MeshBasicNodeMaterial({ opacity: 0, transparent: true }).
    // Under WebGPURenderer that constructor `opacity` never reaches the alpha,
    // so the placeholder drew as a SOLID 2 m white slab riding the chest —
    // the "blue-grey rectangle glued in front of the avatar" the user has
    // reported since P150c (and why every beam fix missed it: the wedge/rect
    // is not the cone). Only the addon's internal element pass (material1a/1b
    // -> FBO, material2 -> additive elements) matters; make the placeholder
    // write nothing at all. Keyed off positionLocal so no depth/color leak.
    const flareMat = flare.material as MeshBasicNodeMaterial;
    flareMat.opacityNode = float(0);
    flareMat.colorWrite = false;
    flareMat.depthWrite = false;
    flareMat.depthTest = false;
    const flareMain = new LensflareElement(flareTexMain, 0, 0, new Color(TORCH_FLARE_COLOR));
    flare.addElement(flareMain);
    const flareGhosts = TORCH_FLARE_GHOSTS.map(([size, dist]) => {
      const el = new LensflareElement(flareTexGhost, 0, dist, new Color(TORCH_FLARE_COLOR));
      flare.addElement(el);
      return { el, base: size };
    });
    // P206: the glow rides the EMITTER — the same local point the spot and the
    // beam apex sit at (0, 0, TORCH_BEAM_Z). At the anchor origin it drew 12 cm
    // in FRONT of the cone's start, which read as the flare floating ahead of
    // the beam (user report: 光锥起点和炫光位置不一致). The spot itself has
    // always lived at this point, so cone, pool and glow now share one origin.
    flare.position.set(0, 0, TORCH_BEAM_Z);
    anchor.add(spot, target, flare);
    if (beam) anchor.add(beam);
    anchor.visible = true;
    this.torchAnchor = anchor;
    this.torchSpot = spot;
    // P208: soldiers light themselves from the registry MINUS this spot —
    // registering it here bumps the version so every avatar's private
    // LightsNode rebuilds on its next setPose poll.
    registerLight(spot);
    this.torchBeam = beam;
    this.torchFlare = flare;
    this.flareMain = flareMain;
    this.flareGhosts = flareGhosts;
    // P150d: ride the chest bone when the skeleton exists; otherwise (capsule
    // / model still loading) fall back to the fixed body-frame offset.
    if (!this.attachTorchToChest()) this.body.add(anchor);
  }

  /** P150d: parent the torch anchor under the chest bone (spine2). The bone's
   *  animated local frame is never used directly — instead the anchor sits in
   *  a correction group whose transform is derived from the BIND-pose capture
   *  (torchRestMat, taken in buildRig before the mixer's first write) applied
   *  to the chest point, so the anchor keeps BODY-frame axes (−Z forward, +Y
   *  up) at the sternum whatever pose the avatar was in when the torch was
   *  built. Returns false when there is no skeleton/capture yet. */
  private attachTorchToChest(): boolean {
    const anchor = this.torchAnchor;
    if (!anchor || !this.torchRestValid) return false;
    if (this.torchCorr) return true; // already riding the chest
    const bone = this.rig?.spine2;
    if (!bone) return false;
    const m = this.rigTmpMat
      .makeTranslation(torchMount.x, torchMount.y, torchMount.z)
      .premultiply(this.torchRestMat);
    const corr = new Group();
    m.decompose(corr.position, corr.quaternion, this.torchTmpScale);
    // P159: torchRestMat is the group->chest change of basis, so its scale is
    // M_TO_UNITS (100) — the chest-local frame is centimetres. The decompose
    // therefore yields scale 100 and corr MUST keep it: the metre-authored
    // torch rig (m-sized beam / spot target) rides the 0.01 bone chain, so it
    // needs exactly ×100 to land back at real metres. P150f forced 1, which
    // was correct for the older world-frame capture but under P150l's
    // change-of-basis capture it shrank the whole rig to ~1/100 — the beam
    // read as a few centimetres and the spot died on the sternum. Position
    // and rotation are unaffected (corr.scale only scales children).
    corr.scale.setScalar(M_TO_UNITS);
    // The anchor itself stays body-frame at the chest point (P150b writes its
    // rotation.x per frame; bone-local axes would pitch on the wrong axis).
    anchor.position.set(0, 0, 0);
    anchor.quaternion.identity();
    anchor.rotation.set(0, 0, 0);
    corr.add(anchor);
    bone.add(corr);
    this.torchCorr = corr;
    this.torchVersion = torchMount.version;
    return true;
  }

  /** P150l: re-apply `torchMount` to an already-built torch (debug sliders).
   *  Same two cases as the build path: riding the chest bone → recompose the
   *  correction group from the captured bind frame; capsule fallback → the
   *  anchor keeps a plain body-frame offset. */
  private applyTorchMount() {
    this.torchVersion = torchMount.version;
    const anchor = this.torchAnchor;
    if (!anchor) return;
    if (this.torchCorr) {
      const m = this.rigTmpMat
        .makeTranslation(torchMount.x, torchMount.y, torchMount.z)
        .premultiply(this.torchRestMat);
      m.decompose(this.torchCorr.position, this.torchCorr.quaternion, this.torchTmpScale);
      this.torchCorr.scale.setScalar(M_TO_UNITS); // P159, see attachTorchToChest
    } else if (anchor.parent === this.body) {
      anchor.position.set(torchMount.x, torchMount.y, torchMount.z);
    }
  }

  /** P150f/P183: aim-exact torch orientation. The chest bone carries whatever
   *  the current clip + twist + pitch shares left in it, so a beam that merely
   *  rode the bone points where the ANIMATION looks, not where the player
   *  aims. This overrides the anchor's WORLD orientation directly — position
   *  still rides the chest bone: the beam points at the crosshair's hit point
   *  ONLY while the tactical stance is on (P184); otherwise it rides the body
   *  heading, level. Runs after the mixer in setPose;
   *  the exponential smoothing tilts the beam without snapping. */
  private syncTorchAim(dt: number, aimTarget: Vector3 | null = null) {
    const anchor = this.torchAnchor;
    if (!anchor) return;
    // P197: the range slider must be live even when the torch state does not
    // change. applyTorch() only runs on on/off/death transitions, so syncing
    // there left the pool at the old distance while the shaft (published every
    // frame) already moved — the exact pool/cone drift this project keeps
    // fighting. This runs every frame for every avatar.
    if (this.torchSpot) {
      const range = Number(torchRange.value);
      if (this.torchSpot.distance !== range) {
        this.torchSpot.distance = range;
        this.torchSpot.shadow.camera.far = range;
        this.torchSpot.shadow.camera.updateProjectionMatrix();
      }
      // P199: same reasoning for the half-angle. `angle` is a plain number, and
      // three derives the shadow camera's fov from it inside
      // SpotLightShadow.updateMatrices, so there is nothing to rebuild by hand.
      const angle = Number(torchAngle.value);
      if (this.torchSpot.angle !== angle) this.torchSpot.angle = angle;
      // P338: same per-frame treatment for the flux. Death and the torch switch
      // are folded in here too, so the pool still goes dark on the same tick.
      const want = this.torchWanted && !this.dead
        ? Number(torchIntensity.value) * torchAdaptLevel
        : 0;
      if (this.torchSpot.intensity !== want) this.torchSpot.intensity = want;
    }
    // Solving the angle from the LAMP to the hit point (instead of copying the
    // camera pitch) is what makes the AIMED pool exact: the camera sits on a
    // boom behind and ~0.4 m above the chest, so a parallel beam would still
    // paint the surface a third of a metre off the crosshair.
    //
    // Sign: this codebase's `controls.pitch` is positive looking DOWN (see the
    // gyro write in main.ts), and a positive torchPitch tips the -Z beam UP
    // about +X. `atan2(dy, horizontal)` is already +up.
    // P184: TWO regimes, and the gate matters.
    //   aiming (tactical stance) → point at the crosshair's HIT POINT, with yaw
    //       AND pitch solved from the LAMP's own position so the pool lands on
    //       the reticle. In ADS the camera sits close to the sight axis, so the
    //       residual is negligible.
    //   otherwise → ride the BODY heading, level. This is the user's spec: the
    //       chest lamp is a chest light, not a laser. Pointing it at the
    //       crosshair while walking was wrong for a measurable reason — the
    //       camera hangs 0.6 m to the right and 0.4 m above the chest, so the
    //       lamp-to-crosshair ray swings up to ~30° sideways, and that angular
    //       error is fixed while the lateral miss it paints grows as the
    //       surface gets closer: exactly the "the nearer the tree, the bigger
    //       the offset" report.
    let want = 0;
    let wantYaw: number | null = null;
    if (this.aiming && aimTarget) {
      anchor.updateWorldMatrix(true, false);
      anchor.getWorldPosition(this.vBeamOrigin);
      const dx = aimTarget.x - this.vBeamOrigin.x;
      const dy = aimTarget.y - this.vBeamOrigin.y;
      const dz = aimTarget.z - this.vBeamOrigin.z;
      const horiz = Math.hypot(dx, dz);
      // Below this the target is essentially inside the lamp: the angle is
      // meaningless and the beam would flip. Fall back to the body heading.
      if (horiz > 0.15) {
        const d = Math.hypot(horiz, dy) || 1;
        want = Math.max(-1.15, Math.min(1.15, Math.asin(Math.max(-1, Math.min(1, dy / d)))));
        // Same convention as the aim ray in combat.js: forward = (-sin y,0,-cos y).
        wantYaw = Math.atan2(-dx, -dz);
      }
    }
    if (wantYaw === null) {
      this.group.updateWorldMatrix(true, false);
      // qTorchTilt is scratch here; it is overwritten with the real tilt below.
      this.group.getWorldQuaternion(this.qTorchTilt);
      this.vBeamDir.set(0, 0, -1).applyQuaternion(this.qTorchTilt);
      wantYaw = Math.atan2(-this.vBeamDir.x, -this.vBeamDir.z);
      want = 0;
    }
    this.torchPitch += (want - this.torchPitch) * (1 - Math.exp(-dt * 10));
    // Desired world orientation: yaw, then pitch about the YAWED body's own
    // right axis — the FPS YXZ convention the camera itself uses. P150g fix:
    // tilting about WORLD X (premultiply) under-pitches by asin(|z|·sin a):
    // yaw 0.7 → 0.32 rad instead of 0.425, and a body facing ±90° got ZERO
    // pitch (the beam's world-z component vanishes). Multiply composes the
    // tilt in the yawed local frame, so the pitch is exact at any heading.
    // The yaw is the aim heading while the tactical stance is on, else the
    // body's own heading (P184 — remotes and the degenerate look-straight-down
    // case fall into the same branch).
    this.qTorchYaw.setFromAxisAngle(UP, wantYaw);
    this.qTorchTilt.setFromAxisAngle(RIGHT, this.torchPitch);
    this.qTorchYaw.multiply(this.qTorchTilt);
    // Write it back as a LOCAL rotation that cancels the parent chain
    // (corr + bones + facing), so the anchor ends up at the desired world
    // orientation while its position keeps riding the chest bone. Works for
    // any parent (the chest corr, or the pre-rig body fallback).
    const parent = anchor.parent;
    if (parent) {
      this.worldQuatOf(parent, this.qTorchChain);
      anchor.quaternion.copy(this.qTorchChain.invert().multiply(this.qTorchYaw));
    }
    if (this.withLight && TORCH_BEAM_SCREENSPACE) this.publishTorchBeam();
    else this.syncTorchBeamLength();
  }

  /** P181: hand the live cone to the composite — world space, metres, and the
   *  SAME apex/axis/half-angle the SpotLight carries. That identity is the whole
   *  point: shaft and light pool are one cone by construction, so they can no
   *  longer drift the way a separately-placed mesh always did. */
  private publishTorchBeam() {
    const anchor = this.torchAnchor;
    if (!anchor) return;
    anchor.updateWorldMatrix(true, false);
    // P187: the apex is the anchor's LOCAL (0, 0, TORCH_BEAM_Z) — byte-for-byte
    // the point `spot.position` sits at. The old `origin + dir*TORCH_BEAM_Z`
    // looked equivalent but was not: `dir` is -Z, so the shaft started 12 cm in
    // FRONT of the lamp while the lamp sat 12 cm behind the anchor. Local space
    // removes the sign question entirely.
    this.vBeamOrigin.set(0, 0, TORCH_BEAM_Z);
    anchor.localToWorld(this.vBeamOrigin);
    anchor.getWorldQuaternion(this.qTorchWorld);
    this.vBeamDir.set(0, 0, -1).applyQuaternion(this.qTorchWorld);
    const on = this.torchWanted && !this.dead && torchFxOn('beam');
    const b = torchBeamWorld;
    b.on = on;
    if (!on) {
      b.gain = 0;
      b.dustGain = 0;
      // P209: reset the throttle so the FIRST frame the torch comes back gets a
      // fresh axial hit instead of the stale length from before it went off.
      this.beamLenFrame = 0;
      return;
    }
    // One-shot build stamp. There is no way to tell a stale bundle from a real
    // regression by looking at the frame, and this project has already burned
    // two rounds on "my fix changed nothing" when the browser was running old
    // JS — so the console line is the cheap ground truth.
    if (!beamStamped) {
      beamStamped = true;
      console.info('[P181] screen-space torch beam active — the mesh cone is OFF for the local avatar');
    }
    b.ax = this.vBeamOrigin.x;
    b.ay = this.vBeamOrigin.y;
    b.az = this.vBeamOrigin.z;
    b.dx = this.vBeamDir.x;
    b.dy = this.vBeamDir.y;
    b.dz = this.vBeamDir.z;
    // P197: the shaft must end where the spot's own distance window closes —
    // one scalar with the light and the shadow camera (see applyTorch).
    // P209: ...but never PAST the first thing the light actually hits. The
    // spot's shadow map already darkens the pool behind a trunk or rock, so a
    // shaft that kept going read as the beam passing through it. One raycast
    // per 3rd frame (50 ms lag, same throttle the mesh cone always had); the
    // cutoff taper inside torchBeam() fades the shaft into the occluder.
    if ((this.beamLenFrame++ % 3) === 0) {
      const range = Number(torchRange.value);
      const hit = torchAxisHit(this.vBeamOrigin, this.vBeamDir, range);
      // P346: clamp to the range. `castSegment` returns the raw hit distance and
      // can overshoot the segment it was asked about, so a ridge 120 m out was
      // handing the shaft a 120 m `len` while the SpotLight's `distance` — and
      // therefore the ground pool — still died at 60 m. The cutoff taper is
      // built from `len`, so the shaft kept glowing over ground the light could
      // not reach: exactly the P186 mismatch terrafront fixed by taking both
      // numbers off the same light.
      this.beamAxialLen = hit >= 0 ? Math.max(1.2, Math.min(hit, range)) : range;
    }
    b.len = this.beamAxialLen;
    // P199: the composite solution must be the same cone the spot clips with,
    // so the half-angle rides the same live uniform (tan, not the angle: the
    // shader builds its quadratic from tan²).
    b.tan = Math.tan(Number(torchAngle.value));
    // The same three multipliers the mesh material applies, kept on the CPU
    // side now: eye adaptation, the hard daylight gate (a shaft is physically
    // invisible in daylight), and the aerial-fog medium.
    const dayGate = Math.max(0, Math.min(1, (torchAdaptLevel - 0.10) / 0.35));
    const dust = TORCH_BEAM_DUST_MIN
      + (1 - TORCH_BEAM_DUST_MIN) * Math.min(1, torchAirDust.value);
    const medium = torchAdaptLevel * dayGate * dust;
    b.gain = medium * Number(torchBeamGain.value);
    b.dustGain = medium * Number(torchDustGain.value);
  }

  /** P180: size the cone to where the beam actually lands.
   *
   *  A fixed-length cone lies on slopes: the light's footprint creeps up the
   *  hillside while the cone still ends in mid-air 12 m out, which the user
   *  reads as "the beam and the lit area are in the wrong place". Scaling the
   *  mesh to the first surface hit keeps two invariants at once: the half-angle
   *  is untouched, so the cone surface still coincides with the spot's boundary
   *  cone (P178), and the cone terminates on the surface instead of in the air.
   *
   *  P209: the march is now castSegment — trunks and rocks truncate the cone
   *  exactly like the terrain did, matching the analytic shaft (publishTorchBeam
   *  runs the same ray) and the spot's own shadow map. The old heightfield-only
   *  march is exactly why a mesh cone kept glowing through a tree it pointed at.
   *
   *  Throttled to every 3rd frame — at 60 Hz the lag is 50 ms and the hit moves
   *  smoothly, so the scale never pops; the cast costs ~15 rayGround samples
   *  plus a 2D reject per obstacle volume, which is not free on every avatar. */
  private syncTorchBeamLength() {
    const beam = this.torchBeam;
    const anchor = this.torchAnchor;
    if (!beam || !anchor || !beam.visible) return;
    if ((this.beamLenFrame++ % 3) !== 0) return;
    anchor.getWorldPosition(this.vBeamOrigin);
    this.vBeamDir.set(0, 0, -1).applyQuaternion(this.qTorchYaw);
    const o = this.vBeamOrigin;
    const d = this.vBeamDir;
    // start the march at the CONE APEX (P178: same origin as the spot), not at
    // the anchor — otherwise every hit distance is 12 cm long and the cone's
    // tip pokes slightly past the surface. P187: the apex sits at local +Z
    // (behind the anchor along the beam), hence the minus sign.
    o.addScaledVector(d, -TORCH_BEAM_Z);
    // P197: same throw as the spot / analytic cone. The old fixed 16 m let a
    // longer-range spot pool glow past where the mesh shaft stopped.
    const throwDist = Number(torchRange.value);
    // P209: terrain AND obstacles; -1 = the axis reaches the throw clear.
    const hit = torchAxisHit(o, d, throwDist);
    // keep the cone a sane stub when the axis hit is right at the feet
    this.beamLen = hit >= 0 ? Math.max(1.2, hit) : throwDist;
    const k = this.beamLen / TORCH_BEAM_LEN;
    // P199: the geometry's radius is baked for TORCH_ANGLE, so the live angle is
    // applied as a RADIAL scale. Non-uniform is correct here, not a shortcut:
    // the cone surface is exactly the scaled surface, and three's normal matrix
    // (inverse transpose of the model-view 3x3) maps the normals onto the new
    // cone, so `normalView.z` — the rim feather — stays truthful. Uniform scale
    // would change the length instead of the opening.
    const radial = Math.tan(Number(torchAngle.value)) / Math.tan(TORCH_ANGLE);
    beam.scale.set(k * radial, k * radial, k);
    torchBeamScaleU.value = k;
  }

  /** Off = intensity 0, never `visible = false`: the WebGPU renderer rebuilds
   *  its lighting pipeline whenever the light set changes, and a toggle hitch
   *  on a cosmetic feature is exactly the failure this comment exists to
   *  prevent. A corpse's torch goes dark and relights on respawn. */
  private applyTorch() {
    const on = this.torchWanted && !this.dead;
    // P150j: constant lamp × eye adaptation — the pool's contrast against
    // ambient drops smoothly with daylight (Weber); see the torchAdapt note.
    // P338: BOTH the lamp's range and its intensity moved to `syncTorchAim`
    // (per-frame). This method only fires on state transitions, which froze
    // those two at whatever the slider read when the torch last toggled.
    if (this.torchBeam) {
      // P339: the local avatar uses the same mesh cone as the remotes now —
      // `TORCH_BEAM_SCREENSPACE` is false because the composite was never
      // ported (see the constant). Kept as a switch, not a comment, in case the
      // screen-space path ever comes back.
      // P436: bodyHidden (scope) hides the beam/flare with the rest of the
      // meshes — the SpotLight stays, only the visuals go.
      const useMesh = !(this.withLight && TORCH_BEAM_SCREENSPACE);
      this.torchBeam.visible = on && torchFxOn('beam') && useMesh && !this.bodyHidden;
    }
    if (this.torchFlare) this.torchFlare.visible = on && torchFxOn('flare') && !this.bodyHidden;
  }

  /** P150c: per-frame glare math — called by main.ts with the live camera for
   *  every avatar whose torch is lit. The flare hangs off the anchor so the
   *  addon tracks the lens; only the element sizes (and thus glare strength)
   *  are driven here. */
  updateTorchGlare(camera: Camera, dt: number) {
    const flare = this.torchFlare;
    const anchor = this.torchAnchor;
    if (!flare || !anchor || !flare.visible) {
      this.glareLevel = 0;
      return;
    }
    const t = glareTemps;
    anchor.updateWorldMatrix(true, false);
    // P206: the lens is the EMITTER point (local 0,0,TORCH_BEAM_Z) — the same
    // point the flare itself hangs at now. The old anchor-origin read made
    // align/facing measure a point 12 cm ahead of the actual emitter, so the
    // glare's view gates were computed slightly off the light.
    t.lens.set(0, 0, TORCH_BEAM_Z);
    anchor.localToWorld(t.lens);
    camera.getWorldPosition(t.cam);
    camera.getWorldDirection(t.fwd);
    const dx = t.lens.x - t.cam.x;
    const dy = t.lens.y - t.cam.y;
    const dz = t.lens.z - t.cam.z;
    const d = Math.hypot(dx, dy, dz) || 0.001;
    // How dead-centre the lens sits on screen (1 = exactly on the crosshair).
    const align = Math.max(0, (dx * t.fwd.x + dy * t.fwd.y + dz * t.fwd.z) / d);
    // The lens must point back at the camera — beam is the anchor's -Z.
    anchor.getWorldQuaternion(t.quat);
    t.beam.set(0, 0, -1).applyQuaternion(t.quat);
    const facing = Math.max(0,
      (t.cam.x - t.lens.x) * t.beam.x +
      (t.cam.y - t.lens.y) * t.beam.y +
      (t.cam.z - t.lens.z) * t.beam.z) / d;
    // P150i: saturate inside 6 m, then fall off shallowly — the old 3.5/d
    // made a 30 m torch glare only 12%, nothing like a night point source.
    const distAtt = d <= 6 ? 1 : Math.pow(6 / d, 0.7);
    // P150j: eye adaptation — the same glare reads far weaker at noon.
    // P196: glare is the ONE torch effect that must not vanish in daylight:
    // a camera sees the emitter itself even when the eye cannot resolve the
    // shaft or the pool. Replace the beam's hard dayGate (0 at noon) with a
    // floor: dayFactor rises 0 -> 1 as adapt goes 0.08 -> 0.45, and glare gets
    // mix(flareDayFloor, 1, dayFactor) instead of dayFactor × dayGate.
    const dayGate = Math.max(0, Math.min(1, (torchAdaptLevel - 0.10) / 0.35));
    // dayGate is 0 for the whole daylit half of the clock and 1 at night, so it
    // is exactly the weight for "how much daylight floor to replace". Night is
    // untouched (glareAdapt = 1); floor=0 restores the old hard gate verbatim.
    const floor = Number(torchFlareDayFloor.value);
    const glareAdapt = floor + (1 - floor) * dayGate;
    const glare = Math.pow(align, TORCH_GLARE_ALIGN_POWER)
      * facing * distAtt * glareAdapt;
    this.glareLevel += (glare - this.glareLevel) * (1 - Math.exp(-dt * 14));
    // The addon reads element.size every frame, so scaling the sizes IS the
    // gate — 0 hides the element completely.
    if (this.flareMain) this.flareMain.size = TORCH_FLARE_BASE_MAIN * this.glareLevel;
    for (const g of this.flareGhosts) g.el.size = g.base * this.glareLevel;
  }

  /**
   * Round launch origin — and the flash is drawn at exactly this point.
   *
   * With the weapon GLB loaded this is the real crown marker inside the gun
   * (MUZZLE_TIPS[type]): it follows the hand through every pose, so a walking shooter's
   * spark and tracer ride the barrel instead of hovering at a fixed body offset
   * (P130's symptom). P218: the server used to fire from a fixed body offset
   * (`combat.js muzzlePoint`) that sat 26-37 cm beside this point; it now uses
   * this crown via the client's 30 Hz uplink, with the fixed offset kept only
   * as a validated fallback.
   */
  getMuzzleWorld(out: Vector3): Vector3 {
    if (this.muzzleNode) {
      // getWorldPosition composes the ancestor chain on demand, so this is
      // current-frame even when called before the scene graph update.
      return this.muzzleNode.getWorldPosition(out);
    }
    const yaw = this.group.rotation.y;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    return out.set(
      this.group.position.x + rx * muzzleOffset.right + fx * muzzleOffset.fwd,
      this.group.position.y + muzzleOffset.up,
      this.group.position.z + rz * muzzleOffset.right + fz * muzzleOffset.fwd,
    );
  }

  /** The crown marker's world point, converted into the group-local frame the
   *  flash lives in — and the marker's world quaternion, converted the same
   *  way, so the fx frame's -Z rides the barrel exactly (including pitch)
   *  wherever the hand carries it. Falls back to the body-frame offset and a
   *  straight-ahead barrel without a weapon. */
  private flashPt = new Vector3();
  private readonly fxQuat = new Quaternion();
  private readonly groupQuat = new Quaternion();

  private syncMuzzleFlash(dt = 0) {
    const fx = this.muzzleFx.group;
    if (this.muzzleNode) {
      this.muzzleNode.getWorldPosition(this.flashPt);
      this.group.worldToLocal(this.flashPt);
      fx.position.copy(this.flashPt);
      // fx world rotation = muzzle world rotation: its -Z is the bore axis.
      this.muzzleNode.getWorldQuaternion(this.fxQuat);
      this.group.getWorldQuaternion(this.groupQuat).invert();
      fx.quaternion.copy(this.groupQuat).multiply(this.fxQuat);
    } else {
      fx.position.set(muzzleOffset.right, muzzleOffset.up, -muzzleOffset.fwd);
      fx.quaternion.identity();
    }
    this.muzzleFx.update(dt);
  }

  /**
   * @param yaw World heading of the body. The caller decides what that means:
   *   the travel direction while walking, the aim direction while shooting.
   * @param moveRel Travel direction minus `yaw`, radians (0 when the body is
   *   already walking where it goes). While the body is pinned to the crosshair
   *   this is what turns the legs under it — see updateTwist.
   */
  /**
   * Unwrapped stride phase of the clip that currently owns the legs, in cycles
   * (1 = one full gait cycle = two steps). The camera bobs against this so its
   * dips land on the footfalls; a free-running sine would slowly drift out of
   * step with the animation, which reads as a floating camera.
   *
   * Unwrapped on purpose: the raw clip time wraps every loop and jumps whenever
   * the gait switches (walk <-> aim walk <-> the layered legs), so the delta is
   * taken modulo one cycle and accumulated instead.
   */
  legCycles = 0;

  setPose(x: number, y: number, z: number, yaw: number, speed: number, dt: number, pitch = 0, moveRel = 0, aimTarget: Vector3 | null = null) {
    if (!this.built) this.build();
    this.group.position.set(x, y, z);
    this.group.rotation.y = yaw;
    // P150b/P150f: the torch's per-frame ORIENTATION is applied after the
    // mixer (syncTorchAim, bottom of setPose) — see there for why.
    // Panel tuning reaches every avatar (including remotes) through this one
    // version check; it costs a comparison per frame and nothing else.
    // P157: per-weapon rigs — an avatar only re-applies when ITS gun's rig
    // changed, so tuning the SMG in the panel never wakes the MK14 holders.
    if (this.rigVersion !== rigFor(this.weaponType).version) this.applyWeaponRig();
    // P150l: same pattern for the torch mount sliders.
    if (this.torchVersion !== torchMount.version) this.applyTorchMount();
    // P208: a light joining the scene (remote torch, muzzle) relights the body
    // — and its own spot landing is what stops the self-lighting in the first
    // place, so this poll is what guarantees the exclusion is up to date.
    if (this.soldierLightsVer !== lightsVersion()) this.soldierLights();

    if (this.deathHold > 0) {
      this.deathHold -= dt;
      if (this.deathHold <= 0) this.group.visible = false;
    }
    // One owner for visibility: main.ts reasserts the QA flag every frame, so
    // the corpse's timed hide has to be re-applied here rather than only on
    // the frame the timer expires.
    if (this.deathHold <= 0 && !this.dead) this.group.visible = this.visible;

    const k = 1 - Math.exp(-dt * 12);
    this.speedSmoothed += (speed - this.speedSmoothed) * k;
    const v = Math.max(0, this.speedSmoothed);
    this.shootHold = Math.max(0, this.shootHold - dt);

    this.kick *= Math.exp(-dt * 13);
    // P134b: the recoil used to pitch the WHOLE body by kick*0.05 rad. Because
    // triggerFire() snaps kick to 1, that put a 2.4 deg step on head/spine/gun
    // in a single frame — on top of the P134 aim pitch, it read as a grotesque
    // one-frame look-up in both ADS and hip fire (confirmed by replaying the
    // real GLB through the mixer). Keep the back-shift (a push, not a tilt):
    // the camera impulse (P123) and the fire clip's own recoil carry the kick.
    this.body.position.z = this.kick * 0.045;
    // NOTE: the flash position itself is synced at the END of update (after
    // animate), so it reads the pose this frame actually plays — see the tail
    // of update.

    // Backpedal: the feet travel behind the body while it keeps aiming. The
    // clip has its own backwards stride, so the pelvis twist only has to correct
    // the diagonal part (see the call below) and the clip's playback is scaled
    // to the ground speed. The 12° of hysteresis stop the clip flickering when a
    // strafe hovers on the edge.
    const backGate = this.backpedal ? BACK_ARC - 0.21 : BACK_ARC;
    this.backpedal = !!this.rig?.back && v > 0.25 && Math.abs(moveRel) > backGate;
    // Side-step band, just inside the backpedal arc. Below it a turned forward
    // walk still reads fine, so the ordinary walk keeps those angles.
    const strafeGate = this.strafing ? STRAFE_ARC - 0.21 : STRAFE_ARC;
    this.strafing = !!this.rig?.strafeL && !!this.rig?.strafeR && v > 0.25
      && !this.backpedal && Math.abs(moveRel) > strafeGate;
    this.strafeDir = this.strafing ? Math.sign(moveRel) : 0;

    if (this.rig) {
      this.animate(this.rig, v, dt);
      // Each base clip treads in a direction of its own: the walk/run and the
      // fire cycle straight ahead, the backpedal 180°, each side-step 90°. Hand
      // the twist whatever is left between that heading and the travel
      // direction — zero for a pure side-step or a straight retreat, and only
      // the diagonal remainder otherwise.
      //
      // Because the base clip changes heading at the same moment this target
      // does, the two cancel out in world space — so the value is snapped, not
      // eased. Easing it would spin the legs through half a turn on every
      // switch.
      const owner = `${this.backpedal ? 1 : 0}${this.reloadActive ? 1 : 0}`
        + `${this.switchActive ? 1 : 0}`
        + `${this.strafing ? (this.strafeDir > 0 ? 'L' : 'R') : '0'}`;
      const switched = owner !== this.clipOwner;
      this.clipOwner = owner;
      this.updateTwist(wrapPi(moveRel - this.baseYaw), dt, switched);
      // P134: after the mixer (inside animate) AND after the yaw twist, so the
      // pitch axis is the already-turned chest's local X, not the world X.
      this.updateAimPitch(pitch, dt);
    } else {
      this.animateCapsule(v, dt);
      if (this.weaponAnchor) {
        this.weaponAnchor.position.set(0.28, 1.14, -0.22);
        this.weaponAnchor.rotation.set(-pitch, 0, 0);
      }
    }
    // P150f: aim-exact torch orientation, after the mixer wrote the bones.
    // P338: this also refreshes the spot's intensity per frame — the old copy
    // here wrote `TORCH_INTENSITY` (a constant) immediately afterwards and
    // silently overwrote whatever the panel had just set. One writer only:
    // syncTorchAim, which already folds in the off/dead case.
    this.syncTorchAim(dt, aimTarget);

    // Stride phase for the camera (see `legCycles`). Read after `animate()` so
    // it is the clip that was just selected, and before anything else touches
    // the mixer.
    const active = this.rig?.active;
    if (active) {
      const dur = active.getClip().duration || 1;
      const raw = (((active.time % dur) + dur) % dur) / dur;
      let delta = raw - this.legRawPhase;
      if (delta < -0.5) delta += 1;
      else if (delta > 0.5) delta -= 1;
      this.legRawPhase = raw;
      // A blend-in can jump the phase by half a cycle; that is a legitimate
      // re-sync (the legs really did land somewhere else), so it is kept.
      this.legCycles += delta;
    }

    // Last, after the pose is settled: the spark sits on the crown marker, so
    // it must read the animation THIS frame plays, not last frame's.
    this.syncMuzzleFlash(dt);
  }


  // ------------------------------------------------------------------ glTF rig

  /**
   * P208: the LightsNode this avatar's soldier body shades with — every
   * registered light EXCEPT the avatar's own torch spot. A shoulder lamp
   * lights the world; its owner's body reads as lit only by other players'
   * torches, the sun and ambient. The registry version is polled in setPose
   * (one integer compare per frame); a rebuild happens exactly when a light
   * joins (remote torch, muzzle light) — the same rare event that already
   * rebuilds the renderer's light pipelines. Mutating the node in place keeps
   * one LightsNode identity per avatar; `needsUpdate` picks the new set up.
   */
  private soldierLights(): LightsNode {
    const ver = lightsVersion();
    if (this.soldierLightsNode === null || this.soldierLightsVer !== ver) {
      const exclude = this.torchSpot;
      const arr = registeredLights().filter((l) => l !== exclude);
      if (this.soldierLightsNode === null) {
        this.soldierLightsNode = new LightsNode().setLights(arr);
      } else {
        this.soldierLightsNode.setLights(arr);
        for (const m of this.soldierMats) m.needsUpdate = true;
        for (const m of this.weaponMats) m.needsUpdate = true;
      }
      this.soldierLightsVer = ver;
    }
    return this.soldierLightsNode;
  }

  /** P210b: collect the holder's castShadow meshes; any torch shadow node
   *  created later picks them up (and one created earlier — buildTorch runs
   *  before the rig traverse — is back-filled by its own loop). */
  private ownShadowMesh(mesh: Mesh): void {
    this.selfShadowMeshes.push(mesh);
    this.selfShadow?.own(mesh);
  }

  /** P208b: one node-material clone per shared template material, carrying the
   *  avatar's own-torch exclusion (soldierLights). `cache` dedupes within a
   *  single buildWeapon — several meshes of one gun share materials. The GLB
   *  template materials are rendered by every avatar and must never be
   *  mutated. copyMaterialSlots carries the base/normal/MR textures; the
   *  physical extras (clearcoat/ior) keep their own node class. */
  private ownTorchMaterial(
    src: Material,
    cache: Map<Material, MeshStandardNodeMaterial>,
  ): MeshStandardNodeMaterial {
    const hit = cache.get(src);
    if (hit) return hit;
    // GLTFLoader emits MeshPhysicalMaterial when a KHR extension (ior/clearcoat/
    // specular) is present — keep its node class so those extras survive.
    const c = (src as { isMeshPhysicalMaterial?: boolean }).isMeshPhysicalMaterial
      ? new MeshPhysicalNodeMaterial()
      : new MeshStandardNodeMaterial();
    copyMaterialSlots(c, src);
    sanitizeNodeCopy(c); // GLTF source has no node slots; copy() left them undefined
    // P269: weapons share the same dusk-strapped LightsNode — lift dark metal
    // cells off the clamp too (tiny; daylight direct light dwarfs it).
    applyDarkFill(c);
    c.lightsNode = this.soldierLights();
    this.weaponMats.push(c);
    cache.set(src, c);
    return c;
  }

  private build() {
    if (this.built) return;
    if (!template) {
      if (templateFailed) this.buildCapsule();
      return;
    }
    this.built = true;
    // The torch is body-frame (not bone-bound), so it works on the capsule
    // fallback too. P148: the LOCAL player's torch is built unconditionally
    // the moment the rig lands — adding a SpotLight to the scene at first-F
    // rebuilt the WebGPU lighting pipeline mid-frame, the very hitch this
    // class of comments keeps dodging. Prebuilt, the light set is stable from
    // page load and the toggle is a pure intensity write. Remote avatars stay
    // lazy (one pipeline rebuild per remote toggle, a rare event); anyone who
    // toggled before the GLB landed still builds here.
    if (this.withLight || this.torchWanted) {
      this.buildTorch();
      this.applyTorch();
    }

    const root = cloneSkeleton(template.scene);
    root.scale.setScalar(MODEL_SCALE);
    root.position.y = MODEL_GROUND_OFFSET;
    const owned = new Map<Material, Material>();
    root.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      // P210b: the holder's own torch shadow node skips these meshes.
      this.ownShadowMesh(mesh);
      // Real落影: the body must receive CSM too, or a soldier standing under a
      // tree / facing away from the sun stays uniformly lit while its own
      // ground shadow works. Geometrically self-shadowing needs this as well.
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      const src = mesh.material as MeshStandardMaterial;
      let mat = owned.get(src);
      if (!mat) {
        // P208: the body needs a REAL NodeMaterial so it can carry a per-avatar
        // lightsNode (its own torch spot must not light-pool it — WebGPU has no
        // per-light filtering). A plain clone keeps MeshStandardMaterial, whose
        // lightsNode override channel is silently ignored.
        const c = new MeshStandardNodeMaterial();
        // Textures + PBR first: `NodeMaterial.copy` alone loses them (see
        // copyMaterialSlots).
        copyMaterialSlots(c, src);
        sanitizeNodeCopy(c); // GLTF source has no node slots
        c.userData.baseColor = c.color.clone();
        c.roughness = Math.min(1, c.roughness ?? 0.9);
        c.metalness = 0;
        // The atlas now ships inside the GLB, so the tint is a wash over it.
        c.color.copy(this.tint).lerp(WHITE, TINT_MIX);
        // P269: keep the dark atlas cells from clipping to pure black at dusk.
        applyDarkFill(c);
        c.name = 'soldier';
        c.lightsNode = this.soldierLights();
        owned.set(src, c);
        this.soldierMats.push(c);
        mat = c;
      }
      mesh.material = mat;
    });

    const mixer = new AnimationMixer(root);
    const pick = (name: string) => {
      const clip = template!.clips.find((c) => c.name === name)
        ?? template!.clips.find((c) => c.name.toLowerCase().includes(name.toLowerCase()));
      return clip ? mixer.clipAction(clip) : null;
    };
    const idle = pick(CLIPS.idle);
    const aim = pick(CLIPS.aim) ?? idle;
    const aimWalk = pick(CLIPS.aimWalk) ?? idle;
    // Without anim_walk.glb the aiming walk doubles as locomotion (pre-P115
    // behaviour), so a missing optional asset never degrades the rig.
    const walk = pick(CLIPS.walk) ?? aimWalk;
    const run = pick(CLIPS.run) ?? walk;
    const fire = pick(CLIPS.fire) ?? aim;
    // P415: only the CLIP is wanted — the moving fire rides the aiming walk's
    // legs, so the whole-body action would never be played.
    const fireMoveClip = pick(CLIPS.fireMove)?.getClip() ?? fire.getClip();
    const reload = pick(CLIPS.reload) ?? aim;
    const death = pick(CLIPS.death) ?? idle;
    const back = pick(CLIPS.back);
    const strafeL = pick(CLIPS.strafeL);
    const strafeR = pick(CLIPS.strafeR);
    // P170: the swap clips are resolved at their point of use (see upperOf
    // below) instead of hoisted here — see the comment there.
    if (!idle || !walk) {
      console.warn('[avatar] soldier_v2 缺少 idle/walk，回退到胶囊占位');
      this.buildCapsule();
      return;
    }
    fire.setLoop(LoopOnce, 1);
    fire.clampWhenFinished = true;

    // Walking reload = two layers with disjoint bone sets (P114). three.js
    // BLENDS every action that writes a property (weighted average, not "last
    // one wins"), so the standing reload clip is split into an arms-and-torso
    // half and the walk cycle into a legs-and-pelvis half. Both then sit at
    // weight 1 and no bone is written twice.
    /** `clip` filtered to the pelvis+leg tracks (`legs`) or to everything else. */
    const layerClip = (clip: AnimationClip, legs: boolean) => {
      const out = clip.clone();
      out.tracks = out.tracks.filter((t) => LEG_TRACK.test(t.name) === legs);
      return out.tracks.length ? mixer.clipAction(out) : null;
    };
    const reloadUpper = layerClip(reload.getClip(), false);
    // P416: plain walk IS the aiming walk now, so its legs half has to be the
    // SAME action, not a second cut of the same clip. Two layerClips would give
    // two actions with identical tracks but independent phases — every layered
    // state (reload, swap, stowed carry) would cross-fade between two copies
    // caught mid-stride at different times, which is a new pop of its own.
    const aimWalkLegs = layerClip(aimWalk.getClip(), true) ?? aimWalk;
    const walkLegs = walk.getClip() === aimWalk.getClip()
      ? aimWalkLegs
      : (layerClip(walk.getClip(), true) ?? walk);
    const runLegs = layerClip(run.getClip(), true) ?? run;
    const strafeLegsL = strafeL ? layerClip(strafeL.getClip(), true) : null;
    const strafeLegsR = strafeR ? layerClip(strafeR.getClip(), true) : null;
    // The retreat needs the same treatment: without a legs half a reload while
    // backing up falls through to the forward walk (see the reload branch).
    const backLegs = back ? layerClip(back.getClip(), true) : null;
    if (reloadUpper) {
      reloadUpper.setLoop(LoopOnce, 1);
      reloadUpper.clampWhenFinished = true;
    }
    // P171: the swap rides the same layered scheme — arms/torso from the clip,
    // pelvis+legs from whatever gait the player is in (idle included). Both are
    // LoopOnce and clamp, so each phase holds its end pose until the next one
    // cross-fades in.
    const idleLegs = layerClip(idle.getClip(), true);
    // P170: resolve the weapon-swap clips INSIDE a helper. When they were
    // hoisted as method-scope `const switchOut = pick(...)`, the bundler
    // minifier dropped the declaration but kept the later `switchOut?` uses as
    // bare identifiers — the shipped bundle threw
    //   ReferenceError: switchOut is not defined
    // the first time buildRig ran (whole rig died, avatar fell back/invisible).
    // A declaration and its only use in one tiny scope can't be split.
    const upperOf = (name: string) => {
      const clip = pick(name);
      return clip ? layerClip(clip.getClip(), false) : null;
    };
    const switchOutUpper = upperOf(CLIPS.switchOut);
    const switchInUpper = upperOf(CLIPS.switchIn);
    for (const a of [switchOutUpper, switchInUpper]) {
      if (!a) continue;
      a.setLoop(LoopOnce, 1);
      a.clampWhenFinished = true;
    }
    // P238b: the weapon-down carry rides the plain rifle IDLE, not the
    // put-away pose (that read as "slung at the thigh" — the user wants the
    // ordinary port carry, just without the tactical stance). Measured: idle
    // holds the barrel 43° down with the muzzle at 81 cm, i.e. visibly lower
    // than `Rifle Walk`'s 21° / 117 cm, so the state still reads on screen.
    // Looping, not frozen: the idle's own breathing keeps the arms alive while
    // the legs walk (a single-key pose goes rigid mid-stride).
    const lowCarryUpper = layerClip(idle.getClip(), false);
    // P415: the moving-fire torso on its own, so it can ride the aiming walk's
    // legs (see the shooting branch in animate). Looping: the cycle keeps the
    // recoil alive for as long as the trigger is held.
    const fireUpper = layerClip(fireMoveClip, false);
    if (fireUpper) fireUpper.setLoop(LoopRepeat, Infinity);

    // P204: build the stride-gait signature for every clip the state machine
    // can step mid-stride (the walk family, sprint, the moving-fire cycle and
    // their leg halves). Each table records both ankles in the skeleton root's
    // local space across one loop — the frame the feet actually live in, hips
    // bob included; a swap between two tabled clips seeks the incoming action
    // to the pose that matches the outgoing one (strideCarryTime) instead of
    // `reset()`ing to time 0 — which is what made single shots while moving
    // snap the feet twice per click. Built on a throwaway mixer before the
    // rig's own actions start, so the pose sampled here can't leak.
    const buildStrideTable = (action: AnimationAction): Float32Array | null => {
      const ankleL = findByRe(root, FOOT_L_BONE);
      const ankleR = findByRe(root, FOOT_R_BONE);
      if (!ankleL || !ankleR) return null;
      const clip = action.getClip();
      const probe = new AnimationMixer(root);
      probe.clipAction(clip).play();
      const table = new Float32Array(STRIDE_TABLE_STEPS * 6);
      const wp = new Vector3();
      for (let i = 0; i < STRIDE_TABLE_STEPS; i++) {
        probe.setTime((i / STRIDE_TABLE_STEPS) * clip.duration);
        root.updateMatrixWorld(true);
        for (const [bone, off] of [[ankleL, 0], [ankleR, 3]] as const) {
          bone.getWorldPosition(wp);
          root.worldToLocal(wp);
          table[i * 6 + off] = wp.x;
          table[i * 6 + off + 1] = wp.y;
          table[i * 6 + off + 2] = wp.z;
        }
      }
      probe.stopAllAction();
      probe.uncacheClip(clip);
      return table;
    };
    // P416: `walk` and `aimWalk` are literally the same action now, and so are
    // their legs halves — the Set drops the duplicates instead of rebuilding an
    // identical table (the map is keyed by clip anyway).
    for (const a of new Set([walk, walkLegs, aimWalk, aimWalkLegs, run, runLegs])) {
      const table = buildStrideTable(a);
      if (table) this.strideTables.set(a.getClip(), table);
    }

    const facing = new Group();
    facing.rotation.y = MODEL_YAW;
    facing.add(root);
    this.body.add(facing);

    idle.play();
    this.rig = {
      mixer,
      idle,
      aim: aim ?? idle,
      walk: walk ?? idle,
      aimWalk: aimWalk ?? idle,
      run: run ?? idle,
      fire: fire ?? idle,
      reload: reload ?? idle,
      death: death ?? idle,
      back,
      strafeL,
      strafeR,
      reloadUpper,
      walkLegs,
      runLegs,
      aimWalkLegs,
      strafeLegsL,
      strafeLegsR,
      backLegs,
      switchOut: switchOutUpper,
      switchIn: switchInUpper,
      lowUpper: lowCarryUpper,
      fireUpper,
      idleLegs,
      active: idle,
      hand: findHand(root),
      hips: findByRe(root, HIPS_BONE),
      spine: findByRe(root, SPINE_BONE),
      spine1: findByRe(root, SPINE1_BONE),
      spine2: findByRe(root, CHEST_BONE),
      head: findByRe(root, HEAD_BONE),
      upLegL: findByRe(root, UPLEG_L_BONE),
      upLegR: findByRe(root, UPLEG_R_BONE),
      footL: findByRe(root, FOOT_L_BONE),
      footR: findByRe(root, FOOT_R_BONE),
    };
    if (!this.rig.hand) console.warn('[avatar] 未找到 mixamorigRightHand_*，枪挂点回退到固定偏移');
    // P150d: capture the chest bone's bind frame before the mixer's first
    // write, then move an already-built torch (the local player's prebuilt
    // one lands before this) onto the bone.
    const chest = this.rig.spine2;
    if (chest) {
      this.group.updateMatrixWorld(true);
      this.torchRestMat.copy(chest.matrixWorld).invert().multiply(this.group.matrixWorld);
      this.torchRestValid = true;
      this.attachTorchToChest();
    }
    this.buildWeapon(this.weaponType || 'carbine');
  }

  /** Undo last frame's additive twist/pitch before the mixer runs: a clamped
   *  action skips its tracks, so without this the layers compound. */
  private restoreOverlayBones() {
    if (!this.overlayCaptured) return;
    for (let i = 0; i < this.overlayBones.length; i++) {
      this.overlayBones[i].quaternion.copy(this.overlayBase[i]);
    }
  }

  /** Save the mixer's pristine output; the layers below then write on top. */
  private captureOverlayBones(rig: Rig) {
    const list = this.overlayBones;
    list.length = 0;
    const add = (b: Object3D | null | undefined) => { if (b) list.push(b); };
    add(rig.hips); add(rig.spine); add(rig.spine1); add(rig.spine2);
    add(rig.head); add(rig.upLegL); add(rig.upLegR);
    while (this.overlayBase.length < list.length) this.overlayBase.push(new Quaternion());
    for (let i = 0; i < list.length; i++) this.overlayBase[i].copy(list[i].quaternion);
    this.overlayCaptured = true;
  }

  /**
   * The 8-way locomotion base cut down to pelvis+legs, plus the heading its clip
   * treads along (P171). One owner for "which base does a layered upper body
   * ride on", shared by the walking reload and the weapon swap, in the same
   * order the bare locomotion uses: retreat, side-step, then forward. Anything
   * else and one direction degrades to a forward stride dragged round by the
   * twist (the moonwalk P113 removed).
   */
  private legBase(rig: Rig, speed: number): { action: AnimationAction; timeScale: number; yaw: number } {
    if (this.backpedal && rig.backLegs) {
      return {
        action: rig.backLegs,
        timeScale: strideRate(speed, BACK_STRIDE, 0.8, BACK_TIME_MAX),
        yaw: Math.PI,
      };
    }
    const sideLegs = this.strafeDir > 0 ? rig.strafeLegsL : rig.strafeLegsR;
    if (this.strafing && sideLegs) {
      const stride = this.strafeDir > 0 ? STRAFE_STRIDE_L : STRAFE_STRIDE_R;
      return {
        action: sideLegs,
        timeScale: strideRate(speed, stride, 0.8, STRAFE_TIME_MAX),
        yaw: this.strafeDir * STRAFE_YAW,
      };
    }
    // The legs have to match the stance the body is in, or the upper layer
    // would ride a lowered carry that suddenly aims.
    if (speed / PLAYER_SPEED >= RUN_HANDOVER) {
      return {
        action: rig.runLegs,
        timeScale: strideRate(speed, RUN_STRIDE, RUN_TIME_MIN, RUN_TIME_MAX),
        yaw: 0,
      };
    }
    // P416: the tactical walk and the plain walk are one clip (and one legs
    // action), so the stance no longer selects anything here — a single branch,
    // one stride, no swap for the upper layer to ride across.
    return {
      action: rig.walkLegs,
      timeScale: strideRate(speed, AIM_WALK_STRIDE, WALK_TIME_MIN, WALK_TIME_MAX),
      yaw: 0,
    };
  }

  /**
   * P204: the moment in `next` whose gait pose best matches `from`'s current
   * one — the seek target for a stride-clip swap. Both tables record ankle
   * positions in the skeleton root's local space (invariant to the avatar's
   * yaw, position and scale, hips bob included), so "same pose" means the same
   * planted/swinging foot configuration and the swap reads as one continuous
   * stride instead of a teleport. Returns null when either clip has no table
   * (idle, aim, the standing-fire kick, strafe/back): those keep the plain
   * reset behaviour.
   *
   * This is what fixed the single-shot footwork jitter: every click swapped
   * the fire cycle <-> aimWalk twice (shootHold opens and closes), and each
   * swap reset the incoming clip to time 0 — mid-stride, the feet jumped. The
   * residual mismatch at the matched moment is the intrinsic pose gap between
   * the two clips (worst ~12 cm, spread flat over the loop), which the swap's
   * cross-fade absorbs; a reset() gap reached ~58 cm. P415 removed that swap
   * entirely (moving fire now treads `aimWalkLegs` itself, so the clips are the
   * same and the phase just carries), but the mechanism still guards
   * walk <-> aimWalk and the sprint handovers.
   */
  private strideCarryTime(from: AnimationAction, next: AnimationAction): number | null {
    const fromT = this.strideTables.get(from.getClip());
    const nextT = this.strideTables.get(next.getClip());
    if (!fromT || !nextT) return null;
    const n = STRIDE_TABLE_STEPS;
    const fromDur = from.getClip().duration;
    // Normalized loop phase of the outgoing clip, lerped between samples.
    const f = ((from.time / fromDur) % 1 + 1) % 1 * n;
    const i0 = Math.floor(f) % n;
    const i1 = (i0 + 1) % n;
    const a = f - Math.floor(f);
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      let d = 0;
      for (let k = 0; k < 6; k++) {
        const target = fromT[i0 * 6 + k] * (1 - a) + fromT[i1 * 6 + k] * a;
        const dx = nextT[i * 6 + k] - target;
        d += dx * dx;
      }
      if (d < bestD) { bestD = d; best = i; }
    }
    return (best / n) * next.getClip().duration;
  }

  private animate(rig: Rig, speed: number, dt: number) {
    this.restoreOverlayBones();
    const ratio = speed / PLAYER_SPEED;
    const shooting = this.shootHold > 0 && !this.dead;
    const reloading = this.reloadHold > 0 && !this.dead;
    this.reloadHold = Math.max(0, this.reloadHold - dt);
    let next: AnimationAction;
    let timeScale = 1;
    let fade = FADE;
    this.reloadActive = false;
    this.reloadUpperOn = false;
    this.fireUpperOn = false;
    this.switchActive = false;
    // P175: the swap clock ticks BEFORE the base is chosen. Before, it ran after
    // the choice: the frame that ended the gesture still picked the legs-only
    // base, the overlay was then dropped at UPPER_FADE, and the arms snapped.
    // Now that frame already picks the normal full-body action, so the two can
    // cross-fade over SWITCH_END_FADE like any other transition.
    let switchHandoff = 0;
    if (this.switchOn && !this.dead) {
      this.switchLeft -= dt;
      if (this.switchLeft <= 0) {
        if (this.switchPhaseOut) {
          // Boundary: the old gun is down, the new one comes up from here.
          this.switchPhaseOut = false;
          this.switchLeft = SWITCH_IN_SECONDS;
          this.setWeapon(this.switchTo);
          // P176: built now, shown SWITCH_DRAW_DELAY later — the hands are
          // empty across the boundary instead of two rifles trading places.
          this.setGunVisible(false);
        } else {
          this.switchOn = false;
          this.switchLeft = 0;
          switchHandoff = SWITCH_END_FADE;
          this.setGunVisible(true);
        }
      } else if (this.switchPhaseOut) {
        // Old gun is put away a beat before the boundary: by then the clip has
        // it at the hip, so it leaves the hands instead of popping out.
        if (this.switchLeft <= SWITCH_PUT_AWAY_EARLY) this.setGunVisible(false);
      } else if (this.switchLeft <= SWITCH_IN_SECONDS - SWITCH_DRAW_DELAY) {
        // New gun comes up a beat after the boundary (the pull-out's first
        // frames are still "reaching for the hip").
        this.setGunVisible(true);
      }
    }
    // Reset every frame: each branch below declares the heading its clip
    // treads along, and the twist is computed from it in setPose.
    this.baseYaw = 0;

    /**
     * The bare forward gait and the playback rate its stride asks for: sprint
     * above the handover, otherwise the walk — and since P416 the tactical walk
     * and the plain walk are the same clip, so the aiming flag no longer picks
     * between them (that swap is what used to pop: 垂手放枪 vs 举枪贴腮 in one
     * 0.12 s fade). The layered variants (reload, weapon swap) take their legs
     * from `legBase` instead, which applies the same rates to the pelvis+legs
     * half (P171).
     */
    const forwardGait = (): [AnimationAction, number] => {
      if (ratio >= RUN_HANDOVER) {
        return [rig.run, strideRate(speed, RUN_STRIDE, RUN_TIME_MIN, RUN_TIME_MAX)];
      }
      return [rig.walk, strideRate(speed, AIM_WALK_STRIDE, WALK_TIME_MIN, WALK_TIME_MAX)];
    };

    if (this.dead) {
      next = rig.death;
    } else if (this.switchOn) {
      // Animated swap (P171): arms and torso from the swap clip, pelvis and legs
      // from the SAME 8-way base the player is already moving on, so a swap is
      // fire-and-aim's equal — you can walk, sprint or side-step through it and
      // the feet keep treading. Standing still it rides the idle legs instead of
      // the clip's own (that pair would bob the whole body 6 cm).
      this.switchActive = true;
      if (ratio > RELOAD_MOVE_RATIO) {
        const base = this.legBase(rig, speed);
        next = base.action;
        timeScale = base.timeScale;
        this.baseYaw = base.yaw;
      } else {
        next = rig.idleLegs ?? rig.idle;
      }
    } else if (this.lowCarry && rig.lowUpper) {
      // P238: rifle stowed at the thigh, legs still walking. The base is the
      // ordinary locomotion base cut down to pelvis+legs (so retreat, side-step
      // and sprint all keep their own footwork), and the idle upper body owns
      // the arms and torso. Standing still rides the idle legs instead of
      // a 0-speed walk cycle.
      // P239: the idle/walk decision is gated with its own margin — cover makes
      // the speed hover on the threshold and the legs would otherwise flip.
      const walking = this.lowWalking
        ? speed > IDLE_SPEED * LOW_CARRY_IDLE_EXIT
        : speed > IDLE_SPEED * LOW_CARRY_WALK_ENTER;
      this.lowWalking = walking;
      if (!walking) {
        next = rig.idleLegs ?? rig.idle;
        fade = LOW_CARRY_FADE;
      } else {
        const base = this.legBase(rig, speed);
        next = base.action;
        timeScale = base.timeScale;
        this.baseYaw = base.yaw;
        fade = LOW_CARRY_FADE;
      }
    } else if (reloading) {
      // Reloading on the move is two layers, like the fire cycle is two clips:
      // the ordinary walk/run cycle drives the pelvis, hips and legs, and the
      // standing reload clip — stripped to spine, arms and head — rides on top
      // at full weight. A dedicated walk-reload asset was tried first (P112) and
      // dropped: 4.1 s of walk carrying a single mag swap has to be played at
      // 2.4x to keep up, so the gesture became a shuffle. This way the legs are
      // the same ones that always walk, the gesture plays exactly once across
      // the server's 2.1 s window, and no mesh sinks (P113's lesson).
      this.reloadActive = true;
      const walking = !!rig.reloadUpper && ratio > RELOAD_MOVE_RATIO;
      this.reloadUpperOn = walking;
      if (walking) {
        // The reload rides *the same* 8-way bases as the bare locomotion, in the
        // same order: retreat, then side-step, then forward (see legBase).
        const base = this.legBase(rig, speed);
        next = base.action;
        timeScale = base.timeScale;
        this.baseYaw = base.yaw;
      } else {
        next = rig.reload;
        timeScale = rig.reload.getClip().duration / this.reloadDur;
      }
    } else if (this.backpedal && rig.back) {
      // Feet travel backwards under an aiming torso. This outranks the moving
      // fire cycle: the forward footwork of `Firing Rifle` under a retreat reads
      // far worse than the missing per-shot arm recoil (the body kick, flash
      // and tracer all still fire). Playback follows the ground speed.
      next = rig.back;
      timeScale = strideRate(speed, BACK_STRIDE, 0.8, BACK_TIME_MAX);
      this.baseYaw = Math.PI;
    } else if (this.strafing && rig.strafeL && rig.strafeR) {
      // Same trade at ±90°: the dedicated clip treads where it faces, so the
      // feet stop crossing under the body. It also outranks the moving fire
      // cycle for the same reason the backpedal does.
      next = this.strafeDir > 0 ? rig.strafeL : rig.strafeR;
      const stride = this.strafeDir > 0 ? STRAFE_STRIDE_L : STRAFE_STRIDE_R;
      timeScale = strideRate(speed, stride, 0.8, STRAFE_TIME_MAX);
      this.baseYaw = this.strafeDir * STRAFE_YAW;
    } else if (shooting) {
      // Moving and firing (P415): the arms and torso come from the Firing Rifle
      // cycle, the legs from the SAME action the aiming walk uses. Playing the
      // cycle whole-body gave it its own cadence — it strides 1.58 m/s against
      // the aiming walk's 1.00 — so holding the trigger mid-stride visibly
      // changed the step rate, and the swap also had to seek between two
      // footworks. Now the legs are literally `aimWalkLegs`: same clip, same
      // rate, same phase, no seek. The short recoil kick stays for a planted
      // shooter, which has no stride to match.
      if (ratio > MOVE_FIRE_RATIO) {
        next = rig.aimWalkLegs;
        timeScale = strideRate(speed, AIM_WALK_STRIDE, WALK_TIME_MIN, WALK_TIME_MAX);
        this.fireUpperOn = true;
        // P433: equal to fireUpper's weight ramp (MOVE_FIRE_FADE_IN) so the
        // arms never dip into the bind pose during the handover.
        fade = MOVE_FIRE_FADE_IN;
      } else {
        next = rig.fire;
        // P433: hip fire from the idle carry — 21 cm hand gap, keep it off the
        // 3-frame snap. From the aim stance the boundary is 3 mm: stay snappy.
        fade = rig.active === rig.idle ? FIRE_IDLE_IN : FIRE_FADE;
      }
    } else if (speed < IDLE_SPEED) {
      // Standing: the aim clip in the tactical stance, the rifle idle otherwise.
      next = this.aiming ? rig.aim : rig.idle;
      // P433: fire -> aim is a 3 mm boundary; fire -> idle carries a ~21 cm
      // hand gap and gets the slower put-down (see FIRE_IDLE_OUT).
      fade = rig.active === rig.fire && next === rig.idle ? FIRE_IDLE_OUT : standAimFade;
    } else {
      // Walk -> sprint, chosen by the ground speed the stick is asking
      // for. The gate itself lives in setPose (hysteresis needs per-avatar
      // state); here it only picks the action and its stride-matched rate.
      [next, timeScale] = forwardGait();
    }

    // P175: on the frame a swap finishes the base fades in at the same rate the
    // overlay fades out — one matched cross-fade instead of two short ones that
    // never overlapped (which is what made the rifle pop out of the hands).
    if (switchHandoff) fade = Math.max(fade, switchHandoff);

    // P433: leaving the moving-fire state while still moving — the base fade is
    // what brings the aim-walk arms back, so it must equal fireUpper's
    // fade-out (MOVE_FIRE_FADE_OUT) or the arms sag to the bind pose in
    // between. Stopped shots keep the standing fades (the legs differ there).
    if (rig.active === rig.aimWalkLegs && next !== rig.aimWalkLegs
      && (next === rig.aimWalk || next === rig.walk || next === rig.run)) {
      fade = MOVE_FIRE_FADE_OUT;
    }

    if (next === rig.fire && this.fireRestart) {
      // Restart the recoil clip from the top; no fade-in when it is already the
      // active action, otherwise the gun would double-blend every shot.
      this.fireRestart = false;
      next.reset().setEffectiveTimeScale(timeScale);
      if (rig.active !== next) {
        next.fadeIn(fade).play();
        rig.active.fadeOut(fade);
        rig.active = next;
      } else {
        next.play();
      }
    } else if (next !== rig.active) {
      // walk <-> walkLegs (and run <-> runLegs) are the same stride cut in two,
      // so carry the phase over: a plain reset() would pop the feet every time
      // the reload starts or ends mid-step.
      const from = rig.active;
      const sameStride = (from === rig.walk && next === rig.walkLegs)
        || (from === rig.walkLegs && next === rig.walk)
        || (from === rig.run && next === rig.runLegs)
        || (from === rig.runLegs && next === rig.run)
        || (from === rig.aimWalk && next === rig.aimWalkLegs)
        || (from === rig.aimWalkLegs && next === rig.aimWalk)
        // The side-steps are split the same way for the reload layer.
        || (from === rig.strafeL && next === rig.strafeLegsL)
        || (from === rig.strafeLegsL && next === rig.strafeL)
        || (from === rig.strafeR && next === rig.strafeLegsR)
        || (from === rig.strafeLegsR && next === rig.strafeR)
        // And the retreat, so starting/ending a reload mid-backstep keeps the
        // foot phase instead of snapping to the clip's first frame.
        || (from === rig.back && next === rig.backLegs)
        || (from === rig.backLegs && next === rig.back)
        // P171: the standing swap rides idle legs while its arms play, so the
        // same carry applies when a swap starts or ends at a standstill.
        || (from === rig.idle && next === rig.idleLegs)
        || (from === rig.idleLegs && next === rig.idle);
      next.reset().setEffectiveTimeScale(timeScale);
      if (sameStride) next.time = from.time % next.getClip().duration;
      // P204: stride clips (walk family, run and their leg halves) seek to the
      // matching gait pose instead of time 0, so a stance swap (walk <-> the
      // tactical walk, the sprint handover) never snaps the feet mid-stride.
      // P415: moving fire rides `aimWalkLegs` — literally the aiming walk's own
      // legs — so the trigger no longer joins this path at all.
      else {
        const carry = this.strideCarryTime(from, next);
        if (carry !== null) next.time = carry;
      }
      next.fadeIn(fade).play();
      rig.active.fadeOut(fade);
      rig.active = next;
    } else {
      rig.active.setEffectiveTimeScale(timeScale);
    }

    // P171: the swap gesture rides on top of whatever base the block above
    // picked — exactly like the walking reload, but with its own pair of clips.
    // The out phase fades into the in phase at the boundary (the mesh swap),
    // and the whole layer fades away when the second phase ends.
    const swap = this.switchOn && !this.dead
      ? (this.switchPhaseOut ? rig.switchOut : rig.switchIn)
      : null;
    if (this.switchUpper && this.switchUpper !== swap) {
      // P175: when the gesture is finishing, match the base's fade-in above so
      // the arms settle into the next action instead of snapping to it.
      this.switchUpper.fadeOut(switchHandoff || UPPER_FADE);
      this.switchUpper = null;
    }
    if (swap) {
      // P172: the phase window IS the trimmed clip length (2.18 s / 1.95 s), so
      // this ratio is 1 and the gesture plays at the speed it was authored at.
      // The divide stays so a future timing tweak still maps cleanly.
      const phase = this.switchPhaseOut ? SWITCH_OUT_SECONDS : SWITCH_IN_SECONDS;
      const ts = swap.getClip().duration / phase;
      if (this.switchUpper !== swap) {
        this.switchUpper = swap;
        swap.reset().setEffectiveTimeScale(ts).fadeIn(UPPER_FADE).play();
      } else {
        swap.setEffectiveTimeScale(ts);
      }
    }

    // P238: the stowed carry is the third layered upper (after reload and the
    // swap). Same contract: it owns spine/arms/head, the base owns the legs.
    // A swap in flight wins — the swap layer is already animating those arms.
    // P415: the moving-fire torso owns the same bones, so the stowed carry
    // stands down while it is on — two uppers writing one arm would blend to
    // half weight, which is how the swap conflict reads too.
    const low = this.lowCarry && !this.dead && !this.switchOn && !this.fireUpperOn ? rig.lowUpper : null;
    if (this.lowUpperAction && this.lowUpperAction !== low) {
      this.lowUpperAction.fadeOut(LOW_CARRY_FADE);
      this.lowUpperAction = null;
    }
    if (low && this.lowUpperAction !== low) {
      this.lowUpperAction = low;
      low.reset().fadeIn(LOW_CARRY_FADE).play();
    }

    // P415: the moving-fire torso. Fourth layered upper, same contract as the
    // other three — it owns spine/arms/head while the base owns pelvis+legs.
    // Started once per trigger pull (`reset()` every frame would pin the cycle
    // to frame 0) and faded out the frame the trigger window closes.
    const fireUp = rig.fireUpper;
    if (fireUp) {
      if (this.fireUpperOn) {
        if (!this.fireUpperStarted) {
          this.fireUpperStarted = true;
          // P433: restart the cycle at its recoil onset, but keep the blend
          // continuous. reset() cancels an in-flight fade-out, and fadeIn()
          // would snap the weight to 0 first (which reads as the arms
          // teleporting to the bind pose for a few frames when the player
          // re-triggers during the fade-out window). Ramp manually instead.
          const w = fireUp.getEffectiveWeight();
          fireUp.reset().play();
          fireUp.setEffectiveWeight(w);
        }
        // Manual weight ramp (FIRE_FADE's fadeIn equivalent, restart-safe).
        // Matches the base fade MOVE_FIRE_FADE_IN so the arms writers' total
        // weight never dips below 1.
        const w = fireUp.getEffectiveWeight();
        if (w < 1) fireUp.setEffectiveWeight(Math.min(1, w + dt / MOVE_FIRE_FADE_IN));
      } else if (this.fireUpperStarted) {
        this.fireUpperStarted = false;
        // P433: was FIRE_FADE (0.05 s) — the layer dies mid-recoil while the
        // aim-walk arms are still fading in, which yanked the hands around at
        // up to 20 cm/frame at the window close. Same duration as the base
        // fade, so the overlap stays a clean weighted average.
        fireUp.fadeOut(MOVE_FIRE_FADE_OUT);
      }
    }

    const upper = rig.reloadUpper;
    if (upper) {
      if (this.reloadUpperOn) {
        // Same length mapping as the standing reload, so the mag swap finishes
        // with the server's timer instead of looping or freezing mid-motion.
        // Started once per reload: the clip is LoopOnce and clamps when done, so
        // without the flag a one-frame timer drift would restart the gesture.
        const ts = upper.getClip().duration / this.reloadDur;
        if (!this.upperStarted) {
          this.upperStarted = true;
          upper.reset().setEffectiveTimeScale(ts).fadeIn(UPPER_FADE).play();
        } else {
          upper.setEffectiveTimeScale(ts);
        }
      } else {
        if (upper.isRunning()) upper.fadeOut(UPPER_FADE);
        this.upperStarted = false;
      }
    }
    rig.mixer.update(dt);
    this.captureOverlayBones(rig);
  }

  // ------------------------------------------------------- lower-body twist

  /**
   * Legs follow the travel direction while the torso stays on the crosshair.
   *
   * The walk/run clips are authored straight ahead. Instead of sourcing eight
   * directional clips (P102, dropped: the stealth source sank 10-20 cm), the
   * legs are turned by `rel` in world space and the torso is unwound back onto
   * the aim: PELVIS_SHARE of the angle at the pelvis (unwound through the three
   * spine bones, so the arms and gun keep the clip's pose), the rest at the
   * thighs. Only rotations are touched, never the hips translation, so the
   * stance height cannot change — no sinking by construction.
   */
  private updateTwist(rel: number, dt: number, snap = false) {
    const rig = this.rig;
    if (!rig?.hips) return;
    const target = this.dead ? 0 : Math.max(-MAX_TWIST, Math.min(MAX_TWIST, rel));
    if (snap) this.twist = target;
    else this.twist += (target - this.twist) * (1 - Math.exp(-dt * 12));
    if (Math.abs(this.twist) < 1e-4) return;

    const legs = this.twistLegs;
    legs.length = 0;
    if (rig.upLegL) legs.push(rig.upLegL);
    if (rig.upLegR) legs.push(rig.upLegR);
    // Without thighs the pelvis has to carry the whole offset (worse, not wrong).
    const pelvis = this.twist * (legs.length ? PELVIS_SHARE : 1);
    const legAngle = this.twist - pelvis;

    this.worldQuatOf(rig.hips.parent, this.qParent);
    this.yawBone(rig.hips, pelvis);
    this.qHips.copy(this.qParent);
    const unwind = this.twistSpine;
    unwind.length = 0;
    if (rig.spine) unwind.push(rig.spine);
    if (rig.spine1) unwind.push(rig.spine1);
    if (rig.spine2) unwind.push(rig.spine2);
    const share = -pelvis / Math.max(1, unwind.length);
    for (const bone of unwind) this.yawBone(bone, share);
    for (const leg of legs) {
      this.qParent.copy(this.qHips);
      this.yawBone(leg, legAngle);
    }
  }

  /**
   * P134: aim pitch rides on the same mix slot as the yaw twist — after
   * `mixer.update` — and is faded in only for the tactical stance (setAiming
   * covers ADS, a held trigger and the post-shot window). Target is the
   * camera's pitch, clamped to a human spine's range; the sign is negative
   * because this engine's positive pitch looks DOWN while +X rotation tips
   * the -Z-facing rig UP (same convention as the capsule's `-pitch`).
   *
   * P325: gated by `setAimPitch` (weapon ready) rather than the tactical stance
   * — the hip carry needs the same bend, or the gun tracks the crosshair while
   * the body points at the horizon.
   *
   * P337: the clamp is read live (`spinePitchMaxRad()`), and because the target
   * is smoothed rather than jumped, moving the panel value mid-aim eases the
   * torso to the new limit instead of snapping.
   */
  private updateAimPitch(pitch: number, dt: number) {
    const rig = this.rig;
    if (!rig) return;
    const maxPitch = spinePitchMaxRad();
    const target = this.aimPitchOn && !this.dead && !this.lowCarry
      ? Math.max(-maxPitch, Math.min(maxPitch, -pitch))
      : 0;
    this.aimPitch += (target - this.aimPitch) * (1 - Math.exp(-dt * AIM_PITCH_SMOOTH));
    if (Math.abs(this.aimPitch) < 1e-4) return;
    this.pitchBone(rig.spine, this.aimPitch * PITCH_SHARE[0]);
    this.pitchBone(rig.spine1, this.aimPitch * PITCH_SHARE[1]);
    this.pitchBone(rig.spine2, this.aimPitch * PITCH_SHARE[2]);
    this.pitchBone(rig.head, this.aimPitch * PITCH_SHARE[3]);
  }

  /**
   * Rotation about the BODY's right axis, written back as a local quaternion —
   * the counterpart of `yawBone`, but with a yaw-following hinge. Recomputing
   * the parent's world quaternion per bone means each share stacks on the
   * previous one's result, and the clip's own pitch is preserved rather than
   * overwritten.
   */
  private pitchBone(bone: Object3D | null, angle: number) {
    if (!bone) return;
    this.worldQuatOf(bone.parent, this.qParent);
    this.group.getWorldQuaternion(this.qGroup);
    this.pitchAxis.copy(RIGHT).applyQuaternion(this.qGroup);
    this.qPitch.setFromAxisAngle(this.pitchAxis, angle);
    this.qWorld.copy(this.qParent).multiply(bone.quaternion);
    this.qFix.copy(this.qParent).invert().multiply(this.qPitch).multiply(this.qParent);
    bone.quaternion.premultiply(this.qFix);
  }

  /**
   * Sets `world' = Y(angle)·world` on the bone, written back as a local
   * rotation. Doing it in world space keeps it right whatever pitch/roll the
   * clip left in the bone. `qParent` is left holding the bone's new world
   * rotation, ready for its child.
   */
  private yawBone(bone: Object3D, angle: number) {
    const y = this.qYaw.setFromAxisAngle(UP, angle);
    // world = parent · local  =>  local' = parent⁻¹ · Y · parent · local
    this.qWorld.copy(this.qParent).multiply(bone.quaternion);
    this.qFix.copy(this.qParent).invert().multiply(y).multiply(this.qParent);
    bone.quaternion.premultiply(this.qFix);
    this.qParent.copy(y).multiply(this.qWorld);
  }

  /** Accumulated world rotation of `o`, without waiting for a matrix update. */
  private worldQuatOf(o: Object3D | null, out: Quaternion): Quaternion {
    this.qChain.length = 0;
    for (let p = o; p; p = p.parent) this.qChain.push(p);
    out.identity();
    for (let i = this.qChain.length - 1; i >= 0; i--) out.multiply(this.qChain[i].quaternion);
    return out;
  }

  // -------------------------------------------------------------------- rifle

  /** Bone object for the anchor, from the panel's bone picker. */
  private boneFor(bone: WeaponBone): Object3D | null {
    if (!this.rig) return null;
    if (bone === 'right') return this.rig.hand;
    const re = bone === 'left' ? LEFT_HAND_BONE : CHEST_BONE;
    let found: Object3D | null = null;
    this.body.traverse((o) => { if (!found && re.test(o.name)) found = o; });
    return found ?? this.rig.hand;
  }

  /**
   * The calibrated hand pose expressed in `parent`'s frame. Swapping the host
   * bone therefore moves the mount point but keeps the gun's attitude: the new
   * base is "where the hand would have held it", which is what the panel's four
   * zeroed offsets then describe.
   */
  private measurePose(parent: Object3D) {
    const hand = this.rig?.hand;
    if (!hand || hand === parent) {
      this.basePos.set(...ATTACH_POS);
      this.baseQuat.set(...ATTACH_QUAT);
      return;
    }
    this.group.updateMatrixWorld(true);
    this.rigTmpMat.copy(parent.matrixWorld).invert().multiply(hand.matrixWorld);
    this.basePos.set(...ATTACH_POS).applyMatrix4(this.rigTmpMat);
    this.baseQuat.setFromRotationMatrix(this.rigTmpMat).multiply(new Quaternion(...ATTACH_QUAT));
  }

  /** Weapon size for the equipped slot, times the panel's scale slider. */
  private weaponSize(): number {
    return (WEAPON_SIZE[this.weaponType] ?? 1) * rigFor(this.weaponType).scale;
  }

  /**
   * Push `weaponRig` onto the anchor. Cheap enough to call per frame, but the
   * version check keeps it to once per change (a bone swap even rebuilds).
   */
  private applyWeaponRig() {
    const rig = rigFor(this.weaponType);
    this.rigVersion = rig.version;
    if (!this.weaponAnchor) return;
    if (this.rig && rig.bone !== this.weaponBone) {
      this.buildWeapon(this.weaponType || 'carbine');
      return;
    }
    const a = this.weaponAnchor;
    a.position.set(
      this.basePos.x + rig.px,
      this.basePos.y + rig.py,
      this.basePos.z + rig.pz,
    );
    // Offsets are in the gun's own frame: X = roll about the barrel, Y = pan,
    // Z = tilt. YXZ keeps the pan/yaw readable first, as on a real mount.
    this.rigOffsets.setFromEuler(this.rigEuler.set(
      (rig.rx * Math.PI) / 180,
      (rig.ry * Math.PI) / 180,
      (rig.rz * Math.PI) / 180,
      'YXZ',
    ));
    a.quaternion.copy(this.baseQuat).multiply(this.rigOffsets);
    this.weaponVisual?.scale.setScalar(this.weaponSize());
    // The crown marker rides the same slot scaling as the gun mesh, so a shrunk
    // weapon does not leave its muzzle behind at the full-size tip. The rig's
    // mtx/mty/mtz (gun-frame cm) nudge it back onto the bore when a pose or a
    // prop measurement leaves the flash a hair off — the panel sliders write
    // them, and they scale with the gun so the nudge stays relative to it.
    if (this.muzzleNode) {
      const ws = this.weaponSize();
      const mt = MUZZLE_TIPS[this.weaponType] ?? MUZZLE_TIPS.carbine;
      this.muzzleNode.position.set(
        (mt[0] + rig.mtx / 100) * ws,
        (mt[1] + rig.mty / 100) * ws,
        (mt[2] + rig.mtz / 100) * ws,
      );
    }
  }

  private buildWeapon(type: string) {
    // P432: a swap used to strand the previous gun. The removed anchor's
    // per-avatar material clones were dropped with no dispose() — GPU state
    // then waits on GC finalisation — and, worse, SelfShadowNode.skip kept
    // every removed gun mesh alive forever (own() had no counterpart), so
    // the clones could not even BE collected. Geometries are NOT disposed:
    // Mesh.clone shares the template's buffers, and material.dispose()
    // never frees textures, so the shared template assets stay intact.
    if (this.weaponAnchor) {
      this.weaponAnchor.parent?.remove(this.weaponAnchor);
      this.weaponAnchor.traverse((o) => {
        const mesh = o as Mesh;
        if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
        this.selfShadow?.disown(mesh);
        const i = this.selfShadowMeshes.indexOf(mesh);
        if (i >= 0) this.selfShadowMeshes.splice(i, 1);
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) m?.dispose();
      });
    }
    this.muzzleNode = null;
    const anchor = new Group();
    anchor.name = 'heldWeapon';
    // Adopt the type we are actually building with. Without this the field can
    // stay '' when nobody called setWeapon (the server's default slot matches
    // the client's default, so setWeaponType short-circuits) and the deferred
    // rebuild below would compare '' !== 'carbine' and never fire — which is
    // exactly how the placeholder survived the whole match.
    this.weaponType = type;
    this.weaponVisual = null;
    this.weaponMats.length = 0;

    const parent = this.boneFor(rigFor(type).bone);
    this.weaponBone = rigFor(type).bone;
    if (parent) {
      // Weapon GLBs are authored in metres; the rig is in centimetres, so the
      // holder scales them back up to world size.
      const holder = new Group();
      holder.scale.setScalar(M_TO_UNITS);
      anchor.add(holder);
      // The muzzle crown marker: everything visual (spark, tracer origin) reads
      // this node, so it tracks the hand exactly. `weaponSize` rescaling keeps
      // it on the barrel when a slot shrinks the gun (see applyWeaponRig).
      const muzzle = new Object3D();
      muzzle.name = 'muzzleTip';
      holder.add(muzzle);
      this.muzzleNode = muzzle;
      const visual = weaponTemplateFor(type)?.clone(true) ?? null;
      if (visual) {
        // P208b: clone(true) still shares the template's materials across every
        // avatar, and the template itself is rendered by all of them — so the
        // own-torch exclusion has to live on per-avatar node-material clones.
        const cache = new Map<MeshStandardMaterial, MeshStandardNodeMaterial>();
        visual.traverse((o) => {
          const mesh = o as Mesh;
          if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
          // The rifle is part of the silhouette: without castShadow the ground
          // shadow reads as a body with no weapon, and without receiveShadow the
          // gun stays sunlit while the hands holding it are in a tree's shade.
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          // P210b: the holder's torch shadow map must skip the weapon too —
          // the light sits ahead of the chest, so the barrel paints a long
          // dark band straight into the beam pool (user-reported 2026-12-01:
          // only the body exclusion had been wired).
          this.ownShadowMesh(mesh);
          const src = mesh.material as MeshStandardMaterial | MeshStandardMaterial[];
          if (Array.isArray(src)) mesh.material = src.map((m) => this.ownTorchMaterial(m, cache));
          else mesh.material = this.ownTorchMaterial(src, cache);
        });
        this.weaponVisual = visual;
        holder.add(visual);
      } else {
        // Procedural fallback (already authored in metres, barrel along -Z).
        // gunMat is module-level and shared: clone per avatar as well.
        const rifle = new Mesh(gunGeo, this.ownTorchMaterial(gunMat, new Map()));
        rifle.castShadow = true;
        rifle.receiveShadow = true;
        this.ownShadowMesh(rifle); // P210b: same torch-shadow exclusion as GLB weapons
        this.weaponVisual = rifle;
        holder.add(rifle);
        preloadWeapon(type).then(() => {
          // Only re-run when the template actually arrived: preloadWeapon
          // resolves even on failure, and an unconditional rebuild would spin.
          // The anchor alone identifies this build — the type is no longer a
          // reliable witness (it may have been filled in by this very call).
          if (!weaponTemplateFor(type)) return;
          if (this.weaponAnchor === anchor) this.buildWeapon(type);
        });
      }
      this.measurePose(parent);
      parent.add(anchor);
    } else {
      // Capsule fallback: fixed offset from the body, already in metres.
      this.basePos.set(0.28, 1.14, -0.22);
      this.baseQuat.identity();
      this.body.add(anchor);
    }
    this.weaponAnchor = anchor;
    // P176: a weapon template that finishes loading late rebuilds the gun; keep
    // it hidden while the swap's draw delay is still running.
    anchor.visible = !this.gunHidden;
    this.applyWeaponRig();
  }

  // -------------------------------------------------------- capsule fallback

  private buildCapsule() {
    if (this.capsule) return;
    this.built = true;
    if (this.withLight || this.torchWanted) {
      this.buildTorch();
      this.applyTorch();
    }
    const suit = new MeshStandardNodeMaterial({ color: this.tint, roughness: 0.74, metalness: 0.05 });
    applyDarkFill(suit); // P269/P269c
    // P208: the capsule fallback body gets the same own-torch exclusion.
    suit.lightsNode = this.soldierLights();
    this.soldierMats.push(suit);
    const g = new Group();
    const body = new Mesh(new CapsuleGeometry(0.34, 0.86, 4, 12), suit);
    body.position.y = 0.9;
    body.castShadow = true;
    body.receiveShadow = true;
    this.ownShadowMesh(body); // P210b
    g.add(body);
    this.capsuleBody = body;
    for (const side of [-1, 1]) {
      const leg = new Mesh(new BoxGeometry(0.15, 0.44, 0.2), dark);
      leg.position.set(side * 0.14, 0.22, 0);
      leg.castShadow = true;
      this.ownShadowMesh(leg); // P210b
      g.add(leg);
    }
    const helmet = new Mesh(new SphereGeometry(0.3, 12, 10), suit);
    helmet.position.set(0, 1.62, -0.02);
    helmet.scale.set(1, 0.95, 1.05);
    helmet.castShadow = true;
    this.ownShadowMesh(helmet); // P210b
    g.add(helmet);
    const visorMat = new MeshStandardNodeMaterial({ color: 0x0d1218, roughness: 0.15, metalness: 0.7 });
    visorMat.lightsNode = this.soldierLights();
    this.soldierMats.push(visorMat);
    const visor = new Mesh(new BoxGeometry(0.36, 0.12, 0.1), visorMat);
    visor.position.set(0, 1.62, -0.24);
    g.add(visor);
    const pack = new Mesh(new BoxGeometry(0.42, 0.5, 0.22), dark);
    pack.position.set(0, 1.12, 0.28);
    pack.castShadow = true;
    this.ownShadowMesh(pack); // P210b
    g.add(pack);
    this.capsule = g;
    this.body.add(g);
    this.buildWeapon(this.weaponType || 'carbine');
  }

  private animateCapsule(speed: number, dt: number) {
    if (!this.capsuleBody) return;
    this.bob += dt * (4 + speed * 1.6);
    const amp = Math.min(1, speed / 6);
    this.capsuleBody.position.y = 0.9 + Math.sin(this.bob) * 0.045 * amp;
    this.capsuleBody.rotation.z = Math.sin(this.bob * 0.5) * 0.04 * amp;
  }

  private applyTint() {
    if (this.capsule) {
      this.capsule.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as MeshStandardNodeMaterial;
        if (mat.color) mat.color.copy(this.tint);
      });
      return;
    }
    if (!this.rig) return;
    this.body.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as MeshStandardMaterial;
      if (mat.name !== 'soldier') return;
      mat.color.copy(this.tint).lerp(WHITE, TINT_MIX);
    });
  }
}

function findHand(root: Object3D): Object3D | null {
  return findByRe(root, HAND_BONE);
}

function findByRe(root: Object3D, re: RegExp): Object3D | null {
  let found: Object3D | null = null;
  root.traverse((o) => { if (!found && re.test(o.name)) found = o; });
  return found;
}
