# 《亡者之夜：退潮》Agent 施工手册

> 版本：v1 · 2026-12-05
> 读者：接手本任务的 AI agent（以及人类协作者）
> 设计稿（**唯一需求源**）：`docs/design/operation_ebbtide_20261205_v4.md`
> 仓库：`D:\FastProjects\WebGPU\terrafront-laas`（Windows，PowerShell 5.1）

---

## 0. 怎么用这份文档

1. 先读本文件，再读设计稿 v4 的 §0–§4、§12–§15。**设计稿说"是什么"，本文件说"先做什么、做到什么算完"。**
2. 冲突裁决顺序：**设计稿 v4 > 本文件 > 旧代码注释 > 旧文档**。发现三者矛盾，先在 `STATUS.md` 记一条 Gotcha，再按设计稿改。
3. 任务 ID 形如 `T-1.3`（阶段.序号）。**一次只推进一个阶段**；阶段内的任务可以并行，但必须先过该阶段的 Gate 再进下一阶段。
4. 每完成一个任务：勾掉本文件 §10 的 checkbox → 在 `STATUS.md` 追加一行（做了什么/验证方式/遗留）→ 每个阶段结束提交一次 git。
5. 不允许"先写个大概，后面再补"。每个任务都写了验收方式，**验收不通过就等于没做**。

---

## 1. 事实基座

### 1.1 仓库是什么

LAAS WebGPU 世界引擎（程序化 4×4 km 地形、CDLOD、probe GI、Hillaire 天空、体积云）+ Terrafront 玩法层（房间服、四把枪、敌人、第三人称、昼夜、贴墙收枪）。本任务是在这套引擎上**新增一个海岛世界预设与一条 40–60 分钟的单章 PVE 行动**，不改默认世界。

### 1.2 环境、端口、命令

| 项 | 值 |
|---|---|
| 游戏服务器 | `PORT=8791 node src/server/index.mjs`（**默认 8787 是废弃值，必须带 PORT=8791**） |
| vite dev | `npm run dev` → 5173，`/ws` `/api` `/health` 代理到 8791 |
| preview | `npm run preview` → 5174 |
| 类型检查 | `npm run typecheck`（`tsc --noEmit`） |
| 构建 | `npm run build` |
| 截图/对比 | `npm run shoot` / `npm run compare` / `npm run battery` |
| 探针 | 现有 `tools/probe-*.mjs`，默认打 **8791 的 dist 产物** |

**注意**：`vite build` **不查类型**，TSL 是运行时编译。build 通过 ≠ 没 bug；必须 `typecheck` + 截图/探针才算验证。

### 1.3 现有系统地图（改之前先读）

| 系统 | 位置 | 你要知道的 |
|---|---|---|
| 房间服 / 权威状态 | `src/server/index.mjs` | 30 Hz tick、命中、弹药、时钟、`/api/debug-settings` |
| 地形共享层 | `src/shared/terrain.js` | `PLAY_RADIUS = 470`、`waterLevel`、`terrainHeight` |
| 高度图数据 | `src/shared/heightmap.js` + `src/world/Heightfield.ts` | 烘焙文件在 `public/terrain/`，前后端共用 |
| 散布与上限 | `src/gpu/passes/Scatter.ts` | `TREE_CAP 600k` / `UNDER_CAP 700k` / `STONE_CAP 1.5M` |
| 植被/树种 | `src/vegetation/*`、`src/render/VegInstance.ts` | 6 树种 × 4 变体、impostor、hero 环 |
| 水 | `src/world/WaterSurface.ts`、`src/render/WaterMaterial.ts`、`src/gpu/passes/FlowRivers.ts` | 河道下切与水面 |
| 玩家/相机/武器 | `src/client/player.ts`、`src/client/input.ts`、`src/game/TerrafrontGame.ts` | 170 KB 的玩家主逻辑，别重写，只挂钩子 |
| 战斗规则 | `src/shared/combat.js`、`src/shared/weapons.js` | 伤害/穿透/弹药，服务端权威 |
| 敌人 | `src/shared/enemies.js`、`src/server/index.mjs` | 现有刷怪环、追击、命中体 |
| 雾/边界 | `src/render/PostStack.ts` | 边界雾按 `PLAY_RADIUS` 算 |
| 质量档 | `src/shared/quality.js` | 分档与预算 |

