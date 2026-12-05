"""拉阿斯岛（island 预设）v4 概念等高线图 + 地形剖面。

v5 口径：1800 m 半径 / 3.6 km x 3.2 km / 约 9.0 km²，7 个 POI，
第七个 POI 为东崖灯塔（41 号设施已整体删除）。
v5 新增：北岭南麓的镜湖（0.20 km²，海拔 164 m），南岸溢流成溪，
沿村西侧南下汇入主河——主河由此有了真正的源头。
纯解析地形，不依赖引擎烘焙；用于方案讨论，不是最终 heightmap。

坐标：x = 东（m），z = 北（m），村中心 = (0, 0)，海平面 = 142 m。
"""

import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import Rectangle, Patch
from matplotlib.lines import Line2D
import matplotlib.patheffects as pe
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

# 三条向南伸出的支脊：把"同心圆等高线"打散成山脊与山谷，
# 也是镜湖东西两侧的谷壁（湖在两条支脊之间的谷地里）
for (gx0, gz0, gx1, gz1, gamp, gwid) in [
        (-430, 830, -520, 110, 14, 115),
        (520, 810, 450, 240, 12, 105),
        (300, 900, 380, 1250, 10, 130)]:
    gvx, gvz = gx1 - gx0, gz1 - gz0
    gt = np.clip(((X - gx0) * gvx + (Z - gz0) * gvz) / (gvx * gvx + gvz * gvz), 0, 1)
    gd = np.hypot(X - (gx0 + gvx * gt), Z - (gz0 + gvz * gt))
    relief += gamp * np.exp(-(gd / gwid) ** 2) * (0.35 + 0.65 * np.sin(np.pi * gt) ** 0.6)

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

# ------------------------------------------------------------- 镜湖 --------
# 北岭南麓的冰蚀湖：海拔 162 m、面积约 0.17 km²、最深 5 m。
# 双湖盆（西深东浅）连成一个葫芦形，西盆有一小岛；南岸溢流成溪，
# 沿村西侧南下，在村坞南汇入主河——主河由此有了真正的源头。
LAKE_CX, LAKE_CZ = -20.0, 640.0
LAKE_SURF = 162.0
# 先把整片谷地压低 10 m，湖才不会像"山顶上凿出来的坑"
relief -= 10.0 * np.exp(-(((X - LAKE_CX) / 560.0) ** 2
                         + ((Z - LAKE_CZ) / 430.0) ** 2))
# 南向开口：湖盆南侧连着村北低地，溢流谷是敞开的，不是一圈环山
relief -= 9.0 * np.exp(-(((X - LAKE_CX) / 430.0) ** 2
                         + ((Z - 300.0) / 360.0) ** 2))


def lake_ell(cx, cz, a, b, deg):
    th = np.deg2rad(deg)
    lx = (X - cx) * np.cos(th) + (Z - cz) * np.sin(th)
    lz = -(X - cx) * np.sin(th) + (Z - cz) * np.cos(th)
    return np.sqrt((lx / a) ** 2 + (lz / b) ** 2), np.arctan2(lz / b, lx / a)


sh1, th1 = lake_ell(-120, 665, 205, 150, 18)
sh2, th2 = lake_ell(75, 615, 175, 130, -9)
lsho = np.minimum(sh1, sh2)
lth = np.where(sh1 < sh2, th1, th2)
lsho = lsho * (1.0
               + 0.045 * np.sin(3 * lth + 0.4)
               + 0.028 * np.sin(5 * lth - 1.3)
               + 0.018 * np.sin(9 * lth + 2.2)
               + 0.028 * fbm(N, np.random.default_rng(31), octaves=3, cells0=6))
# 湖盆：湖心最深处 −5 m，向岸抬到水面，岸线外缓坡入林
lake_floor = (LAKE_SURF - SEA) - 5.0 + 5.2 * np.clip(lsho, 0, 1.3) ** 2.2
lcarve = smoothstep(1.90, 0.85, lsho)
relief = relief * (1.0 - lcarve) + lake_floor * lcarve
# 西盆小岛（松林覆盖，走到不了，只用来破掉"标准椭圆"的观感）
relief += 8.5 * np.exp(-((X + 168) / 32.0) ** 2 - ((Z - 638) / 26.0) ** 2)

