/**
 * P392 (owner: "为 laas 增加俯视角射击模式，视角固定空中俯视") — a fixed
 * overhead shooting view.
 *
 * What this mode changes, and what it deliberately does NOT:
 *
 *   • CAMERA is a rigid rig: it sits `dist` metres from the body at `pitchDeg`
 *     below the horizon, always looking at the player's chest. No boom
 *     collision, no bob, no recoil shake, no ADS zoom — a fixed view is the
 *     whole point of a top-down shooter, and it also keeps every
 *     view-dependent cache (CachedCsmShadowNode) stable.
 *   • AIM is still expressed as the SAME `yaw` / `pitch` the third-person mode
 *     sends to the authority. The mouse parks a virtual screen cursor; we trace
 *     that cursor into the world, then solve the angles from the shoulder to
 *     that point (see `aimAt`). Everything downstream — `viewPoint`, the spread
 *     cone, `solveLaunchDir`, the 30 Hz uplink, the server's own `viewPoint` —
 *     runs byte-identically to the third-person path. That is what the owner
 *     asked for: "开火散布计算继续沿用第三人称的逻辑".
 *   • RETICLE moves. In third person the crosshair is welded to the screen
 *     centre because the camera axis IS the aim; here the aim point is wherever
 *     the cursor is, so `TerrafrontGame` projects the live aim point and offsets
 *     the HUD element by that many pixels (CSS `--xoff/--yoff`).
 *
 * Cursor → world: the ray starts at the top-down camera. The first of these
 * wins, whichever is nearer along the ray:
 *   1. a live body whose vertical axis the ray passes within `hoverRadius` —
 *      the aim point snaps to its CHEST (1.02 m, the chest capsule in
 *      `HIT_TIERS`), so "鼠标指向敌人 → 准星瞄准躯干" happens even when the
 *      cursor is over an arm or a shin. P396: a wider soft band
 *      (`snapRadius`) blends the aim point onto a body that is merely NEAR the
 *      cursor, which is what makes the pull visible instead of a hairline;
 *   2. the terrain.
 * Trees and rocks are not tested: the crosshair may sit on ground behind a
 * trunk, but the shot itself still traces the real pipeline and stops at it.
 */

import { shoulderPoint } from '../shared/combat.js';

/** Body the camera looks at, above the feet: chest height, so the player sits
 *  near the middle of the frame instead of at the bottom. */
export const TD_LOOK_HEIGHT = 1.0;

/** How far the cursor is traced, metres. A 62° / 16 m rig never sees past
 *  ~30 m of ground; the slack is for a user-flattened pitch. */
export const TD_RAY_RANGE = 220;

/** Default HARD acceptance radius around a body's axis, metres. A 0.4 m mob plus
 *  pointer slop: pointing at an arm or a leg still counts as "on the body".
 *  P396: 0.55 → 0.85 — the owner asked for a more obvious pull. */
export const TD_HOVER_RADIUS = 0.9;

/** Default outer edge of the SOFT pull band, metres. Between the hard radius and
 *  this one the aim point is blended from the terrain hit toward the chest, so
 *  the reticle visibly leans onto a body that is merely near the cursor instead
 *  of teleporting the moment the ray crosses it. */
export const TD_SNAP_RADIUS = 3;

/** Chest height above a mob's feet — the aim point on a hovered body. Equal to
 *  the chest capsule in `HIT_TIERS` (y 1.02, r 0.42), so the shot that follows
 *  converges on the same tier the reticle is sitting in. */
export const TD_CHEST_HEIGHT = 1.02;

/** Vertical band of a body the cursor can grab, above its feet. */
const TD_BODY_LOW = 0.25;
const TD_BODY_HIGH = 1.60;

/**
 * Live knobs, mutated by the F1 panel. Saved to `debug-settings.json` like the
 * third-person camera (`cam.*`): these are framing preferences, not experiments.
 */
