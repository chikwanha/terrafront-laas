"""拉阿斯岛（island 预设）v5 概念等高线图 + 地形剖面。

v5 口径：1800 m 半径 / 3.6 km x 3.2 km / 约 9.0 km²。
在 v4（7 个 POI + 镜湖）基础上补齐聚落与设施：
  · 三村：松溪村（活）、柳湾村（空）、石塘村（半死）
  · 风车山（西海岸岬角，4 座风车）、老墓园（风车山南麓）
  · 四处岩窟（海蚀洞 / 北岭溶洞 / 石塘矿硐 / 风车山裂谷）
  · 简易机场（520 m 草皮跑道）、南湾渔码头（溺谷东岸）
  · 农田（村南梯田 / 风车山下旱地 / 柳湾菜地）
  · 林中神殿（湖西林道西侧 300 m）
纯解析地形，不依赖引擎烘焙；用于方案讨论，不是最终 heightmap。
坐标：x = 东（m），z = 北（m），村中心 = (0, 0)，海平面 = 142 m。

用法：
    python tools/island_map.py            # 出图
    python tools/island_map.py --sample   # 只打印各地点高程/坡度，不出图
"""

import os
import sys

import numpy as np
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import Rectangle, Patch, Polygon, Circle
from matplotlib.lines import Line2D
import matplotlib.patheffects as pe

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

N = int(os.environ.get("ISLAND_N", "1200"))   # 4 km / 1200 ≈ 3.3 m/px
HALF = 2000.0
x = np.linspace(-HALF, HALF, N)
z = np.linspace(-HALF, HALF, N)
# float32：这张图有 50+ 个全网格临时数组，float64 会顶到 2 GB 以上
X, Z = np.meshgrid(x.astype(np.float32), z.astype(np.float32))

DATE = "20261206"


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


# =============================================================== 设施数据 ====
# 与 docs/design v5 §3.13 POI 总表同源。所有坐标均为"相对村中心"的米数。

SITES = [
    # id,        名称,        x,     z,   半宽, 半高, 旋角, 类型
    ("songxi", "松溪村", 0, 0, 44, 38, 0, "village"),
    ("liuwan", "柳湾村", 330, 575, 42, 34, -8, "ruin"),
    ("shitan", "石塘村", 600, -170, 36, 28, 6, "ruin"),
    ("windmill", "风车山", -620, 720, 58, 48, 0, "hill"),
    ("grave", "老墓园", -720, -320, 34, 28, 0, "ruin"),
    ("temple", "林中神殿", -820, -400, 36, 30, 0, "ruin"),
    ("pier", "南湾渔码头", 110, -640, 26, 34, 0, "pier"),
    ("airfield", "简易机场", 840, -450, 262, 30, 6, "strip"),
]

CAVES = [
    # id,       名称,          x,     z,    洞深, 朝向(度), 巢类型
    ("seacave", "东崖海蚀洞", 1150, -200, 16, 250, "深蓝"),
    ("karst", "北岭溶洞", 300, 900, 14, 200, "石像鬼"),
    ("mine", "石塘矿硐", 700, -300, 24, 150, "不朽者"),
    ("rift", "西崖裂谷", -880, -470, 12, 20, "猎犬"),
]

MILLS = [(-652, 700, 0.9), (-598, 742, 0.75), (-586, 692, 0.6), (-646, 754, 0.35)]

# kind: main=环岛碎石主路(4.5 m) / dirt=土路(3.5 m) / trail=林道(2.2 m) / path=小径(1.5 m)
ROADS = [
    dict(id="north", name="北线·湖东公路", kind="main",
         pts=[(0, 110), (50, 220), (150, 360), (255, 470), (330, 575),
              (330, 690), (250, 790), (90, 865), (0, 935), (0, 1030)]),
    dict(id="east", name="东线·崖下公路", kind="main",
         pts=[(24, 4), (230, 70), (470, 40), (560, -60), (600, -170),
              (700, -300), (840, -450), (700, -560), (400, -620), (110, -640)]),
    dict(id="south", name="南线·河口路", kind="main",
         pts=[(0, -40), (4, -150), (4, -262), (20, -380), (50, -520), (110, -640)]),
    dict(id="west", name="西线·林场土路", kind="dirt",
         pts=[(0, -6), (-140, -60), (-340, -90), (-560, -50), (-740, -16),
              (-800, -160), (-842, -300), (-800, -430), (-700, -480),
              (-620, -560), (-560, -630)]),
    dict(id="lighthouse", name="灯塔支线", kind="dirt",
         pts=[(880, 44), (948, 30)]),
    dict(id="lakesw", name="湖西林道", kind="trail",
         pts=[(0, 110), (-140, 290), (-270, 430), (-352, 545), (-360, 665),
              (-300, 765), (-170, 835), (-30, 880), (0, 935)]),
    dict(id="millspur", name="风车岭支线", kind="dirt",
         pts=[(-360, 665), (-480, 692), (-620, 720)]),
    dict(id="grave", name="墓园小径", kind="path",
         pts=[(-560, -50), (-640, -160), (-720, -320)]),
    dict(id="seacave", name="海蚀洞小径", kind="path",
         pts=[(948, 30), (1050, -60), (1150, -200)]),
    dict(id="karst", name="溶洞小径", kind="path",
         pts=[(330, 690), (320, 800), (300, 900)]),
    dict(id="shitan", name="石塘村道", kind="dirt",
         pts=[(560, -60), (600, -170)]),
]

