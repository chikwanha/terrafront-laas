/**
 * P194: player-facing quality tiers. The old QUALITY table in main.ts was a
 * two-way `mobile ? cheap : full` literal — good as a device budget, useless
 * as a player control. This module owns the presets, the *separate*
 * localStorage record (never the shared debug-settings.json: that file is
 * server-global and one QA session must not rewrite everyone's GPU budget),
 * and the FPS-driven resolution governor.
 *
 * IMPORTANT: two fields here are CONSTRUCTION-TIME only. `shadowCascades` /
 * `shadowMapSize*` are read when CSMShadowNode clones its lights; resizing a
 * live ShadowNode render target makes WebGPU reject the shadow submit every
 * frame (see main.ts::tuneCsm). `grassDensity` / `grassRange` are baked into
 * instance-buffer capacities by `new Grass()`. Changing those at runtime is a
 * reload, not a slider write — the panel says so explicitly.
 */
export const QUALITY_STORAGE_KEY = 'terrafront-quality-v1';

/**
 * Anti-aliasing (P200). Two independent switches, both stored as 0/1:
 *   fxaa — post-process FXAA in SkySystem.outputNode. Real-time: the output
 *          node is rebuilt on toggle, so OFF costs literally nothing.
 *   msaa — scene-pass MSAA, a constructor argument of WebGPURenderer. OFF on
 *          every tier, including high: resolved colour and resolved depth
 *          disagree on 1px alphaTest silhouettes and draw a bright outline
 *          (P195). Only an A/B tool now, and it needs a reload.
 */
const AA_FXAA = true;
const AA_MSAA = false;

/** All values are BEFORE the devicePixelRatio clamp. renderScale is the cap. */
export const PRESETS = Object.freeze({
  low: Object.freeze({
    renderScale: 1, shadowTier: 1,
    shadowCascades: 2, shadowMapSize: 1024, shadowMapSizeNear: 2048,
    // P225: the island is ~940 m across after the 5x map; splits below are kept
    // at their old absolute metre marks so the near cascade does not lose its
    // leaf dapple just because the far reach grew.
    shadowMaxFar: 900, shadowBreaks: [0.059, 1], shadowSplitM: [53],
    shadowMargin: 140, shadowPads: [24, 200],
    forestNear: 0.8, forestMid: 0.75, grassRange: 0.75, grassDensity: 0.7,
    cloudSteps: 14, cloudMaxSteps: 14, aoScale: 0.25, aoSamples: 4,
    godraySteps: 8, volumeScale: 1,
    fxaa: AA_FXAA, msaa: AA_MSAA,
  }),
  medium: Object.freeze({
    renderScale: 1.25, shadowTier: 1,
    shadowCascades: 3, shadowMapSize: 1024, shadowMapSizeNear: 2048,
    shadowMaxFar: 1100, shadowBreaks: [0.043, 0.123, 1], shadowSplitM: [47, 135],
    shadowMargin: 170, shadowPads: [24, 64, 240],
    forestNear: 0.9, forestMid: 0.9, grassRange: 0.85, grassDensity: 0.85,
    cloudSteps: 14, cloudMaxSteps: 48, aoScale: 0.5, aoSamples: 4,
    godraySteps: 10, volumeScale: 0.75,
    fxaa: AA_FXAA, msaa: AA_MSAA,
  }),
  high: Object.freeze({
    renderScale: 1.75, shadowTier: 2,
    shadowCascades: 3, shadowMapSize: 2048, shadowMapSizeNear: 3072,
    shadowMaxFar: 1400, shadowBreaks: [0.035, 0.11, 1], shadowSplitM: [49, 154],
    shadowMargin: 200, shadowPads: [24, 56, 280],
    forestNear: 1, forestMid: 1, grassRange: 1, grassDensity: 1,
    cloudSteps: 14, cloudMaxSteps: 48, aoScale: 0.5, aoSamples: 8,
    godraySteps: 12, volumeScale: 0.75,
    fxaa: AA_FXAA, msaa: AA_MSAA,
  }),
});

