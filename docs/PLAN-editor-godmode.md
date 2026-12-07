# 实时地图编辑器（上帝模式）实施计划

> 状态：**已实施 v1**（2026-12-07）。实施记录与偏差见 §11。
> 作者：agent，2026-12-07
> 依据：本仓库实测代码 + UE5 放置模式惯例 + three.js 高度场拾取惯例（见 §9 出处）

---

## 1. 目标

按 G 进入"上帝模式"：角色冻结且无敌，鼠标指针可见，相机自由飞，左下角出资源面板，
左键往地形上摆资源；摆好的资源可再次点击提起重摆、按 Delete 删除。

**明确不做**（第一版）：地形雕刻、多选、成组、撤销树、物体碰撞体。

## 1b. 已确认取舍（2026-12-07 用户拍板）

| 项 | 决定 | 带来的工作量 / 风险 |
|---|---|---|
| 资源几何 | **直接复用真树**（不用简化代理） | 要先做一次技术验证（见 §6.4），核心是不走 `instanceVeg`，直接把 `PoolPart.make()` 的材质给 `InstancedMesh` 用；每物种只能取 **r2 远级几何**，r0 是 10 万三角的英雄树，2000 个实例扛不住 |
| 可见范围 | **所有人都看得到** | 服务器要落盘 props + ws 广播；服务器无鉴权 → 任何客户端都能改世界，这是已知取舍 |
| 无敌 | **服务器级 gm** | `src/server/index.mjs` 加 `{t:'gm'}`、`player.gm`、`damagePlayer` 跳过 |

---

## 2. 现状盘点：能直接复用什么

| 需要的能力 | 现有实现 | 复用度 |
|---|---|---|
| 自由飞行相机 | `src/client/freeFly.ts`（146 行，已在用） | 逻辑照抄，但**必须新写一份**，原因见 §3 |
| 屏幕坐标 → 地形点 | `src/shared/heightmap.js` 的 `heightAt(x,z)`（CPU 高度场） | 直接可用，射线步进即可 |
| 角色冻结 | `src/game/TerrafrontGame.ts:1138` `stepPlayer(me, moveInput, dt)`、`src/shared/movement.js` | 把 moveInput 归零 + 停发 input 即可 |
| 相机与角色解耦 | `game.setFreeCam(on)`（`freeFly.ts` 已在用这条） | 直接可用，`freeCam=true` 时不去写 camera.position |
| 实例渲染 | 项目大量使用 `InstancedMesh`（bulletHoles / enemyFleet / GalleryScene） | 直接可用 |
| HUD 层 | `index.html` 的 `#hud` 结构 + `debugPanel.ts` 建 DOM 的写法 | 照抄风格 |
| 启动预热惯例 | `bootUI` + `game.warmupWeapons()` 等 | 新管道要接进预热，否则首次放置会卡 |
| 权威 hp | `src/server/index.mjs:399` `damagePlayer` | 无敌必须在服务端加，见 §7 |

**关键限制（实测确认）**：散布植被（19 万棵树 / 45 万下层）走
`gpu/passes/Scatter.ts` → `vegetation/Forests.ts` 的 GPU clustered-Poisson + compact 间接绘制，
位置从不到 CPU，且 `compact` 列表每帧由视锥剔除 kernel 重建。
往里塞单个实例会破坏 kernel 假设 → **编辑器物体必须走独立渲染层**，不能混进散布管线。
另外 `AGENT.md` 红线有 "no CPU per-instance updates"，那是针对散布层的；
编辑器层数量上限 2000，CPU 改矩阵不算违规，但要在 STATUS.md 写清边界。

---

## 3. 为什么不改 `freeFly.ts`

`freeFly.ts` 同时被三处使用：F1 面板的"上帝模式"复选框、`hooks.flyCamEnabled`、
以及 `tools/probe-*.mjs` 的 headless 取证。它依赖 pointer lock 转视角。
编辑器需要的是**可见鼠标指针**（要点面板、要精确点地面）→ 两者输入模型互斥。
所以新写 `src/editor/EditorCam.ts`，进入/退出时与 freeFly 互斥（进入时 `freeFly.enabled=false`，
退出时还原进入前的值），`freeFly.ts` 一行不改。

---

## 4. 键位表

