# 踏水水花 Bug 审计 + 进步空间评估（2026-12-03 12:47）

> 结论先行：**有一个确定的视觉 bug、两个确定的运行/逻辑 bug，还有三处明确可提升空间。**
> 最刺眼的是：冠片的「杯口」和「根部」被一层为圆形贴片设计的径向透明遮罩抹掉了——
> 这就是 P288 加了受光反照率后「冠片还是没看出来」的真正原因。
> 本次只做代码审计 + 案例对照，**没有改代码、没有跑 A/B、没有做画面判读**。

---

## 一、Bug 清单（按严重度）

### P0 — 冠片形状被 alpha（透明度）遮罩抹掉【确定，代码事实】

`FootSplash.ts:269-276`

```ts
const radial = uv().sub(0.5).length().mul(2);
const soft = smoothstep(1, 0.28, radial);   // 圆形贴片用的软边
...
mat.opacityNode = alive.select(soft.mul(fade).mul(layerA).mul(0.88), float(0));
```

 PlaneGeometry 的 `uv.y` 与 `v = positionLocal.y + 0.5` 一一对应：
- 冠片**杯口**在 `v≈1` → `radial≈1` → `soft=0` → **完全透明**；
- 冠片**根部**在 `v≈0` → 同样 `soft=0` → 完全透明。

冠片唯一有辨识度的「向外翻的杯状轮廓」（`bend = v²·s·0.55`，`FootSplash.ts:211-215`）恰好在被抹掉的顶端。
现在实际可见的只有中间一条渐隐带，所以看起来还是「一团水雾」，不是水片。

**修法**（未执行）：冠片用独立的 alpha——只按 `u` 做左右软边，纵向改成
`base = smoothstep(0, 0.12, v)`、`tip = smoothstep(1, 0.7, v)`，让杯口保留到接近顶端再收；
水滴/泡沫继续用径向遮罩。仍是一个材质、一个 draw call（绘制调用）。

---

### P1 — 帧数休眠在高刷新率下提前停算【确定，代码事实】

`FootSplash.ts:326-338`

```ts
this.live = 105;                       // 注释写「60 fps 下约 1.75 s」
...
if (this.live <= 0) return;
this.live--;                           // 每帧减 1，不是按时间减
```

水滴寿命上限 1.45 s、泡沫 1.5 s，但休眠按 105 **帧**计：
- 60 fps：105 帧 = 1.75 s > 1.5 s ✅
- **120 fps：105 帧 = 0.875 s < 1.5 s ❌** 计算在粒子还活着时停掉，`life` 不再递减，
  水珠/水片会**冻在半空**，透明度不归零，直到约 4 秒后环形池覆写才消失。
- 144 fps 更严重。

项目性能目标就是 120 fps（STATUS P263 / AGENT §7），所以这不是理论边界。

**修法**：`live` 改成以秒计（`spawn` 时设 1.6，`update` 里减 `dt`），
或者按当帧 `dt` 动态计算帧数。与寿命解耦后任何刷新率都安全。

---

### P1 — 全局 kill plane（击杀平面）被最近一次脚落覆写【确定，代码事实】

`FootSplash.ts:79, 172, 178-179, 322`

```ts
private readonly uOrigin = uniform(new Vector3());   // 单例，只有一个
...
p.y.assign(foam.select(this.uOrigin.y.add(0.008), p.y));
const hit = p.y.lessThan(this.uOrigin.y).and(foam.not());
```

全部存活粒子共用**最后一次脚落**的 `uOrigin.y` 当落水判定和水面钉扎高度。
水花寿命 0.7–1.5 s，冷却只有 0.26 s → 同时最多约 **6 簇**存活。
只要这 6 簇跨越了水位变化（河流有坡降、湖岸浅滩、不同水体），早先那几簇就会：
- 飞行中的水滴被**新的**水位判定提前击落；
- 已铺开的泡沫盘**整片瞬移**到新水位高度。

**修法（零新缓冲）**：`meta` 是 vec4，`.w` 存了 `r4` 种子但**渲染端从未读取**（`FootSplash.ts:150,192`，
只用了 `.x/.y/.z`）。把 `.w` 改存该簇的 `uOrigin.y`，compute 里用 `M.w` 代替全局 uniform 即可。

---

### P2 — 泡沫离水面只有 8 mm，余量偏薄【风险，未实测】

`FootSplash.ts:172,179` 把泡沫/落水水滴钉在 `waterY + 0.008`。
水面顶点走 `hf.sampleWaterY()`（GPU 双线性，`WaterMaterial.ts:109-111`），
触发走 `waterLevel()`（CPU 双线性，`shared/terrain.js:70-71`）——同一份烘焙数据、两条采样路径。
8 mm 对插值误差/浮点精度没有多少余量，深度测试仍开着（水面 `depthWrite=true`）。
P288 抬高的是**出生**高度，落水后的钉扎高度没动。

**修法**：钉扎余量提到 0.03–0.05 m；或泡沫单独关深度测试（需拆材质，不划算）。

---

### P2 — 三层共用一个粗糙度 0.11【确定，代码事实】

`FootSplash.ts:243`：`mat.roughness = 0.11`。
泡沫应该是漫反射高粗糙度，Epic 明确说泡沫会改 basecolor/**roughness**/opacity/specular/normal；
对比同一项目 `WaterMaterial.ts:342` 用的是 `roughnessNode = mix(0.05, 0.55, foam)`。
现在泡沫是镜面级的，读起来像塑料片不像白水。

