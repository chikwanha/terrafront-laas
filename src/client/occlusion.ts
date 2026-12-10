/**
 * P394 — top-down occlusion culling.
 *
 * Owner's ask: "俯视模式下，以角色为圆心，敌人或友军到玩家角色之间存在障碍物
 * （树、石、建筑等）/地形阻挡，则不渲染该模型；不存在遮挡的则正常渲染。"
 *
 * So the overhead view stops being an information cheat: a body the PLAYER could
 * not see from where he stands is not drawn. The test is a sight line from the
 * player's chest to two points on the target body (chest and head, the same
 * heights the hit capsules use), and only a body with BOTH lines covered is
 * hidden — a zombie leaning out from behind a trunk still reads as visible,
 * which is what the eye expects.
 *
 * What counts as cover, and where it comes from:
 *   • terrain — the baked heightfield, marched at `step` metres. No extra data.
 *   • trunks / rocks / buildings — `rayObstacles()`, the same baked collision
 *     table the bullet tunnelling and the wall holster use. Nothing new is
 *     authored, so a tree that stops a round also stops the view.
 *
 * P410b owner revision: only TERRAIN still hides a body. A trunk / rock /
 * building now puts the P410 x-ray silhouette up instead of collapsing it —
 * "树干和建筑物也同样能透出轮廓". The verdicts are split per source
 * (`terrainHides` / `obstacleHides`) so the two behaviours never mix.
 *
 * Deliberately NOT tested: the top-down camera's own line. The camera is 20 m
 * up and would see over every wall, which is exactly the cheat this removes.
 *
 * Cost control: every body gets a frustum test, which is a sphere/plane check
 * and cheap; only bodies inside the frame spend a sight line, and `budget` caps
 * those per frame (the rest keep last frame's verdict — a 130 ms-stale verdict
 * on an off-centre body is invisible). Verdicts are held for `hold` seconds and
 * the drawn scale is eased over `fade` seconds, so a trunk edge crossing the
 * line cannot strobe the population.
 */
import { Frustum, Matrix4, Sphere, Vector3 } from 'three/webgpu';
import { rayObstacles } from '../shared/obstacles.js';
import { terrainHeight } from '../shared/terrain.js';
import { canopyCoverageAt, canopyCpu } from '../world/CanopyCpu.js';

/** Live knobs. `fade` / `hold` are on the F1 panel (`td.occ*`). */
export const occlusionSettings = {
  /** Master switch — the panel checkbox is the player's, this is the default. */
  enabled: true,
  /** Sight-ray origin above the player's feet, metres (chest capsule). */
  eye: 1.02,
  /** Target body samples above its feet. BOTH shots must be covered. */
  chest: 1.02,
  head: 1.55,
  /** Terrain probe step along the sight line, metres. */
  step: 1.5,
  /** How far a ridge must rise above the line before it counts as cover. */
  clearance: 0.15,
  /** Obstacle hits closer than this to the eye are cover the player is hugging,
   *  which cannot blind him, metres. */
  nearMiss: 0.6,
  /** A verdict must hold this long before it is acted on, seconds. */
  hold: 0.10,
  /** Collapse / restore time for the drawn model, seconds. */
  fade: 0.12,
  /** Sight lines per frame. */
  budget: 192,
  /** A body closer than this is always drawn, metres. */
  minRange: 2,
};

/**
 * P410 — top-down x-ray. A body the PLAYER can see past the terrain (it passed
 * the sight gate above) but whose view is blocked by leaves, a trunk, a rock
 * or a building is drawn as a highlighted silhouette instead of vanishing.
 * Verdicts share the sight gate's hold/fade machinery, so an edge crossing a
 * line cannot strobe.
 *
 * P411 — SHELVED. The owner swapped the silhouettes for the cheaper, more
 * readable answer: the occluders themselves go translucent (see
 * `canopySettings` in render/VegInstance.ts). `enabled` defaults to false and
 * every x-ray write is gated on it, so the twins are never built and the three
 * verdict lines are never sampled — the code stays for a possible return.
 */
