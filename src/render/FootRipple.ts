/**
 * Wading interaction field — a local height + foam-energy field driven by the
 * player's BODY and FEET (not just footfall points).
 *
 * Algorithm: the classic finite-difference wave equation (Evan Wallace's
 * WebGL water → jeantimex/webgpu-water, MIT), ported to this repo's pinned
 * three.js 0.184 compute + StorageTexture idiom (same shape as Caustics.ts).
 *
 * What changed in this revision (owner: "角色跟水的互动、踏水、溅水水花不满意"):
 *  1. STAMPS ARE SEGMENTS, NOT POINTS. A wading body displaces water along the
 *     whole path it travelled since the last step; the old code injected one
 *     round drop at the body centre on each footfall, so walking through a
 *     river produced a row of rings and nothing in between — no wake, no bow
 *     wave, no trail. Follows Three.js Water Pro's wake generators ("each
 *     generator stamps a disturbance along the path its object travelled since
 *     the previous frame", docs.threejswaterpro.com/guide/wake.html).
 *  2. A FOAM-ENERGY CHANNEL (b) with persistence. Whitewater in games is three
 *     layers — splash / surface foam / bubbles (Epic Niagara Fluids breakdown,
 *     80.lv). This module owns layer 2: energy is deposited by stamps and by
 *     breaking crests (Water Pro's `foamBreakThreshold` = surface steepness),
 *     then decays, so a waded path stays frothy for ~2 s instead of vanishing
 *     with the ring.
 *  3. FIXED TIMESTEP. Wave speed, damping and foam decay used to be "per
 *     frame", so a 120 Hz display damped the ring twice as fast and ran the
 *     wavefront at twice the speed of a 60 Hz one. Steps are now 1/60 s,
 *     accumulated (max 3 per frame).
 *  4. SMALLER, SHARPER PATCH: 32 m at 256² = 0.125 m/cell (was 64 m / 0.25 m).
 *     A foot is ~0.3 m wide; at 0.25 m the footfall was 1–2 cells.
 *  5. WAVE SPEED SET FROM THE BOW-WAVE ANGLE (see RIPPLE_WAVE_SPEED): the
 *     field used to run at 3.44 m/s, faster than the body, so the wake could
 *     never close into a V. It now runs at 0.55 m/s, which makes a wading body
 *     super-critical and produces a Kelvin-style bow wave from the plain wave
 *     equation — no fake sprite, and turning the body bends the arms for free.
 *  6. THE PATCH NO LONGER DRAGS THE FIELD WITH THE PLAYER (see setCenter).
 *     Re-centring used to write uCenter every frame without moving the texels,
 *     which slid the whole field through the world at walking speed: in the
 *     body's frame the field was stationary, so no wake could ever trail and
 *     rings visibly ran ahead of the legs. The centre is now quantised and the
 *     shift is applied as a whole-cell scroll on read.
 *
 * Design constraints (AGENT.md §4 / STATUS P284):
 *  - zero extra draw calls: ONE compute kernel per step into a ping-pong pair
 *    of StorageTextures, read back by WaterMaterial.
 *  - no production cost when idle: `tick()` early-returns once the field has
 *    settled (no stamps for SLEEP_S seconds).
 *
 * Texture channels: r = height (m), g = velocity (m/step), b = foam energy
 * (0..~1.5, dimensionless), a = 1.
 */

import { HalfFloatType, LinearFilter, Vector2, Vector4 } from 'three';
import type { ComputeNode, Renderer } from 'three/webgpu';
import { StorageTexture } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  Return,
  clamp,
  float,
  instanceIndex,
  int,
  smoothstep,
  texture,
  textureLoad,
  textureStore,
  uniform,
  uniformArray,
  uvec2,
  vec2,
  vec4,
} from 'three/tsl';
import type { NF, NV2, NV4 } from '../gpu/TSLTypes';