# 溢流溪：湖面 162 → 村坞 147，落差 15 m；宽 3–5 m，两侧切 130 m 宽的溢流谷
stream_pts = np.array([[30, 500], [-10, 410], [-58, 344], [-72, 272], [-66, 202],
                       [-58, 132], [-52, 66], [-52, 10], [-46, -18], [-36, -40], [-26, -58], [-20, -76]],
                      dtype=float)
stream_pts = catmull_rom(stream_pts, 6)
sd, st = poly_dist(X, Z, stream_pts)
s_surf = (LAKE_SURF - SEA) - 17.5 * st
s_bed = s_surf - 1.3
s_w = 4.5 + 3.5 * st
s_carve = smoothstep(s_w * 2.4 + 26.0, s_w * 0.7, sd)
relief = relief * (1.0 - s_carve) + s_bed * s_carve
# 溢流谷放宽到 130 m，让湖看起来是"顺谷流出"，不是"从坑里溢出来"
relief -= 6.0 * np.exp(-(sd / 130.0) ** 2)

# 磨坊塘：村西的小水塘，溪流在此被石堰顶了一下（−3 m 小跌水）
pond_r = np.sqrt(((X + 56) / 26.0) ** 2 + ((Z - 130) / 18.0) ** 2)
pond_r = pond_r * (1.0 + 0.06 * np.sin(5 * np.arctan2(Z - 130, X + 56)))
pond_carve = smoothstep(1.5, 0.9, pond_r)
relief = relief * (1.0 - pond_carve) + 9.5 * pond_carve

