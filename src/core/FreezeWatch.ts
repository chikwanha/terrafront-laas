/**
 * P299: freeze watchdog for the LAN build.
 *
 * A 3-second freeze is not a stutter — the player sees a dead game and, unless
 * someone has devtools open, the evidence dies with the page. This watch turns
 * every long frame gap into one line in `logs/freeze.log` on the room server,
 * so the next occurrence can be read from disk instead of reproduced.
 *
 * Deliberately cheap: two floats and a compare on the normal path. Nothing is
 * allocated until a gap actually exceeds the threshold, and reports are capped
 * per session so a broken GPU cannot flood the log.
 *
 * `installFreezeWatch()` also owns the `device.lost` listener: Engine.ts only
 * wires `onuncapturederror`, which never fires for a lost device, so a hung
 * GPU used to leave no trace at all.
 */

import type { WebGPURenderer } from 'three/webgpu';

/** A gap longer than this is a freeze, not a frame-time hiccup. */
const FREEZE_MS = 400;
/** Hard cap per page session — a permanently broken device must not spam. */
const MAX_REPORTS = 12;
/** Ignore further gaps for this long after a report (one freeze = one line). */
const MIN_GAP_MS = 2000;
const RING = 8;

interface GpuInfo {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

interface WatchState {
  armed: boolean;
  reports: number;
  lastReportAt: number;
  bootAt: number;
  ring: number[];
  ringIndex: number;
  deviceLost: boolean;
  /** true once anything was written — probes read this instead of scraping console */
  sent: number;
}

const state: WatchState = {
  armed: false,
  reports: 0,
  lastReportAt: 0,
  bootAt: 0,
  ring: [],
  ringIndex: 0,
  deviceLost: false,
  sent: 0,
};

let rendererRef: WebGPURenderer | null = null;
let gpu: GpuInfo | null = null;
let context: Record<string, unknown> = {};

function post(payload: Record<string, unknown>): void {
  const body = JSON.stringify(payload);
  // keepalive: the player may reload right after a freeze, and the report has
  // to win that race — it is the only record of what happened.
  void fetch('/api/freeze', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json' },
    keepalive: true,
  }).catch(() => {});
  state.sent += 1;
}

/**
 * Installs the watchdog. `ctx` lands in every report — pass whatever identifies
 * the session (preset, world, dpr) so a report from someone else's machine is
 * still interpretable.
 */
export function installFreezeWatch(
  renderer: WebGPURenderer,
  ctx: Record<string, unknown> = {},
): void {
  rendererRef = renderer;
  context = { ...ctx, ua: navigator.userAgent, cores: navigator.hardwareConcurrency };
  state.bootAt = performance.now();

  // device lost never reaches onuncapturederror; this is the only signal.
  const dev = (renderer.backend as unknown as { device?: GPUDevice }).device;
  if (dev) {
    void dev.lost.then((info) => {
      state.deviceLost = true;
      // eslint-disable-next-line no-console
      console.error('[laas] GPU device lost:', info.reason, info.message);
      post({ kind: 'device-lost', reason: info.reason, message: info.message, ...snapshot() });
    });
  }

  // Adapter identity: the first thing anyone needs when a report says "froze".
  void (async () => {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return;
      const info = (adapter as unknown as { info?: GpuInfo }).info;
      if (info) gpu = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description };
    } catch {
      // no adapter info API (older Chrome) — the report still carries the UA
    }
  })();

  (window as unknown as { __freezeWatch?: WatchState }).__freezeWatch = state;
}

/** Boot hands control over once its own long frames are gone. */
export function armFreezeWatch(): void {
  state.armed = true;
  state.reports = 0;
  state.lastReportAt = 0;
  state.bootAt = performance.now();
}

function snapshot(): Record<string, unknown> {
  const r = rendererRef;
  const mem = r ? (r.info.memory as unknown as { programs: number; textures: number }) : null;
  return {
    ...context,
    gpu,
    t: Math.round(performance.now() - state.bootAt),
    heapMB: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
      ? Math.round((performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize / 1e6)
      : -1,
    programs: mem ? mem.programs : -1,
    textures: mem ? mem.textures : -1,
    drawCalls: r ? r.info.render.drawCalls : -1,
    triangles: r ? r.info.render.triangles : -1,
    deviceLost: state.deviceLost,
  };
}

/**
 * Called once per frame from Engine.frame with the TRUE gap (not the clamped
 * simulation dt). Keeps a short ring of recent gaps for context.
 */
export function watchFreeze(gapMs: number): void {
  if (!state.armed) return;

  if (state.ring.length < RING) state.ring.push(gapMs);
  else {
    state.ring[state.ringIndex] = gapMs;
    state.ringIndex = (state.ringIndex + 1) % RING;
  }

  if (gapMs < FREEZE_MS) return;
  if (state.reports >= MAX_REPORTS) return;
  const now = performance.now();
  if (now - state.lastReportAt < MIN_GAP_MS) return;
  state.lastReportAt = now;
  state.reports += 1;

  post({
    kind: 'freeze',
    gapMs: Math.round(gapMs),
    recent: state.ring.map((v) => Math.round(v * 10) / 10),
    ...snapshot(),
  });
}

/** Snapshot for probes / the debug panel. */
export function freezeWatchStats(): Readonly<WatchState> {
  return state;
}
