# terrafront-laas AGENT 说明书

> 给任何接手本仓库的 agent：先读完本文件再动代码。本文件是入口索引，
> STATUS.md 才是 source of truth（工作记忆）。两者冲突时以 STATUS.md 为准，
> 并把本文件改到一致。

---

## 0. 这个项目是什么

**Terrafront 玩法移植到 LAAS WebGPU 世界引擎上。** LAAS 是一个全程序化 4×4 km
开放世界（three.js WebGPURenderer + TSL + raw WGSL compute，TS strict 零 `any`，
`?seed=N` 确定性）。本仓库 = LAAS 世界引擎基线 + Terrafront 的
玩法层：房间服务器权威（hp/命中/弹药/时钟，30 Hz tick）、四把枪、敌人、
第三人称/瞄准相机、昼夜系统、贴墙收枪、触屏 HUD 等。

**关于「零资产」**：**世界**仍然零资产（每棵树、每块石、每张图、每盏灯都是启动时算出来的）。
唯一的二进制资产是 P389 起入库的**角色**：3 具丧尸身体 + 11 段动画 GLB（`public/models/zombie/`，
共约 9.9 MB）与预烘的命中胶囊表 `public/data/hitcaps.bin`（725 KB）。它们无法程序化生成
——动画是外部作者化的。除这些之外不要往 `public/` 里塞资源。

祖源关系（两兄弟项目，都在 `D:/FastProjects/WebGPU/` 下，端口必须错开）：

| 项目 | 端口 | 定位 |
|---|---|---|
| `terrafront` | 游戏服务器 **8790**，面板 8240 | 同玩法的自研引擎版本（P 编号记忆体系） |
| `terrafront-laas`（本仓库） | 游戏服务器 **8791**，vite dev 5173 | LAAS 渲染栈（CDLOD / probe GI / Hillaire / 体云）承载同一套玩法 |

不要把两者搞混：改 8791 不会影响 8790，反之亦然。8787 已废弃（是本仓库
server 的代码默认值，**实际启动必须用 PORT=8791**，vite proxy 也指 8791）。

---

## 1. 冷启动阅读顺序（rehydration，STATUS.md 开头也有）

1. 本文件 — §2 环境 / §4 红线 / **§6 各系统特点与规则**（动哪个系统先读那一节）/
   §7 补丁史 / §9 最贵的十个坑。
2. `STATUS.md` 全文 — 当前状态、诊断日志、决策史、坑清单（append-only 的
   Gotchas 区尤其值钱）。
3. `PROJECT_LAAS_v2.md` — 绑定性 spec（六 Pillar、floors、banned outcomes）。
4. `docs/THREE-NOTES.md` — pinned three.js **0.184.0** 的已验证 API 笔记。
   **规则：任何不熟的 three/TSL API 先读 `node_modules/three` 源码验证，别信记忆。**
5. `STATUS.md` 的 "Current focus" + "Next actions" — 从这里继续，**永远不要
   从零重新规划**。
6. 需要对照美术目标 → `reference/` 四张 UE5 级参考图。

每次 meaningful step 之后**回写 STATUS.md**（Current focus / Next actions /
Gotchas append-only）；每个 milestone 提交一次 git（见 §4 红线）。

---

## 2. 本机环境实况（Windows 开发机）

⚠️ STATUS.md "Verified environment facts" 里的 macOS / M1 Max 是 LAAS 原始
构建期的历史记录（2026-06）。**本机是 win32 + bash**。M1 Max 仍是用户的
实机验收目标（性能指令 120fps 以用户实机为准），但本机只是开发/验证机。

- 端口：8791 = 本项目房间服务器（`PORT=8791 node src/server/index.mjs`，
  同时 serve dist + ws 权威 + `/api/debug-settings`）；5173 = vite dev
  （proxy `/ws` `/api` `/health` → 8791）；HTTPS **8444** 是 LAN 入口（自签
  证书在 `certs/`，SAN=192.168.31.100）。注意：`src/server/index.mjs` 里
  `HTTPS_PORT` 默认 8443，但两个启动入口都把它设成 8444 —— 8240 面板的
  `D:\wangyi-ComfyUI-T90\service_hub\launch_terrafront_laas.py` 与
  `restart_laas_server.bat`。8443 留给 legacy terrafront 的 TLS，**局域网
  玩家一律用 `https://<lan-ip>:8444`**；http://<lan-ip>:8791 拿不到 WebGPU
  （非 secure context，BrowserGate 直接报错，无 WebGL2 兜底）。8790/8240
  归 terrafront，别碰。
- **P299 冻结取证**：客户端 `src/core/FreezeWatch.ts` 每帧比对真实 rAF 间隙，
  任何 >400 ms 的帧（或 GPU `device.lost`）自动 POST `/api/freeze`，服务器把
  一行 JSON 追加到 `logs/freeze.log`（gapMs / recent 环 / gpu / heapMB /
  drawCalls / triangles / preset / deviceLost / UA）。玩家什么都不用做，下次
  卡死直接读这个文件。探针 `?preset=low` 对 laas **无效**：`src/main.ts:48`
  已强制 `params.preset = 'low'`。
- 当前常驻：8791 server 与 5173 vite 通常已在跑；改动后如何重启见 §4。
- 改 `src/server/` 或 `src/shared/` → 必须重启 8791 才生效。
- probes（`tools/probe-*.mjs`）默认打 **8791（dist 产物）**。前端改完必须
  `npm run build` 再 probe，否则测的是旧包；想即时迭代用 5173 dev。
- **所有探针必须带硬超时（默认 180 s）**：`node tools/run-probe.mjs 180 node
  tools/probe-xxx.mjs`（或 `npm run probe -- 180 node tools/probe-xxx.mjs`）。
  超时会杀掉整棵子进程树并返回 124；不要再裸跑 `node tools/probe-*.mjs`。
- `?world=island` 是**默认地图的海岸裁剪副本**（`tools/make-coast-island.mjs`），
  不是已删除的 Python 岛。重新生成会同时写 `public/terrain/island-heightmap.bin`、
  `src/shared/island-coast.js`、`src/shared/island-rivers.js`；改 bin 后必须重启 8791。
- Playwright WebGPU 启动配方：`tools/launch.ts` 自动探测
  `headless + channel:'chromium'` → 探测成功缓存在 `.cache/webgpu-flags.json`
  （本机首次跑会现探）。WebGPU 只在 secure context 存在 — 探测地址用
  `http://localhost:5173`，不能用 about:blank。
- 类型检查：`npm run typecheck`（= `tsc --noEmit`）。**vite build 不查类型**；
  TSL 是运行时编译，改 shader/材质节点后 build 通过不代表没错，probe 截图 +
  console 才是验收。

npm scripts：`dev`（5173）/ `build` / `preview`（5174）/ `typecheck` /
`probe`（`run-probe.mjs` 超时包装）/ `serve`（server，默认 8787 — 记得
PORT=8791）/ `shoot` / `compare` / `battery`。

---

## 3. 目录地图（实际结构，比 STATUS 里的旧规划图新）

```
src/core/        Engine, FlyCamera(走/飞双模), GpuProfiler, Params, Seed, BrowserGate
src/gpu/passes/  compute passes: Heightfield/Erosion/Flow/Scatter/Cull/Probes/
                 Clouds/Froxel/Wind/Particles/TexSynth
src/world/       地形世界（heightfield owner、tiles、biomes、lakes、snow）
src/vegetation/  树/灌木/草/石/枯木生成 + Forests(每帧 cull→indirect draws)
src/render/      PostStack, Gtao, CsmCached, ShadowBias(P247), ShadowSetup,
                 VegMaterials/VegInstance/VegPrepass, WaterMaterial, Caustics,
                 HalfResMrt, ThreePatches(打补丁层), ImpostorRuntime
src/sky/         Atmosphere(Hillaire LUT+月面贴图+星空门控), SunSky, dayNight
                 (与 terrafront byte-for-byte 同步), stars, Clouds
src/game/        TerrafrontGame.ts — 玩法装配层
src/client/      input, net, player, weaponRig, audio, touchControls,
                 bulletHoles, muzzleFx, tracers, debugPanel, sky/ ...
src/server/      index.mjs — 房间服务器（静态文件 + ws 权威，30Hz， owns hp/命中/弹药/时钟）
src/shared/      双端共享纯函数：terrain/heightmap/movement/combat/weapons/
                 obstacles/time/scatter/enemies/quality ...
tools/           shoot.ts, compare.ts, battery.ts + 40+ probe-*（bug 专属回归探针）
shots/           截图产物（gitignored，重要对照图手动留档）
reference/       四张美术参考图（验收基准）
docs/            THREE-NOTES / DELTA / DEVIATIONS
```

`debug-settings.json` 是服务器持久化的调参面板存储（`/api/debug-settings`）。
**测试完的临时键要删掉**，别把实验值固化成默认。

---

## 4. 工作流红线

1. **git 纪律**（2026-12-05 已恢复正常，历史遗留问题已关闭）：工作树干净、基线已建立、
   每个 milestone 一个 descriptive commit。远端有两个：
   - `chikwanha` → `github.com/chikwanha/terrafront-laas.git` **是本仓库的主远端**，
     推这里（`git push chikwanha main`）。
   - `origin` → `github.com/Braffolk/fable5-world-demo.git` 是**父工程**仓库，
     不要往它推本项目的移植层提交（会污染上游 demo 的历史）。
   `git clean / reset --hard / checkout .` 前先确认没有未提交的探针和调参快照。
2. 改前端 → `npm run build`（要上 8791 验证）+ `npm run typecheck`；
   改 `src/server|shared` → 重启 8791。
3. 每个 meaningful step 回写 STATUS.md；不许出现"改了代码没记录"。
4. 结论先行、带数字带截图；截图进 `shots/`，名字带语义/时间戳。
5. 验证优先复用已有 probe 和调试梯子（`?ablate=` 归因、`?clsdbg=1` 植被类
   平涂、`?waterdbg=1..7`、`?view=lod|probes|caust2`、`?lockexp=1` 锁曝光），
   先找梯子再写新探针；新 bug 写成 `tools/probe-<name>.mjs` 回归探针。
6. 永远不要求用户降低标准；不可行的 spec 项 → 最近可行替代 + 记入
   `docs/DEVIATIONS.md`。
7. 性能指令（BINDING，来自用户）：在**不牺牲任何可见细节**的前提下优化
   （禁拉近距离的 LOD/禁降密度/禁 upscaler/禁雾遮丑）；用户实机 M1 Max，
   120 fps ≈ 8.3 ms 目标，穷尽质量不变路径后可谈 60 fps 底线。
   测量纪律：M1 Max 热漂移 → 只认 ABAB 配对/24 样本均值；GPU timestamp 是
   encoder 墙钟跨度（含依赖停顿），排序用它、结论用墙钟 fps + ablate 差值；
   像素等价检查必须 `--framealign N --wind 0 --lockexp 1`；headless fps ≠ 吞吐
   （CPU submit 提前跑）。
8. **管线预热是新增可视内容的强制项（BINDING，2026-12-03 用户要求
   "以后要避免这种编译导致的卡顿问题"）**：任何"游戏里第一次出现"的材质 /
   网格 / compute kernel，three 都会在它**首次被绘制或首次被 dispatch 的那一帧**
   现编 pipeline，玩家体感就是一次卡顿。已知案例：换枪 110–150 ms（P291）、
   首发弹着灰尘 60–71 ms（P292）、首次看到敌人 31 ms（P293）、首次涉水水花
   97 ms / +2 programs（P294）、首次命中敌人喷血 **144 ms**（P407）。
   - 新增这类东西 → 在 `main.ts` boot 遮罩期间加一个 `game.warmupXxx()`，
     渲染/派发 2–3 帧，然后把它从场景里清掉或挪到画面外。
   - **特效池只有一个登记点：`Tracers.warm(at)`（P407）**。往 `tracers.ts` 加新池（新材质 /
     新 shader 常量）时，在 `warm()` 里加一行把整池轮一遍，**不要**在 `warmupFx()` 里写 ——
     P372 加血池时没人回头改调用点，结果血池 pipeline 直到玩家第一枪打中敌人才现编。
   - 验证不能靠"我觉得没卡"：`window.__pipewatch` 会在 boot 后统计
     `renderer.info.memory.programs`，**任何 mid-play 增长都会 console.warn**
     并记下当时帧耗时；`node tools/probe-lazy-pipelines.mjs` 是一键审计
     （地面射击 / 弹孔 / 水花 / 击杀各跑一遍，要求 `mid-play compiles: 0`）。

9. **每帧都会变的相机参数，先查它会不会让 view-dependent 缓存失效（BINDING，
   2026-12-03，P302）**：后坐力每发 `fov += 1°` 看着无害，但
   `CachedCsmShadowNode` 把"fov 变了"当成立即 `updateFrustums() + invalidate()`，
   于是持续开火时整套级联阴影每帧重贴重渲——**开火 +6.8 ms（−25% fps），比弹道和
   所有枪口特效加起来还贵一个量级**。同类还有：相机位置/朝向驱动的剔除缓存
   （`Forests` 的转头保护）、探针 GI、`bakeSkyView` 的 5 Hz 节流。
   - 加任何 `fov` / 相机姿态的"效果"（冲击、呼吸、抖动、镜头摇晃）之前，先确认
     消费方用的是**阈值**而不是 `!==`。
   - 验收用 `node tools/probe-fire-ablate.mjs`：同会话 idle/fire 交替 A/B，报中位
     增量；需要归因时加 `NOFOV=1`（冻结 fov）、`NODUST/NOSTREAK/NOSPARK/NOFLASH`
     逐项消融，或 `?ablate=shadows` 对照。

10. **复用优先：先读透现成实现，再移植（BINDING，2026-12-10 owner 指令）**：
    原话「以后都用现成的代码，尽量不要手搓，我给你的开源仓库案例先读透，再移植」。
    固定顺序：① 列出可用案例（下方清单 + owner 新给的）→ ② 通读源码/注释/LICENSE，
    写清「哪些整搬 / 哪些因相机、尺度、引擎版本差异不能照抄」→ ③ 才动手写代码。
    **不许先手搓一版再说**（P425 手试四种物理驱动全失败后才想起案例，白费一整轮）。
    owner 新给仓库 → 立刻登记到下方清单，标本地路径与适用系统。移植≠盲抄：算法、
    数据布局、机制照搬；差异单独列出并写原因（先例：P343 光柱 3 处不能照抄）。
    没有现成案例才允许自研，且必须在 STATUS 写明「查过哪些案例、为何都不适用」。

    **owner 给过的案例清单**（持续更新，新案例直接追加至此）：

    | 案例 | 用途 | 本机状态 |
    |---|---|---|
    | `mattvb91/rapierjs-ragdoll` | Rapier 布娃娃：每骨一刚体 + spherical joint + 每帧写回骨骼 | **未移植**（P425/P426 前没读）；同构、无 cone/twist 限制、靠 PD 维持人形；下次动布娃娃先读它 |
    | `2600th/web-ocean-3d` | `Surf.ts` 碎浪/冲滩/湿沙，`FoamPattern`/`SSR`/`Buoyancy`/`Wake`；three r187 + TS strict + TSL | 已整搬 `Surf.ts` → planet `src/water/surf.ts`；仓库 1.1 GB，需 sparse-checkout |
    | `owenyuwono/poseidon`（MIT） | FFT 波场、JONSWAP/Horvath 谱、Jerlov 光学、Snell 窗、GGX glint | 只调研未移植，见 `docs/WATER_recon_20261207_0100.md` |
    | `D:/FastProjects/solar_system_20261119` | 参考系携带、开普勒解算、尺度参数化、无头物理内核 | planet 已按 `docs/RECON_solar_reuse_and_voxel_refs_20261207_0015.md` 搬 |
    | threejs-biomes / grass / trees / scatter（Apache-2.0） | 植被预设与散布数据 | planet 在用 |
    | 上游 `terrafront/src/client/` | 同玩法现成实现（同步约定见 §8） | 手电光柱已照抄 |
    | **`ZyFou/ProceduralPlanets`（MIT，npm `procedural-planets@0.7.0`）** | **owner 星球真正来源**（站点 https://procedural-planets.com/ = 该仓库 Studio）：地形/流送/水/体积云/大气/**天气**/**森林 addon**/恒星/探索浮动原点 | 已通读 `docs/{api,embedding,weather,exploration,studio-interop,solar-system,addons}.md` + `types/*.d.ts` + `Planet.js`/`PlanetWorld.js`/`PlanetPipeline.js`/`weather.js`/`forest/*`/`exploration/*`；本地 `.refs/ProceduralPlanets`。**仅 WebGL2**（裸 GLSL ShaderMaterial，跑不了 WebGPURenderer）；`unitScale` = 米/世界单位（默认 100）；`Planet.fromJSON(preset)` 原样加载；`planet.weather.sample(dir)` 给玩法 |
    | `ZyFou/ProceduralTerrains`（MIT，npm 2.1.0） | ❌ **不是 owner 用的那个仓库**，仅历史参考 | 本地 `.refs/{ProceduralTerrains,PT-sparse,PT-v1,npmpkg}`；v0.1 计划基于它的结论已作废 |
    | `pmndrs/ecctrl`（MIT，v2.0.2） | 物理角色 / 车辆 / 无人机 / 自定义重力（dynamic 刚体 + ShapeCast 悬浮 + PD 力矩） | 已通读 `Ecctrl.tsx`/`EcctrlVehicle.tsx`/gravity/CurveLUT/Math；本地 `.refs/ecctrl2`；React 耦合仅 useRapier/useFrame/Context，计划抽 vanilla 核 |
    | `AJ576/solar_system`（**无 LICENSE**，three ^0.182 WebGLRenderer） | **仅**解析日食/月食/环阴影（零 shadow map）+ 轨道时间推进 | 已读 `orbitalPhysics.js`/`shadows.js`/`celestialBodies.js`/`scale.js`/README；本地 `.refs/solar_system`。**地形/参考系携带/飞船/联机都不搬**（ProceduralPlanets 已覆盖或我们不需要） |
    | `D:/FastProjects/solar_system_20261119`（owner 自己的 fork，upstream=AJ576） | 同上 + **LAN 联机**（`server/{index,protocol,room,world}.mjs`）+ `?scale=100` 尺度开关 + 11 套测试 | **优先用这份**；教训：`1 u = 100 m` 双单位 → 旧 planet 红线"单位只有米" |

11. **GPU 资源释放零容忍（P432，源自外部 Three.js agent 规范）**：任何被拆掉/替换的
    Mesh，其**独享**的材质必须显式 `dispose()`——浏览器 GC 不会可靠地释放 GPU 状态；
    凡持有 Object3D 的容器（Set/数组/Map）必须提供与 add 对称的 remove（实例：
    `SelfShadowNode.skip` 只有 `own()` 没有 `disown()`，换枪的旧枪 mesh 被永久钉活，
    连带材质克隆也收不掉）。**动手前先确认所有权**：共享模板的 geometry/texture
    **绝不 dispose**（`Mesh.clone` 共享几何；`material.dispose()` 不动贴图，所以克隆
    材质可放心 dispose）。重点审计"重建型"路径：换枪 buildWeapon、尸体槽位回收、
    编辑器删除物。验收用 `tools/probe-weapon-leak.mjs`（mats/geos 场景可达数 +
    `__tf.selfShadowLive` 计数器必须每轮回到基线）。
12. **时钟只有一个（P274 教训，升格为红线）**：游戏逻辑内的比较/赋值一律用
    `simTime`（秒制、实测 dt 累加），禁止 `tick / TICK_RATE` 这类名义时钟混用——
    双钟差过实测 247 s，曾让换枪后约 4 分钟拒绝一切射击。主循环顺序契约：
    input → gameplay → animation → render；新挂 `onUpdate` 必须写明依赖的顺序假设
    （headless setPose 探针复现不了"中途改位姿"类顺序 bug，见 STATUS 探针陷阱）。

---

## 5. 硬规则 digest（全文 = PROJECT_LAAS_v2.md）

- 六 Pillar：A 几何而非贴图（10 m 内无裸地形）/ B 无黑影（阴影必须带色）/
  C 无物不生（每个表面都有占据者）/ D 距离保持（10 km 仍嶙峋）/ E 美术
  指导（teal-orange 分色、构图）/ F 世界在动（风/水/粒子/云）。
- Banned：黑灰影、克隆树、平滑剪影、雾当遮挡、`MeshBasicMaterial`、CPU 逐
  实例更新、单文件架构、关卡内 `// TODO`。
- Floors：森林 hero ≥5M tris / vista ≥3M；4096² 高度场 + ≥500 it 侵蚀；
  ≥6 树种逐实例唯一；草 ≥800k；粒子 ≥100k（**P358 起作废：owner 要求空气粒子减一个
  数量级 → 13,107，见 STATUS P358**）；可见 ≥4 km；CSM 4×2048²+PCSS+
  接触影；Hillaire 大气；体云+云影；probe GI 24×24×6/块。
- 每阶段关闭流程：build → verification battery → `DELTA.md` top-10 → 修
  top-3 → 重拍。Phase 0–6 已全部 DONE。

---

## 6. 各系统特点与规则（按系统查阅）

> 这一节是**上手手册**：每个系统的权威在哪、它自己的物理/契约是什么、改它会牵动谁。
> §4 是工作流红线（你必须遵守的做法），这一节讲的是**系统本身的性质**——违反了不会
> 报错，只会得到"看起来对但手感/数值错"的结果。

### 6.0 总图：谁算、谁权威

| 层 | 职责 | 规则 |
|---|---|---|
| `src/server/` | 权威：hp / 命中 / 弹药池 / 换枪 / 重生 / 时钟 | 客户端说的都不算，只算它给的 |
| `src/shared/` | **双端各跑一遍的纯函数** | 任何"两边都算一次"的量必须有同一个函数，禁止各写一份 |
| `src/client/` + `src/game/` | 表现 + 预测（准星圈、弹道、动画、HUD） | 预测错了由服务端包校正，不要反推服务器状态 |
| `debug-settings.json` | 面板持久化 | 只放"玩家偏好"，测试完删临时键 |

### 6.1 地形与高度

- 4096² 高度场：GPU 烘焙 → 渲染读 GPU；**碰撞与移动读 CPU 镜像**，两者必须一致。
- **高度缩放契约（P226/P267）**：`reliefHeight()` / `reliefSlope()` 是唯一换算入口。
  `TERRAIN_HEIGHT_SCALE` 绕 `SEA_LEVEL` 缩放（海岸线不漂）；坡度换算是
  `s' = k·s/(1−(1−k)s)`，**不是乘 k**。
- **改高度必须七处同动**：GPU bake / CPU mirror / `waterY(+Far)` / far-shell 解析高度 /
  `fieldsTex.w` / 所有高度·坡度·水深阈值 / 两套烘焙 bin。漏一处 = 水面浮在地面上方。
- 河流：`RIVER_DEPTH=1.35`、`WALK_MIN_HEIGHT = SEA_LEVEL − 2.1`（加深必须同步放宽，
  否则河床变墙）；峡谷开闸必须 `smoothstep(0.2,0.45,canyon)`。
- 诊断单点用 `__debugRiver(z).center`，别全图扫最低点（会扫到海沟）。验收
  `tools/verify_river.mjs` / `verify-obstacles.mjs`。

### 6.2 移动与坡度

- **走速锚点回到 1.8 m/s**（P416）：`PLAYER_SPEED` 1.8、`SPRINT_MULT` 3（冲刺仍 5.4）。
  普通行走与战术走是**同一条 clip**（`anim.glb` 的 `rifle aiming walking_fit`，1.367 s，
  实测步幅 1.00 m/s），所以只播 1.8×（2.6 步/s），脚仍踩地（`AIM_WALK_STRIDE` 就是干这个的）。
  换任何 walk clip 只改 `AIM_WALK_STRIDE` 一个数（脚打滑就重测）；改走速时记得同步
  `SPRINT_MULT`（保 5.4）与 `RUN_HANDOVER`（保坡度不跨线）。给速度加指数时写成
  `v·k·(v/PLAYER_SPEED)^(p−1)`，别写死数字。
  走路/冲刺的 clip 切换线 `RUN_HANDOVER = 1.5`（不是 1.05）：1.05 会落在坡度抬出来的
  1.4× 日常速度带里，导致 walk ↔ sprint 每几帧抖一次（P414 实测）；1.5 让整段坡度走速
  留在 walk，同时远低于冲刺 3.0×。
- **普通走 = 战术走（P416）**：`CLIPS.walk === CLIPS.aimWalk`，`pick()` 对同一 clip 返回
  同一个 action，所以 `rig.walk === rig.aimWalk`、`walkLegs === aimWalkLegs`。这不是巧合
  而是手段：以前 walk ↔ aimWalk 的切换要在 0.12 s 内跨过"垂手放枪 vs 举枪贴腮"的姿态差
  （还有 seek 残差），用户看到的就是"过渡跳变"。同一个 action 之后根本没有切换可跳。
  **新增/换行走 clip 时不要只改名字**：要么让两者仍指向同一 clip，要么在 rig 构建处重新
  给 `walkLegs` 切一份，别指望 two layerClip 出来的两个 action 相位一致。
- **持枪步频只有一个来源**（P415）：移动开火不再播全身 `Firing Rifle_fit`，而是
  `aimWalkLegs`（瞄准走的腿）+ `fireUpper`（开火循环的上半身）双层。两个 clip 步幅差
  58%（1.58 vs 1.00），全身播时按住扳机步频会明显跳一档；分层后腿就是同一个 action，
  相位天然连续、无需 seek。新增上半身层时的铁律：**骨骼集合必须与 base 不相交**
  （`LEG_TRACK` 切），否则 three 会按权重混合两个 action（各 0.5）而不是后者覆盖前者；
  同类层之间也要互斥（`!switchOn && !fireUpperOn` 才允许 `lowUpper`）。
- Rapier KCC 双阈值：**>50° 是墙**（爬不上去）、**>32° 开始滑落**；下坡 1.4× 加速、
  滑落目标速度 3.5 m/s、`MOVE_BRAKE=9`。滑落必须折进**目标速度**，不能每帧往 `p.v`
  上累加（会失控）。
- 俯仰限制 38° 抬 / 60° 压：上限由**几何**算出来（`EYE_HEIGHT/tanθ` 决定准星落地点），
  不是骨骼行程。60° → 落点 0.92 m > 脚掌 0.6 m，仍有余量；35°~60° 之间枪在准星前方，
  姿态是"善意的谎言"，这是有意为之。**P336 起这两个值是 F1 活值**（`aim.up / aim.down`）：
  任何读方都必须走 `elevationLimitRad()/depressionLimitRad()`，import 旧常量会静默冻结在
  38，而且改了必须 `net.sendElev` 下发——服务端的 `elevBlocked` 用同一窗口丢发。
- 改走速要连带看四处：脚步相位（`legCycles`）、`WALK_TIME_MIN`、`movePerMs`、冲刺 FOV kick。

### 6.3 武器与散布（P330–P333 是现行模型）

- **四层语义，别混**：
  - `aimError / spread` = **枪管**机械精度（卡宾 2.5 / 步枪 1.5 / SMG 3.0 / 霰弹 2.0 MOA），
    可以直接拿去对真实验收标准（M4 台架 2.5~5 MOA 组 ⇒ 1.25~2.5 MOA 半径）；
  - `hold` = **射手**（站姿无依托 5~7 MOA），呼吸再叠 ±22% / 4 s 周期；
  - `curve` = **连发**（指数饱和 `S(n)=Base+(Max−Base)(1−e^(−3n/N95))`，不是每发固定加）；
  - `move` = **步态**（超线性 `v^1.6` + 竖向 ×1.4）。
- 合成是**二次方和**（独立角误差按方差相加）：`aim = hypot(mech, hold+breath, bloom)`，再与
  `move` 合成；`total = aim + pellet`。所以 2.5 MOA 枪 + 5 MOA 手 = **5.6**，不是 7.5。
- **`max` 只压射手项**（持枪/呼吸/连发），不压移动、不压弹丸锥。P333 教训：SMG 的 25 MOA
  上限会把整个走路吃掉，冲刺和慢走一样准。
- **`reset` 必须大于该枪冷却**（步枪 0.35 vs 0.2 s），否则半自动每发都触发"忘记发数"，
  曲线永远是摆设。这类"参数之间的大小关系"要写在默认值旁边。
- **先解算、后记账**：首发 = 纯 Base。`launchLocalRound()` → `noteShot()`；服务端
  `fire()` → `noteShot()`。**两端顺序必须成对改**，只改一端会让准星圈和权威弹道差一发。
- 椭圆采样：`dispersion()` 返回 `aimX/aimY`，`spreadAngles()` 在单位圆取点再分轴缩放；
  `total` 取**最差轴**，所以准星圈仍能把每一发包住（4000 样品越界 0）。
- 面板：F1「散布 MOA」下拉按枪分组，**行仍全部在 DOM**（`data-moa-block` 只切 display）；
  `/health.spreadMoa` 回显权威端六参数 + `S(1)/S(5)/S(8)`，可三方对账。