# 入湖溪：镜湖是"过水湖"——北岭三条溪注入，南岸再溢流出去
def carve_creek(base, pts, w0, w1, bank=90.0, depth=10.0, ext=90.0):
    """切一条可信的溪：先按河宽生成蛇曲，再沿地面下切出 V 形谷。

    - 蛇曲波长约等于 12 倍河宽，振幅随河宽增大；
    - 水面永远低于两岸，且向下游只降不升；
    - 河口处不切穿到海平面以下，避免挖出内陆坑。
    """
    pth = catmull_rom(np.array(pts, dtype=float), 40)
    seg = np.hypot(np.diff(pth[:, 0]), np.diff(pth[:, 1]))
    arc = np.concatenate([[0.0], np.cumsum(seg)])
    t0 = arc / arc[-1]
    wwi = w0 + (w1 - w0) * t0
    lam = 26.0 * float(np.mean(wwi))
    amp = 2.0 * wwi
    nrm = np.stack([np.gradient(pth[:, 1]), -np.gradient(pth[:, 0])], axis=1)
    nlen = np.hypot(nrm[:, 0], nrm[:, 1])
    nlen[nlen < 1e-6] = 1.0
    nrm = nrm / nlen[:, None]
    env = np.sin(np.pi * t0) ** 0.6
    pth = pth + nrm * (amp * np.sin(2.0 * np.pi * arc / lam) * env)[:, None]

    # 河口再往水里送 90 m，保证溪口和湖面/主河真的接上，不留断头
    tv = pth[-1] - pth[-4] if len(pth) > 4 else pth[-1] - pth[0]
    tv = tv / max(float(np.hypot(*tv)), 1e-6)
    for _e in (ext / 3.0, ext * 2.0 / 3.0, ext):
        pth = np.vstack([pth, pth[-1] + tv * _e])

    di = np.clip(((pth[:, 0] + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
    dj = np.clip(((pth[:, 1] + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
    g = base[dj, di].astype(float)
    pad = np.pad(g, 4, mode="edge")
    g = np.convolve(pad, np.ones(9) / 9.0, mode="same")[4:-4]
    s = np.maximum(g - depth, max(float(g[-1]) - 0.4, 3.0))
    for i in range(len(s) - 2, -1, -1):
        s[i] = max(s[i], s[i + 1])

    seg = np.hypot(np.diff(pth[:, 0]), np.diff(pth[:, 1]))
    tn = np.concatenate([[0.0], np.cumsum(seg)])
    tn = tn / tn[-1]
    dd, tt = poly_dist(X, Z, pth)
    ww = w0 + (w1 - w0) * tt
    ss = np.interp(tt, tn, s)
    cv = smoothstep(ww * 8.0 + 150.0, ww * 0.6, dd)
    out = base * (1.0 - cv) + (ss - 0.5) * cv
    out = out - 3.0 * np.exp(-(dd / bank) ** 2)
    return out, (dd < ww * 1.0)


inflow_mask = np.zeros_like(relief, dtype=bool)
# 主入湖溪（有水）：自北岭下来，走两个小弯，最后没入湖面
relief, m = carve_creek(relief,
                        [[-152, 1150], [-124, 1072], [-142, 972], [-110, 868],
                         [-132, 784], [-104, 736], [-64, 704]],
                        3.0, 6.0, bank=46.0, depth=7.0)
inflow_mask |= m
# 另两条沟：雨季才有水，图上按干谷画，只切谷不上水
for pts in ([[-380, 980], [-318, 900], [-262, 822], [-206, 752], [-168, 706]],
            [[186, 906], [156, 846], [116, 786], [66, 742], [44, 706]]):
    relief, _ = carve_creek(relief, pts, 2.4, 3.6, bank=60.0, depth=8.0)
# 支流网：两侧山地各自下来一条溪，斜着汇入主河；越往下游越宽，绝不半路分叉
streams = [
    # 汇入镜湖的四条（北岭溪之外）：从湖盆四周山坡切下来，河口再往湖里送 120 m
    ([[-420, 1010], [-360, 930], [-310, 862], [-282, 792], [-252, 706]], 2.2, 4.4, 120.0),
    ([[250, 930], [200, 858], [158, 802], [126, 758], [110, 716]], 2.0, 4.0, 120.0),
    ([[-560, 700], [-480, 690], [-400, 676], [-344, 664], [-292, 654]], 2.0, 3.8, 120.0),
    ([[330, 560], [282, 570], [238, 582], [204, 598], [180, 620]], 1.8, 3.4, 120.0),
    # 汇入主河的两条：从两侧坡脚起，河口只送到主河中线，不许穿到对岸
    ([[-430, 6], [-360, -18], [-286, -44], [-206, -68], [-120, -88], [-14, -100]], 2.2, 4.6, 18.0),
    ([[360, -40], [300, -96], [230, -150], [150, -190], [61, -215]], 2.0, 4.4, 18.0),
]
river_net = np.zeros_like(relief, dtype=bool)
for pts, w0, w1, ext in streams:
    relief, m = carve_creek(relief, pts, w0, w1, bank=92.0, depth=11.0, ext=ext)
    river_net |= m

# 内陆不积水：除主河与潮汐汊外，低于 0.4 m 抬回 0.4 m
inland_hole = (s < 0.94) & (relief < 0.4) & (rd > half_w) & (cd > creek_w)
relief = np.where(inland_hole, 0.4, relief)

ALT = SEA + relief
land_h = np.maximum(relief, 0.0)
ocean = relief < 0.0
river = ((rd < half_w) & (rt < 1.0)) | (cd < creek_w)
lake = lsho < 1.0
pond_w = pond_r < 1.0
stream_w = sd < s_w * 0.9
water = ocean | river | lake | pond_w | stream_w | inflow_mask | river_net
print("nan:", int(np.isnan(relief).sum()),
      "inner water cells:", int(((relief < 0) & (s < 0.92)).sum()))

# ------------------------------------------------------------- 海岸类型 -----
shore = (s > 0.972) & (s < 1.004) & (relief >= 0.0)
cliff_shore = shore & (cliffness > 0.45)
sand_shore = shore & (cliffness <= 0.45) & ~((theta > np.deg2rad(196)) & (theta < np.deg2rad(258)))
mangrove_shore = shore & (theta > np.deg2rad(196)) & (theta < np.deg2rad(258))
# 潮汐汊两岸也算红树林
mangrove_shore = mangrove_shore | ((cd > creek_w * 0.9) & (cd < creek_w + 34.0) & (relief > -1.2))
# 镜湖南岸与东岸的芦苇荡
marsh = (lsho > 0.97) & (lsho < 1.24) & (relief > 0.2) & (relief < 24.5)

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

# 晕渲：西北光，只压暗背光坡，不动颜色体系
_gy, _gx = np.gradient(relief, 2 * HALF / (N - 1))
_slope = np.pi / 2.0 - np.arctan(np.hypot(_gx, _gy))
_aspect = np.arctan2(-_gx, _gy)
_az, _alt = np.deg2rad(315.0), np.deg2rad(42.0)
_shade = (np.sin(_alt) * np.sin(_slope)
          + np.cos(_alt) * np.cos(_slope) * np.cos(_az - _aspect))
_shade = np.where(water | ocean, np.nan, _shade)
ax.imshow(_shade, extent=(-HALF, HALF, -HALF, HALF), origin="lower",
          cmap="gray", vmin=-0.55, vmax=1.15, alpha=0.26, zorder=2.4,
          interpolation="bilinear")

ax.contourf(X, Z, np.where(cliff_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#84806f"], zorder=3)
ax.contourf(X, Z, np.where(sand_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#e6d9b0"], zorder=3)
ax.contourf(X, Z, np.where(mangrove_shore, 1, np.nan), levels=[0.5, 1.5],
            colors=["#546b45"], zorder=3, alpha=0.9)
ax.contourf(X, Z, np.where(marsh, 1, np.nan), levels=[0.5, 1.5],
            colors=["#6f8a5b"], zorder=3, alpha=0.65)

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
    [(4, 16), (50, 220), (150, 360), (255, 470), (330, 570), (330, 690),
     (250, 790), (90, 865), (0, 935), (0, 1030)],
    [(24, 4), (230, 70), (470, 40), (700, 90), (880, 44), (948, 30)],
    [(0, -40), (-60, -160), (-120, -320), (-200, -470), (-300, -580)],
]
# 环湖西岸林道：比东岸公路长 400 m，但全程在林下，是夜里的安全线
trail = [(0, 110), (-140, 290), (-270, 430), (-352, 545), (-360, 665),
         (-300, 765), (-170, 835), (-30, 880), (0, 935)]
tp_ = np.array(trail, dtype=float)
ax.plot(tp_[:, 0], tp_[:, 1], color="#8a6841", lw=1.2, ls=(0, (3.5, 2.2)),
        alpha=0.9, zorder=10, solid_capstyle="round")
for pts in roads:
    p = np.array(pts, dtype=float)
    ax.plot(p[:, 0], p[:, 1], color="#8a6841", lw=1.8, ls=(0, (5.5, 2.4)),
            alpha=1.0, zorder=11, solid_capstyle="round")
    ax.plot(p[:, 0], p[:, 1], color="#e8dcc0", lw=0.5, ls=(0, (1.2, 1.2)),
            alpha=0.9, zorder=12)

# 地理要素标注：只标地名与地物，不标任务、POI 或路线
def plabel(px, pz, text, dx=0.0, dz=0.0, size=9.6, weight="normal"):
    ax.scatter([px], [pz], s=10, marker="o", facecolor="#f4efe0",
               edgecolor="#3b3222", linewidth=0.8, zorder=17)
    ax.text(px + dx, pz + dz, text, fontsize=size, color="#1b1710",
            ha="left" if dx >= 0 else "right", va="center", zorder=18,
            fontweight=weight,
            path_effects=[pe.withStroke(linewidth=2.6, foreground="#f1ebd8")])


plabel(0, 0, "松溪村", 52, 30, 10.2, "bold")
plabel(0, -600, "松溪河口", 26, -24, 9.8)
plabel(4, -262, "老闸口", 20, 22, 9.0)
plabel(-740, -16, "西坡林场", -22, 26, 9.4)
plabel(0, 1040, "北岭中继站", 26, 18, 9.4)
plabel(960, 30, "东崖灯塔", -20, 32, 9.2)
plabel(-560, -630, "红树林渡口", -24, 26, 9.0)

ax.text(-95, 706, "镜　湖", fontsize=15.5, color="#eaf7ff", ha="center",
        va="center", zorder=19, alpha=0.96,
        path_effects=[pe.withStroke(linewidth=2.2, foreground="#14425a")])
ax.text(-95, 660, "162 m", fontsize=8.6, color="#dff2ff", ha="center",
        va="center", zorder=19, alpha=0.9)
ax.text(760, 980, "北　岭", fontsize=11.5, color="#3b3527", ha="center",
        va="center", zorder=18, alpha=0.5)
ax.annotate("溢流溪", xy=(-84, 330), xytext=(-215, 306), fontsize=8.6,
            color="#123243", zorder=18, ha="center", va="center",
            path_effects=[pe.withStroke(linewidth=2.4, foreground="#f1ebd8")],
            arrowprops=dict(arrowstyle="-", color="#4f7d8c", lw=0.6,
                            shrinkA=2, shrinkB=3))
ax.annotate("北岭溪", xy=(-118, 1010), xytext=(-470, 1060), fontsize=8.4,
            color="#123243", zorder=18, ha="center", va="center",
            path_effects=[pe.withStroke(linewidth=2.4, foreground="#f1ebd8")],
            arrowprops=dict(arrowstyle="-", color="#4f7d8c", lw=0.6,
                            shrinkA=2, shrinkB=3))
ax.annotate("磨坊塘", xy=(-56, 130), xytext=(-205, 96), fontsize=8.2,
            color="#123243", zorder=18, ha="center", va="center",
            path_effects=[pe.withStroke(linewidth=2.4, foreground="#f1ebd8")],
            arrowprops=dict(arrowstyle="-", color="#4f7d8c", lw=0.6,
                            shrinkA=2, shrinkB=3))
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
    Line2D([0], [0], color="#8a6841", lw=1.7, ls=(0, (5.5, 2.4)), label="公路 / 林道"),
    Line2D([0], [0], color="#1d5f7c", lw=5.0, label="海面 / 河道 / 湖"),
    Patch(facecolor="#e6d9b0", edgecolor="#6b5f48", label="沙滩"),
    Patch(facecolor="#546b45", edgecolor="#6b5f48", label="红树林 / 芦苇"),
    Patch(facecolor="#84806f", edgecolor="#6b5f48", label="断崖"),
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

fig.text(0.03, 0.958, "拉阿斯岛 · 地形图", fontsize=21, color="#141210")
fig.text(0.03, 0.930,
         "LAAS ISLAND — 3.60 km × 3.20 km / 约 9.0 km²　|　等高距 4 m / 计曲线 10 m　|　海平面 142 m",
         fontsize=8.8, color="#3b3527")
fig.text(0.97, 0.958, "v6 · 2026-12-05\n概念地形图 · 非最终 heightmap", fontsize=8.2,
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
    lsho_s = np.sqrt(((xx - LAKE_CX) / 300.0) ** 2 + ((zz - LAKE_CZ) / 190.0) ** 2)
    lev = np.where(lsho_s < 1.0, LAKE_SURF, SEA)
    return xx, zz, ALT[jj, ii], water[jj, ii], lev


fig4, (axS, axW) = plt.subplots(2, 1, figsize=(14.6, 9.8), dpi=200,
                                gridspec_kw=dict(hspace=0.42))
fig4.patch.set_facecolor("#f4efe0")

sections = [
    (axS, 0, -1600, 0, 1600, "A—A′　南北向：南湾海口 → 老闸口 → 松溪村 → 北岭 → 北断崖", "z (m)"),
    (axW, -1600, -20, 1600, -20, "B—B′　东西向：西沙滩 → 西坡林场 → 松溪村 → 东崖灯塔 → 东断崖", "x (m)"),
]
for axx, x0, z0, x1, z1, title, xlabel in sections:
    xx, zz, hh, ww, lev = sample_line(x0, z0, x1, z1)
    d = np.linspace(0, np.hypot(x1 - x0, z1 - z0), len(xx))
    axx.fill_between(d, SEA - 26, np.minimum(hh, SEA), color="#8d7f63", lw=0)
    axx.fill_between(d, SEA, hh, where=hh > SEA, color="#8d7f63", lw=0)
    axx.fill_between(d, np.minimum(hh, lev), lev, where=ww, color="#2a6d86", lw=0)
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
           (2255, "镜湖"), (2640, "北岭中继站"), (3200, "北断崖")]),
    (axW, [(0, "西沙滩"), (840, "西坡林场"), (1600, "松溪村"),
           (2560, "东崖灯塔"), (3200, "东断崖")]),
]:
    for dx_, label in marks:
        axx.axvline(dx_, color="#b6a888", lw=0.6, ls=(0, (2, 3)), zorder=1)
        axx.text(dx_, SEA + 94, label, fontsize=8.0, color="#3b3222",
                 rotation=90, ha="right", va="top", alpha=0.9)

fig4.text(0.04, 0.962, "拉阿斯岛 · 地形剖面（v5 · 3.6 × 3.2 km · 含镜湖）", fontsize=20, color="#221d12")
fig4.text(0.04, 0.932,
          "纵向放大约 4×　·　剖面位置见等高线图 A—A′ / B—B′　·　用于判断断崖、溺谷与村庄台地的实际高差",
          fontsize=9.4, color="#5b5340")

profile_path = os.path.join(OUT, "island_profile_20261205.png")
fig4.savefig(profile_path, facecolor="#f4efe0")
plt.close(fig4)
print("wrote", profile_path)