export const xraySettings = {
  /** Panel master switch. P411: default OFF (shelved). */
  enabled: false,
  /** Bodies further than this never outline, metres. */
  range: 45,
  /** Coverage at or above this counts as leaves, from the 4 m canopy grid. */
  coverage: 0.35,
  /** Canopy height band above local ground, metres — the line segment only
   *  blocks when the sampled point sits inside it. */
  bandLow: 2,
  bandHigh: 16,
  /** Max probe points per line. */
  samples: 12,
  /** Shell inflate, metres (the silhouette ring's thickness at the body edge). */
  width: 0.06,
  /** Silhouette fill alpha behind the ring. */
  fill: 0.3,
};

interface Vis {
  /** Verdict currently being drawn: true = visible. */
  show: boolean;
  /** Seconds the raw verdict has disagreed with `show`. */
  hold: number;
  /** Draw factor, 0..1. */
  f: number;
  /** P410: true = the overhead view is under canopy while the player can see. */
  xshow: boolean;
  /** Seconds the raw x-ray verdict has disagreed with `xshow`. */
  xhold: number;
  /** X-ray factor, 0..1. */
  xf: number;
  /** Frame stamp, for pruning ids that left the room. */
  frame: number;
}

export class OcclusionCuller {
  private frustum = new Frustum();
  private view = new Matrix4();
  private sphere = new Sphere();
  private center = new Vector3();
  private slots = new Map<number, Vis>();
  private frame = 0;
  private budget = 0;
  private active = false;
  private eyeX = 0;
  private eyeY = 0;
  private eyeZ = 0;
  /** P410: the camera the world is drawn with — the x-ray sight line's origin. */
  private camX = 0;
  private camY = 0;
  private camZ = 0;