### 1.4 必须沿用的常量

| 常量 | 现值 | 本作用法 |
|---|---|---|
| `PLAY_RADIUS` | 470 | **不动**；海岛用独立的 `islandRadius`，通过海岸判定限制，不改这个全局值 |
| `TREE_CAP` | 600,000 | 不动（目标放置 48 万，够） |
| `UNDER_CAP` | 700,000 | **改到 1,500,000**（目标 1.4M） |
| `STONE_CAP` | 1,500,000 | 不动（目标 1.35M） |
| 海平面 | 142 | 不动 |

### 1.5 现在**还不存在**、必须新建的东西

`?world=` 参数与世界预设切换、`island` 地形数据与烘焙文件、海岛海岸判定、行动阶段机（director）、尸潮分级渲染（L1–L3）、闸口/船、村庄套件、NPC、部署物、执灯者、结算与军衔。

> 别假设它们"应该有"。开工第一步是 grep 确认，不存在就新建，命名按 §4 的文件地图。

---

## 2. 硬约束（违反即返工）

1. **不碰默认世界**：`?world` 缺省仍然是现在的 LAAS；`laas-heightmap.bin` 一个字节都不改；新资源独立命名。
2. **零外部资产**：不下载贴图/模型/音频；一切程序化或仓库内已有。
3. **海岛必须能单独跑**：`npm run dev` 后 `http://localhost:5173/?world=island` 直接进岛，不依赖先玩默认图。
4. **性能底线**：1080p、目标机 60 fps；死守段 ≥55 fps；同屏 700 实体的三角形 ≤250k。
5. **不做**：载具（船除外）、游泳、攀爬、自由建造、室内多层、全程配音、PvP。
6. **完全 PVE**，友伤默认开启（新兵难度可关）。
7. **一局 40–60 分钟**（标准 54），船冲出海口即结算，**没有第二章**。
8. **尸潮锁 700 可见 / 120 全 AI**；1000+ 只作为高配档备注，不写进验收。
9. **岛上没有 41 号、没有地下设施、没有核弹、没有普洛米休斯**；Boss 只有执灯者；感染没有"昼伏夜出 / 伤口发亮"。
10. **所有新文案用中文**，与现有 UI 风格一致；代码注释中英混排可以，但同一文件内保持一致。
11. **任何写文件的脚本**：PowerShell 5.1 读无 BOM 的 UTF-8 `.ps1` 会按 ANSI 解析，中文必炸。脚本保持纯 ASCII，数据放 UTF-8 文件，用 `[IO.File]::ReadAllText(path,[Text.Encoding]::UTF8)` 读写。
12. **破坏性操作先备份**（删文件、改 cap、改默认世界），并在 `STATUS.md` 记一行原因。

---

## 3. 数据契约

新建的数据一律放 `src/shared/`，前后端同时 import；**不要**把坐标写死在客户端。

### 3.1 IslandProfile

