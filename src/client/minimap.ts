/** Island minimap — north-up 2D canvas inside the Terrafront HUD.
 *
 * Static layer (coast, lake, roads, POIs) is drawn once into an offscreen
 * canvas; the per-frame pass only blits it and draws the player arrow. Nothing
 * here touches the WebGPU renderer — a 2D canvas is enough and cannot add a
 * lazy pipeline compile mid-play.
 *
 * Only installed for ?world=island. The default world keeps its HUD untouched.
 */
import type { Vector3 } from 'three';
import { Vector3 as Vec3 } from 'three';
import type { Engine } from '../core/Engine';
import type { WorldId } from '../core/Params';
import type { TerrafrontGame } from '../game/TerrafrontGame';
import {
  ISLAND, POI, ROADS, islandShorePoint, resampleSpline,
} from '../shared/island.js';

const ROAD_COLORS: Record<string, string> = {
  main: '#e0c69a',
  dirt: '#b79a70',
  trail: '#86a079',
  path: '#7b8b73',
};

/** The two mirror basins of 镜湖, from operation_ebbtide §3.7. */
const LAKE_BASINS: Array<[number, number, number, number, number]> = [
  [-120, 665, 205, 150, 18],
  [75, 615, 175, 130, -9],
];

const LABELED = new Set([
  'village', 'gate', 'pier', 'radio', 'lighthouse', 'liuwan', 'shitan',
  'windmill', 'airfield', 'temple', 'mangrove',
]);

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

    bctx.beginPath();
    for (let i = 0; i <= 240; i++) {
      const [x, z] = islandShorePoint((i / 240) * Math.PI * 2);
      const [px, py] = toMap(x, z);
      if (i === 0) bctx.moveTo(px, py);
      else bctx.lineTo(px, py);
    }
    bctx.closePath();
    bctx.fillStyle = '#27382c';
    bctx.fill();
    bctx.lineWidth = 1;
    bctx.strokeStyle = '#7e9d86';
    bctx.stroke();

    // Lake + mill pond. Ellipses are the design basins, not a mask readback —
    // close enough for navigation, and no terrain data has to reach the client.
    for (const [cx, cz, hw, hh, rot] of LAKE_BASINS) {
      const [px, py] = toMap(cx, cz);
      bctx.save();
      bctx.translate(px, py);
      bctx.rotate((-rot * Math.PI) / 180);
      bctx.beginPath();
      bctx.ellipse(0, 0, hw * scale, hh * scale, 0, 0, Math.PI * 2);
      bctx.fillStyle = '#1d4a60';
      bctx.fill();
      bctx.restore();
    }
    {
      const [px, py] = toMap(-34, 130);
      bctx.beginPath();
      bctx.ellipse(px, py, 26 * scale, 18 * scale, 0, 0, Math.PI * 2);
      bctx.fillStyle = '#1d4a60';
      bctx.fill();
    }

    for (const road of ROADS) {
      const pts = resampleSpline(road.pts, 16);
      bctx.beginPath();
      pts.forEach(([x, z], i) => {
        const [px, py] = toMap(x, z);
        if (i === 0) bctx.moveTo(px, py);
        else bctx.lineTo(px, py);
      });
      bctx.lineWidth = road.kind === 'main' ? 2 : 1;
      bctx.strokeStyle = ROAD_COLORS[road.kind] ?? '#9aa7a0';
      bctx.stroke();
    }

    const placed: Array<[number, number, number, number]> = [];
    bctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const p of POI) {
      const [px, py] = toMap(p.x, p.z);
      bctx.beginPath();
      bctx.arc(px, py, p.kind === 'mandatory' ? 2.8 : 2.2, 0, Math.PI * 2);
      bctx.fillStyle = p.kind === 'nest' ? '#ff8a5c' : p.kind === 'mandatory' ? '#ffd79a' : '#a8cdda';
      bctx.fill();
      if (!big && !LABELED.has(p.id)) continue;
      // First come, first served: POI is ordered mandatory-first. Without this
      // the village cluster at (0,0) overprints itself into an unreadable blob
      // at the default 177 px size.
      const tw = bctx.measureText(p.name).width;
      const box: [number, number, number, number] = [px + 3, py - 11, tw, 11];
      if (placed.some(([x, y, w, h]) => box[0] < x + w && box[0] + box[2] > x
        && box[1] < y + h && box[1] + box[3] > y)) continue;
      placed.push(box);
      bctx.strokeStyle = 'rgba(6, 14, 19, 0.92)';
      bctx.lineWidth = 2;
      bctx.strokeText(p.name, box[0], py - 3);
      bctx.fillStyle = '#dce8ec';
      bctx.fillText(p.name, box[0], py - 3);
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
    scale = css / ISLAND.worldSize;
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
