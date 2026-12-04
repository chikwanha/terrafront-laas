/**
 * P322 — live reticle DISPLAY knobs, owned by the F1 QA panel.
 *
 * These change how the crosshair circle is DRAWN; they never change the cone the
 * authority fires (that stays `spreadRadius`). Kept in its own module so
 * TerrafrontGame reads the numbers every frame and the panel can mutate them
 * without a rebuild or a circular import.
 *
 *   minRingPx   the circle fades in over `[0.7·minRingPx, minRingPx]` and is
 *               gone below that (ticks still carry the crosshair). P323: the
 *               standing first shot is now a real 5–6 MOA cone (≈1.1 px at
 *               720p), so the floor came down from 1.2 to 0.85 — the pulse is
 *               finally on screen instead of being clipped away.
 *   ringAlpha   opacity of the 1 px circle stroke.
 *   displayGain multiplier on the drawn radius only. 1 = the honest cone. Any
 *               value > 1 is a debugging aid (the circle no longer equals the
 *               spread), which is why the default is 1.
 */
export const reticleTuning = {
  minRingPx: 0.85,
  ringAlpha: 0.38,
  displayGain: 1,
};

export const RETICLE_DEFAULTS = { ...reticleTuning };

export function resetReticleTuning(): void {
  Object.assign(reticleTuning, RETICLE_DEFAULTS);
}