- 归零 `zeroRange()`：枪管只抬到"在该距离命中准星"，超过就下坠，玩家要自己压枪。
- **P437 铁律：曳光的落点也必须和权威弹着是同一发**。两端"锥的尺寸和位置"对齐（P314g/P317/
  P324 做的）**不等于**"锥里那一点对齐"——散重点是 `hash2(seed)` 掷出来的，客户端
  `performance.now()*1000` / 服务端 `lastFire*1000+roundId` 曾是两个永不相等的种子，于是同一条
  弹道在屏幕上和伤害结算里落在圆盘内两个位置（连发 100 MOA @230 m 实测最大 7.9 m）。现在 seed
  随 `shot` 计数上行（`input.seeds` 排队 → `fire(player, volleySeed)`）。
  **验收只能跨端断言**：`tools/probe-tracer-impact.mjs` 包 `tracers.launch/update` 取本地停点，
  与 `__tf.shotLog` 的权威弹着逐发配对（`dist-along` 列 >~30 m 说明配对错位，不是真偏差）。
  单端探针（权威 vs 准星圈、曳光截图好不好看）**结构上抓不到这一类**。
- 遗留：弹道无穿透、无风偏；贴墙换弹只有服务器计时、无动作。

### 6.4 网络 / 时钟 / 断线

- 30 Hz tick（`TICK_RATE`）。协议：`hello/welcome/state/hit/mobHit/mobDown/ammo/weapon/
  shot/impact/spawn/mobSpawn/mobAttack/pong` + 调参包 `time/moa/breath`。
- **P300 连接 ≠ 入场**：socket 在 boot 一开始就建（时钟/调参要用），但服务器只把它放进
  `waiting`，**不进 `players`** —— 不模拟、不进快照、不被怪物锁定、也**不占 100 m 出生
  净空**。客户端唤醒完最后一步（`game.setClientReady()`，main.ts 在 `bootUI.hide()` 前调）
  才允许「进入战场」把 `{t:'enter'}` 发出去，服务器这时才 `makePlayer` + 重算出生点 +
  回 `welcome/ammo/time`。boot 失败 = 永远不进场，不会留一具僵尸身体在房里。
  - `waiting` 座位在 `sweepSeats()` 里只按**年龄**清（`PENDING_MAX_MS=180 s`），不查 pong：
    主线程可能正卡在某次 pipeline 编译里十几秒，靠 pong 判定会误杀。
  - 陈旧调参包（muzzle/shoulder/bloom…，`ws.onopen` 会重放）在 `waiting` 阶段进
    `seat.queue`（上限 32 条），`enter` 时按正常 `handlePacket` 回放；`input` 包直接丢弃。
  - `#play` **不禁用**：boot 屏 z 25 已经压住菜单，而探针/工具靠点 `#play` 关卡片。
    boot 完成前的点击只是"记下要进场"（`wantEnter`），`setClientReady()` 时才真正发 `enter`。
- **所有客户端偏好包必须断线重放**：`net.ts` 存 `lastMoa/lastBreath/lastTime`，重连后
  重发。加新包照这个模式，否则重连后服务器回默认值，玩家看到的和实际不一致。
- 时钟权威在 `shared/time.js`：服务器 0.5 s 发一次，客户端**每帧预测**、包到只校正
  （0.25 s 缓入 / 大跳 snap）。永远不要"包到才动太阳"——那是 0.5 s 一次阶跃，fps 不变
  但体感卡。
- 探针冻结时间必须 `__laas.onTimePacket = () => {}`（no-op）；设 `null` 会回退到旧
  `setTimeOfDay` 路径，被服务器每 0.5 s 拽回去。

### 6.5 相机 / ADS / 贴墙收枪

- 相机是**吊臂**，比身体靠后 3.3–6.4 m。**任何从相机出发的射线，先问起点比角色靠后多少**
  （P325）：`castSegment` 必须传 `bodyMinT` 排除这段，否则走到相机与角色之间的敌人会被
  当成"前方目标"，准星收敛到他身上、子弹倒飞。飞行路径仍传 0（子弹只覆盖自己那一 tick）。
- 吊臂只对**地形**做碰撞（不对树/墙）；靠墙靠 `weaponClipDistance()` 收枪。
- 收枪判据必须先过 `HOLSTER_SMOOTH_TAU = 0.09 s` 指数平均再比 IN/OUT 阈值。裸布尔判定在
  临界 gap 上每帧翻转 179 次（实测），gate 版 0 次——**别退回裸布尔**。
- 低姿持枪是三层混合（腿来自 `legBase/idleLegs`、躯干+手臂取 idle 上半身），低速 idle/walk
  另加**速度滞回**（进 1.3× / 出 0.7× 走速），否则贴墙低速会在两态互切。
  **P414 起自动触发（贴墙 `wallHolstered`）已弃用**，`setLowCarry()` 只认 F1 的
  `lowCarryForce === true`；代码与层混合全部保留，`game.lowCarry()` 也改成只回报 force，
  别把 HUD 的"收枪"再接到 `wallHolstered` 上。
- **开火门控是三道，都在客户端**（P335/P336）：① 抬枪时间 `fire.raiseMs`（默认 100 ms；
  `raiseReady` 一个数喂两个消费者——扳机门控和 idle↔stance 交叉淡入，两个必须锁在一起）；
  ② 身体朝向差 `fire.faceGate`（默认 49°，180 = 关闭）；③ 脊柱俯仰超差 `fire.pitchGate`
  （默认 30°，`pitchErr = |pitch − clamp(pitch, ±35°)|`）。①② 判的是**身体 yaw vs 视线
  yaw**，**不是枪口 vs 准星**——窗口内上臂 IK 已经把枪钉在准星上，超出去子弹才会从没转过
  来的肩膀/胸口飞出去。服务端只校验 ③ 之外的 `elevBlocked`（按 `player.yaw` 发射），所以
  ①② 是手感门控，不是反作弊。
- 俯仰门控的 30° 是**有意不卡死现有窗口**：抬 38° 只超脊柱 3°、压 60° 超 25°，所以默认
  下与 P328 的"贴脚能瞄"完全一致；把它调到 0 才是"脊柱跟不到就不许开火"。
- **脊柱行程是第三个活值**（P337，面板 `aim.spineMax` 5–80°，默认 35°）：唯一的存放点是
  `shared/movement.js` 的 `spinePitchMaxDeg()/Rad()`，`player.ts` 的骨骼 clamp 和门控的
  `pitchErr` 都读它。原先 `player.ts`（`AIM_PITCH_MAX`）与 `TerrafrontGame`（`SPINE_PITCH_MAX`）
  各有一份 35°，任一边单独改就会"骨骼转了但门控还在按旧的算超差"——这类镜像常数一律合并成
  一个活值。它是**纯客户端**量（权威不看骨骼），所以没有对应网络包，和 `aim.up/down` 不同。
- `poseYaw` 是惰性的：只有 冲刺 / 环视 / 瞄具 / 开火 / 掩护横移 / 实际移动 > 0.4 m/s 时
  才追视线。**静立且不瞄准时身体完全不跟视角转**，所以朝上门控的真实含义是「静立时能
  自由开火的扇区半角」——超过就得先动一下或按 ADS。
- **每帧都变的相机参数（fov / 姿态）先查会不会让 view-dependent 缓存失效**（P302）：
  后坐 +1° fov = `CachedCsmShadowNode` 每帧重刷整套级联，开火 +6.8 ms。
- **俯视角（P392）/ 俯视右键 ADS（P393e）/ 过肩朝向修复（P393f）**：`client/topDown.ts`
  是固定的空中 rig（`dist/pitchDeg/fov/yawDeg`，面板可调、存 `tf.debug.topDown`），
  光标→世界射线求解 yaw/pitch 后再走第三人称同一套 `viewPoint`/散布/上行。右键在俯视下
  morph 到第三人称 ADS boom（`controls.topDown = tdView && !tdAdsActive` 是唯一模式位，
  输入层的翻转边沿自动接管指针锁/鼠标路径/overlay）。**morph 混合有自别名陷阱**：
  `camera.quaternion.slerpQuaternions(q1, camera.quaternion, k)` 恒等于 q1（three 先
  `this.copy(qa)` 就污染了 qb），症状是「位置收到肩后、朝向仍是俯视那条 37° 轴 → 贴地看草、
  角色出框」；boom 位姿必须先抓进 `tdAdsPos/tdAdsQuat` 再
  `copy(tdPoseQuat).slerp(tdAdsQuat, k)`。同理进 morph 首帧要把 `camDistSmooth` 播到
  `adsBoom`，否则前 90 ms 从 rig 的 20 m 收回来，读作甩镜。
  验证：`probe-topdown.mjs` 4c 段断言 **朝向必须是瞄准轴**（dot>0.999）、胸口投影在相机前方、
  松手后前向仍指向胸口——只断言位置/锁定抓不到这类朝向错。
- **俯视吸附（P396）**：`topDownHover` 两段式 —— 硬 `hoverRadius` 0.9 m 内瞄准点就是躯干；
  0.9→3.0 m 是软带，瞄准点按 `w = 1 − u²` 从地形点混向躯干（**不要用 smoothstep**，带中间只有
  0.5，读作没反应）。软带**方向**取带内目标的加权质心、**强度**取**单个最大权重**（求和会让
  两只丧尸把准星锁到它们中间的空地上）。只有 `t < groundT`（在地形之前）的身体参与。
  F1 `td.hoverRad` / `td.snapRad`（两者相等 = 关掉软带）。尺子：46 px/m @ 20 m 俯视，
  旧 0.55 m 圈只有 ~25 px，这才是"感觉不到吸附"的原因。验证 `probe-td-snap.mjs`（8 项，
  0.7 m 必须硬锁、1.6 m 必须被拉到 0.12 m 量级、关带后同光标应回到 1.6 m）。
  **`probe-topdown` 里测光标→世界映射的三条断言必须先关吸附**（`hoverRad=snapRad=0.05`），
  否则中心光标会被附近丧尸拽走，「指自己脚下」直接失败——这不是回归。同理「中心光标指脚下」
  不能写成固定米数：中心射线从胸口继续下探，落地水平距离随出生地形 1.2–2.7 m 浮动，判据应是
  **距离上限 4 m + 方位角差 <20°**。
- **准星必须跟 aim 点，不是跟鼠标（P400）**：`topDownHover` 拉的是**瞄准点**（子弹/朝向/
  `viewPoint` 都用它），HUD 准星若用 `controls.cursor` 直接算 `--xoff/--yoff`，磁力就只
  作用在看不见的地方——owner 原话"没看出有准星吸附锁定的效果"。正确做法是每帧把
  `xhairDbg.td.tx/ty/tz` 用 `Vector3.project(camera)` 投到画面（`xoff = ndc.x·halfW`、
  `yoff = −ndc.y·halfH`，夹在框内）；无吸附时 aim 就是光标射线的地面交点，投回来自动重合
  原像素，所以**扫空地时准星不会漂**，偏 36 px 那种位移只在咬住身体时出现。`td.on === false`
  （光标出画面 / ADS 混合 / 未解算）必须回退到光标，否则准星停在上一帧的旧位置。
  `hudTick` 的 `tdView` 参数是 `tdView && tdAdsBlend < 0.5`，所以 ADS 过半会自动回中并清
  `body.td-lock`（28 px 红环 + 暖色 tick，进 0.35 / 出 0.22 滞回，别用裸阈值否则软带边缘闪）。
  验证 `probe-td-reticle.mjs`（5 项：空地 0 px、硬锁准星落胸口 0 px 且离光标 36 px、锁定类、
  离开复位）。回归 `probe-topdown` 的"crosshair follows the cursor 200 vs 200"是这条的最好护栏。
- **俯视的"解算起点 = 发射起点"（P401）**：三条线必须共点，否则贴身**必 miss**（owner:
  "准星吸上了但开火总是 miss"）。
  1. `aimAt` 从**肩部**解 yaw/pitch。
  2. 发射起点：第三人称是**骨骼枪口**（举枪姿态在身前 **0.75–1.3 m**，体碰把丧尸挡在
     0.75 m → 枪口进躯干甚至越过，`muzzle → aim` 有向距离变负）；俯视**一律用
     `shoulderPoint`**（`controls.topDown`；服务端 `player.topDown && !player.aiming`）。
     第三人称只在 `CLOSE_LAUNCH_DIST = 1.6 m` 内切肩部。
  3. 视线起点：俯视**不能用第三人称 boom**。30–45° 俯角下"肩后 6.4 m 的虚构相机"直接
     落在玩家身后的坡体里，射线起步撞地形 → `viewTarget = 0`、收敛点变成目标旁边的地面
     （实测 aim 距身体 3.7 m），服务端照着那点打 → 全 miss。用 `CURSOR_SIGHT_BOOM = 0.02`
     （从肩部起算）。**服务端必须同步**：上行 `Input.td` → `player.topDown`；ADS 仍用
     `ADS_BOOM`（俯视 ADS 是真第三人称）。
  验证 `tools/probe-td-close-range.mjs`。**探针大坑**：`terrafront.setPose` / `freezeTruth`
  只改本地身体，服务端还在原处模拟 → 传送式"近距测试"必然全 miss，与 bug 无关；只能站桩
  等钩绳把丧尸带过来（55 m 内 0.75 m/s，约 20–60 s）。判据看 `chestAlong`（胸口沿
  枪口→aim 轴的距离，≤0 = 枪口已越过）与弹着点到身体的水平距离。
- **命中指示器分档（P402）**：普通命中白色 0.12 s；**击杀**加 `.kill` → tick 变
  `#ff3b30` + 红色外发光 + `scale(1.3)`，`hitTimer` 拉到 **0.45 s**。`mobHit` 和 `mobDown`
  是同一发的两条消息（服务端 `damageEnemy` 先广播命中再广播倒地），所以 `onMobDown` 是
  "重新点亮"而不是新增元素。**清 `.kill` 放在下一次命中里，不要放在淡出定时器里** ——
  否则淡出的最后 90 ms 会看到红→白跳变。验证 `tools/probe-hitmark-kill.mjs`。
- **上半身俯仰的门控（P403）**：`setAimPitch(...)` 只在**举枪瞄准或扣扳机**时为真
  （`aimHeld || pitchGateHold > 0`，`PITCH_GATE_HOLD = 0.35 s` 的尾巴让点射不抖）。垂枪时
  躯干必须回正 —— 判断标准是 `avatar.aimPitchInfo().on` 与"同一姿势内 25° 抬头的 chest 变化"。
  远端靠 snapshot 的 `pitchFollow` 同步（服务端 `player.pitchFollowUntil`，同一个 0.35 s）。
  **别再用"静立即跟随"当断言**：`probe-pitch-hip` / `probe-spine-pitch-max` 已改为按住
  扳机 / 全程 ADS 取样。另注意 `firePitchReady = tdView || …`，俯视模式会短路俯仰门控，
  测门控的探针要先关 `terrafront.topDown.enabled`。
- **"准星压在敌人身上就举枪"（P406）**：`aimOnEnemy = aimOnEnemyHold > 0`，来源是**准星射线
  本身命中的第一个 mob**（`crosshair.target`，第三人称）或**俯视吸附锁定**（`td.target !== 0`），
  刷新即 `aimOnEnemyHold = AIM_ON_ENEMY_HOLD`（0.35 s），否则倒计时 —— 与 P403 同一个尾巴。
  它接进三条已有的门：`wantStance`（`raiseT` → 举枪 clip）、`stanceAim`（转身/朝向）、
  `setAimPitch`（上半身俯仰），所以**不需要新的姿态通道**，只是"武器在手"多一个合法理由。
  两条铁律：
  1. **纯视觉**。上行 `input.aimPose` → 服务端 `player.aimPose` → snapshot 第 **14** 列
     （`aiming` 是第 11 列，**永远是 0**）：ADS 精度、发射起点、弹道一律不看它。远端 avatar 用
     `setAiming(target.aiming || target.aimPose)` 播举枪，`yaw` 的 `aiming` 分支同理 —— 否则
     队友的举枪姿势会顺手把他的朝向钉死在准星上（那才是真正会影响战斗的泄漏）。
  2. **子弹与姿态各走各的**：本地的 `crosshair` 仍是 P401 那条 `CURSOR_SIGHT_BOOM` 射线，
     举枪 clip 只是骨骼在动；别为了"枪口对得上"去改发射起点，第三人称腰射的枪口在身前
     0.75–1.3 m，改成骨骼枪口会把贴身目标打穿。
  验证 `tools/probe-aim-on-enemy.mjs`（14 项）：离/上/尾巴/俯视锁定/俯视空地/`wire.aimPose && !wire.aiming`。
  **探针读 clip 用身份**（`rig.active.getClip() === rig.aim.getClip()`），别比名字字符串。
- **俯视 ADS 的指针锁（P432，"进 ADS 后有时无法控制俯仰、多在锁定丧尸时"）**：根因**不是**
  P397/P404 的拉平 servo（实测 servo ≤0.2 s、鼠标越 goal 立即交还），而是 `input.ts` 两处：
  1. `Controls.update` 的俯视分支曾无条件 `exitPointerLock()`，而 `controls.topDown` 要到
     **下一帧** game.update 才翻 false —— 右键进 ADS 的锁是异步的，撞上这帧就被自己杀掉
     （`aiming true` + `locked false`，look delta 全被 `if (!locked) return` 吞掉）。
     修法：`if (this.locked && !this.aiming)` 才退锁——ADS 是俯视的合法锁定子态；
     P393h toggle 边沿、F1 面板、切出俯视回第三人称 ADS（锁保留）语义不变。
  2. 锁被 Chrome 拒绝（exit 后 ~1 s 冷却）时静默吞掉 → 兜底：`tdMode && aiming` 时未锁也收
     movementX/Y（click-toggle 模式下合法）。
  判据读数：`terrafront.adsView().drop` 是还欠的行程，`controls.locked` 是锁状态；
  复现探针 `probe-td-ads-pitch-locked.mjs`（6 项，含强制 rejectPointerLock 的兜底）、
  `probe-td-ads-pitch-lock.mjs`（8 项，冷/150 ms/50 ms 重进）。
  **探针坑**：`probe-td-mode-edges`/`probe-topdown` 的右键用 `page.mouse.down` 落在 HUD 元素
  上时不进 canvas，ADS 偶发不触发（基线同 flake）；以及 `probe-td-ads-release` 的"松手"
  必须是**第二次右键**（P393h），旧 mouseup 语义在 toggle 下不释放。
- **俯视 ADS 的两条归属（P397）**：
  1. **fov 在俯视期间只归 rig 管**：`aimHeld ? cam.adsFov : td.fov`，无条件缓动；boom 块的
     fov 段必须 `if (!tdView)`。原来 rig 分支被 `tdAdsBlend <= 0` 门控，morph 期间 fov 被
     推向 `cam.fov`（56），morph 完才拉回 `td.fov`（40）——位置一直是对的，**"松手镜头拉远
     一下再拉回"其实是 fov 冲高**，别去查 boom 距离。
  2. **进 ADS 拉平俯仰**：俯视 aim 解出的是几十度俯角。沿上升沿记 `adsPitchDrop =
     controls.pitch`，每帧 `controls.pitch -= drop·(1−e^{−dt·12})`（≈0.2 s）。必须是**减法**
     （玩家的鼠标输入照常叠加），越过水平立即停、退出 ADS 清零。
  3. **P404：锁定进镜不拉平** —— 上升沿若 `tdHover.target !== 0 || tdHover.snap >= 0.35`
     （与锁定环同一判据），goal 改成"`aimAt(me.x, myRenderY, me.z, 胸口)` 解出的角"，即敌人
     自身的高低；`adsPitchDrop` 变成"还欠的行程"，每帧把 pitch 拉向 `adsPitchGoal`，鼠标越过
     goal 就交还。原因：`aimAt` 从**肩部**解角、ADS boom 又在同一条射线上（`shoulder − aim·d`），
     所以这个角本身就是"准星压在胸口"的解；无条件拉平会让俯视里锁着的敌人进 ADS 后跑到准星
     上下方。开关 `topDown.adsLockPitch`（F1 复选框）。
     **P406b（owner: "偏移参数不要用角度偏移，而是该敌人胸口的位移高度"）**：偏置不再是"加多少度"，
     而是 **`topDown.adsChestOffsetM`——该敌人胸口的高度位移（米，+ = 往上）**，先挪胸口再让 `aimAt`
     重新解角。理由：固定度数在每个距离上买的"身体量"不一样（2° 在 1 m 是 3 cm、12 m 是 40 cm），
     米数才处处指向同一部位。**只在锁定路生效**：未锁定没有胸口可挪，仍然拉平。F1 滑块
     「ADS 进镜瞄准高度偏移 (m)」±1.2 m / 0.05 步长。
     验证 `probe-td-ads-lock.mjs`（17 项）：偏移 +0.9 m 时 `胸口+0.9` 落在屏幕中心 1 px、胸口本身
     掉到中心下方 130 px、pitch 8.66°(俯) → 15.65°(仰)；−0.9 m 反向对称。
  **相机投影 ≠ 光标射线**：rig 有 `camY = max(tdRig.cy, ground+0.8)` 的地形抬升，射线却从理想
  rig 点出发。把 `td.pitch` 调平（本机存档 25°/21.5 m）时相机容易进坡，两者能差几百像素 ——
  探针别用 `camera.project()` 去反推"该把光标放哪"，读 `xhair.td.tx/tz` 做闭环牛顿更可靠。
- **俯视遮挡剔除（P394，`client/occlusion.ts`）**：只在**顶视 rig**（`controls.topDown`）生效，
  玩家胸口 → 目标胸口+头两条视线，**两条都被挡才隐藏**（露半个身子照常画）。遮挡源 =
  高度场（1.5 m 步进、0.15 m 余量）+ `rayObstacles()`（树干/岩石/建筑的烘焙圆柱表，和子弹同一份）。
  隐藏 = 敌群每槽 `anim.w = scale * hide`（`EnemyFleet.setOcclusion`，影子和身体同塌），
  远端玩家 = `Avatar.setOcclusion()` 缩 `body` 组（别动 `group.visible`，会和死亡/出生可见性打架）。
  每帧只做视锥球测试，框内才花视线，`budget 192`/帧 + `hold 0.10 s` + `fade 0.12 s`；
  离视 3 s 剪枝、槽复用强制 `hide=1`。探针 `probe-td-occlusion.mjs` 用「原始判定 vs 绘制系数」
  逐身体对账，别去猜某一棵树在不在；`hide` 单独存就是为了命中盒 overlay 仍画真实胶囊。
- **俯视遮挡半透明（P395 起源 / P411 现状，`render/VegInstance.ts`）**：顶点阶段判「实例冠球 vs 相机→玩家胸口视线」，
  命中的树/灌木/树干按 IGN 屏幕噪声 discard 成点阵（视觉=半透明）。**P411 起默认开启**（`canopySettings.enabled`），
  且不再"淡到 0"，而是保留 `canopySettings.alpha`（默认 0.35）比例的像素 —— 遮挡物变成纱，树形还在、人看得见。
  `canopyAlpha` 是**下限**（`mix(floor, 1, smoothstep(inner, outer, clear))`），所以净空外的树照旧实心。三处会重踩：
  ① 冠层中心/半径必须是**每几何顶点常量** `canopyY/canopyR`（`Forests` 用 part bbox 算 ×`A.w`）——
  材质按 (物种,LOD环) 共享，用 uniform 会让 30 m 云杉和小苗共用一个半径；
  ② keep 必须**乘进 LOD 环 fade 的既有 varying**（`applyDitherFade(..., extraKeep)`），独立 mask
  会多一个 varying → 卡片材质 17 > WebGPU 16 上限 → **pipeline 静默失效**（console 刷
  `Invalid RenderPipeline`，画面完全照旧，探针只看到"没变化"）；
  ③ 覆盖范围：**乔木走全视线清除，灌木/蕨/花（cls 8–14）只走"自身气泡"**（P398）。
  早期版本让 `cls < 15` 全部吃全视线判定 → 林下灌木整片点阵化，地面像被戳了一堆洞；
  收成"只做乔木"又会让角色被脚下那丛灌木盖死（实测林区中心 0 个士兵像素）。
  现在 `canopy: true | 'self'`：`'self'` 只判「冠球 vs 玩家胸口」的距离，
  `canopySelf`（默认 1.8 m，**0 = 完全关闭**）以外一律实心。
  相机端用 `vegViewPos`，绝不能用 TSL `cameraPosition`（阴影 pass 绑到级联相机）。
  阴影不受影响（mask 只进主 pass，`maskShadowNode` 满密度）。`gain` 跟 `controls.topDown` 走
  + `1-exp(-dt*9)` 缓动，所以进 ADS morph 时冠层平滑回来。面板 `td.canopyIn`（净空 m，默认 1.2）
  / `td.canopyOut`（恢复距离 m，默认 9）/ `td.canopySelf`（灌木自身净空 m，默认 1.8）。
  探针 `probe-td-canopy.mjs`：林区不好找（出生点是草原，
  用已知林区绝对坐标候选表），判定用 **p99 亮度 + 亮像素占比**，别用平均亮度/暗像素占比
  （冠层清掉后露出的是更暗的林下，方向是反的）；"角色有没有被灌木盖住"用**兵种服色的
  棕像素计数**（`r>105 && r-g>25 && g-b>15 && r-b>45`），别用帧差——风一吹满屏叶子都在动。
- **冠层透视轮廓（P410/P410b，`occlusion.ts` + `world/CanopyCpu.ts`）——P411 已弃置**：owner 换成
  「遮挡物半透明」后 `xraySettings.enabled` 默认 **false**，三条判定线在 `wantX` 前短路、twin 永不构建。
  代码保留只作对照（F1「透视轮廓」可临时开回来），**别在当前方案里再回头启用**。
  当前语义：`terrainHides`（山坡，胸口+头两线全挡）→ 整只塌缩；`obstacleHides`（树干/岩石/建筑）→
  不塌缩（坑就在这：塌缩判据只看地形，但**不是**因为轮廓接手，而是因为树干自己会变半透明）。
  另外 `factor()` 里 `!active`（离开俯视）与 `!xraySettings.enabled` 已拆开——以前共用一支会让关掉轮廓
  顺带关掉 P394 塌缩。以下是如果重新启用的旧说明（触发条件 / 配色 / twin 结构）：
  轮廓触发 = 地形可见 &&（冠层挡相机线 || 障碍物挡相机线 || 障碍物挡玩家线）。
  敌人红 `#ff5a48` / 玩家青 `#4fd1ff`，整只（放大壳 + 半透明填充，`depthTest:false`）。
  三处会重踩：
  ① CPU 判定吃 `buildCanopyMap` 的开机读回副本（`CanopyCpu`，4 m/texel，与 GPU 字段同 blur 同归一），
  沿相机→胸口采 ≤12 点、须在地面+2..16 m 高度带内且 `coverage ≥ 0.35` 才算被挡——**别拿目标脚下
  那一格当判据**（林缘尸体自己站的格子可以很薄，是视线中段穿冠才被挡）；
  ② 敌人轮廓强度走 **zColor.w（vec4）**，顶点 buffer 已 8/8 别再加；22 片 twin draw 按
  "有无 slot 被标"整体开关，不然 = 每帧对 1024 只白跑两遍蒙皮顶点；
  ③ 玩家 twin 只克隆 **SkinnedMesh**（手电光锥/muzzle 星是普通 Mesh，克隆膨胀 = 10 m 大锥），
  外壳用**包围盒中点径向放大**、绝不用法线推进（该 GLB 蒙皮局部空间的 bind 法线和摆后表面对不上，
  6 单位法线推 = 4 米气泡；中点写死厘米数 = 锥形悬空），外壳 alpha 走 `opacityNode` 不用 discard。
  探针 `probe-canopy-xray.mjs`：找冠层格**直接扫 CPU 网格**（环形射线在大半径角距 30-60 m 会漏散林，
  岛上覆盖峰值 ~0.5，阈值别照 0.8 设）；P410b 起用 `culler.diagnoseFrom(预测相机位, …)` 扫
  `__tf.occ.obstacleTable()` 找「障碍物挡相机线且线上无冠层」的停靠点。`probe-td-occlusion.mjs`
  的塌缩判据换成 `terrainHides`，站位搜索的**假眼高度必须取停靠点的真实地面**
  （`groundProbe`），拿目标尸的地面会让眼睛悬空、视线飘过山头（全漏判）。
  **P411** 新探针 `probe-canopy-soft.mjs`（7/7）只验三件事：`gain` 默认 1、`xrayOf(-1)` 恒 0（剪影确实死了）、
  F1 开关能归零再复现；"半透明到底看不看得见人"脚本断言不了，必须**按投影坐标裁剪截图人眼看**
  （把玩家投影到屏幕再 clip 320²，比整屏截图能看清一个 1.8 m 的身体）。

### 6.6 昼夜 / 天空 / 光照

- `SunSky` 三分，且**三者不同帧**：`tick(dt)` 每帧写 sunDir（纯 CPU 灯色）、
  `bakeSkyView` 5 Hz 且 Δdir≥0.15°、`refreshIBL` 6 s 且 ≥4°。
- **一盏灯两个主人**：`moonI > sunI` 时同一盏 DirectionalLight 切成月亮（强度/色/方向全换），
  CSM 跟着走。不要加第二盏——CSM 只认一盏。
- `skyLevel` 按**太阳高度**算，不按透射亮度：−3° 时直射没了但天穹还亮（民用暮光）。
- GI 是慢 IIR（65k 探针，一圈 1.4 s 只混 22%）：`lightScale` 必须**在 publish 时**乘
  `0.04+0.96·skyLevel`，否则跳时间后十几秒还在用白天反弹。
- 曝光上限 `cap = 1.35 + 2.65·skyLevel^0.4`（正午 4 / 满月 2.15 / 新月 1.35）。不设这个，
  月夜与白天的物理差异会被 tonemap 全部抹平。
