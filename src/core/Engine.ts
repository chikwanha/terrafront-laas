/**
 * Engine — owns the WebGPURenderer, camera, frame loop, time, and stats.
 * All subsystems hook in via onUpdate(); per-frame stats are mirrored to
 * `window.__laas.stats` for the verification harness.
 */

import { ACESFilmicToneMapping, PerspectiveCamera, Scene } from 'three';
import { TimestampQuery, WebGPURenderer } from 'three/webgpu';
import { buildRequiredLimits } from './Diagnostics';
import { installMaterialKeyMemo } from '../render/ThreePatches';
import { FRAME_ASPECT, frameBox } from './frame';
import { installPositionInvariance } from '../render/VegPrepass';
import { GpuProfiler } from './GpuProfiler';
import { watchPipelines } from './PipelineWatch';
import { installFreezeWatch, watchFreeze } from './FreezeWatch';
import type { EngineStats, LaasHooks } from './Hooks';
import type { LaasParams } from './Params';

export type UpdateFn = (dt: number, worldTime: number) => void;

const P95_WINDOW = 120;

export class Engine {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly params: LaasParams;
  readonly hooks: LaasHooks;
  readonly stats: EngineStats;

  /** world-simulation time (sec) — frozen when ?freeze=1 */
  worldTime = 0;
  /** wall-clock elapsed (sec) since start */
  elapsed = 0;

  /**
   * P311: recompute the fixed 16:9 frame (camera aspect + drawing buffer).
   * Assigned by `create()`; the QA panel's dpr slider calls it after changing
   * the pixel ratio so the canvas keeps the frame's size.
   */
  applyFrame: () => void = () => undefined;
  /** when set, the frame loop renders through this instead of renderer.render */
  post: {
    render(): void;
    meter(renderer: WebGPURenderer): void;
    /** body distance to the square world bound (PostStack owns the ramp) */
    focusRadius?: number;
    /** P343: live torch cone for the screen-space shaft (PostStack only) */
    setTorchBeam?(
      ax: number, ay: number, az: number,
      dx: number, dy: number, dz: number,
      tanHalfAngle: number, length: number, color: number, gain: number,
      /** P346: 0..1 blend of the per-pixel coaxial gate (0 = always on) */
      axisFade?: number,
    ): void;
  } | null = null;

  private updateFns: UpdateFn[] = [];
  private lastT: number | null = null;
  /** P412: frame-time ring. A flat Float32Array with a write cursor replaces the
   *  grow-and-shift array, so the per-frame p95 costs no allocation at all. */
  private readonly frameMsRing = new Float32Array(P95_WINDOW);
  private readonly frameMsSort = new Float32Array(P95_WINDOW);
  private frameMsAt = 0;
  private frameMsFilled = 0;
  private frameMsP95 = 0;
  private p95Tick = 0;
  private fpsEma = 0;
  private frameCounter = 0;
  private settleWaiters: {
    frames: number;
    total: number;
    resolve: () => void;
    onFrame?: (done: number, total: number) => void;
  }[] = [];
  private timestampsSupported = false;
  private timestampPending = false;
  private profiler: GpuProfiler | null = null;

  private constructor(renderer: WebGPURenderer, params: LaasParams, hooks: LaasHooks) {
    this.renderer = renderer;
    this.params = params;
    this.hooks = hooks;
    this.scene = new Scene();
    // P311: the camera aspect is the FRAME's, not the window's — the canvas is
    // the largest centred 16:9 box now (see core/frame.ts).
    this.camera = new PerspectiveCamera(55, FRAME_ASPECT, 0.3, 30000);
    this.camera.position.set(0, 10, 30);
    this.stats = {
      fps: 0,
      frameMs: 0,
      frameMsP95: 0,
      drawCalls: 0,
      triangles: 0,
      frame: 0,
      counters: {},
      gpuPasses: {},
    };
    hooks.stats = this.stats;
  }

  static async create(params: LaasParams, hooks: LaasHooks): Promise<Engine> {
    const renderer = new WebGPURenderer({
      antialias: false,
      trackTimestamp: true,
      requiredLimits: hooks.diag ? buildRequiredLimits(hooks.diag) : {},
    });
    await renderer.init();
    // fail-loud: surface WebGPU validation errors (otherwise: silent black frames)
    const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
    if (device) {
      let reported = 0;
      device.onuncapturederror = (e: GPUUncapturedErrorEvent): void => {
        if (reported++ < 8) {
          // eslint-disable-next-line no-console
          console.error('[laas] WebGPU uncaptured error:', e.error.message);
        }
      };
    }
    const dprCap = params.dpr ?? Math.min(window.devicePixelRatio, 1.5);
    renderer.setPixelRatio(dprCap);
    const box = frameBox();
    renderer.setSize(box.width, box.height);
    // Temporary Phase-0 output transform; replaced by the post stack (Phase 2).
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;

    const container = document.getElementById('app');
    if (!container) throw new Error('#app container missing in index.html');
    container.appendChild(renderer.domElement);

    const engine = new Engine(renderer, params, hooks);
    // P299: a frozen frame leaves a line in logs/freeze.log on the room server;
    // `device.lost` is wired here because onuncapturederror never reports it.
    installFreezeWatch(renderer, { preset: params.preset, world: params.world, dpr: dprCap });
    engine.timestampsSupported = (hooks.diag?.features ?? []).includes('timestamp-query');
    if (engine.timestampsSupported) engine.profiler = new GpuProfiler(renderer);
    // depth-prepass correctness (see VegPrepass): position math must land
    // on identical depths across the depth-only and shaded pipelines
    installPositionInvariance(renderer);
    // shadow-pass render objects re-hash their material node graph every
    // frame (see ThreePatches) — memoize per material
    installMaterialKeyMemo(renderer);

    // P311 — fixed 16:9 presentation. One place computes the frame box so the
    // camera aspect, the drawing buffer and (in index.html) the HUD box can
    // never disagree; a mismatch shows up as a stretched weapon or a crosshair
    // that is off the aim point by the bar thickness.
    const applyFrame = (): void => {
      const b = frameBox();
      engine.camera.aspect = b.width / b.height;
      engine.camera.updateProjectionMatrix();
      renderer.setSize(b.width, b.height);
    };
    applyFrame();
    window.addEventListener('resize', applyFrame);
    window.addEventListener('orientationchange', applyFrame);
    engine.applyFrame = applyFrame;
    return engine;
  }

