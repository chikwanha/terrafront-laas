# 踏水水花案例评审（2026-12-03）

> 结论先行：**现在的水花不真实，不是粒子数不够，是「形状 + 材质 + 分层」三件事都错了。**
> 游戏工业里踏水小水花的主流做法是「有体积的 mesh 水片 + 折射材质 + 分层（冠/水滴/泡沫）」，
> 不是我现在这种「圆形 billboard + 淡青自发光 + 抛物线」。

---

## 一、找到了什么（按可信度排序）

### A. 《星球大战 绝地：陨落的武士团》— Simon Trümpler 拆解（最贴切：同样是「角色踩进水坑」）

原文：https://simonschreibt.de/gat/jedi-fallen-order-splishy-splashy

**上游原文（可直接当结论）：**
- 小尺度踩水溅起 **95% 是 mesh particles**，不是 billboard。带折射 shader。
- 只有小水滴用经典粒子（一张 sprite sheet，随机 UV 选气泡）。
- 大尺度撞击（AT-AT 摔倒）反而用普通粒子 + flipbook + 折射——作者判断是**尺度决定做法**：小水花用 mesh 划算，大水花用 mesh 几何量太贵。
- 有个细节很关键：**第一次跳进水坑不触发水花，只有第二次（更高的）跳才触发**——说明有冷却 + 强度阈值，不是每次落地都溅。

**为什么真实（我的分析，基于原文）：**
- mesh 有真实体积和轮廓，不是一张永远正对相机的圆片 → 侧看不穿帮。
- 折射 shader 让水片折射背后的场景 → 有「水」的通透感，不是白色贴纸。
- 大小分层：冠/水片（mesh）+ 小水滴（sprite）→ 眼睛读到的是「流体破碎过程」，不是「一堆点」。

### B. Epic Games《Niagara Fluids》水效拆解 — Asher Zhu（Senior Tech Artist, Epic）

原文：https://80.lv/articles/working-with-niagara-fluids-to-create-water-simulations

**上游原文：**
- 游戏里的「白水」其实是三层：**Splash（飞溅）+ Surface Foam（水面泡沫）+ Bubbles（气泡）**。
- Splash 几乎都用 **flipbook sprite**；作者明确偏好 **dithered Masked 而不是 Translucent**——理由：更便宜、能互相排序、可以有 pixel normal 吃环境光。Translucent 粒子一多，像素细节互相糊掉。
- 泡沫要「大尺度 advected foam texture 提供冲击力 + 小尺度纹理提供细节」；只做细节会「看着不错但不自然，流动像被强行推着走」。
- 泡沫强度 RT（物理算出来的）**别调对比度，一个 smoothstep 就够**；对比度靠美术调 advected 纹理，不靠改物理。
- 只有泡沫没有 splash → 「像往河里倒婴儿爽身粉」，缺体积；dithered splash 把水和泡沫之间的像素「抹」在一起，那个软过渡才对。
- 相关实战数据（同站另一篇）：UE5.8 Niagara Fluids ~130 万 GPU 粒子/秒做液体 + ~4 万/秒做 splash 和泡沫；跟随角色的小范围模拟可以把分辨率压到 **256×256**，RTX 2070 Super 60fps。

### C. threejs-particle-fluids（MIT，同版本 r184）

源码：https://github.com/dgreenheck/threejs-particle-fluids

**上游原文：**
- 完整 PBF（position-based fluids），`Water Drop` 预设就是「水滴落进浅水池」，有屏幕空间流体表面重建 + 白水（spray/foam/bubbles）二次粒子。
- r184（和 LAAS 完全同版本），MIT，compute 全套。
- 参数（impact 预设原文）：`viscosity` / `surfaceTension` / `vorticity: 0.025` / `substeps=3` / `iterations=2`；点击溅水半径 `0.22`、强度 `3.8`。
- **限制（原文）**：笔记本 GPU 1 万粒子就吃力（含 M1 Pro）；容器固定不能动；液体量固定；不能自定义材质；不能运行中加/删东西。

---

## 二、技术评审：哪个能用，哪个不能用

