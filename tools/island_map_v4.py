"""拉阿斯岛（island 预设）v4 概念等高线图 + 地形剖面。

v4 口径：1800 m 半径 / 3.6 km x 3.2 km / 约 9.0 km²，7 个 POI，
第七个 POI 为东崖灯塔（41 号设施已整体删除）。
纯解析地形，不依赖引擎烘焙；用于方案讨论，不是最终 heightmap。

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

N = 1500
HALF = 2000.0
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

# 海岸线：椭圆 3.60 km x 3.20 km + 多频角向起伏
theta = np.arctan2(Z, X)
r_ell = np.sqrt((X / 1800.0) ** 2 + (Z / 1600.0) ** 2)
s = r_ell * (1.0
             + 0.040 * np.sin(3 * theta + 0.7)
             + 0.022 * np.sin(5 * theta - 1.1)
             + 0.014 * np.sin(7 * theta + 2.4)
             + 0.009 * np.sin(13 * theta - 0.4)
             + 0.006 * np.sin(21 * theta + 1.8))
inner = np.clip(1.0 - s, 0.0, 1.0)

# ------------------------------------------------------------- 陆地地势 -----
# 低平基底，主要起伏交给北岭与东侧台地，避免整岛像一座火山
h = 9.0 * inner ** 1.15

# 北岭：东西向窄脊（z≈720），北坡缓、南坡短
h += 42.0 * np.exp(-(((Z - 820) / 280.0) ** 2)) * (0.74 + 0.26 * np.cos((X - 40) / 640.0))
h += 20.0 * np.exp(-(((Z - 1150) / 600.0) ** 2)) * (0.85 + 0.15 * np.cos(X / 520.0))
h += 10.0 * np.exp(-(((X - 640) / 480.0) ** 2 + ((Z - 700) / 320.0) ** 2))
h += 9.0 * np.exp(-(((X + 720) / 540.0) ** 2 + ((Z - 560) / 480.0) ** 2))
# 西坡缓丘（林场）
h += 11.0 * np.exp(-(((X + 730) / 480.0) ** 2 + ((Z - 60) / 640.0) ** 2))
# 东侧喀斯特台地（灯塔所在）
h += 18.0 * np.exp(-(((X - 880) / 360.0) ** 2 + ((Z - 20) / 430.0) ** 2))
# 灯塔所在的小岬角：崖顶再抬 28 m，东侧紧接陡坎
h += 28.0 * np.exp(-(((X - 960) / 130.0) ** 2 + ((Z - 30) / 140.0) ** 2))
# 南部低地：村庄、稻田与河口湿地
h -= 6.0 * np.exp(-((X / 820.0) ** 2 + ((Z + 300) / 420.0) ** 2))

# 脊状噪声：山脊而不是馒头
rid = np.clip(1.0 - np.abs(fbm(N, np.random.default_rng(5), octaves=5, cells0=7)) / 2.1, 0.0, 1.0)
h += 7.0 * (rid ** 1.6) * (0.35 + 0.65 * inner) * np.exp(-((Z - 700) / 420.0) ** 2)
h += 2.6 * fbm(N, rng, cells0=9)
# 喀斯特塔（东侧）
karst = fbm(N, np.random.default_rng(77), octaves=4, cells0=18)
h += 7.0 * karst * np.exp(-(((X - 880) / 380.0) ** 2 + ((Z - 20) / 460.0) ** 2))

# 岸线剖面：北/东断崖，南/西沙滩
cliffness = np.clip(np.cos(theta - np.deg2rad(32)), 0, 1) ** 0.75
band = 0.062 - 0.046 * cliffness
dome = smoothstep(1.0 + band, 1.0 - band * 0.30, s)
relief = h * dome - 19.0 * (1.0 - dome)
relief += 24.0 * cliffness * smoothstep(0.995, 0.935, s) * smoothstep(1.02, 0.99, s)

# 东崖：台地东缘的陡坎（灯塔站在崖肩，向东 120 m 内掉 40 m）
esc = smoothstep(1015, 1125, X) * np.exp(-((Z - 40) / 760.0) ** 2)
relief = relief * (1.0 - 0.62 * esc)

# ---------------------------------------------------------------- 河道 ------
# 河道：从村坞一路蜿蜒到南岸，出海口扩成溺谷；控制点加密保证连续
river_pts = np.array([
    [0, -20], [-20, -90], [40, -160], [70, -240], [28, -285],
    [-30, -335], [-72, -405], [-40, -472], [30, -532], [62, -600],
    [30, -680], [-40, -762], [-82, -852], [-40, -952], [40, -1052],
    [72, -1162], [40, -1272], [0, -1382], [0, -1500],
], dtype=float)
# Catmull-Rom 加密控制点，避免折线感
def catmull_rom(pts, samples=4):
    p = np.vstack([pts[0], pts, pts[-1]])
    out = []
    for i in range(1, len(p) - 2):
        p0, p1, p2, p3 = p[i - 1], p[i], p[i + 1], p[i + 2]
        for k in range(samples):
            t = k / float(samples)
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t
                              + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(pts[-1])
    return np.array(out, dtype=float)


river_pts = catmull_rom(river_pts, 4)
rd, rt = poly_dist(X, Z, river_pts)


def bez(p0, p1, p2, n=30):
    t = np.linspace(0, 1, n)[:, None]
    return (1 - t) ** 2 * p0 + 2 * (1 - t) * t * p1 + t ** 2 * p2


# 河床：村坞 +2.2 → 闸口 +0.8 → 中游 −2.5 → 溺谷 −6 → 口外 −11
bed = (2.2
       - 1.4 * smoothstep(0.05, 0.18, rt)
       - 1.9 * smoothstep(0.18, 0.38, rt)
       - 3.4 * smoothstep(0.38, 0.62, rt)
       - 3.5 * smoothstep(0.62, 0.82, rt)
       - 4.8 * smoothstep(0.82, 1.00, rt))
# 河宽：上游 12 m → 闸口 18 m → 中游 26 m → 溺谷 90 m → 口门 300 m
half_w = (6.0
          + 3.0 * smoothstep(0.05, 0.20, rt)
          + 4.0 * smoothstep(0.20, 0.40, rt)
          + 7.0 * smoothstep(0.40, 0.60, rt)
          + 14.0 * smoothstep(0.60, 0.80, rt)
          + 22.0 * smoothstep(0.80, 1.00, rt))
# 河谷：先沿河压低 3.2 m（宽约 500 m），再切河槽，避免"运河贴在坡上"
relief = relief - 3.2 * np.exp(-(rd / 260.0) ** 2)
carve = smoothstep(half_w * 1.8 + 30.0, half_w * 0.6, rd)
relief = relief * (1.0 - carve) + bed * carve

# 西南潮汐汊：把红树林从海岸一直拉进岛内，渡口在汊头
# 西南潮汐汊：从西南海岸一路通到主河溺谷，与主河连通；渡口处有浅滩可涉水
creek_pts = np.array([[-1780, -1120], [-1500, -980], [-1250, -880], [-1000, -800],
                      [-820, -720], [-680, -660], [-560, -630], [-420, -640],
                      [-260, -650], [-120, -640], [20, -625], [62, -616]], dtype=float)
cd, ct = poly_dist(X, Z, creek_pts)
creek_w = 22.0 + 10.0 * smoothstep(0.05, 0.35, ct) - 6.0 * smoothstep(0.75, 1.0, ct)
creek_carve = smoothstep(creek_w + 24.0, creek_w * 0.5, cd)
# 汊底浅（−1.0 m 左右），渡口段（ct≈0.55）抬到 −0.25 m 形成可涉水的浅滩
creek_bed = -1.1 - 0.5 * np.sin(np.pi * ct) + 0.9 * np.exp(-((ct - 0.55) / 0.05) ** 2)
relief = relief * (1.0 - creek_carve) + creek_bed * creek_carve

# 支流/干谷：曲线汇入主河，只切谷不积水
tribs = [
    bez(np.array([-8.0, -205.0]), np.array([-260.0, -300.0]), np.array([-620.0, -260.0])),
    bez(np.array([6.0, -385.0]), np.array([260.0, -300.0]), np.array([640.0, -240.0])),
    bez(np.array([-8.0, -140.0]), np.array([-160.0, 10.0]), np.array([-360.0, 190.0])),
    bez(np.array([8.0, -512.0]), np.array([260.0, -470.0]), np.array([560.0, -600.0])),
]
for i, tp in enumerate(tribs):
    td, tt = poly_dist(X, Z, tp)
    tw = 3.0 + 2.5 * (i % 2)
    tcarve = smoothstep(tw * 7.0 + 40.0, tw * 0.5, td)
    floor = np.maximum(relief - 6.5 - 2.0 * (i % 2), 0.6)
    relief = relief * (1.0 - tcarve) + floor * tcarve

# 内陆不积水：除主河与潮汐汊外，低于 0.4 m 抬回 0.4 m
inland_hole = (s < 0.94) & (relief < 0.4) & (rd > half_w) & (cd > creek_w)
relief = np.where(inland_hole, 0.4, relief)

ALT = SEA + relief
land_h = np.maximum(relief, 0.0)
ocean = relief < 0.0
river = ((rd < half_w) & (rt < 1.0)) | (cd < creek_w)
water = ocean | river
print("nan:", int(np.isnan(relief).sum()),
      "inner water cells:", int(((relief < 0) & (s < 0.92)).sum()))

# ------------------------------------------------------------- 海岸类型 -----
shore = (s > 0.972) & (s < 1.004) & (relief >= 0.0)
cliff_shore = shore & (cliffness > 0.45)
sand_shore = shore & (cliffness <= 0.45) & ~((theta > np.deg2rad(196)) & (theta < np.deg2rad(258)))
mangrove_shore = shore & (theta > np.deg2rad(196)) & (theta < np.deg2rad(258))
# 潮汐汊两岸也算红树林
mangrove_shore = mangrove_shore | ((cd > creek_w * 0.9) & (cd < creek_w + 34.0) & (relief > -1.2))

# ------------------------------------------------------------------ 绘图 ----
fig = plt.figure(figsize=(13.2, 13.0), dpi=200)
ax = fig.add_axes([0.03, 0.04, 0.94, 0.875])

ax.add_patch(Rectangle((-HALF, -HALF), 2 * HALF, 2 * HALF,
                       facecolor="#0d2c44", edgecolor="none", zorder=0))
depth = np.where(ocean, relief, 0.0)
ax.contourf(X, Z, depth, levels=[-22, -13, -7, -2.5, 0],
            colors=["#0a2337", "#0d314a", "#124660", "#195c76"], zorder=1)

levels = [0, 1.2, 2.6, 4.5, 7, 10, 14, 19, 25, 32, 40, 48, 56, 64, 74, 84]
tints = ["#ded3ac", "#d6d3a6", "#c9d09a", "#b6c88e", "#a0bd82", "#8db078",
         "#7da26f", "#709467", "#758556", "#8a7e52", "#9c8a5e", "#ad9469",
         "#b9a07b", "#c2ab8a", "#c9b294"]
ax.contourf(X, Z, np.where(water, np.nan, land_h), levels=levels, colors=tints,
            extend="max", zorder=2)

ax.contourf(X, Z, np.where(cliff_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#84806f"], zorder=3)
ax.contourf(X, Z, np.where(sand_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#e6d9b0"], zorder=3)
ax.contourf(X, Z, np.where(mangrove_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#546b45"], zorder=3, alpha=0.9)

dmask = np.where(ocean, -relief, np.nan)
ax.contour(X, Z, dmask, levels=[4, 8, 12, 16], colors="#3f7f96",
           linewidths=0.35, alpha=0.55, zorder=4)

c_minor = ax.contour(X, Z, np.where(water, np.nan, land_h), levels=np.arange(2, 86, 4),
                     colors="#4b4433", linewidths=0.22, alpha=0.45, zorder=4)
c_major = ax.contour(X, Z, np.where(water, np.nan, land_h), levels=np.arange(10, 86, 10),
                     colors="#2f2b1f", linewidths=0.65, alpha=0.9, zorder=5)
ax.clabel(c_major, fmt=lambda v: f"{int(v + SEA)}", fontsize=5.0,
          inline=True, inline_spacing=2, colors="#1b180f")

ax.contourf(X, Z, np.where(water, 0, np.nan), levels=[-0.5, 0.5],
            colors="#1d5f7c", zorder=6)
ax.contour(X, Z, np.where(water, 0, np.nan), levels=[0.5], colors="#93d4e4",
           linewidths=1.3, zorder=7)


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
compound(0, -34, 6, 3, 0, "#8d7248")
compound(0, 1040, 14, 10, 0, "#b9b6ab", "#4a3c34")
compound(-740, -16, 16, 9, 6, "#9c855f", "#4a3c34")
compound(960, 30, 6, 6, 0, "#c9c4b4", "#4a3c34")
compound(946, 12, 8, 5, 0, "#b3ab98", "#4a3c34")

# 道路：四条放射主路 + 一条村—河口捷径
roads = [
    [(0, -6), (-140, -60), (-340, -90), (-560, -50), (-740, -16)],
    [(4, 16), (40, 220), (10, 460), (-16, 760), (-4, 940), (0, 1030)],
    [(24, 4), (230, 70), (470, 40), (700, 90), (880, 44), (948, 30)],
    [(0, -40), (-60, -160), (-120, -320), (-200, -470), (-300, -580)],
]
for pts in roads:
    p = np.array(pts, dtype=float)
    ax.plot(p[:, 0], p[:, 1], color="#8a6841", lw=1.8, ls=(0, (5.5, 2.4)),
            alpha=1.0, zorder=11, solid_capstyle="round")
    ax.plot(p[:, 0], p[:, 1], color="#e8dcc0", lw=0.5, ls=(0, (1.2, 1.2)),
            alpha=0.9, zorder=12)
ax.plot([0, -4, 4, 0], [-40, -180, -420, -590], color="#8a6841",
        lw=1.1, ls=(0, (3, 3)), zorder=11, alpha=0.85)

# 尸潮走廊（5 条：3 主 + 2 外环）
for a, b, rad in [((240, 1520), (40, 320), 0.14),
                  ((-1560, -760), (-190, -215), -0.12),
                  ((0, -1520), (0, -640), 0.0),
                  ((1520, 420), (900, 120), 0.10),
                  ((-900, 1460), (-300, 700), -0.10)]:
    ax.annotate("", xy=b, xytext=a,
                arrowprops=dict(arrowstyle="-|>,head_width=0.5,head_length=1.0",
                                color="#c2543c", lw=2.0, alpha=0.85,
                                shrinkA=0, shrinkB=0,
                                connectionstyle=f"arc3,rad={rad}"), zorder=12)

pois = [
    ("松溪村", 0, 0, "village", 52, 62),
    ("南湾河口 · 插入点", 0, -600, "insert", 60, -60),
    ("老闸口", 4, -262, "gate", -46, -44),
    ("西坡林场", -740, -16, "oil", -40, -52),
    ("北岭中继站", 0, 1040, "radio", 58, 34),
    ("东崖灯塔", 960, 30, "lighthouse", -30, 70),
    ("红树林渡口", -560, -630, "mangrove", -30, 62),
]
styles = {
    "village": ("#f6e9c6", "#2b2118", "s", 90),
    "insert": ("#79d2e8", "#0b2a3a", "v", 90),
    "gate": ("#e8b64a", "#2b2118", "D", 72),
    "oil": ("#d98a3a", "#2b2118", "o", 72),
    "radio": ("#9fd4f0", "#0b2a3a", "^", 86),
    "lighthouse": ("#ffe9a8", "#4a3c10", "*", 190),
    "mangrove": ("#6fb98a", "#0b2a1a", "h", 72),
}
for label, px, pz, kind, dx, dz in pois:
    fc, ec, mk, sz = styles[kind]
    ax.scatter([px], [pz], s=sz, marker=mk, facecolor=fc, edgecolor=ec,
               linewidth=1.2, zorder=17)
    ax.annotate(label, (px, pz), xytext=(px + dx, pz + dz), fontsize=10.0,
                color="#141210", zorder=18, va="center", ha="left" if dx >= 0 else "right",
                bbox=dict(boxstyle="round,pad=0.3", fc="#f7f2e4", ec="#6b5f48",
                          lw=0.75, alpha=0.95),
                arrowprops=dict(arrowstyle="-", color="#6b5f48", lw=0.7,
                                shrinkA=2, shrinkB=8))

ax.annotate("撤离水道 1.3 km", xy=(-10, -470), xytext=(-900, -470), fontsize=9.6,
            color="#dff2ff", zorder=19,
            arrowprops=dict(arrowstyle="-|>,head_width=0.35,head_length=0.8",
                            color="#dff2ff", lw=1.1, shrinkA=0, shrinkB=3))

# 剖面线
ax.plot([0, 0], [-1600, 1600], color="#1b1710", lw=0.9, ls=(0, (7, 3, 1.5, 3)), zorder=19)
ax.plot([-1600, 1600], [-20, -20], color="#1b1710", lw=0.9, ls=(0, (7, 3, 1.5, 3)), zorder=19)
ax.text(16, 1612, "A", fontsize=10.5, color="#1b1710", zorder=20)
ax.text(16, -1642, "A′", fontsize=10.5, color="#1b1710", zorder=20)
ax.text(-1612, -14, "B", fontsize=10.5, color="#1b1710", zorder=20, ha="right", va="bottom")
ax.text(1612, -14, "B′", fontsize=10.5, color="#1b1710", zorder=20, va="bottom")

ax.plot([-1500, -1000], [-1700, -1700], color="#141210", lw=3.2, solid_capstyle="butt", zorder=21)
for xx in (-1500, -1000):
    ax.plot([xx, xx], [-1712, -1688], color="#141210", lw=2.0, zorder=21)
ax.text(-1250, -1672, "500 m", ha="center", fontsize=9.2, color="#141210", zorder=21)

ax.annotate("", xy=(1700, 1750), xytext=(1700, 1600),
            arrowprops=dict(arrowstyle="-|>,head_width=0.5,head_length=1.2",
                            color="#141210", lw=2.4), zorder=21)
ax.text(1700, 1772, "N", ha="center", fontsize=13.5, color="#141210", zorder=21)

legend_items = [
    Line2D([0], [0], color="#2f2b1f", lw=1.6, label="计曲线（10 m）"),
    Line2D([0], [0], color="#4b4433", lw=0.8, label="首曲线（4 m）"),
    Line2D([0], [0], color="#8a6841", lw=1.7, ls=(0, (5.5, 2.4)), label="主路 / 林道"),
    Line2D([0], [0], color="#c2543c", lw=2.2, label="尸潮走廊（5 条）"),
    Line2D([0], [0], color="#1d5f7c", lw=5.0, label="河道 / 海面"),
    Line2D([0], [0], marker="*", color="none", markerfacecolor="#ffe9a8",
           markeredgecolor="#4a3c10", markersize=13, label="东崖灯塔（结尾钩子）"),
    Line2D([0], [0], marker="s", color="none", markerfacecolor="#e6d9b0",
           markeredgecolor="#6b5f48", markersize=8, label="沙滩 / 红树林 / 断崖"),
]
leg = ax.legend(handles=legend_items, loc="lower right", fontsize=8.6,
                frameon=True, facecolor="#f7f2e4", edgecolor="#6b5f48",
                framealpha=0.96, borderpad=0.8, labelspacing=0.55,
                borderaxespad=0.8)
leg.set_zorder(30)

ax.set_xlim(-1980, 1980)
ax.set_ylim(-1980, 1980)
ax.set_aspect("equal")
ax.set_xticks([])
ax.set_yticks([])
for sp in ax.spines.values():
    sp.set_color("#6b5f48")
    sp.set_linewidth(1.1)

fig.text(0.03, 0.958, "亡者之夜：退潮 · 拉阿斯岛行动地图", fontsize=21, color="#141210")
fig.text(0.03, 0.930,
         "LAAS ISLAND — 3.60 km × 3.20 km / 约 9.0 km²　|　等高距 4 m / 计曲线 10 m　|　海平面 142 m　|　7 POI",
         fontsize=8.8, color="#3b3527")
fig.text(0.97, 0.958, "v4 · 2026-12-05\n概念图 · 非最终 heightmap", fontsize=8.2,
         color="#3b3527", ha="right", va="top")

topo_path = os.path.join(OUT, "island_topo_20261205.png")
fig.savefig(topo_path, facecolor="#efe9d6")
plt.close(fig)
print("wrote", topo_path, "peak alt", round(float(ALT.max()), 1))


# --------------------------------------------------------- 地形剖面图 ------
def sample_line(x0, z0, x1, z1, n=1100):
    xx = np.linspace(x0, x1, n)
    zz = np.linspace(z0, z1, n)
    jj = np.clip(((zz + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
    ii = np.clip(((xx + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
    return xx, zz, ALT[jj, ii], water[jj, ii]


fig4, (axS, axW) = plt.subplots(2, 1, figsize=(14.6, 9.8), dpi=200,
                                gridspec_kw=dict(hspace=0.42))
fig4.patch.set_facecolor("#f4efe0")

sections = [
    (axS, 0, -1600, 0, 1600, "A—A′　南北向：南湾海口 → 老闸口 → 松溪村 → 北岭 → 北断崖", "z (m)"),
    (axW, -1600, -20, 1600, -20, "B—B′　东西向：西沙滩 → 西坡林场 → 松溪村 → 东崖灯塔 → 东断崖", "x (m)"),
]
for axx, x0, z0, x1, z1, title, xlabel in sections:
    xx, zz, hh, ww = sample_line(x0, z0, x1, z1)
    d = np.linspace(0, np.hypot(x1 - x0, z1 - z0), len(xx))
    axx.fill_between(d, SEA - 26, np.minimum(hh, SEA), color="#8d7f63", lw=0)
    axx.fill_between(d, SEA, hh, where=hh > SEA, color="#8d7f63", lw=0)
    axx.fill_between(d, np.minimum(hh, SEA), SEA, where=ww, color="#2a6d86", lw=0)
    axx.plot(d, hh, color="#3b3222", lw=0.9)
    axx.axhline(SEA, color="#2a6d86", lw=0.9, ls=(0, (4, 3)))
    axx.set_ylim(SEA - 26, SEA + 100)
    axx.set_xlim(0, d[-1])
    axx.set_facecolor("#fbf7ec")
    axx.grid(axis="y", color="#c9bfa6", lw=0.5, alpha=0.7)
    axx.set_title(title, fontsize=11.6, color="#221d12", loc="left", pad=8)
    axx.set_ylabel("海拔 (m)", fontsize=9.2, color="#3b3527")
    axx.set_xlabel(xlabel, fontsize=9.2, color="#3b3527")
    axx.tick_params(labelsize=8.2, colors="#3b3527")
    for sp in axx.spines.values():
        sp.set_color("#a89b7e")
    axx.text(10, SEA + 3.4, "海平面 142 m", fontsize=7.8, color="#2a6d86")

axS, axW = sections[0][0], sections[1][0]
for axx, marks in [
    (axS, [(1000, "南湾河口"), (1338, "老闸口"), (1600, "松溪村"),
           (2640, "北岭中继站"), (3200, "北断崖")]),
    (axW, [(0, "西沙滩"), (840, "西坡林场"), (1600, "松溪村"),
           (2560, "东崖灯塔"), (3200, "东断崖")]),
]:
    for dx_, label in marks:
        axx.axvline(dx_, color="#b6a888", lw=0.6, ls=(0, (2, 3)), zorder=1)
        axx.text(dx_, SEA + 94, label, fontsize=8.0, color="#3b3222",
                 rotation=90, ha="right", va="top", alpha=0.9)

fig4.text(0.04, 0.962, "拉阿斯岛 · 地形剖面（v4 · 3.6 × 3.2 km）", fontsize=20, color="#221d12")
fig4.text(0.04, 0.932,
          "纵向放大约 4×　·　剖面位置见等高线图 A—A′ / B—B′　·　用于判断断崖、溺谷与村庄台地的实际高差",
          fontsize=9.4, color="#5b5340")

profile_path = os.path.join(OUT, "island_profile_20261205.png")
fig4.savefig(profile_path, facecolor="#f4efe0")
plt.close(fig4)
print("wrote", profile_path)
