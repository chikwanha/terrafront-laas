/** Terrafront HUD minimap — top-left, north-up, M to enlarge.
 *
 * Two backdrops, one overlay:
 *
 *   laas (DEFAULT)  A baked top-down raster of the SAME heightfield + water
 *                   buffer the player walks on (`tools/bake-minimap.mjs` →
 *                   public/terrain/laas-minimap.png). No GPU readback, no
 *                   hand-drawn art, and it cannot drift out of sync with the
 *                   terrain. The frame shows exactly the playable square
 *                   (±PLAY_HALF), so the map edge IS the movement bound.
 *   island          The vector coastline from the generator, as before.
 *
 * P298: the map now draws EVERY player, not just you. Peers come from the
 * authority snapshot through `game.peers()` (an id, an xz, an alive bit), so a
 * dot is where the server says that body is — not where its smoothed avatar
 * happens to be this frame. Colour is the palette the avatars are tinted with
 * (`tintFor`), so a dot can be matched to the person you are looking at; a down
 * player gets a hollow grey ring instead of a fill.
 */
import type { Vector3 } from 'three';
import { Vector3 as Vec3 } from 'three';
import type { Engine } from '../core/Engine';
import type { WorldId } from '../core/Params';
import type { TerrafrontGame } from '../game/TerrafrontGame';
import { tintFor } from './player.js';
import { PLAY_HALF } from '../shared/terrain.js';
import { ISLAND_COASTLINE, ISLAND_ISLETS } from '../shared/island-coast.js';
import { ISLAND_LAKE, ISLAND_RIVERS } from '../shared/island-rivers.js';

/** Island map half-extent: the generated coastline plus a small sea rim. */
const ISLAND_HALF = Math.max(...ISLAND_COASTLINE.map(([, r]) => r)) + 100;
/** Half-extent of the baked LAAS backdrop. Wider than PLAY_HALF so the raster
 *  overfills the frame instead of leaving a dark rim at the boundary. */
const LAAS_BG_HALF = 2048;