| 输入 | 行为 | 备注 |
|---|---|---|
| `G` | 进出上帝模式 | KeyG 全项目未被占用（已 grep 确认） |
| `右键拖拽` | 转相机（yaw/pitch） | 不锁指针，光标可见 |
| `W/A/S/D` | 水平面位移（沿 yaw 方向） | 不含俯仰，符合"升降另给"的直觉 |
| `Shift` / `Ctrl` | 升 / 降 | 世界 Y 轴，不随视线倾斜 |
| `滚轮` | 相机速度 ±（×1.15/格，1–200 m/s） | 屏幕角标显示当前速度 |
| `左键` | 放置 / 选中提起 | 有选中物体时点空地 = 落地 |
| `Delete` | 删除选中 | 也可删悬停物体 |
| `PageUp` / `PageDown` | 朝向 ∓15°（按住连续转） | 用户原话"翻页键控制资源朝向" |
| `Esc` | 取消选中 / 退出模式 | 先取消选中，再退出 |
| `N`（可选） | 贴地倾斜开关 | 默认关：竖直摆放 |

UE5 的惯例对齐：右键+WASD 漫游、Q/E 升降、End 落地、Delete 删除、Alt 拖动复制。
本方案保留其形，只是按用户指定把升降换成 Shift/Ctrl、朝向换成翻页键。

---

## 5. 模块划分

新增（全部在 `src/editor/`，不污染现有目录）：

```
src/editor/EditorMode.ts     // 状态机：enter/exit、互斥 freeFly、HUD 切换、键位路由
src/editor/EditorCam.ts      // 自由相机：右键转、WASD 平移、Shift/Ctrl 升降、滚轮调速
src/editor/GroundPick.ts     // 屏幕 → 地形点（射线步进 + 二分细化）
src/editor/PropCatalog.ts    // 资源表：kind → {几何, 材质, 半径, 高度, 中文名}
src/editor/PropWorld.ts      // 放置物数据 + InstancedMesh 批次 + 拾取/删除/提起
src/editor/PropPanel.ts      // 左下角 DOM 面板
src/editor/HouseBuilder.ts   // 程序化木屋（项目里目前没有房子）
src/editor/PropStore.ts      // localStorage 存取 + JSON 导入导出
```

改动（尽量小）：

| 文件 | 改动 |
|---|---|
| `src/game/TerrafrontGame.ts` | 新增 `setEditFrozen(on)`：冻结时 `moveInput` 归零、跳过 `stepPlayer`/开火/换枪/换弹，`net.sendInput` 发零位移；返回 `net` 引用给编辑器层 |
| `src/main.ts` | 建 `EditorMode`、接 `game.setEditFrozen`、把编辑器管道接进 boot 预热 |
| `index.html` | 加 `#editor` 与 `#editor-props` 两个层（样式沿用现有 CSS 变量） |
| `src/server/index.mjs` | 仅阶段 4：`{t:'gm'}` + `damagePlayer` 跳过 gm 目标 |

---

## 6. 三个核心算法

### 6.1 屏幕 → 地面点（`GroundPick.ts`）

不用 `Raycaster` 打地形网格：CDLOD 网格每帧换 LOD，顶点插值与 `heightAt` 有细微差，
打网格会随相机远近抖动。改为对**高度场函数**求交：

1. `raycaster.setFromCamera(ndc, camera)` 得射线。
2. 从 `t=1 m` 起，步长 `max(0.5, t*0.02)` 前进（近处细、远处粗），上限 400 m。
3. 每步比较 `ray.y` 与 `heightAt(x,z)`：由正变负 → 区间内二分 8 次 → 命中点。
4. 射线朝上或全程在地面之上 → 返回 `null`，ghost 变红不可放。
5. 命中点 `y += 0.02` 防微陷（网格插值误差量级）。

单次成本 ~100 次 `heightAt`（内存数组查表），每帧 1 次，可忽略。

### 6.2 拾取（`PropWorld.pick`）

不对几千个高模做 `intersectObjects`。每个放置物登记一个**包围圆柱**
`(x, z, radius×scale, height×scale)`，做射线-竖直圆柱解析求交，取最近的。
2000 个圆柱的解析测试 ≈ 0.1 ms，可一帧一次。选中物换 emissive 描边（材质加 `emissive` 提亮）。

### 6.3 渲染批次

每种 kind 一个 `InstancedMesh`（容量 256，满了重建 512，以此类推）：

