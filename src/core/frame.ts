/**
 * Fixed presentation frame: the game is always rendered at 16:9.
 *
 * The canvas no longer fills the window; it is the largest 16:9 rectangle that
 * fits, centred, with the leftover space left black. Everything that has to
 * agree with the picture — the camera aspect, the render size, the HUD box, the
 * pixel-space sizes in the tracer shader — must come from here, because any
 * other window-derived number is now wrong by the bar width.
 *
 * `barX`/`barY` are the half-thickness of each bar, published so probes that
 * crop in window coordinates can offset correctly.
 */

/** 16:9 — the only aspect the picture is authored and tested at. */
export const FRAME_ASPECT = 16 / 9;

export interface FrameBox {
  /** render width in CSS px (always matches height·16/9 to within a pixel) */
  width: number;
  /** render height in CSS px */
  height: number;
  /** half-thickness of one side bar (0 when the window is narrower than 16:9) */
  barX: number;
  /** half-thickness of one letterbox bar (0 when the window is wider than 16:9) */
  barY: number;
}

/**
 * Largest 16:9 box that fits in `winW` × `winH`.
 *
 * Integer pixels matter: a fractional size makes the canvas blur a half-pixel
 * and every probe that crops at a fixed offset drift by one row depending on the
 * window size. Width is rounded first and the height derived from it, so the
 * rendered aspect is 16:9 to within 1/(2·height) instead of being stretched.
 */
export function frameBox(
  winW: number = window.innerWidth,
  winH: number = window.innerHeight,
): FrameBox {
  const w = Math.max(1, Math.round(Math.min(winW, winH * FRAME_ASPECT)));
  const h = Math.max(1, Math.round(w / FRAME_ASPECT));
  return {
    width: w,
    height: h,
    barX: Math.max(0, Math.round((winW - w) / 2)),
    barY: Math.max(0, Math.round((winH - h) / 2)),
  };
}
