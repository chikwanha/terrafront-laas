/**
 * Footstep ripples — player-driven local height field (footfalls in water).
 *
 * Algorithm is the classic finite-difference wave equation (Evan Wallace's
 * WebGL water → jeantimex/webgpu-water, MIT), ported to this repo's pinned
 * three.js 0.184 compute + StorageTexture idiom (same shape as Caustics.ts).
 * The trigger is DIFFERENT from the source demos: drops are injected at real
 * footfall phase (`Avatar.legCycles`, one full cycle = two steps), and only
 * while the player's feet are actually under the baked water surface.
 *
 * Design constraints (see AGENT.md §4 / STATUS P284):
 *  - zero extra draw calls: the field is baked by ONE compute kernel per frame
 *    into a ping-pong pair of StorageTextures, read back by WaterMaterial.
 *  - local patch: 64 m square centred on the player, 256² cells = 0.25 m/cell.
 *    A footstep ripple is ~1–3 m wide, so 0.25 m gives ≥4 samples/wavelength.
 *    The patch follows the camera; on a big move the field is cleared.
 *  - no production cost when idle: `tick()` early-returns when no drop has
 *    been queued and the field has settled.
 *
 * Texture channels: r = height (m), g = velocity (m/step). A footfall injects
 * a NEGATIVE impulse (down into the water); the crest rings out afterwards.
 */

import { HalfFloatType, LinearFilter, Vector2, Vector4 } from 'three';
import type { ComputeNode, Renderer } from 'three/webgpu';
import { StorageTexture } from 'three/webgpu';
import {
  Fn,
  If,
  Return,
  clamp,
  float,
  instanceIndex,
  texture,
  textureLoad,
  textureStore,
  uniform,
  uvec2,
  vec2,
  vec4,
} from 'three/tsl';
import type { NF, NV2, NV4 } from '../gpu/TSLTypes';

/** world metres spanned by one side of the patch */
export const FOOT_RIPPLE_PATCH = 64;
/** cells per side (256² = 65k threads) */
const RES = 256;
/** velocity gain per step: 0.42 stays CFL-stable but slows the wavefront */
const WAVE_K = 0.42;
/** velocity damping per step: 0.972 kills the ring early so it stays LOCAL
 *  (0.992 let it crawl across the whole 64 m patch — owner: "范围太大") */