- 几何：程序化生成，低模（每资源 200–2000 三角）；树干用 `TubeMesh`，石头用变形二十面体，房子用盒体拼。
- 材质：`MeshStandardNodeMaterial`，颜色/粗糙度按资源，树皮可复用 `VegLibrary` 的 `barks` 纹理图集（若接口不便则用程序化色块，视觉降一档）。
- `castShadow = true`（编辑器物体必须投影，否则悬浮感）。
- 旋转/缩放写在 `setMatrixAt` 后 `instanceMatrix.needsUpdate = true`。

> 坑（已记录进风险）：每种新材质 = 一条新 pipeline，WebGPU 首帧编译 100–200 ms。
> 6 类资源 × 1 材质 = 6 条，必须在 boot 里预热一次（照 `warmupFx` 的写法：先离屏放 1 个实例再移除），
> 否则用户第一次点面板会卡半秒。

### 6.4 复用真树：待验证的技术假设（必须先跑通再动 UI）

`VegLibrary.ts` 的 `VegPool` 每层是 `PoolPart[]`：`{ geo, tris, make(), castShadow, key?, consts? }`。
`make()` 造的是普通 `MeshStandardNodeMaterial`；实例变换是在 **swappable 的 `instanceVeg()`**
里后挂上去的（`positionNode` / `castShadowPositionNode` / `maskNode` 全在那一层）。
`Forests.ts:700` 调用顺序印证：先 `p.make()`，再 `instanceVeg(mat, {bufA, bufB, compact, …})`。

**假设**：只要不调用 `instanceVeg`，`make()` 出来的材质可以直接挂到 `InstancedMesh` 上，
three 的 InstancedMesh 会在节点材质里自动乘 `instanceMatrix` → 得到和散布植被同一套着色。
**风险点（三条，都要实测）**：
1. 材质可能读 `gbase` 这个 per-geometry 顶点属性（P313 用来传 compact 区域起点）。
   InstancedMesh 路径下它没有意义，但属性缺失 = 着色器报错。需要在 `geo.clone()` 时补一个 `gbase=0`。
2. `PoolPart.consts`（`rmoss`/`rtone`/`wdim`/`petc`）是逐顶点常量属性，克隆几何时必须一并复制。
3. 纹理图集（`atlases` / `barks`）在 `buildVegLibrary()` 内部生成并闭包进 `make()`；
   编辑器层必须拿到 **同一个 `VegLib` 实例**，不能二次构建（会重新烘焙 13 s）。

**验证方法**：`tools/probe-vegstandalone.mjs` —— headless 取一个 species 的 r2 几何 + 材质，
做成 3 个实例的 InstancedMesh 放在出生点前 5 m，截图 + 采样像素非空即为通过。
不通过则退回"简化代理"，但先按通过做。

**三角预算**：先读 `pools[].trisR2` 实际值再定每物种上限；
若单棵 r2 > 8000 三角，则 2000 个实例 = 1600 万三角，超预算 → 限到 300 棵或退 r2 的更粗变体。

---

## 7. 无敌怎么才算真无敌

分两档，别混为一谈：

- **客户端冻结**（P1，必做）：停止预测移动、停止发 input、屏蔽本地开火与换枪 → 角色站住不动。
  服务器按 0 输入衰减速度，位置校正不会拉回，因为本来就没动。
  **但这只是"不动"，不是"不死"** —— 别的玩家/敌人照样能打你。
- **服务端 gm**（P4，可选但建议做）：`{t:'gm', on:true}` → `player.gm = true`；
  `damagePlayer()` 里 `if (target.gm) return;`；顺带跳过水中窒息/摔落致死。
  单人编辑时可不做；有第二个人在房间里就必须做。

**示例：** 一个人开编辑器摆房子，另一个人把它当靶子打 —— 不做服务端 gm，编辑者会真死，
而且死亡会清空输入、触发重生位移，编辑器相机瞬间跳到出生点。这是必须防的。

---