export const topDownSettings = {
  /** Mode switch. ON by default (owner: "此视角模式默认开启，方便我调试"). */
  enabled: true,
  /** Camera distance from the body, metres. */
  dist: 20,
  /** How far below the horizon the camera looks, degrees. */
  pitchDeg: 58,
  /** Vertical field of view, degrees. */
  fov: 58,
  /** Fixed camera heading, degrees. 0 looks toward -z, same as `yaw` 0. */
  yawDeg: 0,
  /** Closest the aim point may sit to the body, metres. Below this the solved
   *  pitch runs into the 60° depression clamp and the crosshair would stop
   *  tracking the cursor; pushing the point out keeps the mapping continuous. */
  aimMin: 1.2,
  /** Hard snap radius around a body's axis, metres. Inside this the aim point
   *  IS the chest. */
  hoverRadius: TD_HOVER_RADIUS,
  /** Outer edge of the soft pull, metres. Set equal to `hoverRadius` to turn
   *  the magnetism off and keep only the hard snap. */
  snapRadius: TD_SNAP_RADIUS,
  /** P404: entering ADS with the reticle LOCKED on a body keeps the solved
   *  pitch instead of levelling it — that angle already sends the sight ray
   *  from the shoulder through the body's chest, so the centred crosshair
   *  lands on the enemy however much higher or lower it stands. Off = always
   *  level out (the P397 behaviour). */
  adsLockPitch: true,
  /** P417 (owner: "准星距离玩家越远，相机会跟随过去，并且稍微抬高相机高度"):
   *  how much of the aim point's ground offset the camera copies, 0 = the old
   *  player-locked framing, 1 = the camera walks alongside the crosshair. The
   *  measurement is taken on the UNPANNED rig, so the pan can never chase its
   *  own displacement (see `stepTopDownPan`). */
  panFollow: 0.55,
  /** Dead zone before the camera starts to trail, metres of aim distance from
   *  the body. Pointing at your own feet must not slide the picture. */
  panStartM: 3,
  /** Hard cap on how far the camera may leave the body, metres. */
  panMaxM: 10,
  /** Extra camera height at FULL pan, metres. Also lifts the look target, so
   *  the rig stays a pure translation and the view axis never rotates. */
  panLiftM: 1.6,
  /** Pan easing, 1/s. The camera has to arrive slower than the crosshair or a
   *  sweep reads as the ground sliding under the mouse. */
  panRate: 7,
  /** P406b: vertical offset of the LOCKED entry's aim point from the body's
   *  chest, METRES (+ = above the chest, − = below it, at the feet around
   *  −1.0). It is applied as a displacement of the chest before `aimAt` solves
   *  the angle, not as a degree bias: a fixed number of degrees means a
   *  different amount of body at every range (2° is 3 cm at 1 m and 40 cm at
   *  12 m), while "0.3 m above the chest" means the same thing everywhere.
   *  Only meaningful when the entry is LOCKED — an unlocked entry has no chest
   *  to offset and still levels out. 0 = exactly on the chest. */
  adsChestOffsetM: 0,
};

export const TOPDOWN_DEFAULTS = { ...topDownSettings };

const ENABLED_KEY = 'tf.debug.topDown';

/**
 * Diagnostic ladders pin the camera to a known viewpoint for a measurement
 * (LOD rings, GI probes, water debug, exposure lock). They are not gameplay
 * pages, so they keep the third-person rig unless `?td=1` says otherwise —
 * otherwise every old screenshot probe would silently change framing.
 */
const LADDER_PARAMS = ['ablate', 'view', 'waterdbg', 'clsdbg', 'lockexp', 'hitbox'];

/**
 * Resolve the boot state once, before the first frame: `?td=1|0` wins, then the
 * QA ladders force OFF, then the stored preference, then the default (ON).
 */
export function initTopDownMode(): void {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(ENABLED_KEY);
  } catch {
    stored = null;
  }
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(location.search);
  } catch {
    q = new URLSearchParams();
  }
  const url = q.get('td');
  if (url !== null) {
    topDownSettings.enabled = url !== '0';
    return;
  }
  if (LADDER_PARAMS.some((k) => q.has(k))) {
    topDownSettings.enabled = false;
    return;
  }
  topDownSettings.enabled = stored === null ? true : stored === '1';
}

export function setTopDownEnabled(on: boolean): void {
  topDownSettings.enabled = on;
  try {
    localStorage.setItem(ENABLED_KEY, on ? '1' : '0');
  } catch {
    /* private mode: the mode still works for this session */
  }
}

/** Panel "复位俯视角" — framing only; the mode switch is the player's. */
export function resetTopDownSettings(): void {
  const on = topDownSettings.enabled;
  Object.assign(topDownSettings, TOPDOWN_DEFAULTS);
  topDownSettings.enabled = on;
  resetTopDownPan();
}

