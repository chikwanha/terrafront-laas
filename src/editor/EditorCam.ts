/**
 * EditorCam — the map-editor god camera.
 *
 * Deliberately separate from `client/freeFly.ts`: that rig drives its view
 * through pointer lock (the mouse is captured, no cursor), which is right for
 * QA flythroughs and wrong for an editor — placing props needs a visible,
 * absolute cursor. The two rigs are mutually exclusive; `EditorMode` disables
 * the QA rig on enter and restores it on exit.
 *
 * Controls (only while enabled):
 *   RMB drag  — look (yaw/pitch), cursor stays visible
 *   W/A/S/D   — horizontal translation along the camera yaw (no vertical)
 *   Shift     — ascend        Ctrl — descend
 *   Wheel     — base speed (×1.15 per notch, 1–200 m/s)
 *
 * The pose is written LAST in the frame (registered after the game's own
 * update), so the third-person boom can never fight it.
 */
import type { PerspectiveCamera } from 'three';
import { Vector3 } from 'three';
import type { Engine } from '../core/Engine';

const DEFAULT_SPEED = 24;
const MIN_SPEED = 1;
const MAX_SPEED = 200;
const WHEEL_STEP = 1.15;
const LOOK_SENS = 0.0026;
const PITCH_LIMIT = Math.PI / 2 - 0.02;

export interface EditorCam {
  enabled: boolean;
  speed: number;
  getPosition(): [number, number, number];
  /** Current look angles, radians (yaw 0 = −z, pitch > 0 = up). */
  getPose(): { yaw: number; pitch: number };
  /** Snap to an absolute pose; applies on the spot if already enabled. */
  setPose(x: number, y: number, z: number, yaw: number, pitch: number): void;
  /**
   * Left-drag pan: move the camera in the ground plane so the world follows the
   * cursor. `distance` is how far the camera sits above the ground — it sets the
   * metres-per-pixel, so dragging at 50 m and at 5 m feel the same.
   */
  pan(dxPixels: number, dyPixels: number, distance: number): void;
  /** Wheel handler exposed so the mode can route it (the canvas also scrolls). */
  onWheel(dy: number): void;
  /** Called every frame before render; harmless when disabled. */
  update(dt: number): void;
}

export function createEditorCam(
  engine: Engine,
  camera: PerspectiveCamera,
  canvas: HTMLCanvasElement,
): EditorCam {
  const pos = new Vector3();
  const fwd = new Vector3();
  const right = new Vector3();
  const up = new Vector3(0, 1, 0);
  const move = new Vector3();
  const tmp = new Vector3();
  const keys = new Set<string>();

  let enabled = false;
  let speed = DEFAULT_SPEED;
  let dragging = false;
  let yaw = 0;
  let pitch = 0;

  /** A focused form control (panel slider) must not steer the camera. */
  const formFocused = (): boolean => {
    const el = document.activeElement;
    return !!el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
  };

  addEventListener('keydown', (e) => {
    if (!enabled) return;
    keys.add(e.code);
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => {
    keys.clear();
    dragging = false;
  });

  canvas.addEventListener('mousedown', (e) => {
    if (!enabled || e.button !== 2 || formFocused()) return;
    dragging = true;
    e.preventDefault();
  });
  addEventListener('mouseup', (e) => {
    if (e.button === 2) dragging = false;
  });
  addEventListener('mousemove', (e) => {
    if (!enabled || !dragging || formFocused()) return;
    yaw -= e.movementX * LOOK_SENS;
    // movementY is positive downwards; pitch > 0 looks UP (see fwd below).
    pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch - e.movementY * LOOK_SENS));
  });

  const onWheel = (dy: number): void => {
    if (!enabled || dy === 0) return;
    speed = Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed * (dy < 0 ? WHEEL_STEP : 1 / WHEEL_STEP)));
  };

  /** Write the pose into the live camera immediately (not next frame). */
  const apply = (): void => {
    const cp = Math.cos(pitch);
    // yaw 0 looks −z; pitch > 0 looks up (same convention as freeFly/aimOf).
    fwd.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
    camera.position.copy(pos);
    tmp.copy(pos).add(fwd);
    camera.lookAt(tmp);
    camera.updateMatrixWorld();
  };

  const update = (dt: number): void => {
    if (!enabled) return;
    const cp = Math.cos(pitch);
    fwd.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
    right.crossVectors(fwd, up).normalize();

    move.set(0, 0, 0);
    // Horizontal plane only: the camera's yaw decides forward, its pitch does
    // not. Looking straight down must not push the camera into the ground when
    // W is pressed — vertical travel is Shift/Ctrl alone (user's spec).
    const flat = new Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const flatRight = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    if (keys.has('KeyW') || keys.has('ArrowUp')) move.add(flat);
    if (keys.has('KeyS') || keys.has('ArrowDown')) move.sub(flat);
    if (keys.has('KeyD') || keys.has('ArrowRight')) move.add(flatRight);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) move.sub(flatRight);
    if (keys.has('ShiftLeft') || keys.has('ShiftRight')) move.y += 1;
    if (keys.has('ControlLeft') || keys.has('ControlRight')) move.y -= 1;

    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(speed * Math.min(dt, 0.1));
      pos.add(move);
    }

    camera.position.copy(pos);
    tmp.copy(pos).add(fwd);
    camera.lookAt(tmp);
    camera.updateMatrixWorld();
  };

  return {
    get enabled() { return enabled; },
    set enabled(v: boolean) {
      if (v === enabled) return;
      enabled = v;
      keys.clear();
      dragging = false;
      if (v) {
        // Enter from the live camera pose, so the swap never jumps.
        pos.copy(camera.position);
        camera.getWorldDirection(fwd);
        yaw = Math.atan2(-fwd.x, -fwd.z);
        pitch = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
      } else {
        speed = DEFAULT_SPEED;
      }
    },
    get speed() { return speed; },
    set speed(v: number) {
      speed = Math.max(MIN_SPEED, Math.min(MAX_SPEED, Number(v) || DEFAULT_SPEED));
    },
    getPosition: () => [pos.x, pos.y, pos.z],
    getPose: () => ({ yaw, pitch }),
    setPose: (x, y, z, nextYaw, nextPitch) => {
      pos.set(x, y, z);
      yaw = nextYaw;
      pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, nextPitch));
      // Applied inline so the very first frame after entering already shows the
      // new pose; `update` would only do it on the next rAF tick.
      if (enabled) apply();
    },
    pan: (dxPixels, dyPixels, distance) => {
      if (!enabled || (dxPixels === 0 && dyPixels === 0)) return;
      const h = Math.max(1, canvas.clientHeight || 720);
      const fovRad = (camera.fov * Math.PI) / 180;
      const worldPerPixel = (2 * Math.max(distance, 1) * Math.tan(fovRad / 2)) / h;
      // Screen-right and screen-up, flattened onto the ground plane: panning is
      // a translation, so the pitch of the camera must not tilt the travel.
      const flatFwd = new Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
      const flatRight = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      // The world follows the cursor: drag right -> camera goes left, drag down
      // -> camera goes forward (what was under the cursor stays under it).
      pos.addScaledVector(flatRight, -dxPixels * worldPerPixel);
      pos.addScaledVector(flatFwd, dyPixels * worldPerPixel);
      apply();
    },
    onWheel,
    update,
  };
}