  /** Start a frame: rebuild the frustum from the camera the world is drawn with. */
  begin(
    camera: { projectionMatrix: Matrix4; matrixWorldInverse: Matrix4 },
    ex: number, ey: number, ez: number,
    cx = ex, cy = ey, cz = ez,
  ): void {
    this.frame++;
    this.active = occlusionSettings.enabled;
    this.budget = occlusionSettings.budget;
    this.eyeX = ex;
    this.eyeY = ey;
    this.eyeZ = ez;
    // P410: the drawn camera's own position — the x-ray sight line starts here,
    // not at the player (whose line would be blind to leaves above him).
    this.camX = cx;
    this.camY = cy;
    this.camZ = cz;
    if (!this.active) return;
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.view);
    // Prune ids that have not been drawn for ~3 s (left the sync radius, died
    // out of the room, slot reused). Fresh state is "visible", which is what a
    // body that walks into view should be.
    if (this.frame % 180 === 0) {
      for (const [id, s] of this.slots) {
        if (this.frame - s.frame > 180) this.slots.delete(id);
      }
    }
  }

  /**
   * Draw factor for one body (1 = as authored, 0 = collapsed). Advances the
   * hold and fade for that body; call it once per frame per drawn body.
   */
  factor(id: number, x: number, y: number, z: number, dt: number): number {
    let s = this.slots.get(id);
    if (s === undefined) {
      s = { show: true, hold: 0, f: 1, xshow: false, xhold: 0, xf: 0, frame: 0 };
      this.slots.set(id, s);
    }
    s.frame = this.frame;
    // P411: the x-ray is shelved, NOT the terrain collapse — the two used to
    // share this branch, which meant switching the (now default-off) silhouette
    // off also switched off P394 hiding. They are independent now.
    if (!this.active) {
      s.show = true;
      s.hold = 0;
    } else if (this.budget > 0 && this.inView(x, y, z)) {
      this.budget--;
      // P410b: only TERRAIN (a hill) makes a body vanish. A trunk, rock or
      // building between the player and the body outlines it instead —
      // owner: "树干和建筑物也同样能透出轮廓".
      const want = !this.terrainHides(x, y, z);
      if (want === s.show) {
        s.hold = 0;
      } else {
        s.hold += dt;
        if (s.hold >= occlusionSettings.hold) {
          s.show = want;
          s.hold = 0;
        }
      }
      // P410: outline verdict — only a body the player CAN see (terrain-wise)
      // gets outlined (owner's rule: the outline never reveals what the
      // character cannot see behind a hill). Blocked by leaves, by a trunk /
      // building in the OVERHEAD line, or by a trunk / building in the
      // PLAYER's own line — any of the three puts the silhouette up.
      // P411: gated first, so a shelved x-ray costs neither sample nor state.
      const inRange = Math.hypot(this.camX - x, this.camZ - z) <= xraySettings.range;
      const wantX = xraySettings.enabled && s.show && inRange && (
        this.canopyBlocked(x, y + occlusionSettings.chest, z)
        || obstacleBlocked(this.camX, this.camY, this.camZ, x, y + occlusionSettings.chest, z)
        || this.obstacleHides(x, y, z)
      );
      if (wantX === s.xshow) {
        s.xhold = 0;
      } else {
        s.xhold += dt;
        if (s.xhold >= occlusionSettings.hold) {
          s.xshow = wantX;
          s.xhold = 0;
        }
      }
    }
    if (!xraySettings.enabled) {
      // Shelved: never let a stale verdict keep a twin alive outside the frame.
      s.xshow = false;
      s.xhold = 0;
    }
    const goal = s.show ? 1 : 0;
    if (s.f !== goal) {
      const step = dt / Math.max(0.02, occlusionSettings.fade);
      s.f = goal > s.f ? Math.min(goal, s.f + step) : Math.max(goal, s.f - step);
    }
    const xgoal = s.show ? (s.xshow ? 1 : 0) : 0;
    if (s.xf !== xgoal) {
      const step = dt / Math.max(0.02, occlusionSettings.fade);
      s.xf = xgoal > s.xf ? Math.min(xgoal, s.xf + step) : Math.max(xgoal, s.xf - step);
    }
    return s.f;
  }

  /** P410: x-ray factor for a body whose `factor()` ran THIS frame (the slot
   *  state is shared). 0 = normal, 1 = full silhouette highlight. */
  xrayOf(id: number): number {
    const s = this.slots.get(id);
    return s === undefined ? 0 : s.xf;
  }

  /**
   * Leaving the view: everything must be drawn again. Returns true when any
   * body was actually being hidden, so the caller can skip the restore writes.
   */
  release(): boolean {
    this.active = false;
    let any = false;
    for (const s of this.slots.values()) {
      if (!s.show || s.f < 1 || s.xf > 0) any = true;
      s.show = true;
      s.hold = 0;
      s.f = 1;
      s.xshow = false;
      s.xhold = 0;
      s.xf = 0;
    }
    return any;
  }

  /** Probe hook: the state behind one body's factor, or null if never tested. */
  peek(id: number): { f: number; show: boolean; xray: number; frame: number } | null {
    const s = this.slots.get(id);
    return s === undefined ? null
      : { f: s.f, show: s.show, xray: s.xf, frame: s.frame };
  }

  // ------------------------------------------------------------------ internals

  /** Sphere-vs-frustum, centred on the body's middle. */
  private inView(x: number, y: number, z: number): boolean {
    this.center.set(x, y + 1.0, z);
    this.sphere.center.copy(this.center);
    this.sphere.radius = 1.3;
    return this.frustum.intersectsSphere(this.sphere);
  }

  /**
   * Is the body at (x, y, z) fully covered? Both the chest and the head line
   * must be blocked — a body peeking out of cover stays drawn.
   */
  losBlocked(x: number, y: number, z: number): boolean {
    return this.terrainHides(x, y, z) || this.obstacleHides(x, y, z);
  }

  /** P410b: BOTH body lines covered by the heightfield only. This is the one
   *  verdict that still collapses a body — a hill hides it for good. */
  terrainHides(x: number, y: number, z: number): boolean {
    const dx = x - this.eyeX;
    const dz = z - this.eyeZ;
    const near = occlusionSettings.minRange;
    if (dx * dx + dz * dz < near * near) return false;
    return terrainBlockedTwo(this.eyeX, this.eyeY, this.eyeZ, x, z,
      y + occlusionSettings.chest, y + occlusionSettings.head) === 3;
  }

  /** P410b: BOTH body lines covered by a trunk / rock / building. No longer
   *  hides — the body outlines instead (owner's ask). */
  obstacleHides(x: number, y: number, z: number): boolean {
    const dx = x - this.eyeX;
    const dz = z - this.eyeZ;
    const near = occlusionSettings.minRange;
    if (dx * dx + dz * dz < near * near) return false;
    return obstacleBlocked(this.eyeX, this.eyeY, this.eyeZ, x, y + occlusionSettings.chest, z)
      && obstacleBlocked(this.eyeX, this.eyeY, this.eyeZ, x, y + occlusionSettings.head, z);
  }

  /** Same test from an arbitrary eye — probes use it to search for a covered
   *  spot without teleporting the body first. */
  losBlockedFrom(ex: number, ey: number, ez: number, x: number, y: number, z: number): boolean {
    const dx = x - ex;
    const dz = z - ez;
    const near = occlusionSettings.minRange;
    if (dx * dx + dz * dz < near * near) return false;
    return sightBlocked(ex, ey, ez, x, y + occlusionSettings.chest, z)
      && sightBlocked(ex, ey, ez, x, y + occlusionSettings.head, z);
  }

  /** P410b: terrain-only hiding, from an arbitrary eye — the occlusion probe
   *  searches the island for a hill-covered staging spot with it. */
  terrainHidesFrom(ex: number, ey: number, ez: number, x: number, y: number, z: number): boolean {
    const dx = x - ex;
    const dz = z - ez;
    const near = occlusionSettings.minRange;
    if (dx * dx + dz * dz < near * near) return false;
    return terrainBlocked(ex, ey, ez, x, y + occlusionSettings.chest, z)
      && terrainBlocked(ex, ey, ez, x, y + occlusionSettings.head, z);
  }

  /** P410b probe hook: the four per-line verdicts behind one body's state. */
  diagnose(x: number, y: number, z: number): {
    terrain: boolean; obstacle: boolean; canopy: boolean; camObstacle: boolean;
  } {
    const c = y + occlusionSettings.chest;
    return {
      terrain: terrainBlocked(this.eyeX, this.eyeY, this.eyeZ, x, c, z),
      obstacle: obstacleBlocked(this.eyeX, this.eyeY, this.eyeZ, x, c, z),
      canopy: this.canopyBlocked(x, c, z),
      camObstacle: obstacleBlocked(this.camX, this.camY, this.camZ, x, c, z),
    };
  }

  /** P410b probe hook: the same four verdicts with the probe's PREDICTED
   *  camera — the top-down rig follows the player at a fixed offset, so a
   *  staging search can test a candidate spot before teleporting there. */
  diagnoseFrom(ex: number, ey: number, ez: number, x: number, y: number, z: number): {
    terrain: boolean; obstacle: boolean; canopy: boolean; camObstacle: boolean;
  } {
    const c = y + occlusionSettings.chest;
    return {
      terrain: terrainBlocked(ex, ey, ez, x, c, z),
      obstacle: obstacleBlocked(ex, ey, ez, x, c, z),
      canopy: canopyLineBlocked(ex, ey, ez, x, c, z,
        xraySettings.bandLow, xraySettings.bandHigh, xraySettings.coverage, xraySettings.samples),
      camObstacle: obstacleBlocked(ex, ey, ez, x, c, z),
    };
  }

  /** P410: does the drawn camera's sight line to this point pass through canopy?
   *  Sampled points count only inside the canopy height band above local ground
   *  AND over coverage ≥ the knob — open ground and gaps can never outline. */
  canopyBlocked(x: number, y: number, z: number): boolean {
    if (!canopyCpu.data) return false;
    return canopyLineBlocked(
      this.camX, this.camY, this.camZ, x, y, z,
      xraySettings.bandLow, xraySettings.bandHigh, xraySettings.coverage,
      xraySettings.samples,
    );
  }
}