- **负 mu 进 transmittance LUT = 掠射列 = 纯红**：太阳在地平线下必须 `clamp(mu,0,1)` ×
  地球遮挡项（Atmosphere / Clouds / ProbeGI 三处都要）。
- 把时变量烘进 LUT 的地方（skyView / env cube / shadow map）：刷新周期按**该量在该区间的
  颜色敏感度**定，且必须配交叉淡入，否则黄昏必现台阶（P305/P309）。
- **手电是常驻灯**（`player.ts` 的 `torchSpot`）：开关只把 `intensity` 写 0，**绝不增删
  灯或 `visible=false`**——WebGPU 渲染器在灯集合变化时会重编译光照管线，每次切换都会卡。
- 三个活标量（射程 / 半角 / 亮度）都是"一个数喂多个消费者"，且**同步点只有一个**：
  `syncTorchAim` 每帧写 `SpotLight.distance / shadow.camera.far / angle / intensity`。
  `applyTorch` 只跑状态切换，不能在那里同步（P197 的 range、P338 的 intensity 是同一个坑：
  面板动了、灯不动）。**每帧只能有一个写入者**：P338 的 bug 就是 `setPose` 末尾还有一句写
  `TORCH_INTENSITY` 常量，把面板刚设的值当场盖掉。
- 射程与亮度必须成对看：`decay = 1.6`，射程只是"淡出窗口"，把窗口拉远不等于把远处照亮，
  远端亮度 ∝ 强度 / d^1.6。所以 P338 加射程的同时把 140 → 200 cd，两个都上了面板。
- 手电阴影是一盏 512² 的 spot shadow，`far` 跟着射程走；射程推得越远，近处阴影越糊
  （同一张贴图覆盖更长距离）。它负责"光斑被物体挡住"，不是精确接触阴影。
- **P413：地面阴影有三层来源，别再把它们混为一谈**（owner："模型自身投影之外还有一层薄薄的阴影"）。
  ① 太阳 CSM（cascade，硬边+级联 seam）；② `PostStack` 的 GTAO（贴脚、随物体轮廓，与太阳无关）；
  ③ `PostStack` 的屏幕空间接触阴影 SSCS（`contactNode`，沿视空间太阳方向 march）。
  **SSCS 的 march 距离必须随太阳高度缩放**：固定 1.7 m 在太阳低角时几乎与地面平行，
  一步跨过几米地面，而那段地面的深度差正好落进 `dz < 1.4` 的命中窗 → 整条带子按最低值涂灰，
  读起来就是"多出来的第二层影子"。现在 `range = 1.7 * clamp(sunW.y*2.2, 0.42, 1)`，
  接受深度差 `range*0.8`，强度 0.35。改这三个数之前先跑 `tools/probe-post-gains.mjs`
  （同帧切 `window.__post.sscsGain / aoGain`，附 TAA 噪声基准）。
  **F1 可直接关**：`LAAS 渲染 / 音频（仅本次会话）` 里的「屏幕空间接触阴影」复选框写
  `sscsGain`（会话级，刷新回开）。它**不占帧**（同页 A/B 39.2 vs 39.5 fps），关掉只是失去
  CSM 分辨率兜不住的 0.1–2 m 接触暗部，太阳投影与 GTAO 仍在。
  ⚠️ **视觉 A/B 不要用 `?ablate=` 逐轮重载**：重载会换出生点、俯视 boom 还可能塌到 2 m，
  两轮根本不可比 —— 这也是 AO/SSCS 各自加了运行时 gain 的原因。
- **光柱有两条实现，默认走屏幕空间（P343）**：
  - `TORCH_BEAM_SCREENSPACE = true` → 本地玩家的光柱是 `PostStack` 里的**解析锥体项**，
    插在 TRAA 之后、bloom 之前。顶点/轴向/半角/射程全部来自 SpotLight 自己的 rig，所以
    "光柱和光斑对不上"在结构上不可能再发生。数据链：`Avatar.publishTorchBeam` →
    `torchBeamWorld` → `TerrafrontGame.update` → `engine.post.setTorchBeam(...)`。
    `gain = 眼适应 × 白天门 × 空气密度 × 面板 torch.beam`，gain=0 时整个分支被 `If` 跳过。
  - 远端 avatar 仍用网格锥（一盏灯一个合成项，多盏要 uniform 数组 + 循环，不值当）。
- **P346：这个功能的上游是 `terrafront/src/client/sky/atmosphere.ts:2476 torchBeam()`**
  （`SkySystem` 的方法），**不在 `PostStack`**。P343 以为在 PostStack 里、按思路重写了一份，
  然后 P344/P345 连续两轮在自己那份改写上打补丁 —— 越修越远。要改这个功能，先读那个函数；
  它的每条注释都对应一次踩坑（P181/P186/P188/P190/P192/P203/P206b）。
- **整条数学照抄，别重推**。现在实现里的 `TORCH_BEAM_DECAY / DECAY_REF / DESIGN_TAN / G /
  RIM_ANGLE / AXIS_BAND / AXIS_FAR / SELF_BODY` 全是 terrafront 的原值。
- **只有三处必须偏离，都标了 `LAAS:`**（都是"第一人称 vs 追尾相机"）：
  ① `eyeOut`（眼在锥内归零）：terrafront 用 `sqrt(cPerp2) − tan·clamp(cv,0,len)`，前提是
  相机在锥顶**前方**；追尾相机 `cv ≈ −3.3` 会让锥壁半径塌成 `sqrt(cPerp2) ≈ 0`，整条柱压到
  22%。改成"到**截断锥体**的距离"：锥顶后面取到锥顶的距离、超出锥尖取到基圆边缘的距离、
  中间取到锥壁的垂距。
  ② 同轴门从 CPU 挪回**逐像素**（terrafront 本来就是逐像素）。CPU 侧每帧一个角度会变成
  整屏一起跳。
  ③ `len` 必须夹到射程：`castSegment` 会返回超过它被问的那段距离，山脊在 120 m 外时曾把
  `len` 喂成 120 m，而 SpotLight 的 `distance`（也就是光斑）60 m 就死了 —— 光柱会亮在光斑
  够不到的地面上，正是 terrafront P186 修掉的那个不一致。
- **采样区间只能是"锥体内的弦"**：`tLo = max(max(min(r0,r1), lo), 0)`、
  `tHi = min(min(max(r0,r1), hi), sceneDist)`，`ok = A > 1e-4 && disc > 0`。
  `A ≤ 0`（视线落在锥的半角以内）terrafront 直接丢，这里也丢 —— 不要取补集。
  **P345 把这里换成"整段轴向区间 `[tA,tB]`"是致命错**：弦只有几米、轴向区间有 45–60 m，
  8 个采样点里 6 个落在锥外，每个落在里面的点各自点亮一片锥体横截面 —— 屏幕上就是一叠
  竖窄缝（P346 实测 6 条：宽 ~50 px 不变、高 96→403 px 递增，间距随距离增大）。
  `TORCH_STEPS` 只要 ≥5 就够，因为采样点全在弦上、彼此重叠。
- **轴向衰减只在可见弦的中点采一次**（terrafront P186）：`sMid = clamp(cv + (tLo +
  visible·0.5)·dv, 0, len)`，再乘 `1/d^decay × (1−(s/len)⁴)²`。逐采样点乘会毁掉它 ——
  每片薄片亮度不同，正是"一叠圆片"的第二个成因。
- **轮廓必须靠 `rim` 羽化，不能靠弦长**：掠射过锥体的视线仍然穿过截断锥的远半部，所以弦长
  一直顶在最大值、到轮廓处才跳到 0，那条跳变就是硬直线。`rim = smoothstep(0, tan·2·0.031, A)`
  把 `A` 当轮廓坐标用；阈值**必须 ∝ tan**（固定阈值会让羽化宽度按 1/tan 缩水）。
- **同轴门宽度不能收窄**：`AXIS_FAR = 0.3256`（18.6°）不是随手写的。顺着光轴看时，落在半角
  以内的视线全是 `A ≤ 0`（弦被丢掉），中间是空的，只剩 θ 外面一圈**环**。窄门会让这圈环
  露出来（P346 实测：门窄到 6°，同轴帧的光柱面积 0.16% → 2.65%），那正是 P340 修掉的
  "准星周围的亮环"。门按 δ=angle(ray,axis) 逐像素算，smoothstep 从 `θ+1.2°` 到 `θ+18.6°`。
- **P347：尘埃丁达尔是粒子材质里的一项 emissive，不是新光源，也不是 PostStack 的活**。开火之所以能照亮尘埃，是因为 `MuzzleFx` 的 PointLight 照在 `src/gpu/passes/Particles.ts` 的 MeshStandard 粒子上；手电的 SpotLight 在锥顶后 3–5 m，可见柱体大多超出灯的有效射程，亚像素粒子看不出来。现在 `torchBeamWorld.dustGain`（同一份锥体描述符，独立于 `torch.beam` 的 F1 行 `torch.dust`）喂进粒子 uniform，锥内粒子按 `decay^1.6` + 末端 taper 发光。`dustGain` 关灯/白天自动归零。
- **P358：粒子总数 131,072 → 13,107（正好一个数量级），改动只有 `PARTICLE_COUNT`**。盒子（±36/±24 m）、速度、尺寸、寿命、类型重掷全不动，所以除了密度没有任何东西需要重调。**副作用是 P347 的"光柱里一颗颗尘埃"失效**，而且不是亮度问题：手电锥（3–8 m、tan 0.27）约 37 m³，0.052 颗/m³ → 锥内平均 ~2 颗；把 `TORCH_DUST_SCALE` 从 42 抬到 420 实测也救不回来（亮点 0.080% vs 噪声底 0.074%），因为**亮度不能替代不存在的颗粒**。所以增益留在校准值 42，离散那一半在当前密度下休眠——玩家看到的光柱是 PostStack 的连续体。`probe-torch-dust.mjs` 现在按 `stats.counters.particles < 60000` 自动 SKIP 那条判定，而不是报 FAIL。要把尘埃 glint 找回来必须给它**独立种群**（约 20k、半径 12 m 内），别调增益。
- **P348：不要放大锥内粒子的 billboard，也不要补 alpha**。曾经放大 ≤4.5× 让亚像素尘埃可见，但转视角时 TRAA 用身后深度重投影这些透明 quad，一串历史帧被拖成亮链——逐帧实测亮点占比 0.01%→0.07%（8×），停下来收敛回 0.01%。用户原话"没必要放大吧"是对的：被照亮的尘埃不会变大。现在只靠 emissive，粒子尺寸进出锥体恒定；代价是远处尘埃看不清（符合物理，近处仍可见）。别再加运动门限去掩盖——那是在给错误方案打补丁。
- **P347 雷区：`positionWorld` 在粒子片元栈里不是粒子的世界坐标**。NodeMaterial 的片元 varying 来自未位移的原始 plane 顶点，`mat.positionNode` 的模拟缓冲位移不会反映进去。锥体判定（顶点侧算尺寸、片元侧算 emissive）都必须直接读 `P.xyz`。诊断参数 `?partdbg=3` 把锥体项画成红色：用错坐标只有 0.005% 红像素，用对是 11.658%。不要靠"亮度看着差不多"判断，先做这个二分。
- **沿轴看本来就该是一团软光**：走路时手电沿身体朝向保持水平（P184），抬头/低头就能让锥体
  横穿视野；ADS 时手电收敛准星、视线永远沿轴，此时看不到"柱"是几何事实，不是 bug。
- 量测这类低幅度叠加项时**别用开/关截图差分**：光柱一亮，自动测光把整幅压暗，差值会
  变成负数（实测 −6.5 灰阶）。要看的是"变亮 >6 灰阶的像素占比"（P343 实测 5.5%）。
  另外**准星 HUD 画在屏幕正中**，读中心像素读到的是准星，不是 shader。
- **要看光柱本身长什么样，把 `post.outputNode` 临时换成 `clamp(torchBeam·k, 0, 1)` +
  `NoToneMapping`**（P345）：这样光柱项单独成图，没有场景运动、没有自动测光反馈，肉眼能
  直接看出弧线/台阶，也能对相邻像素做阶跃统计。改完记得把这两行和 `setTimeOfDay` 前的
  调试行一起删干净——本轮就因为漏删，误判了"画面变黑"是回归。


### 6.7 水

- 默认 **TSL 水面**（`src/client/waterFallback.ts`）：双波谱（开阔海 / 河道互斥）、幂律
  非均匀网格、解析法线、Fresnel 天空反射。`?water=fft` 是 SeedOcean 备选——它的 reflector
  每帧多渲一遍全场景，强度设 0 也压不掉。
- 波幅必须**按河深标定**：河道总幅 0.65 m < `RIVER_DEPTH` 1.35 m，否则整条河在翻。
- 泡沫只有 **Jacobian 折叠**能出白浪；别用 crest 门控、别拿噪声当 aged。阈值必须跟波谱联调。
- 性能红线：泡沫噪声单层 `gradNoise`；4 次 fbm/像素会让 WebGPU 117→46 fps。
- **角色踏水（P349 / P350）**：`FootRipple.ts` 是 32 m / 256² 的高度+泡沫能量场，**固定 1/60 s 步长**
  （波速/阻尼/泡沫衰减都按步不按帧，否则 120 Hz 行为不同）。注入原语是**胶囊线段**
  `addStamp(ax,az,bx,bz,radius,strength,foam)`：身体每帧沿走过的路径盖章（尾迹），
  脚落时在**落地脚**（`Avatar.plantedFoot()`，取较低的脚踝）盖章，**每条在水里的腿**
  另有一个持续的小泡沫环（`Avatar.footWorld(0|1)`，量子累加发出，与刷新率无关）。
  振幅必须按 `扫过距离/(2r)` 归一，否则慢走会在身下挖坑。泡沫能量在 b 通道，
  `WaterMaterial` 用 `rippleField()` 一次取样同时拿高度和泡沫。
  - ⚠️ **盖章剖面必须是"轴上 1、边缘 0"**（`0.5 + cos(π·d/r)·0.5`）。写成减号就变成
    "轴上 0、边缘 1"：每个章在半径处画一圈环、身体下方什么都不压，环向外传播后陡峭
    波前到处触发浪尖起泡，**整片水面被涂成白雾**。P349 的"涟漪范围太大"和 P350 的
    "白漆"都是这一个符号。
  - ⚠️ **泡沫是"能量定阈值"，不是"能量×图案"**。乘出来的是每个能量下都存在的均匀灰膜
    （读作"水面上的雾"）。阈值要按噪声自身分布标定（本例 σ≈0.10：`th = 0.72 − 0.32·e`），
    否则能量还剩 70% 时覆盖率已掉到 2%，尾迹只剩 0.7 m。
  - 浪尖起泡必须带**高度门**（`h > 0.035 m`）+ 硬上限，否则任何涟漪都会沉积。
  - 涟漪斜率增益不能太小：0.13 时一个 0.1 m 的脚落环只把水面倾斜 <6°，在天空反射下
    完全看不见（现在 0.42，clamp ±0.7）。
- **涉水水声 / 远端尾迹（P351）**：
  - ⚠️ **角色本体湿痕已在 P355 删除**（owner 觉得效果不好）。`player.ts` 的 `applyWet` /
    `setWet` / `wetY` / `wetAmt`、游戏层的湿痕动力学与 `wetInfo` / `setWetForce` QA 钩子、
    `probe-wade-beauty.mjs` 的 `PHASE=wet` 阶段全部移除，材质回到默认 `color`/`roughness`。
    下面三条是当时的踩坑记录，**要重做湿痕时再读**：
    - 湿痕走 `colorNode` / `roughnessNode`，但**必须建在 `materialColor` / `materialRoughness`
      之上**——它们就是 three 默认路径用的引用节点（`color×map`、`roughness×roughnessMap`），
      重建贴图采样会把底色图集弄丢。`@types/three` 把这两个标成裸 `MaterialNode`（无运算符），
      要 cast 成 `NV3` / `NF`。
    - 粗糙度只能乘到 **0.5**：0.3 时湿了的小腿护甲直接镜面反射天空，出现发白的带子。
    - 湿线边缘要加 `sin` 起伏，尺子画出来的水平线读作贴花。**即便如此 owner 仍判定不像湿布**——
      单纯"压暗 + 降粗糙度"在裤腿贴图上读作一条刷出来的色带。
  - 水声是**程序合成**（`/sfx` 没有水素材）：脚落两层（下滑带通的水雾 + 240 Hz 低通的入水体）
    + 一条跟速度走的循环噪声床。`audio.wadeStep(depth, effort)` / `audio.wadeLevel(depth, speed)`。
  - 远端玩家按同一公式盖章（限 14 m 内）。
- **涉水阻力（P352，`shared/movement.js`）**：`wadeFactor(depth)` 线性把顶速从 1 压到
  `WADE_MIN_FACTOR = 0.35`（`WADE_DRAG_FULL = 1.0 m`），冲刺在 0.15→0.6 m 之间消失。
  能放在 `stepPlayer` 里是因为 `waterLevel()` 是**共享纯函数**，两端不可能算出不同值
  （和 slope 曲线、AIM_SPEED 上限同一个论证）。实测：干地 1.77 / 胫深 1.49 / 及腰 0.64 m/s。
  - ⚠️ **laas 没有深度钳制**：`WALK_MIN_HEIGHT` 在全仓零引用，可玩圆盘内最深 5.21 m。
    所以互动门限不能再写 `depth < 1.6` 之类——那恰好在最深的水里把整套互动关掉。
    腿环只在 `LEG_COLLAR_MAX = 0.95 m` 内画（印章是 2D 的，深脚画环会浮在正上方水面），
    更深时改在身体中心盖躯干环。
- **深水硬门（P353，`shared/movement.js`）**：`WADE_MAX_DEPTH = 1.4 m`；1.0→1.4 m 再乘
  `WADE_DEEP_FLOOR = 0.35`；`wadeBlocked(d0,d1)` 拒绝结束于限深之外的步子，但**只拦"变更深"**
  ——已经在限深外的身体往浅处走永远放行，否则会把人困死。
  - 回退链缺一不可：整步 → 逐轴 → **等深线切向** → **往浅处爬**（`WADE_SCRAMBLE_SPEED`，
    只在 >1.0 m 且玩家正往浅处推时触发，无视 50° 爬坡墙）。
  - ⚠️ **深水里淡出坡度下滑**（`WADE_SLIDE_FADE_START/END` = 0.6/1.0 m）：42° 岸上 2.7 m/s 的
    下滑会压过 0.1 m/s 的上坡输入，整步指向限深、逐轴全被拒 → **任何方向都动不了**。
    门不能靠"和外力对抗"来保证安全。
  - ⚠️ **位移不足 `STEP_EPS = 1e-4` 不算一步**：否则逐轴回退会接受 `dz = 1e-11` 的浮点噪声
    当成功，每帧清零上坡速度、并让后续候选没机会尝试。
  - `tools/test-wade-limit.mjs`（纯 Node，1 分钟）：随机 + 19 个深水格 × 8 方向定向冲撞
    （必须真的撞到限位，否则是空过）+ 丢进 5.21 m 最深格 16 方向都能出来 + 干地速度不变。
  - **改了 `shared/movement.js` 必须重启 8791**，否则服务端进程里是旧模块，两端位置会不一致。
  - `tools/probe-wade-speed.mjs`：选点必须提供 **5 m 直线且全程在深度带内**的走法，
    否则测的是上岸后的干地速度；干地点要限 r ≤ 300 m，否则 `clampToWorld` 把身体钉住。
- **V 形艏波（P354，`FootRipple.ts` + `TerrafrontGame.ts`）**：尾迹的 V 不是"再画一层"，是**两个
  真 bug 修好之后波动方程自己长出来的**。
  - ⚠️ **补丁跟着玩家平移 = 把整个波场拖着走**。`setCenter()` 每帧写 `uCenter` 却不移动纹素，
    而内核按 `uCenter` 把纹素换算成世界坐标，于是波场以走路速度整体滑过世界；**在身体参考系里
    场是静止的**，尾迹不可能拖在身后，环还会跑到身体前面。修法：中心量化（偏离 >`5 m` 才动）、
    只动**整数个 cell**、位移用 `uScroll` 在下一次读取时施加（越界读返回 0，不回绕）——精确平移，
    零平流误差。**任何"每帧把 patch 中心设成玩家位置"的写法都是这个 bug。**
  - ⚠️ **波速必须低于身体速度**才有马赫/开尔文锥（半角 `asin(c/U)`）。`WAVE_K = 0.42` 是
    3.44 m/s，比任何涉水速度都快，所以只有同心环。现在 `RIPPLE_WAVE_SPEED = 0.55 m/s`
    （胫深 1.49 → 21.7°，干地 1.77 → 18.1°，贴开尔文 19.47°；及腰 0.49 退回亚临界）。
    阻尼按 **reach** 反算（`VISCOSITY = 0.5**(dt/2.0)`），不是按时间常数。
  - **偶极子比例是量出来的**：身体印章（凹）与前方堆起（凸）之比 1:1 时锥臂是**凹槽**
    （波峰 1–2 mm），而 `WaterMaterial` 的浪尖白沫只取正高度（`wade0.x.max(0)`）——凹槽尾迹
    **根本不画**。0.35 : 4 才得到 45→20 mm 的波峰臂。脚落印章要降到 0.6×（旧值 0.15 m 深、
    1.1 m 宽，辐射的环会把臂撕碎），身体泡沫能量降到 0.35×（否则中线白带盖住分叉）。
  - `tools/sim-bow-wake.mjs` 是**离线孪生**（同一波动方程跑 CPU，直接量臂角与波峰高度）。
    改 `FootRipple` 的常数必须同步改它；浏览器里量不出"臂是凹是凸"。
  - `tools/probe-bow-wake.mjs`：俯视连拍。两个坑：① 从探针写 `controls.yaw` **只转相机不动身体**
    （权威握着自己的 yaw），走廊方向固定 -Z；② 不置 `orbitLatched` 时 `input.ts` 70 ms 内把
    orbit 偏移衰减回 0；③ 走之前必须再点一次画布拿焦点，否则 W 落空。
- `FootSplash.ts` 三层（仍是一支 instanced draw，640 实例 / 每次脚落 56 个）：
  ① **冠片**是"从水面脚环拉到抛出尖端的水膜"（粒子 = 尖端，四边形连基点与尖端，宽度
  随环半径张开）；② **水滴必须用球面法线**——用平面视线法线会让菲涅尔恒为 0.04，
  水滴变成 96% 纯折射 = 看不见；尺寸走**幂律分布**；③ **水雾层**（大而软的噪声侵蚀片，
  膨胀慢散）——没有它就只剩 CG 粒子感。爆发是**方向扇形**（±126°，无方向时整圈）。
  `warmupSplash()` 必须同时预热涟漪 kernel。
- **验证用 `tools/probe-wade-beauty.mjs`**（涉水连拍对照图）。`probe-foot-ripple.mjs` 是
  数字探针、截图在走停之后（场已衰减），**审美判断必须用前者**。跑之前先把时钟钉到
  白天（`net.sendTime({h:11,s:0,a:false})` + 乐观喂 `onTimePacket`），否则傍晚起探针
  会拍到全黑画面。`QUERY="&waterdbg=1"` 直接看泡沫通道，定位"泡沫到底在哪"最快。

### 6.8 植被预算

- `veg.*` 是**画质档**参数 → 进 QUALITY localStorage，**不进 `debug-settings.json`**。
- 实时可调：`treeDensity / treeFar / bushRange`；**需要 rebuild**：`grassRange`（构造期
  buffer）、`bushDensity`（buildPlants 一次写实例）。
- 灌木淡出要**给两个材质都传 fade**（wood + leaf）；花走 `applyBushRangeFade` 且材质
  `alphaTest > 0`。
- 空组隐藏（`readStats` 异步回读驱动 `mesh.visible`）必须排除 hero / 近景石头 / 近景树，
  并加转头保护：恢复延迟 = 回读周期（实测 273 ms），玩家 0.4 s 内会转头看到的东西不该参与。

### 6.9 性能与管线预热

- 当前瓶颈是 **CPU submit**（~11–13 ms/帧；同页 16× 少像素只省 1%），GPU 还有 ~10 ms 余量
  → "加画质"比"减画质"更接近免费。
- 新材质 / 网格 / compute kernel 首次被绘制或 dispatch 必然现编管线，体感是一次卡顿
  （已知 110–150 ms 级）。新增可视内容的强制项见 §4-8。
- 测量纪律：关掉所有 Chrome 窗口（13 个 tab 能把 71 fps 读成 39）、同页 A/B、走 CDP
  `TaskDuration`。单次采样不能当基线。
- **P356 归因（2026-12-06，单页交替 A/B 中位数，1440p）**：`gpuPasses` 时间戳在这个 build
  里是坏的（584 draw 的场景合计 1.6 ms、`r.scene` 报 0.02 ms），**不要用它归因**。可信数字：
  - 水面整体（6 层 clipmap + 着色器 + 涟漪场采样）：1080p 0.8 ms、**1440p ≈ 0**。
    着色器单条款（SSR 18 步 / 地平线 4 采样 / 泡沫 4 噪声 / 涟漪梯度 4 / GI）各 0.6–1.2 ms，
    合计仍在噪声内 → **涉水那套美化不背帧率的锅**。
  - **森林 6.3 ms(1080p) / 9.4 ms(1440p)**，其中级联专用 shadow-only 投影体与颜色 pass 各约
    一半（1440p 各 4.7 ms）。草 1.1 / 树冠 0.5 / 远景壳 ≈0。
  - `CAST_CASCADES` 4→2（只留近两级联的植被投影体）：+2.8 fps / 1.2 ms。`?vegcast=4` 回退。
  - 树冠 depth prepass 复测：**仍然是负收益**（1440p 开 prepass 39 vs 关 41.8 fps），
    别被"过绘制 3–8×"的直觉骗了。
  - 跨页数值在这台机器上不可比（同 build 同开关 42 vs 65 fps，两次 baseline 差 +3.5）；
    多开页面会被 Chrome 遮挡降频。**唯一可信测法：单页内交替 A/B 取中位数**
    （`tools/probe-water-ab.mjs`，`TARGET=water|forests|grass|farShell|canopy|vegCasters|vegFarCasters|prepass`）。
- 本机 headless + swiftshader 会让 WebGPU `requestAdapter` 返回 null → 回退 WebGL2（假阴性）。
  植被 / 夜间 / 动效验证要 `HEADED=1 CHANNEL=chromium`。

### 6.10 F1 调试面板规则

- 只有 `persist !== false` 的绑定进自动保存；保存是**整文件 collect**，所以"复位"必须
  连存档键一起 `delete`（P196/P330），否则下次开机又被旧值覆盖回去。
- 面板分区按**前缀**过滤：新增控件必须在 HTML 里给它找个分组，否则控件静默消失（P310）。
- 行数一多就分组，但**别按需重建 DOM**——只切 `display`，否则 `bindings` 里缓存的 input
  引用会集体失效、自动保存和探针全静默（P332）。
- **P301 渲染档位（`#qa-tier`，高/中/低）**是一个"命名预设"，不是第二套系统：它只写
  `veg.castCascades` / `veg.lodScale` / `csm.maxFar` / 渲染分辨率四个已有滑块的活值，
  写完 `syncValues()` 让行跟着动。**存在 localStorage（`laas.renderTier`），不进
  `debug-settings.json`** —— 那是全房共享的，弱机不该改主机的画质。
  - **渲染分辨率是独立一行（`res.scale`，百分比），语义是 `bootDpr` 的倍数**，不是 dpr 数字、
    也不是 dpr 上限。旧的 `render.dpr` 用 2/1/0.7 做**上限**，在 1× 屏上「高」和「中」
    渲染出的是同一张图（恰恰是最需要中间档的机器），1.5× 屏上又全都缩了。
    现在 high 100% / mid 85% / low 70%，任何屏都真的是一档一缩。
  - 手动拖分辨率 → 存 `laas.resScale`（localStorage），刷新后仍生效；**换档位会覆盖它**
    （一次点击 = 一整套预设）。档位选择本身也把该值写进同一个 key，所以刷新后看到的就是
    上次的真实分辨率。分辨率行同时显示 `画面 1280×720 → 渲染 1088×612（85%）`。
  - 带 `?lodscale` / `?vegcast` / `?dpr` 的探针页**不套存档档位、也不套存档分辨率**
    （URL 优先，分辨率钉 100%），否则旧档位会静默改掉探针基线。
  - `csm.maxFar` 改了必须 `updateFrustums()`：`CachedCsmShadowNode` 只在太阳移动 ≥2° 时
    重拟合，不主动失效的话阴影图会一直是旧预算。`csm.camera` 为 null（首帧 `_init` 前）
    时**别调**，`_init` 自己会用新的 maxFar 跑一遍。
  - `terrain.canopyShell` 因低档会关它，已改 `persist:false`：自动保存是整文件 collect，
    否则弱机会把自己的画质裁剪写进全房共享存档。

### 6.11 验证工具索引

- `tools/probe-*.mjs`（约 140 个）= 每个 bug 的回归探针，**命名即用途**；新 bug 修完必须
  留下一个，别只修不钉。
- `tools/verify-*.mjs` = 数据一致性（河流 / 障碍物 / 烘焙默认值 / 石头碰撞）。
- 丧尸专用的纯 Node 工具（不打浏览器）：`zombie-metrics.mjs`（三身 × 四槽的重定向指标、地面速度、
  配速、姿态包络）、`bake-hit-capsules.mjs`（HBC5 烘焙 + 覆盖率/命中率/空放）、`retarget-test.mjs`
  （naive vs world 对照）、`inspect-glb.mjs`（不解码 GLB 只看 JSON chunk）、`rig-compare.mjs`（两骨架几何对比）。