```ts
// src/shared/island.js（JS，跟现有 shared 层一致）
export const ISLAND = {
  id: 'island',
  seaLevel: 142,
  // 海岸：椭圆半轴 + 角向谐波（与 tools/island_map_v4.py 同参数）
  shore: { a: 1800, b: 1600, harmonics: [[3, 0.040, 0.7], [5, 0.022, -1.1], [7, 0.014, 2.4]] },
  // 主河：控制点（Catmull-Rom 加密后使用），t=0 村坞 → t=1 口外
  river: { pts: [[0,-20],[-20,-90],[40,-160],[70,-240],[28,-285],[-30,-335],[-72,-405],[-40,-472],[30,-532],[62,-600],[30,-680],[-40,-762],[-82,-852],[-40,-952],[40,-1052],[72,-1162],[40,-1272],[0,-1382],[0,-1500]],
           halfWidth: { dock: 6, gate: 9, mid: 13, estuary: 33, mouth: 55 },
           bed: { dock: 2.2, gate: 0.8, mid: -2.5, estuary: -6, mouth: -11 } },
  // 西南潮汐汊：与主河连通，渡口段有浅滩（可涉水）
  creek: { pts: [[-1780,-1120],[-1500,-980],[-1250,-880],[-1000,-800],[-820,-720],[-680,-660],[-560,-630],[-420,-640],[-260,-650],[-120,-640],[20,-625],[62,-616]],
            halfWidth: 22, bed: -1.1, fordAt: 0.55 },
  poi: [ /* 见 3.3 */ ],
  corridors: [ /* 5–6 条，见 3.3 */ ],
  spawn: { boat: [0, -600], village: [0, 0], gate: [4, -262] },
  budget: { trees: 480000, understory: 1400000, stones: 1350000, grassLeaves: 1000000 },
};
```

### 3.2 Operation（阶段机）

```ts
// src/shared/operation.js
export const PHASES = [
  { id: 'insert',   t0: 0,  t1: 3,  objective: 'beachhead' },
  { id: 'village',  t0: 3,  t1: 8,  objective: 'reach_village' },
  { id: 'fuel',     t0: 8,  t1: 16, objective: 'fetch_diesel' },
  { id: 'power',    t0: 16, t1: 21, objective: 'repair_generator' },
  { id: 'rescue',   t0: 21, t1: 29, objective: 'escort_villagers' },
  { id: 'radio',    t0: 29, t1: 35, objective: 'hold_radio' },
  { id: 'fortify',  t0: 35, t1: 39, objective: 'deploy_defenses' },
  { id: 'holdout',  t0: 39, t1: 47, objective: 'survive_waves' },
  { id: 'escape',   t0: 47, t1: 54, objective: 'river_escape' },
];
export const CLOCK = { startGameMin: 1050 /* 17:30 */, gameMinPerRealMin: 4 };
export const WAVES = [ { at: 39, count: 40 }, { at: 41.5, count: 55 }, { at: 44, count: 70 }, { at: 46, count: 90 } ];
```

阶段推进由服务端时钟驱动，客户端只读快照；**不要**在客户端算时间。

### 3.3 POI 与走廊

| id | 名称 | 相对村坐标 | 用途 |
|---|---|---|---|
| `village` | 松溪村 | (0, 0) | 中枢：NPC、补给、船坞、死守战场 |
| `insert` | 南湾河口 | (0, −600) | 登陆点、红树林教学 |
| `gate` | 老闸口 | (4, −262) | 开闸、闸房防守 |
| `lumber` | 西坡林场 | (−740, −16) | 柴油、工具箱 |
| `radio` | 北岭中继站 | (0, 1040) | 发报、不朽者登场 |
| `lighthouse` | 东崖灯塔 | (960, 30) | 可选支线、结尾灯亮 |
| `mangrove` | 红树林渡口 | (−560, −630) | 可选支线、涉水点 |

走廊 5 条：北岭→村、西南→闸口、河口→村、东崖→村、西北→北坡。每条是样条 + 宽度 + 压力系数，供 director 选路。

### 3.4 尸潮预算

```ts
{ total: 700, fullAI: 120, sleepy5Hz: 180, sleepy2Hz: 400,
  lod: { l0: 60, l1: 180, l2: 260, l3: 200 }, drawCallsMax: 12 }
```

### 3.5 进度与存档

`localStorage`：军衔、职业等级、解锁、统计；13 位档案码（6+6 加 `-`）；**单局最多记 3,000 经验**。

---

## 4. 文件地图