/** world metres spanned by one side of the patch */
export const FOOT_RIPPLE_PATCH = 32;
/** cells per side (256² = 65k threads) */
const RES = 256;
/** metres per cell — the finite difference in WaterMaterial uses this */
export const FOOT_RIPPLE_CELL = FOOT_RIPPLE_PATCH / RES;
/** fixed simulation step, seconds */
export const RIPPLE_STEP_DT = 1 / 60;
/**
 * Wave speed of the field, m/s. This one number decides whether a wading body
 * gets a BOW WAVE or only rings, because a moving disturbance only forms a V
 * when it outruns its own waves (Mach/Kelvin cone, half-angle asin(c/U)).
 *
 * The old value was 3.44 m/s (WAVE_K 0.42), i.e. faster than any wading speed,
 * so every ripple ran ahead of the legs and the wake could only ever be a set
 * of concentric circles — the "no bow wave" complaint. Real ripples of the
 * wavelength a leg makes (~0.5 m) travel at sqrt(g·λ/2π) ≈ 0.9 m/s and the
 * capillary-gravity minimum is 0.23 m/s, so 3.44 m/s was never physical
 * either; the rings raced across the 32 m patch.
 *
 * 0.55 m/s puts the cone where the eye expects it: at a shin-deep wade
 * (1.49 m/s) asin(0.55/1.49) = 21.7°, at a dry walk (1.77 m/s) 18.1° — both
 * within a degree or two of Kelvin's 19.47° for a real hull. Below ~0.55 m/s
 * (waist-deep, 0.49 m/s) the body is sub-critical again and correctly falls
 * back to plain rings.
 */
export const RIPPLE_WAVE_SPEED = 0.55;
/** velocity gain per step; c = cell/dt · sqrt(K/2), so K = 2·(c·dt/cell)² */
const WAVE_K = 2 * (RIPPLE_WAVE_SPEED * RIPPLE_STEP_DT / FOOT_RIPPLE_CELL) ** 2;
/**
 * Velocity damping per step. Chosen from the REACH, not from a time constant:
 * how far a ring gets before it halves is c / damping-rate, and the old pair
 * (3.44 m/s, 0.978 → halves in 0.52 s) gave 1.8 m. At the new 0.55 m/s the
 * same reach would need a 3.2 s half-life, which leaves the pond around a
 * standing player ringing for 15 s. 2.0 s (reach 1.1 m) is the compromise: a
 * footfall ring is still clearly visible, and the field is down to 12 % after
 * 6 s. The patch edge is now irrelevant — a wave needs 29 s to cross half the
 * patch and is long dead by then.
 */
const VISCOSITY = 0.5 ** (RIPPLE_STEP_DT / 2.0);
/** catch-up cap: never run more than this many steps in one frame */
const MAX_STEPS_PER_FRAME = 3;
/** stamps injected per step (body + bow + up to 2 feet + collar + remotes) */
export const MAX_RIPPLE_STAMPS = 8;
/**
 * Foam decay per step. 0.995^60 = 0.74 per second; with the linear floor the
 * VISIBLE trail (energy down to ~0.35) lasts about 2.2 s, i.e. ~4 m of wake at
 * walking pace. The previous 0.994 left a 0.7 m trail — the foam died before
 * it could read as a wake.
 */
const FOAM_PERSIST = 0.995;
/** linear floor subtracted per step so foam reaches exactly 0 in finite time */
const FOAM_FLOOR = 0.0008;
/** crest steepness (m per cell) at which a wave starts to froth */
const FOAM_BREAK = 0.06;
/** the crest must also be at least this high (m) before it froths */
const FOAM_CREST_H = 0.035;
/** foam energy deposited per step by a breaking crest */
const FOAM_CREST_RATE = 0.012;
/** hard ceiling on foam energy — a runaway field used to paint the whole patch */
const FOAM_MAX = 1.25;
/** seconds the field keeps simulating after the last stamp */
const SLEEP_S = 12;
/**
 * How far the body may drift from the patch centre before the patch is
 * shifted (P354). 5 m leaves 11 m of field around the body in every
 * direction, which is more than the longest wake (6 m) plus the foam trail.
 */
const RECENTER_MARGIN = 5;

/** One injection: a capsule from (ax,az) to (bx,bz) with a radius. */
export interface RippleStamp {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  /** metres */
  radius: number;
  /** metres of height; NEGATIVE pushes water down (a body entering it) */
  strength: number;
  /** foam energy deposited under the stamp */
  foam: number;
}

