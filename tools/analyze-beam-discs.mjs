/**
 * 对用户截图做连通域分析：把「圆片」的质心、包围盒、亮度列出来，
 * 再判断它们的质心是否落在「枪口 → 屏幕中心」这条直线上
 * （= 镜头光晕 ghost 链的特征），还是沿光束轴线（= 光柱的采样特征）。
 *
 *   node tools/analyze-beam-discs.mjs <图片路径>
 */
import sharp from 'sharp';

const src = process.argv[2];
if (!src) throw new Error('usage: node tools/analyze-beam-discs.mjs <png|jpg>');

const { data, info } = await sharp(src).greyscale().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H } = info;

// 背景水平：暗场，取整图低分位
const hist = new Uint32Array(256);
for (let i = 0; i < data.length; i++) hist[data[i]]++;
let acc = 0, p50 = 0, p90 = 0;
for (let v = 0; v < 256; v++) { acc += hist[v]; if (!p50 && acc > data.length * 0.5) p50 = v; if (!p90 && acc > data.length * 0.9) p90 = v; }
const TH = Math.max(p90 + 6, p50 + 18);
console.log(`size=${W}x${H} p50=${p50} p90=${p90} threshold=${TH}`);

// 连通域（8 邻域，迭代栈，避免递归爆栈）
const seen = new Uint8Array(W * H);
const blobs = [];
const stack = [];
for (let y0 = 0; y0 < H; y0++) {
  for (let x0 = 0; x0 < W; x0++) {
    const p0 = y0 * W + x0;
    if (seen[p0] || data[p0] < TH) continue;
    let n = 0, sx = 0, sy = 0, smin = 255, smax = 0;
    let minX = W, maxX = -1, minY = H, maxY = -1;
    stack.length = 0;
    stack.push(p0);
    seen[p0] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % W, y = (p - x) / W;
      const v = data[p];
      n++; sx += x; sy += y; smin = Math.min(smin, v); smax = Math.max(smax, v);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const q = ny * W + nx;
          if (seen[q] || data[q] < TH) continue;
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    if (n >= 60) blobs.push({ n, cx: sx / n, cy: sy / n, minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1, smin, smax });
  }
}

blobs.sort((a, b) => a.cx - b.cx);
console.log(`\nblobs (${blobs.length}):`);
console.log('  #  n     cx    cy     w    h    aspect  vmin vmax');
blobs.forEach((b, i) => {
  console.log(`  ${String(i).padStart(2)} ${String(b.n).padStart(5)} ${b.cx.toFixed(0).padStart(5)} ${b.cy.toFixed(0).padStart(5)} ${String(b.w).padStart(4)} ${String(b.h).padStart(4)}  ${(b.w / b.h).toFixed(2).padStart(5)}  ${String(b.smin).padStart(4)} ${String(b.smax).padStart(4)}`);
});

// 最亮的那个当光源（枪口）
const src0 = blobs.reduce((a, b) => (b.smax > a.smax ? b : a), blobs[0]);
const CX = W / 2, CY = H / 2;
console.log(`\n光源（最亮块）= (${src0.cx.toFixed(0)}, ${src0.cy.toFixed(0)})  vmax=${src0.smax}`);
console.log(`屏幕中心 = (${CX}, ${CY})`);

// 拟合：blob 质心是否共线，以及是否落在 光源→屏幕中心 的延长线上
const dxL = CX - src0.cx, dyL = CY - src0.cy;
const lenL = Math.hypot(dxL, dyL);
console.log(`\nghost 链检验（质心到「光源→屏幕中心」直线的距离 / 沿线的 t 参数）：`);
console.log('  #   dist(px)   t');
blobs.forEach((b, i) => {
  const px = b.cx - src0.cx, py = b.cy - src0.cy;
  const t = (px * dxL + py * dyL) / (lenL * lenL);
  const dist = Math.abs(px * dyL - py * dxL) / lenL;
  console.log(`  ${String(i).padStart(2)}  ${dist.toFixed(1).padStart(7)}  ${t.toFixed(2).padStart(5)}`);
});