export interface TopDownRig {
  /** Camera position, metres. */
  cx: number; cy: number; cz: number;
  /** Look target: the player's chest. */
  tx: number; ty: number; tz: number;
}

const DEG = Math.PI / 180;

/**
 * Ground heading the camera looks along, radians — what WASD is relative to in
 * this mode.
 *
 * Deliberately NOT the aim heading: the view is fixed, so "W" must always walk
 * up the screen. Aim-relative movement in a fixed view means a mouse sweep turns
 * a forward run into a sidestep, which reads as the controls fighting the camera.
 */
export function topDownMoveYaw(): number {
  return topDownSettings.yawDeg * DEG;
}

/**
 * P417: the eased pan — where the CAMERA trails the crosshair, relative to the
 * body. One live instance: `stepTopDownPan` writes it, the camera block reads
 * it, and the frame-to-frame ease lives in here rather than in the caller.
 */
export interface TdPan {
  x: number;
  z: number;
  /** Extra camera height at the current pan fraction, metres. */
  lift: number;
  /** P417c: the pan GOAL for this frame (before easing), on the same axes as
   *  `x/z`. The clamp needs the direction the camera is about to take, not the
   *  one it still has. */
  goalX: number;
  goalZ: number;
  /** P417c: how much of `panMaxM` the current picture can afford, 0..1.
   *  `clampPanToFrame` lowers it to the largest fraction that still keeps the
   *  body inside; the ease then simply follows that shorter goal. Shrinking the
   *  ceiling — instead of scaling `x/z` after the ease — is what kills the
   *  buzz: the two used to fight every frame (ease +11 %/frame, clamp ×0.7),
   *  which is a 4-6 frame limit cycle, i.e. a 1.8 m camera shake at the cap. */
  limit: number;
}

export const topDownPan: TdPan = { x: 0, z: 0, lift: 0, goalX: 0, goalZ: 0, limit: 1 };

/** Seconds to leave the ceiling alone after a clamp bite, so the recovery can
 *  never re-trigger the bite on the very next frame. */
let panClampCool = 0;
/** Pan ceiling recovery, 1/s, and the fraction of the FULL pan the camera must
 *  be back under for it to resume. Recovering all the time would make the
 *  camera breathe in and out at the edge; recovering only once the trail has
 *  visibly come home means a parked far cursor holds a rock-steady framing. */
const PAN_LIMIT_RECOVER = 4;
const PAN_LIMIT_RECOVER_BELOW = 0.4;

/** Drop the pan (mode off / reset): the next entry starts centred on the body. */
export function resetTopDownPan(): void {
  topDownPan.x = 0;
  topDownPan.z = 0;
  topDownPan.lift = 0;
  topDownPan.goalX = 0;
  topDownPan.goalZ = 0;
  topDownPan.limit = 1;
  panClampCool = 0;
}

/**
 * Ease the pan toward `panFollow × (aim − body)` past a `panStartM` dead zone,
 * clamped to `panMaxM`.
 *
 * The aim point fed in MUST come from the UNPANNED rig. Panning moves the
 * camera, which moves where the same cursor pixel lands on the ground, so
 * measuring the trail off the panned view is a positive-feedback loop (pan →
 * farther aim → more pan) that runs until the cap. Off the unpanned rig the
 * measurement is a pure function of the cursor and the body pose.
 */
