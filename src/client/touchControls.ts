/**
 * On-screen twin sticks for touch devices.
 * Uses Pointer Events with pointer capture so a finger can slide outside the
 * base without losing control (MDN: setPointerCapture + touch-action: none).
 */
import type { Stick } from './input.js';

type StickName = 'move' | 'look';

interface StickBinding {
  base: HTMLElement;
  knob: HTMLElement;
  pointer: number | null;
  radius: number;
}

export class TouchControls {
  /** True when the on-screen controls are visible and feeding the game. */
  enabled = false;
  /** Left stick: x right, y forward, -1..1 (camera space). */
  move: Stick = { x: 0, y: 0 };
  /** Right stick: x turns the camera, y tilts it, -1..1. */
  look: Stick = { x: 0, y: 0 };
  fire = false;
  /** ADS button, held like fire (right-mouse equivalent on touch). */
  aim = false;
  /** Reload button, held like fire: the wire carries reload as a level
   *  (the input packet only goes out every 1/30 s, so a tap would be lost). */
  reload = false;
  /**
   * Sprint LATCH. Tap to run, tap again to walk — a hold would pin one thumb
   * to the HUD for the whole run, and the same thumb is the one steering. The
   * gamepad's L3 works exactly this way (P129), and P132's combat take-over
   * clears both through `setSprint(false)`.
   */
  sprint = false;
  /** Weapon swap: an EDGE, `main.ts` owns the cycle order and the swap gate. */
  onSwitch?: () => void;
  /** Torch button: an EDGE. `main.ts` feeds it into the same read-and-clear
   *  flag the F key uses (P146), then calls `setTorch` back with the truth. */
  onTorchToggle?: () => void;

  private readonly root: HTMLElement;
  private readonly sticks: Record<StickName, StickBinding>;

  constructor() {
    this.root = document.getElementById('touch-controls') as HTMLElement;
    this.sticks = {
      move: this.makeStick('move'),
      look: this.makeStick('look'),
    };
    this.bindButton('touch-fire', 'fire');
    this.bindButton('touch-reload', 'reload');
    this.bindButton('touch-ads', 'aim');
    // Click, not pointerdown+hold: these three latch or fire an edge, so the
    // press must end where it started without capturing the pointer away from
    // the canvas (a drag that starts on a button would otherwise be swallowed).
    document.getElementById('touch-sprint')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.setSprint(!this.sprint);
    });
    document.getElementById('touch-torch')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.onTorchToggle?.();
    });
    document.getElementById('touch-switch')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.onSwitch?.();
    });

    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    // `?touch=1` forces the layout on desktop for QA / browser screenshots.
    const forced = new URLSearchParams(location.search).has('touch');
    if (coarse || forced) {
      this.enable();
    } else {
      // Hybrids without a coarse primary pointer still get the sticks on first touch.
      addEventListener('touchstart', () => this.enable(), { once: true, passive: true });
    }

    addEventListener('resize', () => {
      for (const s of Object.values(this.sticks)) this.measure(s);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.releaseAll();
    });
  }

  enable() {
    if (this.enabled) return;
    this.enabled = true;
    this.root.classList.remove('hidden');
    document.body.classList.add('touch-enabled');
    for (const s of Object.values(this.sticks)) this.measure(s);
  }

  /** Reflect the sprint latch on the HUD. Written from both sides: the button
   *  flips it, and `Controls` clears it when aim/fire takes over (P132) — the
   *  HUD must follow the state the game actually runs on, not its own copy. */
  setSprint(on: boolean): void {
    this.sprint = on;
    document.getElementById('touch-sprint')?.classList.toggle('on', on);
  }

  /** Reflect the chest flashlight on the HUD. `main.ts` owns `torchOn` (the
   *  torch also flips on the F key), so this is a read-out, never a toggle. */
  setTorch(on: boolean): void {
    document.getElementById('touch-torch')?.classList.toggle('on', on);
  }

  private makeStick(name: StickName): StickBinding {
    const base = document.getElementById(`touch-${name}`) as HTMLElement;
    const knob = base.querySelector('.touch-knob') as HTMLElement;
    const binding: StickBinding = { base, knob, pointer: null, radius: 40 };

    const apply = (e: PointerEvent) => {
      const rect = base.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = e.clientX - cx;
      let dy = e.clientY - cy;
      const len = Math.hypot(dx, dy);
      if (len > binding.radius) {
        const k = binding.radius / len;
        dx *= k;
        dy *= k;
      }
      knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
      const next: Stick = { x: dx / binding.radius, y: -dy / binding.radius };
      if (name === 'move') this.move = next;
      else this.look = next;
    };

    const end = (e: PointerEvent) => {
      if (binding.pointer !== e.pointerId) return;
      binding.pointer = null;
      base.classList.remove('active');
      knob.style.transform = '';
      if (name === 'move') this.move = { x: 0, y: 0 };
      else this.look = { x: 0, y: 0 };
    };

    base.addEventListener('pointerdown', (e) => {
      if (binding.pointer !== null) return;
      e.preventDefault();
      binding.pointer = e.pointerId;
      this.measure(binding);
      base.setPointerCapture(e.pointerId);
      base.classList.add('active');
      apply(e);
    });
    base.addEventListener('pointermove', (e) => {
      if (binding.pointer !== e.pointerId) return;
      e.preventDefault();
      apply(e);
    });
    base.addEventListener('pointerup', end);
    base.addEventListener('pointercancel', end);
    base.addEventListener('lostpointercapture', end);
    return binding;
  }

  private bindButton(id: string, key: 'fire' | 'reload' | 'aim') {
    const el = document.getElementById(id) as HTMLElement;
    let pointer: number | null = null;
    const down = (e: PointerEvent) => {
      if (pointer !== null) return;
      e.preventDefault();
      pointer = e.pointerId;
      el.setPointerCapture(e.pointerId);
      el.classList.add('active');
      this[key] = true;
    };
    const up = (e: PointerEvent) => {
      if (pointer !== e.pointerId) return;
      pointer = null;
      el.classList.remove('active');
      this[key] = false;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  }

  private measure(binding: StickBinding) {
    binding.radius = binding.base.getBoundingClientRect().width * 0.32 || 40;
  }

  private releaseAll() {
    for (const s of Object.values(this.sticks)) {
      s.pointer = null;
      s.base.classList.remove('active');
      s.knob.style.transform = '';
    }
    this.move = { x: 0, y: 0 };
    this.look = { x: 0, y: 0 };
    this.fire = false;
    this.reload = false;
    this.aim = false;
    // A background tab must not come back sprinting; the torch is a mode, and
    // it stays where the player left it (it also rides the uplink).
    this.setSprint(false);
    for (const id of ['touch-fire', 'touch-reload', 'touch-ads']) {
      document.getElementById(id)?.classList.remove('active');
    }
  }
}