FIELDS = [
    # 名称, x, z, 半宽, 半高, 旋角, 类型
    ("村南梯田", -110, -178, 95, 82, -8, "paddy"),
    ("神殿旱地", -690, -395, 105, 80, 6, "dry"),
    ("柳湾菜地", 380, 560, 28, 20, -8, "dry"),
]


# ================================================================ 地形 ======
def build_terrain():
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

    # 低平基底，主要起伏交给北岭与东侧台地，避免整岛像一座火山
    h = 9.0 * inner ** 1.15

    # 北岭：东西向窄脊（z≈820），北坡缓、南坡短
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
    # 神殿山：西海岸独立岬丘（脊顶约 176 m，比村庄高 29 m）——海上看岛的第一眼
    h += 27.0 * np.exp(-(((X + 820) / 250.0) ** 2 + ((Z + 400) / 215.0) ** 2))
    # 风车岭：北岭西端的脊肩（约 205 m），西风直上，锯木风车立在这里
    h += 15.0 * np.exp(-(((X + 620) / 215.0) ** 2 + ((Z - 720) / 180.0) ** 2))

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

    # 三条向南伸出的支脊：把"同心圆等高线"打散成山脊与山谷
    for (gx0, gz0, gx1, gz1, gamp, gwid) in [
            (-430, 830, -520, 110, 14, 115),
            (520, 810, 450, 240, 12, 105),
            (300, 900, 380, 1250, 10, 130)]:
        gvx, gvz = gx1 - gx0, gz1 - gz0
        gt = np.clip(((X - gx0) * gvx + (Z - gz0) * gvz) / (gvx * gvx + gvz * gvz), 0, 1)
        gd = np.hypot(X - (gx0 + gvx * gt), Z - (gz0 + gvz * gt))
        relief += gamp * np.exp(-(gd / gwid) ** 2) * (0.35 + 0.65 * np.clip(np.sin(np.pi * gt), 0, None) ** 0.6)

    # ------------------------------------------------------------- 河道 ------
    river_pts = np.array([
        [0, -20], [-20, -90], [40, -160], [70, -240], [28, -285],
        [-30, -335], [-72, -405], [-40, -472], [30, -532], [62, -600],
        [30, -680], [-40, -762], [-82, -852], [-40, -952], [40, -1052],
        [72, -1162], [40, -1272], [0, -1382], [0, -1500],
    ], dtype=float)
    river_pts = catmull_rom(river_pts, 4)
    rd, rt = poly_dist(X, Z, river_pts)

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
    relief = relief - 3.2 * np.exp(-(rd / 260.0) ** 2)
    carve = smoothstep(half_w * 1.8 + 30.0, half_w * 0.6, rd)
    relief = relief * (1.0 - carve) + bed * carve

    # 西南潮汐汊：从西南海岸一路通到主河溺谷，渡口处有浅滩可涉水
    creek_pts = np.array([[-1780, -1120], [-1500, -980], [-1250, -880], [-1000, -800],
                          [-820, -720], [-680, -660], [-560, -630], [-420, -640],
                          [-260, -650], [-120, -640], [20, -625], [62, -616]], dtype=float)
    cd, ct = poly_dist(X, Z, creek_pts)
    creek_w = 22.0 + 10.0 * smoothstep(0.05, 0.35, ct) - 6.0 * smoothstep(0.75, 1.0, ct)
    creek_carve = smoothstep(creek_w + 24.0, creek_w * 0.5, cd)
    creek_bed = -1.1 - 0.5 * np.sin(np.pi * ct) + 0.9 * np.exp(-((ct - 0.55) / 0.05) ** 2)
    relief = relief * (1.0 - creek_carve) + creek_bed * creek_carve

    # ------------------------------------------------------------- 镜湖 ------
    LAKE_CX, LAKE_CZ = -20.0, 640.0
    LAKE_SURF = 162.0
    relief -= 10.0 * np.exp(-(((X - LAKE_CX) / 560.0) ** 2
                              + ((Z - LAKE_CZ) / 430.0) ** 2))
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
    lake_floor = (LAKE_SURF - SEA) - 5.0 + 5.2 * np.clip(lsho, 0, 1.3) ** 2.2
    lcarve = smoothstep(1.90, 0.85, lsho)
    relief = relief * (1.0 - lcarve) + lake_floor * lcarve
    # 西盆小岛
    relief += 8.5 * np.exp(-((X + 168) / 32.0) ** 2 - ((Z - 638) / 26.0) ** 2)

    # 溢流溪：湖面 162 → 村坞 147，落差 15 m
    stream_pts = np.array([[30, 500], [-10, 410], [-58, 344], [-72, 272], [-66, 202],
                           [-58, 132], [-52, 66], [-52, 10], [-46, -18], [-36, -40],
                           [-26, -58], [-20, -76]], dtype=float)
    stream_pts = catmull_rom(stream_pts, 6)
    sd, st = poly_dist(X, Z, stream_pts)
    s_surf = (LAKE_SURF - SEA) - 17.5 * st
    s_bed = s_surf - 1.3
    s_w = 4.5 + 3.5 * st
    s_carve = smoothstep(s_w * 2.4 + 26.0, s_w * 0.7, sd)
    relief = relief * (1.0 - s_carve) + s_bed * s_carve
    relief -= 6.0 * np.exp(-(sd / 130.0) ** 2)

    # 磨坊塘：村西的小水塘
    pond_r = np.sqrt(((X + 56) / 26.0) ** 2 + ((Z - 130) / 18.0) ** 2)
    pond_r = pond_r * (1.0 + 0.06 * np.sin(5 * np.arctan2(Z - 130, X + 56)))
    pond_carve = smoothstep(1.5, 0.9, pond_r)
    relief = relief * (1.0 - pond_carve) + 9.5 * pond_carve

    # 入湖溪
    def carve_creek(base, pts, w0, w1, bank=90.0, depth=10.0, ext=90.0):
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

        tv = pth[-1] - pth[-4] if len(pth) > 4 else pth[-1] - pth[0]
        tv = tv / max(float(np.hypot(*tv)), 1e-6)
        for _e in (ext / 3.0, ext * 2.0 / 3.0, ext):
            pth = np.vstack([pth, pth[-1] + tv * _e])

        di = np.clip(((pth[:, 0] + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
        dj = np.clip(((pth[:, 1] + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
        g = base[dj, di].astype(float)
        pad = np.pad(g, 4, mode="edge")
        g = np.convolve(pad, np.ones(9) / 9.0, mode="same")[4:-4]
        s_ = np.maximum(g - depth, max(float(g[-1]) - 0.4, 3.0))
        for i in range(len(s_) - 2, -1, -1):
            s_[i] = max(s_[i], s_[i + 1])

        seg = np.hypot(np.diff(pth[:, 0]), np.diff(pth[:, 1]))
        tn = np.concatenate([[0.0], np.cumsum(seg)])
        tn = tn / tn[-1]
        dd, tt = poly_dist(X, Z, pth)
        ww = w0 + (w1 - w0) * tt
        ss = np.interp(tt, tn, s_)
        cv = smoothstep(ww * 8.0 + 150.0, ww * 0.6, dd)
        out = base * (1.0 - cv) + (ss - 0.5) * cv
        out = out - 3.0 * np.exp(-(dd / bank) ** 2)
        return out, (dd < ww * 1.0)

    inflow_mask = np.zeros_like(relief, dtype=bool)
    relief, m = carve_creek(relief,
                            [[-152, 1150], [-124, 1072], [-142, 972], [-110, 868],
                             [-132, 784], [-104, 736], [-64, 704]],
                            3.0, 6.0, bank=46.0, depth=7.0)
    inflow_mask |= m
    for pts in ([[-380, 980], [-318, 900], [-262, 822], [-206, 752], [-168, 706]],
                [[186, 906], [156, 846], [116, 786], [66, 742], [44, 706]]):
        relief, _ = carve_creek(relief, pts, 2.4, 3.6, bank=60.0, depth=8.0)

    streams = [
        ([[-420, 1010], [-360, 930], [-310, 862], [-282, 792], [-252, 706]], 2.2, 4.4, 120.0),
        ([[250, 930], [200, 858], [158, 802], [126, 758], [110, 716]], 2.0, 4.0, 120.0),
        ([[-560, 700], [-480, 690], [-400, 676], [-344, 664], [-292, 654]], 2.0, 3.8, 120.0),
        ([[330, 560], [282, 570], [238, 582], [204, 598], [180, 620]], 1.8, 3.4, 120.0),
        ([[-430, 6], [-360, -18], [-286, -44], [-206, -68], [-120, -88], [-14, -100]], 2.2, 4.6, 18.0),
        ([[360, -40], [300, -96], [230, -150], [150, -190], [61, -215]], 2.0, 4.4, 18.0),
    ]
    river_net = np.zeros_like(relief, dtype=bool)
    for pts, w0, w1, ext in streams:
        relief, m = carve_creek(relief, pts, w0, w1, bank=92.0, depth=11.0, ext=ext)
        river_net |= m

    # ------------------------------------------------- 人工整地（v5 新增）---
    # 五处台地 + 一条跑道：所有聚落/设施都必须落在可建、可走的平地上。
    def flat_site(base, cx, cz, hw, hh, rot=0.0, feather=28.0,
                  min_rel=5.0, lift=0.0, cap=None):
        th = np.deg2rad(rot)
        dx, dz = X - cx, Z - cz
        u = dx * np.cos(th) + dz * np.sin(th)
        v = -dx * np.sin(th) + dz * np.cos(th)
        d = np.maximum(np.maximum(np.abs(u) - hw, np.abs(v) - hh), 0.0)
        msk = (np.abs(u) < hw * 0.55) & (np.abs(v) < hh * 0.55)
        tgt = float(np.median(base[msk])) + lift
        tgt = max(tgt, min_rel)
        if cap is not None:
            tgt = min(tgt, cap)
        w = smoothstep(feather, 0.0, d)
        return base * (1.0 - w) + tgt * w, tgt

    terrace = {}
    for sid, nm, cx, cz, hw, hh, rot, kind in SITES:
        if kind in ("village", "ruin", "pier"):
            # 柳湾村在湖岸：台地必须比湖面 162 m 高 2.5 m，否则会被淹
            floor = 22.5 if sid == "liuwan" else 5.5
            relief, tgt = flat_site(relief, cx, cz, hw, hh, rot,
                                    feather=30.0, min_rel=floor)
            terrace[sid] = tgt
        elif kind == "hill":
            # 风车山顶要有能立 4 座塔的缓台
            relief, tgt = flat_site(relief, cx, cz, hw, hh, 0,
                                    feather=44.0, min_rel=5.0)
            terrace[sid] = tgt
        elif kind == "strip":
            relief, tgt = flat_site(relief, cx, cz, hw, hh, rot,
                                    feather=48.0, min_rel=6.0)
            terrace[sid] = tgt
    # 跑道再补一圈 40 m 割草带，避免边缘贴坡
    relief, _ = flat_site(relief, 840, -450, 300, 46, 6, feather=40.0, min_rel=6.0)

    # 农田：梯田是人工台地，必须整平（否则会落在河漫滩的积水面以下）
    for nm, cx, cz, hw, hh, rot, kind in FIELDS:
        if kind != "paddy":
            continue                      # 旱地/菜园顺坡，整平会波及风车山顶
        relief, tgt = flat_site(relief, cx, cz, hw, hh, rot,
                                feather=40.0, min_rel=1.8)
        terrace["field:" + nm] = tgt

    # 石塘采石场：直径 90 m、深 13 m 的露天坑，北壁开矿硐
    pit = np.exp(-(((X - 700) / 52.0) ** 2 + ((Z + 300) / 44.0) ** 2))
    relief = relief - 13.0 * pit

    # 内陆不积水：除主河与潮汐汊外，低于 0.4 m 抬回 0.4 m（必须在 ALT 之前）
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

    shore = (s > 0.972) & (s < 1.004) & (relief >= 0.0)
    cliff_shore = shore & (cliffness > 0.45)
    sand_shore = shore & (cliffness <= 0.45) & ~((theta > np.deg2rad(196)) & (theta < np.deg2rad(258)))
    mangrove_shore = shore & (theta > np.deg2rad(196)) & (theta < np.deg2rad(258))
    mangrove_shore = mangrove_shore | ((cd > creek_w * 0.9) & (cd < creek_w + 34.0) & (relief > -1.2))
    marsh = (lsho > 0.97) & (lsho < 1.24) & (relief > 0.2) & (relief < 24.5)

    return dict(relief=relief, ALT=ALT, land_h=land_h, ocean=ocean, water=water,
                shore=shore, cliff_shore=cliff_shore, sand_shore=sand_shore,
                mangrove_shore=mangrove_shore, marsh=marsh, s=s, rd=rd, rt=rt,
                half_w=half_w, lsho=lsho, terrace=terrace, cliffness=cliffness,
                theta=theta)


# ============================================================== 采样表 ======
def sample_table(T):
    ALT, relief = T["ALT"], T["relief"]
    gy, gx = np.gradient(relief, 2 * HALF / (N - 1))
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))

    def at(px, pz):
        j = int(np.clip((pz + HALF) / (2 * HALF) * (N - 1), 0, N - 1))
        i = int(np.clip((px + HALF) / (2 * HALF) * (N - 1), 0, N - 1))
        return ALT[j, i], slope[j, i], bool(T["water"][j, i])

    rows = []
    for sid, nm, cx, cz, hw, hh, rot, kind in SITES:
        a, sl, w = at(cx, cz)
        rows.append((nm, cx, cz, a, sl, w, kind))
    for cid, nm, cx, cz, dep, ang, nest in CAVES:
        a, sl, w = at(cx, cz)
        rows.append((nm, cx, cz, a, sl, w, "cave:" + nest))
    for nm, cx, cz, hw, hh, rot, kind in FIELDS:
        a, sl, w = at(cx, cz)
        rows.append((nm, cx, cz, a, sl, w, "field"))

    print(f"{'地点':<12}{'x':>7}{'z':>7}{'海拔':>8}{'坡度':>7}  类型")
    print("-" * 56)
    for nm, cx, cz, a, sl, w, kind in rows:
        flag = "  <-- 水下!" if w else ""
        print(f"{nm:<12}{cx:>7.0f}{cz:>7.0f}{a:>8.1f}{sl:>6.1f}°  {kind}{flag}")
    print()
    print("台地高程:", {k: round(v + SEA, 1) for k, v in T["terrace"].items()})
    print("峰值:", round(float(ALT.max()), 1),
          "陆地格数:", int(((relief > 0) & (T["s"] < 0.94)).sum()))


# ================================================================ 绘图 ======
def compound(ax, cx, cz, w, h, rot=0.0, fc="#c9b48c", ec="#4a3c28", z=13):
    th = np.deg2rad(rot)
    pts = np.array([[-w, -h], [w, -h], [w, h], [-w, h]], dtype=float)
    R = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
    pts = pts @ R.T + np.array([cx, cz])
    ax.add_patch(Polygon(pts, closed=True, facecolor=fc, edgecolor=ec, lw=0.7, zorder=z))


def windmill(ax, cx, cz, scale=1.0):
    r = 15.0 * scale
    ax.add_patch(Circle((cx, cz), r, facecolor="#efe6cf", edgecolor="#4a3c28",
                        lw=0.8, zorder=16))
    for k in range(4):
        a = np.deg2rad(45 + 90 * k)
        ax.plot([cx, cx + r * 1.75 * np.cos(a)], [cz, cz + r * 1.75 * np.sin(a)],
                color="#4a3c28", lw=1.0, zorder=16, solid_capstyle="round")


def cave_mark(ax, cx, cz, ang, size=22.0):
    a = np.deg2rad(ang)
    # 一个朝外的半圆开口
    t = np.linspace(0, np.pi, 18)
    arc = np.stack([np.cos(t) * size, np.sin(t) * size * 0.62], axis=1)
    R = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    arc = arc @ R.T + np.array([cx, cz])
    ax.plot(arc[:, 0], arc[:, 1], color="#140e06", lw=2.6, zorder=16,
            solid_capstyle="round")
    ax.fill(arc[:, 0], arc[:, 1], color="#140e06", alpha=0.7, zorder=15)


def rot_rect(cx, cz, L, W, deg):
    th = np.deg2rad(deg)
    pts = np.array([[-L / 2, -W / 2], [L / 2, -W / 2], [L / 2, W / 2], [-L / 2, W / 2]])
    R = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
    return pts @ R.T + np.array([cx, cz])


def draw_topo(T):
    relief, land_h, water, ocean = T["relief"], T["land_h"], T["water"], T["ocean"]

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

    ax.contourf(X, Z, np.where(T["cliff_shore"], 1, np.nan), levels=[0.5, 1.5],
                colors=["#84806f"], zorder=3)
    ax.contourf(X, Z, np.where(T["sand_shore"], 1, np.nan), levels=[0.5, 1.5],
                colors=["#e6d9b0"], zorder=3)
    ax.contourf(X, Z, np.where(T["mangrove_shore"], 1, np.nan), levels=[0.5, 1.5],
                colors=["#546b45"], zorder=3, alpha=0.9)
    ax.contourf(X, Z, np.where(T["marsh"], 1, np.nan), levels=[0.5, 1.5],
                colors=["#6f8a5b"], zorder=3, alpha=0.65)

    # 农田（浅黄绿斜纹块）
    for nm, cx, cz, hw, hh, rot, kind in FIELDS:
        pts = rot_rect(cx, cz, hw * 2, hh * 2, rot)
        ax.add_patch(Polygon(pts, closed=True,
                             facecolor="#c3c96a" if kind == "paddy" else "#d6cb84",
                             edgecolor="#5f5a2c", lw=0.8, alpha=0.72, zorder=3.6))
        if kind == "paddy":
            for k in range(-3, 4):
                off = k * hh * 0.26
                th = np.deg2rad(rot)
                p0 = np.array([cx - hw * 0.95 * np.cos(th) - off * np.sin(th),
                               cz - hw * 0.95 * np.sin(th) + off * np.cos(th)])
                p1 = np.array([cx + hw * 0.95 * np.cos(th) - off * np.sin(th),
                               cz + hw * 0.95 * np.sin(th) + off * np.cos(th)])
                ax.plot([p0[0], p1[0]], [p0[1], p1[1]], color="#6e7a3a",
                        lw=0.4, alpha=0.6, zorder=3.7)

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

    # ---------------------------------------------------------- 道路 --------
    style = {
        "main": dict(color="#6d4d2b", lw=2.6, ls="-", z=11),
        "dirt": dict(color="#8a6435", lw=1.7, ls=(0, (3.4, 2.0)), z=10),
        "trail": dict(color="#6b5a3c", lw=1.3, ls=(0, (1.6, 1.8)), z=10),
        "path": dict(color="#5f5238", lw=1.0, ls=(0, (0.9, 2.2)), z=9),
    }
    for r in ROADS:
        p = np.array(r["pts"], dtype=float)
        st = style[r["kind"]]
        # 深色描边，让路从晕渲底图上"浮"出来
        ax.plot(p[:, 0], p[:, 1], color="#241a0c", lw=st["lw"] + 2.4, alpha=0.30,
                zorder=st["z"] - 1, solid_capstyle="round")
        ax.plot(p[:, 0], p[:, 1], color=st["color"], lw=st["lw"], ls=st["ls"],
                alpha=1.0, zorder=st["z"], solid_capstyle="round")
        if r["kind"] == "main":
            ax.plot(p[:, 0], p[:, 1], color="#f0e4c6", lw=0.7, ls=(0, (1.4, 1.6)),
                    alpha=0.95, zorder=st["z"] + 1)

    # ---------------------------------------------------------- 设施 --------
    # 机场跑道
    strip = rot_rect(840, -450, 520, 34, 6)
    ax.add_patch(Polygon(strip, closed=True, facecolor="#d5cbaa",
                         edgecolor="#3f3423", lw=1.4, zorder=13))
    ax.add_patch(Polygon(rot_rect(840, -450, 520, 46, 6), closed=True,
                         facecolor="none", edgecolor="#7d7048", lw=0.7,
                         ls=(0, (4, 3)), zorder=12.5))
    mid = rot_rect(840, -450, 520, 0, 6)
    ax.plot(mid[:, 0], mid[:, 1], color="#f2ecd8", lw=0.8, ls=(0, (9, 7)), zorder=14)
    for sgn in (-1, 1):
        for k in (-0.42, -0.14, 0.14, 0.42):
            th = np.deg2rad(6)
            cx_ = 840 + sgn * 250 * np.cos(th) - k * 30 * np.sin(th)
            cz_ = -450 + sgn * 250 * np.sin(th) + k * 30 * np.cos(th)
            ax.plot([cx_], [cz_], marker="s", ms=1.6, color="#f2ecd8", zorder=14)

    # 风车
    for (mx, mz, sc) in MILLS:
        windmill(ax, mx, mz, sc)

    # 岩窟
    for cid, nm, cx, cz, dep, ang, nest in CAVES:
        cave_mark(ax, cx, cz, ang)

    # 码头栈桥
    ax.plot([96, 96], [-676, -760], color="#6b4f2c", lw=3.0, zorder=15,
            solid_capstyle="butt")
    ax.plot([96, 96], [-676, -760], color="#c9a878", lw=1.2, zorder=15,
            solid_capstyle="butt")
    ax.plot([78, 114], [-700, -700], color="#6b4f2c", lw=2.4, zorder=15)
    compound(ax, 122, -628, 13, 9, 0, "#b9b0a0", "#4a3c34")
    compound(ax, 132, -596, 7, 6, 0, "#a89c88", "#4a3c34")

    # 松溪村
    for (vx, vz, w, h, rot) in [(-24, 6, 5, 4, 8), (-8, 10, 6, 4, -6), (12, 2, 4, 5, 12),
                                (22, 14, 5, 3, 0), (-30, -14, 4, 4, 20), (6, -14, 7, 4, 0),
                                (30, -6, 4, 3, -12)]:
        compound(ax, vx, vz, w, h, rot)
    compound(ax, 0, -34, 6, 3, 0, "#8d7248")
    # 柳湾村（空村，8 栋残屋）
    for (vx, vz, w, h, rot) in [(318, 566, 4, 3, -8), (334, 572, 5, 3, 4),
                                (348, 560, 4, 3, -14), (326, 588, 3, 4, 10),
                                (352, 584, 4, 3, 0), (310, 596, 3, 3, -6),
                                (344, 600, 4, 2, 16), (306, 580, 3, 3, 24)]:
        compound(ax, vx, vz, w, h, rot, "#b6a887")
    # 石塘村（半死村，石屋）
    for (vx, vz, w, h, rot) in [(590, -178, 5, 4, 6), (606, -166, 5, 4, 0),
                                (618, -182, 4, 4, -10), (596, -196, 4, 3, 12),
                                (622, -158, 4, 3, 0), (582, -160, 3, 3, -6)]:
        compound(ax, vx, vz, w, h, rot, "#a8a294")
    compound(ax, 640, -146, 4, 4, 0, "#b9b6ab", "#4a3c34")   # 石塘村小教堂

    # 中继站 / 林场 / 灯塔
    compound(ax, 0, 1040, 14, 10, 0, "#b9b6ab", "#4a3c34")
    compound(ax, -740, -16, 16, 9, 6, "#9c855f", "#4a3c34")
    compound(ax, 960, 30, 6, 6, 0, "#c9c4b4", "#4a3c34")
    compound(ax, 946, 12, 8, 5, 0, "#b3ab98", "#4a3c34")

    # 神殿：三面残墙 + 祭坛
    ax.add_patch(Polygon(rot_rect(-780, 540, 34, 26, 0), closed=True,
                         facecolor="none", edgecolor="#3a3226", lw=1.6, zorder=16))
    ax.add_patch(Polygon(rot_rect(-780, 552, 34, 2, 0), closed=True,
                         facecolor="#6d6450", edgecolor="#3a3226", lw=0.7, zorder=16))
    ax.add_patch(Circle((-780, 534), 5, facecolor="#8a7f66", edgecolor="#3a3226",
                        lw=0.8, zorder=16))

    # 墓园：石墙 + 排墓
    ax.add_patch(Polygon(rot_rect(-720, -320, 60, 46, 0), closed=True,
                         facecolor="none", edgecolor="#5b5344", lw=1.1,
                         ls=(0, (3, 2)), zorder=15))
    for gx_ in range(-7, 8, 2):
        for gz_ in range(-4, 5, 2):
            ax.plot([-720 + gx_ * 4], [-320 + gz_ * 4], marker="s", ms=1.1,
                    color="#5b5344", zorder=15)

    # ---------------------------------------------------------- 标注 --------
    def plabel(px, pz, text, dx=0.0, dz=0.0, size=9.6, weight="normal"):
        ax.scatter([px], [pz], s=10, marker="o", facecolor="#f4efe0",
                   edgecolor="#3b3222", linewidth=0.8, zorder=17)
        ax.text(px + dx, pz + dz, text, fontsize=size, color="#1b1710",
                ha="left" if dx >= 0 else "right", va="center", zorder=18,
                fontweight=weight,
                path_effects=[pe.withStroke(linewidth=2.6, foreground="#f1ebd8")])

    plabel(0, 0, "松溪村", 54, 34, 10.6, "bold")
    plabel(330, 575, "柳湾村", 46, 24, 9.4, "bold")
    plabel(600, -170, "石塘村", -26, 26, 9.4, "bold")
    plabel(-820, -400, "林中神殿", -38, 40, 9.4, "bold")
    plabel(-720, -320, "老墓园", 20, 30, 9.0)
    plabel(-620, 720, "风车山", -34, 46, 9.6, "bold")
    plabel(840, -450, "简易机场", -34, 46, 9.4, "bold")
    plabel(110, -640, "南湾渔码头", 26, -34, 9.2)
    plabel(1150, -200, "东崖海蚀洞", -14, 26, 8.6)
    plabel(300, 900, "北岭溶洞", 18, -30, 8.6)
    plabel(700, -300, "石塘矿硐", 22, -30, 8.6)
    plabel(-880, -470, "西崖裂谷", -22, -34, 8.4)
    plabel(0, -600, "松溪河口", 26, -24, 9.4)
    plabel(4, -262, "老闸口", 20, 22, 9.0)
    plabel(-740, -16, "西坡林场", -22, 26, 9.2)
    plabel(0, 1040, "北岭中继站", 26, 18, 9.2)
    plabel(960, 30, "东崖灯塔", -20, 32, 9.0)
    plabel(-560, -630, "红树林渡口", -24, 26, 8.8)

    ax.text(-118, -150, "梯　田", fontsize=9.0, color="#3f3a20", ha="center",
            va="center", zorder=18, alpha=0.85,
            path_effects=[pe.withStroke(linewidth=2.4, foreground="#e8e3c4")])
    ax.text(-648, -430, "旱　地", fontsize=8.4, color="#3f3a20", ha="center",
            va="center", zorder=18, alpha=0.8,
            path_effects=[pe.withStroke(linewidth=2.4, foreground="#e8e3c4")])

    ax.text(-95, 706, "镜　湖", fontsize=15.5, color="#eaf7ff", ha="center",
            va="center", zorder=19, alpha=0.96,
            path_effects=[pe.withStroke(linewidth=2.2, foreground="#14425a")])
    ax.text(-95, 660, "162 m", fontsize=8.6, color="#dff2ff", ha="center",
            va="center", zorder=19, alpha=0.9)
    ax.text(760, 1000, "北　岭", fontsize=11.5, color="#3b3527", ha="center",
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
    ax.plot([-1600, 1400], [-450, -450], color="#1b1710", lw=0.9, ls=(0, (7, 3, 1.5, 3)), zorder=19)
    ax.text(16, 1612, "A", fontsize=10.5, color="#1b1710", zorder=20)
    ax.text(16, -1642, "A′", fontsize=10.5, color="#1b1710", zorder=20)
    ax.text(-1612, -14, "B", fontsize=10.5, color="#1b1710", zorder=20, ha="right", va="bottom")
    ax.text(1612, -14, "B′", fontsize=10.5, color="#1b1710", zorder=20, va="bottom")
    ax.text(-1612, -444, "C", fontsize=10.5, color="#1b1710", zorder=20, ha="right", va="bottom")
    ax.text(1412, -444, "C′", fontsize=10.5, color="#1b1710", zorder=20, va="bottom")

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
        Line2D([0], [0], color="#8a6841", lw=1.7, ls=(0, (5.5, 2.4)), label="主路（碎石 4.5 m）"),
        Line2D([0], [0], color="#9c7b4f", lw=1.2, ls=(0, (3.4, 2.0)), label="土路（3.5 m）"),
        Line2D([0], [0], color="#7d6a48", lw=1.0, ls=(0, (1.6, 1.8)), label="林道 / 小径"),
        Line2D([0], [0], color="#1d5f7c", lw=5.0, label="海面 / 河道 / 湖"),
        Patch(facecolor="#e6d9b0", edgecolor="#6b5f48", label="沙滩"),
        Patch(facecolor="#546b45", edgecolor="#6b5f48", label="红树林 / 芦苇"),
        Patch(facecolor="#84806f", edgecolor="#6b5f48", label="断崖"),
        Patch(facecolor="#c8c87a", edgecolor="#7d7440", label="农田"),
        Line2D([0], [0], marker="o", color="none", markerfacecolor="#efe6cf",
               markeredgecolor="#4a3c28", ms=7, label="风车"),
        Line2D([0], [0], color="#140e06", lw=2.6, label="岩窟洞口（巢）"),
    ]
    leg = ax.legend(handles=legend_items, loc="lower right", fontsize=8.0,
                    frameon=True, facecolor="#f7f2e4", edgecolor="#6b5f48",
                    framealpha=0.96, borderpad=0.7, labelspacing=0.42,
                    borderaxespad=0.7)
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
             "LAAS ISLAND — 3.60 km × 3.20 km / 约 9.0 km²　|　等高距 4 m / 计曲线 10 m　|　海平面 142 m　|　三村 · 四处岩窟 · 一条跑道",
             fontsize=8.4, color="#3b3527")
    fig.text(0.97, 0.958, f"v7 · 2026-12-06\n概念地形图 · 非最终 heightmap", fontsize=8.2,
             color="#3b3527", ha="right", va="top")

    topo_path = os.path.join(OUT, f"island_topo_{DATE}.png")
    fig.savefig(topo_path, facecolor="#efe9d6")
    plt.close(fig)
    print("wrote", topo_path, "peak alt", round(float(T["ALT"].max()), 1))


def draw_profile(T):
    ALT, water = T["ALT"], T["water"]

    def sample_line(x0, z0, x1, z1, n=1100):
        xx = np.linspace(x0, x1, n)
        zz = np.linspace(z0, z1, n)
        jj = np.clip(((zz + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
        ii = np.clip(((xx + HALF) / (2 * HALF) * (N - 1)).astype(int), 0, N - 1)
        lsho_s = np.sqrt(((xx + 20) / 300.0) ** 2 + ((zz - 640) / 190.0) ** 2)
        lev = np.where(lsho_s < 1.0, 162.0, SEA)
        return xx, zz, ALT[jj, ii], water[jj, ii], lev

    fig4, axes = plt.subplots(3, 1, figsize=(14.6, 13.4), dpi=200,
                              gridspec_kw=dict(hspace=0.44))
    fig4.patch.set_facecolor("#f4efe0")

    sections = [
        (axes[0], 0, -1600, 0, 1600,
         "A—A′　南北向：南湾海口 → 老闸口 → 松溪村 → 镜湖 → 北岭 → 北断崖", "z (m)"),
        (axes[1], -1600, -20, 1600, -20,
         "B—B′　东西向：西沙滩 → 西坡林场 → 松溪村 → 东崖灯塔 → 东断崖", "x (m)"),
        (axes[2], -1600, -450, 1400, -450,
         "C—C′　东西向（南纬）：西海岸 → 林中神殿 → 松溪河 → 采石场 → 机场跑道 → 东海岸", "x (m)"),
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
        axx.set_title(title, fontsize=11.4, color="#221d12", loc="left", pad=8)
        axx.set_ylabel("海拔 (m)", fontsize=9.2, color="#3b3527")
        axx.set_xlabel(xlabel, fontsize=9.2, color="#3b3527")
        axx.tick_params(labelsize=8.2, colors="#3b3527")
        for sp in axx.spines.values():
            sp.set_color("#a89b7e")
        axx.text(10, SEA + 3.4, "海平面 142 m", fontsize=7.8, color="#2a6d86")

    marks = [
        (axes[0], [(1000, "南湾河口"), (1338, "老闸口"), (1600, "松溪村"),
                   (2255, "镜湖"), (2640, "北岭中继站"), (3200, "北断崖")]),
        (axes[1], [(0, "西沙滩"), (840, "西坡林场"),
                   (1600, "松溪村"), (2560, "东崖灯塔"), (3200, "东断崖")]),
        (axes[2], [(100, "西海岸"), (780, "林中神殿"), (1540, "松溪河"),
                   (2300, "采石场"), (2440, "机场跑道"), (2900, "东海岸")]),
    ]
    for axx, ms in marks:
        for dx_, label in ms:
            axx.axvline(dx_, color="#b6a888", lw=0.6, ls=(0, (2, 3)), zorder=1)
            axx.text(dx_, SEA + 94, label, fontsize=8.0, color="#3b3222",
                     rotation=90, ha="right", va="top", alpha=0.9)

    fig4.text(0.04, 0.972, "拉阿斯岛 · 地形剖面（v7 · 3.6 × 3.2 km · 三村 / 风车山 / 机场）",
              fontsize=19, color="#221d12")
    fig4.text(0.04, 0.949,
              "纵向放大约 4×　·　剖面位置见等高线图 A—A′ / B—B′ / C—C′　·　C 剖面穿过神殿岬角与 520 m 跑道，用来验证两处台地的高差",
              fontsize=9.2, color="#5b5340")

    profile_path = os.path.join(OUT, f"island_profile_{DATE}.png")
    fig4.savefig(profile_path, facecolor="#f4efe0")
    plt.close(fig4)
    print("wrote", profile_path)


def main():
    T = build_terrain()
    if "--sample" in sys.argv:
        sample_table(T)
        return
    draw_topo(T)
    draw_profile(T)
    sample_table(T)


if __name__ == "__main__":
    main()