export function stepTopDownPan(
  px: number, pz: number, ax: number, az: number, dt: number,
): TdPan {
  const s = topDownSettings;
  const fullPan = Math.max(0, s.panMaxM);
  const d = Math.hypot(ax - px, az - pz);
  const over = d - Math.max(0, s.panStartM);
  let gx = 0;
  let gz = 0;
  let gl = 0;
  const oldX = topDownPan.x;
  const oldZ = topDownPan.z;
  const curLen = Math.hypot(oldX, oldZ);
  // P417c: the ceiling the picture can afford, not the raw setting.
  const maxPan = fullPan * Math.max(0, Math.min(1, topDownPan.limit));
  if (d > 1e-3 && over > 0 && maxPan > 1e-3 && s.panFollow > 1e-4) {
    const want = Math.min(maxPan, s.panFollow * over);
    gx = ((ax - px) / d) * want;
    gz = ((az - pz) / d) * want;
    gl = Math.max(0, s.panLiftM) * (want / fullPan);
  }
  topDownPan.goalX = gx;
  topDownPan.goalZ = gz;
  // Easing one way only: going OUT uses `panRate`, coming back under the
  // ceiling uses 3× that, so a clamp bite lands inside the frame in ~40 ms
  // instead of dawdling for a third of a second.
  const shrink = curLen > maxPan + 1e-4;
  const rate = Math.max(0.5, s.panRate) * (shrink ? 3 : 1);
  const k = 1 - Math.exp(-Math.max(0.05, dt) * rate);
  topDownPan.x += (gx - topDownPan.x) * k;
  topDownPan.z += (gz - topDownPan.z) * k;
  topDownPan.lift += (gl - topDownPan.lift) * k;
  // Ceiling recovery: only after the trail has come 60 % of the way back from its
  // own ceiling (i.e. the player is looking near again), and never right after a
  // bite. Measured against the CURRENT ceiling, not `panMaxM`: with a small
  // ceiling (a wide `panMaxM` mostly eaten by the clamp) the full-pan test would
  // stay true forever and the camera would breathe in and out at the edge.
  if (panClampCool > 0) panClampCool = Math.max(0, panClampCool - Math.max(0, dt));
  else if (topDownPan.limit < 1 && curLen < maxPan * PAN_LIMIT_RECOVER_BELOW) {
    topDownPan.limit += (1 - topDownPan.limit) * (1 - Math.exp(-Math.max(0, dt) * PAN_LIMIT_RECOVER));
    if (topDownPan.limit > 0.999) topDownPan.limit = 1;
  }
  return topDownPan;
}

/**
 * How far the trail measurement (PASS 1) traces, metres: exactly the aim
 * distance at which the pan saturates, plus slack. Beyond it the pan is already
 * at `panMaxM`, so tracing farther would buy nothing and cost a longer march.
 */
export function tdPanProbeRange(): number {
  const s = topDownSettings;
  const follow = Math.max(1e-3, s.panFollow);
  return Math.min(
    TD_RAY_RANGE,
    Math.max(0, s.panStartM) + Math.max(0, s.panMaxM) / follow + 12,
  );
}

/** Camera position and look target for the current setting, from a body pose.
 *  `panX/panZ/lift` translate BOTH the camera and the look target, so the view
 *  axis (and therefore `topDownRay`'s basis) is unchanged no matter how far the
 *  picture has trailed. */
export function topDownRig(
  px: number, py: number, pz: number, out: TopDownRig,
  panX = 0, panZ = 0, lift = 0,
): TopDownRig {
  const p = topDownSettings.pitchDeg * DEG;
  const y = topDownSettings.yawDeg * DEG;
  const cp = Math.cos(p);
  const d = Math.max(1, topDownSettings.dist);
  out.tx = px + panX;
  out.ty = py + TD_LOOK_HEIGHT + lift;
  out.tz = pz + panZ;
  // Straight back along the view axis: the view axis is (-sin y cos p, -sin p,
  // -cos y cos p), so the camera sits at target − axis·d.
  out.cx = out.tx + Math.sin(y) * cp * d;
  out.cy = out.ty + Math.sin(p) * d;
  out.cz = out.tz + Math.cos(y) * cp * d;
  return out;
}

/**
 * Unit direction of the cursor ray, in world space.
 *
 * `ndcX/ndcY` are −1..1 across the 16:9 frame (y up). Built from the same
 * basis the render camera uses (right = yaw-rotated +x, up = right × forward),
 * so the ray and the drawn picture cannot disagree by a rounding of the camera
 * matrix — no dependency on when the camera was last updated.
 */
export function topDownRay(
  ndcX: number, ndcY: number, aspect: number, out: number[],
): number[] {
  const p = topDownSettings.pitchDeg * DEG;
  const y = topDownSettings.yawDeg * DEG;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const fx = -Math.sin(y) * cp;
  const fy = -sp;
  const fz = -Math.cos(y) * cp;
  const rx = Math.cos(y);
  const rz = -Math.sin(y);
  // up = right × forward
  const ux = -Math.sin(y) * sp;
  const uy = cp;
  const uz = -Math.cos(y) * sp;
  const tanY = Math.tan(topDownSettings.fov * DEG * 0.5);
  const tanX = tanY * Math.max(0.1, aspect);
  const x = ndcX * tanX;
  const yy = ndcY * tanY;
  const dx = fx + rx * x + ux * yy;
  const dy = fy + uy * yy;
  const dz = fz + rz * x + uz * yy;
  const len = Math.hypot(dx, dy, dz) || 1;
  out[0] = dx / len;
  out[1] = dy / len;
  out[2] = dz / len;
  return out;
}

