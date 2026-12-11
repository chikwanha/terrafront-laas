/**
 * Twin-stick input, four ways:
 *  - left stick / WASD moves, right stick / mouse aims (pointer lock)
 *  - gamepad: left stick moves, right stick aims, RT fires
 *  - touch: visible on-screen sticks + fire / ADS / reload / swap / torch /
 *    sprint buttons; pushing the move stick to its edge still sprints, so
 *    speed stays analog all the way up
 *  - touch fallback: drag the left/right half of the canvas (no visible sticks)
 */
import { GyroAim } from './gyro.js';
import { TouchControls } from './touchControls.js';
import { dead, readStick, stickMag } from '../shared/sticks.js';
import { depressionLimitRad, elevationLimitRad } from '../shared/movement.js';
import { freeFlyActive } from './freeFly.js';

export interface Stick {
  x: number;
  y: number;
}

/**
 * How long a reload press stays asserted on the wire, seconds. The input packet
 * only goes out every 1/30 s, so a bare one-frame edge can be lost between
 * sends; a 0.3 s pulse (~9 packets) always arrives, and the server debounces.
 * Edge→pulse is also what keeps "hold R while shooting" from reloading after
 * every shot — a held key produces exactly one pulse.
 */
const RELOAD_PULSE = 0.3;
/**
 * Free-look orbit (hold Alt) sensitivity, radians per mouse pixel. Slightly
 * looser than the 0.0022 aim scale: the orbit swings the whole boom, so the
 * same pixel travel reads as a smaller change on screen.
 */
const ORBIT_SENS = 0.0026;
/** Orbit pitch stops short of the poles so the camera never flips overhead. */
const ORBIT_PITCH_MAX = 1.15;
/**
 * Double-tap window for latching the orbit (P178), in milliseconds. Measured
 * press to press, not press to release: 320 ms is the usual OS double-click
 * budget and still leaves a deliberate single tap (hold) unambiguous.
 */
const ORBIT_DOUBLE_TAP_MS = 320;

export class Controls {
  /** Camera yaw, radians. 0 looks down -z. */
  yaw = 0;
  /** Camera pitch, radians. Positive looks down at the player. */
  pitch = 0.26;
  /** Move intent in camera space: x right, y forward. -1..1 */
  move: Stick = { x: 0, y: 0 };
  fire = false;
  sprint = false;
  /** ADS (aim down sights): right mouse, gamepad LT, or the touch ADS button.
   *  A level, not an edge — the server mirrors it in the snapshot so remotes
   *  play the same `aim` pose. */
  aiming = false;
  /** Reload request, sent as a level: R held, gamepad X, or the touch button.
   *  The server debounces it, so holding costs nothing. */
  reload = false;
  locked = false;
  /**
   * Free-look orbit, camera-only. `orbitYaw/orbitPitch` are offsets (radians)
   * added to the aim angles when the boom is laid out; the aim itself never
   * moves, so the shot and the body's facing stay frozen while inspecting.
   */
  orbitYaw = 0;
  orbitPitch = 0;
  /**
   * P392: top-down shooting view. While set, the mouse no longer rotates the
   * aim — it drives a virtual SCREEN cursor (`cursor`), and this class stops
   * writing `yaw`/`pitch` entirely: the game solves them from the cursor (see
   * `client/topDown.ts`). Pointer lock is kept, so F1 / ESC / the overlay keep
   * behaving exactly as before; the cursor simply cannot leave the frame.
   */
  topDown = false;
  /**
   * P393h: the top-down MODE master bit, ADS sub-state included. `topDown`
   * above goes false the moment ADS morphs the camera to third person, so it
   * cannot answer "is the owner in the overhead mode?" — this one can. ADS is
   * a CLICK-TOGGLE there (owner: "点一次切到 ads，再点一次切回俯视"), and the
   * toggle needs to know the mode from inside ADS.
   */
  tdMode = false;
  /** previous-frame topDown, for the overlay's mode-flip edge */
  private tdWas = false;
  /** Cursor in WINDOW pixels. Only meaningful once `cursorActive` is true. */
  readonly cursor = { x: 0, y: 0 };
  /**
   * False until the player actually moves the mouse in top-down mode, and
   * cleared again whenever something writes the aim directly (`game.setPose`,
   * the F1 sliders). Probes and scripted camera work keep full control of
   * `yaw`/`pitch` while it is false; one mouse movement takes over.
   */
  cursorActive = false;
  /** True while Alt is held: main.ts keeps the body on the crosshair. */
  orbiting = false;
  /**
   * Latched free-look (P178). Holding Alt is the momentary form; a double-tap
   * toggles this latch instead, so the boom can be inspected without keeping a
   * key down. `orbiting` stays the single read-out the rest of the client uses —
   * the latch is folded into it, and main.ts needs no branch.
   */
  orbitLatched = false;
  /** performance.now() of the last unpaired Alt press, 0 when none is pending. */
  private altTapAt = 0;
  touchMode = false;
  /**
   * True while the F1 panel owns the mouse. While set, the pointer lock is
   * released, canvas clicks no longer steal it back, and the unlock must not
   * raise the start overlay (which would cover the panel).
   */
  private panelMode = false;
  /** Whether the pointer was locked when the panel opened; drives the re-lock. */
  private panelHadLock = false;