/**
 * One x-ray sight line: march camera → target, and count a point as covered
 * when it sits in the canopy height band over coverage ≥ threshold. The band
 * gate is what keeps a crown 15 m AWAY from the line from outlining a body in
 * the open — only leaves the line actually dives through count.
 */
export function canopyLineBlocked(
  ox: number, oy: number, oz: number,
  tx: number, ty: number, tz: number,
  bandLow: number, bandHigh: number, coverage: number, samples: number,
): boolean {
  const dx = tx - ox;
  const dy = ty - oy;
  const dz = tz - oz;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.5) return false;
  const n = Math.max(4, Math.min(samples, Math.ceil(len / 2)));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const px = ox + dx * t;
    const py = oy + dy * t;
    const pz = oz + dz * t;
    const g = terrainHeight(px, pz);
    if (py < g + bandLow || py > g + bandHigh) continue;
    if (canopyCoverageAt(px, pz) >= coverage) return true;
  }
  return false;
}

/** One sight line: the baked obstacle table only (trunks, rocks, buildings and
 *  editor props all live here). */
export function obstacleBlocked(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number): boolean {
  const dx = tx - ox;
  const dy = ty - oy;
  const dz = tz - oz;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-3) return false;
  const hit = rayObstacles(ox, oy, oz, tx, ty, tz);
  // `rayObstacles` sweeps the baked cylinders (trunks, rocks, editor props) and
  // reports the distance. A hit right at the eye is the tree the player is
  // standing against, not cover between the two bodies.
  return hit >= occlusionSettings.nearMiss && hit < len - 0.05;
}