- `tools/shoot.ts` / `compare.ts` / `battery.ts` = 出图与批量对照（截图进 `shots/`）。
- 探针三个常踩的坑：⒜ 开火是"按住"判定，短点击落在抬枪窗口里一发都打不出；
  ⒝ `shotLog` 记的是**命中**不是发数（朝天开枪恒为 0），发数读 `/health`；
  ⒞ `page.evaluate` 里的长块要当**字符串**传，否则 tsx 注入的 `__name` 会 ReferenceError。

### 6.12 启动与加载屏（P357）

- 入口 DOM 在 `index.html`：`#boot`（**z-index 25，压住 `#overlay` 的 20**）→ 原生
  `<progress id="boot-bar">` + `#boot-msg`（`role="status"`）+ `#boot-pct` + `#boot-elapsed`。
  `#boot[hidden]{display:none}` 这行**不能删**：ID 选择器压过 UA 的 `[hidden]`，少这行
  隐藏之后仍有一层全屏透明层在参与合成。
- `src/core/BootUI.ts` 三条契约：① `set()` **单调不回退**（阶段回调先后无序，进度倒退
  读作 bug）；② `span(from,to,label)` 给长阶段切子片；③ 100 ms 秒表——单帧编译管线能
  阻塞十几秒，只有百分比无法证明"还活着"。元素被 `failLoud()` 置 `display:none` 时秒表自动停。
- `Engine.settle(frames, onFrame?)` 带逐帧回调。**首帧 6 帧要花 14 s**，逐帧报
  `编译着色器 3/6` 比一个 96% 卡 14 s 诚实。新增的长等待环节一律走它或 `span()`，
  别再写裸 `await`。
- **实测（2026-12-06，`tools/probe-boot-timeline.mjs`，headed + `--use-angle=d3d11`）**：
  冷启动 **~63 s**、热启动 **~31 s**（驱动着色器缓存命中后）。分布：场景构建 14.5 s
  （其中八面体代理采集 11 s，5 个树种各 ~1.5 s）+ 首帧编译 14 s（Dawn 现场编译全部
  pipeline，单帧最长 10 s）+ warmups 1.5 s。**21 MB `laas-heightmap.bin` 只占 54 ms，
  不是瓶颈**；服务器 `cache-control: no-store` 让它每次重下，局域网内无所谓。
- **HUD 必须等 `entered`**：`net.onWelcome` 在启动期就会到达，原来直接
  `hud.classList.remove('hidden')` → 玩家还停在菜单，血条/弹药/准星已经露在菜单四周。
  现在 `onWelcome` 只在 `entered` 为真时显示 HUD，正常路径由「进入战场」负责。
- 阶段文案一律中文（`Heightfield.ts` / `TerrainScene.ts` / `VegLibrary.ts` 里的 `progress()`）。
  加载屏是玩家直接看的东西，新增阶段别写英文——原本中英混排，读起来像半成品。
- 预埋的口子（还没做）：八面体代理采集 11 s 可落盘缓存或降采样；首帧 pipeline 编译
  14 s 可以吃 Dawn 的 pipeline cache 持久化。

### 6.13 地图编辑器 / 上帝模式（P363）

**权威在哪**：编辑态在 `src/editor/`，固化后的世界在 `public/terrain/fixed-props.json`
+ `fixed-props-obstacles.bin`。运行时没有第三个地方。

- **入口 `G`**。进模式会做四件事，缺一件都会坏：① `game.setEditFrozen(true)`（不调
  `passInput`/`stepPlayer`、上行发零位移）② `game.setFreeCam(true)`（第三人称 boom 不许
  写 camera.position）③ `controls.setPanelMode(true)`（**必须**：canvas 的 click 会重新抢
  指针锁，正好吞掉放置那一击）④ `net.sendGm(true)`（服务器 `player.gm`，`damagePlayer`
  直接 return）。
- **相机是 `EditorCam`，不是 `freeFly`**。`freeFly.ts` 被 F1 复选框和所有 probe 用着，
  靠指针锁转视角；编辑器要可见光标。两者互斥：进编辑器强制 `freeFly.enabled=false`，
  退出还原原值。**不要把编辑器逻辑塞进 freeFly**。
- **落地点必须走 `GroundPick`（高度场步进 + 二分），不准 raycast CDLOD 网格**：网格顶点
  随 LOD 每帧变，同一个屏幕点会落到不同的世界坐标，而且和权威行走的 `heightAt` 不是同一
  个面。射线朝上/出界返回 null，ghost 变淡。
- **真树材质能脱离 `instanceVeg`**：`PoolPart.make()` 只造着色节点，实例变换（`positionNode`
  / `castShadowPositionNode` / `maskNode` / `gbase` 读取）全在 `instanceVeg()` 里后挂。
  所以独立 `InstancedMesh` 直接用 `make()` 是合法的——但 **R2 级几何**（R0 是 10 万三角
  英雄树，几百个实例就崩）。带 `consts` 的池要自己补顶点属性（`PropCatalog.geoWithConsts`）。
- **固化 = 注入 scatter，不是另一套绘制**。`runScatter(renderer, hf, seed, fixed)` 在四个
  `append()` kernel 之后跑 `injectFixed`：CPU 写 staging storage buffer → 一个 compute
  kernel 走同一个 `append()`（atomic 计数、容量检查）。所以放置的树拿到同样的剔除、
  LOD 环、风动、阴影。**别用「再建一个 InstancedMesh 长期存在」来代替**——那会同时存在
  两套 LOD 和两套阴影，且重启后不会自动加载。
- **新增资源 = 加一条 `KIND_TABLE` + `fixedProps.js` 的 `PROP_CLS`**（两处必须同时改，
  后者给固化用）。房子的 `cls = -1`：不注入散布，只进编辑层 + 碰撞表。
- **碰撞是第二张表，不是改第一张**：`tools/bake-props-obstacles.mjs` 只读 JSON（记录里
  自带 `h`/`r`，脚本够不到 veg catalog），写 `fixed-props-obstacles.bin`；
  `obstacles.appendObstacles()` 合并并**重建 broadphase**。重跑 `bake-obstacles.mjs` 不会
  带上 props，别指望它。
- **`/api/props` 会自己烘焙**（`execFile` 内联跑脚本），写 JSON 时**同时写 `public/` 和
  `dist/`**：静态 handler 只服务 dist，不镜像就得 rebuild 才生效。
- **验证**：`npm run probe -- 300 node tools/probe-editor.mjs`。判据是三角数、角色零位移、
  相机位移、像素差。**不要靠看图判断**（用户规则：截帧/视觉判读要单独下令）。

### 6.14 丧尸：身体 × 动画池 × 重定向（P389 起）

**结构**：`characters/` 与 `motions/` 分开后，三具身体（`body_man` 54 骨 Mixamo / `body_woman_1` 71 骨
bind 0.688 / `body_woman_2` 71 骨 bind 1.967）共用 11 个 motion（全在同一副 71 骨 1.7324 m 骨架上）。
`enemyKindOf(id) = id % 3 + 1`，0/3/6 男、1/4/7 小女、2/5/8 高女；每种的 4 槽池见 `KIND_MOTION`。

- **clip 永远不直接播**。`AnimationMixer` 只用来摆源骨架，身体靠 `src/shared/zombiePose.js` 的
  `framePose()` 重定向（旋转增量 → FK 关节位置 → 蒙皮矩阵）。直接改名塞 track 会把身体摊成 3.37 m
  星形——`tools/retarget-test.mjs` 的 naive 列就是这条的反面教材。
- **重定向三条铁律**：① FK 必须传播父级（否则手臂永远平举）；② `rot3` 只能走纯矩阵
  （`setFromMatrixColumn().normalize()` + `makeBasis`），带 scale 的矩阵 `decompose()` 出 NaN；
  ③ `T(p)·Rd·T(−p_bind)` 之后**不要**再乘 IBM（IBM 已含 −p_bind，会双重平移，y0 = −0.5）。
- **查骨名必须过 `canon()`**：`GLTFLoader` 剥掉冒号（`mixamorig:Hips_Armature` →
  `mixamorigHips_Armature`），且身体骨的遍历顺序 ≠ `skinIndex` 顺序，`makeTarget` 必须接收
  `meshes[0].skeleton.bones`。
- **交叉淡入在顶点着色器里混位置，不混矩阵**。`zAnim.z = fadeOld + min(fadeT/0.22, 0.999)`
  （**封顶 0.999**，否则首帧 `floor` 滚到下一个 clip、death 越界），旧 clip 相位走
  `zAnim.x = clip + phase*0.25` 的小数位（顶点 buffer 已满 8 条，加不了新属性）。循环 clip 换档
  **不重置时钟**（idle/walk 同为 1.333 s，相位天然连续），one-shot 才从 0 起。
- **配速 = `speed / (groundSpeed × drawnScale)`**，客户端 `writeSlot` 与服务端 `stepEnemyAnim`
  必须是同一表达式、同一 `1 − exp(−dt·8)`、同一夹取 0.35–3.2；`groundSpeed` 由 `measureGroundSpeed`
  量（最长连续着地窗口），`drawnScale` 是「出场身高 / bind」。**池里没有 run clip，run 槽已删除**，
  冲刺就是同一段 walk 播快一点。改这条先跑 `node tools/zombie-metrics.mjs`：三身 walk 的
  `rate@1.15` 应该都落在 1.17–1.26。
- **命中胶囊 HBC6**：每个 clip 自带 `f32 ground` + `u8 oneShot`，clip 数 = 整池大小（不是 4 槽）。
  半径在 **bind pose（T-pose）** 上拟合 —— 在 idle 上拟合过两次都错（男尸上臂一次量出 0.28 m，
  逐 idle 取中位还有 0.23 m，因为两个「抓痒」idle 抬臂拉腋下皮肤）；`uScale/uOffset` 仍取池首
  idle 的 frame0（必须与客户端 shader 同一个数）。烘焙走同一个 `framePose`，
  `tools/bake-hit-capsules.mjs` 是唯一入口；`probe-hit-capsules.mjs` / `diag-hit-caps-fit.mjs` /
  `probe-socket-motion.mjs` 对着拆包前的老资产，已标 SUPERSEDED（跑起来只打印提示后退出）。
- **改完必跑**：`npx tsc --noEmit` + `npm run build` + `tools/zombie-metrics.mjs` +
  `tools/probe-enemy-zones.mjs`（25 项，含静态回退表、yaw 四向、8 m/s 扫掠、女尸体型四档）。

#### 6.14b P390：动画池按个体随机 + 两条步态 + 近身出抓

**动画库是数据，不是代码**：`src/shared/motions.js` 的 `MOTIONS` 表是唯一注册点，
`MOTION_KEYS`（= 表的键顺序）**就是** clip 索引（boneTex 行 / HBC6 段 / `zAnim.x`）。
**只能追加到表尾**，中间插一行会静默重指所有已烘的行。`slot` 是**角色**（idle/walk/stride/attack/death —
P404 起 `run` 改名 `stride`，见下），
同一角色的多条是**池**；`slot: null` = 留在库里不进池。

- **每个个体随机挑**：`enemyMotion(id)` 用 `idNoise(id, salt)` 按角色加盐（1/2/5/3/4），
  返回四个**池索引**。服务端与每个客户端都从 id 推同样四个数，**不上线**。身体（`enemyKindOf`）
  与动画是两次独立掷骰。
- **三具身体都烘整池**（12 段），客户端 `clipTex` 高度 = 池大小；`zAnim.x = clip + phase*0.25`
  里的 `clip` 因此能到 11（`0.25` 的分数空间足够区分，别把小数位用满）。
- **P404（owner: "冲刺等我换一个动画再加入，现在改成只保留慢走和标准速度，移动速度要匹配动画步幅"）**：
  sprint 档已删除。它从来没有自己的动画——用 2.4 m/s 驱动 walkMid（自身实测 0.84–0.98 m/s），
  而且当时的真 bug 是 `motionGround`（客户端）和 HBC6 的 `ground`（烘焙）都只给 `slot==='walk'` 测速，
  run 池 ground 恒 0 → 客户端 rate 恒 1 → **脚不动、人滑行**。现在两个池都在测速范围内。
  改法：`walkSlow` 归 `walk`（慢走），`walkMid`/`walkMid2` 归 `stride`（标准），速度取**实测步幅中位**：
  `ENEMY_SPEED`=0.42（世界步幅 0.42/0.31/0.69）、`ENEMY_STRIDE_SPEED`=0.91（0.92/0.91/0.98 与 0.84/0.96/0.86）。
  两端 `rate = speed/(ground*scale)` 因此落在 0.59–1.40 / 0.91–1.08，脚自然贴地，不靠时钟去凑速度。
- **步态是身体的属性，不是当下的状态**：`enemyIsQuick(id)`（`idNoise(id,7) < 0.45`）→ `e.quickGait`，
  一只尸体一辈子一个档。所以**没有** `nextRunGait` / 滞回 / 上线 gait flag；两端共用的只有
  「站着吗」阈值 `ENEMY_MOVE_EPSILON`=0.18（回家的 0.55× 慢走档 = 0.23，刚好在它上面）。
  **P405/P408 后这句要补两条例外**：冲刺判档多一个两端共用的 `ENEMY_SPRINT_MIN`=1.5；
  出生冲刺者回家路段**不乘** `ENEMY_HOME_SPEED`（否则掉破 1.5 被切回走路 clip）。
- **P405：冲刺档回归（有真动画了）**：`sprint` 池 = running1 + running2，触发 = `quickGait` 且
  目标 < `ENEMY_RUN_RANGE`(12)，两端共用 `ENEMY_SPRINT_MIN`(1.5) 判档。**速度不是常量**：
  `enemySprintSpeed(id)`（motions.js）= 该 id 抽中那段的实测步幅 × bodyScale —— running1 3.5–3.8 m/s、
  running2 2.0–2.2 m/s，差 1.7×，共享数必让一段滑步；所以 sprint 的 rate 恒 1.00。
  为此 enemies.js 反向 import motions.js（一次**受控循环**：两边都只在函数体内取对方绑定；
  谁要在顶层读对方，先断环）。加第四档（如爬行）照抄这个模式：`slot` 行 + 步幅表 +
  `enemy<档>Speed(id)` + `ENEMY_<档>_MIN` 两端共用。
- **P408：少部分丧尸出生就冲刺**（owner: "少部分丧尸一开始就默认会冲刺"）：
  `enemyBornSprinting(id)` = `idNoise(id ^ 0x5bd1e995, 8) < 0.12` → `e.bornSprint`（12% 的 id，
  和 45% 的 `quickGait` 独立掷骰）。这类尸**无视 12 m 触发**，从第一 tick 起只要移动就是它抽中的
  running clip 的实测步幅（回家也一样，别乘 `ENEMY_HOME_SPEED`，否则掉到 `ENEMY_SPRINT_MIN` 以下会被
  客户端切回走路 clip）。`enemyMotion` 给它们 `sprint` 池的真 clip、`walk` 兜底走标准档而不是慢走。
  **坑**：`idNoise(id, salt)` 的 salt 只是对同一 hash 做模加（`h = base*A + salt*B`），相邻 salt **不独立** ——
  一开始直接用 salt 8，结果 12% 全抽到 running1（3.7 m/s）且和 quickGait 完全不重叠；必须先 XOR id
  再取噪声才算独立。新加独立掷骰一律照这个写法。
- **攻击距离分两档**（owner: "现在距离玩家太远了…命中的距离可以比判断出抓的距离稍远一点"）：
  出抓 `ENEMY_ATTACK_RANGE` **1.7 → 1.15**（1.7 时两具身体还差一条前臂，读作打空气）；
  命中 `ENEMY_ATTACK_HIT_RANGE` **1.45**（挥击开始到接触之间，尸体会继续走近约 0.3 m，
  退半步仍应算中）。`stepEnemy` 的停步线从 `range*0.8` 改成 `range−0.1`，否则 1.15 的
  `*0.8` 会把两具身体叠在一起。攻击锁窗按**该个体自己的 attack clip 长度**（1.8/2.5/3.4 s），
  命中帧仍是 `ENEMY_ATTACK_HIT_FRACTION`（clip 上的比例），不是固定秒数。
- **P419 攻击不再原地挥空**（owner: "攻击移动中的玩家经常 miss"）：根因是命中只在
  `HIT_FRACTION` 那一 tick 测一次，而前摇 0.58–1.09 s 里玩家走 1–2 m，尸体却一直钉在原地。
  修法两件：①`lungeEnemy()` 在锁窗内沿触发时冻结的方向前冲，`ENEMY_ATTACK_LUNGE_SPEED=2.4`、
  上限 `1.8 m`，到 `PLAYER_BODY_RADIUS+MOB_BODY_RADIUS+0.02` 停住；②`pendingMobHits` 的
  条目带 `until = at + ENEMY_ATTACK_HIT_GRACE(0.12 s)`，命中帧没中会再测约 4 tick。
  **不是无脑必中**：冲刺 4 m/s 仍能跑出（探针断言），横移也离开冻结的冲刺线；改这两个数先跑
  `probe-player-block` 第 8 组。
- **P419 围攻收口**（owner: "围攻时玩家会被堵住无法逃脱，但还是容易卡位逃脱"）：
  `ENEMY_SEPARATION 1.6 → 1.2`（两尸间距 1.2 < 玩家通过所需的 1.5 m，环上每个缝都堵死，
  两具 0.4 m 身体间仍留 0.4 m 空），并在 `stepPlayer` 里加 `sweepBlockMobs()`：**先扫移动**，
  在第一次圆交会处截停、把剩余位移投影到切线，最后仍跑 `blockOutOfMobs` 兜底。
  只改间距不改扫掠，斜着一步仍可能落到环外；只改扫掠不改间距，1.6 m 的缝本来就是合法通道。
- **P419 跑步概率**：`enemyCanSprint(id)` 改为独立掷骰 `idNoise(id ^ 0x27d4eb2d, 9) < 0.32`，
  不再复用 45% 的 `quickGait`。这样"少跑步"不会把标准走路的丧尸也变成慢走；出生冲刺 12% 不变。
  `stepEnemy` 与 `enemyMotion().sprint` 必须用同一个 `canSprint`。
- **钩绳（P399，owner: "开始游戏没怎么遇到丧尸"）**：以前 tick 里无条件把**最近玩家**塞给
  `e.target`，不看距离 → 1024 只全部朝最后在线的那个人走，几分钟就把整岛塌成一坨；
  下一个玩家在新位置出生离那坨几百米，读作"岛上没丧尸"。现在只在
  `best < ENEMY_AGGRO_RADIUS(55)` 或 `tick < e.aggroUntil`（中弹后 8 s）时才给目标，
  否则 `target = null`，`stepEnemy` 走"回家"分支（`hx/hz` 出生点、`ENEMY_HOME_RADIUS` 15 m
  内不动、外以 0.55× 速度踱回）。**档位 stride 仍用真实距离**，别顺手把 far 档也改成 aggro 判据。
  排查手法：新开一局数 `net.mobs` 的距离直方图——种群摊开时 50 m 内约 7 只 / 150 m 内约 99 只；
  如果"某个 session 50 m 内 900 只、下一个 session 几十米内 0 只"，就是这个抱团问题复发了。
  探针 `probe-enemy-leash.mjs`（4 项：远端 20 s 平均 Δd 必须 ≈0、近端必须 ≈−15 m、走到 0.75 m 并掉血）。
- **一次性首刷（P409）**：`initialSpawned` 是一生的总量计数，首刷 1024 只、每 tick 64 只（0.5 s 刷完），
  **尸体老化后不再补** —— 别把"补到 ENEMY_MAX_TOTAL"的逻辑放回去，一场必须能清场。
  范围用 `sampleEnemySpawn(players, Math.random, ENEMY_INITIAL_INNER, ENEMY_INITIAL_OUTER)` =
  中部 12%–68% 岛半径；后两个参数有默认值，别改别的调用点。
- **枪声听力（P409）**：`src/shared/hearing.js` 零依赖放默认半径（霰弹 130 / SMG 190 / 卡宾 250 / 步枪 320 m，
  按真实枪声可辨认距离），F1 五项滑条经 `net.sendHearing` 下发服务端。服务端 `alertByGunshot` 在 `fire()`
  开头唤醒半径内所有活尸：写 `hearUntil` + `hearTo`，tier split 里 `heard` **优先于 P399 钩绳**，
  追开枪者而不是最近玩家；和 `aggroUntil`（中弹）分开存，避免换目标。
  **探针坑**：快照 far 行只在 `mf` 帧发，单帧数 id 只有 150–200，必须跨帧取并集才量得到 1024；
  假客户端发一次 input 可能被 ammo/cooldown 拒（`shots` 不涨→唤醒 0），判失败前先看 `/health.shots`。
- **加动画/模型**：`node tools/zombie-import.mjs`（不带参数 = 盘点 export 目录与已注册项）；
  `node tools/zombie-import.mjs zombie_walk_mid3.glb` 会拷进 `public/models/zombie/motions/`、
  读出动画名与时长、打印该粘的 `MOTIONS` 行。加完**必须重烘** `bake-hit-capsules.mjs`（索引即池序）。
- **三份 `SLOT_CLIPS` 不要手写**：它由 `slot` 派生。`hitCaps.js` 的 `HIT_CLIP_FIRST` 只是
  「某角色池首」的便利值（探针用），**不是**任何个体真播的 clip。
- **循环时钟必须按 clip 长度回绕（P412）**：两端都是
  `if (t > len * 4) t -= len * Math.floor(t / len)`（客户端 `enemyFleet.writeSlot` ↔
  服务端 `stepEnemyAnim`，**改一端必须同步另一端**）。别回到 `if (t > 60) t = 0 / t -= 60`：
  60 不是任何池 clip 长度（1.8 / 2.5 / 3.4 s）的整数倍，`floor(t*fps) % count` 每约 60 s 跳一帧 ——
  客户端步态抽一下、服务端命中胶囊同秒错位，正在挥爪的那一下就漏判/误判。
  `len` 的整数倍回绕在 `t*fps mod count` 下是恒等变换，所以相位完全连续。

#### 6.14c 纯 `.mjs` 服务端：`tsc` 查不到，`probe` 也不加载它

`src/server/index.mjs` 是纯 JS，**不在 tsconfig 的 include 里**；`tools/*.mjs` 的离线探针
只 import `src/shared/*.js`，从不加载服务端模块。所以「`tsc --noEmit` 干净 + 探针全绿」
与「服务端每 tick 抛异常」可以同时成立。

P390.1 就是这么栽的：区间替换重写 `stepEnemyAnim` 时，把夹在中间的
`const animScratch = new Float32Array(...)` 一起删掉，函数体仍引用它 → 每 tick
`ReferenceError` → `catch` 在 `simulate` 外层 → **整轮 tick 被丢弃**（位置不积分、`stepEnemy`
不出手、命中扫描不跑）。玩家看到的症状是「全部丧尸卡住不动 + 打它们没反应」，读起来像
两个 bug，其实是一个。

- **改完 `index.mjs` 的验收不是 tsc，是日志**：重启后 grep 启动段的 `tick failed` /
  `ReferenceError`，必须为 **0**；再确认 `[hitcaps] loaded N variants x M clips` 出现。
  **P410b 又栽一次**：P409 删临时 `/debug-hearing` 端点时把 import 里的 `hearingHold` 一并删了，
  `alertByGunshot()`（fire() 第一行）仍读它 → 每开一枪 tick 抛 `ReferenceError`，`shots++` 已执行
  但弹丸/伤害/广播整段没跑 → 症状「打中丧尸没反应」。**删端点/临时代码后必须 grep 被删符号的全部引用**。
- 这类整轮丢弃非常隐蔽：进程不崩、HTTP 还活着、客户端照常连上，只有世界静止。
  任何「全体单位同时不动」都先查 tick 异常，再查逻辑。**指纹**：`/health.shots` 在涨但
  `hits` 恒 0、真浏览器 `__tf.shotLog` 恒空（弹丸从未生成）→ 必然 fire 中途抛错，
  别去查弹道/命中盒。定位手法：catch 里临时 echo `err.stack` 到 `/health`，扣一枪看栈。
- 批量改服务端时用**单行/字节级锚点**（本文件是 CRLF，多行 `\n` 锚点会静默失配）。


---

#### 6.15 玩家体积：命中盒 + 体碰（P391 起）

玩家以前对世界是**一个点**：爪击判 `hypot(dx,dz)` 对原点，身体能穿过丧尸。现在有体积了，
统一定义在 `src/shared/playerHitbox.js`（**零依赖**，movement / enemies / client / server 共用）。

- **常量**：`PLAYER_BODY_RADIUS=0.35`（与障碍物半径同值、故意分开）、`PLAYER_STAND_HEIGHT=1.78`、
  `MOB_BODY_RADIUS`（默认/复位点 `MOB_BODY_RADIUS_DEFAULT=0.4`，= `stepEnemy` 传给 `resolveObstacles` 的 0.4；
  **P418 起是 `export let`，F1 `mob.radius` 经 `setMobBodyRadius()` 改活值，范围 0.05–1.2**）、
  `CLAW_CONTACT_HEIGHT=1.12`、`CLAW_VERTICAL_SLACK=0.45`。
  改体碰手感的唯一入口是这个滑块，**不要动爪击**：`clawConnects` 用玩家半径把中心距 1.45 换成表面距，
  与丧尸体半径无关。
- **爪击按表面距判，但中心距不变**。`clawConnects(mob, victim, clawReach)` 内部减 `bodyRadius`，
  所以传进去的必须是 `ENEMY_CLAW_REACH = ENEMY_ATTACK_HIT_RANGE - PLAYER_BODY_RADIUS`（1.10）。
  **直接传 `ENEMY_ATTACK_HIT_RANGE`(1.45) 会让有效中心距变成 1.80**，白送 0.35 m 幻影判定，
  等于把 P390「近身」改回去。改这个数先跑 `probe-player-hitbox` 第一组断言（它算有效值，不抄常量）。
- **垂直判据换成胶囊**：爪高 `mob.y + 1.12` 必须落在玩家 `[y, y+1.78] ± 0.45`。
  旧的 `|dy| < ENEMY_ATTACK_HEIGHT(1.8)` 允许丧尸在 1.7 m 坎下抓站在坎上的玩家——P275 要拦的正是这个。
- **体碰走 `stepPlayer` 第 4 参**：`stepPlayer(p, input, dt, blockers)`，`null` 零成本。
  顺序 **`sweepBlockMobs`（P419）-> `resolveObstacles` -> `blockOutOfMobs` -> 涉水闸门**。
  前两步决定"这一步能不能走过去"，最后一步位置-only 推出（速度仍指向障碍），
  因此玩家**沿着丧尸滑**而不是粘住（复用 P142）。双端必须都传：服务端 `blockersNear(...)` 扫
  `enemiesNear`（上一 tick 近区），客户端 `EnemyFleet.blockersNear()`。只改一侧 = 本地预测走过去、
  下一 tick 被拉回，表现为橡皮筋。
- **P419 扫掠堵环**：`sweepBlockMobs(x0,z0,x1,z1,y,mobs)` 对每具活尸解线段 vs 扩大圆
  （半径 `0.35+0.4`）的第一次交点，截停后把剩余位移投影到切线，最多 3 次接触。
  没有它时 `blockOutOfMobs` 只看终点：斜着一步落到环外就会被"推"到环外，读作卡位逃脱。
  它和 `ENEMY_SEPARATION=1.2` 是一对——间距保证缝 <1.5 m，扫掠保证不会穿过去。
- **夹击守卫别删**：两尸间距 < 2x0.75 m 时两轮推出互相顶，会把玩家从「两边各嵌 0.30」推到
  「一边嵌 0.60」。判据必须用**最深单体穿透**（总穿透在对称夹击时守恒，抓不到），解算后更深就返回原位——
  卡住是物理正确，抖动不是。
- **验证**：`probe-player-hitbox.mjs`（24 项纯数学）+ `probe-player-block.mjs`（P419 起 **18 项**端到端：
  真跑 `stepPlayer` 走 4 s 撞丧尸停在 0.750 m、滑块活绑定/0.55 m 新停距/双向夹取/复位，
  外加 8 尸环内走不出去、长步不穿人、前冲能追到走路目标、冲刺仍能逃）。
  后者存在的理由：函数写对但没接上时前者照样全绿——P390.1 的教训。
- **F1 同步链（P418）**：`debugPanel.ts` 的 `mob.radius` → `setMobBodyRadius()`（本地 ESM 活绑定）
  → `net.sendMobRadius()` `{t:'mobradius',v}` → `server/index.mjs` 同一 setter。
  **必须双端**：`blockOutOfMobs` 两边跑，只改客户端会被权威拉回；重连时 payload 重放。
  存档走 `debug-settings.json`，复位按钮同时清服务端值并保存，避免 P196 的「重载又回来」。
- **`?hitbox=1` 现在也画玩家胶囊**（绿色圆柱）。`hitboxOverlay` 的 `caps` 已由 `ENEMY_BODIES.map()` 生成；
  P390 遗留的二元组写法会在第三具身体上取到 `undefined` 并抛 `TypeError`（只在开 overlay 时炸）。

#### 6.16 尸体：两层（P420）

