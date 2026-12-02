/**
 * Gyro aim for touch devices.
 *
 * Model: INCREMENTAL, not absolute. Mobile shooters (CODM, PUBG Mobile) do not
 * map the phone's world orientation onto the camera. They treat the gyroscope as
 * a small rotation that nudges the view. That is what makes it usable: the phone
 * can be held at any angle, the player never has to "re-centre", and a magnetic
 * jump in `alpha` costs nothing because only frame-to-frame deltas are read.
 *
 * Each `deviceorientation` sample becomes a world-space quaternion (the Z-X'-Y''
 * order three.js used in the old DeviceOrientationControls), and the relative
 * rotation against the previous sample gives one rotation vector. Decomposing
 * that vector is what makes landscape work without a sign table: yaw is its
 * world-Y component, pitch is its component along the camera's right axis, so
 * the projection is done in `Controls.update` where yaw is actually known.
 *
 * Secure context is mandatory. On `http://192.168.x.x` the event never fires at
 * all, which looks exactly like a broken button, so `status` is checked first and
 * reported to the HUD instead of failing silently.
 */
import { Euler, Quaternion, Vector3 } from 'three/webgpu';

export type GyroStatus = 'off' | 'waiting' | 'active' | 'denied' | 'unsupported' | 'insecure';

const DEG = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
/** Rotations below this are sensor noise. Ignoring them stops the reticle from
 *  shivering while the phone sits on a table. */
const NOISE = 0.0005;
/** A single sample larger than this is a glitch (magnetic jump / orientation
 *  change), not a wrist. 0.7 rad ≈ 40° in one frame. */
const MAX_STEP = 0.7;
/** How long to wait for the first event before declaring the device has no gyro.
 *  iOS can take a second to spin the sensor up after the permission prompt. */
const PROBE_MS = 2500;

const _euler = new Euler();
/** Camera looks out of the back of the device (three.js DeviceOrientationControls). */
const _back = new Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
const _screen = new Quaternion();
const _zAxis = new Vector3(0, 0, 1);
const _delta = new Quaternion();
const _step = new Vector3();

/**
 * One `deviceorientation` sample as a world-space quaternion of the screen.
 *
 * `screenDeg` is `screen.orientation.angle`: rotating the phone between portrait
 * and landscape physically spins the device frame, and without this correction
 * every axis would swap meaning. Exported so the maths can be tested without a
 * sensor (see the numeric check in `docs/agent/pitfalls.md` P57).
 */
export function orientationToQuat(
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number,
  screenDeg: number,
  out: Quaternion,
): Quaternion {
  _euler.set(betaDeg * DEG, alphaDeg * DEG, -gammaDeg * DEG, 'YXZ');
  out.setFromEuler(_euler);
  out.multiply(_back);
  out.multiply(_screen.setFromAxisAngle(_zAxis, -screenDeg * DEG));
  return out;
}

/**
 * World-space rotation taking `prev` to `now`, as an axis-angle vector in
 * radians. Direction follows the right-hand rule around the world axes, which is
 * what lets `Controls.update` read `y` as yaw and the projection on the camera's
 * right axis as pitch.
 */
export function relativeRotation(prev: Quaternion, now: Quaternion, out: Vector3): Vector3 {
  _delta.copy(prev).invert().premultiply(now);
  // q and -q are the same orientation; take the short arc or a sample pair that
  // straddles that sign flip turns into a 360° spin.
  if (_delta.w < 0) {
    _delta.x = -_delta.x;
    _delta.y = -_delta.y;
    _delta.z = -_delta.z;
    _delta.w = -_delta.w;
  }
  const s = Math.hypot(_delta.x, _delta.y, _delta.z);
  if (s < 1e-8) return out.set(0, 0, 0);
  const k = (2 * Math.atan2(s, _delta.w)) / s;
  return out.set(_delta.x * k, _delta.y * k, _delta.z * k);
}

export class GyroAim {
  enabled = false;
  status: GyroStatus = 'off';
  /** Device degrees turned -> look degrees. 1 = 1:1 with the phone. */
  gainX = 1;
  gainY = 1;
  /** Pending world-space rotation in radians. Read and cleared every frame. */
  rotX = 0;
  rotY = 0;
  rotZ = 0;
  /** Fires on every status edge; the HUD and the panel listen to this. */
  onStatusChange?: (s: GyroStatus) => void;
  /**
   * Diagnostics only, read by the F1 panel. `hz` is the event rate and `lastDeg`
   * the last accepted step, so "nothing happens" splits immediately into "no
   * events at all" (hz 0) and "events but no movement" (hz 60, Δ 0.00°).
   * `yawDeg`/`pitchDeg` are written by `Controls.update` and are the degrees the
   * gyro actually contributed to the camera.
   */
  readonly stats = { hz: 0, lastDeg: 0, yawDeg: 0, pitchDeg: 0 };

  private readonly q = new Quaternion();
  private readonly prev = new Quaternion();
  private haveSample = false;
  private orient = -1;
  private probe?: ReturnType<typeof setTimeout>;
  /** Rolling sample-rate window. */
  private winStart = 0;
  private winCount = 0;

