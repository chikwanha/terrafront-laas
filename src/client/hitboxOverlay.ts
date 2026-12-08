/**
 * P385: live hit-box wireframes for the zombie fleet (F1 / `?hitbox=1`).
 *
 * Draws EXACTLY the capsules the authority tests: for every body, sample its
 * live clip/phase from the baked table and draw the two capsule endpoints with
 * the static radius. No hand-copied preview geometry, no second construction —
 * that is the whole point of one capsule per bone.
 *
 * A capsule is drawn as two rings perpendicular to its axis plus the axis line,
 * which reads better than a box: the axis IS the bone, so a mismatch with the
 * drawn limb is immediately visible (and a bent elbow is two capsules meeting
 * at a point, the way real hitboxes work).
 */
import {
  Group, InterleavedBuffer, Line2NodeMaterial, Vector3,
} from 'three/webgpu';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { ENEMY_BODIES, enemyBodyIndex } from '../shared/enemies.js';
import { PLAYER_BODY_RADIUS, PLAYER_STAND_HEIGHT } from '../shared/playerHitbox.js';
import { parseHitCaps, sampleHitCaps, hitCapsFor } from '../shared/hitCaps.js';

export interface DebugMob {
  id: number; x: number; y: number; z: number; yaw: number; kind: number; deadMix: number;
  clip: number; clipT: number;
  /** P386: per-body drawn-size roll — the capsules are baked at bind size, so
   *  they must be multiplied by the same number the GPU scales the skin with. */
  bodyScale?: number;
}

const MAX_MOBS = 240;
/** Beyond this the wireframe is smaller than its own line width — not worth drawing. */
const MAX_DRAW_DIST = 400;
const RING = 6;
const CAPS = 18;
/** 2 rings + the axis line per capsule. */
const SEGS_PER_CAP = RING * 2 + 1;
const SEG_CAPACITY = MAX_MOBS * CAPS * SEGS_PER_CAP;
const FLASH_SECONDS = 0.35;

class Layer {
  readonly object: LineSegments2;
  private readonly data = new Float32Array(SEG_CAPACITY * 6);
  private readonly geometry: LineSegmentsGeometry;
  private readonly buffer: InterleavedBuffer;
  segments = 0;

  constructor(color: number, width: number) {
    const geo = new LineSegmentsGeometry();
    geo.setPositions(this.data);
    this.geometry = geo;
    this.buffer = (geo.getAttribute('instanceStart') as { data: InterleavedBuffer }).data;
    const material = new Line2NodeMaterial({
      color,
      linewidth: width,
      worldUnits: false,
      depthTest: false,
      depthWrite: false,
      transparent: false,
      toneMapped: false,
    });
    this.object = new LineSegments2(geo, material);
    this.object.frustumCulled = false;
    this.object.renderOrder = 20;
    geo.instanceCount = 0;
  }

  line(ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
    if (this.segments >= SEG_CAPACITY) return;
    const i = this.segments * 6;
    this.data[i] = ax; this.data[i + 1] = ay; this.data[i + 2] = az;
    this.data[i + 3] = bx; this.data[i + 4] = by; this.data[i + 5] = bz;
    this.segments += 1;
  }

  flush(): void {
    this.buffer.needsUpdate = true;
    this.geometry.instanceCount = this.segments;
  }
}

type Cap = { r: number; zone: number; mult: number; head: boolean; id: string };

export class HitboxOverlay {
  readonly group = new Group();
  private readonly head = new Layer(0xff4444, 4);
  private readonly torso = new Layer(0x22ddff, 3.5);
  private readonly limb = new Layer(0xffcc22, 3);
  /** P391: the PLAYER'S own capsule, so the body the claws test is visible next
   *  to the mobs' capsules. Separate colour: it is not a mob hitbox. */
  private readonly body = new Layer(0x7cf5a0, 5);
  private readonly flash = new Layer(0xffffff, 6);
  private readonly flashes = new Map<number, { zone: number; until: number }>();
  private readonly near: { m: DebugMob; d2: number }[] = [];
  private table: ReturnType<typeof parseHitCaps> | null = null;
  /** Capsules (radius + gameplay) per variant, merged once on load. */
  private caps: Cap[][] | null = null;
  private off = new Float32Array(0);
  private enabled = false;
  private readonly tmp = new Vector3();