| 路径 | 类型 | 用途 | 阶段 |
|---|---|---|---|
| `src/shared/island.js` | 新增 | IslandProfile、POI、走廊、海岸/河道采样函数 | M0 |
| `src/shared/operation.js` | 新增 | 阶段表、波次、目标 schema | M0 |
| `src/shared/classes.js` | 新增 | 5 职业、技能、解锁 | M3 |
| `src/server/director.mjs` | 新增 | 阶段机、压力预算、波次调度、胜负 | M2 |
| `src/server/horde.mjs` | 新增 | L3→L0 升层、空间哈希、休眠体 | M3 |
| `src/server/boat.mjs` | 新增 | 船、闸门、河道突围 | M5 |
| `src/client/village.ts` | 新增 | 村庄套件、盒碰撞、灯光 | M2 |
| `src/client/npc.ts` | 新增 | 16 村民、4 NPC、护送 | M2 |
| `src/client/hordeRenderer.ts` | 新增 | 实例化尸潮、LOD、剪影 | M3 |
| `src/client/boat.ts` | 新增 | 船体、机枪位、尾浪 | M5 |
| `src/client/operationUi.ts` | 新增 | 简报、目标、Ping、结算 | M2 |
| `src/world/IslandTerrain.ts` | 新增 | 海岸 SDF、河道/汊下切、烘焙接入 | M0–M1 |
| `public/terrain/island-heightmap.bin` | 新增 | 4096² 高度 + 2048² 水面 | M0 |
| `tools/bake_island.mjs` | 新增 | 从 IslandProfile 烘 heightmap | M0 |
| `tools/verify_island.mjs` | 新增 | 连通性/面积/POI 距离自动校验（附录 A） | M0 |
| `src/shared/terrain.js` | 改 | 增加 `islandHeight()`，**不改** `PLAY_RADIUS` | M0 |
| `src/gpu/passes/Scatter.ts` | 改 | `UNDER_CAP 700k → 1.5M`；按核心区/外环权重散布 | M1 |
| `src/render/PostStack.ts` | 改 | 边界雾从"圆盘"改为"海岸判定" | M1 |
| `src/main.ts` / `src/game/TerrafrontGame.ts` | 改 | 读 `?world=`，装载 island 场景 | M0 |
| `src/server/index.mjs` | 改 | 房间按 world 初始化、接 director | M2 |

---

## 5. 阶段计划

> 估时是单人全职的**工作日**，不含验收返工。每个 Gate 不过，不许进下一阶段。

### M0 · 地基（3 天）

**目标**：`?world=island` 能进一张空岛，地形/水位/边界正确，其余系统一律未接。

- `T-0.1` 读 `src/shared/terrain.js`、`src/shared/heightmap.js`、`src/world/Heightfield.ts`，写 10 行笔记到 `STATUS.md`：高度图怎么加载、`PLAY_RADIUS` 被谁用、边界怎么裁。**验收**：笔记里能指出"改哪里会让默认图也变"。
- `T-0.2` 新增 `src/shared/island.js`，把 §3.1 的数据落地，导出 `islandHeight(x,z)`、`islandShore(x,z)`、`riverDistance(x,z)`。
- `T-0.3` 新增 `tools/bake_island.mjs`：从 profile 生成 4096² 高度 + 2048² 水面，写 `public/terrain/island-heightmap.bin`。**验收**：文件生成，峰值海拔 230±8 m，陆地占比 88–92%。
- `T-0.4` 接世界预设：`?world=island` 时加载 island 数据、把边界从圆盘换成海岸判定、海平面用 142。缺省行为逐帧不变。**验收**：`?world=island` 进岛能走能掉进水里；`/` 与改前逐像素对比无差异（用 `npm run compare`）。
- `T-0.5` 新增 `tools/verify_island.mjs`（附录 A），跑通并输出报告。**验收**：4 项检查全绿。

**Gate M0**：typecheck 通过；两个世界都能进；verify_island 全绿；`git commit`。

**风险**：高度图分辨率与显存；边界雾耦合 `PLAY_RADIUS`。

---

### M1 · 海岛成立（8 天）

**目标**：地形、海岸、植被、海面、河道、潮汐汊全部到位，跑图不空。