owner：**"先做 C（以后可能做 D）；尸体停留 15 秒"**。C = 远景程序化瘫倒 + 近景真物理。

**分层，以及为什么必须分**

`EnemyFleet` 的整套渲染是 **一张共享 boneTex**（clip × 身体）驱动 GPU 蒙皮，一具尸体只是
一个 instance 的一个槽位。这套表里**没有"这一只"的自由度**，所以任何逐尸物理都必须先把该尸体
从 instanced 管线里挖出来。反过来，1024 具全挖出来 = 1024 × 3~4 个独立 SkinnedMesh，不可能。
于是：**远景继续吃共享表，近景换独立 mesh。**

| 层 | 触发 | 实现 | 成本 |
|---|---|---|---|
| 远景 | 所有尸体 | death clip + **`ENEMY_FALL_YAW_SPREAD` ±70° 随机倒向** | 0 draw |
| 近景 | 每具死亡都尝试，**最多 `RAGDOLL_MAX=12`** | `client/ragdoll.ts` 独立 SkinnedMesh + **P422 起是 Rapier 关节链**（6.17） | 12 × 3~4 draw |

> **P431 当前交付态：近景层默认关闭。** `shared/ragdollRig.js` 的
> `RAGDOLL_ENABLED = false`。`RagdollField.attach()` 在关闭时不注册 `onCorpse`、
> 不初始化 Rapier，`hit()`/`update()` 直接早退；所有尸体走远景动画路径。
> 要恢复近景层：把该常量改回 `true` 后重新构建（P420–P430 的实现完整保留）。
> 纯动画路径必须同时保留 `MOTIONS.death1/death2.hold`：两个死亡 GLB 的**末帧是站姿**
> （实测 `top` 1.52→1.61 m），one-shot 不能钳在末帧，否则尸体会"站起来"。
> `hold` 钳在最低帧（death1 2.4 s / death2 2.85 s，三种体型实测）。

**远景（A）：只改实测画出来的 yaw**

`enemyFleet.writeSlot()` 里 `drawYaw = s.yaw + wrapAngle(s.fallYaw - s.yaw) * ease(fallT)`。
- `fallYaw = s.yaw + (idNoise(id, 11)*2-1) * 1.22`，**死亡那一帧锁存一次**（`deadSeen`），
  1.1 s 内缓入。派生自 id，重连不会重掷，一堆尸体不会同向倒。
- **`s.yaw` 本身不动**：它还是服务端的值。尸体不参与转向/碰撞/爪击（`if (e.dead) continue`
  在 tier 切分之前），所以本地改绘制 yaw 不会与权威打架。
- 上限 70° 而不是整圈：超过就开始读作"原地转身"，而**它还不是布娃娃**。

**近景（B）：P420/P421 是单刚体，P422 起换成 Rapier 关节链（见 6.17）**
以下 B 层描述是 P420/P421 的历史实现（`shared/ragdoll.js` 已删除，留着是给"为什么这么绕"提供上下文）：

`shared/ragdoll.js` 是一个**带接触点的刚体**：位置 + 四元数 + 线速度 + 角速度，6~8 个
球接触点贴地形。骨骼姿势**冻结在 death clip**（软倒那一下由动画负责），物理只搬整体。
所以能得到的：**再打一枪会转、会滑、会翻、会顺着坡停住、不会悬空/埋地**。
得不到的：**躯干停了之后手臂还在甩**。那需要关节求解器 = D（Rapier 或等价物）；接缝就是
`ragdoll.js` 的 `contacts` 表 —— 换成链式求解，其余代码不动。

为什么不上关节链：每帧要把 54~71 根骨重走一遍 `framePose` 再重传 skin 矩阵 ×12 具 ×60 Hz，
而整座岛其他丧尸是一次纹理采样。

**姿势冻结的关键：接触点必须来自"躺着的"身体**

`tools/death-pose.mjs` 量过三身 × 2 段 death 的最后一帧：**躺下后所有身体沿自己的 ±Z 展开、
竖直方向只有 ~0.3 m**。所以 `CONTACT_POINTS` 是质心平面上的一个环（头端 / 脚端 / 双手 / 髋），
`r = 0.15h` 是**半厚度**，`CENTROID_FRACTION = 0.48` 是质心在 mesh 原点（**站立脚底平面**）之上的高度。
这三者不自洽的后果是尸体悬空或埋半米 —— P420 第一版就是拿"站立"的接触点去贴"躺着"的 mesh。

**独立 SkinnedMesh 的三个坑**

1. **`bindMode` 必须是 `'detached'`**。three 默认 `'attached'` 每帧重算
   `bindMatrixInverse = matrixWorld⁻¹`，模型矩阵随后自己把自己抵消 —— 骨骼姿势是对的，
   但整具尸体**钉死在世界原点**，物理怎么推都不动。
2. **覆盖 `skeleton.update = () => {}`**。姿势来自烘焙表（`EnemyFleet.poseMatrices()` 直接从
   `boneTex.image.data` 抄一行，布局本来就是 `boneCount*16` 连续的 Matrix4.elements），
   不能让 three 用 `bone.matrixWorld × boneInverses` 覆盖掉。覆盖后**必须自己置
   `boneTexture.needsUpdate`**（`Skeleton.update` 原本就是干这个的）。
3. **缩放复现 shader 的表达式**：instanced 是 `(skinned*uScale + uOffset) * bodyScale`，
   独立 mesh 用 `inner.scale = uScale*bodyScale` + `inner.position = uOffset*bodyScale`，
   外层的 `root` 只吃物理位姿。少一项就是尺寸/落地高度不匹配。

**交接是单向且锁存的**：`EnemyFleet.onCorpse` 每具尸体只触发一次 → `RagdollField.spawn` 抢槽
（同身 4 个，满了抢最老的）→ `fleet.setGhost(id, true)` 把 instance 塌缩成点。`ghost` 与 `hide`
**分开**是因为 `hide` 每帧可能被俯视遮挡重写，会把这具尸体"复活"成两个。

**冲击力从哪来**：`net.onMobHit` 已有 `{id, by, hp, k, z}`。客户端用**自己相机到尸体**的射线
当方向（就是射击者的实际火线），`z` 决定杠杆臂（头 → 沿身体长轴 0.4h，腿 → 反向），
每颗弹丸 `RAGDOLL_HIT_IMPULSE = 9 kg·m/s`（9 颗全中 ≈ 1.1 m/s 推速）。**不改协议**。

**旋钮**（都在 `shared/ragdoll.js` 顶部）：`RAGDOLL_GRAVITY=-19`（9.81 时尸体像慢动作）、
`RAGDOLL_FRICTION=3.2`（6.5 时每一枪都像打在沙子上）、`RAGDOLL_MAX=12`。

**验证**
- `probe-ragdoll.mjs`（15 项纯数学）：落地停在半个厚度、任何一步结束都不穿地、会睡着、
  睡着后一帧都不漂、冲量沿轴线位移 ≥0.15 m、**头部杠杆冲量要绕竖轴转（冲量必须垂直于身体长轴，
  沿轴冲量的叉积本来就是 0，那不是 bug）**、12 具 <0.01 ms/帧。
- `probe-ragdoll-live.mjs`（浏览器）：本机 headless **WebGPU 起不来**（`requestAdapter` 返回 null，
  `--use-angle=swiftshader` 只够 WebGL，Vulkan-swiftshader 参数也不够），脚本保留但当前会
  FAIL 在 boot 一步。实机验收走 `__tf.ragdolls.demo(6)` + `__tf.ragdolls.stats`，或直接打怪。
- `__tf.ragdolls.field.enabled = false` 可整层关掉（不建任何独立 mesh，退回纯 A）。

**其它尸体相关**：`ENEMY_CORPSE_SECONDS` **2.5 → 15**。尸体在 tier 切分之前就被 `e.dead` 跳过，
所以 15 s **不花 tick 时间**，只多快照行和一个客户端槽位（1400 池 / 1024 活体，够）。

**P421 实机反馈修掉的四个坑**（owner：「方向变反了、看不出布娃娃、尸体又站起来了」）

1. **近景 mesh 少转了 180°**。instanced 顶点路径是 `yaw = aXform.w + Math.PI`（模型朝 +Z、
   游戏 yaw 0 朝 -Z），独立 SkinnedMesh 走 three 自己的 object matrix，**没有这个修正**。
   所以尸体一交出去就整具反向 —— 读作"打死的丧尸突然方向变反了"。`MESH_YAW_OFFSET = Math.PI`
   必须烤进 `makeBody({ yaw: yaw + PI })`（`root.quaternion` 同值），杠杆臂是 body-local，跟着转就够了。
2. **one-shot clip 被 P412 的 wrap 卷回第 0 帧**。`P412` 的"按 clip 长度回绕"是为 locomotion 写的，
   却对所有 clip 生效：death clip 长 1.8 / 3.4 s，回绕阈值 `4×len`，**15 s 的尸体会正好在
   7.2~13.6 s 卷回 time 0**，而 death clip 的第 0 帧是站着的 —— 这就是"倒地的尸体突然又站起来了"。
   现在 `motionOneShot` 的 clip 只钳位在 `len`（末帧 = 躺姿，所有下游假设的那个姿势），只有 loop 才 wrap。
3. **致命那一枪的冲量被丢掉**。`mobHit` 在 hp 归零那一 tick 就到，而带着 `alive:0` 的交接行要等
   **下一帧快照**才到 —— `byMob.get()` 那时还是 undefined，最该生效的那一下直接丢弃，
   于是每具尸体都只是"放了一遍作者动画"。现在 `hit()` 把冲量进 `pending`（≤0.5 s），`spawn()` 领尸体时
   补上；补的时候 `state` 还是 `fall`，不动位置，`freeze` 一开步就沿弹道滑出去。
4. **槽位被远处的尸体吃光**。服务端对 `ENEMY_NEAR_RADIUS = 150 m` 内的尸体都发全行，客户端每次死亡
   都去抢槽 → 12 个槽常年是 100 m 外的尸体占着，脚边那具反而退回 instanced，
   这正是"看不到布娃娃"的主因。`RAGDOLL_NEAR_M = 35` 之外的尸体不抢槽（`attach(fleet, anchor)` 传相机）。
   附带：`release(restoreGhost)` —— 自然过期**不复原** ghost（否则最后一帧会画第二具、看着像站起来），
   槽位抢占才复原；复用槽位时 `s.ghost = 1` 必须重置，否则新丧尸继承 ghost=0 变成隐形。
   冲量默认 9 kg·m/s/弹丸，`__tf.ragdolls.impulse = 40` 可实时调。

#### 6.17 尸体近景 D 版：Rapier 关节链（P422）

owner 实机看完 P421 的单刚体版本仍不满意（「还是在播放死亡动画，没有布娃娃效果」——探针证实
近景层确实接管了、姿势也冻在 death clip 末帧，但"搬整体"天然做不出软倒），拍板做 D。
参考 three.js 官方 `physics_ammo_ragdoll` 与 Rapier 自带 `ragdoll` demo 的构造方式移植。

**物理引擎**：`@dimforge/rapier3d-compat@0.21.0`（WASM 内联 base64，Node 里也能跑 →
离线探针可以直接跑真求解器）。包体积 +1.4 MB（build 5.85 MB / gzip 2.12 MB）。
`RagdollField.warm()` 里 `RAPIER.init()` 失败只 warn + `enabled=false`（远景层是完整兜底），
不会把游戏带崩。

**装配（`src/shared/ragdollRig.js`，纯矩阵数学、零依赖，Node 可测）**
- 死亡瞬间不再播 death clip 的塌陷段：取 **death clip 第 0 帧**（站姿）当物理初态，塌下去这件事
  本身交给物理。`fleet.poseMatrices(kind, clip, 0)` 拿烘焙 skin 行 → `frame·bindWorld` 还原
  bake 空间 boneWorld → premultiply `P·N` 得世界空间 boneWorld。
- 每根**命中胶囊骨骼**一个刚体（18 具/尸体：躯干 5 + 头球 1 + 臂 6 + 腿 6），几何与 hitcaps
  **同一张表**（`ENEMY_HIT_CAPSULE_SPEC` + `hitcaps.bin` 实测半径）——物理形状=打击盒，天生一致。
- 球关节接在**子胶囊近端关节**（肩/髋/膝/颈），锚点在死亡姿势下测量——测量姿势=起始姿势，
  第一步求解是 no-op，不会 snap。头部是 ball（spec 无子骨），单独一条关节挂到颈胶囊远端。
- **每根骨**（含手指脚趾锁骨这些无胶囊骨）刚性挂到最近祖先胶囊：`offset = inv(bodyMat₀)·boneWorld`。
  渲染端因此只有一条规则：`skin_i = K·bodyWorld_j·(offset_i·IBM_i)`，K=`inv(P·N)` 常量、
  bodyWorld 每帧从求解器 compose——每帧每骨一次 4×4 乘。

**空间链路（最容易翻车的地方，探针钉死了）**
- 烘焙行 `M_i = boneWorld'_i · bindWorld_i⁻¹`（zombiePose Wheel 3：`[Rd·R_bind|p]·IBM`，
  **bindWorld 是 bind 世界矩阵，IBM 才是它的逆**）。
- 装配端：`worldArr = P·N·M·bindWorld = P·N·boneWorld'`（乘 bindWorld 是**还原**，对的）。
- 回写端：skin 要的是 `boneWorld'·IBM`，所以 `c.m[i] = offset_i·IBM_i` —— 第一版写成
  `offset·bindWorld`，t=0 时 `boneMat = M·bindWorld²` ≠ `M`，第一帧就把姿势写坏。**修**：
  KindCache 预存 `ibm = bindWorld.map(invert)`。探针断言 `boneWorld = bodyWorld·offset`
  对**每一根骨**成立（0.0001 mm）。
- 无祖先胶囊的骨（实际骨架上不存在，保底）：`c.m[i] = pn·M_i`，K 乘回来正好是 M。

**其余实现点**
- 地形：每具尸体一块 **7 m 半径 trimesh 贴片**（步距 0.45 m，`heightAt` 采样），死亡点为中心、
  不跟相机；`release` 时随刚体一起删。
- `numSolverIterations=8`（默认 4 会在肢体承重时 visibly 拉伸）、线阻尼 0.35 / 角阻尼 0.9、
  摩擦 0.85、弹性 0.05、密度=质量/胶囊体积和（质量按 scale 缩放）。相邻胶囊重叠 →
  `joint.setContactsEnabled(false)`，否则链条抖而不是垂。
- 命中区（zoneBody）按**解析后的 spec** 找（head/chest 按 id、四肢取第一个 zone===2）——
  按 SPEC 表位置索引会在有骨骼解析失败时错位。
- 死亡冲量沿用 `pending` 缓冲 + `applyImpulseAtPoint`（P421 语义不变）。

**验证（`tools/probe-ragdoll.mjs`，16 项，两部分）**
- A 纯数学：胶囊轴复现骨段、关节锚点世界重合（0.0001 mm）、**boneWorld=bodyWorld·offset 全骨成立**、
  带缩放骨架（1.12）下四元数仍单位长。
- B 真 Rapier（Node 端跑）：站姿倒下 → **躺平**（|up.y|=0.10）、关节 7 s 内最大拉伸 8.7 mm、
  不沉地、会静止、60 kg·m/s 推 0.113 m 不炸链、12 具 **0.85 ms/帧**。
- 回归：hitbox 24/24、block 18/18、zones 25/25；tsc 0；build `index-peA1Xzos.js`。
- 实机（owner 测）：`__tf.ragdolls.demo(6)` 铺 6 具、`__tf.ragdolls.stats`
  （active/asleep/meshes/bodies）、`__tf.ragdolls.impulse`、`field.enabled=false` 整层关掉。

**旋钮**（`src/shared/ragdollRig.js` 顶部）：`RAGDOLL_MAX=12`、`RAGDOLL_GRAVITY=-19`、
`RAGDOLL_LINEAR_DAMP=0.35`、`RAGDOLL_ANGULAR_DAMP=0.9`、`RAGDOLL_MASS=72`、
`RAGDOLL_SOLVER_ITERS=8`；`client/ragdoll.ts`：`RAGDOLL_NEAR_M=35`、`GROUND_HALF_M=7`、
`SLOTS_PER_BODY=4`。旧的 `shared/ragdoll.js`（单刚体求解器）已删，`probe-ragdoll.mjs` 重写。

**P423 修补（"打死丧尸模型直接消失"的真正原因）**

owner 报的 `demo()` 与实机击杀都看不到尸体。查到最后是**一个致命 bug + 三个独立缺陷**：

- **① root 从未摆位（根因）**。`K = inv(P·N)` 的设计本意是把尸体的位置和朝向**折出** skin 矩阵，
  由 `root.position/quaternion` 补回——但 `spawn()` 里只写了 `mobId/age`，root 停在世界原点。
  实测 `root.position=[0,0,0]` 而物理胶囊质心 `[-218.6,202.8,65.3]`，**相距 300 m**：
  尸体真的渲染了（32 draw / 136,956 tris 都在计数里），只是画在几公里外。
  → `spawn()` 里 `root.position.set(x,y,z)` + `root.quaternion.setFromAxisAngle(Y, yaw+MESH_YAW_OFFSET)`。
  **红线：任何"矩阵里折掉了位姿"的管线，验收必须断言绝对世界位置**（`root.position ≈ bodies 质心`），
  只断言相对数学（`boneWorld = bodyWorld·offset`）和跨度 `extent` 会全 PASS。前三个探针就是这么漏的。
- **② 每种身体只有 1 具**。`claim()` 遇到第一个同 kind 活尸体就回收，`held >= SLOTS_PER_BODY`
  永远不成立 → `demo(6)` 只出 3 具，杀第二只同种丧尸时第一具凭空消失。
  → 改为「先扩容到 `SLOTS_PER_BODY`，满了才回收 `age` 最大的一具」。
- **③ 手写 `skeleton.boneMatrices` 在 three r184 WebGPU 无效**。`SkinningNode` 走
  `referenceBuffer('skeleton.boneMatrices')`（`hasBoneTexture:false` 正常，WebGL 才用 boneTexture），
  直接改数组内容不上传；更糟的是几何被全零矩阵塌到原点（强制 identity 像素完全不变即为证）。
  → `writePose()` 写 `bones[i].matrixWorld` 后调**原生 `c.skeleton.update()`**；
  并且**骨骼不能挂进场景树**（`updateMatrixWorld` 会用 bind pose 覆盖 solver 结果），
  `bindMode='detached'` + identity `bindMatrix`。
- **④ 链条蜷成一坨球**。Rapier 的 spherical joint **在 JS API 里没有 cone/twist 角度限制**，
  1.83 m 骨架 6 s 后缩成 1.12 m / 高 0.52 m，掉草丛里等于不可见。
  → 降 `RAGDOLL_GRAVITY -19→-12`、`LINEAR_DAMP 0.35→0.6`、`ANGULAR_DAMP 0.9→2.2`，
  加 `RAGDOLL_POSE_STIFFNESS=14`：装配时记 `qRel0 = q_parent⁻¹·q_child`，每帧把关节相对旋转
  拉回 `qRel0` 的扭矩冲量（`applyTorqueImpulse(..., false)`——传 `true` 会 `wakeUp` 永不入睡）。
  实测 6 s 后 man 1.54 m / 高 0.53 m 躺平。0 = 关掉。
- 附带：`demo()` 原来写死 `scale=1`，woman_a 的 bind 只有 0.688 m → 女尸 0.7 m 高。
  改传 `enemyBodyScale(id)`。

**探针坑**：renderer 在 `window.terrafront.engine`，`window.__tf.refs` 不存在（`refs` 展开在
`window.terrafront`）；截图前要隐藏开始界面 `#overlay`，否则一直拍到菜单卡片；
`probe-corpse-live.mjs` 的第三人称裁剪要用 `c.bodies` 质心（D 版是链，不是单刚体）。

**验收（P423）**：`probe-corpse-live` 7/7（`rootY` 0 → 220.2/237.8、`extent` 1.33→0.53 躺平、
存活 14 s）；`probe-ragdoll` 16/16；hitbox/block/zones 回归 24/24、18/18、25/25；tsc 0；
build `index-BpCLt0g9.js`；无服务端改动。

**P424 修补（"落地后鬼畜"）——七条，按踩到的顺序**

1. **姿态弹簧本身就是抖源**。P423 的 `RAGDOLL_POSE_STIFFNESS`（N·m/rad，每关节同值）
   在 0.4 kg 的手上（主惯量最小轴 0.0012 kg·m²）每帧给 3.5 rad/s —— 实测
   **骨骼 368 mm/帧、自旋 78 rad/s**。现为**临界阻尼 PD + 惯量缩放**，`I` 取**最小**
   主惯量（薄轴过驱动就自旋），父子等值反向；公式在 `shared/ragdollRig.js` 的
   `poseTorque()`，客户端与探针共用（不许各写一份）。368 → **0.00 mm/帧**。
2. **定步长**。`world.timestep` 每帧跟着渲染 dt 变，同一条静止链抖动是定步长的 6 倍
   （13.8 vs 2.3 mm/帧）。固定 `RAGDOLL_STEP=1/60` + 累加器，最多补 3 步。
3. **真实地形上永不入睡**：12 s 后 0/18 asleep、5-8 cm/s 爬行（关掉弹簧也一样 →
   是接触不是弹簧）。→ settle latch（线 < 0.10 m/s、角 < 16 rad/s 持续 0.45 s 手动
   `sleep()`；**角阈必须松**，胶囊绕自身长轴自旋肉眼不可见，卡 0.9 时 latch 永不触发）
   ＋ **贴地兜底**：age>6 s 且最低点离地 < 1 m 就冻结（不冻正在掉下悬崖的）。