/** Where a world point lands in the picture for a camera at `cx/cy/cz` on this
 *  rig's basis: −1..1, y up, `out[2]` = depth in front of the camera (≤ 0 =
 *  behind it, the caller must ignore the projection).
 *
 *  The inverse of `topDownRay`, sharing its basis, so the pan clamp can ask "is
 *  the body still in frame?" BEFORE the render camera is placed — the aim solve
 *  runs at the top of the frame, the camera block at the bottom. */
export function topDownProject(
  cx: number, cy: number, cz: number,
  x: number, y: number, z: number, aspect: number, out: number[],
): number[] {
  const p = topDownSettings.pitchDeg * DEG;
  const yaw = topDownSettings.yawDeg * DEG;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const fx = -Math.sin(yaw) * cp;
  const fy = -sp;
  const fz = -Math.cos(yaw) * cp;
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const ux = -Math.sin(yaw) * sp;
  const uy = cp;
  const uz = -Math.cos(yaw) * sp;
  const dx = x - cx;
  const dy = y - cy;
  const dz = z - cz;
  const depth = dx * fx + dy * fy + dz * fz;
  const tanY = Math.tan(topDownSettings.fov * DEG * 0.5);
  const tanX = tanY * Math.max(0.1, aspect);
  out[2] = depth;
  if (depth <= 1e-3) { out[0] = NaN; out[1] = NaN; return out; }
  out[0] = ((dx * rx + dz * rz) / depth) / tanX;
  out[1] = ((dx * ux + dy * uy + dz * uz) / depth) / tanY;
  return out;
}

const clampRig: TopDownRig = { cx: 0, cy: 0, cz: 0, tx: 0, ty: 0, tz: 0 };
const clampProj = [0, 0, 0];

/**
 * Lower the pan CEILING until the BODY is still inside the picture (owner:
 * "最终会保持玩家和准星在同一屏幕内"). The crosshair needs no check — it sits on
 * the cursor, which is already clamped to the frame; the body is what the pan
 * pushes away, and it is the one thing the player must never lose.
 *
 * P417c: this no longer scales `pan.x/z` itself. Doing that right after the
 * ease made the two fight — ease pulls the camera out ~11 %/frame, the clamp
 * chops 30 % off — so at the cap (i.e. whenever the crosshair points far) the
 * camera oscillated ±1.8 m on a 4-6 frame cycle: the "鬼畜" report. Now the
 * clamp only writes `pan.limit` (a fraction of `panMaxM`) and the ease follows
 * the shorter goal, so both agree on the direction and the shake is gone.
 *
 * The feasible fraction is found by bisection on the same basis `topDownRay`
 * uses, along the GOAL bearing (where the camera is about to go), which makes
 * the search monotone; 12 halvings resolve it to ~0.02 % of the cap.
 */
export function clampPanToFrame(
  pan: TdPan, px: number, py: number, pz: number, aspect: number,
): void {
  const margin = 0.92;
  const chestY = py + TD_LOOK_HEIGHT;
  const fullPan = Math.max(0, topDownSettings.panMaxM);
  if (fullPan <= 1e-3) {
    pan.limit = 0;
    return;
  }
  // Direction the camera is heading; fall back to where it is, and with neither
  // (parked on the body) the body is centred by definition — nothing to clamp.
  let dirX = pan.goalX;
  let dirZ = pan.goalZ;
  let dirLen = Math.hypot(dirX, dirZ);
  if (dirLen < 1e-3) {
    dirX = pan.x;
    dirZ = pan.z;
    dirLen = Math.hypot(dirX, dirZ);
    if (dirLen < 1e-3) return;
  }
  dirX /= dirLen;
  dirZ /= dirLen;
  const liftFull = Math.max(0, topDownSettings.panLiftM);
  const fits = (frac: number): boolean => {
    const len = fullPan * frac;
    topDownRig(px, py, pz, clampRig, dirX * len, dirZ * len, liftFull * frac);
    topDownProject(clampRig.cx, clampRig.cy, clampRig.cz, px, chestY, pz, aspect, clampProj);
    return clampProj[2] > 1e-3
      && Math.abs(clampProj[0]) <= margin && Math.abs(clampProj[1]) <= margin;
  };
  if (fits(pan.limit)) return;
  let lo = 0;
  let hi = pan.limit;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (fits(mid)) lo = mid; else hi = mid;
  }
  // Never collapse to exactly 0 — a zero ceiling makes the recovery test
  // (`trail shorter than 40 % of the ceiling`) unsatisfiable, which would glue
  // the camera to the body until the mode is toggled. Half a metre of trail is
  // always safe: it is what a dead-zone-free `panStartM` would have given.
  pan.limit = Math.max(lo, Math.min(1, 0.5 / fullPan));
  panClampCool = 0.2;
}

