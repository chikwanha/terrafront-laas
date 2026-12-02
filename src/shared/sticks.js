/**
 * Analog stick shaping, shared by the gamepad poll and its acceptance script.
 *
 * The one rule that matters: a centred stick must produce an EXACT zero every
 * frame. Reading a pad is level-based (the browser re-reports the same axes for
 * as long as the stick is held), so any "only write when non-zero" shortcut
 * leaves the last push latched — the player keeps walking and the view keeps
 * spinning after the stick is released.
 */

/** Radial-free per-axis deadzone. Cheap pads idle around 0.02–0.08; 0.16 leaves
 *  plenty of travel on the outside while swallowing all of that drift. */
export const STICK_DEADZONE = 0.16;

/** Signed deadzone: 0 inside the ring, then re-scaled to the full 0..1 range so
 *  the first pixel past the ring does not jump. */
export function dead(v) {
  const a = Math.abs(v);
  if (!(a > STICK_DEADZONE)) return 0;
  const s = a > 1 ? 1 : a;
  return ((s - STICK_DEADZONE) / (1 - STICK_DEADZONE)) * Math.sign(v);
}

/**
 * Write one stick's two axes into `out` and return it. Unconditional by design:
 * calling this with a resting stick overwrites the previous push with 0/0.
 * `axes` is the raw `Gamepad.axes` array; Y is negated because the pad reports
 * up as negative while game space uses +Y for forward.
 */
export function readStick(axes, ix, iy, out) {
  out.x = dead(axes[ix] ?? 0);
  out.y = -dead(axes[iy] ?? 0);
  return out;
}

/** Magnitude of a shaped stick, for the analog-sprint threshold. */
export function stickMag(s) {
  return Math.hypot(s.x, s.y);
}
