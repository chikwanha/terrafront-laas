/**
 * God-mode free camera for QA / terrain debugging.
 *
 * The gameplay camera is rebuilt every frame from the authoritative player
 * position (see TerrafrontGame's camera boom). A free camera cannot live in
 * that path — the next network tick would snap it back to the body. Instead
 * this module runs AFTER the normal camera layout and overwrites the camera
 * pose only while enabled. Nothing about movement, shooting or the server is
 * touched: the body keeps standing where it was, the camera flies alone.
 *
 * Look uses its OWN yaw/pitch (not Controls'): the gameplay aim pitch is
 * clamped to ±38°/60°, which makes straight-down terrain inspection impossible.
 * Mouse input is read from the same pointer-lock stream; the F1 panel's
 * panelMode gate stops a focused slider from steering the camera.
 *
 * Controls (while enabled):
 *  WASD / arrows — fly along the view (W/S) and strafe (A/D)
 *  Space / E     — ascend        Ctrl / Q / C — descend
 *  Shift         — ×4 speed      Alt — ×0.25 precision
 *  Mouse         — look (requires pointer lock — click the canvas once)
 */
import type { PerspectiveCamera } from 'three';
import { Vector3 } from 'three';
import type { Engine } from '../core/Engine';

/** P435: module-level mirror of the fly camera's `enabled`. The game-mode
 *  wheel handler (input.ts) reads this to stand down while the flythrough owns
 *  the wheel — a direct import of the instance would need an init-order dance,
 *  and this costs one assignment. */
export const freeFlyActive = { value: false };

const DEFAULT_SPEED = 40;      // metres / second
const LOOK_SENS = 0.0022;      // same as Controls
const PITCH_LIMIT = Math.PI / 2 - 0.02;
const FAST = 4;
const SLOW = 0.25;

export interface FreeFlyControls {
  enabled: boolean;
  speed: number;                // user-facing base speed (m/s)
  getPosition(): [number, number, number];
  setPanelMode(on: boolean): void;
}

export function installFreeFly(
  engine: Engine,
  camera: PerspectiveCamera,
  canvas: HTMLCanvasElement,
  /** Lets the game skip its third-person boom while the rig owns the camera. */
  onEnabledChange?: (on: boolean) => void,
): FreeFlyControls {
  const pos = new Vector3();
  const fwd = new Vector3();
  const right = new Vector3();
  const up = new Vector3(0, 1, 0);
  const move = new Vector3();
  const tmp = new Vector3();
  const keys = new Set<string>();
  let speed = DEFAULT_SPEED;
  let enabled = false;
  let yaw = 0;
  let pitch = 0;

  /**
   * True only while a form control actually has focus. A panel-mode flag is
   * NOT usable here: it stays true after the panel is hidden if it was toggled
   * by a click on a control (focus never returns to the canvas), so gating on
   * it silently killed every flight key. Focus is the real signal.
   */
  const formFocused = (): boolean => {
    const el = document.activeElement;
    return !!el && /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName);
  };

  addEventListener('keydown', (e) => {
    if (!enabled || formFocused()) return;
    // Let the game keep its own hotkeys (F1/F9/F/R/M, digits for weapons).
    if (/^(F1|F2|F9|KeyF|KeyR|KeyM|Digit[1-4])$/.test(e.code)) return;
    keys.add(e.code);
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());

  document.addEventListener('mousemove', (e) => {
    if (!enabled || formFocused() || document.pointerLockElement !== canvas) return;
    yaw -= e.movementX * LOOK_SENS;
    // movementY is positive when the mouse moves DOWN. pitch > 0 looks UP
    // (see fwd below), so down must SUBTRACT — adding inverted the look.
    pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch - e.movementY * LOOK_SENS));
  });

  const setPanelMode = (on: boolean): void => {
    if (on) keys.clear();
    // Do NOT gate flight on the panel mode: a pane closed by clicking a control
    // leaves it set forever, and the camera would ignore every key.
  };

  engine.onUpdate((dt) => {
    if (!enabled) return;
    // yaw 0 looks −z; pitch > 0 looks UP (matches aimOf in shared/movement).
    const cp = Math.cos(pitch);
    fwd.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
    right.crossVectors(fwd, up).normalize();

    move.set(0, 0, 0);
    if (keys.has('KeyW') || keys.has('ArrowUp')) move.addScaledVector(fwd, 1);
    if (keys.has('KeyS') || keys.has('ArrowDown')) move.addScaledVector(fwd, -1);
    if (keys.has('KeyD') || keys.has('ArrowRight')) move.addScaledVector(right, 1);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) move.addScaledVector(right, -1);
    // Vertical keys stay world-aligned: Space always goes up even looking down.
    if (keys.has('Space') || keys.has('KeyE')) move.y += 1;
    if (keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('KeyQ') || keys.has('KeyC')) move.y -= 1;
    if (move.lengthSq() > 0) {
      const mul = keys.has('ShiftLeft') || keys.has('ShiftRight') ? FAST
        : keys.has('AltLeft') || keys.has('AltRight') ? SLOW : 1;
      move.normalize().multiplyScalar(speed * mul * Math.min(dt, 0.1));
      pos.add(move);
    }
    // No ground/water/radius clamp — this is a debug camera.

    camera.position.copy(pos);
    tmp.copy(pos).add(fwd);
    camera.lookAt(tmp);
    camera.updateMatrixWorld();
  });

  return {
    get enabled() { return enabled; },
    set enabled(v: boolean) {
      if (v === enabled) return;
      enabled = v;
      freeFlyActive.value = v;
      onEnabledChange?.(v);
      if (v) {
        // Enter from the CURRENT camera pose — no jump, even mid-flight. Derive
        // the private yaw/pitch from where the boom camera is already looking.
        pos.copy(camera.position);
        camera.getWorldDirection(fwd);
        yaw = Math.atan2(-fwd.x, -fwd.z);
        pitch = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
      } else {
        keys.clear();
      }
    },
    get speed() { return speed; },
    set speed(v: number) { speed = Math.max(0.5, Math.min(500, Number(v) || DEFAULT_SPEED)); },
    getPosition: () => [pos.x, pos.y, pos.z],
    setPanelMode,
  };
}