export class FootRipple {
  /**
   * Stable texture node handed to WaterMaterial. Its `.value` is flipped each
   * step so the material always samples the freshly written front buffer.
   */
  readonly texNode: ReturnType<typeof texture>;
  private readonly texA: StorageTexture;
  private readonly texB: StorageTexture;
  private readonly kernels: ComputeNode[];
  private readonly uCenter = uniform(new Vector2());
  /** per stamp: (ax, az, bx, bz) world metres */
  private readonly uSegA = uniformArray(
    Array.from({ length: MAX_RIPPLE_STAMPS }, () => new Vector4()),
  );
  /** per stamp: (radius m, strength m, foam, 0) */
  private readonly uSegB = uniformArray(
    Array.from({ length: MAX_RIPPLE_STAMPS }, () => new Vector4()),
  );
  private readonly uStampCount = uniform(0);
  private readonly uReset = uniform(0);
  /** whole-cell shift applied on the next read, in cells (x, y) */
  private readonly uScroll = uniform(new Vector2());
  /** world centre of the current patch (reset when the player teleports far) */
  private cx = 0;
  private cz = 0;
  private frontIndex = 0;
  private steps = 0;
  private acc = 0;
  /** seconds of simulation left before the field may sleep */
  private awake = 0;
  private queue: RippleStamp[] = [];
  private stamped = 0;

  constructor() {
    const make = (): StorageTexture => {
      const t = new StorageTexture(RES, RES);
      t.type = HalfFloatType;
      t.magFilter = LinearFilter;
      t.minFilter = LinearFilter;
      return t;
    };
    this.texA = make();
    this.texB = make();
    this.texNode = texture(this.texA);

    /**
     * One kernel per direction: WGSL forbids read+write of the same texture in
     * one dispatch, so A→B and B→A are separate pipelines and the CPU flips
     * `frontIndex` each step (Froxels/Erosion use the same AB/BA pattern).
     */
    const kernel = (src: StorageTexture, dst: StorageTexture): ComputeNode => {
      const k = Fn(() => {
        const i = instanceIndex;
        If(i.greaterThanEqual(RES * RES), () => {
          Return();
        });
        const x = i.mod(RES).toUint();
        const y = i.div(RES).toUint();
        const st = vec2(float(x), float(y)).div(RES);
        // P354: reads are SCROLLED by uScroll and zeroed outside the texture.
        // The patch has to follow the player, and the only exact way to move a
        // grid field is to shift it by a whole number of cells on read — the
        // old code re-centred every frame WITHOUT shifting, which dragged the
        // whole field along with the body (see setCenter). Out-of-range reads
        // return 0 instead of wrapping, so a shift brings in clean water at the
        // leading edge instead of the opposite side's ripples.
        const fx = float(x).add(this.uScroll.x);
        const fy = float(y).add(this.uScroll.y);
        const loadAt = (dx: number, dy: number) => {
          const qx = fx.add(dx);
          const qy = fy.add(dy);
          const inside = qx
            .greaterThanEqual(0)
            .and(qx.lessThan(RES))
            .and(qy.greaterThanEqual(0))
            .and(qy.lessThan(RES));
          const c = uvec2(qx.clamp(0, RES - 1).toUint(), qy.clamp(0, RES - 1).toUint());
          return textureLoad(src, c).mul(inside.select(float(1), float(0)));
        };
        const here = loadAt(0, 0);
        const h = here.x.toVar();
        const v = here.y.toVar();
        const f = here.z.toVar();

        If(this.uReset.equal(1), () => {
          textureStore(dst, uvec2(x, y), vec4(0, 0, 0, 1)).toWriteOnly();
        }).Else(() => {
          const hE = loadAt(1, 0).x;
          const hW = loadAt(-1, 0).x;
          const hN = loadAt(0, 1).x;
          const hS = loadAt(0, -1).x;
          const avg = hE.add(hW).add(hN).add(hS).mul(0.25);
          v.addAssign(avg.sub(h).mul(WAVE_K * 2));
          v.mulAssign(VISCOSITY);
          h.addAssign(v);

          // ---- stamps: capsule distance, cos-ramped profile --------------
          // A smooth bump that is 1 AT THE AXIS and 0 at the radius, with zero
          // slope at both ends so an injection does not tear the field. (The
          // previous revision had the sign flipped — 0 at the axis, 1 at the
          // radius — so every stamp drew a RING at its own radius and nothing
          // under the body. Those rings then propagated, their steep fronts
          // tripped the crest-foam deposit everywhere, and the whole patch
          // turned into a white sheet. See the foam cap below as well.)
          const wpos = this.uCenter.add(st.sub(0.5).mul(FOOT_RIPPLE_PATCH));
          const dh = float(0).toVar();
          const df = float(0).toVar();
          Loop(MAX_RIPPLE_STAMPS, ({ i: si }: { readonly i: ReturnType<typeof int> }) => {
            If(float(si).lessThan(this.uStampCount), () => {
              const a = this.uSegA.element(int(si)) as unknown as NV4;
              const b = this.uSegB.element(int(si)) as unknown as NV4;
              const pa = wpos.sub(a.xy);
              const ba = a.zw.sub(a.xy);
              const t = clamp(pa.dot(ba).div(ba.dot(ba).max(1e-6)), 0, 1);
              const d = pa.sub(ba.mul(t)).length();
              const prof = float(0.5).add(
                d.div(b.x.max(1e-4)).clamp(0, 1).mul(Math.PI).cos().mul(0.5),
              );
              dh.addAssign(prof.mul(b.y));
              df.addAssign(prof.mul(b.z));
            });
          });
          h.addAssign(dh);
          f.addAssign(df);

          // ---- foam: breaking crests deposit, everything decays -----------
          // A crest only froths where it is BOTH raised and steep. The height
          // gate is what keeps the deposit on the actual wavefront instead of
          // on every ripple the field happens to carry; without it a busy
          // patch accumulates foam everywhere and the water goes white.
          const steep = vec2(hE.sub(hW), hN.sub(hS)).length().mul(0.5);
          const breaking = smoothstep(FOAM_BREAK, FOAM_BREAK * 3, steep)
            .mul(smoothstep(FOAM_CREST_H, FOAM_CREST_H * 2.5, h));
          f.addAssign(breaking.mul(FOAM_CREST_RATE));
          f.mulAssign(FOAM_PERSIST);
          f.assign(f.sub(FOAM_FLOOR).max(0).min(FOAM_MAX));

          // Soft absorb at the patch edge so ripples do not reflect as a hard
          // square ring when they reach the boundary.
          const ex = st.x.sub(0.5).abs().mul(2);
          const ey = st.y.sub(0.5).abs().mul(2);
          const edge2 = ex.mul(ex).max(ey.mul(ey));
          const damp = float(1).sub(edge2.mul(edge2).mul(0.08));
          h.mulAssign(damp);
          f.mulAssign(damp);
          textureStore(dst, uvec2(x, y), vec4(h, v, f, 1)).toWriteOnly();
        });
      })().compute(RES * RES);
      k.setName('footRipple');
      return k;
    };
    this.kernels = [kernel(this.texA, this.texB), kernel(this.texB, this.texA)];
  }

