/** Island minimap — north-up 2D canvas inside the Terrafront HUD.
 *
 * The island is the DEFAULT map with a sea cut around it, not the parked
 * Python-baked island. Its old POIs/roads/lake would all sit in the wrong
 * place, so the static layer is just the real shoreline from
 * tools/make-coast-island.mjs. One offscreen canvas, one blit per frame.
 *
 * Only installed for ?world=island. The default world keeps its HUD untouched.
 */
import type { Vector3 } from 'three';
import { Vector3 as Vec3 } from 'three';
import type { Engine } from '../core/Engine';
import type { WorldId } from '../core/Params';
import type { TerrafrontGame } from '../game/TerrafrontGame';
import { ISLAND_COASTLINE } from '../shared/island-coast.js';

/** Map half-extent in metres. Shore radius is 420–512 m; 600 leaves sea rim. */
const MAP_HALF = 600;

export function installMinimap(engine: Engine, game: TerrafrontGame, world: WorldId): void {
  if (world !== 'island') return;

  const wrap = document.getElementById('minimap-wrap');
  const canvas = document.getElementById('minimap') as HTMLCanvasElement | null;
  const caption = document.getElementById('minimap-caption');
  if (!wrap || !canvas || !caption) return;
  const ctx = canvas.getContext('2d');
  const back = document.createElement('canvas');
  const bctx = back.getContext('2d');
  if (!ctx || !bctx) return;

  wrap.classList.remove('hidden');
  let big = false;
  let cssSize = 0;
  let scale = 1;
  let lastCaption = 0;

  const toMap = (x: number, z: number): [number, number] => [
    cssSize / 2 + x * scale,
    cssSize / 2 - z * scale, // +z is north, so screen y is inverted
  ];

  const drawStatic = (): void => {
    if (!cssSize) return;
    bctx.fillStyle = '#0b1a22';
    bctx.fillRect(0, 0, cssSize, cssSize);

    // The boundary IS the coast: one filled polygon, straight from the same
    // radii the heightmap cutter used. No POIs or roads from the parked island.
    bctx.beginPath();
    for (const [deg, r] of ISLAND_COASTLINE) {
      const a = (deg * Math.PI) / 180;
      const [px, py] = toMap(r * Math.cos(a), r * Math.sin(a));
      if (deg === 0) bctx.moveTo(px, py);
      else bctx.lineTo(px, py);
    }
    bctx.closePath();
    bctx.fillStyle = '#27382c';
    bctx.fill();
    bctx.lineWidth = 1.5;
    bctx.strokeStyle = '#7e9d86';
    bctx.stroke();

    // 200 m range rings, a cheap sense of distance without fake landmarks.
    bctx.strokeStyle = 'rgba(160, 190, 170, 0.28)';
    bctx.lineWidth = 1;
    for (const r of [200, 400]) {
      const [cx, cy] = toMap(0, 0);
      bctx.beginPath();
      bctx.arc(cx, cy, r * scale, 0, Math.PI * 2);
      bctx.stroke();
    }

    bctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    bctx.fillStyle = '#dce8ec';
    bctx.textAlign = 'right';
    bctx.fillText('N ↑', cssSize - 8, 14);
    bctx.textAlign = 'left';
  };

  const resize = (): void => {
    // #hud starts display:none; its children have no layout box until the
    // player clicks 进入战场. Retry on the next frame instead of drawing 0×0.
    const css = canvas.clientWidth;
    if (!css) {
      requestAnimationFrame(resize);
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssSize = css;
    scale = css / (2 * MAP_HALF);
    canvas.width = back.width = Math.round(css * dpr);
    canvas.height = back.height = Math.round(css * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStatic();
  };

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyM' || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    big = !big;
    wrap.classList.toggle('big', big);
    e.preventDefault();
    resize();
  });
  window.addEventListener('resize', resize);
  requestAnimationFrame(resize);

  const fwd: Vector3 = new Vec3();
  engine.onUpdate(() => {
    if (!cssSize) return;
    const p = game.getPose().p;
    engine.camera.getWorldDirection(fwd);

    ctx.clearRect(0, 0, cssSize, cssSize);
    ctx.drawImage(back, 0, 0, cssSize, cssSize);

    const [px, py] = toMap(p[0], p[2]);
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Project the real camera forward vector; do not guess from yaw — the
    // avatar's yaw and the boom camera differ while orbiting.
    const ang = Math.atan2(-fwd.z, fwd.x);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5, 4.5);
    ctx.lineTo(-5, -4.5);
    ctx.closePath();
    ctx.fillStyle = '#ff8a5c';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    const now = performance.now();
    if (now - lastCaption > 200) {
      caption.textContent = `X ${p[0].toFixed(0)}  Z ${p[2].toFixed(0)} · M ${big ? '缩小' : '放大'} · 北↑`;
      lastCaption = now;
    }
  });
}
