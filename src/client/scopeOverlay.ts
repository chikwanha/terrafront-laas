/**
 * P435 — the MK14 scope overlay (owner: "ADS 模式下滚轮进入瞄准镜模式").
 *
 * A full-screen 2D layer: black outside the lens, a circular lens with a glass
 * tint, a vignette ring and a mil-dot crosshair. This is the classic shooter
 * "scope texture" trick — the WORLD is rendered by the normal camera (which the
 * game narrows to the scope fov, P435), this layer only paints the optics.
 *
 * Drawn as SVG, not a PNG: resolution-independent, themable from the F1 panel
 * (`scope.darkness`), zero asset pipeline. Swapping in real art later means
 * replacing the inner markup of one container.
 *
 * Everything here is DISPLAY ONLY — spread, trajectory and the server's hit
 * calc are untouched.
 */

/** Live knobs, owned by the F1 QA panel (same pattern as reticleTuning). */
export const scopeSettings = {
  /** Master gate — the F1 checkbox kills the whole feature (wheel goes dead). */
  enabled: true,
  /** Magnification. The fov derivation lives game-side (needs cameraSettings.fov). */
  zoom: 8,
  /** How black the ring outside the lens is (0 = transparent, 1 = solid black). */
  darkness: 1,
};

let root: HTMLDivElement | null = null;
let shadow: SVGPathElement | null = null;
let vignette: SVGCircleElement | null = null;
let tint: SVGCircleElement | null = null;
let rim: SVGCircleElement | null = null;
let cross: SVGGElement | null = null;
let dots: SVGGElement | null = null;