/** Closest approach of one body's vertical axis to the cursor ray.
 *  Writes `out[0]` = distance along the ray (−1 when the axis is behind the ray
 *  origin or past `maxT`) and `out[1]` = the miss distance from the axis, so the
 *  caller can apply both the hard and the soft radius without a second sweep. */
function rayBodyAxis(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  bx: number, by: number, bz: number,
  maxT: number,
  out: number[],
): number[] {
  const y0 = by + TD_BODY_LOW;
  const y1 = by + TD_BODY_HIGH;
  // Two-variable closest point (ray parameter t, height y). The vertical band
  // is a line segment, so three fixed-point passes converge: project the current
  // height back onto the ray, clamp, repeat. The contraction factor is |dy|,
  // which is well under 1 for any sane top-down pitch.
  let t = 0;
  for (let i = 0; i < 3; i++) {
    const y = Math.max(y0, Math.min(y1, oy + dy * t));
    t = (bx - ox) * dx + (y - oy) * dy + (bz - oz) * dz;
    if (t < 0) { out[0] = -1; out[1] = Infinity; return out; }
  }
  if (t > maxT) { out[0] = -1; out[1] = Infinity; return out; }
  const py = Math.max(y0, Math.min(y1, oy + dy * t));
  const ex = ox + dx * t - bx;
  const ey = oy + dy * t - py;
  const ez = oz + dz * t - bz;
  out[0] = t;
  out[1] = Math.hypot(ex, ey, ez);
  return out;
}

export interface TdHover {
  /** true when the cursor is on (or pulled onto) a body */
  hit: boolean;
  /** aim point, world metres */
  x: number; y: number; z: number;
  /** distance along the cursor ray */
  t: number;
  /** id of the body the crosshair locked onto hard, 0 for terrain */
  target: number;
  /** how strongly the soft band pulled the aim point, 0..1 */
  snap: number;
}

/**
 * Where the cursor points. Two-stage pull, so "aim at the body" reads clearly
 * without the reticle teleporting:
 *
 *   • HARD — the ray passes within `hoverRadius` of a body's axis: the aim
 *     point IS that body's chest (nearest one wins, as always).
 *   • SOFT — between `hoverRadius` and `snapRadius` the aim point is blended
 *     from the terrain hit toward the (weight-averaged) chest, with a
 *     smoothstep falloff. Only bodies IN FRONT of the terrain count, so an
 *     enemy that is itself behind a hill is not dragged through it.
 *
 * `bodies` is anything with `{ id, x, y, z, alive }` — `net.mobs` is passed
 * straight in (it is a Map, so `.values()` callers iterate without allocating).
 */
