/**
 * P322 — live reticle DISPLAY knobs, owned by the F1 QA panel.
 *
 * These change how the crosshair circle is DRAWN; they never change the cone the
 * authority fires (that stays `spreadRadius`). Kept in its own module so
 * TerrafrontGame reads the numbers every frame and the panel can mutate them
 * without a rebuild or a circular import.
 *
 *   minRingPx   below this the circle is hidden entirely (ticks still carry the
 *               crosshair). Standing carbine is 0.4–0.6 px, so at the shipped
 *               1.2 px the breathing pulse is invisible at rest BY DESIGN —
 *               drop this to ~0.25 to watch it.
 *   ringAlpha   opacity of the 1 px circle stroke.
 *   displayGain multiplier on the drawn radius only. 1 = the honest cone. Any
 *               value > 1 is a debugging aid (the circle no longer equals the
 *               spread), which is why the default is 1.
 */
export const reticleTuning = {
  minRingPx: 1.2,
  ringAlpha: 0.38,
  displayGain: 1,
};

export const RETICLE_DEFAULTS = { ...reticleTuning };

export function resetReticleTuning(): void {
  Object.assign(reticleTuning, RETICLE_DEFAULTS);
}