  /** Must be called from a user gesture on iOS (requestPermission needs one). */
  async toggle(): Promise<boolean> {
    if (this.enabled) {
      this.disable();
      return false;
    }
    return this.enable();
  }

  async enable(): Promise<boolean> {
    if (this.enabled) return true;
    if (!window.isSecureContext) return this.fail('insecure');

    const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } })
      .DeviceOrientationEvent;
    if (!DOE) return this.fail('unsupported');

    // iOS 13+: the prompt only appears inside a user gesture, and a rejection is
    // permanent for the page until the user changes it in settings.
    if (typeof DOE.requestPermission === 'function') {
      let verdict = 'denied';
      try {
        verdict = await DOE.requestPermission();
      } catch {
        return this.fail('denied');
      }
      if (verdict !== 'granted') return this.fail('denied');
    }

    this.enabled = true;
    this.haveSample = false;
    this.orient = -1;
    this.rotX = 0;
    this.rotY = 0;
    this.rotZ = 0;
    this.stats.hz = 0;
    this.stats.lastDeg = 0;
    this.stats.yawDeg = 0;
    this.stats.pitchDeg = 0;
    this.winStart = 0;
    this.winCount = 0;
    addEventListener('deviceorientation', this.onOrient, true);
    // Events stop while the tab is hidden. Without dropping the baseline, the
    // first sample after coming back is compared against a seconds-old pose and
    // the view snaps by however far the phone was turned meanwhile.
    document.addEventListener('visibilitychange', this.onVisibility);
    // NOT 'active' yet: permission granted and `deviceorientation` existing do
    // not prove a single sample ever arrives. A desktop or a sensor-less device
    // would otherwise show a lit "on" button that does nothing at all — the
    // exact symptom that is impossible to diagnose from the outside.
    this.setStatus('waiting');
    // A device can expose the constructor and still have no gyro. If no sample
    // arrives, say so rather than leaving a lit button that does nothing.
    this.probe = setTimeout(() => {
      if (!this.haveSample) this.fail('unsupported');
    }, PROBE_MS);
    return true;
  }

  disable(): void {
    if (!this.enabled && this.status === 'off') return;
    this.cleanup();
    this.setStatus('off');
  }

  private fail(s: GyroStatus): false {
    this.cleanup();
    // Deliberately not `setStatus`: tapping a dead button a second time must
    // toast again. The dedupe is right for sensor state, wrong for user intent.
    this.status = s;
    this.onStatusChange?.(s);
    return false;
  }

  private cleanup(): void {
    removeEventListener('deviceorientation', this.onOrient, true);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.probe) clearTimeout(this.probe);
    this.probe = undefined;
    this.enabled = false;
    this.haveSample = false;
    this.rotX = 0;
    this.rotY = 0;
    this.rotZ = 0;
    this.stats.hz = 0;
    this.stats.lastDeg = 0;
    this.winStart = 0;
    this.winCount = 0;
  }

  private setStatus(s: GyroStatus): void {
    if (s === this.status) return;
    this.status = s;
    this.onStatusChange?.(s);
  }

  /** `screen.orientation.angle` with the legacy fallback. */
  private screenAngle(): number {
    const so = screen.orientation;
    if (so && typeof so.angle === 'number') return so.angle;
    return (window as unknown as { orientation?: number }).orientation ?? 0;
  }

  private readonly onVisibility = (): void => {
    if (document.hidden) this.haveSample = false;
  };

  private readonly onOrient = (e: DeviceOrientationEvent): void => {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;

    if (this.probe) {
      clearTimeout(this.probe);
      this.probe = undefined;
    }
    this.countSample();

    const angle = this.screenAngle();
    orientationToQuat(e.alpha, e.beta, e.gamma, angle, this.q);

    // Rotating the phone between portrait and landscape changes the screen
    // correction discontinuously; treat it as a new baseline, not as input.
    if (angle !== this.orient) {
      this.orient = angle;
      this.haveSample = false;
    }
    if (!this.haveSample) {
      this.prev.copy(this.q);
      this.haveSample = true;
      this.setStatus('active');
      return;
    }

    relativeRotation(this.prev, this.q, _step);
    this.prev.copy(this.q);

    const mag = _step.length();
    this.stats.lastDeg = mag * RAD2DEG;
    if (mag < NOISE || mag > MAX_STEP) return;
    this.rotX += _step.x;
    this.rotY += _step.y;
    this.rotZ += _step.z;
  };

  /** Rolling event rate over ~500 ms; shown in the panel so a silent sensor is
   *  distinguishable from a still phone within a second. */
  private countSample(): void {
    const now = performance.now();
    this.winCount++;
    if (!this.winStart) {
      this.winStart = now;
      return;
    }
    const span = now - this.winStart;
    if (span >= 500) {
      this.stats.hz = (this.winCount * 1000) / span;
      this.winStart = now;
      this.winCount = 0;
    }
  }
}