- `T-1.1` 海岸带：断崖（北/东）/沙滩（南/西）/红树林（西南）三段材质与碰撞，10 m 内不露裸地。**验收**：沿岸走一圈截图，无"光板沙"、无悬空海岸。
- `T-1.2` 海面：独立 Gerstner 海面 + 岸边泡沫 + 深浅吸收；与河道水位在河口衔接。**验收**：河口截图，水面无 Z-fighting、无断层。
- `T-1.3` 河道：按 profile 下切主河（12→110 m 宽，2.2 m 深），接入 `FlowRivers`，闸口处做水位差 1.5 m。**验收**：船样条能从村坞一路开到口外，不搁浅、不穿岸。
- `T-1.4` 潮汐汊：与主河连通，渡口段 −0.25 m 浅滩可涉水；两岸红树林。**验收**：徒步从渡口北岸涉水到南岸，不掉进深水。
- `T-1.5` 植被：核心区（2.6 km²）满密度 + 外环（5.6 km²）25%，红树林第 7 树种 4 变体、芦苇/海滩草、礁石/海蚀柱。`UNDER_CAP → 1.5M`。**验收**：村里近景与默认图肉眼无差；总放置 48 万树 / 1.4M 下木；980 m 视野稳定 60 fps。
- `T-1.6` 跑图测时：村→灯塔→村 ≤12 分钟（步行），村→中继站 ≤9 分钟。**验收**：秒表实测，超时先加捷径不加移速。

**Gate M1**：60 fps@1080p（目标机）；`verify_island` + 目视两项都过；截图存档到 `.shots/island/`。

---

### M2 · 村子活着（8 天）

**目标**：村庄、16 村民、4 NPC、阶段机骨架，前 21 分钟能跑通。

- `T-2.1` 村庄套件：7 栋房 + 教堂 + 船坞 + 发电机 + 路障，盒碰撞，夜里窗户透光。**验收**：能进每栋房，不卡门框。
- `T-2.2` NPC：村长/医生/军需官/船老大各 1，村民 16；对话、跟随、进教堂、登船四条行为。**验收**：16 人全部能带到教堂并登船。
- `T-2.3` 阶段机：`director.mjs` 按 §3.2 推进，服务端权威，客户端只读；HUD 显示当前目标与倒计时。**验收**：从 0 到 21 分钟无人工干预跑通，阶段不跳、不回退。
- `T-2.4` 取油/通电/搜救三段交互：`reach`/`interact`/`escort` 三种目标类型。**验收**：每段失败可重试，不软锁。

**Gate M2**：21 分钟骨架跑通；掉线重连回到原阶段；16 村民不卡地形。

---

### M3 · 打得动（10 天）

**目标**：5 职业、5 类敌人、700/120 尸潮、命中与倒地。

- `T-3.1` 职业：步枪/医务/工程/狙击/火焰，各 1 主动 + 1 被动；4 人各选 1。**验收**：5 个职业的独占动词都能改变局面（不是 +10% 伤害）。
- `T-3.2` 敌人：食尸鬼（会复活）、猎犬、深蓝、不朽者（TX-1 穿甲）、石像鬼（Garg）。**验收**：每类有可辨认的应对方式；不朽者必须打弱点。
- `T-3.3` 尸潮分级：700 实体 / 120 全 AI / 180@5Hz / 400@2Hz；L3→L2→L1→L0 升层；剪影可命中。**验收**：同屏 700 时 draw ≤12、三角形 ≤250k、≥55 fps；没有"打中却穿模"。
- `T-3.4` 倒地/救援/团灭：60 秒流血、医务兵 2.5 秒、新兵检查点。**验收**：四人全倒→按难度走检查点或重开。
- `T-3.5` 声音系统：枪声/爆炸/发电机计入噪声半径，驱动 `pressure`。**验收**：消音 vs 连射，尸群响应明显不同。

**Gate M3**：4 人完整打到死守；120 活跃不崩；typecheck + 探针通过。

---

### M4 · 守得住（7 天）