**修法**：`mat.roughnessNode = mix(float(0.08), float(0.65), isFoam)`。

---

### 附注：不是 bug，但值得知道

- `spawnK` 用 `time` 当随机源（`FootSplash.ts:105-108`）。冷却 0.26 s 保证同一帧不会触发两次，
  所以不会开出两簇完全相同的水花；若以后改成同帧多次 spawn，这里会撞种子。
- `setupLightMap` 覆写与项目其余 5 处材质写法一致（`Particles.ts:251` / `Forests.ts:353` 等），不是本项目新引入的怪招。

---

## 二、进步空间（对照权威案例，分档）

### 来自上游原文（可直接当结论）

《绝地：陨落的武士团》拆解（Simon Trümpler，2023-05-22，原文已重读）：
- 小尺度踩水溅起 **95% 是 mesh particles**，几乎不用贴图；只有小水滴用经典粒子（spritesheet，随机 UV 选气泡）。
- mesh 水片**没有浪费的 overdraw**，这正是它比一堆半透明贴片划算的原因。
- 有冷却 + 强度阈值：第一次跳进水坑不溅，第二次更高的才溅。
- 水片用**基于场景颜色的折射 shader**；flipbook 加折射与不加强折射差别很大。

Epic《Niagara Fluids》拆解（Asher Zhu）：
- 白水 = **Splash + Surface Foam + Bubbles** 三层。
- Splash 偏好 **dithered masked（抖动遮罩）而非 translucent（半透明）**：更便宜、粒子之间能排序、
  能有 pixel normal（逐像素法线）吃环境光；半透明粒子一多，像素细节互相糊掉。
- 泡沫要「**大尺度 advected（随流平流）纹理提供冲击力 + 小尺度纹理提供细节**」；
  只做细节「看着不错但不自然，流动像被强行推着走」。
- 只有泡沫没有 splash「像往河里倒婴儿爽身粉」；dithered splash 把水和泡沫之间的像素「抹」在一起，那个软过渡才对。
- 泡沫强度来自模拟的 RT（渲染目标）时**不要调对比度，一个 smoothstep 就够**；对比度靠美术调 advected 纹理。

### 当前实现对照（代码事实 → 差距）

| 维度 | 当前 | 案例做法 | 差距性质 |
|---|---|---|---|
| 冠片 alpha | 径向软边，杯口被抹 | mesh 本体给轮廓，不靠贴图 alpha | **确定 bug**（P0） |
| 冠片几何 | `PlaneGeometry(1,1)` 仅 4 顶点，顶点弯曲成杯 | 专门 sculpt 的 splash mesh，顶点多得多 | 确定性差距 |
| 泡沫形状 | 完美径向圆盘 + 单纯放大 | 大尺度 advected 纹理 + 小细节纹理 | 确定性差距 |
| 混合方式 | `transparent=true`（半透明） | dithered masked | 确定性差距 |
| 溅水落点 | 玩家身体中心 `me.x/me.z` | 脚的位置 | 确定性差距（案例是脚踩） |
| 泡沫运动 | 只按随机方向扩散 + 0.94 阻尼 | 随水面 flowmap 平流 | 确定性差距 |
| 气泡 | 无 | 有（但案例是潜水场景） | 本项目只浅涉 0–1.5 m，优先级低 |
| 水滴二次涟漪 | 无 | Niagara 用 secondary emitter | 需 GPU 回写高度场，成本高，优先级低 |

### 我的判断（推断，未实测，别当结论）

1. **性价比最高的是 P0 + 冠片 alpha**：不改几何、不加 draw call，只要把杯口露出来，
   形状辨识度会有肉眼可见的跳变。P288 没解决「冠片没看出来」就是因为一直在调材质/尺寸，没碰 alpha。
2. 第二是泡沫打破完美圆形——项目已有噪声模块（`NoiseTSL`）和 flowmap，
   用噪声扭曲径向遮罩 + 按 flow 平流，比加粒子更划算。
3. dithered masked 对当前「一个 instanced（实例化）draw、512 实例」的规模收益有限，
   而且会引入抖动噪声；建议等 P0/泡沫做完、画面稳定后再评估。

---

## 三、建议执行顺序（等你点头，本次未动代码）

1. **修 3 个 bug**：P0 冠片 alpha → P1 帧数休眠 → P1 全局 kill plane（顺带用空闲的 `meta.w`）。
2. **一轮视觉提升**：冠片 alpha 重做 + 泡沫噪声破形 + 粗糙度分层。
3. 再看截图决定要不要做 dithered masked / 双脚交替落点 / flow 平流。

默认不跑 A/B（按 owner 规矩），每轮只出一版截图交 owner 目视。

---

## 四、来源

- https://simonschreibt.de/gat/jedi-fallen-order-splishy-splashy/ （2026-12-03 重读全文）
- https://80.lv/articles/working-with-niagara-fluids-to-create-water-simulations （2026-12-03 重读全文）
- 本项目 `src/render/FootSplash.ts`、`src/render/WaterMaterial.ts`、`src/game/TerrafrontGame.ts`、`STATUS.md` P263/P285–P288
- 前次评审：`docs/20261203_042644_foot-splash-case-review.md`