const NS = 'http://www.w3.org/2000/svg';
const mk = (tag: string, attrs: Record<string, string | number>): SVGElement => {
  const el = document.createElementNS(NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

/** Lens radius as a fraction of the smaller viewport side. */
const LENS_R = 0.42;
/** Crosshair centre gap (px) — the lines start here, dots continue outward. */
const GAP = 16;
/** Mil-dot spacing (px) and count per arm. */
const DOT_STEP = 26;
const DOT_COUNT = 5;

/** Recompute every geometry in real pixels (called on show + resize). */
function layout(): void {
  if (!root) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * LENS_R;

  // The drop shadow outside the lens: an even-odd path = full rect + circle
  // hole, so the hole is fully transparent and the rest paints black.
  shadow?.setAttribute('d',
    `M0 0 H${w} V${h} H0 Z M${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy}` +
    ` A ${r} ${r} 0 1 0 ${cx + r} ${cy} Z`);
  vignette?.setAttribute('cx', String(cx)); vignette?.setAttribute('cy', String(cy));
  vignette?.setAttribute('r', String(r));
  tint?.setAttribute('cx', String(cx)); tint?.setAttribute('cy', String(cy));
  tint?.setAttribute('r', String(r));
  rim?.setAttribute('cx', String(cx)); rim?.setAttribute('cy', String(cy));
  rim?.setAttribute('r', String(r));

  if (cross) {
    const arms: Array<[number, number, number, number]> = [
      [0, -r, 0, -GAP], [0, GAP, 0, r], [-r, 0, -GAP, 0], [GAP, 0, r, 0],
    ];
    let i = 0;
    for (const line of cross.children as unknown as Iterable<SVGLineElement>) {
      const [x1, y1, x2, y2] = arms[i++];
      line.setAttribute('x1', String(cx + x1));
      line.setAttribute('y1', String(cy + y1));
      line.setAttribute('x2', String(cx + x2));
      line.setAttribute('y2', String(cy + y2));
    }
  }
  if (dots) {
    let i = 0;
    for (const dot of dots.children as unknown as Iterable<SVGCircleElement>) {
      const y = GAP + (Math.floor(i / 2) + 1) * DOT_STEP;
      const sign = i % 2 === 0 ? 1 : -1;
      dot.setAttribute('cx', String(cx));
      dot.setAttribute('cy', String(cy + sign * y));
      i++;
    }
  }
}

function build(): HTMLDivElement {
  const div = document.createElement('div');
  div.id = 'scope-overlay';
  // z-index: above the game canvas, below the F1 panel (9000). Pointer-events
  // stay off — the mouse keeps driving the view underneath.
  div.style.cssText =
    'position:fixed;inset:0;z-index:40;pointer-events:none;opacity:0;' +
    'transition:opacity 0.18s linear;display:none;';
  div.setAttribute('aria-hidden', 'true');

  const svg = mk('svg', { width: '100%', height: '100%' });
  svg.style.cssText = 'width:100%;height:100%;display:block;';

  const defs = mk('defs', {});
  const grad = mk('radialGradient', { id: 'scope-vig' });
  grad.appendChild(mk('stop', { offset: '76%', 'stop-color': 'black', 'stop-opacity': 0 }));
  grad.appendChild(mk('stop', { offset: '93%', 'stop-color': 'black', 'stop-opacity': 0.7 }));
  grad.appendChild(mk('stop', { offset: '100%', 'stop-color': 'black', 'stop-opacity': 0.96 }));
  defs.appendChild(grad);
  const tintGrad = mk('radialGradient', { id: 'scope-tint' });
  tintGrad.appendChild(mk('stop', { offset: '0%', 'stop-color': '#7ea8d8', 'stop-opacity': 0.05 }));
  tintGrad.appendChild(mk('stop', { offset: '100%', 'stop-color': '#38536e', 'stop-opacity': 0.13 }));
  defs.appendChild(tintGrad);
  svg.appendChild(defs);

  // The black field outside the lens (path hole via even-odd, set in layout()).
  shadow = mk('path', { fill: 'black', 'fill-opacity': scopeSettings.darkness, 'fill-rule': 'evenodd' }) as SVGPathElement;
  svg.appendChild(shadow);
  // Shadow inside the glass edge, then the blue glass tint.
  vignette = mk('circle', { fill: 'url(#scope-vig)' }) as SVGCircleElement;
  svg.appendChild(vignette);
  tint = mk('circle', { fill: 'url(#scope-tint)' }) as SVGCircleElement;
  svg.appendChild(tint);

  // Mil-dot crosshair: thin lines with a centre gap, dots down the vertical.
  cross = mk('g', { stroke: 'rgba(12,14,16,0.92)', 'stroke-width': '1.6' }) as SVGGElement;
  for (let i = 0; i < 4; i++) cross.appendChild(mk('line', {}));
  svg.appendChild(cross);
  dots = mk('g', { fill: 'rgba(12,14,16,0.92)' }) as SVGGElement;
  for (let i = 0; i < DOT_COUNT * 2; i++) dots.appendChild(mk('circle', { r: 2.2 }));
  svg.appendChild(dots);

  // Fine outer rim.
  rim = mk('circle', { fill: 'none', stroke: 'rgba(20,24,28,0.9)', 'stroke-width': 3 }) as SVGCircleElement;
  svg.appendChild(rim);

  div.appendChild(svg);
  document.body.appendChild(div);
  layout();
  window.addEventListener('resize', layout);
  return div;
}

export function showScopeOverlay(): void {
  if (!root) root = build();
  layout();
  root.style.display = 'block';
  // Force a frame between display and opacity so the transition always runs.
  requestAnimationFrame(() => { if (root) root.style.opacity = '1'; });
}

export function hideScopeOverlay(): void {
  if (!root) return;
  root.style.opacity = '0';
  // Hide after the fade so it never flashes mid-transition on screenshots.
  window.setTimeout(() => {
    if (root && root.style.opacity === '0') root.style.display = 'none';
  }, 220);
}

export function scopeOverlayVisible(): boolean {
  return root !== null && root.style.opacity === '1';
}

/** F1 `scope.darkness` writes through. */
export function syncScopeDarkness(): void {
  if (shadow) shadow.setAttribute('fill-opacity', String(scopeSettings.darkness));
}