4. **出生即判定 settle = 50-85 m 爆炸**。刚 spawn 的链是静止的，"安静 0.4 s"立刻成立，
   latch 在出生帧触发后 `slept=true` 把 `settle`/`stabilize`/**刹车全短路**；随后地面
   穿透把链唤醒炸开，而全程**没有任何速度被记录**（`lastBlowup` 恒 null）。
   → `RAGDOLL_SETTLE_MIN_AGE=1`；刹车不受 `slept` 约束；`freeze()` 先清零线/角速度再睡。
   **红线：任何"低于阈值就冻结"的状态机，都要问"它出生时是不是正好满足条件"。**
5. **按脚下 ±0.7 m 网格最高点出生**（+0.15 m）。斜坡上站立死亡姿势的肩膀/髋会生在
   坡体里，穿透修正能把链撕开。`spawn` 里 `py = max(y, maxHeight(footprint)) + LIFT`，
   **P（placement）和 `root.position` 必须同时用 py**，否则模型比胶囊低 10 cm。
6. **物理半径不要缩**。试过 0.65×（想减少互嵌）→ 四肢互不接触、没有东西撑开腿，
   尸体缩成 0.6 m 球（P423 老毛病）。保持 1.0×（=命中胶囊），`RAGDOLL_PHYS_RADIUS` 留作旋钮。
7. 无击杀冲量时给胸一个确定性侧推 `topple()`（`idNoise` 定方向，14 N·s）：否则尸体
   原地跪下成一堆（span 0.63-0.79 m）；有冲量时不加（霰弹已经决定倒向）。摩擦 0.85→1.2。

**测量口径**（`probe-corpse-live` 新增）：把每具刚体逐帧位移换算成 **mm/帧**（60 fps 下
1 mm/帧 ≈ 6 cm/s）。判据：**< 1 mm/帧且 peak < 3 mm** 才算不抖；`span`（胶囊中心两两最远）
> 1.15 m 才算摊开（`extent` 只量竖直高度，躺平和蜷球都是 0.4-0.6，分不出来）。
`field.lastSpawn`（y vs patchY）、`field.lastBlowup`、`field.groundY()`、`field.poseScale`
都是为这套判据留的现场钩子。

**P425 修补（"死亡时往上跳 / 躺下很弱 / 跪着躺不到地上"）——八条**

1. **上跳**：出生高度原来是"死亡点 ±0.7 m 九宫格最高点 + 0.15 m"，斜坡上比脚下高
   0.14-0.28 m。→ 改**按自身胶囊足迹贴合**：逐胶囊算底 `y-(|axis.y|·half+r)`，与**它自己脚下**
   3×3 地形取最小余量 `minSlack`，`dy = RAGDOLL_SPAWN_LIFT(0.05) - minSlack`；
   再叠 `c.py`+`c.dy0` 的 0.3 s 绘制缓动。**别加"拟合上限"**：压到 5 cm 实测尸体陷进地形
   （span 0.73 m、整体 0.4 m 在地下）。
2. **纯物理永远躺不下**（18 胶囊互撑成跪坐，4/4 在 6 s 后仍 1.14-1.26 m）→ **动画→物理交接**：
   前段 `KinematicPositionBased`，`animStep` 用 `poseCapsules`（只算 18 位姿，不建关节）
   每帧 `setTranslation/setRotation`；判据是**姿态**不是时间：`animTop < RAGDOLL_HANDOVER_TOP(0.85)`，
   下限 `ANIM_MIN=0.35`。交接时把 `prevP/prevQ` 差分出的线速度（夹 `MAX_SPEED`）和
   角速度（`dq` 轴角/dt）一起交出去。
3. **交接后悬空不动**：kinematic 步进过的刚体是 **asleep**，`setBodyType(Dynamic,false)` 不积分。
   → `(..., true)` + `setLinvel/setAngvel(...,true)` + 显式 `b.wakeUp()`。单刚体测不出来
   （`_kintest.mjs` 已删），只有链会这样。
4. **弹簧目标不能取 clip 末帧**：death clip 靠**整体旋转**放倒，关节**相对**旋转≈站姿，
   spherical joint 只感知相对旋转 → 会把尸体按回站姿（4/4 仍 1.2 m 直立）。
   → 删 `tgt`，改 `latchPose()` 在**落地后**锁"它自己躺成的相对旋转"，`poseLatched` 前
   `stabilize` 直接 return。锁形条件 `top < RAGDOLL_DOWN_HEIGHT(1.05)` 或超时。
5. **`ANIM_MAX=1.6` 是"动作很弱"的原因**：2.8 s 的 clip 被砍在 1.48 m（还在踉跄），
   物理接手的是自由落体，18 链落地蜷成 span 0.50 m 的一堆。→ `ANIM_MAX` 1.6→**2.4**
   （实测交接 `top 0.73`、落点 span 1.07-1.48）。
6. **跪住兜底 `knockOver`**：`animDone && age>RAGDOLL_KNOCK_AGE(3) && top>1.15` →
   整条链**绕触地点刚性翻滚**（`v=ω×(p-pivot)`，`pivot` 取链中心下方地形，ω=1.3 rad/s 沿
   `idNoise` 方向），翻完 `poseLatched=false` 重新锁形。**不要用冲量**：72 kg 链在胸口
   给 55 N·s 只会滑动或炸开，每个关节都要跟身后质量较劲；刚性旋转不动相对角，弹簧无从可 fight。
7. `freeze()` 改**运动学**（`KinematicPositionBased`+`sleep`），`thaw()` 还原 Dynamic、清零速度、
   `wakeUp()`（否则子弹冲量被沉睡刚体吞掉）；`unbury()` 每步把整链抬到
   "最低胶囊不低于 `heightAt`"（薄 trimesh 对慢速磨穿无效，CCD 只防快穿）。
8. QA 钩子 `field.lastAnim`（交接点 `{clip, clipSeconds, until, at, top, span}`）——
   **"动作弱"和"跪住"必须看交接那一刻的 `top`**，只看最终高度会把病因归错。

**P425 验收**：`probe-corpse-live` 14/14 ALL PASS（`pose t=0.8/1.6/3s` = 1.13/0.83/0.80 m、
span 1.27/1.36/1.20、settle 后 0.00 mm/帧、span 1.24）；`probe-corpse-pose` 6 s 后
span 1.07-1.48、top 0.15-0.33、面朝下趴地；`probe-ragdoll` 16/16、tsc 0、build `index-czHC7gCk.js`。
**关于 mattvb91/rapierjs-ragdoll：没有移植**——同构（每骨一刚体 + spherical joint + 每帧写回骨骼），
且 `@dimforge/rapier3d-compat` 的 spherical `JointData` **没有 cone/twist 限制**，两边都得靠 PD 维持人形。

---

## 7. 补丁史与状态快照（P285–P340）

> 这里是**按时间倒序**的详细条目，每条都带当次的教训。要查"某个系统为什么是现在这样"，
> 先在 §6 找该系统，再回这里按编号读细节；STATUS.md 同名条目是完整版。

- **P432（2026-12-10）**：换枪资源释放 + 外部 Three.js agent 规范落地评估。教训：
  ①**先测再信**——"换枪泄漏 VRAM"的直觉假设被探针证伪（场景可达材质数每枪恒定，
  WebGPU 的 GPU 状态挂 WeakMap，GC 最终能收）；真正的泄漏是**引用钉死**：
  `SelfShadowNode.skip` 只有 own() 没有 remove，旧枪 mesh 被永久持有，连带材质克隆
  连 GC 都进不了。凡是只有 add 的容器都是嫌疑犯。②所有权先确认再 dispose：
  `Mesh.clone` 共享模板几何（绝不能 dispose），`material.dispose()` 不动贴图（克隆
  材质可放心 dispose）。③外部规范只该吸收"本项目实测过的缺口"，模板式条款
  （300 行上限、装 MCP 工具）对已有严格纪律的项目是倒退。验收：
  `tools/probe-weapon-leak.mjs` + `__tf.selfShadowLive` 必须每轮回基线。

- **P339（2026-12-05）**：光柱接回。教训：①"某个功能的接线丢了"要先问**它依赖的宿主系统还在不在**
  ——P181 的屏幕空间光柱挂在 Terrafront 的 SkySystem 上，而 LAAS 移植时那个系统被整块丢掉
  （`atmosphere.ts` 只剩一个 uniform shim），所以不是少了一行调用，是**整条路不存在**；
  ②一个开关为 true 而它守护的路径没有实现，比关闭更糟：它会让本地网格锥隐藏，观感退化成
  "只有地面光斑"，且没人报错；③几何淡出长度写成常量，射程一变就会露馅（16 m 的淡出配
  60 m 的光斑）——凡是"长度"类参数，先问它该不该跟着射程缩放。

- **P338（2026-12-05）**：手电射程 40 → 60 m、亮度 140 → 200 cd，两个都上 F1（射程滑块
  上限 40 → 120）。教训：①**同一盏灯的同一个属性只能有一个每帧写入者**——`setPose` 里留着
  一句 `intensity = TORCH_INTENSITY`，面板设 400 下一帧就被盖回 200，而"关灯=0"那条又让
  这个覆盖看起来像正常行为，探针必须读灯本身才抓得到；②面板默认值改了还要改
  `debug-settings.json`，否则旧的持久化值会把它顶回去（这次存档里就存着 `torch.range: 40`）。

- **P337（2026-12-05）**：脊柱俯仰行程 35° 从两处镜像常数合成**一个活值**
  （`shared/movement.js`，面板 `aim.spineMax` 5–80°）。教训：①凡两个文件里都写死的同一个
  解剖常数，调一个必须调另一个——迟早会忘，就直接合并成函数读；②判断"视觉参数生效没有"
  要等过平滑常数 3 倍以上（`AIM_PITCH_SMOOTH=8` → ≥700 ms），420 ms 只到 96.5%，会把
  "还没追上"误读成"没生效"；③出生视角自带低头 0.26 rad，断言"静立骨骼 = 0"是错的，
  应比"骨骼 = −视角"。

- **已完成**：Phase 0–6 全部关闭；Phase 7 perf pass 1/2 落地（半分辨率
  GTAO、depth prepass、cascade 缓存、CsmCached、GpuProfiler 逐 pass 计时、
  半分辨率 MRT 合并、材质 hash 风暴修复）；TRAA 天空速度 + 逐帧相机 uniform
  修复（云拖影）；P247 角色/步枪落影+被投影（per-cascade texel bias +
  near-heavy splits 18/70/260m）；P248 星空（赤道坐标全景 + 银河 + 恒星
  时钟）；P249 月亮"第二太阳"修复（相位渲染/光晕收束/晨昏线取真实太阳向）；
  P250 真实月历（Meeus/suncalc，与 terrafront 方向差 0.0e0）+ NASA 月面
  反照率贴图（`public/tex/moon_1024.jpg`，`setMoonMap(on,gain)` 可 A/B）；
  P251–P253 夜间/阴影观感修正与面板化：月光预算 0.06→0.02 对齐 terrafront、
  夜环境光 0.03→0.008、F1「天空/夜景」面板（月光/曝光/星空/夜间环境光/
  空气透视/GI 反弹光，全部自动保存+可导出）、反光旋钮覆盖全地表材质、
  两个远景壳开关、GI 确认为日间投影填充主因；P256–P259 射击后坐/弹药
  同步/自投影/火把环境照明修复（细节见 STATUS.md）。
- **P333（2026-12-05）**：移动散布重标（超线性 + 竖向椭圆）。**教训一：给"速度"加指数时，锚点必须写在走速上。** 若直接 `move = k·v^1.6`，`movePerMs` 这个面板行的语义就变了（谁也不知道 1.8 m/s 时是多少）；改成 `v·movePerMs·(v/1.8)^(p−1)`，走速处仍等于 `1.8×movePerMs`，旧默认、旧探针、旧注释全部不用动。**教训二：各向异性要用椭圆采样，不要"把 R 乘 1.4"。** 竖向加权只能作用在移动项（步态是上下颠），若把整个锥乘 1.4，站姿也跟着变宽，那不是"移动更散"而是"人更抖"。落地成 `dispersion()` 回 `aimX/aimY`，`spreadAngles()` 在单位圆上取点再分别乘两轴；`total` 仍取最差轴，所以准星圈照旧把每一发包住（4000 样品越界 0）。**教训三：上限的含义要跟"物理通道"对齐。** `max` 原本被当成整个瞄准盘的硬顶，移动项一涨就出怪事：SMG 上限 25 MOA，走路的竖向 25.2 直接被压回 25，于是冲刺和慢走一样准。上限该管的是射手（持枪/呼吸/连发），步态是另一条通道，加在上限之后。面板行因此改名为「上限 MOA 不含移动」。**教训四：别在"手感太小"时先加系数。** 先量：旧值走 1.8 m/s = 18 MOA ≈ 站立 3.2 倍，已经把"远 1.5 倍距离瞄准图"这条实战法则甩在后面——真正"感觉小"的原因是 18 MOA 在 720p 只有约 3.6 px，而且枪和准星本身不晃。所以改的是"速度越快惩罚越重"（冲刺 45→146）而不是整体加粗。外部依据：Applied Ergonomics 2023 行走射击实验（静态 MRE 每 +1 cm → 动态 +0.66 cm，速度档不显著）、Kerkhoff 2016（跑步散布显著变大、竖向 > 横向）。
- **P332（2026-12-05）**：首发修正 + 指数饱和散布曲线 + F1 下拉分组。**教训一（最贵的一条）：先分清"记账"和"解算"的先后，再谈参数。** P331 量的"首发 15.6 倍"根因不是参数不对，而是 `me.burst += 1` / `player.burst = min(8,+1)` 都跑在解算**之前**——同一帧里没有任何"参数"能救。修法就是换个顺序：`launchLocalRound()` 解算 → `noteShot()` 记账，服务端 `fire()` → `noteShot()`。**两侧顺序必须成对改**，只改一端会让"圈"和"权威弹道"差一发，那比原 bug 更难查。**教训二：把"每发固定增量"换成"曲线"时，状态量必须跟着变**——原来的 `burst` 是个 0–8 的浮点计数（`+= 1 / -= dt/ recovery`），而曲线要的是 `(n, S, lastShot)` 三元组，因为**恢复是对 S 线性回收、重置是对 n 清零**，两件事不能共用一个数。落地成 `player.spread = {shots, moa, last}` + `stepSpread/spreadMoaAt/noteShot` 三个纯函数，两端各跑一份；`burst` 降级成 `spread.shots` 的镜像（蛇形弹道、netsnap、旧探针仍读它）。**教训三：短点射重置窗口必须大于该枪射击间隔。** 步枪冷却 0.2 s，文档通用值 0.20 s → 每发都触发"忘记发数"，半自动永远停在 Base、曲线成摆设；现在步枪 0.35、霰弹 0.4（>0.25 冷却）。这类"参数之间的大小关系"要写在默认值旁边，否则下一个人按文档填 0.2 就把它调死。**教训四：文档伪代码里的瞬时重置要敢改成速率回收。** `S = Base` 在停火 0.2 s 后硬跳，准星圈会"啪"地缩一圈；保留 `rate` 回收（`S` 单调下降、`shots` 到窗口就清零），数值上几百毫秒后就一样，体感完全不同。改的时候在注释里写清"这是有意的偏差"，别让后人当成 bug 修回文档。**教训五：`reset` 和 `delay` 是两个钟，别用同一个门。** 停火 0.15 s 开始回收、0.20 s 忘记发数——若用 `delay` 当重置门，`shots` 永远不归零（因为回收先跑），曲线会在下一次点射时从 n=30 继续，第二枪直接满散布。**教训六（面板）：行数一多就分组，但别把行"渲染成动态"**——每把枪的 6–7 行照旧全部塞进 DOM（`data-moa-block`），只切 `display`，这样 `rangeOf(selector)`、自动保存、探针的 `input[data-key]` 全部不需要改；真按下拉重建 DOM 的话，`bindings` 里缓存的 input 引用会集体失效。**可复用验证**：`/health.spreadMoa` 现在回显六参数 + `S(1)/S(5)/S(8)`，探针拿它跟面板行、跟文档 §7 验收表（M4 39.25/81.86/114.15、MK14 100.09/183.88/209.12）三方对账；"首发不吃后坐"用 `fireLog[0].spreadMoa == Base` 一条断言钉死。工具 `tools/probe-spread-moa.mjs`（62 项）、`tools/probe-first-shot.mjs`（诊断）。**另**：开火是"按住"判定，探针 60 ms 的点击会落在 `fireRaiseReady`（~70 ms 抬枪）里、一发都打不出——别把"没记录到开火"当成模型坏了。
- **P330（2026-12-05）**：把「基准 / 后坐 / 上限」MOA 暴露到 F1。**教训一：给散布加"上限"之前先看模型里是什么在封顶。** 这个模型的连发扩散由 `BURST_CLAMP = 8` 封顶（客户端 `TerrafrontGame` 与服务端各一处 `Math.min(8, burst+1)`），所以上限只能**往下压**；往上拖不会变宽——要"一直涨到上限"的经典 maxSpread 模型，得先放开这个计数。别把上限默认填成"满连发自然值"（`sustainedMoa()`），否则走路+连发的组合会被悄悄压窄。**教训二：一个参数拆成"每把枪 × 若干字段"时，默认值必须是"代码默认的动态函数"，不是快照。** `recoilMoa()` 缺省返回 `bloomPerRecoil × recoil`，所以全局 `wp.bloom` 仍然带动四把枪；一旦某把枪被拖过，它才脱离全局——这样既不破坏 P213b 的"冲动阶梯派生"，又允许单枪覆盖。**教训三：滑块区间和 setter 的 clamp 必须同源**（面板 `max:300` ↔ `SPREAD_MOA_LIMITS.recoil=[0,300]`），否则拖到端点是"能拖但被后端夹回"。**教训四：复位按钮要连存档键一起删。** 面板的自动保存会把**所有** persist 行写进 `debug-settings.json`，只清内存覆盖的话，下次开机又被旧值覆盖回去——这是 P196"覆盖键冻结代码默认值"的同类坑；现在 `moa-reset` 顺手 `delete` 掉 `moa.*` 键。**教训五：`<input type=range>` 只能停在 step 的整倍数上**，2.51 的默认值显示成 2.5 是浏览器行为、不是取值错误——探针比较要按 `step/2` 放容差（我第一版按 0.15 断死，误报两条 FAIL）。**可复用的验证姿势**：`/health.spreadMoa` 回显权威端四个数，探针一段 JS 拖滑块、一段拉 health，就能证明"滑块真的到了命中计算"，而不是只重画了准星圈——探针 `tools/probe-spread-moa.mjs`（33 项）。
- **P329（2026-12-04）**：石头碰撞体比石头高。**教训一：烘焙出来的碰撞体必须用「该实例自己的变体尺寸」，不能吃类的最大值**——一个池里 4 个变体，`lib.clsHeight/clsRadius` 是这 4 个的 max，用它给每个实例做碰撞，小块石头会凭空长出一圈看不见的壳。实例记录里本来就有变体号（`idF = cls*8+variant`），查 `lib.pools` 即可。**教训二：形状要跟网格同构**——扁石头是椭球不是球，球要么顶穿（看不见的掩体）要么底部变细（子弹穿过可见的石根）。判据要写成可断言的量：`碰撞顶 − 可见顶`，现在是 0.00，之前平均 0.28 / 最多 0.87。**教训三：这类错误只能用三方 join 才看得见**（实例缓冲 × 池子尺寸 × 烘焙表），单看任何一方都自洽——工具 `tools/probe-rock-collider.mjs`。**教训四：碰撞表的记录顺序不稳定**（GPU `append` 用原子计数器），所以**不要跨烘焙按数组下标对比记录**，我因此在旧表上比对到了另一棵树。**教训五：解析式求交先写验证再写实现**——椭球解算我把 offset 写成 `centre − origin`，两个根全在身后，149 个"石头命中"瞬间变成 0，`verify-obstacles.mjs` 一眼抓出来；正确是 `origin − centre`。
- **P328（2026-12-04）**：俯射上限 38° → 60°。**一条可复用的判据：这类"别瞄到自己身上"的限制应该由几何算出来，而不是由动画关节数拍出来**——`1.6 / tan θ > 0.6`（眼高 / 脚掌占地）给出临界角 `atan(1.6/0.6) = 69.4°`，所以 60° 是"余量充足的最贴近值"（落点 0.92 m），70° 就会落到鞋面上。**别为了美观把上限压回脊柱行程（35°）**：向下看不是抬头看天，玩家要打贴身的趴地/爬行目标是刚需，枪与准星在这 25° 里脱节是可接受的代价；注释里要明写这是有意为之，否则下一个人会当 bug 修掉。探针断言同步从 `ahead > 2×footprint` 改成 `ahead > footprint`（原来的 2 倍是把 38° 的经验值固化了，不是物理约束）。
- **P327（2026-12-04）**：俯射上限。**教训一（务必复用）：引擎里 pitch 的正负方向不要靠注释或老代码猜，量一次就够**——`aimOf()` 是 `dir.y = -sin(pitch)`，**负=抬头**。用 `__tf.camera.matrixWorld.elements[9]` 取负（=世界方向 dirY）实测：pitch −38 → +0.616（上）、+38 → −0.616（下）。顺带查出两个旧探针把符号写反了并已标注（`probe-sky-hue` 的 "looking up 55°" 实际是下压 54°，`probe-moon-night` 的 `moon_disc` 实际是下压 71°）——**从兄弟工程 copy 过来的探针，注释里的约定一律不可信**。**教训二：同一段限制用"两端对称、两个常量"写**（`MAX_ELEVATION_DEG` / `MAX_DEPRESSION_DEG`），值可以相等但名字分开，因为调参理由不同（天顶 vs 脚掌），将来只改一边时不会把另一边带跑。**教训三：几何上限要能被算出来**，不能只凭手感——下压 θ 的准星落地点 = `EYE_HEIGHT / tan θ`，38° → 2.05 m，脚掌占地 0.6 m，探针里直接断言这个不等式（`tools/probe-elev-limit.mjs` C 段），以后谁改常量都会立刻知道有没有打到自己鞋。
- **P326（2026-12-04）**：仰射上限。**教训：限一个姿态量，先数清它有几条写入路径。** `Controls.pitch` 的写入点有四个——鼠标（`lookY` 累加到同一变量）、陀螺仪（`+= dPitch`）、触摸拖动、`__laas.setPose`（QA 钩子直接赋值）。钳位只有一条：放在 `Controls.update()` 末尾，四个来源全被兜住；若放在鼠标分支里，陀螺仪和 setPose 就能把视角顶到天花板上。**同理，判断"这个状态到底能不能发生"要按帧序读**：`controls.update(dt)` 在 `TerrafrontGame` 第 860 行，开火判定在第 950 行，钳位永远先跑 → 客户端那个 `elevationOk` 门在正常输入下**恒为真**（保留是给未来新写入源兜底，注释已写明不要误以为它可测）。真正的"超限不可开火"只能在**服务端**验证：原始包 pitch 可能是任意值，钳位 + `elevBlocked` 丢队列才是硬约束。**探针写法的两个坑**：⒜ `shotLog` 记的是**命中**（权威回传的弹着点），朝天 38° 开枪什么也打不到 → 用它数发数会恒为 0，要数发数去读 `/health` 的 `shots`（`fire()` 自己加的那个）；⒝ 探针里伪造 pointer lock 的办法是 `Object.defineProperty(document,'pointerLockElement',{get:()=>canvas})` + `dispatchEvent(new Event('pointerlockchange'))`，之后合成 `MouseEvent('mousemove',{movementY})` 才走得到 `lookY`。探针 `tools/probe-elev-limit.mjs`。
- **P325（2026-12-04）**：①腰射上半身不俯仰 ②准星锁到**身后**敌人、子弹倒飞。①**门控错误**：`updateAimPitch` 用的是 `aiming`（ADS/开火/开火后 3 s），站姿腰射时脊柱永远竖直，枪口朝天身体朝地平线。改成独立开关 `Player.setAimPitch(on)`，条件是"武器在手"（活着 + 非冲刺 + 非贴墙收枪），远端靠快照第 13 列 `pf`。②**根因在准星的出生点**：`viewPoint` 从**吊臂相机**（比身体靠后 3.3–6.4 m）发射线，`castSegment` 只给地形/树干设了 `minT` 门槛，**人体球体是故意不挡的**（P209 注释），于是敌人走到相机与角色之间被准星线穿过时，收敛点 = 他的胸口 → `zeroedAimPoint` 得到一个在枪口**后方**的点 → 解算器老老实实把枪管朝后抬。修法：`castShot/castSegment` 增加 `bodyMinT`，`viewPoint` 传 `gap`（相机→角色距离，无余量），**飞行路径仍传 0**（子弹只覆盖自己那一 tick，门槛只作用于准星射线）。**两条通用教训（务必复用）**：⒜ **量关节角度不要量"两点连线"**——脊柱是一串关节，胯→头这条**弦**只转过关节角和的 **0.41×**（我第一版据此误报"俯仰只实现一半"），要读顶端骨骼**自己的世界轴**（`spine2` 的 +Y 转世界，一因一果 1:1）。⒝ **凡是从"相机/吊臂/第三人称视点"出发的射线，先问它起点比角色靠后多少**——所有以"距离"为判据的过滤（minT、遮挡、命中）都要么改用"沿射线的参数 > 该间隙"，要么显式排除这个区间，否则身后一切都会被当成前方目标。探针 `tools/probe-pitch-hip.mjs`（`__tf.avatar.aimPitchInfo()` 的 `chestDeg`/`leanDeg`，会检测死亡并 reload 重测——站着不动的探针会被小怪打死）。
- **P302（2026-12-03）**：开火掉帧。**不是弹道、不是特效，是后坐力的 FOV 冲击在逐帧作废级联阴影缓存。** 实测静止 17–18 ms → 开火 24–25 ms（+6.8 ms）；把曳光/尘土/火花/枪口火**全部停掉**仍 +6.2 ms，分项直驱各只 0.1–1.2 ms；CDP 差分显示开火与静止的 JS 占用几乎相同。真凶：`kickCamera()` 每发 `st.fov += 1°` 再衰减 → `CachedCsmShadowNode` 的判据 `fov !== lastFov` → `updateFrustums()` + `invalidate()` → 级联全刷。冻结 fov 增量降到 +1.5 ms，`?ablate=shadows` 降到 +1.1 ms，两者同时 +1.2 ms（同一路径）。修法：fov 判据加 `FOV_JUMP_DEG=1.5°` 迟滞（高于冲击、低于冲刺 kick/ADS 变焦/resize），修后 +2.0 ms。探针 `tools/probe-fire-ablate.mjs`（idle/fire 交替 + `NOFOV/NODUST/NOSTREAK/NOSPARK/NOFLASH` 消融）、`tools/probe-fire-parts.mjs`（部件直驱）、`tools/probe-fire-diff.mjs`（差分 CPU profile）。**教训：每发都改的相机参数（fov/位置）要检查会不会让 view-dependent 缓存失效；"1° 的 fov 抖动"等于一套级联阴影。**
- **P301（2026-12-03）**：快速转离再回来，地上的石头消失再出现。根因是 **P265 的"空组隐藏"**，不是剔除：`Forests.readStats()` 每 20 帧异步回读组计数器，`count=0` → `mesh.visible=false`，恢复也要等下一轮回读（实测 273 ms）。而静止机位下被关的 33 个组里 **24 个是 boulders/slabs（组 82..145）**——这套优化本来想省远景空 draw，省到的全是玩家盯着的近景石头。修法：① extras/stones 带**永久退出**该机制（同列 hero / R1 树 / 灌木）；**代价实测为 0**，同会话 A/B 把 52 个 extras draw 全开反而快 0.65 ms（空组是 count=0 的 indirect draw，GPU 直接丢弃），所以"隐藏空组省时间"在石头带上根本不成立。② 剩下远环加转头保护：相机单帧方向变化 > `MOTION_FLICK_DEG` 1.2° 立刻恢复全部隐藏 draw、之后 `MOTION_HOLD_FRAMES` 32 帧内禁止隐藏，且要连续 `HIDE_STREAK` 3 次回读为空才允许关。③ caster 组（≥170）一并移出这个循环（visible 归阴影预算）。探针 `tools/probe-veg-pop.mjs`（逐帧数被隐藏 draw + `userData.vegGroup` 分带）、`tools/probe-veg-hide-cost.mjs`（同会话帧时间 A/B）。**教训：任何"异步回读驱动的可见性开关"，恢复延迟 = 回读周期；只要那个东西玩家会在 0.4 s 内转头看到，它就不该参与。**
- **P300（2026-12-03）**：枪口照明 + 曳光弹可见度。① `FLASH_CANDELA 45→140`、`FLASH_RADIUS 16→22`：枪口灯被 `darkness²` 门控，黄昏只有 0.27 的门，45 cd 到手 12 cd。② 曳光弹宽度 `0.045→0.055 m`、弹头 `0.05→0.062`、远处屏幕下限 `1.6/2.2→1.9/2.6 px`、`BODY 3.6→4.0 / CORE 26→29`；**加粗靠几何宽度，别靠增益**（提 BODY 只会摊平锥度）。③ **预热漏项**：`warmupFx()` 只画 `tracers.impact()` 的火花卡，而曳光 streak / 弹头 / 枪口星 / 射流是四套独立材质，第一次真开枪才编译（实测开火期间 `compiles: 2`）。补一发 12 m 外的 `tracers.launch` + `meAvatar.triggerFire()` 后归零。**教训：预热要覆盖"玩家按下扳机那一刻出现的东西"，不是"这套系统的某个函数"。**
- **P311（2026-12-04）**：画幅锁 16:9。`src/core/frame.ts` 是唯一来源（`FRAME_ASPECT`、`frameBox()` → width/height/barX/barY），`Engine` 用它设 `camera.aspect` 与 `renderer.setSize`，resize/orientationchange 都走 `engine.applyFrame()`。**三个必踩的坑**：① canvas 的 CSS 不能再有 `width/height:100%`（内联 px 由 setSize 写，CSS 拉回窗口 = 画面被拉扁重采样）；② HUD 是 `position:fixed inset:0` 的窗口层，必须换成同样 16:9 的居中盒，否则 21:9 下血条/弹药飘进黑边；③ 任何"像素↔米"或"读窗口高度"的算法都要改（`tracers.pxScale`、面板 `render.dpr` 的 setSize），否则差一个黑边厚度。探针裁剪要加 `__laasDbg.frameBox().barX/barY`。**判据：只要有人写 `window.innerWidth/innerHeight` 且用途是"画面"，就检查它是不是该走 frameBox。**
- **P310（2026-12-04）**：胶片噪点滑块重启后回默认。**是 `persist:false` 被顺手带上，不是保存链路坏了**：QA 面板只有 `persist !== false` 的绑定进 `collect()`/开机 restore，而 `post.grain` 当初和 `grade.*` 一起扔进了"仅本次会话"组。判据：**这个值有没有别的代码周期性地写它** —— `grade.*` 每帧被 `gradeParamsAt(tod)` 覆盖（存了也白存，除非锁定调色），噪点乘在调色之后、无人写，属于真实偏好。改后记得**给它在 HTML 里找个分组**：面板各分区按前缀过滤，末尾那组只收 `persist === false`，前缀没匹配上就等于把控件弄丢（`post.*` 已单独成"画面"组）。探针 `tools/probe-grain-persist.mjs`（拖真 slider → 等 autosave → reload → 比对值和滑块，跑完删自己写的键）。
- **P309（2026-12-03）**：白天→夜晚"环境光跳变了几下"。**主因是 PMREM 环境立方体的 6 s 硬切**：`iblScene` 只渲天空、64 px，成本极低，但门控 `IBL_BAKE_PERIOD=6 s` + `IBL_BAKE_DEG=4°` —— 默认 6 游戏分/秒下黄昏只有约 20 真实秒，于是整段黄昏只换 3~5 次图，每次一步（实测 6 s 版单步 −37 %，且正撞在第 5 次重烘的采样上；0.1 s 版同段每步 ≤ −18 %、0 尖峰、帧率不变）。**教训：凡是"重新烘焙 + 整体替换"的输入（env cube / shadow map / LUT），先算它在黄昏能刷新几次；少于每秒一次就必然被看成跳变，而这类烘焙的成本常常被高估。** 次因：① 曝光补偿是双 smoothstep **窗口**，−1° 结束下降（撞在天空最快处 → 斜率翻倍）、−15° 又回升（环境光已冻住 → 画面变亮），改成 +5.7°→−20° 单段单调 ramp；② 半球光白天项 `day=above·lum` 复用了直射光的 ±1.7° 窄窗，拆出 `aboveSky`（±5.7°）。**测量坑：p50 在 <10/255 处会 ±50 % 乱跳（两次假异常），判断台阶要用 L90 或"跳时间 + settle"的稳态曲线（`probe-tod-curve.mjs`）。**
- **P308（2026-12-03）**：自动曝光参数面板化（`exp.*` 10 项，F1）。**顺带发现 P307 的补偿位置是错的**：缩 `key` 只在 `key/avgLum < cap` 时改变 `target`，而黄昏场景暗到 `raw` 早已顶 ceiling —— 实测 key 0.10→0.03 只把 p50 19→18（滑块是死的）。补偿必须乘在**测得的增益**上（`PostStack.exposureComp`，在 min/cap 之后），这样全天候有效（duskComp 0.4→0 让 p50 46→66）。**通用结论：任何"暗场景补偿"都不要改测光 key/常量，改最终 gain —— key 会被 ceiling 吃掉。** 参数：`TerrainScene.exposureTuning`（key/duskComp/comp/duskCap/dayCap/skyGain/capScale，4 Hz 驱动）+ `PostStack` 的 `exposureKey/Cap/Min/SoftK/Adapt/Comp` uniform，全部挂 `__laasDbg`。面板默认持久化（`persist:true`）→ 标定后回写默认值并删快照里的 `exp.*` 键。探针 `tools/probe-exp-panel.mjs`（会自动清理自己写入的键；别用 `POST {}` 清理，那个端点整文件替换）。
- **P307（2026-12-03）**：黄昏"太亮"→ 调测光。P306 只修了 ceiling 的形状，但**测光本身**（`target = key/avgLum`）会把黄昏重新拉回中灰：上限抬到 9.5 之后测光真的够得着了，于是太阳离开地平线后画面反而变亮。加 `PostStack.exposureKey`（原为 kernel 内写死 `float(0.1)`），按太阳高度做负补偿：+5.7° 以上 0.1、−1°~−8° 压到 0.06（−0.74 EV）、−15° 以下回 0.1（夜间 `target` 被 ceiling 顶住 → 无副作用，P255 不动）。地面 p50 改前 158→…→52→41→**42（回升）**，改后 157→141→117→95→78→50→30→27→22→19 单调。**结论：凡是"暗环境太亮"，先看测光 key，不要只调 ceiling —— ceiling 只挡上限，挡不住"把暗场景拉成中灰"这个动机。** 旋钮 `DUSK_KEY_DROP`（0.4，TerrainScene 顶部）。
- **P306（2026-12-03）**：地形环境光"不自然不线性"。**先排掉两个假嫌疑**：探针场 16 m 三线性在垂直俯视下二阶差分只有 0.028/255、无 16 m 周期峰（不是空间块状）；置空 `scene.environment` 序列不变（不是 IBL 的 6 s 重烘）。**真凶是两条手搓曲线**：① `gi.lightScale = 0.04 + 0.96·smoothstep(-0.18, 0.10, sunY)` 是**线性亮度**上的 S 曲线 —— 两端平、−2° 最陡、−10.3° 以下彻底冻住；改成 log 空间直线 `pow(nightFloor, fade)`（fade 均摊 0.10→−0.18），夜间端必须随月光 `0.04+0.048·moonSky`（`SunSky.moonSky` 已公开），否则无月夜亮 2×。② 曝光 `target = clamp(0.1/avgLum, 0.18, cap)` 是硬截断，黄昏时 target 贴着 cap 穿越 → 拐点，画面忽明忽暗（地面 p50 34→58→28 而 GI/天穹单调下降）；改 polynomial smooth-min（k=0.35·cap），带外与硬 clamp 等价。**坑：IQ 的 h 符号是 `0.5+0.5·(cap−raw)/k`**，写反 → 全天按 cap 曝光、画面亮 1.7×。**教训：凡是"亮度随时间/高度变化"的手工曲线，先问它是不是在线性空间画的 S 曲线——感知是 log，线性 smoothstep 一定"中段陡两端平"。** 遗留：content metering 在黄昏仍会主动提亮地面 ~70%；压它要改测光基调（整体变暗），等 owner 决定。探针 `tools/probe-ground-step.mjs`、`tools/probe-gi-block.mjs`。
- **P305（2026-12-03）**：天空颜色"一顿一顿"。不是曝光，是 **sky-view LUT 的刷新量化**：那张表烘的是太阳**高度**（盘/云/froxel/雾都读实时 `sunDir`，只有天穹壳吃表），而黄昏 +3°→−6° 天光掉约 100 倍。默认 6 游戏分/秒 → 太阳每真实秒降 1.375°，`SKY_BAKE_PERIOD=0.2 s` 就是**每 0.2 秒单步换 ~25 %**；`SKY_BAKE_DEG=0.15°` 在慢速时钟下 37 秒才烘一次、一跳 13 %。修法：**双缓冲 + 线性交叉淡入**（`skyViewLUT` / `skyViewLUTB`，bake 只写当前未显示那张、`computeAsync` 完成后才推 `skyMixTarget`、`tickSkyBlend(dt)` 按 `dt/0.18s` 线性推进、`skyColor()` 里 `mix(A,B,skyMix)`），外加 `skyBakeDeg()` 随 `sunDir.y` 从 0.002°（地平线）松到 0.15°（正午）。**教训：凡是把时变量烘进 LUT 的地方，"多少时间烘一次"必须按该量在该区间的**颜色敏感度**定，不能按角度拍一个常数；缓变 interval 一定要配插值，否则就是可见台阶。** 探针 `tools/probe-sky-step.mjs`（逐帧读 `skyMix` + 像素 p50 差分；**开云时像素会有 +32/255 的单步跳，那是云在飘，用 `?ablate=clouds` 排除**）。
- **P304（2026-12-03）**：黄昏变暗"忽快忽慢"。**是自动曝光，但两处叠加**。① 曝光上限 `cap = capBase·(1+0.8·twi)` 的 `twi` 用 `skyLevel` 开门，而 `skyLevel` 夜间底值 0.046 与太阳 −8° 的 0.088 同量级 → 分不开"深暮/夜"，实测 18:30→19:00 cap 走 **4.6→6.9→2.1**：先顶住画面十分钟，再三分钟掉 40%/步。改成显式 EV 台阶段（`rise=ss(-0.03,0.10,sunY)` / `fall=ss(-0.34,-0.15,sunY)`，el −1…−8.6° 恒 9.5，到 −20° 才还给夜间预算）；cap 是上限，白天抬高无害。② 日月交接在太阳 −0.14° 硬切，掠射太阳 vs 斜射月亮的地面辐照差 **~27 倍**，画面在日落后反而**变亮**。给月亮强度乘 `moonRamp`（太阳落下前 6° 淡入）。**教训：凡是"按 skyLevel 分区"的门控，先看它在两端是不是同一个数——夜间底噪会让它失效。** 探针 `probe-twilight-curve.mjs`：必须 `settle(90)`（曝光是 mix 0.07/帧）+ 全幅 **p50**（中心均值会被升起的月亮顶出一个假尖峰）。
- **P303（2026-12-03）**：地平线橙光"穿过"山脊。**两层都没有地形遮挡，先分层再改**：`?ablate=froxels` 让中景树林之间的整片橙雾消失，`?ablate=haze` 只让树线上方那层残留暖雾消失 → froxel 管近中景，aerial 管远景/树线（P300b 只看了后者，结论不完整）。① froxel 遮阳只有 5 个探针、最远 420 m；太阳 0.5° 时 1 km 才爬 9 m，挡光的山脊在 1–2 km 外根本测不到。补 900/1500 m 两个探针（`If(sunDir.y<0.25)` 包住，白天不执行；出图界外当开阔海面）后橙雾成片消失。② `aerial()` 的 in-scatter 是 `skyColor(viewDir)×(1−T)`，LUT 里没有地形，朝下时返回 180 km 掠射列（最亮），于是远景地面被涂上天空亮度。改：方向抬到地平线以上（`max(y,0.02)`）+ 新增 `setTerrainOccluder(hf)` 按像素世界位置打 4 个探针，阴影侧 0.45、太阳 >13° 用 uniform 分支跳过；`?ablate=hazeocc` 单独关它。⚠️ **用手算 `y=h+1.7` 摆机位会埋进位移网格（整屏糊成雾）**，必须 `terrafront.teleport(x,z)` 再改 yaw/pitch。探针 `tools/probe-ridge-occlusion.mjs`（扫 CPU 高度场找"山脊刚好挡住太阳"的机位）。**教训：解析大气/空气透视里没有地形，别指望它"自然被挡住"。**
- **P300b（2026-12-03，已被 P303 取代）**：地平线附近"光穿透树林/地形"不是穿透，是 `Atmosphere.aerial()` 的空气透视按距离把 `skyColor(视线方向)` 混进每个像素——1 km 混 27%、2 km 47%；日落地平线那行是全画面最亮值，于是近黑剪影被染橙。`?ablate=haze`（PostStack 新增）可整段关掉复现。探针 `tools/probe-horizon-veil.mjs`。
- **P299（2026-12-03）**：太阳盘的色相渐变。**现实的落日确实是纵向渐变的**（AMS："a distinct color gradation from yellow at the top to red at the bottom"），因为盘上下缘的空气质量差好几公里。原来 `backgroundNode()` 整个盘只采**一次** `sampleTransmittance(sunDir.y)`，所以是单色贴纸。改成**逐像素** `clamp(dir.y,-1,1)` 后实测 −0.42°：上缘 `S0.38 V0.97` → 下缘 `S0.72 V0.66`（上黄下红、下缘更暗）。盘辐射度 `50→30 ×SUN_E`：逐像素后自带明度梯度，50 倍时低太阳整盘被 AgX 压回白，色相还没出来就没了。探针 `tools/probe-sun-disc-hue.mjs`。⚠️ **探针机位必须在 play-disc 内**：`p:[0,400,1500]` 落在图外，`edgeFog` 的不透明雾卡会盖满画面，读数恒为 `(165,178,188)`，看起来像"天空/太阳盘根本没渲染"——这个假象让我白查了两小时渲染路径。`p:[0,400,0]` 才有效。详见 STATUS P299。
- **P298（2026-12-03）**：暮光补完。① **金星带 / 地球本影**在 `Atmosphere.skyColor()` 里解析式加：这是"地球影子投在天上"的几何现象，散射积分里没有这个信息，只有平滑的暖→灰过渡。`shadowTop = -sunY×1.15`，本影带在其下、金星带贴其上，乘 `anti`（反日半空间）+ `twi`（太阳 −3…−9°）双门，幅度**按本地天空亮度成比例**（固定辐射度会在曝光上限抬起时过曝）。实测海平面：粉带 `L84 / sat0.21`、本影 `L27`，太阳 +4.7° 与 −11° 时为 0。② 夕阳云底发灰 = ember 混色 `(0.46,0.22,0.10)` 让云和天空一样饱和；收到 `(0.60,0.155,0.050)`、混入 0.92（提亮度只会被 AgX 压白）。③ **云探针必须冻结漂移**：`clouds.timeAcc = 0; lastBakeT = -1e9`，否则两次加载云完全换位，A/B 比的是布局。探针 `probe-cloud-sunset` / `probe-sky-profile`。详见 STATUS P298。
- **P297（2026-12-03）**：黄昏/黎明天色不真实。"太阳 +1.9° 金色 → −2.2° 灰蓝阴天"是 Ψ（多次散射辐照）被 `sunUp` 硬门控造成的：Ψ 是各向同性辐照不是直射束，必须**在 bake 里按采样点高度做遮挡**（`sunVis`），采样时不能一刀切。Ψ 还缺方向性，需按 **airmass = 1/sin(仰角)** 加权（×0.12），否则天顶也被涂成暖棕。曝光上限在暮光段补 `twi` 钟形（峰值太阳 −1…−5°，正午/深夜为 0），不碰 P252/P255 预算。探针 `probe-twilight-curve` / `probe-sky-hue` / `probe-twilight-shots`；**`probe-sky-hue` 必须先 `freezeTruth(true)`**，否则玩家位置被服务器快照拽回地面、量到的是树冠。详见 STATUS P297。
- **P296（2026-12-03）**：云"被裁切" —— 天空里一条笔直竖亮线从画面顶切到地平线。根因是 `Clouds.sampleDensity()` 用 `fract()` 平铺**非周期**的噪声体积（96³ base / 32³ detail / 512² weather），每个 tile 边界都是一次密度阶跃；detail 的 y 分量还在云底上方 10 m 处跨接缝（水平折痕）。玩家当时距 `x=0` 接缝只有 11 m，所以那条竖线就落在画面中心偏右 4 px。修：`mirrorRepeat()`（`1-|2·fract(t)-1|`，缠绕处连续）替换全部 `fract()`，world 坐标改传 `world/(2·tile)` 保尺度；原点 ±半 tile 内映射与旧实现逐位相同。规则：**任何用 `fract()`/`RepeatWrapping` 平铺的程序化体积，先在接缝处验证值连续**；`tools/probe-cloud-seam.mjs` 是复现探针（`?cov=1` + yaw 扫 + `?ablate=clouds` 对照）。详见 STATUS P296。
- **P294（2026-12-03）**：编译卡顿的"免疫机制" —— `src/core/PipelineWatch.ts` 每帧比 `renderer.info.memory.programs`，boot 后任何增长都 console.warn + 记帧耗时（`window.__pipewatch`）；`tools/probe-lazy-pipelines.mjs` 一键审计（地面/弹孔/水花/击杀）。首次运行立刻抓到**水花 compute kernel 首次 dispatch +2 programs / 97 ms 帧**，用 `game.warmupSplash()` 预热。规则写进 AGENT §4-8。详见 STATUS P294。
- **P293（2026-12-03）**：命中敌人的卡顿 —— 命中动作本身零长任务；真凶是**敌人首次绘制**：`EnemyAvatar` 是全场景唯一裸 `MeshStandardMaterial`（无贴图/无蒙皮），program key 唯一，首次出现要编 2 条管线（render+shadow，实测 +2 programs / 31 ms 帧）。`game.warmupEnemies()` 在 boot 遮罩期间渲染 3 帧；同时把 capsule/sphere 提为模块级共享几何（别再给每个 mob `new CapsuleGeometry`）。预热后新建敌人 programs delta = 0。详见 STATUS P293。
- **P292（2026-12-03）**：连发卡顿修复 —— 每发弹着灰尘（16 个独立 node material）首次绘制触发 WebGPU 编译，前十发每次 60–71 ms 长任务。`game.warmupFx()` 在 boot 遮罩期间轮遍 dust/spark 池，实测 longtask 7→0、p99 66.2→39.6 ms。残余尖峰经 CDP 采样确认是平台噪声。详见 STATUS P292。
- **P291（2026-12-03）**：换枪卡顿修复 —— 首次绘制新枪的 WebGPU pipeline 编译会让换枪后 0.2–0.5 s 出现 110–150 ms 帧尖峰（不是 GLB 预加载、不是 buildWeapon CPU）。`main.ts` 在 boot 遮罩期间调 `game.warmupWeapons()` 把四把枪各渲染 3 帧，实测 max 149.8→33.8 ms、零 >40 ms 尖峰。首次开火已审计无同类问题。详见 STATUS P291。
- **P285（2026-12-03）**：角色踏水涟漪已落地 —— `src/render/FootRipple.ts`（64 m 局部高度场，compute ping-pong，零 draw call）+ `WaterMaterial.ts` 法线/白沫接入 + `TerrafrontGame.ts` 步态相位触发（`legCycles` 跨半周期 + `waterLevel−me.y ∈ (0.02,1.6)`）。probe 实测自动触发、零报错；幅度观感待 owner 目视。详见 STATUS P285。
- **P290（2026-12-03）**：owner 目视「冠片太大不细腻 + 仍裁切」。冠片 0.24–0.4→0.09–0.16 m、8→12 片、矩形改收窄尖片；裁切三处根因：①水滴 pin 高度没算自身半径（下半身沉到 depthWrite 水面下）→ 按 M.z+0.025 抬；②泡沫盘扩散 0.72 m 斜坡沉入 → 扩散收紧 + 抬高；③落水 life 硬砍导致 fade 按 life/ttl 一帧跳到 34% → 改按绝对寿命。详见 STATUS P290。
- **P289（2026-12-03）**：水花 bug 审计 + 修复（文档 `docs/20261203_124719_foot-splash-bug-audit.md`）。P0：径向 alpha 把冠片杯口抹成全透明，改冠片独立 alpha；P1：`live` 由帧改秒（120fps 下原 105 帧仅 0.875 s < 1.5 s 寿命，粒子冻结）；P1：单例 `uOrigin` 当所有簇 kill plane → 改用空闲的 `meta.w` 存每簇水位；P2：钉扎余量 8→30 mm、roughness 分层；泡沫 fbm 破形 + 冠片 4×4 细分。仍一个 draw call。probe 零报错、秒计递减、步态触发正常。详见 STATUS P289。
- **P287（2026-12-03）**：踏水水花按绝地武士案例重做（评审 `docs/20261203_042644_foot-splash-case-review.md`）——`FootSplash.ts` 一个 InstancedMesh 分三层（世界空间冠片 + 水滴 + 泡沫），材质接场景管线：MeshStandard lit diffuse + 天空 LUT/屏幕折射 Fresnel emissive + GI irradiance，全 scene-linear 交给 AgX；`bindLighting()` 由 TerrainScene 在首帧前注入。速度阈值 1.1 + 0.26 s 冷却。probe 零报错、步态触发正常，观感待 owner 目视。详见 STATUS P287。
- **P286（2026-12-03）**：按 owner 要求取消接近边缘的渐变浓雾光程合成，仅保留链路末端的雾色卡滤镜（`uEdgeSolid`/`edgeFogColor`）。边界圆盘夹紧没动（P297 才把它改成地形边缘方形）。详见 STATUS P286。
- **P298（2026-12-06）**：HUD 小地图扩到默认图，并显示所有玩家。
  - `tools/bake-minimap.mjs` 用 `laas-heightmap.bin` 的高度+水层烘 `public/terrain/laas-minimap.png`（1024²、807 KB、调色板 200 色）；行 0 = z=−2048，与 canvas `centre + z·scale`（北=−z=上）同向，别翻转。
  - `src/client/minimap.ts` 双世界：island 矢量海岸线不变；laas 用栅格。视野 `±PLAY_HALF(1940)`，边框即移动边界；500/1000/1500 m 环 + 十字轴。
  - 玩家点来自 `TerrafrontGame.peers()` → 权威快照 `net.players`（id/xz/alive），**别读平滑后的 avatar**（会滞后一帧 lerp）；颜色 = `tintFor(id)`，死亡空心灰环，越界压到边框并画向内短刻线，M 放大时标 id。
  - **验收必须用真 socket**：客户端 `net.players.set()` 注假玩家会被 `Net.applyState` 在 30 Hz 快照里删掉（活 33 ms）。`tools/probe-minimap.mjs` 在页面里开裸 WebSocket 连 `/ws`，再用 HTTP `/tp?id=&x=&z=` 摆位。
- **P297（2026-12-06）**：默认图（`?world=laas`）可走边界从 P268 的 470 m 圆盘扩到**可玩地形边缘**（owner 要求）。`terrain.js` 的 `PLAY_HALF` = **1940**（clamp 停 1932），`clampToWorld()` laas 分支回到**逐轴方形夹紧**；`PLAY_RADIUS=470` 降级为"玩法半径"（出生点 300 / 敌人环 0.66–0.88×470 不动）。边界雾（PostStack）用 `PLAY_HALF` + **契比雪夫**距离（`max(|x|,|z|)`），band **70 m**（1870 起雾 / 1928 全白）；`TerrafrontGame` 两处 `focusRadius` 同步改契比雪夫。island 分支不变。
  - **P297c 教训（当天的返工）**：`WORLD_HALF=572` 不是地形尽头，只是历史裁剪常量。`tools/probe-veg-extent.mjs` 读 GPU scatter 缓冲实测：**90 894 棵树覆盖 x/z ∈ [−2048,+2048]**，且越远越密（2000–2200 m 有 25 707 棵）。第一版按 572 定 560 → owner 立刻回"还是没改大"。**判定地形边界必须实测散布/网格，不能信 shared 常量注释。**
  - 障碍表随之重烘到 ±1940（`bake-obstacles.mjs`，**107 275 条 / 3.86 MB**，旧 8 933 / 321 KB）；不重烘则 572 m 外所有树可穿。
  - 雾 band 150→70：150 会在旧盘内 90 m 就开始染色，视觉上等于"可走区没变、只是雾变大了"。
  - 取 1940 而非 2048：`TerrainTiles` far-shell 混合从 1945.6 起且顶点压低，站上去陷脚。详见 STATUS P297/P297c。
  - **实测（P297d/e/f）**：`probe-play-bound` 身体在 **±1930** 停住（+x / −x / 对角一致，相机读 1926.6 / 1928.0），600 m 对照照常推进 12 m → 旧 470 墙确已消失；边界 `edge=1`。
  - **探针必须先 `terrafront.freezeTruth(true)`**：`teleport()` 只改本地预测，服务器权威每 tick 拉回出生点（首跑读到 before=(−221,52)、edge 全 0，纯假数据）。探针须把 `jumpErr` 写进输出并断言 `teleportHeld`。
  - 传送后第一帧胶囊可能卡在 KCC 接触里（+x z=0 出现 `moved=0.2`，地形斜率仅 2°），每段按 z=0/±160 重试，重试记录进 `tried`。
  - **边界雾原是硬跳白**：`EDGE_FOG_SOLID0=0.7` 门限让 `force 0.55` 与 `0` 渲染出同一帧（lum 96/96），最后 9 m 直跳 184 —— 即 owner 说的"雾墙"。已删门限，`uEdgeSolid = edge`（ramp 本身 `e0³`），58 m 连续过渡；`probe-edge-tone.mjs` 量到 `68→164→184`。
- **P285b（2026-12-03）**：踏水水花补齐 —— `src/render/FootSplash.ts`（512 粒子环形池，compute 重力积分，1 个 InstancedMesh lit billboard draw，空闲休眠）+ 同一脚落触发点 spawn。probe 实证：站真浅水 0.295 m、真实走路涟漪与水花均自动触发、零报错。观感待 owner 目视。详见 STATUS P285b。
- **P360（2026-12-07）敌人 AI 放大到 1024 只**：owner 要求"同屏 100+ 常驻、全图再高一个数量级、非常远的敌人也要能命中"，**明确暂不做远程敌人**。
  - **全部敌人数字在 `src/shared/enemies.js`**，服务器只消费：`ENEMY_MAX_TOTAL=1024`、`ENEMY_SPAWN_BATCH=8`、`ENEMY_NEAR_RADIUS=150` / `ENEMY_MID_RADIUS=340`、`ENEMY_NEAR_STRIDE=1` / `MID=3` / `FAR=8`、`ENEMY_ATTACK_DAMAGE=6`、`ENEMY_HIT_INTERVAL=0.75`。改密度只动 `ENEMY_MAX_TOTAL` 与生成环（`ENEMY_SPAWN_INNER/OUTER = 0.08/0.98 × ISLAND_RADIUS`）。
  - **分层模拟是 CPU 的唯一出路**：near（<150 m）每 tick 完整跑（转向 + 网格分离 + `resolveObstacles`）；mid 每 3 tick（有碰撞、无分离）；far 每 8 tick（`solid=false`，只朝玩家走）。相位 `id & 7` 错峰。1024 只带 107k 障碍实测 mean **0.49 ms**/tick（`tools/bench-enemies.mjs`）。
  - **分离必须走网格**：`buildEnemyGrid` / `collectNeighbors`，cell = `ENEMY_SEPARATION`（1.6 m），key 是整数 `(gx+512)*1024+(gz+512)`。原来的 `mates = enemies.values()` 是 O(n²)，1024 只 = 每 tick 100 万次距离计算。
  - **快照两级**：near 每 tick 8 列；far 只在 **`mf` 帧**（每 8 tick）出现，4 列 `[id,x,z,alive]`，y 由客户端 `terrainHeight` 反算。客户端删除必须 gated 在 `mf`，否则远景每帧被删再建。
  - **渲染已全部实例化**：`src/client/enemyFleet.ts`，body/head 各一个 `InstancedMesh`（容量 1400），受击闪白走 `instanceColor`。**不要再给每只敌人 new Group/Mesh**（1024 只 = 2048 draw）。`terrafront.mobs.size/values()` 是兼容 getter，旧探针依赖它。
  - **受害者侧节流 `ENEMY_HIT_INTERVAL` 是 100+ 尸潮可玩的唯一解**：每只敌人有自己的 `nextAttack`，只靠"同 tick 最多 N 只"没用（30 tick × 3 只 = 每秒 90 次）。现在无论几只贴身都是 8 DPS。
  - **探针 `tools/probe-mob-swarm.mjs`**：population / far-hit（220 m）/ 同页 A/B 帧时间三合一。三条通用教训见 STATUS P360：①探针里 **pitch 负=抬头**（用 `atan2(dy,dist)` 直给会每发从头顶飞过，impact 落在 400 m 外）②远距要先做 24 步地形 LOS 筛选，否则打在山脊上 ③目标 1.1 s 内走 1.2 m，必须每发重算。
  - **`renderer.info.render.calls` 在 WebGPU 后端不可信**（隐藏 1024 只敌人后数值反而从 14 839 变 14 959）。性能只认 rAF 中位帧时间同页 A/B：敌人占 **0.8~2.6 ms**。