/** One sight line: terrain only (the heightfield). A ridge counts when it
 *  clears the line by `clearance`. Endpoints are skipped — both bodies stand ON
 *  the ground, and their own footprints would otherwise read as cover. */
export function terrainBlocked(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number): boolean {
  const dx = tx - ox;
  const dy = ty - oy;
  const dz = tz - oz;
  if (Math.hypot(dx, dy, dz) < 1e-3) return false;
  const flat = Math.hypot(dx, dz);
  const steps = Math.max(2, Math.min(48, Math.ceil(flat / occlusionSettings.step)));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (terrainHeight(ox + dx * t, oz + dz * t) > oy + dy * t + occlusionSettings.clearance) {
      return true;
    }
  }
  return false;
}

/** P412: the SAME ground segment tested against TWO target heights (chest and
 *  head). Both lines share every sample's xz — only the line they are compared
 *  to differs — so one walk of the heightfield answers both. Returns a mask:
 *  bit 0 = chest blocked, bit 1 = head blocked. */
export function terrainBlockedTwo(
  ox: number, oy: number, oz: number,
  tx: number, tz: number, tyA: number, tyB: number,
): number {
  const dx = tx - ox;
  const dz = tz - oz;
  const flat = Math.hypot(dx, dz);
  if (flat < 1e-3) return 0;
  const dyA = tyA - oy;
  const dyB = tyB - oy;
  const steps = Math.max(2, Math.min(48, Math.ceil(flat / occlusionSettings.step)));
  const clear = occlusionSettings.clearance;
  let mask = 0;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const h = terrainHeight(ox + dx * t, oz + dz * t);
    if (!(mask & 1) && h > oy + dyA * t + clear) mask |= 1;
    if (!(mask & 2) && h > oy + dyB * t + clear) mask |= 2;
    if (mask === 3) break;
  }
  return mask;
}

/** One sight line: terrain first, then the baked obstacle table. */
export function sightBlocked(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number): boolean {
  return terrainBlocked(ox, oy, oz, tx, ty, tz)
    || obstacleBlocked(ox, oy, oz, tx, ty, tz);
}
