import { Object3D, ShadowNode } from 'three/webgpu';
import type { Light, LightShadow } from 'three/webgpu';

// P432 leak telemetry: `own` minus `disown` across ALL instances. A constant
// value means every rebuilt weapon's meshes left the skip sets; a growing one
// means removed meshes are still registered (and pin their material clones).
let shadowLiveTotal = 0;
function shadowLiveSync(delta: number): void {
  shadowLiveTotal += delta;
  const w = globalThis as unknown as { __tf?: Record<string, unknown> };
  w.__tf = w.__tf ?? {};
  w.__tf.selfShadowLive = shadowLiveTotal;
}

/**
 * P210b: a per-light shadow node that skips a fixed set of objects — used by
 * each avatar's chest torch so the holder never appears in their own shadow
 * map (the light sits ON the body; without this it paints a huge dark blob
 * ahead of the owner).
 *
 * Why not layers: three's shadow path filters objects in the drawing pipeline
 * with a bitwise `object.layers.test(camera.layers)` AND — an object is drawn
 * if it shares ANY layer with the shadow camera. The holder's meshes must stay
 * on layer 0 for every other camera, so no mask combination can exclude them
 * for exactly one light. The hook that CAN is per-shadow-node:
 * ShadowBaseNode.updateShadow sets the cached shadow render-object function on
 * the renderer, calls `this.renderShadow(frame)`, then restores it.
 *
 * r184 implementation (three 0.184): the r187 method override
 * `getShadowRenderObjectFunction` does not exist here — the helper is a
 * module-private, cache-keyed function. But `renderShadow(frame)` is the
 * officially documented override point ("more specialized shadow nodes might
 * require a custom shadow map rendering") and runs while the renderer's
 * render-object function is the cached shadow one. So we swap in a filtering
 * wrapper for exactly the duration of the map render and restore afterwards:
 *
 *   updateShadow: setRenderObjectFunction(cachedShadowFn)
 *     -> this.renderShadow(frame):   setRenderObjectFunction(wrapped(cachedShadowFn))
 *                                    super.renderShadow(frame)  // map render
 *                                    setRenderObjectFunction(cachedShadowFn)
 *   updateShadow: setRenderObjectFunction(previous)
 *
 * Cost: one Set.has per shadow-map object per frame. No extra passes, no
 * extra maps — strictly cheaper than letting the body into the map.
 */
export class SelfShadowNode extends ShadowNode {
  private readonly skip = new Set<Object3D>();
  private wrapped: ((...args: unknown[]) => void) | null = null;
  private wrappedFor: ((...args: unknown[]) => void) | null = null;

  constructor(light: Light) {
    // Light.shadow is typed only on the concrete light classes.
    super(light, (light as unknown as { shadow: LightShadow }).shadow);
  }

  /** Register one of the holder's meshes (idempotent). */
  own(object: Object3D): void {
    const was = this.skip.has(object);
    this.skip.add(object);
    if (!was) shadowLiveSync(1);
  }

  /** P432: counterpart of own() — a rebuilt weapon's meshes must leave the
   *  skip set, or the set pins every dead gun (and its material clones)
   *  alive forever: own() had no remove path and swaps accumulated. */
  disown(object: Object3D): void {
    if (this.skip.delete(object)) shadowLiveSync(-1);
  }

  /**
   * r184: called by ShadowBaseNode.updateShadow while the renderer's render
   * object function is the cached shadow-render fn. Swap in a wrapper that
   * drops the holder's meshes, render, then put the cached fn back.
   */
  renderShadow(
    frame: { renderer: { getRenderObjectFunction(): unknown; setRenderObjectFunction(fn: unknown): void } },
  ): void {
    const renderer = frame.renderer;
    const base = renderer.getRenderObjectFunction() as ((...args: unknown[]) => void) | null;
    // r184's @types lag the runtime: renderShadow exists on ShadowNode.prototype
    // but is absent from the .d.ts, so reach it through a prototype cast.
    const baseRender = (ShadowNode.prototype as unknown as { renderShadow: (f: typeof frame) => void }).renderShadow;
    if (base === null || this.skip.size === 0) {
      baseRender.call(this, frame as never);
      return;
    }
    // Cache the wrapper: the shadow node asks through here every shadow-map
    // render, and a fresh closure per frame would churn nothing but GC.
    if (this.wrapped === null || this.wrappedFor !== base) {
      const skip = this.skip;
      this.wrapped = (object, scene, camera, geometry, material, group, ...rest) => {
        if (skip.has(object as Object3D)) return;
        base(object, scene, camera, geometry, material, group, ...rest);
      };
      this.wrappedFor = base;
    }
    renderer.setRenderObjectFunction(this.wrapped);
    baseRender.call(this, frame as never);
    renderer.setRenderObjectFunction(base);
  }

  get skipped(): ReadonlySet<Object3D> {
    return this.skip;
  }
}