| 案例 | 真实感 | 能不能搬到 LAAS | 判断 |
|---|---|---|---|
| A 绝地武士 mesh 水片 | 最高（同类场景） | **能，且最划算** | 照它的「分层 + 折射 + 阈值冷却」重做，成本可控 |
| B Epic 三层白水 | 高（方法论） | **能搬方法论**，不能搬 Niagara | 拿来定分层和优化顺序，不搬它的 130 万粒子 |
| C threejs-particle-fluids | 高（真流体） | **不能搬** | 容器固定、1 万粒子就卡、不能自定义材质——和「玩家到处走 + Phase7 提交预算」直接冲突 |

**C 的排除是硬结论**，不是猜测：原文 limitations 明确写了容器不能动、笔记本 1 万粒子吃力、每粒子最多 64 邻居。LAAS 现在主线程已经 ~860 提交/帧、13ms 是绑定瓶颈，塞不进一个常驻流体求解器。

---

## 三、我现在的实现错在哪（分档）

**实测/代码事实：**
- `FootSplash.ts` 用 `PlaneGeometry` 相机朝向 quad + 软圆 alpha + 淡青色 + 自发光。
- 每次脚落 32 颗，抛物线弹道，落回水面即死。
- 涟漪只有法线扰动 + 波峰白沫。

**基于上游案例的推导（标推理链）：**
1. 圆形 billboard → 永远正对相机、侧看是圆片 → 对应 B 说的「Translucent 粒子糊成一片」+ A 说的 mesh 才有体积。
2. 淡青自发光 → 没有折射、不吃环境光 → 看起来是「发光白点」不是水。
3. 只有「水滴」一种形状，没有冠/水片/泡沫分层 → 对应 B 说的「只有细节没大尺度 = 不自然」和「只有泡沫没 splash = 婴儿爽身粉」的反面：只有 splash 没泡沫/冠，同样不像水。
4. 每次脚落都溅 → A 里明确有阈值 + 冷却，无差别触发会像「踩到哪都冒泡」。

**我的猜测（未验证，别当结论）：** 视觉上最刺眼的可能是第 2 条——自发光白点在浅色水面背景下对比度不对，读起来像粒子特效而不是水。

---

## 四、推荐路线（等你点头再动代码）

**方案 R1（推荐）：照绝地武士做法重做水花，不引入新库**
- 形状：小尺度 mesh 水片（程序化冠形/破碎片，几片就行），不再是圆 quad。
- 材质：折射/透射 + 环境反射，不要自发光；dithered masked 思路（项目已有 `?ablate` / TSL 惯例可套）。
- 分层：冠片（mesh）+ 小水滴（现有粒子缩小、去掉自发光）+ 水面泡沫贴片（复用涟漪高度场）。
- 触发：加强度阈值 + 冷却（A 的实测行为），别每步都溅。
- 成本：仍是一个 instanced draw，不破 Phase 7 提交预算。

**方案 R2（保守）：只改材质和水滴**
- 保留现有粒子结构，去掉自发光、改折射/环境光、缩小尺寸、加泡沫贴片。改动小，但真实感上限低。

**方案 R3（不推荐）：引入 threejs-particle-fluids**
- 见上表，硬冲突。除非你愿意为水花单独开一个固定小水池场景（那就不是「角色走到哪都能踏水」了）。

**默认不跑 A/B**（按你的规矩）。确认 R1 后我只做一版，截图给你目视对比上一版。

---

## 五、来源

- https://simonschreibt.de/gat/jedi-fallen-order-splishy-splashy
- https://80.lv/articles/working-with-niagara-fluids-to-create-water-simulations
- https://80.lv/articles/check-out-this-plugin-for-ue5-for-creating-water-smoke
- https://80.lv/articles/exploring-real-time-water-simulations-in-unreal-engine-5-8
- https://github.com/dgreenheck/threejs-particle-fluids （README / presets/liquids.ts / docs/limitations.md）
- three.js 官方 `webgpu_compute_particles.html`（MIT，当前粒子的算法源头）