  /**
   * Queue a capsule stamp. `strength` is metres of height (negative = the body
   * pushes water down); `foam` is deposited energy.
   */
  addStamp(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    radius: number,
    strength: number,
    foam = 0,
  ): void {
    this.queue.push({ ax, az, bx, bz, radius, strength, foam });
    if (this.queue.length > 24) this.queue.splice(0, this.queue.length - 24);
    this.awake = SLEEP_S;
  }

  /** Queue a round drop at one world point. Kept for the existing QA hooks. */
  addDrop(x: number, z: number, radius = 1.3, strength = -0.3, foam = 0.35): void {
    this.addStamp(x, z, x, z, radius, strength, foam);
  }

  /**
   * Move the patch towards (x, z).
   *
   * P354 — this used to be `this.cx = x` every frame, which is a BUG, not a
   * simplification: the kernel maps texel → world through uCenter, so moving
   * the centre WITHOUT moving the texels slides the entire field through the
   * world with the body. The wake was carried along with the legs, which is
   * why nothing ever formed a V (in the body's frame the field was simply
   * stationary) and why rings appeared to run ahead of the player. Only the
   * teleport case was handled, by clearing the field.
   *
   * Now the centre is quantised: it only moves when the body is more than
   * RECENTER_MARGIN from it, it moves by a WHOLE number of cells, and that
   * shift is applied on the next read (uScroll), which is an exact translation
   * — no advection, no resampling. A move larger than half the patch is still
   * a teleport and clears the field.
   */
  setCenter(x: number, z: number): void {
    if (Math.hypot(x - this.cx, z - this.cz) > FOOT_RIPPLE_PATCH * 0.5) {
      this.uReset.value = 1;
      this.uScroll.value.set(0, 0);
      this.queue.length = 0;
      this.awake = Math.max(this.awake, 0.2);
      this.cx = x;
      this.cz = z;
      this.uCenter.value.set(x, z);
      return;
    }
    const dx = x - this.cx;
    const dz = z - this.cz;
    if (Math.abs(dx) <= RECENTER_MARGIN && Math.abs(dz) <= RECENTER_MARGIN) return;
    const kx = Math.round(dx / FOOT_RIPPLE_CELL);
    const ky = Math.round(dz / FOOT_RIPPLE_CELL);
    if (kx === 0 && ky === 0) return;
    // accumulate: two setCenter calls before the next step must compose
    this.uScroll.value.set(this.uScroll.value.x + kx, this.uScroll.value.y + ky);
    this.cx += kx * FOOT_RIPPLE_CELL;
    this.cz += ky * FOOT_RIPPLE_CELL;
    this.uCenter.value.set(this.cx, this.cz);
    // a shift must be consumed by a step even if the field was asleep
    this.awake = Math.max(this.awake, 0.2);
  }