export function topDownHover(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  groundT: number,
  bodies: Iterable<{ id: number; x: number; y: number; z: number; alive: boolean }>,
  out: TdHover,
): TdHover {
  const hard = Math.max(0.05, topDownSettings.hoverRadius);
  const soft = Math.max(hard, topDownSettings.snapRadius);
  const band = soft - hard;
  let best = groundT;
  let pick = 0;
  // terrain hit — the point the aim falls back to when nothing is near
  const gx = ox + dx * groundT;
  const gy = oy + dy * groundT;
  const gz = oz + dz * groundT;
  let px = gx;
  let py = gy;
  let pz = gz;
  // soft accumulators: weight sum + weighted chest + strongest single pull
  let sw = 0;
  let swMax = 0;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  // P412: cheap rejection band. `rayBodyAxis` runs a full capsule trace per
  // body, and top-down hands it the whole 1024-strong population every frame.
  // A body whose horizontal distance to the ray's ground track is wider than
  // the soft radius PLUS a generous body radius can never be inside either the
  // hard or the soft band, so the trace is skipped. Conservative by design: it
  // only prunes what the trace would have rejected anyway.
  const hLen = Math.hypot(dx, dz);
  const skipR = soft + 0.75;
  for (const b of bodies) {
    if (!(b as { alive?: boolean }).alive) continue;
    if (hLen < 1e-6) {
      const hx = b.x - ox;
      const hz = b.z - oz;
      if (hx * hx + hz * hz > skipR * skipR) continue;
    } else {
      const hx = b.x - ox;
      const hz = b.z - oz;
      const cross = (hx * dz) - (hz * dx);
      if (Math.abs(cross) > skipR * hLen) continue;
    }
    rayBodyAxis(ox, oy, oz, dx, dy, dz, b.x, b.y, b.z, groundT, axisHit);
    const t = axisHit[0];
    if (t < 0) continue;
    const miss = axisHit[1];
    if (miss <= hard) {
      if (t < best) {
        best = t;
        pick = b.id;
        px = b.x;
        py = b.y + TD_CHEST_HEIGHT;
        pz = b.z;
      }
    } else if (miss < soft && band > 1e-4) {
      const u = (miss - hard) / band;
      // P396: quadratic, not smoothstep — smoothstep gives only 0.5 pull at the
      // band's midpoint, which still reads as "nothing happens"; 1 − u² gives
      // 0.75 there and the tail stays continuous at u = 1.
      const w = 1 - u * u;
      sw += w;
      if (w > swMax) swMax = w;
      sx += b.x * w;
      sy += (b.y + TD_CHEST_HEIGHT) * w;
      sz += b.z * w;
    }
  }
  if (pick !== 0 || sw <= 1e-4) {
    out.snap = pick !== 0 ? 1 : 0;
  } else {
    // Soft pull: blend the terrain hit toward the weight-averaged chest. The
    // STRENGTH is the single strongest weight, not the sum — two half-covered
    // bodies must not add up to a full lock on the empty point between them.
    // The direction stays the sum-weighted centroid, so several neighbours
    // resolve to a smooth middle instead of flickering between them.
    const k = swMax;
    const cx = sx / sw;
    const cy = sy / sw;
    const cz = sz / sw;
    px = gx + (cx - gx) * k;
    py = gy + (cy - gy) * k;
    pz = gz + (cz - gz) * k;
    out.snap = k;
  }
  out.hit = pick !== 0 || out.snap >= 0.35;
  out.x = px;
  out.y = py;
  out.z = pz;
  out.t = best;
  out.target = pick;
  return out;
}

const sh = [0, 0, 0];
/** `rayBodyAxis` output: [t along the ray, miss distance]. */
const axisHit = [0, 0];

/**
 * `yaw` / `pitch` that make the aim ray leave the SHOULDER through `(tx,ty,tz)`.
 *
 * The third-person camera solves the same problem with a boom; here the line has
 * to start at the shoulder because that is where `viewPoint` begins once the
 * boom is subtracted — a yaw taken from the body centre instead would put the
 * chest 0.5 m (`shoulderOffset.right`) off the cursor at every range.
 *
 * Two passes: the first yaw places the shoulder, the second re-aims from where
 * that shoulder actually is. Converged to well under a millimetre.
 */
export function aimAt(
  px: number, py: number, pz: number,
  tx: number, ty: number, tz: number,
  out: { yaw: number; pitch: number },
): { yaw: number; pitch: number } {
  let yaw = Math.atan2(-(tx - px), -(tz - pz));
  let pitch = 0;
  for (let i = 0; i < 2; i++) {
    shoulderPoint(px, py, pz, yaw, sh);
    const dx = tx - sh[0];
    const dy = ty - sh[1];
    const dz = tz - sh[2];
    const flat = Math.hypot(dx, dz);
    yaw = Math.atan2(-dx, -dz);
    pitch = Math.atan2(-dy, Math.max(1e-3, flat));
  }
  out.yaw = yaw;
  out.pitch = pitch;
  return out;
}
