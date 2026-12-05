/** Boot overlay progress reporting (also mirrored to hooks for tooling). */

import type { LaasHooks } from './Hooks';

/**
 * Drives `#boot` in index.html.
 *
 * Two rules this enforces, both learned the hard way:
 *  - The bar never goes BACKWARDS. Stage callbacks are coarse and occasionally
 *    report a smaller number than the last one (a sub-stage that finishes
 *    before its parent re-reports); a bar that retreats reads as a bug.
 *  - The stage line + a running seconds counter are updated even when the
 *    percentage cannot move. A single GPU pipeline compile can block a frame
 *    for seconds, and a frozen bar with frozen text is indistinguishable from
 *    a hang.
 */
export class BootUI {
  private msg: HTMLElement | null;
  private bar: HTMLProgressElement | null;
  private pct: HTMLElement | null;
  private elapsed: HTMLElement | null;
  private root: HTMLElement | null;
  private hooks: LaasHooks;
  private value = 0;
  private readonly t0 = performance.now();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastMark = 0;

  constructor(hooks: LaasHooks) {
    this.hooks = hooks;
    this.msg = document.getElementById('boot-msg');
    this.bar = document.getElementById('boot-bar') as HTMLProgressElement | null;
    this.pct = document.getElementById('boot-pct');
    this.elapsed = document.getElementById('boot-elapsed');
    this.root = document.getElementById('boot');
    if (this.root) {
      this.root.hidden = false;
      this.ticker = setInterval(() => this.paintElapsed(), 100);
      this.paintElapsed();
    }
  }

  set(progress: number, message: string): void {
    const p = Math.min(1, Math.max(0, progress));
    this.hooks.progress = p;
    this.hooks.progressMsg = message;
    // Monotonic: never let a late sub-stage pull the bar back.
    if (p > this.value) {
      this.value = p;
      if (this.bar) this.bar.value = p * 100;
      if (this.pct) this.pct.textContent = `${Math.round(p * 100)}%`;
    }
    if (this.msg) this.msg.textContent = message;
  }

  /**
   * Carve the range [from, to] for one awaited stage and hand back a reporter
   * for its own sub-steps: `const sub = bootUI.span(0.95, 0.98, 'compiling')`
   * then `sub(0.5)` for the halfway point. Without this the tail of boot sits
   * on one number for tens of seconds and the bar looks stuck.
   */
  span(from: number, to: number, label: string): (f: number) => void {
    this.set(from, label);
    return (f: number) => this.set(from + (to - from) * Math.min(1, Math.max(0, f)), label);
  }

  /** Log one stage boundary with its elapsed offset (boot timeline in console). */
  mark(label: string): void {
    const now = performance.now();
    const t = now - this.t0;
    // eslint-disable-next-line no-console
    console.log(`[boot] +${(t / 1000).toFixed(2)}s (Δt ${((t - this.lastMark) / 1000).toFixed(2)}s) ${label}`);
    this.lastMark = t;
  }

  hide(): void {
    this.set(1, 'ready');
    this.mark('ready');
    if (this.ticker !== null) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
    if (this.elapsed) this.elapsed.textContent = `${((performance.now() - this.t0) / 1000).toFixed(1)}s`;
    const root = this.root;
    if (root) {
      root.classList.add('done');
      setTimeout(() => {
        root.hidden = true;
      }, 450);
    }
  }

  private paintElapsed(): void {
    const root = this.root;
    // failLoud() hides this screen with an inline display:none and never calls
    // hide(); stop the ticker there instead of writing to a dead element twice
    // a second for the rest of the session.
    if (!root || root.hidden || root.style.display === 'none') {
      if (this.ticker !== null) {
        clearInterval(this.ticker);
        this.ticker = null;
      }
      return;
    }
    if (!this.elapsed) return;
    this.elapsed.textContent = `${((performance.now() - this.t0) / 1000).toFixed(1)}s`;
  }
}
