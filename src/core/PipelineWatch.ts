/**
 * P294: catch "first use" pipeline compiles before the player does.
 *
 * Every stutter of this family had the same shape: a material / compute kernel
 * that exists in code but is only drawn (or dispatched) the first time the
 * player performs some action. three/WebGPU then builds the pipeline inside the
 * frame that action happens, and the player sees a hitch — weapon swap (P291),
 * first burst (P292), first zombie on screen (P293).
 *
 * Warm-up calls fix the cases we know about. This watch is how we find the ones
 * we don't: it polls three's program/geometry/texture counters once per frame
 * (three integer compares) and reports every growth that happens AFTER boot,
 * together with the frame duration at that moment. A new program during play is
 * by definition a lazy compile — the entry names the frame and how long it cost.
 *
 * Cost when nothing changes: 3 reads + 3 compares. No allocation, no strings.
 */

import type { WebGPURenderer } from 'three/webgpu';

export interface PipelineEvent {
  /** wall time since the watch was installed, ms */
  t: number;
  /** frame duration at the growth, ms */
  dt: number;
  /** frame index since install */
  frame: number;
  programs: number;
  dPrograms: number;
  dGeometries: number;
  dTextures: number;
  drawCalls: number;
  triangles: number;
}

interface WatchState {
  events: PipelineEvent[];
  /** Growth only counts as a fault after boot hands control to the player. */
  armed: boolean;
  frames: number;
  programs: number;
  geometries: number;
  textures: number;
  /** Largest frame seen while armed — the honest "worst hitch" number. */
  maxDt: number;
}

const state: WatchState = {
  events: [],
  armed: false,
  frames: 0,
  programs: 0,
  geometries: 0,
  textures: 0,
  maxDt: 0,
};

let installed = false;
let t0 = performance.now();
let last = performance.now();

/**
 * Polls the renderer once per frame. Safe to call before `arm()`: the counters
 * are seeded silently, which is exactly what we want during boot warm-ups.
 */
export function watchPipelines(renderer: WebGPURenderer): void {
  if (!installed) {
    installed = true;
    t0 = performance.now();
    last = performance.now();
    const mem = renderer.info.memory as unknown as {
      programs: number;
      geometries: number;
      textures: number;
    };
    state.programs = mem.programs;
    state.geometries = mem.geometries;
    state.textures = mem.textures;
    (window as unknown as { __pipewatch?: WatchState }).__pipewatch = state;
  }

  const now = performance.now();
  const dt = now - last;
  last = now;
  state.frames += 1;
  if (state.armed && dt > state.maxDt) state.maxDt = dt;

  const mem = renderer.info.memory as unknown as {
    programs: number;
    geometries: number;
    textures: number;
  };
  const dPrograms = mem.programs - state.programs;
  const dGeometries = mem.geometries - state.geometries;
  const dTextures = mem.textures - state.textures;
  state.programs = mem.programs;
  state.geometries = mem.geometries;
  state.textures = mem.textures;

  // Geometry/texture churn is normal (mobs, decals) — only a new PROGRAM means
  // code was compiled. Report it; the caller decides whether to warm it away.
  if (!state.armed || dPrograms <= 0) return;

  const ev: PipelineEvent = {
    t: Math.round(now - t0),
    dt: Math.round(dt * 10) / 10,
    frame: state.frames,
    programs: mem.programs,
    dPrograms,
    dGeometries,
    dTextures,
    drawCalls: renderer.info.render.drawCalls,
    triangles: renderer.info.render.triangles,
  };
  state.events.push(ev);
  // eslint-disable-next-line no-console
  console.warn(
    `[pipewatch] +${dPrograms} program(s) compiled mid-play at ${ev.t} ms (frame ${ev.dt} ms) — ` +
    'warm this material during boot',
  );
}

/** Start counting. Called once the boot overlay is gone. */
export function armPipelineWatch(): void {
  state.armed = true;
  state.events.length = 0;
  state.maxDt = 0;
}

/** Snapshot for probes / the debug panel. */
export function pipelineWatchStats(): Readonly<WatchState> & { maxDt: number } {
  return state;
}