const VISCOSITY = 0.972;
/** compute steps per frame — 1 halves the on-screen wave speed vs the demo */
const STEPS = 1;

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
  private readonly uDrop = uniform(new Vector4(0, 0, 0, 0)); // xz world / radius / strength
  private readonly uDropActive = uniform(0);
  private readonly uReset = uniform(0);
  /** world centre of the current patch (reset when the player teleports far) */
  private cx = 0;
  private cz = 0;
  private frontIndex = 0;
  private frame = 0;
  /** frames left with live energy — lets tick() sleep when nothing is moving */
  private wake = 0;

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
        const here = textureLoad(src, uvec2(x, y));
        const h = here.x.toVar();
        const v = here.y.toVar();

        If(this.uReset.equal(1), () => {
          textureStore(dst, uvec2(x, y), vec4(0, 0, 0, 1)).toWriteOnly();
        }).Else(() => {
          const ix = (dx: number): ReturnType<typeof uvec2> =>
            uvec2(x.add(RES + dx).mod(RES), y);
          const iy = (dy: number): ReturnType<typeof uvec2> =>
            uvec2(x, y.add(RES + dy).mod(RES));
          const avg = textureLoad(src, ix(1)).x
            .add(textureLoad(src, ix(-1)).x)
            .add(textureLoad(src, iy(1)).x)
            .add(textureLoad(src, iy(-1)).x)
            .mul(0.25);
          v.addAssign(avg.sub(h).mul(WAVE_K * 2));
          v.mulAssign(VISCOSITY);
          h.addAssign(v);

          // Inject a footfall: world xz → patch uv. The cos ramp starts at 0
          // slope so the impulse does not tear the field (source demo recipe).
          If(this.uDropActive.equal(1), () => {
            const dc = this.uDrop.xy.sub(this.uCenter).div(FOOT_RIPPLE_PATCH).add(0.5);
            const rad = this.uDrop.z.div(FOOT_RIPPLE_PATCH).max(1e-5);
            const d = clamp(float(1).sub(st.sub(dc).length().div(rad)), 0, 1);
            h.addAssign(float(0.5).sub(d.mul(Math.PI).cos().mul(0.5)).mul(this.uDrop.w));
          });

          // Soft absorb at the patch edge so ripples do not reflect as a hard
          // square ring when they reach the boundary.
          const ex = st.x.sub(0.5).abs().mul(2);
          const ey = st.y.sub(0.5).abs().mul(2);
          const edge2 = ex.mul(ex).max(ey.mul(ey));
          h.mulAssign(float(1).sub(edge2.mul(edge2).mul(0.08)));
          textureStore(dst, uvec2(x, y), vec4(h, v, 0, 1)).toWriteOnly();
        });
      })().compute(RES * RES);
      k.setName('footRipple');
      return k;
    };
    this.kernels = [kernel(this.texA, this.texB), kernel(this.texB, this.texA)];
  }

  /** Queue a ripple in world coordinates. `radius` in metres, `strength` in m. */
  addDrop(x: number, z: number, radius = 2.2, strength = -0.35): void {
    this.uDrop.value.set(x, z, radius, strength);
    this.uDropActive.value = 1;
    this.wake = 90; // ~1.5 s at 60 fps — with 0.972 damping the ring is gone already
  }

  /**
   * Move the patch; a move > 24 m clears it (the field cannot be translated
   * without advecting it, and a teleport would otherwise drag old ripples).
   */
  setCenter(x: number, z: number): void {
    if (Math.hypot(x - this.cx, z - this.cz) > 24) {
      this.uReset.value = 1;
      this.wake = 0;
    }
    this.cx = x;
    this.cz = z;
    this.uCenter.value.set(x, z);
  }

  get center(): NV2 {
    return this.uCenter as unknown as NV2;
  }

  tick(renderer: Renderer): void {
    if (this.wake <= 0 && this.uReset.value === 0) return;
    for (let s = 0; s < STEPS; s++) {
      renderer.compute(this.kernels[this.frontIndex]);
      this.frontIndex = 1 - this.frontIndex;
      (this.texNode as unknown as { value: StorageTexture }).value =
        this.frontIndex === 0 ? this.texA : this.texB;
      // Drop + reset are one-shot: consume after the first step so a queued
      // footfall is not injected twice.
      if (s === 0) {
        this.uDropActive.value = 0;
        this.uReset.value = 0;
      }
    }
    this.frame++;
    if (this.wake > 0) this.wake--;
  }

  /** Debug counters for probes. */
  stats(): { frame: number; wake: number; centre: [number, number] } {
    return { frame: this.frame, wake: this.wake, centre: [this.cx, this.cz] };
  }
}

/** Module singleton — shared by WaterMaterial and the game update, like Caustics. */
let instance: FootRipple | null = null;
export function footRipple(): FootRipple {
  if (!instance) instance = new FootRipple();
  return instance;
}

/** Sample the ripple height (metres) at a world xz, zero outside the patch. */
export function rippleHeight(xz: NV2): NF {
  const fr = footRipple();
  const st = xz.sub(fr.center).div(FOOT_RIPPLE_PATCH).add(0.5);
  const edge = st.sub(0.5).abs().mul(2);
  const mask = clamp(float(1).sub(edge.x.max(edge.y).sub(0.92).mul(12)), 0, 1);
  return (fr.texNode.sample(st) as unknown as NV4).x.mul(mask) as NF;
}