  get center(): NV2 {
    return this.uCenter as unknown as NV2;
  }

  /** Advance the field. `dt` is the frame time; steps run at a fixed 1/60 s. */
  tick(renderer: Renderer, dt = 1 / 60): void {
    const resetting = this.uReset.value === 1;
    if (!resetting && this.awake <= 0 && this.queue.length === 0) return;
    this.awake = Math.max(0, this.awake - Math.max(0, dt));
    this.acc = Math.min(this.acc + Math.max(0, dt), MAX_STEPS_PER_FRAME * RIPPLE_STEP_DT);
    let n = 0;
    while ((resetting && n === 0) || (this.acc >= RIPPLE_STEP_DT && n < MAX_STEPS_PER_FRAME)) {
      this.step(renderer);
      this.acc = Math.max(0, this.acc - RIPPLE_STEP_DT);
      n++;
    }
  }

  private step(renderer: Renderer): void {
    const count = Math.min(this.queue.length, MAX_RIPPLE_STAMPS);
    for (let s = 0; s < count; s++) {
      const q = this.queue[s] as RippleStamp;
      (this.uSegA.array[s] as Vector4).set(q.ax, q.az, q.bx, q.bz);
      (this.uSegB.array[s] as Vector4).set(q.radius, q.strength, q.foam, 0);
    }
    this.queue.splice(0, count);
    this.uStampCount.value = count;
    this.stamped += count;

    renderer.compute(this.kernels[this.frontIndex]);
    this.frontIndex = 1 - this.frontIndex;
    (this.texNode as unknown as { value: StorageTexture }).value =
      this.frontIndex === 0 ? this.texA : this.texB;
    // reset and scroll are one-shot: the destination buffer is now aligned to
    // the (possibly shifted) centre
    this.uReset.value = 0;
    this.uScroll.value.set(0, 0);
    this.steps++;
  }

  /** Debug counters for probes. `frame`/`wake` keep the old probe's names. */
  stats(): {
    frame: number;
    wake: number;
    pending: number;
    stamped: number;
    centre: [number, number];
  } {
    return {
      frame: this.steps,
      wake: this.awake,
      pending: this.queue.length,
      stamped: this.stamped,
      centre: [this.cx, this.cz],
    };
  }
}

/** Module singleton — shared by WaterMaterial and the game update, like Caustics. */
let instance: FootRipple | null = null;
export function footRipple(): FootRipple {
  if (!instance) instance = new FootRipple();
  return instance;
}

/**
 * Sample the whole field at a world xz: (height m, velocity, foam, 0), zero
 * outside the patch. One fetch — WaterMaterial derives slope AND foam from it.
 */
export function rippleField(xz: NV2): NV4 {
  const fr = footRipple();
  const st = xz.sub(fr.center).div(FOOT_RIPPLE_PATCH).add(0.5);
  const edge = st.sub(0.5).abs().mul(2);
  const mask = clamp(float(1).sub(edge.x.max(edge.y).sub(0.92).mul(12)), 0, 1);
  return (fr.texNode.sample(st) as unknown as NV4).mul(mask) as NV4;
}

/** Ripple height (metres) at a world xz, zero outside the patch. */
export function rippleHeight(xz: NV2): NF {
  return rippleField(xz).x as NF;
}

/** Foam energy (0..~1.5) at a world xz, zero outside the patch. */
export function rippleFoam(xz: NV2): NF {
  return rippleField(xz).z as NF;
}