export function installMinimap(engine: Engine, game: TerrafrontGame, world: WorldId): void {
  const wrap = document.getElementById('minimap-wrap');
  const canvas = document.getElementById('minimap') as HTMLCanvasElement | null;
  const caption = document.getElementById('minimap-caption');
  if (!wrap || !canvas || !caption) return;
  const ctx = canvas.getContext('2d');
  const back = document.createElement('canvas');
  const bctx = back.getContext('2d');
  if (!ctx || !bctx) return;

  const island = world === 'island';
  /** Half of the visible world, in metres — the map frame IS the bound. */
  const VIEW_HALF = island ? ISLAND_HALF : PLAY_HALF;

  wrap.classList.remove('hidden');
  let big = false;
  let cssSize = 0;
  let scale = 1;
  let lastCaption = 0;

  const toMap = (x: number, z: number): [number, number] => [
    cssSize / 2 + x * scale,
    // The world's north is −z (yaw 0 looks down −z; see TerrainScene's
    // bookmark comment). Canvas y grows downward, so smaller z is nearer the
    // top: py = centre + z·scale. The old `centre − z·scale` mirrored the map.
    cssSize / 2 + z * scale,
  ];

  /** Baked LAAS backdrop; null until decoded (and forever for the island). */
  let bg: HTMLImageElement | null = null;
  if (!island) {
    bg = new Image();
    bg.onload = () => {
      if (cssSize) drawStatic();
    };
    bg.src = '/terrain/laas-minimap.png';
  }

  function drawStatic(): void {
    if (!cssSize) return;
    bctx.fillStyle = '#0b1a22';
    bctx.fillRect(0, 0, cssSize, cssSize);

    if (bg) {
      if (bg.complete && bg.naturalWidth > 0) {
        // The raster spans ±LAAS_BG_HALF; the frame spans ±VIEW_HALF. Scale
        // about the centre so both share one origin.
        const s = (cssSize * LAAS_BG_HALF) / VIEW_HALF;
        bctx.imageSmoothingEnabled = true;
        bctx.drawImage(bg, (cssSize - s) / 2, (cssSize - s) / 2, s, s);
      }
    } else {
      // ---- island: vector coastline ----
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

      // offshore islets: same land fill, small filled circles
      bctx.fillStyle = '#27382c';
      for (const [x, z, r] of ISLAND_ISLETS) {
        const [px, py] = toMap(x, z);
        bctx.beginPath();
        bctx.arc(px, py, r * scale, 0, Math.PI * 2);
        bctx.fill();
      }

      // the baked lake outline, same blue as the rivers
      bctx.beginPath();
      for (let i = 0; i < ISLAND_LAKE.length; i++) {
        const [px, py] = toMap(ISLAND_LAKE[i][0], ISLAND_LAKE[i][1]);
        if (i === 0) bctx.moveTo(px, py);
        else bctx.lineTo(px, py);
      }
      bctx.closePath();
      bctx.fillStyle = '#4d9fc4';
      bctx.fill();

      // The default map's valley floors are above lake level upstream, so the
      // baked water buffer has no river surface there. Overlay the terrain's own
      // carved spline instead — clipped to the island by the generator.
      bctx.lineCap = 'round';
      bctx.lineJoin = 'round';
      const drawRiver = (runs: readonly (readonly number[][])[], width: number): void => {
        bctx.lineWidth = width;
        bctx.strokeStyle = '#4d9fc4';
        for (const run of runs) {
          if (run.length < 2) continue;
          bctx.beginPath();
          for (let i = 0; i < run.length; i++) {
            const [px, py] = toMap(run[i][0], run[i][1]);
            if (i === 0) bctx.moveTo(px, py);
            else bctx.lineTo(px, py);
          }
          bctx.stroke();
        }
      };
      drawRiver(ISLAND_RIVERS.main, 2.2);
      drawRiver(ISLAND_RIVERS.river1, 1.4);
      drawRiver(ISLAND_RIVERS.river2, 1.4);
      drawRiver(ISLAND_RIVERS.river3, 1.4);
    }

    // Range rings + axes. On the LAAS map the rings are 500 m steps and the
    // frame edges are the bound itself (±PLAY_HALF), which is what makes
    // "how far can I still go" readable at a glance.
    const [cx, cy] = toMap(0, 0);
    const rings = island ? [200, 400] : [500, 1000, 1500];
    bctx.strokeStyle = 'rgba(160, 190, 170, 0.28)';
    bctx.lineWidth = 1;
    for (const r of rings) {
      bctx.beginPath();
      bctx.arc(cx, cy, r * scale, 0, Math.PI * 2);
      bctx.stroke();
    }
    if (!island) {
      bctx.strokeStyle = 'rgba(160, 190, 170, 0.18)';
      bctx.beginPath();
      bctx.moveTo(cx, 0);
      bctx.lineTo(cx, cssSize);
      bctx.moveTo(0, cy);
      bctx.lineTo(cssSize, cy);
      bctx.stroke();
      bctx.strokeStyle = 'rgba(255, 156, 110, 0.5)';
      bctx.lineWidth = 1.5;
      bctx.strokeRect(1, 1, cssSize - 2, cssSize - 2);
    }

    bctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    bctx.fillStyle = '#dce8ec';
    bctx.textAlign = 'right';
    bctx.fillText('N ↑', cssSize - 8, 14);
    bctx.textAlign = 'left';
  }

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
    scale = css / (2 * VIEW_HALF);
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
    const peers = game.peers();

    ctx.clearRect(0, 0, cssSize, cssSize);
    ctx.drawImage(back, 0, 0, cssSize, cssSize);

    // ---- other players -----------------------------------------------------
    // Under your own marker so you always read on top. Radius stays small: at
    // 190 px a 1024² backdrop is ~16 m/px, and a bigger dot would claim
    // precision the map does not have.
    const dot = big ? 4 : 3;
    for (const peer of peers) {
      const [qx, qy] = toMap(peer.x, peer.z);
      // outside the frame (a peer past the bound, or a stale snapshot): clamp
      // to the rim so the count still reads instead of a dot silently vanishing
      const inside = qx >= 1 && qx <= cssSize - 1 && qy >= 1 && qy <= cssSize - 1;
      const px = Math.min(cssSize - 2, Math.max(2, qx));
      const py = Math.min(cssSize - 2, Math.max(2, qy));
      ctx.beginPath();
      ctx.arc(px, py, dot, 0, Math.PI * 2);
      if (peer.alive) {
        ctx.fillStyle = `#${tintFor(peer.id).getHexString()}`;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(8, 16, 20, 0.75)';
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(20, 28, 32, 0.6)';
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(190, 200, 205, 0.8)';
        ctx.stroke();
      }
      if (!inside) {
        // clipped to the rim: a short inward tick reads "over there, off map"
        ctx.strokeStyle = 'rgba(240, 246, 250, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + (cssSize / 2 - px) * 0.05, py + (cssSize / 2 - py) * 0.05);
        ctx.stroke();
      }
      if (big) {
        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(8, 16, 20, 0.8)';
        ctx.fillText(String(peer.id), px + dot + 4, py + 4);
        ctx.fillStyle = '#e8eef2';
        ctx.fillText(String(peer.id), px + dot + 3, py + 3);
      }
    }

    // ---- you ---------------------------------------------------------------
    const [mx, my] = toMap(p[0], p[2]);
    ctx.beginPath();
    ctx.arc(mx, my, 6, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Project the real camera forward vector; do not guess from yaw — the
    // avatar's yaw and the boom camera differ while orbiting.
    // Canvas rotate() is clockwise and our map y is +z (north is −z, up),
    // so the screen-space forward is (fwd.x, fwd.z): atan2(fwd.z, fwd.x).
    const ang = Math.atan2(fwd.z, fwd.x);
    ctx.save();
    ctx.translate(mx, my);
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
      const alive = peers.filter((q) => q.alive).length;
      const crew = peers.length ? ` · 队友 ${alive}/${peers.length}` : '';
      caption.textContent = `X ${p[0].toFixed(0)}  Z ${p[2].toFixed(0)}${crew} · M ${big ? '缩小' : '放大'} · 北↑`;
      lastCaption = now;
    }
  });
}