export const PRESET_NAMES = Object.freeze(['low', 'medium', 'high']);
/** Player-editable subset; everything else comes from the preset. */
const EDITABLE = Object.freeze({
  renderScale: [0.6, 2], shadowTier: [0, 2], cloudSteps: [6, 48], grassDensity: [0.4, 1],
  // P225: shadow reach is a live CSM setting (no new targets), unlike cascade
  // count / map size. Range covers the old 380 m up to the whole 1144 m map.
  shadowMaxFar: [380, 1800],
  // 0/1 switches. Kept in this record (not debug-settings.json) for the same
  // reason as the rest of perf.*: AA is a per-machine budget, not room state.
  fxaa: [0, 1], msaa: [0, 1],
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function detectPreset({ mobile = false, webgl = false } = {}) {
  return mobile || webgl ? 'low' : 'high';
}

/** Fresh copy: callers mutate QUALITY at boot (WebGL emergency trim), so a
 *  frozen PRESETS object must never be handed out directly. */
export function presetValues(preset) {
  const p = PRESETS[preset] || PRESETS.high;
  return {
    ...p,
    // Booleans in the preset table, 0/1 numbers everywhere downstream: the
    // panel stores them through the same clamped numeric path as the sliders,
    // and main.ts compares them against 1.
    fxaa: p.fxaa ? 1 : 0,
    msaa: p.msaa ? 1 : 0,
    shadowBreaks: p.shadowBreaks.slice(),
    shadowSplitM: p.shadowSplitM.slice(),
    shadowPads: p.shadowPads.slice(),
  };
}

/** localStorage is optional (private mode / node tests); failures are silent. */
function readRaw() {
  try {
    const store = globalThis.localStorage;
    const text = store && store.getItem(QUALITY_STORAGE_KEY);
    if (!text) return null;
    const raw = JSON.parse(text);
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

/** Returns `{ preset, values }`: the saved preset's construction values plus
 *  only the four whitelisted overrides, all range-checked. */
export function loadQuality(env = {}) {
  const fallback = detectPreset(env);
  const raw = readRaw();
  const preset = raw && PRESETS[raw.preset] ? raw.preset : fallback;
  const values = presetValues(preset);
  for (const [key, [lo, hi]] of Object.entries(EDITABLE)) {
    const v = num(raw && raw[key]);
    if (v !== null) values[key] = clamp(v, lo, hi);
  }
  values.cloudSteps = Math.round(values.cloudSteps);
  values.shadowTier = Math.round(values.shadowTier);
  values.fxaa = values.fxaa >= 0.5 ? 1 : 0;
  values.msaa = values.msaa >= 0.5 ? 1 : 0;
  return { preset, values };
}

export function saveQuality(preset, values) {
  const body = { preset };
  for (const key of Object.keys(EDITABLE)) body[key] = values[key];
  try { globalThis.localStorage?.setItem(QUALITY_STORAGE_KEY, JSON.stringify(body)); } catch { /* private mode */ }
  return body;
}

/** Cap the requested ratio by the real device ratio, then by the governor. */
export function effectivePixelRatio(devicePixelRatio, renderScale, adaptive) {
  return Math.min(devicePixelRatio || 1, Math.max(0.4, renderScale * adaptive));
}

/** FPS governor: drop after 1.5 s below 45, recover after 3 s above 58.
 *  Hysteresis stops the 0.4 s FPS window from oscillating the resolution. */
export function createAdaptive() {
  let scale = 1;
  // null, not 0: performance.now() can legitimately be 0 on the first window,
  // and `if (!lowAt)` would then restart the timer every tick (the governor
  // would never drop). Found by the node test, not by eyeballing.
  let lowAt = null;
  let highAt = null;
  return {
    get scale() { return scale; },
    reset() { scale = 1; lowAt = null; highAt = null; },
    update(fps, now) {
      if (fps > 0 && fps < 45) {
        highAt = null;
        if (lowAt === null) lowAt = now;
        if (now - lowAt >= 1500 && scale > 0.6) {
          scale = Math.max(0.6, Math.round((scale - 0.1) * 100) / 100);
          lowAt = now;
        }
      } else if (fps >= 58) {
        lowAt = null;
        if (highAt === null) highAt = now;
        if (now - highAt >= 3000 && scale < 1) {
          scale = Math.min(1, Math.round((scale + 0.1) * 100) / 100);
          highAt = now;
        }
      } else {
        lowAt = null;
        highAt = null;
      }
      return scale;
    },
  };
}