## 8. 阶段与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| **E0**（新增，前置） | 验证 §6.4：真树材质脱离 `instanceVeg` 能否直接给 `InstancedMesh` | 探针截图非空、3 实例着色正常、三角数在预算内。**不通过就回来找你改方案** |
| **E1** | `EditorCam` + `EditorMode` + 冻结 + `G` 开关 + 光标 + 隐藏 HUD | headless 探针：`G` 后 `camera.position` 随 WASD 变化、角色坐标不动、光标可见 |
| **E2** | `GroundPick` + `PropCatalog`（真树 r2 几何）+ ghost 预览 + 左键落地 | 截图：地形上出现 3 棵树，位置与鼠标落点一致，外观与散布树同款 |
| **E3** | 拾取 / 提起 / 删除 / 翻页转向 / 左下角面板 | 探针：放 3 删 1 → instance count 2；转向后实例矩阵 yaw 变化 |
| **E4** | `HouseBuilder`（木屋，项目原本没有）+ 面板缩略图 + 本地暂存 | 木屋落地无浮空；缩略图能认出类型 |
| **E5** | 服务器：`/api/props` 落盘 + ws `props` 广播 + `{t:'gm'}` 无敌 | 双客户端同看同改：A 放 → B 1 秒内出现；A 开 gm 后被打血不掉 |
| **E6**（收尾） | 存档版本号/迁移、数量上限提示、`STATUS.md` 回写、`AGENT.md` 补一节编辑器规则 | 刷新/重启服务器后地图完整恢复 |

每个阶段结束：`npm run build` → `node tools/run-probe.mjs 180 node tools/probe-editor.mjs` → 回写 `STATUS.md` → git commit。
新增探针 `tools/probe-editor.mjs`，沿用项目现有的 headless WebGPU 启动配方。

---

## 9. 风险与取舍

1. ~~美术档次~~ **已定：复用真树**。代价是 E0 的验证风险：如果 `make()` 材质离不开 `gbase`
   或纹理闭包，就要退回代理几何，届时会先告诉你，不会硬改 `instanceVeg` 把散布层搞坏。
2. **物体不参与碰撞**：放一堵墙挡不住人。第一版不做，因为碰撞表是"烘焙 bin"（`public/terrain/laas-obstacles.bin`），运行时改它要走服务器重烘焙。
3. ~~多人一致~~ **已定：服务器持久化**。需要接受的现实：无鉴权，谁都能改；两个人同时拖同一个物体时以先到服务器的为准（last-write-wins，不做冲突合并）。
4. **地形匹配**：CDLOD 是插值网格，物体底边可能露 1–2 cm 缝，用 0.02 抬升 + 底部加 0.15 m 埋深可消。
5. **水面判定**：`heightAt < waterAt` 时应禁止落地（否则树插进湖底），`PropCatalog` 里按资源给"可入水"标志（石头可，树不可）。
6. **三角预算**：真树 r2 × 上千实例是这次最大的性能风险，E0 就要量出来，不等到 E3 才发现掉帧。

---

## 10. 出处（外部依据）

- UE5 放置模式与视口漫游惯例：Epic 官方快捷键指南 + UE5 速查（右键+WASD、Q/E 升降、End 落地、Delete、Alt 拖动复制）。
- three.js 编辑器常规做法：`Raycaster.setFromCamera` → NDC 换算 → 与地面求交；ghost 预览跟鼠标；localStorage 存档。
- 高度场拾取必须走"射线步进 + 二分"，不能用水平面求交（山坡上的水平面交点会偏出几十米）。

---

## 11. 实施记录（2026-12-07，v1）

**E0 结论（当时的最大未知）**：`PoolPart.make()` 材质**可以**脱离 `instanceVeg` 直接挂
`InstancedMesh`。证据：`instanceVeg()` 才引入 `gbase` 顶点属性与 compact 列表读取，材质工厂
本身只闭包纹理与常量。实测目录三角数：云杉 3628 / 松 1832 / 山毛榉 1800 / 白桦 1816 /
喀斯特 1076（R2 级），灌木偏贵（榛丛 14606）——放灌木比放树更吃预算，已记录。

**与计划的偏差**（都写进了 STATUS P360）：
1. **固化不是导出 JSON 完事**：服务器 `POST /api/props` 内联跑
   `tools/bake-props-obstacles.mjs`，并把 JSON 同时写 `public/` 与 `dist/`（静态 handler
   只服务 dist）。原计划"导出 JSON + 另跑一次烘焙"多了一步人工操作。
2. **碰撞是第二张表**（`fixed-props-obstacles.bin`），不是往 `laas-obstacles.bin` 里追加：
   重跑 `bake-obstacles.mjs` 会整体覆盖，追加必丢；`obstacles.js` 新增 `appendObstacles()`
   合并 + 重建 broadphase。
3. **房子/栅栏的碰撞是近似**：障碍表只有锥形胶囊和椭球两种原语，盒体只能压成椭球（角丢失）。
   blockout 可接受，若要精确需加第三种原语（未做）。
4. **编辑层与固化层不共存于同一次会话**：本次会话摆的东西在 `PropWorld`（InstancedMesh），
   固化后由 scatter 在**下次启动**接管。同一会话里两者不会重复绘制。