  onUpdate(fn: UpdateFn): void {
    this.updateFns.push(fn);
  }

  /** resolves after `frames` additional frames have been rendered */
  /**
   * Resolve after `frames` rAF ticks. `onFrame` gets the running count so a
   * boot screen can report progress inside a settle: the first frames of a
   * session each compile a pipeline and can take seconds, and a caller that
   * only hears "not yet" for ten of them cannot tell the player it is alive.
   */
  settle(frames = 8, onFrame?: (done: number, total: number) => void): Promise<void> {
    return new Promise((resolve) => {
      this.settleWaiters.push({ frames, total: frames, resolve, onFrame });
    });
  }

  start(): void {
    void this.renderer.setAnimationLoop((timeMs) => this.frame(timeMs));
  }

  private frame(timeMs: number): void {
    const t = timeMs / 1000;
    const rawDt = this.lastT === null ? 1 / 60 : t - this.lastT;
    this.lastT = t;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    this.elapsed += dt;
    if (!this.params.freeze) this.worldTime += dt;

    // CPU attribution (Phase 7): update = app-side per-frame work,
    // submit = three render+encode (excl. GPU; backpressure shows as the
    // gap between frameMs and cpu.update+cpu.submit)
    const c0 = performance.now();
    for (const fn of this.updateFns) fn(dt, this.worldTime);
    const c1 = performance.now();

    if (this.post) {
      this.post.meter(this.renderer); // exposure feedback from last frame's pass
      this.post.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    const c2 = performance.now();
    // P294: flag any pipeline that three compiles after boot (lazy = stutter).
    watchPipelines(this.renderer);
    // P299: rawDt is the true wall gap — a multi-second freeze must reach disk.
    watchFreeze(rawDt * 1000);
    this.stats.counters['cpu.updateMs100'] = Math.round((c1 - c0) * 100);
    this.stats.counters['cpu.submitMs100'] = Math.round((c2 - c1) * 100);
    this.collectStats(rawDt);

    if (this.settleWaiters.length > 0) {
      for (const w of this.settleWaiters) {
        w.frames -= 1;
        if (w.onFrame) w.onFrame(w.total - w.frames, w.total);
      }
      const done = this.settleWaiters.filter((w) => w.frames <= 0);
      this.settleWaiters = this.settleWaiters.filter((w) => w.frames > 0);
      for (const w of done) w.resolve();
    }
  }

  private collectStats(rawDt: number): void {
    const s = this.stats;
    const ms = rawDt * 1000;
    this.frameMsRing[this.frameMsAt] = ms;
    this.frameMsAt = (this.frameMsAt + 1) % P95_WINDOW;
    if (this.frameMsFilled < P95_WINDOW) this.frameMsFilled++;
    // The p95 is a 120-frame statistic; recomputing it 10× slower than the ring
    // moves costs nothing a reader can see and keeps the sort off the hot path.
    if (++this.p95Tick >= 10 || this.frameMsP95 === 0) {
      this.p95Tick = 0;
      const n = this.frameMsFilled;
      const buf = this.frameMsSort.subarray(0, n);
      buf.set(this.frameMsRing.subarray(0, n));
      buf.sort();
      this.frameMsP95 = buf[Math.min(n - 1, Math.floor(n * 0.95))] ?? ms;
    }
    const p95 = this.frameMsP95;
    const fpsNow = rawDt > 0 ? 1 / rawDt : 0;
    this.fpsEma = this.fpsEma === 0 ? fpsNow : this.fpsEma * 0.95 + fpsNow * 0.05;

    s.fps = this.fpsEma;
    s.frameMs = ms;
    s.frameMsP95 = p95;
    s.drawCalls = this.renderer.info.render.drawCalls;
    s.triangles = this.renderer.info.render.triangles;
    s.frame = this.frameCounter++;

    // resolve EVERY frame: the 2048-query pool only resets its write index
    // on resolve — the old every-10-frames cadence overflowed it (≈100
    // timed contexts/frame), killing per-pass attribution and warning once
    if (this.timestampsSupported && !this.timestampPending) {
      this.timestampPending = true;
      Promise.all([
        this.renderer.resolveTimestampsAsync(TimestampQuery.RENDER),
        this.renderer.resolveTimestampsAsync(TimestampQuery.COMPUTE),
      ])
        .then(() => {
          if (this.profiler) {
            this.profiler.collect(s.gpuPasses);
          } else {
            s.gpuPasses['render'] = this.renderer.info.render.timestamp;
            s.gpuPasses['compute'] = this.renderer.info.compute.timestamp;
          }
        })
        .catch(() => {
          /* timestamps unsupported mid-run — ignore */
        })
        .finally(() => {
          this.timestampPending = false;
        });
    }
  }
}