- **P361（2026-12-07）丧尸占位符换真 GLB + GPU 蒙皮**：资源在 `public/models/zombie/`，
  模型 `zombie_lod.glb` 是 `gltf-transform weld+simplify --ratio 0.12` 的低模（3 476 顶点，
  保留 skin + 4 clip），另有 `zombie_anim.glb` 提供 idle / walk_fwd_loop。
  - `client/enemyFleet.ts` 加载时把 6 段动画 15 Hz 烘焙成 float 骨骼矩阵纹理；
    顶点着色器按实例 `zAnim` 取帧并蒙皮，权重重打包 top-2。**1 024 只 1 draw，
    没有逐只 SkinnedMesh / AnimationMixer**。
  - **WebGPU 顶点缓冲上限 8**：`InstancedMesh` + instanceColor 会超，改用
    `Mesh` + `InstancedBufferGeometry` + 自有实例属性 `zXform/zAnim/zColor`。
    `castShadowPositionNode` 必须单独接蒙皮位置，否则阴影塌到原点。
  - 探针 `tools/probe-zombie-model.mjs`：模型/时钟/console/帧时间三合一；
    必须先点「进入战场」按钮，否则截图仍是开始卡片。
  - `probe-mob-swarm.mjs` 远距 fan 默认步长改 **0.003 rad**：220 m 命中窗只有
    几米，原 0.01 rad 粗扫会假阴（换模型后首次回归就踩到）。
  - `mobAttack` 包 → `net.onMobAttack` → `mobs.attack(id)` 触发 attack clip；
    死亡走 death clip；scream / walk_alt 已烘焙但暂无触发点。
- **P362（2026-12-07）分部位伤害 + 移动攻击 + 身高 1.75 m**：
  - `shared/enemies.js` 的 `ENEMY_HEIGHT=1.75` / `ENEMY_HIT_TIERS` 是唯一真值；
    客户端归一高度和服务器 hitbox 顶端都读它。**tier 数组顺序 = 优先级**（最后
    接触者胜），所以头放最后、躯干放在手臂之后，否则抬手就是爆头。
  - `castSegment` 新增 `out.zone/out.mult`，读取 `t.hitTiers ?? HIT_TIERS`；
    `stepRounds` 对玩家用 `HEAD_MULT`、对 mob 用 `shotOut.mult`，不能双算。
    新增字段要同步补到 `player.ts` / `tracers.ts` 的局部 `out` 字面量。
  - 移动攻击是**烘焙期合成**：walk 下半身轨道 + attack 上半身轨道 =
    `__zombie_walk_attack_fit`（clip 6）。无需第二个 mixer / 顶点属性；
    站↔走 attack 互切保留 `clipT`，否则挥爪会重播。
    **P362c 已回退**（owner 实测不行）——现在只有站立攻击，攻击由服务器锁移动
    `ENEMY_ATTACK_ANIM_SECONDS=2.533`（与客户端 `CLIP_SECONDS[attack]` 同步），
    `nextAttack=max(cooldown, attackUntil)`，动画播完才能再动/再打。
    两个通用坑留档：①three 剥轨道名里的 `:`（`mixamorig:Hips`→`mixamorigHips`），
    按轨道名正则拆分必然 0 匹配；②`stopAllAction` 把未被新 action 绑定的骨骼
    恢复绑定姿势 → T-pose。合成动画只能双骨架采样（`tools/bake-inspect.mjs`
    已验证可行）。    **贴脸朝向**：`stepEnemy` 原地时 `atan2(-dx,-dz)` 面向目标，
    不能用速度向量（为 0 时吸附到全局北向 = 背对玩家）。
  - **P362d 伤害在命中帧结算**：`ENEMY_ATTACK_HIT_FRAME=0.8`s（< 动画时长）。
    触发=锁移动+广播+`pendingMobHits.push({at,mobId})`；每 tick drain 按升序
    消费，结算时重查：丧尸死亡→取消（挥拳途中被打死真的会打断伤害）、
    `mob.target`（当前最近玩家，= 实际面向的人）死亡/出爪距/高度差→落空。
    受害者节流 + CONCURRENT 上限在**结算时刻**判定，不在触发时刻。
    前摇即躲闪窗口：玩家跑出 1.7 m 就躲掉这一拳。
  - 探针：`probe-enemy-zones.mjs`（纯 Node 4/4）、`probe-zombie-model.mjs`
    （height/clip/状态机/console）。Node 侧单测要把 `e.y` 抬到 1000 m，
    否则 `rayGround` 在出发点就判中，看起来像全部位 miss。