  constructor() {
    // Shared file with the authority. If it is missing/still loading the
    // overlay simply draws nothing — never a broken frame.
    fetch('/data/hitcaps.bin')
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((buf) => {
        this.table = parseHitCaps(buf);
        // P390 shipped a THIRD body (woman_b). This array used to be a
        // two-element tuple, so `caps[enemyBodyIndex(3)]` was `undefined` and
        // the overlay threw on the first tall woman it drew — only with
        // ?hitbox=1 on, which is why it survived a release.
        this.caps = ENEMY_BODIES.map((_, i) => (hitCapsFor(this.table!, i) ?? []) as Cap[]);
        this.off = new Float32Array(this.table.caps * 6);
      })
      .catch((err) => console.warn('[hitbox] no capsule table:', err));
    this.group.name = 'qa-hitboxes';
    this.group.visible = false;
    this.group.add(this.head.object, this.torso.object, this.limb.object, this.flash.object, this.body.object);
  }

  get on(): boolean { return this.enabled; }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.group.visible = on;
    if (!on) {
      for (const l of [this.head, this.torso, this.limb, this.flash, this.body]) {
        l.segments = 0;
        l.flush();
      }
    }
  }

  /** Authority confirmed a hit: `zone` is 0 head / 1 torso / 2 limb. */
  flashHit(id: number, zone: number, now: number): void {
    this.flashes.set(id, { zone, until: now + FLASH_SECONDS });
  }

  /**
   * P391: the player's capsule — a vertical cylinder from the feet to
   * `PLAYER_STAND_HEIGHT`, radius `PLAYER_BODY_RADIUS`. Drawn at yaw 0 because a
   * cylinder is rotationally symmetric: there is nothing to orient, and the
   * claws test it the same way.
   */
  private drawPlayerBody(p: { x: number; y: number; z: number }): void {
    const L = this.body;
    const r = PLAYER_BODY_RADIUS;
    const y0 = p.y;
    const y1 = p.y + PLAYER_STAND_HEIGHT;
    const SEG = 12;
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI * 2;
      const a1 = ((i + 1) / SEG) * Math.PI * 2;
      const x0 = p.x + Math.cos(a0) * r;
      const z0 = p.z + Math.sin(a0) * r;
      const x1 = p.x + Math.cos(a1) * r;
      const z1 = p.z + Math.sin(a1) * r;
      L.line(x0, y0, z0, x1, y0, z1);
      L.line(x0, y1, z0, x1, y1, z1);
    }
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const cx = p.x + Math.cos(a) * r;
      const cz = p.z + Math.sin(a) * r;
      L.line(cx, y0, cz, cx, y1, cz);
    }
  }

  update(mobs: Iterable<DebugMob>, now: number, eyeX = 0, eyeZ = 0,
    player: { x: number; y: number; z: number } | null = null): void {
    if (!this.enabled || !this.table || !this.caps) return;
    const layers = [this.head, this.torso, this.limb, this.flash, this.body];
    for (const l of layers) l.segments = 0;

    // Nearest first: the old code took the first 160 slots, which are spread
    // over a 1 km map and leave nothing legible in front of the player.
    this.near.length = 0;
    for (const m of mobs) {
      if (m.deadMix > 0.9) continue;
      const dx = m.x - eyeX;
      const dz = m.z - eyeZ;
      const d2 = dx * dx + dz * dz;
      if (d2 <= MAX_DRAW_DIST * MAX_DRAW_DIST) this.near.push({ m, d2 });
    }
    this.near.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < this.near.length && i < MAX_MOBS; i++) {
      const m = this.near[i].m;
      const vi = enemyBodyIndex(m.kind ?? 1);
      const caps = this.caps[vi];
      const hit = this.flashes.get(m.id);
      const flashZone = hit && hit.until > now ? hit.zone : -1;
      if (hit && hit.until <= now) this.flashes.delete(m.id);
      const anim = sampleHitCaps(this.table, vi, m.clip ?? 0, m.clipT ?? 0, this.off);
      for (let ci = 0; ci < caps.length; ci++) {
        const c = caps[ci];
        const layer = c.zone === flashZone ? this.flash
          : (c.head ? this.head : c.zone === 1 ? this.torso : this.limb);
        drawCapsule(layer, m, anim, ci, c.r, c.zone === flashZone);
      }
    }
    if (player) this.drawPlayerBody(player);
    for (const l of layers) l.flush();
  }
}

