"""拉阿斯岛（island 预设）概念等高线图 + 3D 鸟瞰。

纯解析地形，不依赖引擎烘焙：坐标、POI、河道、等高线全部按
docs/design/operation_aftermath_20261204_v2.md 第 3 节的定义生成，
用于设计方案讨论，不是最终 heightmap。

坐标：x = 东（m），z = 北（m），村中心 = (0, 0)，海平面 = 142 m。
"""

import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import Rectangle
from matplotlib.lines import Line2D
import os

for name in ("Microsoft YaHei", "SimHei", "Noto Sans CJK SC"):
    try:
        font_manager.findfont(name, fallback_to_default=False)
        plt.rcParams["font.family"] = name
        break
    except Exception:
        continue
plt.rcParams["axes.unicode_minus"] = False

SEA = 142.0
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   "docs", "design", "maps")
os.makedirs(OUT, exist_ok=True)

N = 1200
HALF = 1000.0
x = np.linspace(-HALF, HALF, N)
z = np.linspace(-HALF, HALF, N)
X, Z = np.meshgrid(x, z)


def smoothstep(a, b, t):
    t = np.clip((t - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def value_noise(res, cells, rng):
    g = rng.normal(size=(cells + 1, cells + 1))
    xs = np.linspace(0, cells, res, endpoint=False)
    i0 = np.floor(xs).astype(int)
    f = xs - i0
    i1 = np.minimum(i0 + 1, cells)
    a = g[:, i0] * (1 - f) + g[:, i1] * f
    return a[i0, :] * (1 - f)[:, None] + a[i1, :] * f[:, None]


def fbm(res, rng, octaves=5, cells0=5):
    total = np.zeros((res, res))
    amp, cells = 1.0, cells0
    for _ in range(octaves):
        total += amp * value_noise(res, cells, rng)
        amp *= 0.5
        cells *= 2
    return total / 1.94


def poly_dist(px, pz, pts):
    best = np.full(px.shape, 1e9)
    best_t = np.zeros(px.shape)
    seg = np.hypot(np.diff(pts[:, 0]), np.diff(pts[:, 1]))
    total = seg.sum()
    acc = 0.0
    for i in range(len(pts) - 1):
        ax_, az_ = pts[i]
        bx, bz = pts[i + 1]
        abx, abz = bx - ax_, bz - az_
        l2 = abx * abx + abz * abz
        t = np.clip(((px - ax_) * abx + (pz - az_) * abz) / l2, 0, 1)
        d = np.hypot(px - (ax_ + abx * t), pz - (az_ + abz * t))
        better = d < best
        best = np.where(better, d, best)
        best_t = np.where(better, (acc + t * seg[i]) / total, best_t)
        acc += seg[i]
    return best, best_t


rng = np.random.default_rng(20371204)

# 海岸线：椭圆 1.76 km × 1.52 km + 多频角向起伏
theta = np.arctan2(Z, X)
r_ell = np.sqrt((X / 880.0) ** 2 + (Z / 760.0) ** 2)
s = r_ell * (1.0
             + 0.048 * np.sin(3 * theta + 0.7)
             + 0.026 * np.sin(5 * theta - 1.1)
             + 0.017 * np.sin(7 * theta + 2.4)
             + 0.011 * np.sin(13 * theta - 0.4)
             + 0.007 * np.sin(21 * theta + 1.8))
inner = np.clip(1.0 - s, 0.0, 1.0)

# ------------------------------------------------------------- 陆地地势 -----
h = 16.0 * inner ** 1.15

# 北岭：东西向长脊 + 次峰
h += 36.0 * np.exp(-(((Z - 330) / 165.0) ** 2)) * (0.72 + 0.28 * np.cos((X - 10) / 260.0))
h += 14.0 * np.exp(-(((X - 300) / 220.0) ** 2 + ((Z - 300) / 170.0) ** 2))
h += 10.0 * np.exp(-(((X + 330) / 250.0) ** 2 + ((Z - 250) / 260.0) ** 2))
# 西坡林场（背风缓坡）
h += 9.0 * np.exp(-(((X + 350) / 250.0) ** 2 + ((Z + 10) / 300.0) ** 2))
# 东侧喀斯特台地
h += 15.0 * np.exp(-(((X - 470) / 190.0) ** 2 + ((Z - 20) / 240.0) ** 2))
# 南部低地：村庄与稻田
h -= 8.0 * np.exp(-((X / 400.0) ** 2 + ((Z + 120) / 200.0) ** 2))

# 脊状噪声：山脊而不是馒头
rid = np.clip(1.0 - np.abs(fbm(N, np.random.default_rng(5), octaves=5, cells0=4)) / 2.1, 0.0, 1.0)
h += 7.5 * (rid ** 1.6) * (0.35 + 0.65 * inner) * np.exp(-((Z - 150) / 520.0) ** 2)
h += 3.4 * fbm(N, rng)
# 喀斯特塔（东侧）
karst = fbm(N, np.random.default_rng(77), octaves=4, cells0=10)
h += 6.0 * karst * np.exp(-(((X - 470) / 210.0) ** 2 + ((Z - 10) / 250.0) ** 2))

# 岸线剖面：北/东断崖（20 m），南/西沙滩（120 m）
cliffness = np.clip(np.cos(theta - np.deg2rad(32)), 0, 1) ** 0.75
band = 0.108 - 0.088 * cliffness
dome = smoothstep(1.0 + band, 1.0 - band * 0.30, s)
relief = h * dome - 19.0 * (1.0 - dome)
# 断崖面：贴岸急升
relief += 18.0 * cliffness * smoothstep(0.995, 0.935, s) * smoothstep(1.02, 0.99, s)

# ---------------------------------------------------------------- 河道 ------
river_pts = np.array([
    [10, 20], [4, -60], [-16, -140], [-6, -215],
    [4, -262], [10, -330], [4, -420], [-2, -510], [0, -600],
    [16, -668], [-12, -726], [4, -792],
], dtype=float)

rd, rt = poly_dist(X, Z, river_pts)
# 河床：村坞 +2.8 → 闸口 +1.4 → 海口 −5.5 → 出海口 −9（溺谷）
bed = (2.8 * (1.0 - rt) ** 1.1
       - 1.6 * smoothstep(0.30, 0.52, rt)
       - 4.4 * smoothstep(0.52, 0.80, rt)
       - 3.6 * smoothstep(0.80, 1.0, rt))
half_w = (7.2 + 4.0 * smoothstep(0.26, 0.52, rt)
          + 16.0 * smoothstep(0.36, 0.80, rt) ** 1.6
          + 16.0 * smoothstep(0.78, 1.0, rt) ** 1.2)
carve = smoothstep(half_w + 40.0, half_w * 0.5, rd)
relief = relief * (1.0 - carve) + bed * carve

# 三条支流/干谷，打破同心等高线
tribs = [
    np.array([[-16, -140], [-120, -190], [-230, -230], [-330, -215]], dtype=float),
    np.array([[4, -330], [110, -300], [220, -310], [330, -290]], dtype=float),
    np.array([[-6, -215], [-90, -120], [-160, -40], [-215, 40]], dtype=float),
]
for i, tp in enumerate(tribs):
    td, tt = poly_dist(X, Z, tp)
    tw = 3.2 + 2.6 * i
    tcarve = smoothstep(tw + 22.0, tw * 0.5, td)
    # 支流谷底比两岸低 4–7 m，但不低于主河水面
    floor = np.maximum(relief - 6.5 * (1.0 - 0.35 * i), 0.6)
    relief = relief * (1.0 - tcarve) + floor * tcarve

ALT = SEA + relief
land_h = np.maximum(relief, 0.0)
ocean = relief < 0.0
river = (rd < half_w) & (rt < 1.0)
water = ocean | river
print("nan:", int(np.isnan(relief).sum()),
      "inner water cells:", int(((relief < 0) & (s < 0.92)).sum()))
_in = (relief < 0) & (s < 0.92)
if _in.any():
    jj, ii = np.unravel_index(np.argmin(np.where(_in, relief, 1e9)), relief.shape)
    print("deepest inner hole at x,z =", round(float(X[jj, ii]), 1),
          round(float(Z[jj, ii]), 1), "relief", round(float(relief[jj, ii]), 2),
          "s", round(float(s[jj, ii]), 3))

# ------------------------------------------------------------- 海岸类型 -----
shore = (s > 0.952) & (s < 1.006) & (relief >= 0.0)
cliff_shore = shore & (cliffness > 0.45)
sand_shore = shore & (cliffness <= 0.45) & ~((theta > np.deg2rad(196)) & (theta < np.deg2rad(258)))
mangrove_shore = shore & (theta > np.deg2rad(196)) & (theta < np.deg2rad(258))
# ------------------------------------------------------------------ 绘图 ----
fig = plt.figure(figsize=(12.4, 13.6), dpi=200)
ax = fig.add_axes([0.04, 0.05, 0.92, 0.855])

ax.add_patch(Rectangle((-HALF, -HALF), 2 * HALF, 2 * HALF,
                       facecolor="#0d2c44", edgecolor="none", zorder=0))
depth = np.where(ocean, relief, 0.0)
ax.contourf(X, Z, depth, levels=[-22, -13, -7, -2.5, 0],
            colors=["#0a2337", "#0d314a", "#124660", "#195c76"], zorder=1)

levels = [0, 1.2, 2.6, 4.5, 7, 10, 14, 19, 25, 32, 40, 48, 56, 64, 74]
tints = ["#ded3ac", "#d6d3a6", "#c9d09a", "#b6c88e", "#a0bd82", "#8db078",
         "#7da26f", "#709467", "#758556", "#8a7e52", "#9c8a5e", "#ad9469",
         "#b9a07b", "#c2ab8a"]
ax.contourf(X, Z, np.where(water, np.nan, land_h), levels=levels, colors=tints,
            extend="max", zorder=2)

# 海岸类型覆盖
ax.contourf(X, Z, np.where(cliff_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#84806f"], zorder=3)
ax.contourf(X, Z, np.where(sand_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#e6d9b0"], zorder=3)
ax.contourf(X, Z, np.where(mangrove_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#546b45"], zorder=3, alpha=0.9)

# 等深线
dmask = np.where(ocean, -relief, np.nan)
ax.contour(X, Z, dmask, levels=[4, 8, 12, 16], colors="#3f7f96",
           linewidths=0.35, alpha=0.55, zorder=4)

c_minor = ax.contour(X, Z, np.where(water, np.nan, land_h), levels=np.arange(2, 72, 4),
                     colors="#4b4433", linewidths=0.25, alpha=0.5, zorder=4)
c_major = ax.contour(X, Z, np.where(water, np.nan, land_h), levels=np.arange(10, 72, 10),
                     colors="#2f2b1f", linewidths=0.7, alpha=0.92, zorder=5)
ax.clabel(c_major, fmt=lambda v: f"{int(v + SEA)}", fontsize=5.2,
          inline=True, inline_spacing=2, colors="#1b180f")

ax.contourf(X, Z, np.where(water, 0, np.nan), levels=[-0.5, 0.5],
            colors="#1d5f7c", zorder=6)
ax.contour(X, Z, np.where(water, 0, np.nan), levels=[0.5], colors="#93d4e4",
           linewidths=1.4, zorder=7)

# 建筑群
def compound(cx, cz, w, h, rot=0.0, fc="#c9b48c", ec="#4a3c28"):
    th = np.deg2rad(rot)
    pts = np.array([[-w, -h], [w, -h], [w, h], [-w, h]], dtype=float)
    R = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
    pts = pts @ R.T + np.array([cx, cz])
    ax.add_patch(plt.Polygon(pts, closed=True, facecolor=fc, edgecolor=ec,
                             lw=0.7, zorder=13))

for (vx, vz, w, h, rot) in [(-24, 6, 5, 4, 8), (-8, 10, 6, 4, -6), (12, 2, 4, 5, 12),
                            (22, 14, 5, 3, 0), (-30, -14, 4, 4, 20), (6, -14, 7, 4, 0),
                            (30, -6, 4, 3, -12)]:
    compound(vx, vz, w, h, rot)
compound(0, -34, 6, 3, 0, "#8d7248")          # 船坞
compound(430, 26, 26, 16, -6, "#b7a79a", "#4a3c34")   # 41 号附楼
compound(0, 470, 12, 9, 0, "#b9b6ab", "#4a3c34")       # 中继站
compound(-330, -16, 14, 8, 6, "#9c855f", "#4a3c34")    # 林场
ax.annotate("船坞", (0, -34), xytext=(-58, -52), fontsize=8.0, color="#2b2118",
            zorder=18, arrowprops=dict(arrowstyle="-", color="#6b5f48", lw=0.6))

# 道路
roads = [
    [(0, -6), (-60, -24), (-140, -8), (-230, -36), (-322, -18)],
    [(4, 16), (26, 92), (12, 182), (-8, 282), (-4, 382), (0, 462)],
    [(24, 4), (120, 34), (230, 14), (330, 44), (406, 28)],
]
for pts in roads:
    p = np.array(pts, dtype=float)
    ax.plot(p[:, 0], p[:, 1], color="#8a6841", lw=1.7, ls=(0, (5.5, 2.4)),
            alpha=1.0, zorder=11, solid_capstyle="round")
    ax.plot(p[:, 0], p[:, 1], color="#e8dcc0", lw=0.5, ls=(0, (1.2, 1.2)),
            alpha=0.9, zorder=12)
ax.plot([0, -6, -14, -6, 4], [-34, -70, -150, -215, -250], color="#8a6841",
        lw=1.3, ls=(0, (4, 2.4)), zorder=11)

# 尸潮走廊
for a, b, rad in [((250, 790), (40, 320), 0.16),
                  ((-850, -470), (-190, -215), -0.14),
                  ((0, -770), (0, -350), 0.0)]:
    ax.annotate("", xy=b, xytext=a,
                arrowprops=dict(arrowstyle="-|>,head_width=0.5,head_length=1.0",
                                color="#c2543c", lw=2.1, alpha=0.85,
                                shrinkA=0, shrinkB=0,
                                connectionstyle=f"arc3,rad={rad}"), zorder=12)

# POI
pois = [
    ("松溪村", 0, 0, "village", 52, 46),
    ("南湾河口 · 插入点", 0, -600, "insert", 46, -48),
    ("老闸口", 4, -262, "gate", -46, -32),
    ("西坡林场", -330, -16, "oil", -36, -36),
    ("北岭中继站", 0, 470, "radio", 46, 22),
    ("41 号附楼", 430, 26, "lab", -26, 44),
    ("红树林渡口", -300, -300, "mangrove", -40, 40),
]
styles = {
    "village": ("#f6e9c6", "#2b2118", "s", 84),
    "insert": ("#79d2e8", "#0b2a3a", "v", 84),
    "gate": ("#e8b64a", "#2b2118", "D", 68),
    "oil": ("#d98a3a", "#2b2118", "o", 68),
    "radio": ("#9fd4f0", "#0b2a3a", "^", 80),
    "lab": ("#d35c5c", "#2b1212", "P", 86),
    "mangrove": ("#6fb98a", "#0b2a1a", "h", 68),
}
for label, px, pz, kind, dx, dz in pois:
    fc, ec, mk, sz = styles[kind]
    ax.scatter([px], [pz], s=sz, marker=mk, facecolor=fc, edgecolor=ec,
               linewidth=1.3, zorder=17)
    ax.annotate(label, (px, pz), xytext=(px + dx, pz + dz), fontsize=9.8,
                color="#141210", zorder=18, va="center",
                bbox=dict(boxstyle="round,pad=0.3", fc="#f7f2e4", ec="#6b5f48",
                          lw=0.75, alpha=0.95),
                arrowprops=dict(arrowstyle="-", color="#6b5f48", lw=0.7,
                                shrinkA=2, shrinkB=8))

ax.annotate("撤离水道 600 m", xy=(-8, -430), xytext=(-215, -500), fontsize=9.4,
            color="#dff2ff", zorder=19,
            arrowprops=dict(arrowstyle="-|>,head_width=0.35,head_length=0.8",
                            color="#dff2ff", lw=1.1, shrinkA=0, shrinkB=3))

# 剖面线
ax.plot([0, 0], [-905, 905], color="#1b1710", lw=0.9, ls=(0, (7, 3, 1.5, 3)), zorder=19)
ax.plot([-905, 905], [-20, -20], color="#1b1710", lw=0.9, ls=(0, (7, 3, 1.5, 3)), zorder=19)
ax.text(14, 912, "A", fontsize=10.5, color="#1b1710", zorder=20)
ax.text(14, -938, "A′", fontsize=10.5, color="#1b1710", zorder=20)
ax.text(-938, -14, "B", fontsize=10.5, color="#1b1710", zorder=20, ha="right", va="bottom")
ax.text(912, -14, "B′", fontsize=10.5, color="#1b1710", zorder=20, va="bottom")

ax.plot([-890, -590], [-912, -912], color="#141210", lw=3.2, solid_capstyle="butt", zorder=21)
for xx in (-890, -590):
    ax.plot([xx, xx], [-922, -902], color="#141210", lw=2.0, zorder=21)
ax.text(-740, -888, "300 m", ha="center", fontsize=9.2, color="#141210", zorder=21)

ax.annotate("", xy=(770, 840), xytext=(770, 700),
            arrowprops=dict(arrowstyle="-|>,head_width=0.5,head_length=1.2",
                            color="#141210", lw=2.4), zorder=21)
ax.text(770, 858, "N", ha="center", fontsize=13.5, color="#141210", zorder=21)

legend_items = [
    Line2D([0], [0], color="#2f2b1f", lw=1.6, label="计曲线（10 m）"),
    Line2D([0], [0], color="#4b4433", lw=0.8, label="首曲线（4 m）"),
    Line2D([0], [0], color="#8a6841", lw=1.7, ls=(0, (5.5, 2.4)), label="土路 / 林道"),
    Line2D([0], [0], color="#c2543c", lw=2.2, label="尸潮走廊（3 条）"),
    Line2D([0], [0], color="#1d5f7c", lw=5.0, label="河道 / 海面"),
    Line2D([0], [0], marker="s", color="none", markerfacecolor="#e6d9b0",
           markeredgecolor="#6b5f48", markersize=8, label="沙滩 / 红树林 / 断崖"),
]
ax.legend(handles=legend_items, loc="lower right", fontsize=8.6,
          frameon=True, facecolor="#f7f2e4", edgecolor="#6b5f48",
          framealpha=0.96, borderpad=0.85, labelspacing=0.62,
          bbox_to_anchor=(0.995, 0.012))

ax.set_xlim(-980, 980)
ax.set_ylim(-980, 980)
ax.set_aspect("equal")
ax.set_xticks([])
ax.set_yticks([])
for sp in ax.spines.values():
    sp.set_color("#6b5f48")
    sp.set_linewidth(1.1)

fig.text(0.04, 0.952, "拉阿斯岛 · 第一章行动地图", fontsize=22, color="#141210")
fig.text(0.04, 0.925,
         "LAAS ISLAND — OPERATION: AFTERMATH　|　1.76 km × 1.52 km　|　等高距 4 m / 计曲线 10 m　|　海平面 142 m",
         fontsize=8.9, color="#3b3527")
fig.text(0.96, 0.952, "v2 · 2026-12-04\n概念图 · 非最终 heightmap", fontsize=8.2,
         color="#3b3527", ha="right", va="top")

topo_path = os.path.join(OUT, "island_topo_20261204.png")
fig.savefig(topo_path, facecolor="#efe9d6")
plt.close(fig)
print("wrote", topo_path, "peak alt", round(float(ALT.max()), 1))

# --------------------------------------------------------- 地形剖面图 ------
def sample_line(x0, z0, x1, z1, n=900):
    xx = np.linspace(x0, x1, n)
    zz = np.linspace(z0, z1, n)
    jj = np.clip(((zz + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
    ii = np.clip(((xx + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
    return xx, zz, ALT[jj, ii], water[jj, ii]


fig4, (axS, axW) = plt.subplots(2, 1, figsize=(14.4, 9.8), dpi=200,
                                gridspec_kw=dict(hspace=0.42))
fig4.patch.set_facecolor("#f4efe0")

sections = [
    (axS, 0, -900, 0, 900, "A—A′　南北向：海口 → 松溪村 → 北岭 → 北断崖", "z (m)"),
    (axW, -900, -20, 900, -20, "B—B′　东西向：西沙滩 → 西坡林场 → 松溪村 → 41 号台地 → 东断崖", "x (m)"),
]
for axx, x0, z0, x1, z1, title, xlabel in sections:
    xx, zz, hh, ww = sample_line(x0, z0, x1, z1)
    d = np.linspace(0, np.hypot(x1 - x0, z1 - z0), len(xx))
    axx.fill_between(d, SEA - 26, np.minimum(hh, SEA), color="#8d7f63", lw=0)
    axx.fill_between(d, SEA, hh, where=hh > SEA, color="#8d7f63", lw=0)
    axx.fill_between(d, np.minimum(hh, SEA), SEA, where=ww, color="#2a6d86", lw=0)
    axx.plot(d, hh, color="#3b3222", lw=1.0)
    axx.axhline(SEA, color="#2a6d86", lw=0.9, ls=(0, (4, 3)))
    axx.set_ylim(SEA - 26, SEA + 80)
    axx.set_xlim(0, d[-1])
    axx.set_facecolor("#fbf7ec")
    axx.grid(axis="y", color="#c9bfa6", lw=0.5, alpha=0.7)
    axx.set_title(title, fontsize=11.6, color="#221d12", loc="left", pad=8)
    axx.set_ylabel("海拔 (m)", fontsize=9.2, color="#3b3527")
    axx.set_xlabel(xlabel, fontsize=9.2, color="#3b3527")
    axx.tick_params(labelsize=8.2, colors="#3b3527")
    for sp in axx.spines.values():
        sp.set_color("#a89b7e")
    axx.text(8, SEA + 3.4, "海平面 142 m", fontsize=7.8, color="#2a6d86")

axS, axW = sections[0][0], sections[1][0]
for axx, marks in [
    (axS, [(300, "南湾河口"), (638, "老闸口"), (900, "松溪村"), (1370, "北岭中继站"),
           (1620, "北断崖"), (1720, "北岸")]),
    (axW, [(80, "西沙滩"), (570, "西坡林场"), (900, "松溪村"), (1180, "溪谷"),
           (1330, "41 号台地"), (1640, "东断崖"), (1740, "东岸")]),
]:
    for dx_, label in marks:
        axx.axvline(dx_, color="#b6a888", lw=0.6, ls=(0, (2, 3)), zorder=1)
        axx.text(dx_, SEA + 72, label, fontsize=8.0, color="#3b3222",
                 rotation=90, ha="right", va="top", alpha=0.9)

fig4.text(0.045, 0.962, "拉阿斯岛 · 地形剖面", fontsize=21, color="#221d12")
fig4.text(0.045, 0.932,
          "纵向放大约 4×　·　剖面位置见等高线图 A—A′ / B—B′　·　用于判断断崖、溺谷与村庄台地的实际高差",
          fontsize=9.4, color="#5b5340")

profile_path = os.path.join(OUT, "island_profile_20261204.png")
fig4.savefig(profile_path, facecolor="#f4efe0")
plt.close(fig4)
print("wrote", profile_path)
