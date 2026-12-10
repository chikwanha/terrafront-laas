/**
 * P409: gunshot hearing radii, in METRES, for the authority's zombie AI.
 *
 * Real-world reference (outdoor, free-field, recognisable as a gunshot rather
 * than a distant bang); the game map is only ~1.1 km across, so these are the
 * in-game values that PRESERVE the real ordering while still fitting the disc:
 *
 *   shotgun  12 ga  ~155 dB peak  -> 130 m   (short, fat report, dies fast)
 *   smg      9 mm   ~160 dB peak  -> 190 m
 *   carbine  5.56   ~160 dB peak  -> 250 m
 *   rifle    7.62   ~165 dB peak  -> 320 m   (sharp crack carries furthest)
 *
 * These are deliberately NOT "audibility at 0 dB" — a 7.62 report can carry
 * over a kilometre in still air. They are the distance at which a body reacts
 * as if it heard a threat, tuned down so one shot does not drag the whole map.
 *
 * Zero dependencies: both the panel (defaults, sliders) and the authority
 * (the actual radius) read the same module, and the panel's writes are mirrored
 * to the server with a `hearing` packet.
 */
export const GUN_HEARING_DEFAULT = Object.freeze({
  shotgun: 130,
  smg: 190,
  carbine: 250,
  rifle: 320,
});

/** Seconds a body keeps chasing the shooter after hearing the report. */
export const HEARING_HOLD_DEFAULT = 8;

const clamp = (v, lo, hi) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

/** Live radii. `let` + in-place writes: ES module bindings are read live. */
export const gunHearing = { ...GUN_HEARING_DEFAULT };
export let hearingHold = HEARING_HOLD_DEFAULT;

export function setGunHearing(weapon, metres) {
  if (!(weapon in gunHearing)) return gunHearing;
  gunHearing[weapon] = clamp(Number(metres), 20, 600);
  return gunHearing[weapon];
}

export function setHearingHold(seconds) {
  hearingHold = clamp(Number(seconds), 1, 40);
  return hearingHold;
}

/** Radius for one weapon key. Unknown keys fall back to the SMG figure. */
export function hearingRange(weapon) {
  return gunHearing[weapon] ?? GUN_HEARING_DEFAULT.smg;
}

export function resetHearing() {
  Object.assign(gunHearing, GUN_HEARING_DEFAULT);
  setHearingHold(HEARING_HOLD_DEFAULT);
}