/** Capsule endpoints (body frame) -> two rings + the axis, then yaw -> world. */
function drawCapsule(out: Layer, m: DebugMob, anim: Float32Array, ci: number, rBind: number,
  highlighted: boolean): void {
  const o = ci * 6;
  // P386: bind-space table -> this body's actual size (foot stays at y = 0).
  const k = m.bodyScale ?? 1;
  const ax = anim[o] * k, ay = anim[o + 1] * k, az = anim[o + 2] * k;
  const bx = anim[o + 3] * k, by = anim[o + 4] * k, bz = anim[o + 5] * k;
  const r = rBind * k;
  const cy = Math.cos(m.yaw || 0);
  const sy = Math.sin(m.yaw || 0);
  const at = (x: number, y: number, z: number): [number, number, number] =>
    // Same rotation the fleet's vertex shader uses (yaw + PI: the rig faces +Z,
    // the game faces -Z). Getting this wrong by one sign mirrors the whole
    // capsule set left-for-right, which is invisible at rest and obvious the
    // moment the body walks or lunges.
    [m.x - x * cy - z * sy, m.y + y, m.z - z * cy + x * sy];

  // Perpendicular basis for the rings: two unit axes orthogonal to the capsule.
  let ux = bx - ax; let uy = by - ay; let uz = bz - az;
  const len = Math.hypot(ux, uy, uz);
  const degenerate = len < 1e-4;
  if (degenerate) { ux = 0; uy = 1; uz = 0; } else { ux /= len; uy /= len; uz /= len; }
  // n = normalize(axis x up); if the axis is (nearly) vertical, use +X instead.
  let nx, ny, nz;
  if (Math.abs(uy) < 0.9) {
    nx = uy * 0 - uz * 1; ny = uz * 0 - ux * 0; nz = ux * 1 - uy * 0;
  } else {
    nx = uy * 0 - uz * 0; ny = uz * 1 - ux * 0; nz = ux * 0 - uy * 1;
  }
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  // v = axis x n (already unit because axis ⟂ n and both unit)
  const vx = uy * nz - uz * ny;
  const vy = uz * nx - ux * nz;
  const vz = ux * ny - uy * nx;

  const ringAt = (cx: number, cyy: number, cz: number): void => {
    let prev: [number, number, number] | null = null;
    for (let i = 0; i <= RING; i++) {
      const a = (i / RING) * Math.PI * 2;
      const ca = Math.cos(a) * r;
      const sa = Math.sin(a) * r;
      const p = at(cx + nx * ca + vx * sa, cyy + ny * ca + vy * sa, cz + nz * ca + vz * sa);
      if (prev) out.line(...prev, ...p);
      prev = p;
    }
  };
  if (!degenerate) {
    ringAt(ax, ay, az);
    ringAt(bx, by, bz);
  } else {
    // A sphere: three great circles is too many lines for QA; one is enough to
    // show a ball, the axis point already marks where it sits.
    ringAt(ax, ay, az);
  }
  out.line(...at(ax, ay, az), ...at(bx, by, bz));
  if (highlighted) out.line(...at(ax - nx * r, ay - ny * r, az - nz * r), ...at(ax + nx * r, ay + ny * r, az + nz * r));
}