**目标**：布防、四波、执灯者。

- `T-4.1` 部署物：机枪塔、路障、地雷、照明弹，10 个槽位，可被拆、可修。**验收**：第三波能感到"布防有用"。
- `T-4.2` 四波：40/55/70/90，间隔 60 秒，第四波混深蓝 + 执灯者。**验收**：波次表与服务端一致，不靠客户端刷怪。
- `T-4.3` 执灯者：25,000 HP、身体减伤 80%、灯笼弱点、打灭硬直 20 秒、追"最亮的人"。**验收**：有明确输出窗口；不会卡地形。
- `T-4.4` 光/声规则：探照灯、枪口焰、照明弹都计入"亮度"，反向驱动 Boss 仇恨。**验收**：关灯能甩掉它，开灯会被追。

**Gate M4**：死守段 ≥55 fps；Boss 战不软锁；团灭可重开。

---

### M5 · 走得掉（6 天）

**目标**：装船、开闸、1.3 km 河道突围、结算。

- `T-5.1` 船：4 座、2 机枪位、800 hp、6 m/s（冲刺 8）、上船/落水拉回。**验收**：四人上船不打架，落水 2 秒回船边。
- `T-5.2` 闸口：90 秒开闸、闸房可守、水位差表现。**验收**：不开闸船出不去。
- `T-5.3` 突围：船沿样条走 1.3 km，两岸尸潮追船，深蓝涉水，最后 100 m 开阔水面。**验收**：全程不搁浅、不穿岸、不掉队。
- `T-5.4` 结算：出海即结算，军衔经验（单局上限 3,000）、统计、灯塔灯亮两下的收尾镜头。**验收**：结算面板数据与服务端一致。

**Gate M5**：完整 54 分钟闭环；船能出海；结算不出错。

---

### M6 · 能重玩（6 天）

**目标**：支线、随机、平衡、性能收尾。

- `T-6.1` 支线 5 个（每局抽 2）：红树林药品、林场武器箱、灯塔日志、地窖村民、河口电池。**验收**：支线不阻断主线，奖励有感知。
- `T-6.2` 三条可重玩路线（北坡/西脊/东崖外环），每局随机 1–2 个可选点。**验收**：连续三局路线不完全一样。
- `T-6.3` 平衡：普通难度四人通关率 ≥55%，平均 45–55 分钟。**验收**：20 局采样。
- `T-6.4` 性能：低配 30 fps 档、`quality.js` 分档、draw call 预算复核。**验收**：两档都能玩。

**Gate M6**：三局不重复；通关率达标；无软锁。

---

### M7 · 收尾（4 天）

- `T-7.1` 错误处理：掉线、房主退出、加载失败、WebGPU 不可用，各有明确提示。
- `T-7.2` 回归：默认世界逐项对比（地形/植被/水/雾/性能）无变化。
- `T-7.3` 文档：`README.md` 增加"海岛模式"一节；`STATUS.md` 写清当前状态与下一步。
- `T-7.4` 打包验证：`npm run build` → `PORT=8791 node src/server/index.mjs` → 浏览器实测全流程。

**Gate M7**：干净环境从零跑通；默认图零回归。

---

## 6. 验收基线（写进 CI/探针）

| 指标 | 目标 | 检查方式 |
|---|---|---|
| 陆地面积 | 8.0–8.4 km² | `verify_island.mjs` |
| 峰值海拔 | 230 ± 8 m | 同上 |
| 主河连通 | 村坞→口外全通 | 同上（洪水填充） |
| 潮汐汊连通 | 海岸→主河全通，渡口可涉水 | 同上 |
| POI 距离误差 | ≤5% | 同上 |
| 帧率 | 1080p 60 fps；死守 ≥55 | `npm run battery` / 探针 |
| 尸潮 | 700 实体 / 120 AI / draw ≤12 | 服务端统计 + 探针 |
| 单局时长 | 40–60 分钟（标准 54） | 服务端时钟 |
| 通关率 | 普通 ≥55% | 20 局采样 |
| 类型 | `tsc --noEmit` 零错误 | `npm run typecheck` |