**验收**：`npm run probe -- 300 node tools/probe-editor.mjs`。实测：目录 16 项、云杉
3628 tris；`G` 后角色位移 0.000 m、相机 9.6 m；放置 3 个后像素差 4.48 %（另一轮 5.95 %）；
固化后重启 `veg.fixed = 2`（房子无 scatter class 被跳过）、`veg.trees` 90894 → 90895。

**未做（下一轮候选）**：删除已固化物体（要先把它"载入"回编辑层，会与 scatter 短暂重叠）、
撤销/重做、多选与成组、地形雕刻、`?ablate=veg` 下的真实替代方案。

## 12. 已固化物体的再编辑（2026-12-07，v2，方案 B）

固化物体进了 scatter 的实例缓冲后，CPU 侧没有"这一棵"的句柄 —— 批次是整体上传的，
没有按实例删除的入口。所以"点得到、拖得动"必须换一次启动方式，这也是选 B 的原因。

**启动开关**：`?props=edit`
- TerrainScene：`runScatter(..., [])`，`veg.fixed` 记 0；
- main.ts：`loadFixedPropRecords()` 把**全部**记录（含没有 veg class 的房子）装进
  `editor.world`；玩家点「进入战场」后自动 `enter()`；
- main.ts 同时跳过 `appendObstacles(fixed-props-obstacles.bin)`：那份表对应的是**旧布局**，
  装进来会让本次会话删掉的物体仍然挡路。固化时重烘焙，下次普通启动再合并。

**入口**：普通启动下，左下角出现「编辑固化布局 (N)」（N = 磁盘上的记录数）；点了就带参数重载。
编辑启动下该按钮变成「回到游戏渲染」，有未固化改动会 confirm。

**固化**：编辑启动 → 以 `world` 为准整份写盘（可删可改）；普通启动 → 先读磁盘旧记录再合并，
否则会把上一次的布局整份覆盖掉（这是修复的一个真实数据丢失风险）。固化成功后编辑启动会在
1.2 s 后自动回普通渲染。

**顺带修的**：`loadFixedProps` 会丢掉没有 veg class 的记录，所以固化过的房子在普通启动里
是"看不见的碰撞体"。现在这些记录交给 `bakedExtras` 只读层（同几何、同材质、不可点、不进固化）。

**验收**：`probe-editboot.mjs`（装载 3 个 → veg.fixed 0 → 删 1）、
`probe-baked-door.mjs`（普通启动 veg.fixed=2 + 按钮计数）、
`probe-bake-merge.mjs`（普通启动固化 2→3 不删旧）、
`probe-bake-roundtrip.mjs`（编辑启动删 1 → 固化 → 自动回普通启动，file=2 / batch=1 / 建筑=1）。

## 13. 编辑时冻结敌人（2026-12-07，P365）

**为什么必须服务器做**：敌人（僵尸）是权威侧模拟的（`src/shared/enemies.js` 的
`stepEnemy` 在 `src/server/index.mjs` 的 `simulateEnemies` 里跑，分近/中/远三档步进），
客户端只是按快照插值。纯客户端"冻住"只能是让插值停在原地，一退出就跳回去，
而且冻结期间服务器照样算爪击 —— 那不叫冻结，叫看不到。

**实现**：`{t:'editorFreeze', on}` → 挂在 `player.editor` 上（跟 `gm` 同一个位置）。
`simulateEnemies` 开头 `isEditorFrozen()` 直接 return：尸体老化、补员、分档、转向、
爪击全部不跑；已经在挥、尚未落地的爪（`pendingMobHits`）**丢弃而不是延后**，
否则冻结几秒后解除，人会凭空挨一下。

**为什么按玩家存标志而不是模块计数**：玩家对象随 socket 死亡（`ws.on('close')`），
所以浏览器在编辑模式里被直接关掉也会自动解冻，不需要"再见"包 ——
这一点顺手补上了 §12 留下的时钟残留问题的同类风险（时钟是全局值，做不到）。

**影响面**：房间级。同一时刻只要有一个人开着编辑器，整个房间的敌人都停。
理由和借用时钟一致：只有一个世界。实测 `probe-freeze.mjs`
（459 只在线时进入，冻结期间 872 只位置最大位移 0.00 m / 1.5 s、新生成 0 只；
退出后 2.08 m / 1.5 s 恢复行走）。