  private keys = new Set<string>();
  private lookX = 0;
  private lookY = 0;
  /** Canvas-drag fallback sticks (touch on the left/right half). Owned by the
   *  pointer handlers, which already zero them on pointerup. */
  private left: Stick = { x: 0, y: 0 };
  private right: Stick = { x: 0, y: 0 };
  /** Gamepad sticks, rebuilt from scratch on every poll. Kept apart from
   *  `left`/`right` so a centred stick can write an exact 0 instead of leaving
   *  the last push latched (that sticky read made the player walk and the view
   *  spin forever once the stick was released). */
  private padMove: Stick = { x: 0, y: 0 };
  private padLook: Stick = { x: 0, y: 0 };
  private pads = new Map<number, { sx: number; sy: number; left: boolean }>();
  private mouseFire = false;
  private mouseAim = false;
  /** P393h: true while `mouseAim` was set by a top-down ADS CLICK rather than
   *  by holding the button — so the mouseup must not clear it. */
  private adsClickLatch = false;
  /** P434: third-person ADS is a right-click TOGGLE by default (owner's
   *  request); the checkbox in the F1 panel turns this off to restore the
   *  hold-to-aim behaviour. The top-down mode was always a click-toggle
   *  (P393h) and ignores this flag. */
  adsToggle = true;
  private padFire = false;
  private padSprint = false;
  /** L3 is a TOGGLE (P129): one press latches sprint, another releases it.
   *  `padSprintPrev` is the last frame's raw level, so the flip happens on the
   *  press edge only and holding the stick down cannot re-toggle. Keyboard
   *  Shift stays a hold — the two sources deliberately behave differently. */
  private padSprintLatched = false;
  private padSprintPrev = false;
  /**
   * Sprint vs aim/fire arbitration (P132): the FRESHEST input wins.
   * 'combat' — a new ADS/trigger source interrupted the sprint; 'sprint' — a
   * fresh sprint press interrupted aim/fire; 'none' — nothing is overriding.
   */
  private intentWinner: 'none' | 'combat' | 'sprint' = 'none';
  /** A sprint input killed by combat must be re-issued (release the key, stick
   *  or latch, then press again) before sprinting can come back — "打断" means
   *  the old held Shift does not silently resume once the firing stops. */
  private sprintNeedsFresh = false;
  /** Raw (pre-arbitration) levels of last frame, for the take-over edges. */
  private rawAimPrev = false;
  private rawFirePrev = false;
  private rawSprintPrev = false;
  private padAim = false;
  /** Gamepad X level this poll (edge is taken in update). */
  private padReload = false;
  private prevPadReload = false;
  private prevTouchReload = false;
  /** Seconds left of the current reload pulse; `reload` is true while > 0. */
  private reloadPulse = 0;
  /** P146: set on a fresh F press, cleared by main.ts after it flips the torch. */
  torchToggle = false;
  /** P435: signed wheel notches accumulated since the game last consumed them
   *  (up = +1 per notch, down = −1). The game turns these into MK14 scope
   *  enter/exit pulses — only while aiming, only for the scoped weapon; a
   *  non-scoped weapon just leaves them consumed and ignored. */
  scopePulse = 0;
  /** P435: extra look-scale while scoped, written by the game on enter/exit
   *  (1/zoom) — at 8x an unscaled mouse would flick the whole horizon per px. */
  scopeSensScale = 1;
  private readonly virtual = new TouchControls();
  /** Phone gyroscope. Off by default: it needs a user gesture on iOS and it is
   *  actively unpleasant on a laptop. */
  readonly gyro = new GyroAim();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly overlay: HTMLElement,
  ) {
    // Coarse pointers (and `?touch=1`) skip pointer lock on play.
    this.touchMode = this.virtual.enabled;
    addEventListener('touchstart', () => { this.touchMode = true; }, { once: true, passive: true });
    addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      // A lone Alt opens the browser's menu bar on Windows and steals focus
      // mid-inspection; the orbit owns the key while it is down.
      if (e.code === 'AltLeft' || e.code === 'AltRight') {
        e.preventDefault();
        // P178: double-tap toggles the latch, single press/hold is unchanged.
        // Auto-repeat is ignored, and a matched pair is consumed so a third
        // press starts a fresh pair instead of flipping the latch twice.
        if (!e.repeat) {
          const now = performance.now();
          if (now - this.altTapAt <= ORBIT_DOUBLE_TAP_MS) {
            this.orbitLatched = !this.orbitLatched;
            this.altTapAt = 0;
          } else {
            this.altTapAt = now;
          }
        }
      }
      // Reload is edge-detected here (auto-repeat ignored) and carried as a
      // short pulse — see RELOAD_PULSE.
      if (e.code === 'KeyR' && !e.repeat) this.reloadPulse = RELOAD_PULSE;
      // P146: F toggles the chest flashlight. It used to be a fire alias;
      // the mouse (and the gamepad trigger) remain the only triggers. Edge
      // detected, auto-repeat ignored — main.ts reads and clears the flag.
      if (e.code === 'KeyF' && !e.repeat) this.torchToggle = true;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => {
      this.keys.clear();
      // A pending Alt half-tap must not pair with a press made after refocus.
      // The latch itself survives: it is a mode, not a hold.
      this.altTapAt = 0;
      // ADS and fire are holds: a lost focus must not leave the camera stuck
      // zoomed in or the trigger stuck down when the mouseup never arrives.
      // A click-LATCHED ADS (P393h / P434) is a mode, not a hold — it survives.
      if (!this.adsClickLatch) this.mouseAim = false;
      this.mouseFire = false;
    });

    canvas.addEventListener('click', () => {
      // P393: top-down never takes the pointer lock — the crosshair is welded
      // to the real OS pointer, so the lock (which hides it and freezes
      // clientX) is exactly what this mode must not do.
      if (!this.touchMode && !this.panelMode && !this.topDown) this.requestLock();
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      // The overlay used to follow the lock unconditionally, so opening the F1
      // panel (which releases the lock) threw the "click to play" card over it.
      // Top-down suppresses it too: the mode plays unlocked by design, and a
      // lock change there (the update tick's exit) must not resurrect the card.
      if (!this.panelMode && !this.topDown) this.overlay.classList.toggle('hidden', this.locked);
    });
    document.addEventListener('mousemove', (e) => {
      // P393: top-down tracks the pointer ABSOLUTELY. Accumulated deltas drift
      // (clamping, re-entry position) so the virtual cursor stops sitting under
      // the mouse the owner actually sees — the owner's call ("准星跟随屏幕中
      // 鼠标的位置") means the real pointer, pixel for pixel.
      if (this.topDown && !this.panelMode) {
        this.cursorActive = true;
        this.cursor.x = Math.max(0, Math.min(innerWidth, e.clientX));
        this.cursor.y = Math.max(0, Math.min(innerHeight, e.clientY));
        return;
      }
      // P432: top-down ADS asks for pointer lock on the right mousedown, but
      // Chrome can refuse it (cooldown after the overhead tick's
      // exitPointerLock, iframe, etc.). The mode is a click-toggle, so the
      // player is still holding a live ADS when that happens — and an unlocked
      // mousemove still carries valid movementX/Y. Without this fallback every
      // look delta is dropped and yaw/pitch feel dead for the whole ADS.
      if (!this.locked && !(this.tdMode && this.aiming && !this.panelMode)) return;
      this.lookX += e.movementX;
      this.lookY += e.movementY;
    });
    // Right mouse is ADS: without this the browser menu eats the release event.
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('mousedown', (e) => {
      if (this.panelMode) return;
      if (e.button === 0) this.mouseFire = true;
      // Right mouse = ADS. Context menu is suppressed on the canvas in main.ts.
      if (e.button === 2) {
        // P393h: in the overhead mode the right button is a CLICK-TOGGLE —
        // click once into the third-person ADS, click again back to top-down
        // (owner: "默认点击鼠标右键是切换到 ads（不是按住）"). Outside the
        // mode nothing changes: the button is still a hold.
        if (this.tdMode) {
          this.mouseAim = !this.mouseAim;
          this.adsClickLatch = this.mouseAim;
          if (this.mouseAim) this.requestLock();
          return;
        }
        // P434: in third person the right button toggles by default (owner:
        // "默认鼠标右键即切换成 ADS"). Same latch as the top-down path — the
        // mouseup skips clearing it, and a second click latches OFF.
        if (this.adsToggle) {
          this.mouseAim = !this.mouseAim;
          this.adsClickLatch = this.mouseAim;
          // P393e: ADS from the top-down view morphs into the third-person
          // boom, which plays pointer-locked — this mousedown IS the user
          // gesture the lock needs.
          if (this.mouseAim && this.topDown && !this.panelMode) this.requestLock();
          return;
        }
        this.mouseAim = true;
        // P393e: ADS from the top-down view morphs into the third-person boom,
        // which plays pointer-locked — and this mousedown IS the user gesture
        // the lock needs. The game flips `controls.topDown` false next frame;
        // until the lock lands, the look deltas are simply dropped.
        if (this.topDown && !this.panelMode) this.requestLock();
      }
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseFire = false;
      // A click-latched ADS survives its own mouseup; the hold path still
      // releases here, so third person is bit-for-bit the old behaviour.
      if (e.button === 2 && !this.adsClickLatch) this.mouseAim = false;
    });

    // P435: the mouse wheel is the MK14 scope in/out while ADS. The game reads
    // `scopePulse` and applies its own rules (weapon has a scope, alive, not
    // reloading…); up = enter, down = exit. The fly camera owns the wheel when
    // god mode is on, and the panel/touch modes must not page-scroll.
    addEventListener('wheel', (e) => {
      if (this.panelMode || this.touchMode || freeFlyActive.value) return;
      if (!this.aiming) return;
      e.preventDefault();
      this.scopePulse += e.deltaY < 0 ? 1 : -1;
    }, { passive: false });

    // Fallback for devices where the visible sticks are not shown: a finger on
    // the left half moves, one on the right half aims. When the sticks are up,
    // the HUD owns touch input and canvas drags are ignored to avoid double aim.
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || this.virtual.enabled) return;
      this.touchMode = true;
      const left = e.clientX < innerWidth * 0.5;
      this.pads.set(e.pointerId, { sx: e.clientX, sy: e.clientY, left });
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      const pad = this.pads.get(e.pointerId);
      if (!pad) return;
      const dx = Math.max(-1, Math.min(1, (e.clientX - pad.sx) / 55));
      const dy = Math.max(-1, Math.min(1, (e.clientY - pad.sy) / 55));
      if (pad.left) this.left = { x: dx, y: -dy };
      else this.right = { x: dx, y: -dy };
    });
    const end = (e: PointerEvent) => {
      const pad = this.pads.get(e.pointerId);
      if (!pad) return;
      this.pads.delete(e.pointerId);
      if (pad.left) this.left = { x: 0, y: 0 };
      else this.right = { x: 0, y: 0 };
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  private pollPad() {
    const pads = navigator.getGamepads?.() ?? [];
    let fire = false;
    let sprint = false;
    let aim = false;
    let padReload = false;
    // Strongest reading across pads; `readStick` into a scratch pair, so that
    // "no pad / pad idle" still lands as an exact 0 (allocation-free at 60 Hz).
    const move: Stick = { x: 0, y: 0 };
    const look: Stick = { x: 0, y: 0 };
    const scratch: Stick = { x: 0, y: 0 };
    for (const gp of pads) {
      if (!gp) continue;
      readStick(gp.axes, 0, 1, scratch);
      if (Math.abs(scratch.x) > Math.abs(move.x)) move.x = scratch.x;
      if (Math.abs(scratch.y) > Math.abs(move.y)) move.y = scratch.y;
      readStick(gp.axes, 2, 3, scratch);
      if (Math.abs(scratch.x) > Math.abs(look.x)) look.x = scratch.x;
      if (Math.abs(scratch.y) > Math.abs(look.y)) look.y = scratch.y;
      if ((gp.buttons[7]?.value ?? 0) > 0.4 || gp.buttons[0]?.pressed) fire = true;
      // LT (button 6) holds ADS. L3 (button 10) is a sprint TOGGLE (P129).
      if ((gp.buttons[6]?.value ?? 0) > 0.4) aim = true;
      if (gp.buttons[10]?.pressed) sprint = true;
      // X (button 2) reloads, matching the Xbox layout people already know.
      if (gp.buttons[2]?.pressed) padReload = true;
    }
    // Unconditional: a released stick overwrites last frame's push with 0.
    this.padMove.x = move.x;
    this.padMove.y = move.y;
    this.padLook.x = look.x;
    this.padLook.y = look.y;
    this.padFire = fire;
    // Edge detection: flip the latch once per press. The level is OR'd across
    // pads first, so a second controller cannot double-toggle in one frame.
    if (sprint && !this.padSprintPrev) this.padSprintLatched = !this.padSprintLatched;
    this.padSprintPrev = sprint;
    this.padSprint = this.padSprintLatched;
    this.padAim = aim;
    this.padReload = padReload;
  }

  /**
   * Hand the mouse to the debug panel and take it back on close. Wired to the
   * panel's visibility hook, so every path (F1, the hide button, the edge tab)
   * keeps the lock state consistent instead of each one calling exitPointerLock
   * on its own.
   */
  setPanelMode(on: boolean): void {
    if (on === this.panelMode) return;
    this.panelMode = on;
    if (on) {
      this.mouseAim = false;
      this.adsClickLatch = false;
      this.mouseFire = false;
      this.panelHadLock = this.locked;
      if (this.locked) {
        // Hide the overlay BEFORE unlocking: pointerlockchange would otherwise
        // show the "click to play" card on top of the panel a frame later.
        this.overlay.classList.add('hidden');
        document.exitPointerLock();
      }
    } else if (this.panelHadLock && !this.topDown) {
      // P393: never re-lock into top-down — it plays unlocked by design.
      this.panelHadLock = false;
      this.requestLock();
    }
  }

  /**
   * `requestPointerLock` returns a promise in current browsers and Chrome refuses
   * a re-lock for ~1 s after an explicit exit ("exited too recently"). A refusal
   * is harmless here: the canvas click handler takes over.
   */
  private requestLock(): void {
    if (this.touchMode) return;
    const r = this.canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
    if (r && typeof r.catch === 'function') r.catch(() => { /* needs a click */ });
  }

  /** QA readout: shaped pad sticks plus the first pad's raw axes. Shaped values
   *  are what the game consumes; the raw axes are there so a drifting stick or a
   *  non-standard axis mapping can be spotted in the F1 panel dump. */
  get padState() {
    const gp = (navigator.getGamepads?.() ?? []).find((p) => p) ?? null;
    return {
      connected: !!gp,
      mapping: gp?.mapping ?? '',
      axes: gp ? Array.from(gp.axes, (v) => +v.toFixed(3)) : [],
      move: { x: +this.padMove.x.toFixed(3), y: +this.padMove.y.toFixed(3) },
      look: { x: +this.padLook.x.toFixed(3), y: +this.padLook.y.toFixed(3) },
      sprintLatched: this.padSprintLatched,
      sprintOverride: this.sprintOverride,
      intentWinner: this.intentWinner,
    };
  }

  /** True while a fresh sprint press has taken over from aim/fire (P132).
   *  main.ts drops the post-fire posture window while this is up, so the body
   *  actually sprints instead of staying pinned to the crosshair. */
  get sprintOverride() {
    return this.intentWinner === 'sprint';
  }

  /** QA hook: current on-screen control state. */
  get virtualState() {
    return {
      enabled: this.virtual.enabled,
      move: { ...this.virtual.move },
      look: { ...this.virtual.look },
      fire: this.virtual.fire,
      aiming: this.aiming,
      sprint: this.virtual.sprint,
      gyro: this.gyro.status,
      // Event rate, so a phone-side failure can be read from the desktop QA dump.
      gyroHz: +this.gyro.stats.hz.toFixed(1),
    };
  }

  /** The on-screen HUD, so `main.ts` can wire the gyro button and its state. */
  get touchControls() {
    return this.virtual;
  }

  update(dt: number) {
    this.pollPad();

    // P393h: a click-latched ADS lives only inside the overhead mode. Leaving
    // it (mode switched off, free cam, death resetting the view) drops the
    // latch, so third person never inherits a stuck aim. P434: with
    // `adsToggle` ON the latch legitimately lives in third person too — that
    // IS the toggle — so the drop only applies to the hold-mode leftovers.
    if (!this.tdMode && this.adsClickLatch && !this.adsToggle) {
      this.adsClickLatch = false;
      this.mouseAim = false;
    }

    const kx = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const ky = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const kSprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    const vm = this.virtual.move;
    const vl = this.virtual.look;
    const vmx = dead(vm.x);
    const vmy = dead(vm.y);
    // Sources: pad (level, zeroed when centred) + keyboard (digital) + canvas
    // drag fallback + on-screen stick. Gamepad is its own field so releasing it
    // cannot leave `left` latched at the last push.
    let mx = this.padMove.x + this.left.x + kx + vmx;
    let my = this.padMove.y + this.left.y + ky + vmy;
    const len = Math.hypot(mx, my);
    if (len > 1) {
      mx /= len;
      my /= len;
    }
    this.move.x = mx;
    this.move.y = my;
    // Sprint is EXPLICIT only: Shift (HOLD), L3 (TOGGLE — padSprint is the
    // latched state, flipped once per press in pollPad), the touch sprint
    // button (also a latch, P189 — see touchControls), or a fully pushed
    // on-screen stick. A gamepad stick pushed to the rim must WALK at top
    // speed, not sprint — auto-sprinting past 0.95 made the last 5 % of stick
    // travel unusable and gave the player no way to hold the jog speed. The
    // stick's magnitude still decides how fast: speed stays analog all the way up.
    const touchMag = Math.max(Math.hypot(vmx, vmy), stickMag(this.left));
    const rawSprint = kSprint || this.padSprint || this.virtual.sprint || touchMag >= 0.95;
    const rawFire = this.mouseFire || this.padFire || this.virtual.fire;
    const rawAim = this.mouseAim || this.padAim || this.virtual.aim;

    // P132: sprint and aim/fire are mutually exclusive and the FRESHEST intent
    // wins. Entering aim/fire (any new ADS or trigger source) interrupts the
    // sprint outright — the L3 latch is cleared, and a still-held Shift does
    // not resume it: the sprint input must be released and pressed again. A
    // fresh sprint press does the same to aim/fire: while the sprint lasts, ADS
    // and the trigger are held off (main.ts also drops the post-fire posture
    // window); letting the sprint go hands the state back to the held inputs.
    if ((rawAim && !this.rawAimPrev) || (rawFire && !this.rawFirePrev)) {
      this.intentWinner = 'combat';
      this.padSprintLatched = false;
      // The touch latch is cleared the same way, HUD included: a lit sprint
      // button that the game has already dropped would be lying.
      this.virtual.setSprint(false);
      if (rawSprint) this.sprintNeedsFresh = true;
    }
    if (rawSprint && !this.rawSprintPrev && (rawAim || rawFire)) {
      this.intentWinner = 'sprint';
      this.sprintNeedsFresh = false;
      // P393i (owner: "ADS 后冲刺切回俯视，准星不跟鼠标了"): in the overhead
      // mode the ADS is a CLICK TOGGLE, i.e. a mode, so it survived the sprint
      // and morphed the camera straight back into the ADS the frame the stick
      // was released — the player never got the top-down view back. A sprint is
      // an explicit "stow it and run", so it drops the toggle exactly like
      // leaving the mode does.
      if (this.tdMode && this.adsClickLatch) {
        this.adsClickLatch = false;
        this.mouseAim = false;
      }
    }
    if (this.intentWinner === 'combat' && !rawAim && !rawFire) this.intentWinner = 'none';
    if (this.intentWinner === 'sprint' && !rawSprint) this.intentWinner = 'none';
    if (!rawSprint) this.sprintNeedsFresh = false;
    this.rawAimPrev = rawAim;
    this.rawFirePrev = rawFire;
    this.rawSprintPrev = rawSprint;

    this.sprint = rawSprint && this.intentWinner !== 'combat' && !this.sprintNeedsFresh;
    this.fire = rawFire && this.intentWinner !== 'sprint';
    this.aiming = rawAim && this.intentWinner !== 'sprint';
    // ADS tightens look sensitivity (~0.69x, REWARD's 0.00155/0.00225 ratio).
    // Applied to every path — mouse, stick and gyro — so zoomed-in aim is
    // actually steadier instead of merely narrower.
    const lookScale = this.aiming ? 0.69 * this.scopeSensScale : 1;
    // Reload edges → one short pulse each. Keyboard fires its pulse from the
    // keydown handler; gamepad and touch take their edges here against the
    // previous frame's level. A held key/button produces exactly one pulse.
    if (this.padReload && !this.prevPadReload) this.reloadPulse = RELOAD_PULSE;
    this.prevPadReload = this.padReload;
    if (this.virtual.reload && !this.prevTouchReload) this.reloadPulse = RELOAD_PULSE;
    this.prevTouchReload = this.virtual.reload;
    this.reloadPulse = Math.max(0, this.reloadPulse - dt);
    this.reload = this.reloadPulse > 0;

    // Free-look orbit: Alt swings the boom around the character — held for the
    // momentary form (P106), or toggled by a double-tap since P178. The aim
    // angles are left untouched here — the PARENT decides what the crosshair
    // means (P131: the screen centre IS the aim; main.ts adds the orbit offset
    // wherever it faces or shoots the crosshair). Releasing collapses the boom.
    const altHeld = this.keys.has('AltLeft') || this.keys.has('AltRight');
    // P392: top-down mode owns the mouse. The deltas move a screen cursor and
    // the aim is solved downstream from it, so nothing here may touch
    // yaw/pitch — not the look branch, not the orbit, not the gyro. Alt
    // free-look is meaningless against a fixed overhead rig, so it is dropped
    // rather than left running against a camera that ignores it.
    // P393: mode-flip edge — top-down plays unlocked, so the "click to play"
    // card must never pop over it; leaving the mode restores the lock-driven
    // overlay state.
    // P393c: the Play button lives INSIDE the overlay, and #hud stays hidden
    // until that click. Default-on top-down used to hide the overlay on the
    // very first update tick — pre-entry — which stranded the owner on a
    // HUD-less first load (no button to press); the only escape was toggling
    // the checkbox, which restored the card. So the flip may suppress the card
    // ONLY once the game is actually running (#hud revealed).
    if (this.topDown !== this.tdWas) {
      this.tdWas = this.topDown;
      const running = !document.getElementById('hud')?.classList.contains('hidden');
      if (this.topDown) {
        if (running) this.overlay.classList.add('hidden');
      } else {
        // P393e: the ADS morph's lock is still pending for a frame or two —
        // `locked` alone would flash the "click to play" card over the morph.
        // While the aim button is held the game is running, so keep it hidden.
        this.overlay.classList.toggle('hidden', this.locked || this.aiming);
      }
    }
    if (this.topDown && !this.panelMode) {
      // A lock left over from third-person (panel close re-lock) would freeze
      // clientX and hide the pointer — drop it; the guarded pointerlockchange
      // handler will not resurrect the overlay for this exit.
      // P432: `topDown` is still TRUE on the frame the ADS request lands —
      // game.update flips it false only AFTER controls.update. An unconditional
      // exit here races the async pointerlock and killed the lock ~half the
      // time, leaving ADS running with every look delta dropped. ADS is a
      // legitimately locked sub-state of the overhead mode; only drop the lock
      // when no aim is pending (overhead proper, or a mode switch off).
      if (this.locked && !this.aiming) document.exitPointerLock();
      if (this.lookX !== 0 || this.lookY !== 0) {
        if (!this.cursorActive) {
          // Entering the mode must not jump the crosshair from the top-left
          // corner: the first movement starts from the middle of the frame.
          this.cursorActive = true;
          this.cursor.x = innerWidth * 0.5;
          this.cursor.y = innerHeight * 0.5;
        }
        this.cursor.x = Math.max(0, Math.min(innerWidth, this.cursor.x + this.lookX));
        this.cursor.y = Math.max(0, Math.min(innerHeight, this.cursor.y + this.lookY));
      }
      this.orbiting = false;
      this.orbitYaw = 0;
      this.orbitPitch = 0;
      this.lookX = 0;
      this.lookY = 0;
    } else {
      this.orbiting = (altHeld || this.orbitLatched) && !this.panelMode && !this.touchMode;
      if (this.orbiting) {
        this.orbitYaw -= this.lookX * ORBIT_SENS;
        this.orbitPitch = Math.max(
          -ORBIT_PITCH_MAX,
          Math.min(ORBIT_PITCH_MAX, this.orbitPitch + this.lookY * ORBIT_SENS),
        );
      } else {
        // Look: mouse deltas plus sticks (stick rate is per second).
        // Clamp the combined stick so canvas fallback + visible stick can't double-spin.
        const lookX = Math.max(-1, Math.min(1, this.padLook.x + this.right.x + dead(vl.x)));
        const lookY = Math.max(-1, Math.min(1, this.padLook.y + this.right.y + dead(vl.y)));
        this.yaw -= (this.lookX * 0.0022 + lookX * 2.8 * dt) * lookScale;
        this.pitch += (this.lookY * 0.0022 - lookY * 2.0 * dt) * lookScale;
        // Release: collapse the orbit so the camera lands back on the aim ray.
        // ~70 ms to 63 %, which reads as a settle rather than a snap.
        const back = 1 - Math.exp(-dt * 14);
        this.orbitYaw -= this.orbitYaw * back;
        this.orbitPitch -= this.orbitPitch * back;
        if (Math.abs(this.orbitYaw) < 1e-4) this.orbitYaw = 0;
        if (Math.abs(this.orbitPitch) < 1e-4) this.orbitPitch = 0;
      }
      this.lookX = 0;
      this.lookY = 0;
    }

    // Gyroscope: the accumulated world-space rotation for this frame. Yaw is its
    // world-Y component; pitch is its component along the camera's right axis,
    // which is why the projection lives here — only this class knows `yaw`.
    // `rotY` is positive for a left turn, matching the `yaw` convention, so it
    // adds straight in. A forward tilt is negative along the right axis and must
    // raise `pitch` (which looks DOWN), hence the minus.
    const g = this.gyro;
    if (g.enabled) {
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);
      const dYaw = g.rotY * g.gainX * lookScale;
      const dPitch = -(g.rotX * rx + g.rotZ * rz) * g.gainY * lookScale;
      // The orbit freezes the aim, so a phone held still in Alt mode must not
      // bank the shot either; the accumulated rotation is dropped, not banked.
      // P392: same for the top-down view — its aim is solved from the cursor.
      if (!this.orbiting && !this.topDown) {
        this.yaw += dYaw;
        this.pitch += dPitch;
        // Purely for the panel readout: how many degrees the gyro has actually
        // contributed. If this climbs while the view does not move, the problem is
        // downstream (camera), not the sensor.
        g.stats.yawDeg += (dYaw * 180) / Math.PI;
        g.stats.pitchDeg += (dPitch * 180) / Math.PI;
      }
      g.rotX = 0;
      g.rotY = 0;
      g.rotZ = 0;
    }

    // Negative pitch looks up. P326: the upward side is capped at the firing
    // elevation limit (shared with the authority) instead of near zenith — the
    // crosshair and the barrel have to agree, so a view that the rifle cannot
    // answer must not exist. P327/P328: the downward side is capped where the
    // aim ray would come back onto the player's own boots (60° -> 0.92 m ahead
    // of a 0.6 m footprint), not where the spine runs out of travel.
    this.pitch = Math.max(-elevationLimitRad(), Math.min(depressionLimitRad(), this.pitch));
  }
}