---

## 7. 每次收工固定动作

1. `npm run typecheck` 必须绿。
2. 改了前端 → `npm run build`；改了 `src/server` 或 `src/shared` → 重启 8791。
3. 截图/探针存档，路径写进 `STATUS.md`。
4. `STATUS.md` 追加：`[日期] T-x.y 完成 · 验证方式 · 遗留`。
5. 阶段结束：`git add -A && git commit -m "M1: island terrain"`。

---

## 8. 已知坑

- **PowerShell 5.1 编码**：无 BOM 的 UTF-8 `.ps1` 会按 ANSI 解析，中文字符串直接语法错误。脚本纯 ASCII + 数据文件 UTF-8。
- **`vite build` 不查类型**：TSL/材质错误只在运行时炸，必须 `typecheck` + 截图。
- **探针打的是 dist**：前端改完不 `build`，探针测的是旧包。
- **`PLAY_RADIUS` 是全局的**：直接改它会把默认图的边界雾一起改掉。海岛用独立判定。
- **heightmap 显存**：4096² 单张先上；海岸毛边再升 8192²，不要一上来就分块。
- **散布上限**：`UNDER_CAP` 不改到 1.5M，海岛下木会被截断，远看像秃地。
- **实体≠AI**：700 里只有 120 会追；宣传口径和 UI 都不要说"700 个 AI"。
- **别用 `git checkout --` 清理实验**：会连别人的改动一起回滚，先 `git stash`。

---

## 9. 术语

| 词 | 含义 |
|---|---|
| 核心区 | 村—闸口—河口—林场三角，约 2.6 km²，满密度 |
| 外环 | 北坡/西脊/东崖，约 5.6 km²，25% 密度 |
| 溺谷 | 被海水淹没的河谷，本作指河口以下 60–110 m 宽的水道 |
| 潮汐汊 | 西南那条通到主河的红树林水道，渡口段可涉水 |
| 执灯者 | 唯一 Boss，追"最亮的人" |
| Gate | 阶段出口条件，不过不许进下一阶段 |

---

## 10. 阶段状态

- [ ] M0 地基
- [ ] M1 海岛成立
- [ ] M2 村子活着
- [ ] M3 打得动
- [ ] M4 守得住
- [ ] M5 走得掉
- [ ] M6 能重玩
- [ ] M7 收尾

---

## 附录 A · `tools/verify_island.mjs` 规范

输入：`public/terrain/island-heightmap.bin` + `src/shared/island.js` 的 profile。输出：控制台表格 + `docs/design/verify_island.json`。检查项：

1. **面积**：高度 > 海平面的格数 × 格面积 ∈ [8.0, 8.4] km²。
2. **峰值**：max(高度) ∈ [222, 238] m；峰值坐标落在北岭（|x|<300、600<z<1000）。
3. **主河连通**：从村坞 (0,−34) 到口外 (0,−1450) 做 4 邻域洪水填充，只走"水面或水深<0.3 m"，必须连通。
4. **潮汐汊连通**：从西南海岸 (−1700,−1050) 到主河汇口 (62,−616) 同上，且渡口 (±30 m) 存在一条"水深 ≤0.3 m"的通道。
5. **POI 距离**：七个 POI 到村中心的欧氏距离与 §3.3 表误差 ≤5%。
6. **坡度**：村—闸口—河口主路沿线最大坡度 ≤18°（保证能跑）。

任一项失败 → 退出码 1，打印失败项与建议修法。

---

## 附录 B · 一页流程图

```
M0 地形能跑
  └─ M1 岛成立（海岸/河/汊/植被）
       └─ M2 村子与阶段机（0–21 min）
            └─ M3 战斗与 700/120 尸潮
                 └─ M4 布防与 Boss（21–47 min）
                      └─ M5 船与突围（47–54 min）
                           └─ M6 支线与平衡
                                └─ M7 收尾与回归
```