- **P368（2026-12-07）伤害阶梯 + 浮动伤害 + 穿透**：
  - 唯一真值 = `ENEMY_HP=100` + `ENEMY_HIT_TIERS` 的 `mult`（头 **5**，玩家对枪
    仍是 `HEAD_MULT=2`，两者绝不连乘）。`shared/weapons.js` 顶部的文档块把
    "几枪死"逐条列成数字，改伤害先改那张表再改常量。
  - 基准/浮动：carbine 48、rifle **96**、smg 26、shotgun 14/丸，**浮动是每枪自己的
    `damageSpread`**（10% / 8% / 12% / 6%），由 `rollDamage(base, roundId, spread)`
    按弹丸 id 确定性掷出（重放/探针/服务器同值）。枪数会真的变：carbine 2 枪
    ~17%、3 枪 ~83%；rifle **1 枪 24%、2 枪 76%**；smg 4 枪 ~86%、5 枪 ~14%。
    **浮动宽度不是
    手感调出来的**——它被"哪些枪数必须不可能"夹住：carbine 下限 43.2×3=129.6
    保证不用 4 枪、上限 52.8 保证 1 枪打不死；smg 上限 29.12×3=87.4 保证永远
    不用 3 枪。想改重叠比例就改 `damageSpread`，别再动 base。
  - **P370/P371 rifle 96 是现实能量比的产物**：M80 9.5g/833m/s=3296 J，M855
    4.0g/900m/s=1620 J（STANAG 4569 实测），真值 **2.03×**；旧 55 只有 1.15×，
    DMR 打起来像"重一点的 M4"。96/48 = **2.00×**，正好落在真值上。
  - **"1-2 枪死（2 枪更多）"是 ±8% 买来的，不是 base 买来的**：±8% 区间
    88.32–103.68 跨过 100 这条线 → 24% 一枪死、76% 两枪。±3% 时上限只有
    98.9，一枪死在数学上不可能。要调这个比例只改 `damageSpread`：
    6% → 1 枪 10%、8% → 24%、10% → 29%、12% → 40%。下限 88.32×2=176.6 保证
    永不 3 枪。
  - 头倍率 **5**（不是 4）：smg ±12% 的下限 22.88×4=91.5 会让三次爆头里有一次
    不死，×5 才稳过 100；霰弹 1 丸 65.8 仍不致死、2 丸 131.6 致死。
  - 穿透：`w.pierce` = 额外穿几具、`w.pierceFalloff` = 每具的伤害系数
    （rifle 2/**0.78**、carbine 1/0.65、smg 1/0.50、霰弹 0）。rifle 的 0.78 是
    为了第 3 具仍有 58.4（2 枪死）；0.75 时只剩 51.8，靠 1.8 HP 才凑够 2 枪，读作
    掷硬币。穿透链永不一枪死（第 2 具最好 80.9）——弹头在第一个躯干已经耗尽。`castSegment` 新增
    第 11 个参数 `ignore`（Set of id），`server/index.mjs` 的 `resolveRound`
    从命中点后 5 cm 续投、同一 tick 内连续结算，每个身体各广播一条 `impact`。
    **只穿肉体**：地形/树干/岩石照旧终止——穿树会让 `rayObstacles` 掩体模型失效。
  - 回归：`node tools/verify-weapon-damage.mjs`（纯 Node，25 项断言，含真实
    `castSegment` 三连穿测试 + 现实能量比 + 1/2 枪分布）。改伤害/HP/头倍率后必须重跑。
- **P372（2026-12-07）丧尸命中盒贴合视觉 + 血雾**（owner：命中盒跟视觉不符；火花改血雾）：
  - **根因不是"盒子偏大"，是"视觉被缩错了"**。`enemyFleet` 用**绑定姿势（T-pose）
    bbox** 归一化到 1.75 m，而 bind bbox 高 2.274 m（双臂平举）→ scale 0.77 → 画出来
    的 idle 身体只有 **1.32 m**，头顶比 `ENEMY_HIT_TIERS` 的头球中心（1.62 m）还低
    30 cm。**打"头顶上方的空气"爆头就是这么来的。**
    现在用 **idle 第 0 帧蒙皮后的 bbox** 归一化（`skinnedBounds()`，CPU 3476 顶点，
    加载时一次），脚 0、总高 1.75、水平居中。
  - **归一化顺序只能在蒙皮之后**。骨骼矩阵是"绑定空间米"的单位，喂给它已经缩放过的
    顶点，每个关节的**平移项**会按 1/scale 放大 —— 误差 30% 起。所以 geometry 保持
    原始坐标，`uScale/uOffset` 在 `skinnedPosition()` 里 `acc * scale + offset`。
  - **skinned mesh 节点的 scale 必须忽略**（glTF 规范明写）。这个 GLB 身体节点
    scale **1.24**、骨架 1.0，旧代码把 1.24 烘进顶点再乘 1.0 空间的骨骼矩阵 →
    手臂摆到 **1.52 m 臂展**（正确 0.94 m）。修法：`offlineNodeTransform()` 只取
    旋转+平移。**判据是数字**：`tools/measure-zombie-fleet.mjs` 打 A/B 两版轮廓。
  - `ENEMY_HIT_TIERS` 从 4 个**球**改成 6 个**竖直胶囊**（头/胸/双臂/双腿，
    `{x,z,y0,y1,rx,rz,mult,zone}`）。球侧向与前后同宽（0.72 m 躯干球在两侧各浪费
    25 cm 空气）；胶囊是 CS:GO 2015 换的那套形状，标准就是"盒子不许穿出皮肤"。
    `castSegment` 里统一成"缩放空间里的单位胶囊"：把射线与身体位移都转到**身体坐标系**
    （`t.yaw`），x/z 各除以 rx/rz、**y 也要除以 ry**（否则头球对 y 不设限，头顶
    23 cm 的空气照样算命中——这是第一版的 bug）。
  - **前后左右混合时必须先做 2D 粗筛**：一次点积（点到射线的水平距离 > 0.78 m 跳过）
    + y 区间检查。1024 只 × 6 个胶囊的最坏情况实测 **0.33 ms/tick（1% 预算）**，
    `tools/bench-hitbox.mjs`。粗筛量的是到**无限长直线**的距离，只会更宽松，
    不会漏真命中。
  - 命中点用**最近接触**（`out.x/y/z = o + d*best`），`hx/hy/hz`（准星收敛点）用
    被命中那根胶囊的**轴心**。旧代码 `pickS` 取的是"最后一个命中 tier"的参数，
    穿透时会把血雾放到身体背面。
  - **血雾**：新的 `blood` 池（`MAX_BLOOD=30`）复用 dust 的 standard 材质骨架，
    tint `(0.30,0.028,0.025)`、`fadePow=1.1`（雾是光学薄的，慢淡出会读成红烟）。
    初速沿**子弹方向**（命中身体的那一面喷出去），主团 + 2–3 个下坠血滴（`grav 9.8`）；
    爆头 ×1.55 再加一团。**身体命中不再出任何加色光**——旧版复用了曳光弹的 ember
    卡，正午白热、夜里自己发光，是"燃烧效果用在伤口上"。
  - 顺带修的真实性：地面命中**不再有橙色火花**（湿土不会打火），只有土尘；树干用
    暗树皮色尘；石头 30% 概率掉一颗小火星（石英）。全身爆红闪 0.18 s → **0.1 s
    暗红 ×0.55**（原来看起来像丧尸着火）。
  - 探针：`probe-enemy-zones.mjs`（21 项：命中/不命中/朝向/扫掠）、
    `probe-hit-fx.mjs`（实机：fleet 1.75 m、血量池增长、无火花、console 0 error）、
    `bench-hitbox.mjs`、`measure-zombie-silhouette.mjs` / `measure-zombie-fleet.mjs`
    （轮廓数字，改模型后先跑它再改命中盒）。
  - **教训**：命中盒不准时先量**画出来的身体**，别先改盒子。这轮如果只把球改小，
    "打头顶空气爆头"依然存在，因为视觉本身矮了 43 cm。
- **P373/P374（2026-12-07）丧尸身高：最终 1.75 m**（owner：曾嫌偏巨大要正常身高，实测 1.68 后定回 1.75）：
  - **先纠一个测量口径的坑**：`measure-zombie-fleet.mjs` 早先把顶点烘到场景时用了 mesh 节点的
    **完整 matrixWorld**（含 1.24 缩放），而 `offlineNodeTransform()` 按 glTF 规范**丢弃**它。
    脚本因此每算一次轮廓就把身体放大 24 %，报出"1.49 m 宽"，而**游戏实际画的是 0.94 m**。
    任何"模型看起来不对"的结论，先核对脚本口径和游戏是否同源，否则会像这轮一样照着假数字动手。
  - **走过的弯路，别再犯**：以为是"网格比骨架大"，把顶点烘缩 **0.80** 写进 GLB。轮廓确实瘦了，
    但顶点绑在骨架上——缩网格等于让身体滑离骨头（头顶 1.60 → 1.47 m，低过头骨关节，骨架穿出皮肤），
    owner 当天就回"骨架和模型都对不上了"。**已整体回滚**，`public/models/zombie/zombie_lod.glb`
    与 `backup/zombie_lod.orig.glb` 字节一致。
  - **最终定案（P374）**：owner 看完 1.68 后要求改回，`ENEMY_HEIGHT` = **1.75**，
    `ENEMY_HIT_TIERS` 六条胶囊同步恢复 1.75 基准（头球中心 1.62，冠 1.735）。
    GLB 始终不动，顶点骑在它原本的骨架上。
  - 判定"身体形状对不对"的可信指标：`measure-zombie-fleet.mjs` 输出的 **x 半宽 / 身高**。
    测量口径必须与游戏 `offlineNodeTransform()` 同源（丢弃 mesh 节点 scale），否则假数字。
  - `tools/bake-zombie-scale.mjs`（顶点烘焙工具）保留但**默认别用**：它只适合"网格与骨架本来就
    不同尺度"的资产，用之前先确认不是测量口径的问题。
- **P375（2026-12-07）丧尸看着比玩家高**：owner 记的「模型 2 米 17」属实 —— 攻击帧实测画到 **2.19 m**（玩家 1.83）。根因：归一化只钉住 idle 首帧（1.403 bind 米 → 1.75），**所有帧共用一个 scale**，动作帧被放大。**教训：单一缩放的角色，必须按全帧最高的姿态定基准，否则动作帧会突破身高上限**。现已遍历全部 15fps 烘焙帧取最高（1.807），`nScale=1.75/1.807=0.9685`：站立 1.359 m、攻击帧 ≤1.75 m。`ENEMY_HEIGHT=1.75` 从此是硬上限，站立实高另存 `ENEMY_STANDING_HEIGHT=1.359`。命中盒六胶囊按站立轮廓 ×0.7766 重排（头 1.258、冠 1.347）——静态盒贴合常态姿态，攻击帧拉伸时打头会略偏，这是取舍，别再把它改回 1.75 基准（那样站立时又打头顶空气爆头）。诊断工具 `scan-zombie-frames.mjs`（全帧扫描）+ `measure-standing-box.mjs`（站立分带轮廓）。
- **P376（2026-12-07）两种丧尸**：`kind=1` 男（`zombie_lod.glb`）、`kind=2` 女
  （`zombie_woman.glb`），权威按 `id%3` 分配，能力完全相同。`EnemyFleet` 是**双变体**
  （各自 baked 纹理 + instance 属性 + draw），`Slot` 带 `variant/local/kind`，kind 变了
  就搬家。**教训：第二种模型没有 idle clip 不是错误** —— 用 walk 第 0 帧冻成静态 idle；
  归一化按站立帧对齐命中盒（1.359 m），再用 1.75 m 截顶，两个模型共用一套命中盒。
  女尸只有法线贴图、无反照率，颜色走实例 tint。远景 4 字段 mob 行没有 kind，客户端
  用同一个 `id%3` 推导，否则走近时会从男尸跳成女尸。
- **P377（2026-12-07）恢复模型默认尺寸**：撤销 P373–P376 所有身高归一化 ——
  `enemyFleet.ts` 的 `uScale` 固定 1.0，offset 只做脚贴地/居中，GLB 顶点不碰。
  男尸站立 **1.403 m** / 最高帧 **1.807 m**，女尸站立 **1.593 m** / 最高帧 **1.681 m**
  （两种模型的自然高度不同，属预期）。**教训：一个 kind 一张命中盒表** —— 共用表在
  女尸上头盒低了 17 cm；现在 `ENEMY_HIT_TIERS` / `ENEMY_HIT_TIERS_WOMAN` 分别按
  各自站立轮廓排布，`makeEnemy()` 按 kind 选，伤害/HP/速度未变。`ENEMY_HEIGHT` 等
  三个常量降级为诊断值，**不要再拿它们去缩放模型**。`probe-enemy-zones` 25/25。
- **P378（2026-12-07）身高/命中盒统一按 T-pose**：owner 明确「建模软件里量到的 2.27 m 才是我要的默认」。
  P377 的 `uScale=1` 画出的是蜷缩 idle（1.403 m），不是建模软件的 T-pose。**基准 = GLB bind pose**：
  男 2.274 m（scale 1.620864），女 1.733 m（scale 1.087972）。`uScale` 在蒙皮后施加，`uOffset` 同步乘。
  命中盒两张表同比放大：男头 2.106 / 冠 2.253，女头 1.605 / 冠 1.718。`probe-enemy-zones` 25/25。
  **教训：建模软件尺寸 = bind/T-pose，不等于动画帧；拿 idle 当基准会系统性偏小。**
  （P386 修正：P378 虽然嘴上说 bind，公式除的却是 idle 帧，所以「2.274 m」实际是**站立高度**，
  T-pose 画到了 2.97 m；现在除数换成 bind bbox，男 bind = 1.834 m。）
- **P379（2026-12-07）命中盒叠加**：F1 → QA → 「显示丧尸命中盒」或 `?hitbox=1` / `terrafront.hitboxes(true)`。
  `src/client/hitboxOverlay.ts` 用服务端**同一张 tier 表**画线框（yaw 变换同 `castSegment`），头红/胸蓝/四肢黄，
  `mobHit` 那节闪白 0.35 s。最近 160 只、4 个预分配 LineSegments，关闭时 0 开销。**不要另抄一份盒几何** ——
  表和旋转一旦分叉，看到的盒就不是真正判定的盒。`probe-hitbox-overlay` 实机 PASS。
- **P380（2026-12-07）命中盒线框可见性**：owner「没看到命中盒」。P379 用 `LineSegments` 画 1 px 半透明线，
  实测屏内 64 只只剩 331 个彩色像素 = 看不见。改为 `LineSegments2` + `Line2NodeMaterial` 粗线（3–6 px）、
  不透明、关深度；范围放宽到相机 **400 m 内最近 240 只**（P380 初版 110 m 太严，视野里没几只）。
  **教训：WebGPU 的 `linewidth` 对 `LineSegments` 无效，要粗线必须用 fat-line primitive。**
  `probe-hitbox-overlay` 像素差 5202，PASS。
- **P381（2026-12-07）命中盒跟随动画**：离线烘焙 `tools/bake-hit-capsules.mjs` → `public/data/hitcaps.bin`（15 fps、6 clip、6 tier 关节位移，34.5 KB）。服务端启动读表一次，每 tick 用权威 tick 复刻客户端选帧写 `e.animOff`，`castSegment()` 叠加到胶囊中心（粗筛放宽 0.78→2.1 m）；线框 `hitboxOverlay.ts` fetch 同一份表按 slot clip/clipT 绘制。**看到=打到，零运行时烘焙、零网络流量**。教训：① bindInv 必乘，否则蒙皮高度量成骨跨 3.3 m；② 粗筛半径必须覆盖最大关节位移，否则前扑的腿/头被 2D reject 丢掉。探针 `probe-hit-capsules` 9/9。
- **P382（2026-12-07）命中盒改骨骼挂点**：owner 嫌位移滑动仍不准 → 表升 `HBC2`，每 tier 每帧存刚体 `Tf`/`TfInv`（12+12 f32 紧凑 3×4，275.9 KB）。`castSegment()` 用 `TfInv` 把射线拉进静态空间，原竖直胶囊解法不变；线框用 `Tf` 把静态顶点推出，**旋转也一致**。教训：紧凑 3×4 平移在索引 9/10/11，不是 4×4 的 12/13/14（写错 → NaN，探针 3 FAIL）。`probe-hit-capsules` 11/11、实机线框 PASS。
- **Phase 7 未完**：CPU submit ~13 ms 仍是 120fps 的绑定瓶颈，但 P281–P284 已经把
  账做清楚了：GPU 地板 9.8 ms（藏树后 101fps），所以瓶颈是主线程每帧 ~860 次批次
  提交，不是三角形。已落地：静态矩阵 `matrixAutoUpdate=false`、森林深度预通道默认
  关（`?prepass=1` 恢复，同页 A/B 68→73fps）、LOD 距离运行时化（面板「植被 LOD
  距离」）。**已被实测否决、别再试**：隐藏零实例近景组（2.9 ms 但全是 26 m 内 hero
  环，换来 pop-in）、合并 caster 层级联（4→1 仅 1.6 ms）。**唯一剩下的杠杆是
  atlas step 1**（把 `groupBase`+淡出距离从材质搬到顶点属性 → 材质 250→~20，实测
  材质态占主线程 18%），1–2 天且等用户点头，见 STATUS P284。
  TRAA 自定义 resolve（4.4 ms + Catmull-Rom 恢复高频）；reduced preset 接线；
  完整 battery + 最终两帧测试 + 自评 rubric；bm7 重摆。
- **已知未修（诊断完待修）**：bm2 黎明湖白色碎片 = 远处 shore foam 假浅水
  （vDepth = thick·max(|viewDir.y|,0.06) 通道，先带 ?lockexp=1 重跑
  ?waterdbg=5）；大湖远缘残余变暗（SSR miss fallback / planar-lake pass
  仍排队）；meadow blob rocks（StoneM 'cobble' 预设观感）；若重新拾起
  far-field dip 项，从 STATUS 该条目重新推导（当时的 gate 已验证无效并回退）。
- **Pending user confirm**（见 STATUS Next actions）：walk 手感、风感、
  雾密度、粒子可见度、水观感、阴影闪烁实机复查、云拖影实机确认。
- **P384（2026-12-07）命中盒跟骨骼动画不匹配 → HBC3 逐帧仿射**：P383 只存平移，倾斜帧盒仍竖直（覆盖只有 10~20 %），且区域筛选 ×2.4 让腿中心被另一条腿拉偏 0.39 m、`uOffset` 漏了客户端水平居中。改法：①顶点归属按**主骨**（`tierOfBone`，空骨自动出局）；②canonical 胶囊由点集自推——主轴用最小旋转 Q 转到 +Y，再在 Q 空间取 `y 1~99 %`、水平 `86 %`（头取颅骨上半集，`r=min(3D 92 %, 1.35×水平)`，男 0.20/女 0.11）；③每帧 `R=Kabsch`、`L=R·diag(k)`（k∈[0.55,1.5]）、`t` 对齐轴中点，头只平移；④`parseHitCaps()` 多读 canonical，服务端 `CANON_TIERS` 与线框共用，`combat.js` 数学不动。**顺带修真 bug**：垂直粗筛假设身高 2 m，攻击帧头心 2.51 m 时瞄头会被整只丢掉（`t.y<min(oy,py)-2.4`）——改成"射线全在最高尸体之上/脚下之下才丢"。蒙皮统一 4 influence。验收 `diag-hit-caps-fit` 覆盖 80 %/倾斜 1~11°、`probe-hit-capsules` 16/16（瞄盒中心 100 %、横偏 3.2r 0 %）、实机 `probe-hitbox-overlay` PASS、`probe-hitbox-closeup` 连拍 6 帧。**已知张力**：单胶囊表达不了弯肘弯膝，攻击帧靠 k 缩放近似；再进一步要每肢两段（格式扩 tier）。
- **P385（2026-12-07）命中盒＝每骨一节胶囊 + 修左右镜像**：照抄 UE PhysicsAsset / Valve hitbox —— 18 节胶囊（躯干链 6、双臂 3×2、双腿 3×2），`hitcaps.bin` 升 **HBC4**（207,976 B：每变体 18×(A,B,r) + 每 clip 每帧 6 f32），`combat.js` 只做「射线段 vs 胶囊轴段最近距离 ≤ r」，不再有 canonical/仿射/拟合旋转，弯肘弯膝天然对齐。半径＝该骨蒙皮顶点到轴段的 95% 分位；**手是掌→中指尖的段**（球会漏掉每根手指，指尖最远 13 cm 打不中）、脚尖端沿轴延到鞋头。头部球心取「头部骨最高点下 0.32 m」的顶点质心（男 0.21 / 女 0.15 m），别用中位数切分（会把兜帽衣领算进颅骨）。**同时修掉真 bug**：渲染器对齐用的是 **π 旋转** `(x,z)→(−x,−z)`（`enemyFleet` 着色器 `yaw+PI`），而 `combat.js`/`hitboxOverlay` 用的是 `(x,z)→(x,−z)` —— 行列式 −1 是**镜像**，它自己是自己的逆所以离线探针全绿，但被测胶囊左右对调，动作一大就「朝向不对」。世界←身体改成 `x'=−x·cos−z·sin, z'=−z·cos+x·sin`，离线探针 model→world 同步改 `(−x,y,−z)`。验收 `probe-hit-capsules` 16/16（瞄皮肤 93.7/97.9%、颅骨读 head 91.4/100%、覆盖 84.2/94.7%）、实机 overlay PASS。**教训：对称身体会让镜像 bug 在静态验收里隐身，探针必须走非对称帧且坐标系与渲染器同源。**



---

## 8. 与 terrafront 的同步约定

- `src/sky/dayNight.ts` 与 terrafront 同名文件 **byte-for-byte** 同步（月历/
  恒星时/太阳）。移植新天体逻辑前先读 terrafront 对应 P 编号的结论
  （P201–P205 = 月盘/晨昏线/rim；P254/P255 = 昼夜时序/夜间光照）。
- STATUS 与本说明书里的 "terrafront Pxxx" 指 terrafront 项目的补丁编号，
  细节在 `terrafront/AGENT.md` 与其记忆日志里。
- 玩法数值（武器/移动/弹药池）：以**本仓库** `src/shared/` + STATUS 记录为
  准，不要从 terrafront 直接拷运行时值——两边已经各自演化。
- 通用约定（两仓库一致）：回复结论先行、≤10 行；英文术语首现加中文；
  产物名带时间戳；不擅自截帧、不主动 A/B。

---

## 9. 最贵的坑 Top 10（细节必读 THREE-NOTES "Gotchas" + STATUS "Gotchas"）

1. **TSL `.assign()/.toVar()` 需要 Fn() 栈**；材质节点图里只能写纯表达式
   链（共享 helper 一律 pure expression builder，如 pcg2d）。
2. **TSL `cameraPosition` 是 per-pass 的**：shadow pass 里它是 cascade 相机。
   一切按相机距离 discard/塌缩的逻辑会静默删掉整个 cascade 的 caster ——
   距离走显式主相机 uniform（vegViewPos）。
3. **`shadow.normalBias` 单位是世界米、`bias` 是归一化深度**：两者必须按
   每个 cascade 自己的 texel 尺寸推导（`src/render/ShadowBias.ts`）；常数
   bias 在大 texel cascade 上会抹掉小物体的影子。
4. 阴影契约：vec3 colorNode 会静默丢弃全部 caster 片元；要 vec4 +
   `maskShadowNode`；instanced positionNode 还要显式 `castShadowPositionNode`。
5. 间接绘制栈（0.184 可用配方）：`Mesh`（不是 InstancedMesh）+
   `geometry.setIndirect(attr, byteOffset)` + 共享 IndirectStorageBufferAttribute
   + `frustumCulled=false`；自定义 instancing 必须在 positionNode 里旋转法线。
6. **更新顺序合同**：updateFns 按注册顺序跑；动相机者先注册且必须
   `updateMatrixWorld()`；屏幕空间消费者要么晚注册、要么学 PostStack 在
   render() 时同步。headless setPose 探针**复现不了**交互态的顺序 bug。
7. 自动曝光会吞掉一切亮度改动：调光照用 ablate A/B 差值看，别看绝对亮度；
   发光 debug 探针要 ≤2 或锁曝光，否则整个画面被压黑。
8. 顶点位移/实例化几何的 velocity MRT 是坏的——TRAA 速度已改为逐像素深度
   解析重投影；别把 VelocityNode 接回来。
9. 截图对比必须 `--framealign`（未对齐差 20–27%）；auto-exposure 会把真实
   0.04% 差异放大成 9.85% 整帧漂移；水在墙钟上永动，对比时排除或接受。
10. **微分调试 > 层二分**：系统"半好半坏"时问"哪些对象表现不同"（玩家 vs
    石头 vs 树），别问"哪个管线段坏了"——曾用几分钟定位 ablate 矩阵烧几
    小时没找到的 caster bug。

---

11. **P386 身高基准 = T-pose（bind bbox），分母不能是动画帧**：`uScale = target / bindHeight`，
    `bindHeight` 取合并 geometry 的 `boundingBox`（男 1.834 / 女 1.733）。P378 写的是
    `target / rawStanding`（idle 帧 1.403），于是「目标 2.274 m」画出来 T-pose 2.97 m。
    每只身高 = `enemyBodyScale(id)`（id 哈希 → 1.7–1.8 m ÷ 1.834），**同一函数给渲染、服务端
    胶囊、线框**；`bodyScale` 不进网络包，客户端按 id 自己算，所以三处不可能分叉。
    改身高窗口只动 `ENEMY_MAN_HEIGHT_MIN/MAX` 两个常数。静态 tier 回退分支（玩家/无胶囊体）
    也乘 `bodyScale`，否则盒子不跟着身体缩。探针 `probe-hit-capsules` 16/16、`probe-enemy-zones` 25/25。

12. **P387 多材质 body**：一个 GLB 可以有 n 个 skinned mesh、n 个材质、甚至 n 个 Skeleton。
    `mergeGeometries + meshes[0].material` 会把所有部件刷成第一张贴图（`zombie_woman_hard` 的
    头发会穿上皮肤）。现在 `Assets.parts[]` 按材质分组、每 part 一次 draw、**共享实例属性**。
    蒙皮必须走 `mesh.applyBoneTransform`（用该 mesh 自己的 Skeleton），手写矩阵套别人的骨骼索引
    会把肢体留在 T-pose。

13. **P387 idle 兜底 = scream 循环**：女尸 GLB 无 idle，`clips.set(idle, scream.clone())` —— 必须
    clone，`AnimationMixer` 按 clip **对象**缓存 action。冻结 walk 首帧的旧兜底会让它永远像迈步中。

14. **P388 速度 = 线上数字，不要客户端积分**：P387 的"包间位移 ÷ 包间时间"仍然会抖 ——
    近区行 30 Hz、位置 `toFixed(2)`（1 cm），客户端 ~29 fps 采样，一帧里有 1 包或 2 包，1.15 m/s
    的走路被读成 0.7 与 1.7 交替（实测 speed 轨迹 `0.24 → 3.43 → 0.24`）。现在**近区行 9 字段**
    `[id,x,y,z,yaw,hp,alive,kind,spd]`、**远区行 5 字段** `+spd`，读 `Math.hypot(e.vx,e.vz)`；
    客户端位置积分只作为老服务器的兼容分支（且必须"位移 >1 mm 才盖章 + 窗口 ≥0.2 s"）。

15. ~~**P388 步态 = 滞回带 + 相位继承**~~ **已废弃（P404 删、P405/P408 重写，见 §6.14b）**：
    旧 `ENEMY_RUN_ENTER_SPEED`/`ENEMY_RUN_EXIT_SPEED`/`nextRunGait`/`ENEMY_RUN_RATE` 全部不存在了，
    别照这段改代码。**仍然有效**的只有"换 clip 不重播 id 哈希种子、按 `u=t/len` 继承相位"
    （否则每次切换腿瞬移到随机相位）。现在的步态是**身体属性 + 实测步幅配速**：慢走/标准按
    `enemyIsQuick(id)`,冲刺按 `enemySprintSpeed(id)` per-clip 速度，判档只靠 wire 上的 `spd`
    过 `ENEMY_SPRINT_MIN`。改 clip 后必须重烘 `bake-hit-capsules.mjs`，否则胶囊按另一套帧画。

16. **P387 静态 tier 表 = bind 空间 + 表序优先**：回退表用 `tools/derive-hit-tiers.mjs` 从模型轮廓
    生成（按主导骨分组，不是高度分层）。`combat.js` 的静态分支是 **last match wins**（表注释的
    "ordered by PRIORITY"），不是最近命中 —— 蹲姿腿 AABB 前伸，取最近会把肚子判成腿。`ry` 写
    截面半径 `min(rx,rz)`，默认 `max` 会让宽盒端帽越界吞邻肢。表的 x 在**模型空间**，渲染器按
    π 旋转画，探针用例要取反。

17. **P388b 朝向要跟 wire yaw，且必须限速**（owner: "扎堆的时候，转身动作就会很鬼畜，转身幅度非常大
    并且快到闪烁"）：客户端原来在 `speed > 0.05` 时用**插值缝隙的方向** `atan2(-dx,-dz)` 当目标朝向。
    缝隙只有几毫米（1 cm 量化 + 30 Hz 包），贴身时它的方向全是噪声：实测贴身丧尸单帧转 **11° (p99) /
    139° (max)**，1.1% 帧超 10°，而同一时刻 wire yaw 纹丝不动（缝隙方向与真朝向差 p90 **53–114°**）。
    现在：**有 yaw 的行（全字段行）直接用 `m.yaw`**，`yawOk=false` 的远区行才退回缝隙方向（远区缝隙
    是整个 0.3 m 的行距，方向可信；缝隙为 0 时保持当前朝向，不能回落到陈旧的 `m.yaw`）。服务端
    `e.yaw = turnToward(e.yaw, bearing, ENEMY_TURN_RATE*dt)`，`ENEMY_TURN_RATE=3.6 rad/s`（206°/s）；
    客户端同一上限 ×1.6 追赶，另加**绝对单帧上限 0.16 rad** —— 只有时间项时，长帧（dt 0.1 s ×2×3.6
    = 0.72 rad）会来一次 41° 单帧追赶跳。`turnToward` 里 1e-3 rad 死区专门吃轴承噪声。

*维护约定：改完本文件任何一段，确认与 STATUS.md 一致；STATUS 冲突时改本文件。*

**P426 终态：播「倒下段」→ 整链交给物理（四条红线）**

1. **纯布娃娃永远不会倒下，别再指望它**。关掉所有驱动（`__tf.ragdolls.field.poseScale=0`）
   实测：死亡姿态出生存活 8 s 仍 `up 0.99 / top 1.18`；实机击杀则是 `0.72 m above /
   span 0.78` 的一堆。站姿布娃娃是**三脚架**（髋→脚近乎直柱 + 脚掌 1.2 摩擦）：
   力矩只能把它压蹲，翻不过去。**「瘫软」≠「倒下」。**
2. **别再往胶囊上加弹簧/伺服当发动机**。四种都试过并量化过（角弹簧、去 twist 的轴向
   弹簧、骨盆位置驱动、骨盆速度伺服），胸口 `err` 97-110° 挂 8 s，`up` 纹丝不动；
   位置驱动能把骨盆送到位（0.07 m）但朝向不动；kinematic 骨盆 + dynamic 四肢会**撕关节**
   （`jointGap 0.131`、脚 16 m/s → `freeze` 冻在半空）。要改就改**整链的刚体类型**。
3. **交接点必须是 clip 的最低帧**（`clipFloor` 数据驱动：逐烘焙帧 `top`+`span`）。
   P425 交接在「起身帧」→ 尸体自己撑起来；错的是区段不是机制。`clipFloor` 里
   `nf = round(sec*15)+1` 的 **+1 不能去掉**：末帧是 clip 9 的「站起来」（1.42 m）。
4. **交接前必须 `liftTarget()`**（整姿态抬到无胶囊入地）。kinematic 期间没人顶它，
   躺姿可以在斜坡下面半米；交接第一帧解穿透会把肢体甩出去 → 触发 blow-up →
   `freeze` 冻在半空。实机指纹：`1.29 m above ground` + `0.00 mm/帧`（数字完全不动）。

**旋钮只剩三个**：`RAGDOLL_DRIVE_ROOT_SPEED=1.5`、`RAGDOLL_DRIVE_ROOT_TURN=2.4`
（两者共同决定倒下时长 ≈0.7 s；2.2/3.5 → 0.4 s，读作「被按倒」）、
`RAGDOLL_DRIVE_DROP=0.9`。P425 的 `ANIM_MIN/ANIM_MAX/HANDOVER_TOP/POSE_LATCH_AGE/
DOWN_HEIGHT/KNOCK_*` 与 P426 中途的 `DRIVE_OMEGA/ZETA/MAX_ACC/POS*` 已全部删除。

**代价**：倒下段 0.7 s 内整链是 kinematic，**不参与碰撞**——并排两具会互相穿过，
`demo(4, 4.5)` 挤一起时偶有一具落到别人身上变侧靠（`RING=7` 不复现）。

**探针**：`probe-corpse-view.mjs`（单具、8 个时间点、画面+读数同一行，`POSE_SCALE=0`
给基线）、`probe-drive-trace.mjs`（20 帧时间序列：`err`/`spin`/`up`/`top`/`slp`/骨盆
`p0→t0`）、`probe-torque-kick.mjs`（`applyTorqueImpulse` 到底有没有用）、
`probe-clip-profile.mjs`（逐帧 `top`/`span`，`clipFloor` 的数据源）。
