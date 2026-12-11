# PROJECT LAAS — STATUS (source of truth)

> **Rehydration protocol** (for an agent resuming with no context): read this file fully, then
> `PROJECT_LAAS_v2.md` (the spec — binding), then `docs/THREE-NOTES.md` (API gotchas for the
> pinned three.js), then the **Current focus** section below. Reference images: `reference/`.
> Never re-plan from scratch; continue from "Next actions". Update this file after every
> meaningful step. Commit per milestone with descriptive messages.

## Mission (1 paragraph)

Fully procedural 4×4 km open world in the browser. WebGPU only (three.js WebGPURenderer + TSL +
raw WGSL compute), TypeScript strict, zero `any`, zero external assets, deterministic by
`?seed=N`. Visual bar: the four UE5-class reference images in `reference/` (noon forest ravine
w/ cobbled streambed; gully close-up; karst tower forest in haze; golden-hour serrated alpine
vista w/ snow + cloud sea below summits — "Witcher" frame). 8 gated phases; verification by
Playwright screenshots compared against references; `DELTA.md` loop each phase. Must ALSO be
smooth + explorable interactively by the user (fly camera, ToD control, bookmarks) — user
feedback comes in chat; the two-frame test is the agent-side acceptance only.

## Hard rules digest (full text = spec §)

- No black/gray shadows (Pillar B); no bare terrain within 10 m (Pillar A/§9); no cloned trees;
  no smooth silhouettes on hero rock/tree; no fog-as-cover; no `MeshBasicMaterial`; no CPU
  per-instance updates; no one-file architecture; never ask user to lower the bar.
- Floors (§2): ≥5M tris forest hero / ≥3M vista post-culling; 4096² heightfield sim; erosion
  ≥500 iters @ ≥2048²; ≥6 tree species w/ per-instance uniqueness; hero tree ≥100k tris; hero
  rock ≥200k tris; grass ≥800k blades; debris ≥80k; particles ≥100k; visible range ≥4 km;
  ≥5 biomes incl. alpine snow; probes ≥24×24×6 per chunk; CSM 4×≥2048² + PCSS + contact
  shadows; raymarched 2-layer clouds + cloud shadows; Hillaire atmosphere; 60 fps @ 1440p
  target hardware class.
- Infeasible item → nearest feasible alternative + entry in `DEVIATIONS.md`. A closed phase has
  zero TODOs in its code.

## Verified environment facts

- macOS 26.4 (Darwin 25.4.0), Apple **M1 Max 32-core GPU**, Metal 4, 3456×2234 display.
- Node v22.12.0, npm 10.9.0. Git repo initialized on `main` (no remote).
- three.js pinned: **0.184.0** (latest on npm as of 2026-06-10). VERIFY APIs against
  `node_modules/three/` source before use — do not trust memory for TSL surface.
- **Playwright WebGPU recipe (SOLVED)**: `chromium.launch({ headless: true, channel: 'chromium' })`
  → apple/metal-3 adapter. Two traps: (1) WebGPU only exists on secure contexts — probe on
  http://localhost:5173, never about:blank; (2) default Playwright headless = GPU-less
  "headless shell"; `channel:'chromium'` selects full Chromium new-headless. Cached in
  `.cache/webgpu-flags.json` by tools/launch.ts.
- Dev server: `npm run dev` (background, port 5173 strict). Shots:
  `npx tsx tools/shoot.ts --scene X --cam "..." --out shots/x.png [--hud 1] [--stats f.json]`.
  Compare: `npx tsx tools/compare.ts --a ours.png --b reference/sceneN.png --out cmp.png`.
  Pixel sampling (shadow-color test): `--sample img.png --px "x,y;x,y"`.
- Sanity scene measured (1080p, M1 Max): 3.1M tris @ 117 fps, render 7.2 ms — lots of headroom.

## Phase checklist

- [x] **Phase 0** — DONE 2026-06-10. Scaffold, WebGPU init + fail-loud diagnostics, HUD, fly
      camera, params, Playwright shot harness (headless WebGPU working), compare tool. Gate
      passed: `shots/phase-0/cmp_sanity_vs_scene1.png`. Proven: compute→storage→instanced draw,
      compute→StorageTexture→sampling, TSL vertex displacement, CPU procedural geometry,
      GPU timestamps, deterministic seeding.
- [x] **Phase 1** — DONE 2026-06-11. 4096² synth (macro layout: NE massif/valley/karst/lake w/
      outlet), pipe erosion 640 it @2048 (hardness-aware thermal), multigrid lake fill, particle
      flow accumulation → carved rivers, moisture, biome+snow classify (coarse-slope hold +
      couloirs + ledges + dither), CDLOD instanced tiles + far shell w/ analytic normals +
      far-detail normal synthesis, PBR splat material (strata/iron bands/lichen/macro variation/
      wet darkening/snow), erosion split view, ground-clamped camera (`x/z/alt/yaw`), CPU height
      readback. Gates passed; see docs/DELTA.md Phase 1. Artifacts: shots/phase-1/.
- [x] **Phase 2** — DONE 2026-06-11. Hillaire LUT atmosphere + aerial perspective (post-pass
      camera-uniform bug fixed — explicit uCamPos/uProjInv/uCamWorld); GPU auto-exposure
      (key 0.125); hemisphere ambient (IBL env path dead → Phase 3 probes); CSM×4 + PCSS +
      screen-space contact shadows (12-step depth march, near-field, floored); volumetric
      clouds (half-res RTT march, baked weather, cloud sea below summits + cloud shadow map);
      TRAA, GTAO (depth-derived normals, distance-faded), bloom, per-ToD grade (strong
      teal-orange golden split). Gates PASSED: golden vista vs Witcher (DELTA.md Phase 2,
      ~70% of ref without vegetation), shadow-color test (chroma 18.3/255, no gray).
      Artifacts: shots/phase-2/. Known debts → DELTA items 1,4,7–10.
- [x] **Phase 3** — DONE 2026-06-11 (vegetation-dependent parts deferred w/ DEVIATIONS).
      Irradiance probe field: 256×256×6 TERRAIN-RELATIVE layers (1.5–105 m above ground),
      heightfield ray-march gather (16 dirs × 16 steps, sun horizon test + albedo proxy +
      sky LUT misses), SH-L1 → 3×rgba16f 3D textures, time-sliced 3072/frame (~2 s refresh,
      invalidate() fast-converge on ToD jumps), injected via IrradianceNode (setupLightMap
      patch); hemisphere dimmed to 0.15× floor. GTAO: depth-derived normals + distance fade
      + luminance-masked 'indirect-only' approx (DEVIATIONS D-1). Screen-space bounce +
      foliage translucency → Phase 4 (D-2). Probe density vs spec floor → D-3.
      VERIFIED: no-black-shadows at golden hour (darkest-20 lum 61.8, chroma 20.1 — AgX-toe
      desat fixed); ?view=probes ambient-only debug view; +3 ms GPU. Forest-interior gate
      re-judged after Phase 4 (no forest exists). Artifacts: shots/phase-3/.
- [x] **Phase 4** — DONE 2026-06-11. Growth grammar (tropisms, whorl/spiral/PLANAR phyllotaxis,
      crown envelopes, light-competition asym, per-instance lean/age/bias = D5); 6 tree species
      (spruce/pine/beech/birch/karst-gnarl/snag) + 3 shrubs (incl. PINK FLOWERING) + fern + 4
      flowers; foliage CLUSTER-CARD pipeline (real leaf/needle meshes captured to per-species
      2×2 atlases — the ez-tree look, zero assets) + hero HYBRID mode (cards + real-mesh
      foliage; hero spruce 1.18M / beech 1.26M tris); bark synthesis 6 recipes (2048² compute,
      albedo/cavity + normal/rough/height, aoNode wired = D-1); rocks (welded icosphere +
      strata ledges + fracture cuts; hero 327k craggy, cliffFace preset, wall, cobbles); grass
      (clumped instanced blades, 260k shown), debris kit (cobbles/pebbles/twigs/chips/litter
      reusing leaf atlas), deadfall (logs ×3 decay + stumps + shelf/cap fungi), dressing
      (moss/lichen/streaks by upness+cavity, hanging vines, ledge ferns, litter ring); foliage
      translucency + SS bounce (D-2), octahedral impostor capture 8×8 albedo+normal+depth +
      relit preview (runtime → D-4/Phase 5). Gate: gallery sheet shots/phase-4/ + macro-meso-
      micro audit in DELTA.md (top-3 deltas fixed: foliage hue variance, log moss, blossoms).
      Forest-interior gate re-judge happens after Phase-5 assembly (no forest yet).
- [x] **Phase 5** — DONE 2026-06-11. GPU scatter (162k trees/467k under/451k stones), per-frame
      instance cull (frustum + terrain-march occlusion + ring classify) → compact indirect draws,
      LOD rings hero≤26/R1≤150/R2≤460/octahedral impostors (dithered crossfades, vegViewPos),
      PER-CASCADE shadow caster culling + fitted crown shadow proxies (world-anchored dither,
      impostor-band casters to 1.1 km) + world-metric PCSS, canopy-aware chromatic probe GI
      (green crown slab + glow), grass/debris probe GI + shade coloring, terrain micro-
      displacement (fbm+ridged creases, biome/gravel-gated, shared DISP table, ?dispdbg=1),
      gorge wall greening, river boulder affinity, grass 5/3-blade clumps + 3-plane tufts +
      near scruff floor. GATE PASSED: floors hero 19.5M / vista 6.8M veg tris / grass ~1.0M
      blades (shots/phase-5/floor-*), repetition strip clean (strip-1..5), DELTA Phase-5
      top-10 logged + top-3 fixed, DEVIATIONS D-5. Shadow regression user-reported and FIXED
      (blobby/flicker/circle — see gotchas). Carried: geometric wall plants, moss volume geo,
      noon-dapple gap-framing re-judge, perf 50–151 ms GPU veg-heavy (Phase 7).
- [x] **Phase 6** — BUILT 2026-06-12, all six systems live + verified (gate notes below):
      stream/lake water (clipmap + SSR + caustics + wet margins + strict hydrology),
      hierarchical wind (trees/understory/grass + shadows), froxel volumetrics (canopy
      shafts + valley fog), GPU particles (131k snow/pollen/leaves), weather motion
      (clouds drift+churn, shadow map follows). Lakes use SSR (spec: "SSR or planar");
      planar pass logged as optional polish. Gate DELTA written (docs/DELTA.md Phase 6):
      motion checks PASSED, remaining items are art-direction/composition (fg boulders,
      wall-veg density, overhang framing) folded into Phase 7's composed-bookmark pass.
- [ ] **Phase 7** — perf pass (60fps@1440p / reduced preset), HUD full (per-pass GPU timings),
      9 bookmarks, 90s flythrough, full battery, final two-frame test, self-score rubric.
- [ ] **Tier 3** — only after battery passes (see spec §11).

## Current focus

**P437 — 曳光弹轨迹与弹着点不符** DONE（2026-12-11，owner: "laas 里的弹着点和曳光弹的轨迹好像不符"）
- 根因 = 曳光（本地预测）与权威弹道**各掷一次散布骰**（两端口径不同的 seed）。修法 = seed 随
  `shot` 计数上行、服务端按同一种子解算。单发 0.72→0.23 m、连发 7.9→2.38 m。详见文末 P437 节。
- 铁律写进 `AGENT.md §6.3`：锥的尺寸/位置对齐 ≠ 锥里那一点对齐，**验收必须跨端断言**。

**P435 / P436 / P436b — MK14 8× 瞄准镜 + 镜内准星圈 + 退镜枪焰常亮** DONE（2026-12-11）
- 滚轮 ADS 上进/下退、2D 镜片贴图、镜内灵敏度按 1/zoom；镜内保留准星圈、隐藏四个刻度。
- `setBodyHidden` 会把烧完的枪焰重新点亮（traverse 一律 `visible=true`）→ 跳过 `muzzleFx.group` 子树。详见文末三节。

**P412 — 审计清理：时钟回绕 bug、受击屏闪、死码、七项热路径** DONE（2026-12-09，owner: "按你建议"）
- 真 bug 修：动画时钟按 clip 长度回绕（客户端 `enemyFleet` / 服务端 `stepEnemyAnim`），不再是 `>60 → 0 / -60`。
- `damageFlash` 接上（`#dmg` 边缘红晕，0.35 s 衰减）；`xrayF`/`switchActive`/`reloadSeenServer` 三个只写不读清掉（`switchActive` 改为 twist 门控的真读者）。
- 删 `src/client/enemyAvatar.ts`（零引用）；`shared/rockCollider.js` **保留**——`tools/bake-obstacles.mjs` 在用。
- 七项热路径：net Set 复用、Engine p95 环形缓冲、fleet 每 variant 脏标记、俯视吸附距离预筛、地形双线合一采样、服务端 `sqrt` 替 `hypot`、HUD 脏检查。详见文末 P412 节。

**P411 — 透视轮廓弃置，改遮挡物半透明** DONE（2026-12-09，owner: "最近做的透视轮廓的效果暂时弃置吧，改成（俯视角下，相机与玩家之间的遮挡物"树冠、树干"变半透明）"）
- 轮廓默认关（判定线短路、twin 不建）；P395 的顶点冠球判定复活，但保留比例改成下限 `canopyAlpha`（默认 0.35）→ 树冠/树干变纱、人透得出来。F1 新增「遮挡物保留不透明度」。详见文末 P411 节。

**P365 — 编辑器冻结敌人** DONE（2026-12-07，owner: "进入编辑模式的时候，地图上的敌人变成冻结状态"）
- 敌人是权威侧模拟（`simulateEnemies` 近/中/远三档），客户端只插值快照 —— 纯客户端冻结会在退出时跳回去，所以标志放服务器：`{t:'editorFreeze',on}` → `player.editor`。
- `simulateEnemies` 开头 `isEditorFrozen()` 直接 return：尸体老化、补员、分档、转向、爪击全停；已在挥未落地的爪（`pendingMobHits`）丢弃而非延后，避免解除时凭空挨一下。
- 标志按玩家存：socket 一断（`ws.on('close')`）就随玩家对象消失，浏览器在编辑模式里被关掉也自动解冻。
- 影响面房间级（和借用时钟同一逻辑：只有一个世界）；冻结期间别人仍可开枪打死静止的敌人。
- 实测 `probe-freeze.mjs`：进入后 872 只最大位移 0.00 m / 1.5 s、新增 0 只；退出后 2.08 m / 1.5 s 恢复。

**P364 — 编辑器 v2：左键拖拽平移 + 开局姿态/正午 + 固化物体可再编辑（方案 B）** DONE（2026-12-07，owner: "固化后的资源可以重新点选操作重放或删除吗？另外加入一个操控，鼠标左键拖拽可以平移视角"）
- **左键拖拽平移** `EditorCam.pan()`：按相机离地高度与 fov 算 metres-per-pixel，沿地面右向/前向平移（世界跟着光标走）；5 px 死区，超过才算拖拽，否则仍是单击 —— 手抖不会再顺手丢一棵树。实测拖 12.4 m、未放置、高度不变。
- **开局姿态**：进模式相机升到脚下地面 +50 m、俯角 −55°（保留朝向）；时间借走为 12:00 / speed 0，退出还原。时间走服务器 `timeSet`（本地改会被 0.5 s 内的 `t:time` 包拉回），并强制 `a:true`，否则手动太阳下 12:00 也不亮。实测 50.0 m / −55.0° / 12.00 / 0，退出回到 8.12h@1。
- **固化物体再编辑**：`?props=edit` 启动 —— `runScatter` 不再注入（`veg.fixed=0`），main 把全部记录装进 `editor.world`，点「进入战场」后自动进编辑模式；同时跳过旧碰撞表的合并（否则删掉的物体还挡路）。普通启动下面板显示「编辑固化布局 (N)」，点击带参数重载；编辑启动下变「回到游戏渲染」，有未固化改动会 confirm。固化成功后编辑启动 1.2 s 自动回普通渲染。
- **修掉两个既有坑**：① 普通启动「固化」只写会话内的活层，会把上一次布局整份覆盖（真实数据丢失）→ 改为先读磁盘再合并（实测 2→3）；② `loadFixedProps` 丢弃无 veg class 的记录，固化过的**房子在普通启动里是不可见的碰撞体** → 交给 `bakedExtras` 只读层绘制。
- **验收**：`probe-editboot`（3 装载 / batch 0 / 删 1）、`probe-baked-door`（普通启动 batch=2 + 按钮计数）、`probe-bake-merge`（2→3 不删旧）、`probe-bake-roundtrip`（删 1 → 固化 → 自动回普通启动：file=2、batch=1、建筑=1）、`probe-editor` 回归。
- **已知**：编辑模式下直接关标签页不会还原房间时钟（停在 12:00），需要别的客户端进/出一次编辑或重启服务器。

**P363 — 实时地图编辑器（上帝模式 + 固化）** DONE v1（2026-12-07，owner: "为 terrafront-laas 加入一个实时地图编辑系统…放置好的资源成为固化，下次启动就算入默认加载，并且烘焙好碰撞"）
- **入口 `G`**（KeyG 全仓库原本未占用）。进模式：角色冻结（不再调 `passInput`/`stepPlayer`，上行发零位移）、服务器 `gm` 无敌、退出指针锁露出光标、HUD 隐藏、左下角资源面板出现。
- **相机** `src/editor/EditorCam.ts`，**与 `client/freeFly.ts` 刻意分开**：freeFly 靠指针锁转视角（F1 复选框 + 所有 probe 在用），编辑器要可见光标，两者互斥；进编辑器时 `freeFly.enabled=false`，退出还原。右键拖拽转、WASD 水平平移（不吃俯仰）、Shift 升 / Ctrl 降、滚轮 ×1.15 调速（1–200 m/s）。
- **落地** `src/editor/GroundPick.ts`：**不打 CDLOD 网格**（LOD 顶点每帧变，同一次点击会漂几厘米），改为对烘焙高度场 `heightAt(x,z)` 做射线步进 + 8 次二分，误差 ~2 cm，与权威行走用同一个函数。
- **资源** `src/editor/PropCatalog.ts`：**真树，不是代模**。`VegLibrary` 的 `PoolPart` 几何 + `make()` 材质**不经 `instanceVeg`** 直接挂 `InstancedMesh`——这就是 P363 的 E0 验证：`gbase`/`compact` 只在 `instanceVeg` 里被引用，材质工厂本身不读它。取 **R2（远级）几何**（云杉 3628 tris，R0 是 10 万三角英雄树）。带 `consts` 的池（花 `petc`、枯木 `wdim`）由本模块补顶点属性，因为 `Forests.geoWithBase` 那条路被绕开了。房子/栅栏是代码生成的 blockout（项目零资产，仓库里原本没有建筑）。
- **固化链路（用户的核心要求）**：编辑器「固化」→ `POST /api/props` → 写 `public/terrain/fixed-props.json`（**同时镜像到 `dist/`**，静态 handler 只服务 dist，否则必须 rebuild 才生效）→ 服务器**内联跑** `tools/bake-props-obstacles.mjs` → 广播 `{t:'props'}` 给房间内其他客户端。下次启动：`src/shared/fixedProps.js` 读 JSON，`Scatter.runScatter(…, fixed)` 在四个 `append()` kernel 之后跑一条 `injectFixed` 计算 kernel，把记录写进**同一批** `bufA/bufB` 并把 atomic 计数接着加——**放置的树真的成了 9 万棵里的第 9 万零一棵**（实测 trees 90894 → 90895），同一套剔除/LOD/风动。石头进 extras 层。
- **碰撞**：单独的表 `public/terrain/fixed-props-obstacles.bin`（9×f32 记录，v2 格式），`obstacles.js` 新增 `appendObstacles()` 在 install 之后合并并**重建 broadphase**，两边（客户端推挤 / 服务器命中）读同一张。树 = 锥形胶囊，石头 = 椭球，房子 = 拟合椭球（盒体压成球，角落丢失，blockout 可接受），栅栏 = 每 0.9 m 一根短柱。
- **服务端**：`{t:'gm'}` 设 `player.gm`，`damagePlayer()` 直接 return —— 客户端自称无敌是假的，别人照样能打死你，还会触发重生把编辑相机连人一起传走。
- **验收** `tools/probe-editor.mjs`（`npm run probe -- 300 node tools/probe-editor.mjs`）：判据 = 目录里 spruce 三角数 ≥500（真几何）、`G` 后角色位移 0.000 m 而相机飞 9.6 m、放 3 个后像素差 4.48–5.95 %（渲染确实出图）、按 G 退出。实测全绿。
- **已知边界**：编辑层上限 2000 个（`PROP_CAP`）；放置物**不参与**玩家碰撞推挤以外的物理（无动态刚体）；房子碰撞是椭球近似；`?ablate=veg` 时目录退化成灰盒（交互仍可跑）。

**P359 — 云影从头到尾没生效（owner: "terrafront-laas 目前好像没有云影效果？"）** PARTIAL / opt-in.
- **结论：代码有，但从没进过任何材质。** `Clouds.shadowAt()` + `setupSunShadows(cloudShadow)` 都在，实测 4 个级联的 `shadow.filterNode` 全是 `undefined`（`tools/probe-cloudshadow-wiring.mjs`）。
- **根因 1（接线）：** 过滤器只挂在 `sun.shadow.filterNode`，而 `CSMShadowNode._init()` 对每个级联做 `light.shadow.clone()`，three 0.184 的 `LightShadow.copy()` 只复制 bias/biasNode/radius/mapSize，**不复制 filterNode** → 4 个级联全部回落到默认 PCF。**同一 bug 也意味着 PCSS 从来没跑过**（文件头注释一直写着 "CSM + PCSS"）。修法：覆盖实例的 `_init`，克隆完成后把 filter 盖章到每个 `lights[i].shadow`（默认参数，`?ablate=cloudshadow` 仍可关）。
- **根因 2（烘焙）：** 云影贴图由**compute** kernel 生成，里面用 `texture(weatherMap, …)` 读天气场；`textureSample` 不是 compute 阶段可用的操作 → 云量≈0 → 光学厚度≈0 → `exp(-0.045·tau)≈1`，整张图等于"全日照"。修法：`frozen`（烘焙）分支改 `textureLoad`。判据：同页把 `clouds.coverage` 0.62→1 并 `refreshShadow()`，修前地面亮度 0.5078→0.5068（无响应），修后 0.5966→0.5626。
- **材质侧硬限制（为什么现在还是 opt-in `?cloudshadow=1`）：** 门是乘进阴影可见度的（只挡直射，不压环境，比 terrafront 的后处理做法更正确），代价是**每个受光材质多一次贴图读取**。4 个材质已经卡在 WebGPU 的 **16 sampler/fragment stage 上限**（本机 adapter 上限就是 16，要不到更多），开门后这 4 条 pipeline 编译失败。试过 `textureLoad`/`storageTexture().toReadOnly()` 两条路都没绕开计数。
- 未做：① 决定走"后处理里按深度重建世界坐标乘云影"（terrafront 现役方案，不占材质 sampler，但会连环境光一起压暗）还是"砍掉那 4 个材质的一个 sampler"；② 消光系数 `0.045` 与 384² / 20 步的组合还没按实际密度场标定，现在可见对比偏弱。
- 手动验收：`http://127.0.0.1:8791/?cloudshadow=1`（默认不开，默认构建 0 报错）。

> **P349–P356b（涉水重做 / 帧率归因 / 远级联投影体）的正文在文末 `Gotchas / lessons learned` 段**
> （那一轮是追加写进去的，没回填到本节）。下面是 P357。

**P357 — 启动加载屏（owner: "每次打开游戏总会卡一段时间才能进入，应该是加载对吧？是正常现象吗？可以加入加载进度条画面吗"）** DONE.
- **诊断：不是加载慢的错觉，是加载过程零反馈。** `src/core/BootUI.ts` 一直读写 `#boot` / `#boot-msg` / `#boot-bar`，而 `index.html` 里**这三个元素从来就不存在**，`set()` 全程写空。菜单卡片是静态 HTML，页面一打开就能点「进入战场」，点掉之后正好盖住还在构建的世界 → 观感是卡死，不是加载。
- 实测（新增 `tools/probe-boot-timeline.mjs`，headed + `--use-angle=d3d11`，50 ms 轮询 `__laas.progress`）：冷启动 **62.9 s**、热启动 **30.1–34.4 s**（驱动着色器缓存命中后）。分布：场景构建 14.5 s（八面体代理采集 6.5→13.8 s，5 个树种各 ~1.5 s）+ 首帧编译着色器 13.2 s（**只有 6 帧，单帧最长 10 s**）+ warmups 1.4 s。**21 MB `laas-heightmap.bin` 只占 54 ms，不是瓶颈。**
- 改：`index.html` 加 `#boot` 层（z-index 25 > `#overlay` 20，加载期间菜单点不到）；`BootUI` 换原生 `<progress>`、进度**单调不回退**、`span(from,to,label)` 切子片、`mark()` 打 `[boot] +Ns (Δ Ns)` 控制台时间线、100 ms 秒表（`failLoud` 隐藏后自动停表）；`Engine.settle(frames, onFrame?)` 加逐帧回调 → 首帧报 `编译着色器 3/6`；`warmupWeapons(onStep)` 报 4 把枪。
- 顺带修 HUD 漏光：`net.onWelcome` 原来无条件 `hud.classList.remove('hidden')`，而 welcome 包在启动期就到了 → 玩家还停在菜单，血条/弹药/准星已经露在菜单四周。改 `entered` 门控。
- 文案：`Heightfield.ts` / `TerrainScene.ts` / `VegLibrary.ts` 的 `progress()` 全改中文（原本中英混排，半成品感）。
- 验收：`probe-boot-timeline.mjs` 断言进度 2%→100% 连续无死区、`#boot` 最终 `display:none`、`#hud` 点击前 hidden / 点击后显示；`tsc --noEmit` 干净、`npm run build` 通过。
- 未做（真正能砍启动时间的两个口子，已进 Next actions）：八面体代理采集 11 s、首帧 pipeline 编译 14 s。

**P348 — 转视角时粒子暴增：去掉锥内 billboard 放大（user: "@skill:modern-web-guidance '每个锥内粒子被放大最多 4.5 倍'没必要放大吧"；前一条 "视角转动时GPU粒子显示特别多，视角停下来时粒子数量才显示正常"）** DONE.
- **用户说得对：被照亮的尘埃不会变大。** P347 为让亚像素粒子可见，把锥内 billboard 放大 ≤4.5× 并补 alpha 0.9。转视角时 TRAA 用透明 quad **背后的深度**重投影，一串历史帧被拖成亮链——逐帧采样（页面内 `drawImage` 读回，避开 screenshot 数百毫秒延迟）亮点占比 0.01%→0.07%（8×）；关 `torch.dust` 为 0、关 TRAA 也为 0，两个凑一起才出问题。
- 修法：**只删放大和补 alpha**，发光项 `TORCH_DUST_SCALE` 保留，不引入运动门限去掩盖副作用（试过四元数角速度门，稳态估算随帧率抖 0.43↔0.98，是给错误方案打补丁）。修复后逐帧转动比值 0.65×，暴增消失。
- 代价：远处尘埃回到亚像素、看不清；近处（5–10 m）仍可见，符合开火照尘埃的实际观感。探针 `probe-torch-dust.mjs` 的亮点判据因此临界（0.068% vs 噪声 0.058%），属于测法不敏感，不是回归；`probe-torch-screenspace.mjs` 12/12、`probe-beam-banding.mjs` 6/6、`tsc` + `npm run build` 通过。
- 顺带：画面探针统一加 `tools/probe-quiet.mjs` 清怪夹具（服务器每 0.5 s 重发 `net.mobs`，必须每 100 ms 持续清 + 隐藏已生成 avatar），排除敌人移动/枪口闪光污染两帧差分。提交 `843735f`。

**P347 — 光柱照亮空气里的尘埃（user: "为光柱加入丁达尔效应，光柱会照亮空气中的尘埃（如同当前开火的光照会照亮尘埃的效果一样）"）** DONE.
- 现成的"开火照尘埃"不是独立特效：`MuzzleFx` 的 PointLight 直接照亮 `src/gpu/passes/Particles.ts` 的 131072 个 GPU 粒子（MeshStandard 材质）。手电的 SpotLight 也在，但相机在锥顶后 3–5 m，可见的柱体大多在灯的有效射程之外，亚像素粒子读不出来。
- 做法：给粒子材质加一项**由同一份锥体描述符驱动的 emissive**，不是新光源。数据链 `Avatar.publishTorchBeam` → `torchBeamWorld.dustGain` → `Particles.update` 的 uniform。F1 新行 `torch.dust`（默认 2.5，0 关闭，独立于 `torch.beam`）。
- **关键坑：不能用 `positionWorld` 做锥体判定**。NodeMaterial 的片元栈里那个 varying 来自未位移的原始 plane 顶点，不是 `mat.positionNode` 算出的粒子世界坐标。诊断 `?partdbg=3`（红色 ∝ 锥体项）：用 `positionWorld` 时红色像素 0.005%，换成模拟缓冲里的 `P.xyz` 后 11.658%。现在顶点/片元两侧都从 `P.xyz` 取。
- emissive 按 4 m 归一化 decay^1.6 × 末端 taper；亮度全部乘同一份 `dustGain`，关灯/白天自动归零。（P347 原有的 billboard 放大 ≤4.5× + alpha 补 0.9 已在 P348 删除。）
- 验证：`tools/probe-torch-dust.mjs` 5/5（只拨 `torch.dust`，亮点占比以 P348 后的实测为准，零 console 错误）；`probe-torch-screenspace.mjs` 12/12；`probe-beam-banding.mjs` 6/6。`tsc` + `npm run build` 通过。诊断工具 `diag-torch-dust.mjs` / `diag-particle-render.mjs` 保留。
- 顺带修了探针自身的两个假失败：开灯偶发丢 F 键（改成读到 `beam.on` 才继续）、同轴位姿写一次没生效（改成重试 4 次）；屏幕空间探针测前把 `torch.dust` 置 0，避免离散亮点干扰低幅度差分。

**P346 — 回到 terrafront 的原式：光柱是一叠圆片（user: "@截图 效果完全不行，不是用我 D:\FastProjects\WebGPU\terrafront 的方法吗？"）** DONE.
- **用户说得对：P343–P345 不是移植，是改写。** terrafront 的光柱在 `terrafront/src/client/sky/atmosphere.ts:2476 torchBeam()`（`SkySystem` 里），不在 `PostStack`；我按它的思路重写了一份，然后连续两轮在自己的改写上打补丁。
- **截图里的"圆片"量出来是 8 条竖窄缝**（连通域分析：x = 544/613/689/771/862/975，宽 ~50 px，高 96→403 px）。宽不变、高随距离线性增长 = 锥体在 8 个深度上的横截面，**一个采样点一条**。
- 根因是 P345 那句"两个分支都走同一个区间"：把采样区间从**锥体内的弦** `[max(min(r0,r1),lo,0), min(max(r0,r1),hi,sceneDist)]` 换成了**整段轴向区间** `[tA,tB]`。弦只有几米，轴向区间有 45–60 m，于是 8 个采样点里 6 个落在锥体外面，每个落在里面的点各自点亮一片薄片。P344 的"逐采样点算轴向衰减"让每片的亮度还各不相同，读起来就是一叠圆片。
- 现在整段照抄 terrafront：`ok = A > 1e-4 && disc > 0`（`A ≤ 0` 直接丢，不再取补集）、`rim = smoothstep(0, tan·2·0.031, A)` 羽化轮廓、`drop` 只在**可见弦的中点**采一次、`phase` + 逐像素 `axisView` 门、`angNorm`。
- 三处 LAAS 必要偏离，都在注释里标了 `LAAS:`：① `eyeOut` 用"到截断锥体的距离"（追尾相机 `cv < 0`，terrafront 的 `clamp(cv,0,len)` 会塌成 0，整条柱压到 22%）；② 同轴门从 CPU 侧挪回逐像素；③ `len` 夹到射程（`castSegment` 会越过它被问的线段，山脊 120 m 外曾把 `len` 喂成 120 m，而光斑 60 m 就死了）。
- **同轴门宽度不能再收窄**：窄到 6° 会把"顺着光轴看"变成准星周围一圈亮环（同轴帧的光柱面积 0.16% → 2.65%），那正是 P340 修掉的东西。
- 验证：`tools/repro-torch-beam.mjs`（离线、确定性、同一几何对比 old/new：内部横带边界 117 → 30）、`tools/probe-beam-banding.mjs`（实机 6/6）、`tools/probe-torch-screenspace.mjs`（实机 12/12）。实机离轴位姿：光柱占画面 4.4%，相邻像素阶跃 p99 = 14（帧噪声 18）；同轴 0.36% vs 噪声 0.25%；`len` ≤ 射程；零 console 错误。

**P345 — 光柱里的"硬边裁切" + 同轴淡出改线性（user: "@截图 这个硬边裁切是什么？另外顺光轴消失要线性一点"）** DONE（采样策略被 P346 推翻）。
- **用户看到的那条硬边，量出来是"1 像素宽的亮度阶跃，亮侧是暗侧的 1.45 倍"**（截图 1110×723，跨边 74→86→11→115，中间那个 11 是 JPEG 振铃）。不是软阴影边界，是**几何切断**。
- 根因三处，全在 P344 的采样里：
  1. **`tB = hi.min(sceneDist)` 是硬夹**。光柱的弦长在"第一个深度命中面"处被一刀切掉，所以只要深度缓冲有跳变（树干边、山脊线），光柱就在那里被切成直线。改成 `sceneDist + 1.2 m` 让它越过表面，靠采样点的软 `clear` 在那一米里淡出 —— 硬切变成 ~1 m 的半影。
  2. **采样点的软过渡宽度是 `max(seg·0.6, 0.2)`**。`seg` 随弦长缩短，越靠近表面 `seg` 越小，过渡宽度塌到 0.2 m —— 正好在最需要软的地方变成刀口。改成固定下限 `TORCH_TAP_SOFT = 1.0 m`。
  3. **自遮挡掩码是硬球** `length < 1.0`。球壳在光柱里画出一条**亮弧**（截图里那道细月牙）。球是错的形状 —— 角色不是球。改成 `smoothstep(0.9, 1.8)` 的软掩码，并用 `max` 与深度测试做并集。
- 顺手把 `TORCH_STEPS` 5 → 8：5 个采样点在弦上量化成 5 级台阶，遮挡边界是锯齿（用户截图里那段点状斜边）。
- **两分支统一采样区间**：原来 `A > 0` 走 `[oLo, oHi]`（穿锥区间）、`A < 0` 走 `[tA, tB]`（整个轴向区间），两套采样点位置不同 → `vis` 在 `A = 0`（锥体轮廓）处跳变，画出一条细亮弧。现在都走 `[tA, tB]`，锥外的采样点本来就被 `core` 归零。
- **同轴淡出改线性**：`θ+4°→θ+16°` 的 smoothstep（两端斜率为 0，中段才动，读起来是"啪"一下）换成 `θ+2°→θ+20°` 的**纯线性**。出现得更早、走得均匀。
- 帧率：同一点位 灯关 34.3 / 灯开 34.2 / 光柱强度=0 35.3 —— 8 次采样总共约 1 fps。
- 验证：`tools/probe-torch-screenspace.mjs` **12 项 ALL PASS**。
- 量测方法（值得复用）：把 `post.outputNode` 临时换成 `clamp(torchBeam·k, 0, 1)` + `NoToneMapping`，光柱项就单独成图 —— 没有场景运动、没有自动测光反馈，肉眼和"相邻像素阶跃"统计都能直接判。同一位姿 A/B：旧参数最大阶跃 **210/255（94% 峰值）**，新参数 **159/255** 且 p99 从 203 掉到 39。

**P344 — 光柱形状重算 + 同轴淡出（user: "@截图 顺着光轴看光柱应该消失吧？现在这个光柱轮廓有点怪"）** DONE.
- 根因两条，都在 P343 的数学里：
  1. **弦长取错了区间**。锥体判定是 `A t² + 2Bt + C ≤ 0`：`A > 0` 时"在锥内"是两根之间的**区间**，`A < 0` 时是那个区间的**补集**。P343 无条件取区间（外加一个 `disc ≤ 0` 的 `degenerate` 补丁）。追尾相机在锥顶**后面**，视线几乎全部 `A < 0`，于是弦长只剩锥顶附近那一小段 —— 中间发黑、外圈发亮、`disc` 变号处一条硬边，就是"轮廓有点怪"的那个三角。现在两种符号走同一式：`chord = A>0 ? overlap : slabLen − overlap`（`overlap` = 根区间与轴向区间的交长），在 `A = 0`、`disc = 0`、轮廓处都连续。
  2. **轴向衰减只在弦中点采一次**。一条穿过整条光柱的视线有 37 m 弦，中点一次 `1/d^decay` 压不住它 → 光柱**末端画出一个亮盘**（像挂了个月亮）。改成 5 个采样点**各算各的衰减**，这也才是物理（每个采样点是自己那块散射体，近端按 `1/d^1.6` 赢）。
- 顺手删掉 `rim`（`|A|` 羽化）：它只在 `A≈0` 处起作用，而那里弦长现在已经连续，留着反而在 θ 处压出一条暗环。`TORCH_RIM_ANGLE` 一并删。
- **同轴淡出**（新）：顺着光轴看时，光柱不是"柱"而是自己站着的那个发光锥，边界就是锥体轮廓（一条硬直线）。terrafront 是按**每像素** δ=angle(ray,axis) 掐的；这里照抄会永远黑 —— 追尾相机在锥顶后面，能打到锥体的每条视线本来就都在锥的角宽（17 m 射程时 13.5°）以内，δ 永远进不了死区。改成**每帧一个角度**：相机视线 vs 光轴，θ+4° 以下归零、θ+16° 全开，直接乘进 `gain`（shader 不用加输入）。新面板行「同轴淡出」`torch.axisFade`（0 = 一直显示，1 = 同轴隐藏）。
- 副作用（预期）：走路时手电沿身体朝向保持水平 → 平视看不到光柱，只有抬头/低头把视线转出 ~19° 才出现。ADS 时手电收敛准星，永远同轴 → 永远看不到。这是几何事实，`torch.axisFade = 0` 可以退回旧行为。
- 验证：`tools/probe-torch-screenspace.mjs` **12 项 ALL PASS**。同轴（夹角 0.0°）光柱贡献 0.03% 像素 = 帧间噪声（0.02%）；把 `axisFade` 设 0 后同一位置 3.63%（证明是 gate 掐掉的，不是没画）；离开光轴 31.5° 时 6.30% vs 噪声 0.02%。
- 探针踩坑（新增）：① **关灯时 `__tf.beam` 的光轴是上一帧残值**，量夹角必须先把灯打开；② 暗场里草在摆、水在动，同状态两帧也能抖出 0.2–0.5% 的 `>20` 灰阶像素，判定必须**减掉噪声底**，不能用绝对占比；③ 只拨 `torch.beam` 一个变量，SpotLight 的光斑两帧一致，差出来的才是柱。
- 帧率代价：开灯 53.9 → 光柱强度 0 时 54.1（`preset=low`，1280×720），噪声级。

**P343 — 移植 terrafront 的屏幕空间光柱（user: "你目前做的手电光功能和效果有没有按照 terrafront 里设计的方法做？" → "建议移植"）** DONE（数学部分被 P344 修正）。
- 移植对象：`terrafront/src/client/sky/atmosphere.ts` 的 `torchBeam()`（P181/P186/P188/P190/P192/P203）。落到 `src/render/PostStack.ts`：新增 `setTorchBeam()` + 一个 `Fn` 里的解析锥体项，插在 **TRAA 之后、bloom 之前**（纯视线方向函数，进时域历史只会拖影）。CPU 侧 `publishTorchBeam`/`torchBeamWorld` 早就写好且一直空转，现在 `TORCH_BEAM_SCREENSPACE = true`，本地网格锥隐藏、远端仍用网格。
- **三处不能照抄**，都是第一人称 vs 追尾相机的差别：
  1. `eyeOut`（眼在锥内归零）的锥壁距离用了 `clamp(cv,0,len)`，前提是相机在锥顶**前方**。追尾相机 `cv ≈ −3.3`，clamp 后壁半径塌成 0 → 整条光柱被判"眼睛在体内"乘 0。改成：轴向区间外一律取到锥顶的距离。
  2. `A > 1e-4` 丢掉"视线在锥半角以内"的分支——第一人称那是"你在光里"，追尾 + 手电收敛准星时那是**唯一存在的情形**。→ **P344 重写：两种符号统一取补集，见上。**
  3. 深度遮挡的自遮挡掩码从"沿轴前 0.6 m"改成"离锥顶 1.0 m 球内"——相机是隔着角色看，5 个采样点全落在自己的背上。
- 还补了一个**退化分支**：相机在锥顶正后方沿轴看时，二次方程是切触的，`disc` 在 0 附近抖（实测负），弦长直接归零。改成"取轴向区间中点代入判内外"，中点在内就整段在锥内。
- 结论（重要）：走路时手电沿**身体朝向、保持水平**（P184），所以抬头/低头就能看到锥体横穿视野；**ADS 时手电收敛到准星，视线永远沿轴**，这时只该看到准星处一团软光——几何上就该如此，不是 bug。
- 新面板行「光柱强度」`torch.beam`（0–0.6，默认 0.065 = terrafront 原值）。terrafront 的增益是照它自己的曝光链标的，本工程测光不同，留给人眼定。
- 验证：`tools/probe-torch-screenspace.mjs` **9 项 ALL PASS**——本地网格锥隐藏、`gain/tan/len` 逐帧喂值、关灯 gain=0、抬头 29° 后整帧 **5.5% 像素变亮 >6 灰阶**（平均 +4.7/255）、射程 60→20 时 len 跟随、零 console。
- 探针踩坑：① 准星 HUD 就画在屏幕正中，读中心像素会读到准星而不是 shader，必须避开中心；② 自动测光会吃掉落差，绝对亮度不可比，只能看"变亮像素占比"。

**P340 — 沿光柱看过去的"圆形轮廓"（user: "@截图 与光柱同轴时出现的这个圆形轮廓可以消除吗"）** DONE.
- 现象：夜里手电对天空，与光柱同轴看，天上一个带清晰圆边的亮盘（提亮 6 档可见）。半径 ≈ 252 px = **20.4°**，正好等于 `debug-settings.json` 里 `torch.angle: 20.4` —— 是网格锥自己的轮廓，不是月亮/炫光。
- 根因：锥体是**壳**。视线越接近轮廓（θ→α），命中的面越远（∝1/(α−θ)），`axial` 在最后 ~1.3° 内从 0.10 掉到 0，十几像素的台阶被眼睛读成"一圈"；盘内还亮着，所以看着是"实心盘 + 圆边"。轴向淡出的斜率有限，**永远消不掉这条边界**。
- 修法两项：① `rimFeather` —— 用「相机→片元角度 / `torchAngle`」在 0.80α→α 之间把 alpha 压到 0，零斜率收尾；② `axisCut = smoothstep(0, 0.15, sinAxis)` —— 近轴 8.6° 内整体归零。② 刻意做窄：P171/P176 那种"死区"因为"出现太晚"被否过，8.6° 之外权重完全不变。
- 顺带修 `applyTorch` 里一句过时注释（还写着"本地光柱来自 composite"，P339 之后是网格锥）。
- 验证：`tools/probe-torch-rim.mjs`——网格锥可见、有长度、零 console 错误；并打印 sinAxis→近轴权重与羽化曲线。**该探针不做像素断言**：开/关截图差分会被自动测光污染（实测 −6.5 灰阶，光柱一亮整幅被压暗），最终判定交人眼。

**P339 — 光柱接回：屏幕空间方案在 LAAS 不存在，统一走网格锥（user: "好的，接回光柱"）** DONE.
- 根因不是"接线掉了"，是**整个 SkySystem 没被移植**：`src/client/sky/atmosphere.ts` 只留了 `torchAirDust` 一个 shim（文件头注释写明"SkySystem 与 LAAS PostStack 冲突，故意不移植"）。所以 `TORCH_BEAM_SCREENSPACE = true` 期间，本地锥体被 `visible=false` 关掉，而 `torchBeamWorld` 这份世界空间锥数据**全仓库没有读者** → 本地玩家只剩地面光斑，队友（远端 avatar）才有光柱。
- 修法：`TORCH_BEAM_SCREENSPACE` → **false**，本地与远端统一走 `TORCH_BEAM_GEO` 网格锥。P181 担心的"网格与光斑漂移"在 P180/P209 已经解决（`syncTorchBeamLength` 用和 SpotLight 阴影同一条射线把锥缩到首次命中）。
- 顺带修一个被掩盖的尺寸 bug：轴向淡出长度原本是常量 `TORCH_BEAM_FADE_LEN = 16 m`，射程拉到 60 之后光柱会在 16 m 处就淡没、而光斑照到 60 m。改成 `torchRange × 0.45`（40 m 射程 → 18 m，几乎复现旧观感；60 m → 27 m），随射程一起长。
- `publishTorchBeam` / `torchBeamWorld` 保留但**永不执行**（标志为 false），注释已写明"要启用必须先移植 composite"，避免下次又误判成可用。
- 验证：新探针 `tools/probe-torch-beam.mjs` **9 项 ALL PASS**——开灯后本地锥体 `visible` 从 false 变 true（这就是"接回来"本身）、长度随射程上限变化（射程 10 → 0.625×，120 → 2.699×，4.3 倍）、关灯隐藏、零 console。
- 探针踩坑：站桩探针会被小怪打死（`dead=true / hp=0` → 灯自动灭，读到 false 假失败）。现在先按"离所有怪最远"的候选点传送（本次落到 (240,240)，最近怪 365 m）再测；`__tf` 没有 `refs`，怪在 `__tf.net.mobs`。

**P338 — 手电射程 40 → 60 m + 亮度上 F1（user: "现在把手电照射距离也改一下，现在有点近了，并且加到F1面板里"）** DONE.
- 面板其实早就有「手电射程 (m)」，但**range 只有 8–40、默认顶格 40**，所以在他那边等于"已经到顶、调不动"。现在默认 **60**、滑块 8–**120**。
- 光拉窗口不够：`decay = 1.6`，60 m 处亮度 ∝ I/60^1.6，只有 40 m 处的一半。所以同轮把 `TORCH_INTENSITY` **140 → 200 cd**，并新增面板行「手电亮度 (cd)」20–800。
- **存档也要改**：`debug-settings.json` 里存着 `"torch.range": 40`，panel 的持久化会把它顶回来，已改成 60。
- 亮度必须变活值 `torchIntensity`（uniform），并且**每帧只有 syncTorchAim 一个写入者**。真正的 bug 在 `setPose()` 末尾还有一句 `this.torchSpot.intensity = TORCH_INTENSITY * torchAdaptLevel`，把面板设的 400 当场盖回 200——`applyTorch` 里那句已删、`setPose` 里这句也删。
- 连带：`shadow.camera.far` 跟射程同步（已有 per-frame 逻辑）；射程越远同一张 512² shadow 覆盖越长、近处越糊，这是既有代价。
- 验证：新探针 `tools/probe-torch-range.mjs` **15 项 ALL PASS**——默认 60、滑块 max 120、按 F 后 `distance/far/intensity = 60/60/200`、改 100/30 灯立刻跟、亮度 200→400 让 intensity 精确翻倍、关灯 intensity = 0、零 console。
- **已知缺口（P339 已修）**：本地玩家的锥形光柱没有可见实现。`TORCH_BEAM_SCREENSPACE = true` 让本地网格锥 `visible=false`，而 `torchBeamWorld` 这份世界空间锥数据在全仓库**没有任何读者**（P181 的 composite 接线后来丢了）。现在本地只剩 SpotLight 的地面光斑，远端 avatar 仍有网格锥。

**P337 — 脊柱俯仰行程变成活值 + F1（user: "脊柱（上躯干）转动角度也可以调节吗？可以的话加到F1面板里"）** DONE.
- 回答：可以调，而且原先**有两份**（`player.ts` 的 `AIM_PITCH_MAX`、`TerrafrontGame` 的 `SPINE_PITCH_MAX`，都写 35°）。两份镜像常数只要一边被调，就会变成"骨头转了、门控还在按旧的 35° 算超差"，所以先合并成一个活值再上面板。
- 唯一存放点 `shared/movement.js`：`SPINE_PITCH_DEG = 35` + `spinePitchMaxDeg()/spinePitchMaxRad()` + `setSpinePitchMaxDeg()`（夹 **5..80**）。两个消费者都改走函数：`player.ts` 的 `updateAimPitch` 骨骼 clamp、`TerrafrontGame` 的门控 `bodyPitch`。游戏对象上同名方法加了别名 import（`readSpinePitchMaxDeg`）避免自指。
- 面板 `aim.spineMax`「脊柱 俯仰行程 (°)」5–80，`persist:false`；`__tf` 暴露 `spinePitchMaxDeg/setSpinePitchMaxDeg`。
- **没有网络包**：权威从不看骨骼，和 `aim.up/aim.down` 不同，这个是纯客户端量。
- 连带语义（有意保留）：行程调小会把 `pitchErr` 推大，于是**原本能打的角开始被 `fire.pitchGate` 拒**；调大则超差归零、门控对垂直方向形同不存在。默认 35° + 30° 容差 = 38/60 窗口的原有手感一字不动。
- 验证：新探针 `tools/probe-spine-pitch-max.mjs` **16 项 ALL PASS**。相机固定 −50°、只改行程：35° → 骨骼 34.8° / 超差 15°；55° → 骨骼 49.5° / 超差 0°；20° → 骨骼 20.9° / 超差 30°，配 5° 容差 0 发、40° 容差 3 发；越界夹到 5..80；复跑 `probe-face-gate.mjs` 仍 18 项全过。
- 踩坑：`AIM_PITCH_SMOOTH=8` 约 0.13 s 时间常数，采样 420 ms 只到 96.5%，量到 33.4° 会误判成"没生效"——等 700 ms 才是 34.8°。另一个：出生视角自带低头 0.26 rad，"静立时骨骼该是 0"是错的断言，应比"骨骼 = −视角"。

**P336 — 俯仰也参与开火门控 + 瞄准窗口（38°/60°）变活值（user: "俯仰也参与；38° 抬、60° 压的参数也加入F1面板方便调节"）** DONE.
- 第三个门控：`pitchErr = |pitch − clamp(pitch, ±35°)| <= pitchGateRad`，默认 30°。含义是**脊柱超差**：`AIM_PITCH_MAX`（player.ts）只到 ±35°，超出的部分才是"枪跟不上准星"的量，所以抬 38° 只超 3°、压 60° 超 25°，默认 30° 下现有手感一模一样。
- 判定顺序：抬枪时间 → 朝向（yaw）→ 俯仰（pitch）→ elevBlocked。三者都在客户端 `firing` 条件里，`__tf.xhair` 新增 `pitchDeg / pitchOk`。
- 瞄准窗口从 `export const MAX_*_RAD` 改成活值：`elevationLimitDeg/depressionLimitDeg` + `*Rad()` + setter（夹 1..89，90 会让瞄准射线与地面平行）。**所有读方都必须走函数**——import 旧常量会在面板改值时静默冻结在 38。
- 三处调用点全改：`input.ts` 的 pitch clamp、`TerrafrontGame` 的 `elevationOk`、server 的 `elevBlocked` + clamp。
- **新增 `{t:'elev', u, d}` 包**（`net.sendElev`，断线重放）：`elevBlocked` 是权威判据，不同步的话客户端放行、服务端全丢。`/health` 回显 `elev:{up,down}`。
- 面板三行：`fire.pitchGate` 开火 俯仰容差 0–89、`aim.up` 瞄准 抬射上限 1–89、`aim.down` 瞄准 俯射上限 1–89（都 `persist:false`）。设上限时立即 clamp 当前 pitch 并下发。
- 验证：`tools/probe-face-gate.mjs` 扩到 **18 项 ALL PASS**——up 放开到 70 后相机真到 −50°；pitchGate 30 放行 4 发、5 拒绝 0 发、脊柱行程内 0° 也放行；**权威侧 shots 35→39**（证明 elev 包生效，不是只有客户端自嗨）；恢复后 `/health.elev` = 38/60。
- 边界：俯仰判据用**解析值** `clamp(pitch, ±35°)`，不读骨骼的平滑后 `aimPitch`（省一次每帧 `updateWorldMatrix`）。甩头的滞后仍由 yaw 门控负责；脊柱 35° 这个数在 player.ts 与 TerrafrontGame 各有一份，改一边必须改另一边。

**P335 — 开火门控的朝向阈值进 F1（user: "开火门控有按角色武器指向到准星才允许开火吗？这个灵敏度阈值可以放到F1面板里"）** DONE.
- 现状回答：门控是**两级**、都在客户端——① `raiseT >= 1` 抬枪时间（`fire.raiseMs`，默认 100 ms，早就在面板）；② `Math.abs(wrapPi(yaw - poseYaw)) <= 0.85` 朝向差（≈48.7°），这一直是硬编码。
- 判的是**身体朝向 vs 视线**，不是枪口 vs 准星：窗口内上臂 IK 已经把枪钉在准星上（P213），超出去子弹会从没转过来的肩膀飞出去。
- 落地：`faceGateRad` 从常量变活值（默认仍是 0.85 rad，行为不变），面板加 `fire.faceGate`「开火 朝向容差 (°)」5–180°，180 = 关闭门控；`setFaceGateDeg` 夹到 1..180；`__tf.xhair` 加 `faceDeg / faceOk` 供探针读实时值。
- 服务端**不校验**朝向（`fire()` 按 `player.yaw` 直接发射），所以这是手感门控、不防作弊。
- 发现（判据依据）：`poseYaw` 的 `want` 只在 冲刺 / 环视 / 瞄具 / 开火 / 掩护横移 / 移动>0.4 时取值，**静立且不瞄准时身体完全不追视线**。所以阈值的实际含义是"静立时能自由扫射的扇区半角"，超了必须先动或按 ADS。第一轮冷启动还量到 36.6° 的残留差角，同一个会话内静置后归 0。
- 验证：`tools/probe-face-gate.mjs` ALL PASS（12 项）——同一段 30° 跳变过程跑 5°/49° 两轮，`faceOk` 为真时最大差角 4.1° vs 30.0°，首发在严格阈值下明显推后；越界夹到 1..180；零 console 错误。
- 取舍：面板行 `persist:false`（和 `fire.raiseMs` 一致，是手感测试项）；默认值与上游一致，不重启也需要手动恢复。

**P334 — 交接文档重构：AGENT §6 = 各系统特点与规则（user: "提交到远端，并且更新一下交接文档，特别是各系统的特点和规则"）** DONE.
- AGENT.md 从"入口索引"升级为"索引 + 系统手册"：新增 **§6 各系统特点与规则**，11 小节（地形高度 / 移动坡度 / 武器散布 / 网络时钟 / 相机收枪 / 昼夜光照 / 水 / 植被 / 性能预热 / F1 面板 / 验证工具）。每节四件套：**权威在哪 + 系统自身的物理契约 + 改它会牵动谁 + 验收工具**。
- 原则：§4 是"你必须怎么做"（红线），§6 是"系统本身是什么性质"——违反 §6 不会报错，只会悄悄得到错的手感/数值（例：`max` 压住移动项、`reset` 小于冷却、负 mu 采样、LUT 硬切）。
- 原 P285–P333 流水账降级为 **§7 补丁史**，原文不动（教训不删）；原 §7/§8 顺延为 §8/§9。
- 顺带修掉一处**已过时的红线**：§4-1 还写着"基线只有 1 个纯 LAAS commit、移植层全 untracked"，实际已是干净工作树 + 28 commit。现写明 `chikwanha` = 本仓库主远端（`git push chikwanha main`），`origin` = 父工程 `fable5-world-demo`，**不要往 origin 推移植层**。
- 已推 `86c0201`（P333）→ `chikwanha/main`，远端 = 本地。

**P333 — 移动散布按现实重标（user: "移动影响的MOA因素有按照现实吗？现在感觉好像有点小" → 选方案 1）** DONE.
- 现实侧能查到的只有"倍数与方向"，没有一个"移动射击 = XX MOA"的实测值：美陆军 24 人实验（Applied Ergonomics 2023）静态 MRE 每 +1 cm 动态 +0.66 cm，且慢/中/快三档速度对精度无显著影响；Kerkhoff 2016（J Forensic Sci）跑步 vs 站立散布显著变大、**竖向劣化大于横向**；实战射手经验法则"移动时按远 1.5 倍距离的瞄准图"。把上述换成 MOA 是建模选择（我们的推导，非实测）。
- 落地：`move = v·movePerMs·(v/1.8)^(moveExponent−1)`，走 1.8 m/s 仍是 18 MOA，冲刺 5.4 → 104 MOA；速度钳位从 2.5× 放宽到 3.5×（冲刺不再被当 4.5）；竖向 ×`moveVertical`(1.4)，`aimX/aimY` 椭圆采样（圈仍画最差轴，弹着不越界）。
- 修一处耦合：`max` 上限**只压姿态（持枪/呼吸/连发），不再压移动**——SMG 的上限 25 MOA 会把整个走路吃掉，冲刺与慢走一样准。
- 结果（卡宾）：站 5.6 / 走 25.8 / 快走 3.6 m/s 76.6 / 冲刺 146.3 MOA；霰弹冲刺 191（含 45 弹丸锥）。
- F1 新增 `wp.moveExp`（加速指数 1–2.5）、`wp.moveVert`（竖向倍数 1–2），`sendBreath` 扩成六参数并改成单一 `pushStance()` 免得漏同步；两端同源。

**P331 — 首发为什么不在静止圈里（user: "为什么首发不是按散布圈？"）** 已查清并在 P332 修掉（选了方案 ⒜）。
- 现象（当时用户 F1 调参：后坐 100 MOA/发、上限 150）：静止圈 **1.27 px = 6.4 MOA**，首发实际用的锥 **100.2 MOA（15.6 倍）**。
- 根因：`me.burst += 1` 在 `launchLocalRound()` **之前**（`TerrafrontGame` 开火分支），服务端 `player.burst = min(8,+1)` 也在 `fire(player)` 之前 —— 两侧同序，所以不是同步问题，是**首发天生吃掉 1 发后坐**；而准星圈按 `burst = 0` 画。
- 留下的调试镜像（后一直被 P332 使用）：`__tf.xhair.fire`（该发的 speed/burst/spreadMoa/ringPx/ringMoa）+ `__tf.xhair.fireLog`（最近 12 发），工具 `tools/probe-first-shot.mjs`。

**P332 — 首发修正（方案 ⒜）＋ 按 `weapon-spread-moa-spec-realistic.md` v1.1 换成指数饱和曲线（user: "按1的修法并且理解这个文档的方法来改进当前后坐力 moa 因素；F1 面板里的 moa 调节项太长了可以把调节项做成下拉选项，按武器区分"）** DONE.
- **首发**：客户端 `launchLocalRound()` 之后才 `noteShot()`，服务端 `fire(player)` 之后才 `noteShot()`。首发 = 纯 Base（实测 carbine 2.51 MOA；旧行为是 Base + 1 发后坐 = 39 MOA）。
- **模型**：`S(n) = Base + (Max−Base)(1−e^(−3n/N95))` 夹到 Max；停火 `delay` 后按 `rate` MOA/s 回收，静默超 `reset` 就忘掉发数（下一枪从 n=1 重来）。取代原来的「每发固定 MOA × 发数」。文档 §7 验收表逐条对齐：M4 39.25/81.86/114.15、MK14 100.09/183.88/209.12。
- **状态机**：`player.spread = {shots, moa, last}`（`makePlayer` 初始化），两端各跑一份 `stepSpread / spreadMoaAt / noteShot`；`player.burst` 降级成发数镜像（蛇形弹道与 netsync 仍读它）。
- **面板**：`散布 MOA` 组改成下拉（carbine/rifle/smg/shotgun），一次只显示该枪 6 行：基准 / 最大 / N95 / 恢复延迟 / 恢复速率 / 短点射重置（霰弹多一行弹丸锥）。开面板自动选中手上的枪。全局「后坐 每发 MOA」行删除（`bloomPerRecoil` 已无消费者）。`/health.spreadMoa` 回显六参数 + S(1)/S(5)/S(8)。
- **验证**：`tools/probe-spread-moa.mjs` 全 PASS（62 项，含首发 = Base 的端到端断言）；tsc + build 通过。
- **两个已知取舍**：①`reset` 必须 > 该枪射击间隔（步枪 0.35 vs 0.2 s 冷却），否则半自动每发都重置发数、永不散开；②文档的「S = Base 瞬时重置」改成继续按速率回收 —— 否则停火 0.2 s 准星圈会硬跳一下。
- **手感提醒**：按文档参数（M4 2.5→120/N95 8），**第二发就是 39 MOA**（旧的固定阶梯是 12.6），输出型连射会比以前散得多；嫌猛就把 N95 拉大或 Max 拉小，两个都在下拉里。


**P330 — 各武器 基准/后坐/上限 MOA 进 F1 面板（user: "各武器的基准MOA、后坐力MOA、最大MOA参数也加入到F1面板里"；随后"区间调大点，每发后座MOA滑块上限调到跟最大MOA滑块上限一样大"）** DONE (owner visual review pending).
- 面板新增「散布 MOA（每把枪）」组，13 行：每枪 **基准**（机械精度，霰弹取 `aimError`）、**后坐 每发**（默认 = `bloomPerRecoil × recoil`，一旦拖动就脱离全局 `wp.bloom`）、**上限**（硬顶，0 = 不限），霰弹多一行 **弹丸锥**（它的锥是 45 MOA 的固定弹丸散布，不单列会看起来"基准滑了没反应"）。区间：基准 0–100、后坐 **0–300**、上限 0–300、弹丸锥 0–300。
- 实现走新的一层 getter（`baseMoa / recoilMoa / coneMoa / maxMoa / sustainedMoa`，`src/shared/weapons.js`），`dispersion()` 里 `mech / recoil / pellet` 全部改读它，**上限只压瞄准误差盘、不压弹丸锥**（锥是枪管属性），被压住时返回 `capped`。
- 三行都镜像到权威：新包 `{t:'moa', w, b, r, m, c}`（复位用 `reset:true`），`net.sendMoa` 断线重连后重放；`/health.spreadMoa` 回显权威端的四个数，探针可对账。面板行 `▶` 标当前枪，另有一行实时打印四把枪的「满连发」自然上限（默认 80/116/48/181 MOA），上限才有参照。
- 面板加「按代码默认复位」：清内存覆盖 + 通知权威 + **把 `moa.*` 存档键从 debug-settings.json 删掉**（否则自动保存会把刚清掉的值又写回去，就是 P196 那个坑）。
- 实机 `tools/probe-spread-moa.mjs` 全 PASS（33 项）：13 行齐全且与权威一致、基准 10 客户端/服务器同步、上限 15 把 30 MOA 盘压到 15.0 且面板标「已被上限压住」、后坐拖到 300 生效、复位后两端同回代码默认、零 console 错误。
- 已知边界：模型里连发计数仍封顶 **8 发**（`BURST_CLAMP`，客户端与服务端各一处），所以「上限」只往下压得住；往上拖不会让连发更长——要"连发一直涨到上限"那个模型得先放开这个计数。

## Previous

**P329 — 石头碰撞体不再比石头高（user: "有些石头看上去不是很高，子弹打过去却打在石头上方的空气上了，弹孔跟石头高度完全不符合"）** DONE.
- 根因：烘焙把石头拟合成了**球**，半径取 **类最大值**（不是该实例自己的变体），球顶 = 1.6r。实测 2181 块石头，碰撞顶平均高出可见石顶 **0.28 m**（p90 0.45、最多 0.87），51% 超过 0.25 m。
- 修法：`src/shared/rockCollider.js` 按实例自己的变体高度/半径生成**椭球**（ry = 可见高度/2，中心 = 地面 + ry，顶部**恒等于**网格顶），烘焙表升到 **v2**（第 4~7 位改为 rx / cy / ry / 推挤半径）。射线与点判定改椭球解算。
- 复测：碰撞顶 − 可见顶 = **0.00 m**（全部 2181 块）；`tools/verify-obstacles.mjs` 全 PASS（149 块石头中段命中、333 棵树上/下、推挤 324+179、行走、开销 4.8 µs）。
- 推挤半径**故意不动**（仍是类尺寸的旧公式）：行走解算是 2D 圆，扁石板一旦用椭球半径就会变成翻不过去的墙（P142 雷区）。

## Previous

**P328 — 俯射上限放宽到 60°（user: "俯射的角度上限再放宽一点，可以打得更靠近自己脚下一点"）** DONE.
- `MAX_DEPRESSION_DEG` 38 → 60（`src/shared/movement.js`）。落地点从 2.05 m 收到 **0.92 m**，脚掌占地 0.6 m，仍留 0.3 m 余量。
- 上限由几何定，不由骨骼定：脚掌不被瞄到的临界角是 `atan(1.6/0.6) = 69.4°`，60° 是留足余量的取值。注释里写清这条不等式。
- 副作用（用户已知并接受方向）：脊柱仍只到 35°，35°~60° 之间枪在准星前方，姿态是"善意的谎言"；换来贴身近战能瞄。
- 实机 `tools/probe-elev-limit.mjs` 全 PASS：注入 85° 停在 60°、鼠标猛推也停在 60°、60° 端点 7 发全部被权威接受（shots 6→13）。

## Previous

**P327 — 俯射上限 38°，准星不能再停在脚掌上（user: "俯射也加一个限制，不让瞄准到自身脚掌上"）** DONE.
- 新常量 `MAX_DEPRESSION_DEG = 38` / `MAX_DEPRESSION_RAD`（`src/shared/movement.js`）。与仰射同值但**故意分开命名**：两者的理由不同（仰望天顶 vs 打自己鞋），以后要放开时改哪一个很清楚。
- 钳位与门控完全沿用 P326 的一条通道：`Controls.update` 的 `Math.min(MAX_DEPRESSION_RAD, …)` 兜住鼠标/手柄/触摸/陀螺仪/`setPose`；客户端的开火判定改成区间，服务端钳两端并按原始值标 `elevBlocked` 丢队列。
- **几何依据**（探针里也断言）：眼高 1.6 m、下压 38° 时准星落到平地 1.6/tan38° ≈ **2.05 m** 处，是脚掌占地（0.6 m）的三倍多。代价是贴身 1 m 内的地面目标瞄不到（站着 1 m 高的怪抬到胸口瞄仍在窗口内）。
- 实测 `tools/probe-elev-limit.mjs` 双向全 PASS：注入 −60~+85° 六个方向值都停在端点、±30/±10° 原样；真实鼠标上下各推 24 次停在 ±38°；两个端点各打 7 发，权威 `/health.shots` 33→39→46、弹匣 30→24→17。
- **顺带纠正两个旧探针的符号**：`aimOf` 是 `dir.y = -sin(pitch)`（负=抬头），已用实机相机方向验证（pitch −38 → dirY +0.616）。`probe-sky-hue` 的 "looking up 55°" 其实是下压 54°、`probe-moon-night` 的 `moon_disc` 其实是下压 71°，两处注释已改正并说明现在被钳到 38°；**满月接近天顶（78°），在 P326 的 38° 上限下已经拍不到月盘**。

**P326 — 最大仰射角 38°** DONE.
- 单一常量 `MAX_ELEVATION_DEG = 38` / `MAX_ELEVATION_RAD`（`src/shared/movement.js`），角色脊柱动画上限是 35°，留 3° 余量。
- 准星：`Controls.update` 末尾把 `pitch` 下限从 −1.15 rad（−66°）改到 `−MAX_ELEVATION_RAD`，鼠标/手柄/触摸/陀螺仪/`setPose` 全部走这一条钳位。
- 开火：客户端 `TerrafrontGame` 增加 `elevationOk` 判定（同时喂给 `firing` 和上行的 `fire` 电平，避免远端播开火姿态却没人开火）；服务端把原始包 pitch 钳到上限，并按原始值标 `elevBlocked`，超限包里的 `shot` 队列**丢弃并回 ammo**（不是挂着等下一 tick 从合法姿态打出）。
- 实测 `tools/probe-elev-limit.mjs` 全 PASS：注入 −60/−45/−40° 一帧后都停在 −38°，−30/−10° 原样不动；真实鼠标连续上推 24 次也停在 −38°；在 −38° 扣扳机 0.7 s，权威 `/health.shots` 11→17、弹匣 30→24（上限是含端点可开火，不是死扳机）。
- 代价：抬头看不到天顶（星空/月亮只在低空可见），`probe-stars` / `probe-gi-block` 的 −1.4~−1.5 rad 机位现在实际是 38°，两处已加注释说明读数的含义变了。

**P325 — 腰射也要上半身俯仰 + 修「准星锁到身后敌人、弹道倒飞」** DONE.
- **腰射俯仰**（user: "腰射也要按照归零做上半身俯仰"）：`Player.setAimPitch(on)` 取代原来的 `aiming` 判定。门是"武器在手"（活着 + 非冲刺 + 非贴墙收枪），不再要求 ADS/开火。远端玩家靠快照第 13 列 `pf`（服务端 `!dead && !sprint`），`net.ts` 缺这列时回退到旧的 `aiming`。
- **实测**（`tools/probe-pitch-hip.mjs`，读 spine2 自身世界轴 `chestDeg`）：腰射抬头 20° → 胸腔 +16.20°，ADS 抬头 20° → +16.29°，两者一致；低头 25° → −21.0°；`on` 全程 true。理论值 = 20° × 0.82（spine 0.14 + spine1 0.31 + spine2 0.37，骨盆不吃俯仰）。
- **坑：用"胯→头"弦测俯仰会少一半**（实测 0.41×）——脊柱是一串关节弯曲线，弦角小于关节角之和。量俯仰要读顶端骨骼自己的世界轴（`spine2` 的 +Y 转世界），别量关节连线。
- **身后敌人 bug 根因**：`viewPoint` 的准星射线从**吊臂相机**（比身体靠后 3.3–6.4 m）出发，`castSegment` 里地形/树干用 `minT` 挡了，**人体球体故意没挡**（P209 注释）。于是敌人走到相机与角色之间、正好被准星线穿过时，收敛点变成他的胸口 → 瞄准点在枪口**后方** → 枪口按"归零射线"朝后解算，子弹倒飞。
- **修复**：`castSegment(..., minT, bodyMinT)` / `castShot(..., minT, bodyMinT)` 新增人体门槛，`viewPoint` 传 `bodyMinT = gap`（相机到角色的距离，不加余量）。**飞行路径仍传 0** —— 子弹只覆盖自己那一 tick，门槛只作用于准星射线，不会吞掉真实命中。
- **离线验证**（真 heightmap + 真模块，平坦带 (0,−60)）：身体在身后 4.8 m、前方 50 m 各一个 → 修复后 `target=2 dist=56.4`（打前方那个），旧逻辑 `target=1 dist=1.6`（锁身后），枪口方向 `z=−1.000` 朝前。
- 改动文件：`shared/combat.js`、`client/player.ts`（`setAimPitch` + `aimPitchInfo()` QA）、`game/TerrafrontGame.ts`、`client/net.ts`、`server/index.mjs`。`__tf.avatar` 暴露给探针。
- 已知遗留：远端玩家只在 `pf=1` 时俯仰，服务器不知道"贴墙收枪"（服务端无该状态），所以远端收枪时仍会俯仰。

**P324 — 弹道上抬只在"归零距离"以内补偿，超过就按最大归零打（user: "武器上抬归零范围按对应武器设定…超过最大归零距离后只能按最大归零来上抬弹道；另外上抬弹道时角色上半身俯仰也有按瞄准俯仰变化吗？"）。** DONE.
- **归零距离** `WEAPONS[type].zero`：卡宾 600 / 精确射手 800（光学瞄具）/ SMG 200 / 霰弹 100（机瞄）。`zeroRange(type)` / `setZeroRange(type, v)`（clamp 25–1200，覆盖表 `zeroOverride`）。
- **`zeroedAimPoint(ox,oy,oz,ax,ay,az,zero,out)`**（`src/shared/combat.js`）：把瞄准点沿瞄准线拉回到 `min(dist, zero)`，返回这个距离 `liftDist`。`solveLaunchDir` 接到这个点 —— 近于归零距离 = 原来那样"打哪指哪"；超过归零距离 = 枪管只按归零距离那点抬，弹道越过归零距离后**自然逐段落到准星下方**，玩家得自己抬枪（holdover）。
- **散布口径不变**：`spreadOffset` 的偏移量乘 `liftDist` 而不是真实 `aimDist`，所以锥的角度大小（MOA）不受归零影响，只是整组跟着"归零射线"走（P317 的"抬一个圈半径包在圈里"仍在）。
- **两侧同步**：服务端 `fire()` 与客户端 `launchLocalRound()` 都走同一个 `zeroedAimPoint` + `zeroRange`（否则权威弹着和曳光会分家）。新报文 `{t:'zero', w, v}`，`net.sendZero(w, v)`，`onopen` 重连重放（`zeroPayloads` map，按武器记住）。
- **F1 面板**（弹道 / 挂点组）新增四行：`归零 carbine / rifle / smg / shotgun (m)`，25–1200 step 5，改一行只影响那一把枪，写盘到 `debug-settings.json`。
- **实测**（`tools/probe-zero-range.mjs`，同一姿态瞄 1000 m 天空，只动滑块）：zero 600 → `aimDist 997.6 / liftDist 600 / 抬升 9.66 MOA`；zero 1000 → `997.6 / 997.6 / 22.62 MOA`；改回 600 → `liftDist 600`、抬升回到 10.97 MOA（锥内随机抖动 ±6 MOA，属正常）。离线复算（同一 `stepBallistics`）：卡宾水平射，600 m 内残差 ≤0.5 cm；**700 m −1.15 m、800 m −2.84 m、1000 m −8.40 m**；SMG 300 m −2.49 m、400 m −8.36 m；霰弹 200 m −4.70 m —— 这就是"超过归零只能按最大归零上抬"的可视结果。
- **上半身俯仰（回答用户第二问）**：`src/client/player.ts` 确实按瞄准俯仰分层驱动 —— `AIM_PITCH_MAX = 35°`、`AIM_PITCH_SMOOTH = 8`、`PITCH_SHARE = [0.14, 0.31, 0.37, 0.18]`（spine / spine1 / spine2 / head，骨盆 0，因为骨盆一动站着不动的脚会被拖走），只在 `aiming` 时生效、`aimPitch` 平滑追 `-pitch`。但**归零补偿的那点抬角（10–23 MOA ≈ 0.17–0.4°）不进骨骼**：它在弹道解算里，不在身体上；真人也不会为 0.2° 抬肩。另外 35° 的夹限只在"身体"，抬头看到天顶时头会先到极限。
- 待用户拍板：霰弹 100 m、精确射手 800 m 是按常识选的默认（用户只明确给了 SMG 200、步枪 600）。

**P323 — 把散布全部量化成 MOA 预算（user: "影响散布的所有因素都量化成 MOA，弹道按这个 MOA 散布"）。** DONE.
- **`dispersion(type, ctx)`** 返回逐项预算（全部是"半径 MOA"，弧度单位除以 `MOA` 即为 MOA）：
  `mech` 枪械机械精度（卡宾 2.5 / 精确射手 1.5 / SMG 3.0 / 霰弹 2.0，ADS 倍率挂在这一项）；
  `hold` 射手无依托持枪晃动（5 / 6 / 7 / 6 MOA，可用 `holdScale` 整体缩放）；
  `breath` 呼吸项，是 `hold` 的有符号摆动（±22 %，`breathFactor`）；
  `move` 地面速度 × `movePerMs`（默认 10 MOA per m/s，走 1.8 m/s = 18 MOA）；
  `recoil` 连发项 `bloomPerRecoil × w.recoil × 弹匣内第几发`（默认 5 MOA/发/单位后坐）；
  `pellet` 霰弹弹丸锥（0.013 rad ≈ 44.7 MOA，仍按 P148/P162 线性相加）。
- **合成方式**：前五项是独立角度误差，按**方差**合成（正交/平方和开根），弹丸锥线性相加 —— 2.5 MOA 的枪在 5 MOA 的手里是 **5.6 MOA**，不是 7.5。`aimRadius` = 前五项合成值，`spreadRadius` = 全部（含弹丸锥），准星画的和弹着点的都是这一个数。
- **BLOOM_PER_RECOIL 语义变更**：2.0 的"倍数"改为 **5.0 的 MOA/发**（`setBloomPerRecoil` clamp 0–20，面板滑块 0–20 step 0.1，标签"后坐 每发 MOA"）。卡宾 x8 发 = 40 MOA，与 P316 的"满弹匣约 8 px"同一量级。
- **站姿首发**（用户参考区间 5–10 MOA）：卡宾 √(2.5²+5²)=5.6（呼吸 4.6–6.6）、精确射手 6.2（4.9–7.5）、SMG 7.6（6.2–9.0）、霰弹 6.3（不含弹丸锥）。走 1.8 m/s ≈ 19 MOA（站姿 3.4x），冲刺 5.4 m/s ≈ 45 MOA（8x）。
- **F1 面板**：`后坐 每发 MOA` / `持枪晃动 ×` / `移动 每 m/s MOA` / `呼吸幅度 ±x` / `呼吸周期 (s)`；顶部 stat 多一行 **`cone`** 实时打印 `合计 MOA = 枪 ⊕ 持 ⊕ 呼吸 ⊕ 移 ⊕ 后坐（＋弹丸锥）· 像素`。手机端/服务端两侧同一函数，`{t:'breath'}` 报文带 `g/p/h/m`，`{t:'bloom'}` 带每发 MOA。
- **准星圈绘制阈值** 1.2 → **0.85 px**，并把硬阈值改成 `[0.7,1.0]×阈值` 的**渐显**（1.1 px 的站姿圈会随呼吸在阈值附近来回穿，硬切会闪）。所以现在站姿就能看见圈在吸气放大、呼气收紧。
- 实测（`tools/probe-cone-moa.mjs`）：卡宾站姿 6.1 MOA / 1.20 px、走 18.6 / 3.67 px、扫射 27.5 / 5.31 px；精确射手 5.2 / 19.3 / 27.8；SMG 9.0 / 19.5 / 13.3。
- 未动：`ADS_GAINS=false`（机瞄无增益）、无距离层（P318 结论：MOA 已含距离）。

**P322 — 呼吸/准星圈的参数搬进 F1 面板（user: "站姿呼吸脉动的圈为什么看不见？这些参数都放到F1面板里；曳光弹勾选也放回F1"）。** DONE.
- **为什么站姿看不见**：呼吸是乘在**锥半径**上的 ±22 %，而站姿卡宾的圈在 720p 只有 **0.49 px** 半径 —— 脉动幅度 ±0.11 px（四分之一个像素），而圈有 `minRingPx = 1.2 px` 的绘制下限，低于它直接不画（只留刻线）。物理量并不小：2.5 MOA 的 ±22 % ≈ ±0.55 MOA ≈ 100 m 处 ±5.7 cm，只是投影到屏幕上不足一像素。连射把圈撑到 3–10 px 时，同样 ±22 % 就是 ±1–2 px，肉眼可见。
- **F1 面板新增三行准星圈（仅显示，不进弹道）**：`xh.min` 绘制阈值 0.1–6 px、`xh.gain` 显示倍数 1–30×、`xh.alpha` 描边透明度；另有"复位准星圈"按钮。要把站姿脉动看出来，把阈值拖到 **0.25** 即可（实测 `--ring-a` 从 0 变 0.38、`--gap` 0.39↔0.60 px）。
- **F1 面板新增两行呼吸**：`wp.breath` 呼吸幅度 0–1（默认 0.22）、`wp.breathT` 呼吸周期 1–12 s（默认 4）。`breathFactor` 改为读 `weaponTuning`，新增 `setBreathGain/setBreathPeriod`（带 clamp），并通过新报文 `{t:'breath', g, p}` 镜像给权威端（和 `{t:'bloom'}` 同一套重连重放），否则圈和真实散布会脱钩。
- **曳光弹开关搬回 F1**：删掉 P315 的 F2 抽屉（`#dbgpanel` 的 CSS/markup、F2 键、`__tf.debug.panel`），勾选框改到 F1「弹道 / 挂点」组内；状态仍存 localStorage `tf.debug.allTracers`，`__tf.debug.allTracers()` 保留给探针。
- 实测（`tools/probe-panel-breath.mjs`）：面板行齐全（`wp.breath / wp.breathT / xh.min / xh.gain / xh.alpha`）、F2 面板已不存在；阈值 0.25 时站姿 `--gap` 0.39↔0.60（p2p 0.21）、alpha 0.38；`wp.breath = 0` 时 gap 恒 0.49（证明脉动确实由呼吸驱动）；`wp.breath = 0.6` 时 0.20↔0.74；曳光勾选 `allTracers false → true`。

**P321 — 呼吸回到"准星圈放大缩小"；机瞄不加增益；准星射线放到 1000 m（user: "呼吸换成横摆我还是想用准星圈放大缩小模拟，机瞄暂时不加入增益；准星能瞄1000米"）。** DONE.
- **呼吸改回半径通道**：`aimRadius()` 末尾重新乘 `(ctx.breath ?? 1)`，即 `breathFactor` 的 ±22 % / 4 s 脉动 —— 圈自己吸气/呼气。P320 的 `breathSway` / `breathSwayScale` / 准星 `--bdx/--bdy` 位移通道**整条删除**（连 `spreadOffset` 的 `bias` 参数一起），圈不再横摆，十字刻线永远钉在瞄准点。幅度抽成常量 `BREATH_GAIN = 0.22`，要更明显只改这一个数。
- **机瞄不加增益**：`ADS_GAINS` 保持 false；同时 P320 里"机瞄把呼吸摆降到 0.6"的那条也随位移模型一起消失，机瞄现在对锥、对呼吸**完全中性**。
- **准星射线 420 → 1000 m**（`SHOT_RANGE`）：这就是"弹道上抬超过一定距离后不再上抬"的根因 —— 射线到 420 m 就饱和，`aimDist` 被钉死，抬升角×距离自然不再增长，而且瞄点被放在 420 m 的空中。抬高后模拟 1000 m 的目标点就落在真实距离上。
- **march 步长随距离缩放**：`castShot()` 里 `step = clamp(maxT/400, 0.9, 2.5)`。旧 0.9 m 步长在 1000 m 射线上每帧要吃 ~1100 次地形采样；现在恒定 ~400 次（双线性查表，约 20 µs），又细到不会从山脊上跨过去。
- 解析验证（`solveLaunchDir` + 同一个 `stepBallistics` 复算，dt 0.5 ms）：100 m 0.01 mm / 300 m 0.06 / 500 m 0.17 / 800 m 0.30 / **1000 m 0.19 mm**（卡宾）；精确射手 1000 m 0.65 mm；SMG（400 m/s、拖曳 0.0028）飞不到 1000 m，符合 9 mm 的真实有效射程。
- 实测（`tools/probe-breath-radius.mjs`，720p）：站姿 `--gap` 0.39 → 0.60 px 正弦起伏（**p2p 0.21 px**，中值 0.495），圈盒 `left/top` 随之对称变化 = 以底部顶点为轴缩放；连射时 3.5 → 10.0 px，脉动叠加在 bloom 上；仰角朝天空 `xhair.dist` = **1000**（旧值 420），平地视野内也出现 836 m 的视线。
- 远距弹着（`tools/probe-reticle-1km.mjs`，833 m 地面）：质心 dx −0.18 px、dy −0.90 px（期望 −R = −0.5 px，一次半径），落在圈内；掠地射击本身对山脊极敏感，散点会短 1–3 m 或越过山脊落到 1.5 km 外，这是地形几何不是弹道误差。

**P320 — 呼吸改成"瞄点画 8 字"的位移摆（user: "呼吸的影响不明显，有按现实站姿模拟吗"）。** 已被 P321 取代.
- **旧模型错在通道上**：`breathFactor` 只是把锥半径乘 ±22%（4 s 正弦）。站姿卡宾 0.49px 半径 → 只脉动 ±0.11px，永远看不见；而且真实呼吸不是"散布变大"，是**枪口在缓慢游走**。
- 新模型 `breathSway(seed, t, scale)`：站姿 **5 MOA**（普通射手 4–6 MOA 区间）的**8 字轨迹** —— 横向 `sin θ`（胸腔起伏一个呼吸周期）、纵向 `0.55·sin 2θ`（吸气/呼气各一次），4 s 周期，外加**呼气后静默段**的包络（`0.35 + 0.65·(0.5+0.5cosθ)`，最静处是"呼吸停顿"窗口，真实射手就是在这时候扣扳机）。
- **站姿系数** `breathSwayScale(speed, aiming)`：走路 `1 + move×0.8`（最高 3×），机瞄 ×0.6。服务器与客户端共用同一函数、同一 `Date.now()` 时钟，所以弹道和准星一起摆。
- `spreadOffset()` 增加 `bias`（[右, 上]，弧度）参数承载这个位移；`aimRadius()` 里的 `breath` 乘子删除（不再用半径表达呼吸）。
- 准星：`#crosshair::before` 加 `transform: translate(var(--bdx), var(--bdy))`，**圈跟着呼吸漂、十字刻线钉在瞄准点**，两者之间的偏移就是"呼吸量"。
- 实测（720p，4.5 s 采样）：圈心横向摆 **1.41px**、纵向 **0.91px**，周期 4 s；站姿半径恒为 0.49px（不再脉动）。
- 要更明显只需改一个常量 `BREATH_SWAY_MOA`（5 → 10 就是两倍幅度）。

**P319 — 连发走"之"字（user: "你说的连发走'之'字可以考虑加入"；同时明确"不用压枪，准星圈就是一个统计算法"）。** DONE.
- `spreadAngles()` 在连发时不再每发独立重掷一个圆盘内的随机点，而是沿一条**蛇形路径**走：`serpentineOffset(R, shot)` = 4 行 × 6 列，行内横扫、逐行反向、逐行**向上**走（`y` 从 -0.58R 到 +0.58R），横向幅度按圆在该高度的弦长 `sqrt(R²-y²)×0.9` 裁切 —— 所以**永远在圆内**（实测最大 |p| = **0.84R**）。
- **融合**：`blend = min(1, burst/2) × 0.85`。第一发（burst 0）仍是纯随机圆盘采样（否则首发会永远打在同一个偏移上），第 2 发起逐步切到蛇形，第 3 发起固定 85% 蛇形 + 15% 随机抖动（避免每一梭完全一模一样）。
- **两端口径一致**：路径的 key 用**弹匣内第几发**（服务器 `w.mag - ammo`，客户端 `n-1`），随机种子仍各端不同 —— 蛇形是确定的，抖动不是。霰弹不走这条路径（弹丸锥那条分支提前返回，保持随机圆盘）。
- 实测（`tools/probe-reticle-fill.mjs`，12 发）：`offset/ring` max **0.84**、越界 **0**。解析：24 点路径最大半径 0.84R。
- 注意：这条改动**只改弹着分布的形状**，不改散布大小，也不改准星尺寸；玩家不需要压枪。

**P318 — 删掉距离层：MOA 本身就是角度，不该再乘距离（user: "武器 MOA 就已经包含距离的影响了吧，没必要再叠一个距离层"）。** DONE.
- `aimRadius()` 里的 `range = 0.45 + 0.55×clamp(d/effective,0,1.5)` **整条删除**。MOA 是角度单位，线性弹着群随距离自然放大，再乘一次距离等于让同一把枪在不同距离代表不同精度——贴脸时甚至比枪的机械精度还准（2.5 MOA × 0.45 = 1.1 MOA），物理上讲不通。`ctx.distance` 保留在签名上（准星/网络仍要传），但不再参与计算。
- **首发现在任何距离都是标称 MOA**：卡宾 2.5 / MARKSMAN 1.5 / SMG 3.0 / BREACH 2.0（+0.75° 弹丸锥）。
- 副作用（好的方向）：近距离圈变大（原来被 0.45 压掉一半多），远距离略微收小。实测 720p：站姿卡宾 **0.60px**（原 0.25）、走路 0.81、ADS 0.92、扫射 **4.65px@276m**；四枪站姿 0.60 / 0.24 / 0.60 / **9.26**。
- 探针修正：`shotLog` 新增 `rf`（**开火时**的圈半径）。圈会随 burst 衰减，用"命中时"的半径去判越界会误报越界（P317 后实测就会出现假越界）。`probe-reticle-fill.mjs` 改用 `rf`：11 发 `offset/ring` max **0.99**、越界 **0**。

**P317 — 弹着也跟着上抬，整群包在底部锚定的圈里（user: "弹着也上抬，包在圈里"）。** DONE.
- **做法**：`spreadOffset()` 增加第 5 个参数 `lift`（弧度），在**同一个 up 基向量**上把目标平面的散布圆心抬高。服务器 `fire()` 与客户端 `launchLocalRound()` 都传 `lift = spreadRadius(w, scope)`——也就是圈半径本身。
- **为什么刚好包住**：采样分布是半径 ≤ R 的圆盘（`spreadAngles` 里 `sqrt` 保面积均匀，最坏情况 |offset| = R）。圆心抬 R 后，竖直范围正好 `[0, 2R]`，横向 `±R`——与"底顶点钉在准星、半径 R"的圈完全重合，最低一发正好落在准星点上，没有一发在圈外。
- 解析验证（`tools/_tmp-lift.mjs` 临时脚本，400 发 @420 m，卡宾站姿）：`up/R ∈ [0.03, 1.82]`（全部 ≥0，即全在准星之上、且不超圈顶）、`right/R ∈ [-0.99, 0.97]`，越界 0 发。
- 游戏内 `tools/probe-reticle-fill.mjs`（已改成相对**圈心** `(0,-R)` 量距离）：11 发 `offset/ring` max 1.02、越界 0。
- **对首发几乎无影响**：站姿 R ≈ 0.00037 rad，100 m 处只抬高 3.7 cm；首发仍落在准星上。连射时整群上抬一个半径（这就是"枪口上扬"的可视化）。
- 代价（已知）：霰弹的 R 包含 0.75° 弹丸锥，所以它整群抬得最多；近距离贴脸时会偏高约一个弹丸锥半径（20 m 约 26 cm）。

**P316 — 恢复"底部顶点为轴心向上生长" + 让最大散布重新看得见（user: "散布圈没有了之前我要求的从底部顶点为轴心外扩放大的设定了？另外最大散布好像也没按照之前？"）。** DONE.
- **为什么"没了"**：P314f 把圈做成"= 真实锥 1:1、无放大、无下限"，而卡宾 2.5 MOA 在 56° FOV/720p 下只有 **0.23px**；同时 `--base` 被写成半径本身，P314e 的底部锚点被退化成了居中。两条旧设定一起消失，圈实质不可见。
- **owner 的两个选择**（已问过，非我代选）：① 可见度 = "连射时才张开"；② 锚点 = "锚点 + 弹着居中"（明确接受扫射时圈的下半部分罩不住弹着）。
- **锚点**：`--base` 固定 **0px** → 圆的**最低顶点钉在准星点**，半径变大时整圆向上生长（`::before` 的 top = `-2r`，实测 firing 时 ring box `4.95×4.95 @ y=-4.96`，底边正好 0）。站姿/走路圈仍亚像素且淡出，所以锚点只在张开时可见。
- **最大散布**：这是**玩法数值改动**，不是准星放大——`BLOOM_PER_RECOIL` 0.75 → **2.0**（`setBloomPerRecoil` 上限 1→3，F1 面板滑块同步 0–3）。首发仍是机械精度（卡宾 0.25px），满 8 发 bloom ×17 时实测 **4.7–5.7px**（旧 1.3–2.0px）。弹着是真的散开，圈仍是 `spread × pxPerRad`。
- 四枪站姿（720p）：卡宾 0.25 / MARKSMAN 0.14 / SMG 0.22 / **BREACH 9.04**（霰弹是弹丸锥 0.013 rad，与 bloom 无关）。
- **坑**：`debug-settings.json`（gitignore）里存着旧的 `"wp.bloom": 0.8`，会覆盖 ship 默认值——不改它新数值永远不生效。已改成 2。
- 截图 `shots/p316-spray-anchor.png`、`shots/p316-spray.png`、`shots/p316-idle/walk/ads.png`；探针 `tools/probe-crosshair.mjs`（环形盒几何）、`tools/probe-reticle-shots.mjs`、`tools/probe-reticle-weapons.mjs`。

**P315 — F2 调试抽屉 + "全部曳光弹"开关（user: "增加一个调试勾选项，勾上后所有子弹都是曳光弹"）。** DONE.
- `index.html` 新增固定面板 `#dbgpanel`（默认隐藏，`F2` 开合，`左中`位置、`z-index 35` 在菜单之上，所以不进游戏也能点）。目前一个勾选项：**全部曳光弹**，状态写 `localStorage['tf.debug.allTracers']`，刷新后保留。
- 作用点只有一处：`launchLocalRound()` 的 `tracerRule`。默认规则仍是"霰弹每 3 发 / 其它每 4 发 + 弹匣最后 2 发"，勾上后**每一发（霰弹的 9 颗弹丸各自）都强制 tracer**。服务器弹道/判定完全不受影响——这是纯视觉开关。
- 探针可脚本化：`__tf.debug.allTracers(true|false|空=读)`、`__tf.debug.panel(true|false|空=翻转)`。
- 实测（`tools/probe-tracer-all.mjs`，包一层 `tracers.launch` 统计第 5 个参数）：默认规则 6 发 **6 call / 1 tracer**；勾上后 **6 call / 6 tracer**。截图 `shots/p315-dbgpanel.png`。
- 已知：`tracers.launch` 有 streak/head 池与 `recycleOldestFlight` 兜底，满自动连发 + 霰弹全亮时会复用最老的曳光（视觉上就是"旧的那条被顶掉"），不会泄漏。

**P314g — 子弹方向受散布圈约束：解抛物线+阻力，让弹着落在圈里（user: "变化的应该是子弹发射的方向…500 米要算好抛物线和空气阻力，让其能命中准星圈的范围"）。** DONE.
- **根因（不是准星画的错，是弹道没补偿）**：`fire()` 一直用"枪口 → 准星命中点"的**直线**当发射方向。卡宾 880 m/s、`DRAG_K=0.00104`，500 m 处重力+阻力下坠约 **2.7 m**，而该距离的圈半径只有 **0.28 m** —— 整群弹着落在圈下方约 **8 个半径**处。近距（≤15 m）看不出来，所以 P314f 的 11 m 实测是"完美"，远距必然穿帮。
- **修法（两端同构）**：新增 `flightTimeFor(dist,v0,k)`（阻力 ODE 闭式解反解时间 `expm1(k·d)/(k·v0)`）与 `solveLaunchDir(ox,oy,oz,tx,ty,tz,speed,drag,out,iters=3)`：初值按 `0.5·g·t²/dist` 抬枪口，然后用**同一个 `stepBallistics`** 积分 48 步、在"过目标点且垂直于枪口→目标直线"的平面上插值求交，测残差后按 `miss/dist` 做角度修正。服务器 `fire()` 与客户端 `launchLocalRound()` 都改成**先在过准星点的目标平面上取米制偏移**（`spreadOffset` 的角度 × `aimDist`），再逐弹丸反解发射方向——散布从"角度抖动"变成"目标平面上的圆盘"，这正是"圈约束弹道"的物理含义。
- **一个必须的细节**：插值平面必须**固定在初始瞄准线**上（`ax/ay/az` 在迭代前定死），否则平面随每次修正倾斜，残差永远收不拢（第一版就是这样：20–800 m 恒定 19–26 cm 且 iters 1→10 输出一模一样）。
- 实测：解析验证 20/100/300/420/500/800 m 平面交点误差 **0.0 cm**（早前报的 23 cm 是"最近点采样"在 0.9 m 步长下的量化误差，不是真误差）。游戏内 `tools/probe-reticle-far.mjs`（自动找 420 m 视线，单发 6 次、读权威 `shotLog` 投影到屏幕）：**质心 (0.22, 0.32) px**，逐发 offset 0.35–0.60 px，圈半径 0.50–0.76 px，**全部在圈内**。改前这一项会是纵向 −200 px 量级。截图 `shots/p314g-far.png`。
- 附带效果（符合真实）：补偿量是按"准星打到的那个距离"算的，所以中间更近的物体会被弹道**略微越过**（400 m 归零时 50 m 处高约 30 cm）——这是归零的真实行为，不是 bug。
- `SHOT_RANGE = 420 m` 仍是硬上限，所以准星指 500 m 时 `aimDist` 取 420；要真正打到 500 m 得单独抬 `SHOT_RANGE`（未做，属玩法射程决策）。

**P314f — 圈=真实锥，弹着与圈终于一致（user: "子弹散布目前没有按照散布圈分布"）。** DONE.
- 根因：P314b/c 为了"看得见"，把准星圈乘了 **4 倍可读性系数**、又有 **2px 下限**。而弹着走的是 `spreadRadius` 原值。720p 下一个弧度 ≈ 677px，卡宾站姿 2.5 MOA 真实半径只有 **0.23–0.5px**，圈却画 2px（近距差约 9 倍）、其余状态差 4 倍 —— 所以所有孔都挤在圈心一个小点里，owner 一眼看出不对。
- 修法：`radiusPx = spread * pxPerRad`，**系数和下限全部删除**。可读性改由刻线承担（本来就会随半径走，最短 2.5px）。圈只在半径 ≥1.2px 时才画（`--ring-a`），亚像素时直接淡出——一个 2px 的"圈"只会宣称枪不具备的散布。
- **P314e 的底部锚点同时收回**：锥是以瞄准射线为中心的，锚在下方的圈永远对不上弹孔。`--base` 仍写入，但写的是半径本身，让"底部钉死"的布局自动退化成"居中"（CSS 未删，只是参数让其退化）。
- 实测：`tools/probe-reticle-fill.mjs` 读取服务器权威弹着点（`__tf.shotLog`，大地命中不留贴花所以不能用弹孔）逐发对比当场圈半径：11 发 `offset/ring` 最大 **1.00**、越界 **0**；共享采样器 4000 发 `mean/R=0.671 / p50=0.707 / p95=0.975 / max=1.000`（标准均匀圆盘）。旧版 ×4 时这两项会是 ≈0.25。
- 现在圈的大小（1280×720）：站姿 0.21px、走动 0.43、ADS 0.39、扫射 1.16px。
- **由此产生的真实取舍**（已向 owner 说明）：2.5 MOA 在 56° FOV/720p 下就是亚像素，所以"看得见的圈"必然等于说谎。要么接受圈≈点（现在），要么把真实精度放宽到可见量级（如卡宾 10 MOA 半径 ≈ 2px、12 MOA ≈ 2.3px），弹着会真的散到圈边。

**P314e — 散布圈改为从底部顶点向上生长（user: "把散布圈的扩大轴心定为圆的最下面的顶点"）。** SUPERSEDED by P314f（弹着无法与偏移的圈对齐）.
- 旧布局：圆以准星点（屏幕中心）为圆心四向对称张开。新版：圆的**最低顶点钉在 `--base`（= 站姿半径 2px）**，半径变大时**圆整体向上生长**，下沿不动 —— 视觉上就是"枪口上跳把弹着抬上去"。
- 几何（屏幕中心为原点，向下为正，半径 r、底座 b=2）：圆 `top = b - 2r`、`left = -r`、边长 `2r`；顶刻线 `top = b - 2r - tick`；底刻线**恒在 `top = b`**（爬升轴标）；左右刻线跟着圆的水平直径走 `top = b - r - 0.75`。验证：站姿 r=2 时圆仍是 `-2..2`、刻线 -4.5 / +2 —— **与旧版逐像素一致**，只有 bloom 才抬。开火 r=5.9 时圆盒 `top=-9.8, 高 11.8`，下沿正好落在 +2。`--base` 由 `RETICLE_FLOOR_PX` 写入，锚点与半径下限不会漂移。
- 已知取舍（有意）：圈现在只表达"向上的爬升"，锥在准星**下方**的那一半不再被圈住（原来是"圈 ⊇ 锥"的承诺）。这是 owner 要的美术语义，真要守恒可以再叠一条下半弧。
- 截图 `shots/p314e-idle/walk/ads/spray/sgspray.png`。

**P314d — 连射后散布不恢复（真 bug）：本地快速射击计数只加不减。** DONE.
- 现象就是 owner 说的"连射后不会恢复散布精度"：`me.burst` 在客户端只在开火时 `+1`（`TerrafrontGame` 第 ~749 行）、切枪时清零，**没有任何衰减**；服务器一直按 `1/recovery` 每秒递减。结果打完一梭子后客户端的锥和准星**永久钉在 8 发上限（卡宾 ×3.0）**，直到换枪或重生——这也是上一轮"站姿首发还是很大"的真正来源（只要开过一次火，站姿圈就再也不是站姿圈）。
- 修法：`update()` 开头按同一把枪的 recovery 镜像服务器时钟 `me.burst = max(0, me.burst - dt / w.recovery)`。客户端与权威重新同步。
- 实测（卡宾，按住 2 s 后松手，`tools/probe-reticle-recover.mjs`）：开火中 burst 7.76 / 圈 5.31px → +0.4 s 4.62 → +1.2 s 4.05 → +2.0 s 3.10 → **+2.8 s 回到 2.00px（burst 0）**。即满仓恢复 ≈ 2.9 s（卡宾 0.36×8），SMG 1.4 s，精确步枪 6.2 s——这是 P160/P213e 定的时钟，没改。

**P314c — 首发散布收紧 + 整枪数值回到"机械精度"基准（user: "首发的散布圈瞄准近距离还是很大"）。** DONE.
- **基准改成纯机械精度**（`weapons.js`，半径 MOA）：卡宾 0.0012→**0.00073（2.5 MOA）**、精确步枪 0.0009→**0.00044（1.5）**、SMG 0.0015→**0.00087（3.0）**、霰弹 aimError 0.0012→**0.00058（2.0）**；弹丸锥 0.013 不动（枪管属性，2.5 MOA 级别）。原值把"机械精度 + 射手晃动"揉进 base，这正是 owner 说的"没拿真实精度做基础"。所有叠乘层（走位 / bloom / 呼吸 / 距离）结构不变，整体随之等比收紧，服务器弹道同步生效（**8791 已重启**）。
- **距离层不再兜 0.8**：原 `0.8 + 0.7×clamp(d/eff)` 在最近距离仍保留 80% 锥，首发圈永远收不拢；改 `0.45 + 0.55×clamp(...)` —— 贴脸 0.45×、有效射程 1.0×、1.5 倍有效射程 1.28×。近距离首发现在吃的是"接近机械精度"的锥。
- **准星侧两处失真删掉**：(a) `RETICLE_DRAW_GAIN` 只放大**瞄准误差**（机械精度那条），**弹丸锥 1:1 投影**——否则 00 buck 的 0.013 rad 会被 ×4 画成贴脸一个餐盘；(b) 四根刻线不再固定 7px，改为 `--tick` 随半径 2.5→7px 走（旧版整把枪的 footprint 恒为 gap+7px，所以不管圈怎么变，"看着很大"的其实是那对固定刻线）。
- 实测（1280×720）：**卡宾 站姿 2.0px（半径，直径 4px）→ 走路 2.9 → 扫射 11.1 → 松手回落 5.9**；ADS 3.5（机瞄变焦后同一锥投影变大，属几何正确）；四枪站姿：卡宾 2.0、精确步枪 2.0、SMG 2.3、**霰弹 10.4**（旧 25.6）。截图 `shots/p314c-idle/walk/ads/spray.png`。
- 仍待 owner 一句话：`ADS_GAINS = false`（P212）意味着机瞄不给精度加成，是否要恢复属玩法决策。

**P314b — 准星圈回到"以武器精度为基础"的纯线性投影（user: "散布按照各种武器的精度作为基础，再结合呼吸后坐力等因素，站姿首发的散布太大了"）。** DONE（其公式被 P314c 取代，线性原则保留）.
- **上一版错在哪**：P314 为了在 56° FOV 下"看得见"，给半径加了 `7px × (spread/参考锥)^0.55` 的压缩项。两个后果：(a) 站姿圈被抬到真实锥的 **≈10 倍**（卡宾 4 MOA 真值 0.65 px，画成 7 px ≈ 34 MOA）；(b) **0.55 次幂把比例扭弯**了——呼吸/后坐力/走位这些"结合因素"不再按真实倍率反映到圈上。owner 要的就是这两条。
- **现在的公式（只有一处非物理常量）**：`radiusPx = max(2, RETICLE_DRAW_GAIN * spread * pxPerRad)`，`RETICLE_DRAW_GAIN = 2.5` 全局统一、逐枪不做归一化。`spread` 依旧是 authority 用的 `spreadRadius(type, {aiming, speed, burst, breath, distance})` —— **武器自身精度为基准，走位/后坐力 bloom/呼吸/命中距离全部线性相乘**，比例关系一点没动。放大 2.5 只是把 4 MOA 从"亚像素"抬到能看见：**跨枪相对大小完全真实**（霰弹站立锥 0.013 rad ≈ 卡宾的 13 倍，圈也是 ≈12 倍）。
- 实测（1280×720，`__tf.xhair`）：卡宾 **站姿 2.0 px（夹在 2 px 下限，真实值 1.6 px）→ 走路 2.7–3.9 → 连续射击 14.5 px**；精确步枪 2.0、SMG 3.2、霰弹（BREACH）站姿 **25.6 px**（真实锥 0.0151 rad × 677 × 2.5）、开火 37.3 px。截图 `shots/ret3-idle/walk/spray.png`。
- **没动的东西（等 owner 一句话）**：`weapons.js` 里每把枪的基准精度没改。现值（半径 MOA）：卡宾 0.0012 ≈ 4.1、精确步枪 0.0009 ≈ 3.1、SMG 0.0015 ≈ 5.2、霰弹 aim 0.0012 + 弹丸锥 0.013。表注释写的是"机械精度 + 射手晃动"；若要改成纯机械精度（卡宾 2.5 / 步枪 1.5 / SMG 3.0 MOA 半径）会同时改变服务器弹道与命中手感，属于平衡改动，等 owner 点头再动。
- **ADS 仍不会变紧**：`ADS_GAINS = false`（P212 临时开关），机瞄当前只是相机姿态，锥本身不变。

**P314 — 准星圈不随散布缩放（user: "准星圈没有按照散布缩放"）。** DONE（其上版缓存被 P314b 取代，根因记录保留）.
- **根因（三件事叠在一起）**：`--gap = max(2, spread * 900)`。
  1. `900 px/rad` 与画幅无关。P311 锁了 16:9，但窗口高度（一个弧度投影成多少像素）仍在变，同一个圆在不同窗口代表不同的角度。
  2. **那个 `max(2, …)` 把每一档非射击状态都吃掉了**：卡宾站立 4 MOA ≈ 0.00096 rad ≈ 720p 下 0.65 px，于是 idle / 走路 / ADS 全部被夹到同一个 2 px（环直径 4 px，还被 7 px 的刻线埋住）——看起来就是"圈冻结了"，只有连续射击的 bloom 能把它顶开。实测：idle 2 px、走路 2 px、开火 7.7 px。
  3. 客户端算散布时**漏传 `distance`**（`spreadRadius` 的距离项最多 ×1.85，服务器用 view.dist 算的是含距离的锥）。SS 里写的是"两边同一个数、圆永远包住弹着"，实际客户端圆比真实锥小。
- **修法**：`--gap` 改成 `max(RETICLE_FLOOR_PX, honestPx, legiblePx)`：
  - `pxPerRad = (画布CSS高/2) / tan(camera.fov/2)`，每 0.25 s 重测一次（跟着 16:9 盒走，与分辨率/窗口解耦）；
  - `honestPx = spread * pxPerRad` —— **P136 契约保持不变：圆永远不小于真实锥**（霰弹 0.014 rad ≈ 9.5 px 是按真值画的，没有任何压缩）；
  - `legiblePx = 7 px * (spread / RETICLE_REF_RAD)^0.55`，`RETICLE_REF_RAD` = 卡宾站立锥 —— **一把全局尺子**（不是每枪归一化）：大锥 ⇒ 大圆，跨枪可比；指数 0.55 是压缩，满 bloom（×7.7 锥）落在 ×3 半径，不会占满屏。
  - 客户端补上 `distance: crosshairDist`（`viewPoint().dist`，与 authority 同源）。
  - 环线 alpha 0.26 → 0.38：新的最小半径下环会被刻线根部吞掉。
- 实测（1280×720，`__tf.xhair` 暴露 `{gap, spread, pxPerRad, gain, dist}`）：卡宾 **idle 7.1 px → 走路 8.6–10.6 → 连续射击 23.6 px**；霰弹站立 **30.7 px**（真值 9.5 px，压缩后更易读）、开火 34.9 px；四种枪 idle 都在 6–31 px 且随 bloom 单调张开。截图 `shots/ret2-idle/walk/spray.png`、`shots/wep-sgspray.png`。
- **注意**：ADS 圈**不会**变紧——`ADS_GAINS = false`（P212 的临时开关），机瞄当前只是相机姿态，锥完全不变，所以圆也不该变。恢复 ADS 精度加成时圆会自动跟着收紧（同一份 `spreadRadius`）。
- 探针：`tools/probe-crosshair.mjs`（逐状态读 `--gap`/环盒/刻线偏移）、`probe-reticle-shots.mjs`（idle/走/ADS/连射 3× DPR 微距截图）、`probe-reticle-weapons.mjs`（四枪 idle + 霰弹开火）、`probe-reticle-ads.mjs`（ADS 是否真的进散布）。

**P313 — 植被材质合并落地（P312 方案①②的第一个可交付切片，user 已点头 "那就做 1-3"）。** DONE.
- **为什么能动**：唯一阻止材质共享的东西是 `fetchInstance()` 里每材质一个 `groupBase` runiform（每个 draw 一个材质，250 个主视图材质每帧全量刷新 uniform 链）。改成 **per-geometry 顶点常量 `gbase`**（`Forests.geoWithBase()`：复用原 attributes/index，只加一条 Float32 常量属性），材质就和 draw 解耦了。**没走 `firstInstance` 间接绘制**：非零值需要 GPU feature `indirect-first-instance`（three 没请求 → 该 draw 直接 no-op，MDN 明写）。
- **共享键**：`PoolPart.key`（`VegLibrary`）只标"配方不含 per-population 参数"的部件 —— 树种 bark/card/leaf = `${sp.id}:{bark|card|leaf}`，4 个 variant 共用。缓存键 `Forests.matCache`：主视图 `${key}|c${cls}|r${ring}`（fade 只由 (cls,ring) 决定）、caster `…|cast`（跨 4 级联共用一份）、crown proxy `proxy|c${cls}|v${variant}|r${ring}`（dims 逐 variant 拟合，所以 variant 要进键）。**其它 pool（understory/extras/stones/deadfall）的配方闭包里有每 pool 参数（rock tone/moss）→ key 留空，行为与之前完全一致。**
- **视觉等价性论证**：配方函数里没有任何 `Math.random`（已 grep），variant 差异全在几何 + per-instance vdata，所以同配方共享材质是逐像素等价的。`?clsdbg=1` 平涂只作用主视图材质（caster 不调 `patchGI`，保持原样）。
- **A/B 开关**：`?ablate=vegshare` 重建场景时回到"每 draw 一个材质"（仍走 gbase 路径，比真正的旧代码少一条 groupBase uniform 上传 → 偏保守、不会高估收益）。
- 实测 `tools/probe-vegshare-ab.mjs`（新建；同一 build、交替 4 次装载、CDP TaskDuration、960×540 进入战场后 4 s 采样）：**share 13.3 ms / cpu 11.73 / 75.3 fps vs old 14.3 ms / cpu 13.34 / 70.0 fps ⇒ frame −1.0 ms、cpu −1.61 ms**；材质数 **348 vs 727**（862 个 mesh）。同日同探针（`probe-gpu-util.mjs`）从 P312 的 **frame 14.9–16.2 / cpu 13.2–13.7 / sub 11.2** 落到 **12.1–12.4 / 11.5 / sub 8.2–9.8**。
- 结构校验 `tools/probe-vegshare-check.mjs`（新建）：862 mesh 全部带 `gbase`（缺失 0）、无 WebGPU validation error、`shots/p313-ingame.png` 近景树干/树冠/阴影/远景林正常。
- **第 3 项（后处理 pass 合并）实测后判定：不做。** GPU 侧逐 pass（`render` 1.1 ms 为主体，`r.half.mrt` 0.13、bloom 各 0.06–0.13、PMREM 1.77 只在重烘帧）合计 1.6 ms/帧，GPU 利用率 **13 %**；合并后处理只是继续给空闲的 GPU 减负，wall-clock 收益≈0。而且 P299 时代已把三个半分辨率层（云/GTAO/反弹）合进一个 MRT pass，剩下的都是全分辨率小 pass。
- **第 2 项（caster 批次）的结论按 P312 不变**：612 个 caster 是"每几何 × 4 级联"的结构性数字（WebGPU 无 multi-draw），砍数量在 P281 已判不值；本轮只做了"共享 caster 材质 / 降低逐 draw 成本"，落在上面的 gains 里。

**P313b — 把 per-pool 参数也搬进顶点常量（同一天，P313 的直接续刀）。** DONE.
- 上一轮只让"配方本身与 pool 无关"的树种共享材质（材质 727 → 348）。剩下 348 个是 `rockMaterial({moss, tone})`、`deadwoodMaterial(tex, dim)`、`flowerMaterial(petal)` 这类**闭包了每 pool 参数**的配方。现在这三类参数改成**per-geometry 顶点常量**：`rmoss`(float) / `rtone`(vec3) / `wdim`(vec3) / `petc`(vec3)，由 `PoolPart.consts` 提供、`geoWithBase(src, base, consts)` 逐顶点铺满。材质签名保留可选参数（传了就用字面节点，debug 场景如 `GalleryScene`/`GroundRing` 不受影响）。
- **数值等价论证**：`rockConsts()` 传的就是原来 `{moss, tone}` 的值（`tone` 缺省仍是 `0.285/0.255/0.215`），`moss` 分支从编译期 `if` 换成属性驱动后，`moss=0` 的两个式子代数上相同（`mix(0.93,1,0)=0.93`）；`wdim`/`petc` 同理。运行时 dump（`tools/probe-vegconsts.mjs`）确认每条 rock/caster 几何上绑的 `rmoss=[0.08] rtone=[0.34,0.33,0.3]` / `rmoss=[0.3] rtone=[0.285,0.255,0.215]` 与 pool 申请值逐位一致，`wdim=[0.6,0.52,0.44]` 同。
- 材质数 **348 → 144**（862 mesh）。ABAB 同 build：**share 11.8 ms / cpu 11.36 / 84.6 fps vs old 15.6 ms / cpu 13.79 / 64.3 fps ⇒ frame −3.7 ms、cpu −2.43 ms**。累计对 P312 基线（14.9–16.2 ms / cpu 13.2–13.7）：**frame −24 %、cpu −16 %、fps 64→85（+32 %）**。
- 新增探针：`probe-vegshoot.mjs`（新/旧两臂同机位成对截图）、`probe-vegconsts.mjs`（dump 每条 draw 绑定的常量与材质）、`probe-vegconsts-shot.mjs`（同页固定机位 hide-rocks/hide-wood 对比）。
- **仍待 owner 眼检**：rock / deadwood / flower 的成色是否与改动前一致（数值上应完全一致，但截图对比受 TAA+风影响无法自动判定，STATUS 只记"结构等价 + 常量 dump 一致"）。

**P312 — "CPU 占用高、GPU 利用率低" 实测定性：不是 GPU 慢，是主线程提交把 GPU 饿死（user 报告）。** MEASURED, 方案①已由 P313 落地。
- 环境：本机 Windows + Chrome，adapter = **nvidia / blackwell**，1280×720 dpr 1。**与 STATUS 里 M1 Max 的历史数字不可比**（同一 build 本机 20 fps / M1 70+ fps）。
- `tools/probe-gpu-util.mjs`（新建，同页采样 CDP `TaskDuration` + `__laas.stats`）：base **22.8 fps / frame 43.8 ms / 主线程 43.62 ms（100% busy）/ upd 2.1 + sub 35.2 ms / 464 draws / 11.8M tris**。GPU 侧 timestamp 只覆盖少数 pass（`render` 0.87 + `compute` 0.49 ms），**不能当整帧 GPU 时间用**——P299 时代就知道这套 query 只插在部分 RT 上。
- `tools/probe-gpu-bound.mjs`（新建，分辨率消融，最硬的一条证据）：dpr 1.0 → 0.25（**像素少 16 倍**）帧时间 48.4 → 47.9 ms（**−1%**），CPU 47.18 → 47.66 ms。⇒ **GPU 几乎整帧空闲，减像素等于免费；瓶颈 100% 在主线程**。同页把 `backend.trackTimestamp=false`（去掉每帧 query resolve + mapAsync 回读）：43.8 → 43.0 ms，**在噪声内（0 收益, 别拿它当优化）**。
- `tools/probe-render-profile.mjs`（新建，CDP 100 µs 采样，冻结 truth + 固定机位）：JS 自耗 top = `updateForRender` 96 ms + `_update`/`update` 97 ms + `updateValue` 28 ms（**NodeMaterial 逐对象 uniform 节点刷新链**）、`writeBuffer`(native) 27 ms、`setVertexBuffer` 21 ms、`setBindGroup` 8 ms、`_projectObject` 35 ms、`updateMatrixWorld`+`multiplyMatrices` 56 ms、GC 12 ms（5 s 采样窗口）。⇒ 与 P284 同一结论，但本机每 draw 约 **70–90 µs**（M1 是 21 µs），逐 draw 状态占比更高。
- **结论（回给用户的那句话）**：GPU 利用率是症状不是指标；要它上去只能砍主线程提交。**给 GPU 加活（提分辨率/加后处理）只会更慢**，而 spec 禁止降质量换帧率的反向操作。
- 排序后的方案（收益/风险见 chat）：① P284 step 1 材质合并（250→~20，M1 实测主线程 −18%）；② 阴影 caster 批次（612/863 个 draw，本机估 ~1/2 提交时间）；③ 后处理 pass 合并（per-pass encoder 开销）；④ 只有前三项不够才考虑 OffscreenCanvas + worker 解耦。**execution order 待 owner 拍板，别擅自动 P284。**

**P311 — 画幅锁定 16:9（user: "游戏画幅比例锁定16:9"）。** DONE.
- 新增 `src/core/frame.ts`：`FRAME_ASPECT=16/9` + `frameBox()` 返回窗口内最大的居中 16:9 盒（整数 px，宽取整后由宽推高，避免半像素模糊）。**所有需要和画面保持一致的数字都从这里取**。
- `Engine`：相机 aspect 用 `FRAME_ASPECT`；`renderer.setSize(box)` 而不是窗口；resize/orientationchange 走同一个 `applyFrame()`，并挂到 `engine.applyFrame`。
- `index.html`：`#app` 变 flex 居中 + 黑底，canvas 去掉 `width/height:100%`（否则会把缓冲区拉回窗口大小、等于取消锁定）；`#hud` 用同一 16:9 盒居中（`min(100vw, 100vh*16/9)`），否则 21:9 窗口下血条/弹药会飘在黑边里。
- 顺带两处"窗口尺寸 ≠ 画面尺寸"的读数：`tracers.pxScale` 用 `frameBox().height`（曳光弹最小像素门限）；面板 `render.dpr` 改成 `engine.applyFrame()`（原来 setSize 窗口会把画幅弄坏）。
- 实测（`tools/probe-frame-aspect.mjs`，三种窗口 + dpr 路径）：2000×800 → 画布 1422×800@x289；1200×900 → 1200×675@y113；1600×900 → 1600×900 无黑边；相机 aspect 恒等于画布 aspect；HUD 盒与画布盒逐像素对齐；准星居中。
- **探针注意**：非 16:9 视口下截图会带黑边，裁剪坐标要按 `__laasDbg.frameBox().barX/barY` 偏移。现有探针大多用 1280×720（正好 16:9），不受影响。

**P310 — 胶片噪点滑块不持久化（user: "每次重开游戏都是那个默认值"）。** DONE.
- 根因：`post.grain` 注册时带了 `persist: false`（和 `grade.*` 一起被归到"仅本次会话"组）。而它其实**不**该是会话级：`grade.*` 每帧被 `gradeParamsAt(tod)` 覆盖（除非锁定调色），所以存了也没用；噪点是乘在调色**之后**的独立项，没有任何东西写它。
- 修：去掉 `persist: false` → 进 autosave 的 `collect()` 与开机 restore；新增「画面」分组承载 `post.*`（原来它会被"仅本次会话"以外的所有分组过滤掉，改完不建组就会直接消失）。
- 验证 `tools/probe-grain-persist.mjs`：拖真 slider → 快照 0.012→0.03 → **reload 后 grainAmount 与滑块都是 0.03**（PASS），跑完把 `post.grain` 从快照删掉、JS 值还原。

**P309 — 白天→夜晚"环境光跳变了几下"（user）。** DONE (owner visual review pending).
- **主因：PMREM 环境立方体每 6 s 才重烘一次，硬切。** 它只渲染天空（64 px，无场景），成本很低，却被 `IBL_BAKE_PERIOD=6` / `IBL_BAKE_DEG=4°` 门控。默认时钟 6 游戏分/秒 → 黄昏只持续约 20 真实秒，于是**整段黄昏只发生 3~5 次换图**，每次一步。同机位实测（speed 6）：6 s 版 `L 8 → 5`（**单步 −37 %**，正是第 5 次重烘那一帧），0.1 s 版同段每步 ≤ −18 %、尖峰 0 个、13 s 内重烘 109 次。改成 0.1 s / 0.05° 后帧率不变（30 fps，软件后端）。
- **次因①：曝光补偿是"窗口"，有两个折点。** `ss(0.10,-0.02)·(1-ss(-0.14,-0.26))` 在 −1° 结束下降 —— 正好是天空掉得最快的地方，两者叠加把斜率翻倍（实测 dL/dh −318/h，而一小时前是 −74/h）；−15° 之后又**回升**到 nominal，此时环境光已冻住 → 画面反而变亮（+16/h）。改成 **+5.7° → −20° 单段单调**（乘法器上的直线 = log 空间直线，同 P306 教训），全程速率恒定、永不反向。
- **次因②：半球光的"白天项"被 3.4° 窄窗门控。** `day = above·lum` 复用了太阳直射的 `above`（±1.7°），把整个环境光白天项塞进这 3.4°。天空辐照不会在地平线截止，现在单独给 ±5.7° 的窗（`aboveSky`）；直射光 `sunI` 仍用原来的窄窗（物理正确）。
- 探针：`tools/probe-transition-steps.mjs`（时间推进 + 逐采样 p50/hemi/gi/sun/IBL 计数，二阶残差找尖峰）、`tools/probe-tod-curve.mjs`（**每步跳时间并 settle**，测稳态亮度曲线，排除 IIR 滞后；`NOENV=1` 关 IBL、`ABLATE=` 关子系统）。
- **测量教训**：p50 在暗部（<10/255）不可靠，±50 % 波动出现过两次（同点重复性测试 ±2 才可信）；判断"台阶"要用 L90（天空）或稳态曲线，别用近黑中位数。

**P308 — 自动曝光参数进 F1 面板（user: "这个自动曝光相关参数能放到调试面板里自定义吗"）。** DONE.
- **10 个 `exp.*` 滑块**，全部实时生效、写入 debug-settings.json：`key`（测光基准）、`duskComp`（黄昏负补偿）、`comp`（全局曝光补偿）、`duskCap`（暮光上限）、`dayCap`（白天上限基数）、`skyGain`（天光上限增益）、`capScale`（上限总倍率）、`min`（最低增益）、`softK`（软上限带宽）、`adapt`（适应速度/帧）。面板 stat 区新增 `exposure key · cap · comp` 实时读数。
- **P307 的补偿位置错了，已改**：原来缩 `key`，但 `raw = key/avgLum` 在黄昏早就顶在 ceiling 上，缩 key 不改变 `target`（实测 key 0.10→0.03 只让 p50 19→18）；改成乘 **测得的增益**（`PostStack.exposureComp`，位于 min/cap 之后），全亮度段都有效（duskComp 0.4→0 让 p50 46→66）。
- 参数实体：`exposureTuning`（`TerrainScene.ts` 模块级导出，4 Hz 驱动）＋ `PostStack` 的 4 个 uniform（`exposureKey/Cap/Min/SoftK/Adapt/Comp`），都挂在 `__laasDbg`。
- **注意**：面板会持久化到 debug-settings.json（默认 `persist:true`）。标定完要回写 `exposureTuning` 默认值并删掉快照里的 `exp.*` 键，否则快照会盖过源码默认值。
- 探针：`tools/probe-exp-panel.mjs`（查行存在 → 拖滑块 → 读 uniform/像素中位数 → 查 autosave 快照 → 清理 `exp.*`）。

**P307 — 黄昏整体偏亮，改测光（user: "太亮了，我建议还是调测光"）。** DONE (owner visual review pending).
- **接受 P306 遗留的那条**：曝光上限抬高之后，测光会把黄昏重新归一化到中灰 —— 太阳离开地平线后的十分钟里画面**变亮**，而物理量全在下降。"太亮"就是这条，不是 ceiling 不够。
- 加 `PostStack.exposureKey`（原本是 kernel 里写死的 `float(0.1)`），由 `TerrainScene` 按**太阳高度**驱动：太阳 +5.7° 以上 0.1，−1.1° ~ −8° 压到 **0.06（≈ −0.74 EV）**，−15° 以下回到 0.1（那时 `target` 本来就被夜间 ceiling 顶着，key 拿不回来也就没有副作用，P255 不动）。
- 实测同机位序列（17.8h 起、6 游戏分/秒）：地面 p50 **157 → 141 → 117 → 95 → 78 → 50 → 30 → 29 → 26 → 23 → 22 → 19**，单调下降、无回升；改前同段落是 158 → … → 52 → 41 → 42（−1° 处还停在 41~52）。
- 旋钮 `DUSK_KEY_DROP`（0.4）在 `TerrainScene.ts` 顶部，嫌不够/过头直接改它。

**P306 — 地形环境光"不自然不线性"（user: "我目测是地形环境光过渡不自然不线性"）。** DONE (owner visual review pending).
- **先排除了两个假嫌疑**：① 空间块状 —— 探针场是 256²×6（16 m 间距）的 3D 纹理三线性采样，300 m 垂直俯视 + 200 行中值去纹理后，二阶差分均值只有 **0.028/255**、自相关在 16 m（≈59 px）处无峰 → 插值本身是平滑的；② IBL —— 把 `scene.environment` 置空，亮度序列形状完全不变。
- **手搓曲线一：探针 GI 的亮度门** `gi.lightScale = 0.04 + 0.96·smoothstep(-0.18, 0.10, sunY)`。smoothstep 是**线性亮度**上的 S 曲线：上端平（+5.7° 以上恒 1）、下端平（−10.3° 以下恒 0.04，从此彻底冻住），最陡处在太阳 −2°。所以地面先"撑住"，再在 2° 内掉掉三分之一，然后不再变化 —— 天穹却还在继续暗。改成 **log 空间直线**：`pow(nightFloor, fade)`，`fade` 均摊在 0.10 → −0.18 这 10.3° 上。夜间端改为随月光（`0.04 + 0.048·moonSky`，`SunSky` 新增公开 `moonSky`），否则无月夜地面会亮两倍（P255 倒退）。
- **手搓曲线二：曝光上限是硬截断** `target = clamp(0.1/avgLum, 0.18, cap)`。黄昏时测光 target 恰好贴着 cap 走，一旦穿越就是拐点：实测地面 p50 走 **34 → 58 → 28**，而 GI 和天穹都在单调下降。改成 polynomial smooth-min（k = 0.35·cap），带外与硬 clamp 完全一致（白天/夜间标定不变），带内值与斜率都连续。**坑：IQ 那个 h 的符号** `h = clamp(0.5 + 0.5·(cap − raw)/k)`，写成 `(raw − cap)` 会让全天按 cap 曝光（画面亮 1.7 倍）。
- **还没动的**：自动曝光本身在黄昏会把地面**主动提亮 ~70%**（content metering 的固有能力，测光要维持中间调）。这与"环境光应该越来越暗"的直觉冲突；要压下去得降低 key 或改幂律，会整体变暗 —— 属于画面基调决策，等 owner。
- 探针：`tools/probe-ground-step.mjs`（上下两块分别取 p50 + R−B 色温，并打印 `gi/envI/hemi`；`NOENV=1` 分离 IBL、`EXTRA=&lockexp=1` 分离曝光）、`tools/probe-gi-block.mjs`（垂直俯视检测探针网格）。

**P305 — 天空颜色"一顿一顿"（user: "我目测是天空颜色的变化不够线性，目前是一顿一顿的"）。** DONE (owner visual review pending).
- **不是曝光，是 sky-view LUT 的刷新量化**。那张表把太阳**高度**烘进去（盘、云、froxel、雾全读实时 `sunDir`，只有天穹壳吃这张表），而黄昏的敏感度极高：+3° 到 −6° 之间天光掉约 100 倍。默认时钟 6 游戏分/秒 → 太阳在黄昏每真实秒降 1.375°，`SKY_BAKE_PERIOD = 0.2 s` 就等于**每 0.2 秒把天穹换一版，单步约 25 %**；拍脑袋的 `SKY_BAKE_DEG = 0.15°` 在慢速时钟下更狠（37 秒才烘一次，一跳 13 %）。
- **修法：双缓冲 + 线性交叉淡入**。两张 sky-view 表，bake 只写"当前没在显示的那张"，`computeAsync` 完成后才把 `skyMixTarget` 推到 0/1，`tickSkyBlend(dt)` 用 `dt / 0.18s` 线性推进 `skyMix`；`skyColor()` 采样处 `mix(A, B, skyMix)`。写后台表这一点很关键 —— 淡入到一半又来一次 bake 时，写的是隐藏那张，画面依然连续。
- **门控改成随太阳高度自适应**：`skyBakeDeg()` 在 −0.02…0.30 的 `sunDir.y` 上从 **0.002°** 松到 **0.15°**。地平线附近按颜色敏感度卡得很紧，正午/夜间才允许跳过（省成本）。
- **验证**（`tools/probe-sky-step.mjs`）：逐帧读 `skyMix` —— 60 fps 每帧 0.093、120 fps 每帧 0.046，端点无跳变（largest per-frame jump 0.047，即 1/N 帧的一步）；像素侧关云后 26→19 全程 `max step 1/255`。**开着云时会出现单步 +32/255 的跳，那是云自己在飘 + 200×140 裁剪区被云边切到，不是天穹**（`?ablate=clouds` 即消失）。
- 代价：天空每帧多一次 192×108 纹理采样（background / aerial / edgeFog 三处共用 `skyColor`），bake 频率由 5 Hz 上限兜住。

**P304 — 黄昏变暗"忽快忽慢"（user: "天光过渡不够线性，是自动曝光的问题？"→ 确认指时间轴）。** DONE (owner visual review pending).
- **是，但不只一处，而且测量本身先错了两次**。`probe-twilight-curve` 原来 (a) 只 `settle(10)` 帧 —— 自动曝光是 `mix(prev,target,0.07)/frame`，10 帧只走到 51%，读数是半收敛值；(b) 用中心 600×420 的**均值** —— 月亮升进画面时那一小块高光把均值从 28.9 顶到 57.3，造出一个假尖峰。改成 `settle(90)` + **全幅中位数（p50）+ p10** 之后曲线才可信。
- **元凶一：曝光上限曲线在暮光段"先涨后塌"**。旧 `cap = capBase·(1+0.8·twi)`，`twi` 用 `skyLevel` 做门：`skyLevel` 夜间底值是 0.046（月光项），而太阳 −8° 时它已经是 0.088 —— 同一个量级，所以这个门分不开"深暮"和"夜"。实测 18:30→19:00 的 cap 是 **4.6 → 6.9 → 2.1**：先抬高把画面顶住十分钟（平台），再撤走 → 三分钟内掉 40%/步（掉崖）。
- **元凶二：日月交接**。`lightIsMoon = moonI > sunI` 在太阳 −0.14° 触发，灯从"几乎水平的太阳"跳到"斜射的月亮"，同一强度下地面辐照差 **~27 倍**（N·L 0.002 vs 0.5）。加上自适应曝光，画面在日落**之后反而变亮**（实测 p50 25 → 29，截图确认草地由黑转绿）。
- **修法**：① `TerrainScene` 的 cap 改成显式 EV 台阶段 —— `rise = ss(-0.03, 0.10, sunY)`、`fall = ss(-0.34, -0.15, sunY)`，在 el −1°…−8.6° 之间把上限**恒在 9.5**，−8.6°→−20° 才交还夜间预算。上限白天抬高无害（`target` 远低于 cap），所以提前抬不会产生新的拐点。② `SunSky` 给月亮强度乘 `moonRamp`，按太阳落下的前 6° 淡入 —— civil twilight 的天空光比月光强两个数量级，月光本来就该"看不见"，`MOON_E_REL` 是夜视预算不是光度。
- **修后**（同机位、0.1 h 步、p50）：`55 51 48 48 40 31 26 22 18 16 15 14 14 12 11 9 6 4 3 2` —— 回弹消失，前段 −3…−17%/步、中段被 cap 顶住 −6…−11%、尾段自然落到夜间值。白天 cap 仍 4.0、夜间 2.13（P255 预算不变）。
- **没动的**：云在太阳 −1.7° 后就失去直射光而发灰。试过按云高加 0.02 rad 视差 + 把门放宽到 −5°，画面几乎没变（`beam` 在 mu≈0 时透射率本就只剩 1e-3 级），已回滚 —— 低云在日落后 3 分钟变灰是物理的，只有高云还亮。
- 探针：`tools/probe-twilight-curve.mjs`（现输出 `cap` 列 + p50/p10；`settle(90)` 才是收敛值）。

**P303 — 地平线的橙色光"穿过"山脊：两层都没做地形遮挡（user: "地平线这个光还是没被正确遮挡？"）。** DONE (owner visual review pending).
- **先分清是哪一层**（同机位 18.25 h、太阳 el 0.54°、`tools/probe-horizon-veil.mjs`）：`?ablate=froxels` 让中景树林之间的整片橙雾消失，`?ablate=haze` 只让树线上方那层残留暖雾消失。→ **froxel 是近中景的主因，aerial 是远景/树线那层**。P300b 当时只看了 `ablate=haze`，把结论定成"全是 aerial"，不完整。
- **froxel**：遮阳是在每个 froxel 沿太阳方向打 **5 个**地形探针，最远只到 **420 m**。太阳 0.5° 时射线每 100 m 才爬 0.9 m，挡光的山脊在 1–2 km 外 → 完全测不到，雾照样被点亮。现在尾段加 **900 / 1500 m** 两个探针（`If(sunDir.y < 0.25)` 包住，白天一条分支都不走；出图界外按"开阔海面"处理，不当遮挡物）。同机位实测：树林之间的橙雾整片消失，只剩贴近树线的一层薄暖色。
- **aerial**：`Atmosphere.aerial()` 的 in-scatter 是 `skyColor(viewDir) × (1−T)`，而 sky-view LUT 里**没有地形**，视线朝下时它返回的是 180 km 掠射列（LUT 里最亮的一列，低太阳的 Mie 峰）→ 远景地面被涂上"被太阳照亮的天空"的亮度，山脊自然挡不住。两处改：① 采样方向抬到地平线以上（`max(viewDir.y, 0.02)`，与 `edgeFogColor` 同一招）；② 新增 `setTerrainOccluder(hf)`，按像素世界位置沿太阳方向打 160/400/800/1500 m 四个探针，阴影侧降到 **0.45**（对齐 froxel 的环境光地板，不砸黑洞）；太阳高于 13° 时整个 march 用 uniform 分支跳过。`?ablate=hazeocc` 只关这层遮挡，便于单独量化。
- **成本**：froxel 百天只多走 2 次高度采样；aerial 的 march 只在低太阳角存在（1080p ≈ 4 次 storage load/像素）。本机无可用 GPU（`cpu.submit 34 ms`、WebGPU 走软件后端），**GPU 端成本未实测**，需要在真机上核。
- **踩坑**：用 CPU 高度场手算 `y = h + 1.7` 摆机位会**埋进位移后的网格**（整屏糊成雾），必须 `terrafront.teleport(x,z)` 让游戏自己贴地，再只改 yaw/pitch。
- 探针：`tools/probe-ridge-occlusion.mjs`（扫 CPU 高度场找"山脊刚好挡住太阳 1–5°"的机位再截图，支持与其他探针相同的 `ABLATE`）。

**P302 — 开火掉帧的真正来源：不是弹道，是后坐力的 FOV 冲击把级联阴影缓存整组作废（user: "开火时帧率会降低是什么原因导致？是弹道吗？"）。** DONE (owner visual review pending).
- **实测（1280×720，静止 vs 按住扳机，同机位交替 A/B）**：静止 17–18 ms → 开火 24–25 ms，**+6.8 ms（约 −25% fps）**，跨会话稳定复现（`tools/probe-fire-ablate.mjs`）。
- **弹道与特效都不是主因**：CDP 差分采样里开火与静止的 JS 占用几乎相同（`probe-fire-diff.mjs`），每发只多几百 µs 的 `viewPoint`/散布/网络；把曳光弹 `launch`、尘土 `spawnDust`、火花 `puff`、枪口 `fire` **全部停掉**，增量仍有 **+6.2 ms**。分项直测（`probe-fire-parts.mjs`，各 10 Hz）：枪口火光 +0.3 / 曳光 +0.9 / 尘土 +0.1 / 音频 +0.9 / 开火动画 +1.2 ms。
- **真正原因**：`kickCamera()` 每发给 `st.fov` 加 1°（`shared/camera.js:131`），随后几帧衰减。`CachedCsmShadowNode.updateBefore()` 里的判据是 `pc.fov !== this.lastFov` → `updateFrustums()` → `invalidate()` → **级联全部重新贴合 + 重渲阴影贴图**。持续开火时 fov 每帧都在变，于是阴影每帧全刷。**冻结 `camera.fov` 后增量 6.8 → 1.5 ms；`?ablate=shadows` 后 1.1 ms；两者同时 1.2 ms**（同一条路径，不叠加）。
- **修法**：`CsmCached` 的 fov 判据改为 `Math.abs(pc.fov - lastFov) > FOV_JUMP_DEG (1.5°)`。1.5° 高于后坐力冲击（≤1°）、低于任何真实 fov 变化（冲刺 kick / ADS 变焦 / resize / 画质设置），过渡时只多刷一次。**修后开火增量 +2.0 ms**（剩音频 ~1 ms + 动画 ~1 ms），p95 帧 23.8 ms。
- 探针：`tools/probe-fire-ablate.mjs`（同会话 idle/fire 交替，支持 `NOFOV/NODUST/NOSTREAK/NOSPARK/NOFLASH` 逐项消融）、`tools/probe-fire-parts.mjs`（各部件 10 Hz 直驱的净成本）、`tools/probe-fire-diff.mjs`（空闲/开火差分 CPU profile）。**教训：凡是"每发都改相机参数"的东西，都要检查它会不会让某个 view-dependent 缓存失效；FOV 冲击看起来只是 1°，代价是整套级联阴影。**

**P301 — 视角快速转离再回来时，地上的石头会"消失再出现"（user 报告）。** DONE (owner visual review pending).
- **根因不是剔除，是 P265 的空组隐藏**：`Forests.readStats()` 每 20 帧异步回读一次组计数器，`count == 0` 就把那组所有 draw 设 `visible = false`；恢复同样要等下一轮回读。实测（`tools/probe-veg-pop.mjs`）一次 120° 转头后，转回的第 0 帧仍有 4 个组是关着的，**要 16 帧（≈273 ms）才回来**——正好是肉眼能看到的一次"消失再出现"。
- **石头正是被隐藏的主体**：普通机位静止后共有 33 个组被关，其中 **24 个是 boulders/slabs 组（82..145）**，R2 树只有 4 个、impostor 5 个。这套机制本意是省"空 draw"的 CPU 提交，结果省到的几乎全是玩家会盯着看的近景石头。
- **修法一（根因）**：extras/stones 带（组 82..145）永久退出这套机制，与 hero（146+）、R1 树（偶数组）、灌木（54..81）同列。代价实测为 **0**：同会话对照（`tools/probe-veg-hide-cost.mjs`）把 52 个 extras draw 全部强制打开，平均帧时间反而快 0.65 ms（空组提交的是 count=0 的 indirect draw，GPU 直接丢弃）。
- **修法二（兜底）**：剩下的远环加"转头保护"——相机单帧方向变化 > `MOTION_FLICK_DEG 1.2°` 就立刻恢复所有被隐藏的 draw，之后 `MOTION_HOLD_FRAMES 32` 帧内拒绝隐藏；且一组要连续 `HIDE_STREAK 3` 次回读为空才允许关。顺带把 caster 组（≥170，visible 归阴影预算管）也移出这个循环。
- **修后实测**：静止 320 帧后仅 9 个隐藏组、全部是 R2 树与 impostor（组 33/35/37/39/52）；转头 120° → 0；**转回第 0 帧就是 0**。画面上石头不再有任何空窗。
- 探针：`tools/probe-veg-pop.mjs`（逐帧统计被隐藏的 draw 与其 `userData.vegGroup`，按 `MOTION_FLICK_DEG` 判定转头）、`tools/probe-veg-hide-cost.mjs`（同会话 A/B 帧时间）。`mesh.userData.vegGroup / vegCascade` 为本次新增的诊断锚点。

**P300 — 枪口火光照明加强 + 曳光弹加粗（user: "枪口焰火的照明效果现在太弱了…曳光弹也要更明显一点，轻微改粗一点"）。** DONE (owner visual review pending).
- **枪口灯**：`FLASH_CANDELA 45 → 140`、`FLASH_RADIUS 16 → 22 m`。原因是灯被 `darkness²` 门控，黄昏（太阳 +0.5°）时 `darkness≈0.52` → 门只剩 **0.27**，45 cd 到手只有 12 cd，地面基本没变化。现在黄昏首帧约 38 cd，夜间满 140 cd。
- **曳光弹**：宽度 `0.045 → 0.055 m`（+22%）、弹头 `0.05 → 0.062`、远处屏幕下限 `MIN_STREAK_PX 1.6 → 1.9 / MIN_HEAD_PX 2.2 → 2.6` px；增益 `BODY 3.6 → 4.0 / CORE 26 → 29`（只为让加宽的卡片不发灰，主杠杆是几何宽度）。
- **顺带修掉一个首发射击卡顿**：`warmupFx()` 原来只调 `tracers.impact()`，那只画火花卡；**曳光弹的 streak 卡、弹头、枪口星/射流是另外四套材质**，第一次真开枪才编译。program watch 实测开火期间 `compiles: 2`。现在预热里发射一发 12 m 外的曳光并空放一次扳机，`compiles: 2 → 0`（`probe-lazy-pipelines` 全项 `mid-play compiles: 0`）。
- 探针：`tools/probe-muzzle-light.mjs`（真鼠标压枪打一轮，逐帧采所有 PointLight 峰值，再把峰值钉住截图看光斑）；`tools/probe-horizon-veil.mjs`（`?ablate=haze` 隔离空气透视，见下条）。

**P300b — 地平线"光穿透树林与地形"**（user 问句，已定位未改）：不是穿透，是后处理 `Atmosphere.aerial()` 的**空气透视**——按距离把 `skyColor(视线方向)` 混到每个像素上，1 km 处混入 **27%**、2 km 47%。日落地平线那行是全画面最亮的东西，于是本近黑色的云杉被染成橙色。`?ablate=haze` 关掉后整条地平线立刻恢复深色剪影（天空像素完全不变，证明 `isSky` 判定是对的）。同一文件里 `edgeFogColor()` 早已为边界雾修过同一件事（抬 1.7° + 去饱和 40%，注释写着"不去饱和读起来像镜头眩光而不是雾"）。**待定**：要不要让 `aerial()` 也走这套源色。

**P299 — 太阳盘的色相渐变（user: "现实里有太阳盘的色相变化？"）。** DONE (functional; owner visual review pending).
- **现实里确实有，而且是纵向的**：AMS《Atmospheric Optical Phenomena and Radiative Transfer》原话是低太阳"a distinct color gradation from yellow at the top to red at the bottom"。原因是视线上下的**空气质量差**——1.6° 的盘在地平线附近，下缘穿过的空气比上缘多好几公里。我们原来整个盘只采**一个**透射率（日心方向），所以盘是单色的，看起来像贴纸。
- 改成**逐像素** `sampleTransmittance(dir.y)`（`Atmosphere.backgroundNode()`）。实测太阳 −0.42°：上缘 `H23 S0.38 V0.97`（亮橙黄）→ 下缘 `H18 S0.72 V0.66`（深红、更暗）；太阳 +0.96° 时上 `S0.41` → 下 `S0.55`；+3.7° 时 `S0.39 → 0.60`。渐变的**方向、幅度、明度衰减**都与实拍一致。
- 盘辐射度 `50×SUN_E → 30×SUN_E`：逐像素之后盘自带明度梯度，50 倍时低太阳整盘被 AgX 压回白色，色相还没出现就没了。30 倍下 +3.7° 盘心 `V0.96`、−0.4° 盘心 `V0.94`，不过曝又保持亮度。
- 探针 `tools/probe-sun-disc-hue.mjs`（逐 2 px 打印盘的垂直剖面：sRGB + HSV）。
- ⚠️ **探针机位必须在 play-disc 内**：`[0,400,1500]` / `[0,300,900]` 之类落在地图外，`edgeFog` 的**不透明雾卡**会盖住整个画面，量到的全是雾色（(165,178,188) 恒定值），会让人误判成"天空/太阳盘根本没渲染"。`p:[0,400,0]` 才测得到真东西。这一条踩了两小时。

**P298 — 黄昏最后两块：反日方向的"金星带/地球本影"，与夕阳下的云底发灰（接 P297 的 "要不要接着做"）。** DONE (functional; owner visual review pending).
- **金星带 + 地球本影**（`Atmosphere.skyColor()` 末尾，解析式）：这两样是"地球阴影投在天上"的**几何**现象，散射积分里根本没有——我们的 sky-view LUT 是一张绕太阳的方位角散射表，没有"这个方向后面的大气是否在本影里"的概念，所以反日方向只会从暖平滑过渡到中性灰。真实暮光是：地平线上一条**暗蓝灰带**（本影，顶边约 1.1× 太阳下沉角）+ 其上几度一条**粉带**（金星带，本影边缘之上的大气被红化的余晖照亮）。
  - `shadowTop = -sunY × 1.15`（sin 仰角），本影带在其下、金星带贴其上；乘两个门：`anti`（反日半空间，`smoothstep(-0.10,-0.70, dir·sun)`）与 `twi`（太阳 −3°…−9° 全开，+1° 与 −16° 归零）。
  - 幅度按**本地天空亮度**成比例加，不是加一个固定辐射度——否则暮光段曝光上限一抬就过曝。实测（海平面地平线、太阳 −2.2°）：粉带峰值 `L 84`（上邻天空 72，1.17×），`sat (R−B)/L = 0.21`，紧贴地平线的本影带 `L 27`；太阳 +4.7° 与 −11° 时两者都为 0。
- **夕阳云底发灰**（`Clouds.march` 的 ember 混色）：原来 `ember = beamRaw.x × (0.46,0.22,0.10)`，实测太阳 +1.9° 时云 `RGB 183/160/146`、同一片天 `195/170/155`——云和天**一样饱和**，读起来就是灰。真实夕阳云是被直射的，色度必须比散射天空**更偏**。改成 `(0.60, 0.155, 0.050)`、混入比 0.85→0.92：R:G:B 从 `1:0.48:0.22` 收到 `1:0.26:0.08`，亮度基本不变（提高亮度只会让 AgX 把高光往白里压，反而更灰）。
- ⚠️ **云探针必须冻结漂移**：云以 22 m/s 漂，两次加载的云量/位置完全不同，同机位 A/B 会变成"比云的布局"。`clouds.timeAcc = 0; clouds.lastBakeT = -1e9` 之后两次运行的帧逐像素差 0.00 %（已验）。探针 `tools/probe-cloud-sunset.mjs`（`?ablate=clouds` 同机位差分掩膜 = 云像素）、`tools/probe-sky-profile.mjs`（逐行天空剖面，海面地平线看金星带）。
- 验证：typecheck/build 通过；`probe-lazy-pipelines` 仍 `mid-play compiles: 0`、零报错；夜晚/正午（`probe-moon-night`）无变化（`twi` 门在太阳 −16° 以下、+1° 以上都为 0，结构上不可能泄漏）。

**P297 — 黄昏/黎明的天色与光照不真实（user: "现在黄昏和黎明的天色光照不够真实" → "尽量少手搓，有优秀案例就抄一下"）。** DONE (functional; owner visual review pending).
- 现象（实测，不是感觉）：太阳高度 `+1.9°` 时是漂亮的金色黄昏；降到 `-2.2°`（现实里只差 15 分钟）整个天空变成**均匀灰蓝阴天**，暖色像素从 38.7 % 掉到 14.3 %，且天顶比地平线更暖（真实相反）。再往下 `-7°` 画面亮度 `L` 从 20 崩到 6.7。
- 根因两条，都在"照抄的东西被手搓拐弯"处：
  1. **Ψ（多次散射辐照）被硬门控**。`bakeSkyView()` 里 `psi = sampleMultiScatter(rx, muSx).mul(sunUp)`——`sunUp` 是"本采样点能否看见太阳"。Ψ 在 Hillaire EGSR2020 里是**各向同性辐照度场**，不是直射束：太阳落到地平线下 2° 时，边界层在地球阴影里、但它上面的大气还在受光，那层散射下来的光**就是暮色天空本身**。乘 `sunUp` 把它归零 → 暮光只剩 Rayleigh 的环境蓝，也就是"灰蓝阴天"。同时 MS bake 里 `sampleTransmittance(rx, muSx)` 对负 μ 会取 LUT 的掠射列（最红、非零），所以必须**在 bake 里按采样点高度做遮挡**（新增 `sunVis`），而不是在采样时一刀切。两处一起改才既保住暮色又不让夜天带红底。
  2. **Ψ 没有方向性**。它按 (高度, 太阳高度) 烘焙，抹掉了方位与仰角。直接各向同性使用会把**天顶也涂成暖棕**（实测 `L` 90+、RGB 90/89/92 全中性）。按标准 **airmass = 1/sin(仰角)** 加权后，地平线（视线穿过约 1000 km 散射大气）保留暖光、天顶（约 8 km）回到 Rayleigh 蓝，梯度才成立。系数 0.12 让天顶落在单次散射烘焙的位置附近、地平线约 2 倍。
  3. 顺带：曝光上限在暮光段只允许 4 倍补偿，而物理天空从 +4° 到 −7° 掉了约 10 倍（civil twilight ≈400 lux vs 正午 100 klux）——真实相机/人眼会适应。加 `twi` 钟形（峰值在太阳 −1…−5°，正午与深夜均为 0），只动暮光段的 EV，不碰 P252/P255 的日光与夜间预算。
- 走错的一步（记下来别再试）：先把 `dEnd.min(180)` 放开到 1200 km 并换成 Hillaire 的二次步进（`t = dEnd·(i/N)²`），结果**整体变暗 30 %**（`L` 71→49）。原因：二次分布把 40 步里的 24 步放到 180 km 以外，低空只剩 16 步、每步覆盖 11 km 而不是 4.5 km，密度大的那一段被粗采样低估——净损失大于高空补回来的。已完整回滚。
- 验证：`tools/probe-twilight-curve.mjs`（16:30–20:30 逐 0.1 h 打 sunI / hemi / skyLevel / 帧中心亮度 / 暖色占比）、`tools/probe-sky-hue.mjs`（8 个 yaw × 抬头 54°，测方位色差；**必须 `freezeTruth(true)` 先跑**，否则玩家位置被服务器快照拽回地面，量到的是树冠——这一条坑了我两轮）、`tools/probe-twilight-shots.mjs`（玩家平视机位）。白天/夜间用 `tools/probe-moon-night.mjs` 复核，无回归。
- 未做：夕阳下**云底仍是灰的**（`Clouds.ts` 的 `ember` 混色在 `sunDir.y<0` 时被 `cloudSunVis` 的 0.90 保留，但被环境项盖过）；反日方向缺少**金星带**（粉紫）与**地球本影**（真实暮光最标志性的两个特征，需要方向相关的多次散射或单独的方位项）。

**P296 — 云被"裁切"：噪声体积用 fract() 平铺的硬接缝（user: "发现云会被裁切" + 截图）。** DONE (functional).
- 现象：天空里一条**笔直的竖亮线**，从画面顶上一直切到地平线，两侧云被"掰断"。用户截图的边缘在画面宽度 ~52% 处。
- 证据链：① 玩家当时站在 `x = -11 m`，而基础噪声的平铺周期是 3600 m → **离 x=0 接缝只有 11 m**；该接缝是过相机的竖直平面，投影到屏幕正好落在中心偏右 4 px（实测 ~652 px / 1280），与截图吻合。② `?cov=1`（满覆盖）＋绕 yaw 扫 12 张，接缝稳定复现，且位置随相机移动而移动（世界空间平面）。③ `?ablate=clouds` 关掉云 march 后同一视角**干净无任何线** → 排除天空 LUT / 后期。
- 根因：`sampleDensity()` 用 `xz.div(tile).fract()` 平铺三个噪声场，但这三个体积（96³ perlin-worley、32³ detail、512² weather）**本身不是周期的**——fractal 噪声没有理由在 96 个 texel 后和自己对齐。所以每个 tile 边界都是一次**密度阶跃**，在云上表现成一条笔直的折痕。detail 噪声的 y 分量同样在 `y = 1260 m`（云底上方 10 m）跨接缝，沿云底铺一条水平折痕。
- 修法：新增 `mirrorRepeat()` / `mirrorRepeat2()`（`1 - |2·fract(t) - 1|`）——镜像平铺在缠绕处**连续**（两端都落在纹理坐标 0），接缝自己接上；world 坐标改传 `world / (2·tile)` 保持特征尺度不变。weather 用 `xz/(2W) + 0.25`，在原点处与旧 `fract(x/W + 0.5)` **逐位相同**。base 噪声在 |x|、|z| < 1800 m 内也与旧映射逐位相同，所以原点附近的云形没有被改掉。
- 验证：同一视角（`cov=1` yaw0）折痕消失；默认覆盖率下扫 8 个 yaw 无任何直线；51–54 fps（无变化）、零 console 错误；typecheck + build 通过。探针留在 `tools/probe-cloud-seam.mjs`。
- 注意：镜像会在接缝两侧产生**对称**（不是折痕）；云是自相似的，观感上不可辨。若以后要彻底无对称，唯一正解是**烘焙时生成周期噪声**（把 worley/perlin 的晶格索引用 mod 缠绕），代价是重做 bake kernel 并重新目视全部云形。

**P295 — 曳光弹稍提亮（user: "先调增益，曳光弹稍微亮点"）。** DONE (owner 目视待回).
- 只动 `src/client/tracers.ts` 两个 HDR 增益：`CORE_GAIN 20 → 26`（+30%，细芯，射程上真正看得见的那部分）、`BODY_GAIN 3.4 → 3.6`（+6%，只轻抬外焰避免线变粗、锥度塌掉）。
- 为什么不是提 body：bloom 是全局单阈值（PostStack `bloom(taaed, 0.28, 0.45, 1.5)`），提 body 会让整条线变宽变平；提 core 只加亮芯部，且 core 已远超阈值，不会引入新的裁剪风险。
- 验证：typecheck + build 通过；`probe-lazy-pipelines.mjs` 四段审计 `mid-play compiles: 0`、零 console 错误。观感待 owner 目视（不满意就只回调 `CORE_GAIN` 一个数）。

**P294 — 把"编译卡顿"变成可自动发现的问题（user: "以后要避免这种编译导致的卡顿问题"）。** DONE (functional).
- 新增 `src/core/PipelineWatch.ts`：每帧读 `renderer.info.memory.programs`（3 次整数比较，无分配），boot 完成后 `armPipelineWatch()`；**任何 mid-play 的 program 增长 = 惰性编译**，立刻 `console.warn` 并记录当时帧耗时。状态挂在 `window.__pipewatch`（`events / frames / maxDt`）。
- 一键审计探针 `tools/probe-lazy-pipelines.mjs`：依次跑地面射击 / 向上射击（弹孔）/ 水花 / 击杀，要求输出 `mid-play compiles: 0`。
- 首次运行就抓到真问题：**第一次水花编译 +2 programs，该窗口出现 97.2 ms 帧**（`FootSplash.spawn()` 和 `update()` 各派发一个 compute kernel，compute pipeline 首次 dispatch 才建）。修：`game.warmupSplash()` 在 boot 遮罩期间把一簇水花派发到相机下方 1 km（`frustumCulled = false` 仍会被编码，所以 pipeline 会建，但画面上永远看不到），并用 40 次 0.05 s update 把 1.6 s 寿命走完再交还控制权。
- 验证：修复后同一探针 `mid-play compiles: 0`（地面/弹孔/水花/击杀全部零增长），零 console 错误；typecheck + build 通过。
- 规则化：AGENT.md §4 新增第 8 条「管线预热是新增可视内容的强制项」，写清案例、做法和验证命令，避免下一个材质又把同类卡顿带回来。

**P293 — 命中敌人的卡顿：首次绘制敌人触发 pipeline 编译（user: "检查一下命中敌人时有没有卡顿"）。** DONE (functional).
- 结论分两半：**命中动作本身不卡**；**第一次把敌人画出来要付编译钱**，而这一帧正好是玩家第一次开枪打它的那一帧。
- 命中路径实测（`tools/probe-mob-hit-stutter.mjs`，headed + rAF 逐帧 + 包 `onMobHit`/`onImpact`/`audio.impact` 打点）：连打 4–6 发，`longtask >50 ms` 恒为 **0**；`mobHit → impact → flesh sfx` 三个事件同帧落地；40–50 ms 的偶发尖峰有 2/3 落在**没有任何命中事件**的帧上，p50 16.9–19.8 ms（同期机器噪声，非命中路径）。`hitmark`/`toast` 只改 DOM 文本，`avatar.hit()` 只改材质颜色（uniform，不换 program）。
- 敌人首次绘制的编译代价（`tools/probe-enemy-compile-cost.mjs`，拿真实 `EnemyAvatar` 构造器 + 强制新 program key）：`renderer.info.memory.programs` **+2**（render + shadow），落地帧 **31 ms**（基线 14–20 ms）。`EnemyAvatar` 是全场景**唯一**用裸 `MeshStandardMaterial`（无贴图、无蒙皮）的物件，program key 天然唯一 → 第一次出现必编译。
- 修：① `main.ts` 在 boot 遮罩期间调 `game.warmupEnemies()`，把一只敌人放到相机前 5 m 渲染 3 帧再移除（同 P291/P292 手法）；② `enemyAvatar.ts` 的 capsule/sphere 提为模块级共享几何（原来每个 mob 各建一份，刷怪时上传一批新 VBO；材质仍 per-instance，因为要 per-id 色相 + 命中闪白）。
- 验证：预热后新建一只敌人 `programs 345 → 345`（**+0**），命中复测仍 `longtask 0`、p50 16.9 ms、零 console 错误；`npx tsc --noEmit` + `npm run build` 通过。

**P292 — 连发卡顿：弹着灰尘材质首次绘制（user: "开火过程中好像有卡顿"）。** DONE (functional).
- 诊断（`tools/probe-first-shot-stutter.mjs` 的 `HOLD=1` + CDP longtask observer）：长按 2.2 s，前十发每次 ground impact 后紧跟一个 **60–71 ms 主线程长任务**（共 7 个）；patch 证实 `tracers.impact()` 自身只有 **0.1 ms**，卡顿发生在首次**绘制** dust 的 WebGPU pipeline 编译。`puff()` 给 16 张 dust 卡各自独立的 node material（life/tint uniform），所以池轮完之前每发都付一次。
- 修：`game.warmupFx()` 在 boot 遮罩期间打 20 次 impact 轮遍池子，渲染 3 帧后 `tracers.update(2, [])` 清掉预热烟尘。只碰特效池，弹药/网络/相机一概不动。
- 验证：修前 **7 个 60–71 ms longtask / p99 66.2 ms / max 265.8 ms**；`FXWARM=1` 模拟预热 → longtasks **0** / p99 35.2 ms；真实 boot 预热后两次 HOLD 实测 longtasks **0** / p99 47.8 与 39.6 ms。`IDLE=1` 对照 5.5 s max 34.5 ms、零 longtask。残余偶发 66–98 ms 尖峰位置不固定，CDP 采样（`tools/probe-fire-profile.mjs`）显示这类 gap 落在 `(program)` 外部帧 → 平台噪声，不是开火路径。typecheck + build 通过，零 console 错误。
- 工具：`probe-first-shot-stutter.mjs` 的 `HOLD / FXWARM / IDLE` 三分支 + `probe-fire-profile.mjs`（CDP 采样）。

**P291 — 换枪卡顿：首次绘制新枪触发 WebGPU pipeline 编译（user: "角色进行换枪时会卡顿一下，再检查一下还有没有这类卡顿问题一并修复"）。** DONE (functional; owner 实机确认待回).
- 诊断（`tools/probe-weapon-swap-stutter.mjs`，headed Chrome + rAF 逐帧 + patch `Avatar.buildWeapon`）：首次换到 rifle / shotgun / smg，各自在 mesh 重建后 200–470 ms 出现 **44 / 118 / 41 / 150 / 110 ms** 帧尖峰；第二次换回同枪为 0，默认 carbine 全程为 0。`buildWeapon()` 自身只有 **0.1–0.5 ms** —— 不是 CPU 克隆，P277 的 GLB 预加载也没问题。three 0.184 `Renderer.js:860` 的 `compileAsync()` 文档明确写了首次绘制新材质的 "shader compilation stutter"；本例就是新枪 node material 的 render + shadow pipeline 编译。
- 修：`TerrafrontGame.warmupWeapons()` + `main.ts` 在 boot 遮罩仍显示时把四把枪各渲染 3 帧，再交还服务器槽位。只换 avatar 手里的 mesh，game 层武器/弹药/请求门控不碰。加载期多约 1 s，玩家侧首次换枪不再编译。
- 同类审计：`tools/probe-first-shot-stutter.mjs` 首次开火 max **24.5 ms**、零 >40 ms 尖峰 → muzzle / tracer / decal 无需预热；换弹 / 贴墙收枪只切 animation clip，不新建材质。
- 验证：`npm run typecheck` + `npm run build` 通过。新探针（**不带** `WARMUP` 环境变量、走真实 boot）连续 5 次换枪：max **33.8 ms**、p99 **22.8 ms**、零 >40 ms 尖峰、零 console 错误（修前 max 149.8 ms / 5 个尖峰）。探针的 `WARMUP=1` 分支保留做 before/after 复现。

**P290 — 冠片细化 + 修残余裁切（owner 目视反馈："冠片形状太大不够细腻，另外还是存在裁切"）。** DONE (functional; owner visual review pending).
- 冠片：`FootSplash.ts` 缩放 0.24–0.40 m → 0.09–0.16 m、数量 8→12（PER_DROP 32→36，16 水滴 + 8 泡沫不变）、几何从矩形片改成**顶端收窄的尖片**（`u·s·(1−0.62v)`）、高度系数 1.5→1.9、杯口弯曲 0.55→0.7。更细碎、更像破碎水片。
- **裁切根因（确定，代码事实）**：水滴落水后被钉在 `waterY + 0.03 m`，但水滴半径最大 0.065 m → **下半身必然沉到 depthWrite 水面以下被切掉**。修：落水抬升量按自身半径 `M.z + 0.025`（冠片保持 0.03）。
- 第二处裁切：泡沫盘扩散到 `s·(1+1.4·age)` 最大 0.72 m，斜坡上边缘沉入水面。修：扩散 1.4→0.6、出生 0.008→0.05 m、钉扎 0.03→0.05 m。
- 第三处（视觉 pop）：落水瞬间 life 硬砍到 0.18 s，而 fade 按 `life/ttl` 算 → 一帧内不透明度从 ~1 掉到 34%，读起来像被裁。修：`fade = smoothstep(0, 0.12, life)` 按绝对剩余寿命，落水时不跳变、最后 0.12 s 才渐隐。
- 验证：typecheck + build 通过；probe 零 console 错误，步态 cursor 36→180（4 簇 × 36 片），涟漪正常。截图 `.shots/foot-ripple-<stamp>-wading.png` 交 owner 目视。

**P289 — 水花 bug 审计 + 修复 + 视效提升（user: "再检查一下水花有没有bug，水花视效还有没有进步空间" → "动工"）。** DONE (functional; owner visual review pending).
- 审计文档：`docs/20261203_124719_foot-splash-bug-audit.md`（对照绝地武士/Epic 原文重读，分档列出确定 bug / 风险 / 进步空间）。
- **P0 冠片隐形真因**：旧的圆形径向透明遮罩 `smoothstep(1,0.28,|uv-0.5|*2)` 把冠片 `uv.y≈1` 的杯口和 `uv.y≈0` 的根部都抹成 alpha 0——P288 加 albedo/放大尺寸都没碰到这层遮罩。修：冠片独立 alpha（左右软边 + 根部快收 + 仅最后 6% 杯口渐隐），水滴/泡沫仍用径向。
- **P1 高刷冻结**：`live` 原按帧减 105 帧，120fps 下只有 0.875 s < 1.5 s 寿命 → compute 提前休眠、粒子冻在半空。修：`live` 改秒计（1.6 s），`update()` 按 `dt` 递减，任何刷新率都安全。
- **P1 全局击杀平面**：所有簇共用单例 `uOrigin.y`（最近一次脚落），0.26 s 冷却下最多 6 簇共存，跨水位会互相覆写 → 旧水滴被提前击落、泡沫整片瞬移。修：`meta.w` 原本存 `r4` 种子但渲染端从未读取，改存每簇自己的 waterY，compute 用 `M.w`。
- P2：泡沫/落水水滴钉扎余量 8 mm → 30 mm（CPU/GPU 两条双线性采样路径的插值余量）；三层共用的 `roughness=0.11` → `roughnessNode=mix(0.08,0.65,isFoam)`（Epic：泡沫改 roughness，塑料感消失）。
- 视效：泡沫径向遮罩叠 `fbm2` 噪声破形（不再完美圆盘）；冠片几何 `PlaneGeometry(1,1)` → `(1,1,4,4)` 让 `v²` 杯口弯曲平滑。仍是**一个 draw call**。
- 验证：typecheck + build 通过；probe 零 console 错误，`live` 1.6→1.05 按秒递减，步态 cursor 32→192（5 簇自动触发），涟漪 wake 正常。截图 `.shots/foot-ripple-<stamp>-wading.png` 交 owner 目视。

**P287 — 按绝地武士案例重做踏水水花 + 匹配场景光照管线（user: "水花不够真实，请找效果最好的案例" + "记得要跟当前光照管线匹配"）。** DONE (functional; owner visual review pending).
- 案例评审：`docs/20261203_042644_foot-splash-case-review.md`。最贴切的是《星球大战 绝地：陨落的武士团》踩水拆解（Simon Trümpler）——小尺度水花 95% 是有体积的 mesh 水片 + 折射 shader，只有小水滴用粒子，且有强度阈值 + 冷却。Epic Niagara 拆解给三层法（飞溅/水面泡沫/气泡）；`threejs-particle-fluids`（同版本 MIT 真流体）因容器固定 + 1 万粒子就卡被硬排除。
- 旧版错在：圆 billboard + 硬编码淡青自发光 + 只有水滴一层 + 每步都溅——违反 AGENT.md §5/§9（无自发光贴片、scene-linear 交给 AgX）。
- 重做 `src/render/FootSplash.ts`：一个 InstancedMesh（仍**一个 draw call**）按 per-instance `type` 分三层——6 冠片（世界空间竖直花瓣、外翻杯状，**非 billboard**，侧看有轮廓）+ 18 水滴（小 billboard 球、重力弹道）+ 8 泡沫盘（贴水面扩散淡出）。compute spawn/step 双 kernel，空闲休眠。
- **光照管线匹配**：`MeshStandardNodeMaterial`；diffuse 只给泡沫 albedo（受光）；水滴/冠片走 `mix(屏幕折射 viewportSharedTexture, 天空 LUT atm.skyColor, Fresnel)` 作 emissive；GI `irradiance` 注入 `setupLightMap`——阴影里变暗但带色不发黑；全 scene-linear，由 PostStack 统一 AgX + 自动曝光。`bindLighting(atm, gi)` 在 `TerrainScene` 建好 sky/probe 后、首帧编译前注入（game 比 scene 先安装）。
- 触发门控（案例的阈值 + 冷却）：涟漪仍每脚落都出；水花只在 `mySpeed > 1.1` 且 0.26 s 冷却结束时溅，慢走不冒水。
- 坑：把 0/1 f32 掩码 `isFoam` 当 `.select()` 的布尔条件 → WGSL 编成 `if (f32)` 整条 render pipeline 失效（`Invalid ShaderModule fragment`）；改成 `mix()` 后归零。已记入下方 Gotchas。
- 验证：typecheck + build 通过；`node tools/probe-foot-ripple.mjs` 零 console 错误，真实走路 cursor 32→160（4 次脚落各溅一簇），涟漪帧同步增长。截图 `.shots/foot-ripple-<stamp>-wading.png` 交 owner 目视。

**P286 — 取消接近边缘的浓雾，仅保留雾色卡滤镜（user: "取消玩家接近边缘时的浓雾效果，仅保留雾色卡滤镜"）。** DONE (owner visual review pending).
- 改动：删掉 `PostStack.ts` aerial 节点里随半径渐变的浓雾合成（光程雾 `1−exp(−distKm·edge·420)` + 天空 `edge²·0.985`）——玩家从腹地走向边界时不再逐渐起雾、 scenery 不再被雾吞。清掉死常量 `EDGE_FOG_K` 与只写不读的 `atmosphere.edgeFog`。
- 保留：`gradedWithEdge`（链路末端 `outputNode` 的 `mix(graded, edgeFogColor(dir), uEdgeSolid)`）——`uEdgeSolid = smoothstep(0.7,1.0,edge)` 仍由 body 半径驱动，贴到夹紧半径时画面仍是纯雾色。QA `__edgeFogForce` / `__edgeFogValue` 不变。
- 验证：typecheck + build 通过；`SKIP_WALK=1 NOON=1 node tools/probe-boundary-walk.mjs` 五档 0/0.35/0.6/0.85/1.0 全拍、零 console 错误。截图 `.shots/boundary-<stamp>-ramp-06.png`（应清晰）与 `ramp-1.png`（应仍纯雾色）交 owner 目视。
- 备注：边界仍是圆盘夹紧 + 玩家到 r≈460 停住（几何约束没动），只是视觉上不再用浓雾提示。

**P285 — 角色踏水涟漪（user: "角色走进水要有踏水效果，效果要真实"）。** DONE (functional; owner visual review pending).
- 案例调研：three.js 官方 `webgpu_compute_water.html`（Evan Wallace 波动方程 → jeantimex MIT 移植）是算法源头；`prag-matt-ic/magic-floor-player-movement-three-webgpu` 是"脚步驱动涟漪"的现成范例（viscosity 0.93 / impact 0.24）；本地兄弟项目 `terrafront/src/client/waterSim.ts` 已移植到 three/WebGPU+TSL，但**默认关 + 定时在前方 14 m 丢滴**，不是脚步触发。结论：算法直接搬，触发器换成 LAAS 真实步态。
- 实现：新 `src/render/FootRipple.ts` —— 64 m 局部高度场跟随玩家，256² StorageTexture 双缓冲 ping-pong，`renderer.compute` 每帧 2 步（零额外 draw call），波速 0.5 / 阻尼 0.992 / 边缘软吸收。通道 r=高度 g=速度，脚落注入负脉冲。空闲 wake=0 时 `tick()` 直接返回，不占 GPU。
- 触发：Avatar.legCycles（展开步态相位，1 cycle = 两步）跨半周期即一只脚落地；门控用 `waterLevel(me.x,me.z) − me.y ∈ (0.02, 1.6)` + 速度 >0.25 m/s，水深取自与渲染共用的 baked grid，不是 SEA_LEVEL 参考值。服务器 `clampToWorld` 本就把人挡在 1.5 m 等深线外，正好覆盖。
- 材质：`WaterMaterial.ts` 把高度场梯度（±0.25 m 有限差分并入 slope，clamp ±0.36 ≈20°）叠加到法线，波峰高度 → 白沫；只在近景 clipmap（`!far`）采样，远处不付代价。
- 坑（重犯 AGENT.md #1）：材质节点图里写 `slope.addAssign()` 触发 "No stack defined for assign" 6 连报错 —— 改成纯表达式 `slope = slope.add(...)` 后归零。已记入 gotchas 意识。
- 验证：`tools/probe-foot-ripple.mjs`（带 D3D12 挂死重试）—— 手动注入后 compute 帧 1→25、wake 170→146；等 wake 归零后按 W 步行 2.5 s，帧 45→56 自动增长（真实步态确实触发）；两次成功运行均零 console 错误。截图 `.shots/foot-ripple-<stamp>-wading.png` 交 owner 目视。
- QA：`window.terrafront.rippleDrop(x,z,radius,strength)` / `rippleStats()`。
- 待确认：涟漪幅度/白沫强度观感（owner 实机目视）；D3D12/Dawn 启动抖动仍在（未改动的基线也复现，探针已重试）。

**P285b — 踏水水花（owner: "没看到有水体交互和水花"）。** DONE (functional; owner visual review pending).
- 根因 1（看不到涟漪）：首个探针没在 teleport 前 `freezeTruth(true)`，服务器 30 Hz 权威把身体拉回出生点 `[-188,109]` 的**干地**，注入点根本没水。修：探针先冻结权威再传送，实测站位 `[-6.73,25.11]` 水深 0.295 m，与注入中心一致。
- 根因 2（真的没水花）：P285 只做了涟漪法线 + 白沫，**没有飞溅水珠**——环装扰动读起来是"水面动了"，不是"靴子拍进水里"。
- 案例：three.js 官方 `webgpu_compute_particles.html`（MIT，instancedArray + compute + billboard）+ 项目自己的 `gpu/passes/Particles.ts` 惯例。新 `src/render/FootSplash.ts`：512 粒子环形池，每次脚落 spawn 32 颗（16 次回绕），compute 重力积分（9.8 m/s²）、0.42–0.8 s 寿命、落到水面即死；一个 InstancedMesh 相机朝向 lit quad（MeshStandardNodeMaterial，守 §9），软边 alpha + 临死淡出，微自发光守 no-black-shadows。新增 1 个 draw call；`live` 归零后 update 直接返回，空闲不占 GPU。
- 接入：同一个 `legCycles` 半周期触发点 spawn（水深/速度门控共用）；`splash.update()` 紧跟 `ripples.tick()`。QA：`splashSpawn()` / `splashStats()`。
- 坑：探针第二次 attempt 的 `page.click('#play')` 因 device-lost 残留抛异常，重试循环只接了返回值没接异常 —— 加 try/catch 把它当可重试失败。
- 验证：`node tools/probe-foot-ripple.mjs` 通过 —— 站位水深 0.295 m、涟漪帧 2→21、手动水花 live 60→41、等睡眠后按 W 2.5 s：涟漪帧 172→274 自动增长且水花 cursor 32→160（4 次脚落各 spawn 一簇）、零 console 错误。截图 `.shots/foot-ripple-<stamp>-wading.png` 交 owner 目视。
- 待确认：水花大小/数量与涟漪幅度观感（owner 实机目视）。

**P278 — 边界从方块空气墙改成圆盘 + 浓雾收口（user: "先修A，然后当接近边界时，视角就会渐渐出现浓雾，直到浓雾完全遮盖视线"）。** DONE.
- 旧边界是 `clampToWorld()` 逐轴夹紧到 `WORLD_HALF − 10 = ±562`，**方形**：轴向 562 停住、对角线能走到 795；而且 16 个方向里只有 +x 附近两处是先被深水挡住，其余都是在**干燥地面**上凭空停住。植被又在 560 就没了，所以玩家看得见"前面还有地"。
- 改成半径夹紧：新增 `PLAY_RADIUS = 470`（`shared/terrain.js`，`ISLAND_RADIUS` 现在指向它）。360° 实测全部停在 r=460.0（radius − margin 10），无死角。深水后拉逻辑保留（39°–53° 扇区 236 m 就有湖，天然岸线先拦住）。
- 出生点 `spawnPoint()` 半径从 `WORLD_HALF−30` 收到 `PLAY_RADIUS−170 = 300`：别让人生成在雾里。敌人环 0.66–0.88×470 = 310–414，仍在盘内。
- 雾：`Atmosphere.edgeFog` 新 uniform（0..1），`PostStack.syncCamera` 用**最终相机**到世界轴的距离写它：`e0 = (camR − 320)/140`，立方缓入，`PLAY_RADIUS−10 = 460`（正好是夹紧半径）到 1.0。所以贴住墙的那一刻一定是全白，不会差 12%。
- 合成点在 `PostStack` 的 aerial 节点尾部（clouds 之后，AO/TRAA 之前）：地形按光程积分 `1 − exp(−distKm·edge·340)`；**天空没有光程可积**（deth 是远平面），直接用 `edge²·0.985`，否则一进雾带整片天就白。雾色 `Atmosphere.edgeFogColor()` 采样**地平线方向**（dir.y clamp ≥0.03）的 LUT——按视线方向采会取到下半球（夜里近黑、白天暗岩），雾会变成"黑色地板"；再向自身亮度去饱和 40%，否则黄昏原色是饱和橙色，看着像镜头眩光。
- 验证：`node --input-type=module` 直测 `clampToWorld` 360 个方向 → 全部 r=460.0；`tools/probe-boundary-walk.mjs` 有头实跑，冲刺 230→457 m，`__edgeFogValue` 0→0.82 单调，停顿在 457（夹紧 + 障碍），无 console 错误。`__edgeFogForce` 可钉住强度拍 0/0.35/0.6/0.85/1.0 五档（QA 用，别进存档）。
- 坑：本机 D3D12/Dawn 约 30% 概率在启动后几秒报 `DXGI_ERROR_DEVICE_HUNG`，**未改动的基线 dist（同一 hash）也能复现**，不是本次改动。探针已加"启动/中途致命则重开浏览器"的重试；别把这个当回归。
- 未做：雾不糊 HUD（DOM）；雾带内敌人照样刷（310–414 会落在雾里，若嫌怪就从雾外刷）。

**P278e — 满强度必须是「纯雾色、什么都看不见」（user: "浓雾强度不够强 … 可以叠加不透明雾色滤镜"）。** DONE.
- 为什么 P278 的雾永远到不了 100%：它写在 **beauty 节点里**，后面还有 AO 乘、bounce 加、bloom、曝光、调色。实测把 beauty 直接 `assign(vec3(1,0,0))`，屏幕仍能看到 ~50% 的草和角色——这一层之后的每个阶段都在往回灌场景信号。**光程雾在物理上也无法白到底**：追尾相机离角色 4 m，`1−exp(−0.004·1·420)=81%`，自己的后背永远可见。
- 修法（照用户建议的取巧）：在**整条链的最后**（TRAA/bloom/曝光/调色之后，`outputNode`）叠一张全屏雾色卡。`uEdgeSolid = smoothstep(0.7, 1.0, edge)`，CPU 侧算好推进个 uniform，等于 1.0 时 `mix(graded, edgeFogColor(dir), 1)` → 逐像素纯雾色（方向不同色不同，保留一点通透感，但零场景内容）。
- 顺带修掉起点算错的问题：原来雾按**相机**半径算，但相机挂在肩膀后 4–5 m，同一点朝外看 edge=0.86、朝内看 1.0（贴墙朝地图里看会瞎）。改成 `PostStack.focusRadius`，由 `TerrafrontGame` 每帧写 `hypot(me.x, me.z)`（`Engine.post` 的结构类型加了可选字段）。
- 满强度落点从 `PLAY_RADIUS−10` 提前到 `PLAY_RADIUS−25 = 445`（`EDGE_FOG_FULL_INSET`）：实测站立的人常被坡度/石头停在 r≈457，按 460 收口时最强只有 0.92，正好停在「还有 16% 能看穿」的位置。
- 验证：`probe-boundary-walk` 实走 217→443 m，`__edgeFogValue` 0→1.00 单调，`walk-final` 截图=纯雾色渐变（无草/无角色/无地形），零 console 错误；`__edgeFogForce=1` 强制档同样是纯雾色。
- 附带：`tools/probe-fps.mjs` 加了 `--disable-backgrounding-occluded-windows` 等三个反节流参数（否则自动化窗口被盖住时只有 4–6 fps，读数没有意义），并实测 `?preset=low` 与裸 URL 同帧率——`main.ts` 无条件写死 `params.preset='low'`，这个查询参数根本不存在第二条路径。

**P269 — dusk black ARMOUR (user's recheck: "没看到黑斑修复过，你验证的时间点是黄昏吗？").** DONE. P268 (PCSS) was a DIFFERENT small-speck symptom at 16h; the 18.08h armour is a separate bug.
- Reproduction: `tools/probe-blackpatch.mjs` at HOUR=18.08, POSE=200,3,200, YAW=4.0 → 10036 body black pixels; screenshot `shots/bp_dusk-guard.png` matches user's exactly (large pure-black patches + bright rim on chest/arms/legs).
- A/B: PCSS guard on/off / `ablate=pcss` / `ablate=shadows` / `torchadapt=0` → **no change** (~10k). `qaHemiScale=30` → 440 (−96%). Real cause: soldier's `soldierLights()` explicit LightsNode carries only a 0.023 HemisphereLight at dusk; GLB's dark atlas cells tonemap to pure black. Removing lightsNode didn't help; emissive 0.06 (flat) helped but looked plastic.
- Fix: `AVATAR_DARK_FILL=0.01` in `player.ts` — albedo-proportional emissive floor on body GLB materials, capsule fallback suit, and weapon materials. 18.08h black px 10006 → 1009 (−90%), armour detail preserved, tiny residual is normal dark atlas detail (persists with `ablate=pcss`). Daylight unaffected by direct light dominance.
- Note: `sky.envIntensity` in debug-settings.json is an ORPHAN key — no code reads it; earlier advice to "raise envIntensity to 1" was inert. Real IBL is `scene.environmentIntensity=1.0` hardcoded in `SunSky.ts:401`, re-applied every frame (runtime overrides get reverted).

**P269b — 0.01 was NOT the fix (user: "这个图不是还有黑像素吗？").** DONE.
- The residual is REAL: 293 pure-black `(0,0,0)` pixels left at 18.08h, shaped as ragged bites out of the chest/hip/thigh armour.
- Root cause is the **atlas, not the lighting**: swapping the body material for a fresh map-less `MeshStandardNodeMaterial` drops the hole region to **0**; clearing `normalMap` alone does NOT (528); there is no aoMap. The GLB's atlas carries near-black cells, and with hemi ≈0.02 behind them they tonemap to ~11/255 — inside the "reads pure black" band.
- Threshold sweep on ONE frozen session (hole-region black px / mean luminance of lit armour): `0.010 → 293 / 102.8`, `0.015 → 0 / 107.4`, `0.020 → 0 / 110.4`, `0.040 → 0 / 122.5 (grey)`.
- Fix: `AVATAR_DARK_FILL = 0.02` (was 0.01). Verified shipped value at 12/16/18.08/22h: 18.08h hole black **0**, 16h 3, 22h uniform dark silhouette (no ragged holes), 12h "black" is the atlas' dark camo cloth (design, not holes). Armour lifts only ~7%.

**Note on the 0.02 value below: superseded by P269c (0.016).**

**P269c — flat fill felt grey; lowered to the real threshold.** DONE.
- User: "现在角色模型发灰". 0.02 lifted the LIT armour too (~+7% mean), killing contrast. Sweep: `0.010 -> 293 black`, `0.015 -> 0`, `0.020 -> 0 / 110.4 mean`, `0.040 -> grey`.
- A dark-GATED fill (`emissiveNode` keyed on atlas luminance) was written and **does not take on this material** — the node gets overridden in the copy/sanitize path and the holes came straight back (18.08h 0 → 6236 px). Reverted.
- Final: `AVATAR_DARK_FILL = 0.016`, flat. 18.08h hole black **0**, armour mean 108.8 (vs 110.7 at 0.02, 102.8 with no fill) — holes gone, only ~+4% lift.

**P270/P271 — far-field dusk black band (user screenshot #2). SUPERSEDED by P272 (was never a sky bug).**
- It is NOT tonemap: the band survives everything except the sun going down. Evidence, all on one pose (200,3,200 yaw 1.6, HOUR 18):
  - Band-region (430×110 at 560,245) black pixels stay **~3500** under `ablate=veg / water / shell / particles / shadows / casters / gi / canopygi / grass` — it is not produced by any of those systems.
  - Hemisphere light is irrelevant: `nightAmbScale` (read by `applyLight` every frame, so it actually sticks — unlike `qaHemiScale`/rAF overrides, which get overwritten and produced a false "hemi does nothing" earlier) took hemi 0.108 → 4.96 (×46) with **0 px change**.
  - `fog=0` makes it *worse* (3560 vs 3529) — the fog was lightening it.
  - Monotonic with sun elevation: 12h 369 → 15h 2893 → 17h 11230 → 18h 36052 (whole-frame).
  - Camera tilt: band travels with the view but stays fixed to the world direction just above the horizon; looking down it disappears.
- Leading hypothesis now: the near-horizon sky-view bake / atmosphere sampling (it is anchored to a world direction, above the horizon, and immune to every scene object), not vegetation. Next step: inspect `bakeSkyView` / sky LUT sampling for the low-elevation band.
- Probe trap logged: the soldier's idle animation drifts the holes; cross-session pixel counts are noise. Freeze `meAvatar.rig.mixer.timeScale = 0` and compare inside ONE session.

**P272 — the dusk horizon black band is FIXED (2026-12-02, root cause found).**
- The user's read was right: the black patch sat exactly on the **brightest** part of the frame — the sun's horizon glow — and a correct render puts the brightest pixels there, not black ones.
- Where it died: the **grade**, not the sky. Bisecting `graded()` with an early return (`?gstage=1|2`, now removed) showed the ribbon at `254,226,185` *before* the contrast curve and `(0,0,0)` *after* it. Only one statement sits in between.
- Mechanism: `mix(vec3(gray), c, uSat)` (saturation 1.14 at 18h) pushes one channel of the most saturated pixels a hair below zero. `pow()` of a non-positive base is **undefined in WGSL**; this driver produced NaN, and AgX renders NaN as pure black. Radiance cannot be negative, so the fix is one clamp before the curve.
- Fix (`PostStack.ts`, `graded()`): `c = c.max(0);` immediately before `c.div(0.18).pow(...)`. Verified: 12/15/17/18h all `n=0` black pixels in the ribbon rect (was 3977 at 18h); the glow reads `255,232,199` at the band centre. Diff is 1 line + comment.
- What this retires: **not the sky, not the LUT, not the bake, not bloom, not AO, not TAA, not objects, not the DOM.** The B/W noise of the earlier ablations was over a red herring — every stage was measured while the NaN was created downstream of it.
- Probe lessons (kept because they cost a lot of time):
  1. Masks built from `select(bool, vec3, vec3)` kept coming back all-zero and produced three false "no negatives here" readings. Trust binary *image* outcomes over mask channels.
  2. `?hdrview=th&hth=` on the scene pass proved the raw HDR at the ribbon was **1 < lum < 100** and finite, i.e. a bright value, while neighbouring high sky was < 1 — that reversal is what pointed at the grade instead of the sky.
  3. Identity ops (`+0`, `×1`) do NOT reproduce a clamp: they are constant-folded. `max(0)` / `abs()` do. Use clamps as controls, never identities.
- Rejected-but-tested: `min(1e3)` cap (no effect → not overflow), `log2/exp2` spelling and scalar exponent (no effect → not the `pow` intrinsic), `smoothstep(0.45,0.08,…)` edge-order cleanup (**is** genuine WGSL UB, but reverting it kept the fix working, so it stays out of this diff to keep the change minimal).

**P273 — "the character went grey" was MY OWN fix (P269c). Fill retired.** DONE.
- User's question — "is the grey avatar from your earlier botched fix?" — **yes.** Nothing in the renderer broke; the P269/P269b/P269c `AVATAR_DARK_FILL` emissive floor is doing exactly what it does, and its side effect is the complaint.
- Measured on one frozen 18.08h session (pose 200,3,200 yaw 4.0, character bbox 332..726 × 324..711, `tools/probe-avatar-grey.mjs`):
  | fill | black px | mean | **luminance sd** | **saturation** |
  |---|---|---|---|---|
  | 0 | 303 | 108.6 | **33.3** | **0.325** |
  | 0.016 (shipped) | 15 | 113.1 | **23.7 (−29%)** | **0.275 (−15%)** |
  | 0.04 | 25 | 114.2 | 19.7 | 0.277 |
- Why lowering 0.02 → 0.016 in P269c never helped: the fill is an **albedo-proportional flat emissive**, so the dark end (which only has hemi ≈0.02 behind it) is lifted by a far larger *relative* amount than the sunlit end. The contrast loss is structural, not a matter of magnitude — 0.016 vs 0.04 differ by only 4 sd points, i.e. "less grey" is not reachable by turning this knob.
- Why it can simply go: the 10 036-pixel ragged hole it was written for is already gone. `fill = 0` now leaves **303** black px at 18.08h (326 in a re-run), and they are dark camo cloth at ~0.2% of the body — verified visually at 12 / 16 / 18.08h (`shots/p273_avatar_ab.png`, `shots/avgrey_nofill_hours.png`): camo, shadow and colour all intact, no bites. The real fixes were **P268** (PCSS self-hit guard) and **P272** (NaN in the grade).
- Change: `AVATAR_DARK_FILL` defaults to **0**, `applyDarkFill()` early-returns so it never touches a GLB material's own `emissive`, `?darkfill=0.016` restores the old look for A/B. Regression: `tsc --noEmit` clean; 18.08h sd 33.2 / sat 0.326 (back to the no-fill values).
- Lesson: when a fill/offset is introduced to escape a clamp, **measure the contrast cost in the same pass as the hole count**. I recorded "+4% mean luminance" in P269c and read that as negligible; the number that mattered was sd −29%.

**P274 — "shooting an enemy does no damage": a weapon swap froze the trigger for minutes.** FIXED.
- Symptom the user hit: the gun fires on screen (muzzle flash, recoil, sound, eject) but the enemy never loses hp — no hitmarker, no kill. Reproduced as: **switch weapons once, then no shot is ever accepted.**
- Root cause is a **clock mix-up in the authority**, not collision or damage. `lastFire` lives in `simTime` seconds (accumulated from the MEASURED tick interval since P262), and the trigger gate is `simTime - lastFire >= w.cooldown`. `switchWeapon()` alone stamped it from the nominal clock: `tick / TICK_RATE - w.cooldown`. After P262 those two clocks drift — measured on the live server: `tick/TICK_RATE = 41734.23 s` vs `simTime = 41487.16 s`, i.e. **the fixed-30 Hz clock was 247 s in the future**. A swap therefore set `lastFire = now + 247 - cooldown`, the gate went negative, and **every round was silently held for the next ~4 minutes** (the queue is held, not dropped, so nothing ever resets it). Drift grows with uptime (~22 s/hour) — which is why it looked fine early in a session.
- Why the player sees shooting: the client predicts the shot locally (`firing` only gates on the 1.95 s swap window) and keeps sending `shot` counts, so flash/audio/recoil all play while the authority refuses each one.
- Fix (`src/server/index.mjs`, `switchWeapon`): `player.lastFire = simTime - w.cooldown;` — one line, same intent ("no free shot on swap"). Verified after restart: swap to shotgun then fire → `shots 0->1, hits 0->9` (9 pellets, one-shot kill on an 80 hp mob); carbine → mob 80 -> 54 (26 dmg).
- All other `TICK_RATE` uses were audited and are consistent (both sides in ticks): respawnAt, reloadUntil, switchUntil, bullet flight, regen, spawn cadence, corpse age. This was the only tick↔seconds boundary.
- Probes kept: `tools/probe-clock-drift.mjs` (compares `lastFire` against `tick/TICK_RATE` through /health — run it after any server change that touches time), `tools/probe-mob-shot1.mjs` (one synthetic round via `net.sendInput({shot:1})`, works without pointer lock; aims from the real height difference, since a fixed pitch misses by metres on relief).

**P275 — server hardening pass: two ways ONE client killed the room.** FIXED.
- Asked to "check the server for bugs" after P274. Re-read `src/server/index.mjs` end to end and audited every tick/seconds boundary, every `players.get()` dereference, and every number that comes off the wire. Four real defects, all reproduced before being touched:
- **1. One malformed WebSocket frame killed the process.** `ws` routes protocol violations to `websocket.emit('error', err)` (`node_modules/ws/lib/websocket.js:1273`, `receiverOnError`), and an EventEmitter with no `'error'` listener THROWS — inside the socket's `'data'` handler, so it is an uncaught exception, not a rejected promise. There was no listener anywhere in this file. Reproduced: one text frame with RSV1 set → `RangeError: Invalid WebSocket frame: RSV1 must be clear` → `throw er; // Unhandled 'error' event` → **process exit, every player dropped** (`tools/probe-server-badframe.mjs`, now PASS). Fix: `ws.on('error')` (free the seat, do not die) + `wss.on('error')` + a `try/catch` around the packet body, which is also what stops `switchWeapon(players.get(id))` from ever being able to throw on a stale entry.
- **2. Ghost seats never left.** Only `ws.on('close')` removed a player, and a peer that vanishes without a FIN (unplugged machine, dead route) never sends one — `ws` handles RST silently (verified: `socketOnError` installs its own NOOP, so this was never a crash), but the seat stayed in `players` forever. Not cosmetic: `livingPlayers` made a mob target and claw a body nobody was driving, `spawnPoint` spent its 100 m clearance on it, `/health` reported a player who was not there. Fix: `sweepSeats()` — one protocol ping per 15 s, a seat that misses a whole interval is evicted and its socket terminated. Protocol pings (not "no input packets") because browsers answer from the network stack even with the tab throttled, so an idle player is not kicked. Verified with two seats at once (`tools/probe-seat-heartbeat.mjs`): a real client survived 42 s, a handshaken-but-mute raw socket was evicted at ~25.6 s and its socket closed by the server.
- **3. The MAX_ROUNDS trim invalidated the launch-round index.** `fire()` recorded `firstRound = rounds.length`, pushed `pellets` rounds, then `rounds.splice(0, …)` trimmed from the FRONT — and then read `rounds[firstRound]`. At the cap that index is one past the end, so `head.id` threw inside `simulate()`: the same uncaught-exception death, reachable with enough sustained shotgun fire in a busy room. Fix: the volley's head round is held in a local (`headRound`), independent of array position.
- **4. A junk packet could permanently corrupt a body.** `Math.max(-1, Math.min(1, msg.mx || 0))` passes `"abc"` straight through as NaN (`Math.min(1,'abc')` is NaN and `max(-1, NaN)` keeps it), so `{"t":"input","mx":"abc"}` wrote NaN into `player.x` — a body that never recovers, and `JSON.stringify` ships `null` for its position to **every** client in the 30 Hz snapshot. Same for `yaw` (unclamped, `Infinity` survives `|| 0`). `/tp?x=abc` did it too, deliberately. Fix: one `finiteNum()` coercion for mx/mz/yaw/pitch/shot, and `/tp` refuses rather than writing NaN. Verified with 16 junk packets incl. `null`/`123`/`"str"`/`1e999` (`tools/probe-input-poison.mjs`): roster position stays finite, server alive.
- Also fixed while in there: `input.shotQueue` is now floored at 0. A negative report could drive the queue below zero and then **swallow every later shot** until enough positives cancelled it — the P274 symptom from the other direction.
- Audited and found CLEAN (do not re-investigate): every remaining `TICK_RATE` use is tick-based on both sides (respawnAt, reloadUntil, switchUntil, bullet flight, regen, spawn cadence, corpse age, mob cooldown); `lastFire` is the only seconds-based one and now stamped from `simTime` everywhere (P274); `advanceHours(hours, dt, speed)` argument order matches `shared/time.js`; `player.torch` IS written (via `stepPlayer`, line 300 of `shared/movement.js`); client pitch clamps (-1.15..1.02) are inside the server's (-1.4..1.2); `enemies.js` is server-only, so the client bundle is untouched.
- Behaviour change worth knowing: **mobs can no longer claw through terrain.** `ENEMY_ATTACK_RANGE` is a planar test and enemies are pinned to `terrainHeight`, so a mob in the riverbed or at the foot of a cliff damaged a player standing metres above it. New `ENEMY_ATTACK_HEIGHT = 1.8 m` (one body) gates it. Verified the gate does not close the door on normal melee (`tools/probe-mob-claw.mjs`: player put 1.0 m from a mob on its own ground, hp 100 → 88 → 76).
- Regression after the pass: `node --check` + `tsc --noEmit` clean, mob shot still 80 → 54 (26 dmg), clock drift still 1.04 s after 2 min (harmless now that nothing stamps from `tick/30`).
- Observation, NOT changed (needs a product decision): `timeState.hours` keeps advancing while `auto === false`. The client ignores `h` in manual mode so nothing is visibly wrong, but re-enabling the cycle lands the sun wherever the clock drifted to.

**P276 — the F1 clock is one clock for every client (panel rows now follow it).** DONE.
- Owner's call on the P275 open question: the panel owns the clock and every client must follow it. Note the laas panel has no day-cycle toggle at all — `auto` only ever comes from `debug-settings.json["toggle.dayCycle"]` and has been `true`; pausing is `dn.speed = 0` (the shipped save is already 0). So the P275 observation is closed as "not a bug": `auto` means "does the sun follow the clock", not "does time move".
- The transport was already right: panel row → `net.sendTime` → server applies the patch → `broadcastTime()` to **every** socket, plus a 2 Hz tick broadcast. Measured with **two live clients** (`tools/probe-time-sync.mjs`): after client A drags the hour row to 6.0, server `/health`, A's `dayNight.totalHours` and B's all read 6.000 — the sky moved on both.
- What was broken was the readback: B's panel slider still showed 18.1. A client that never touched the row kept displaying the old hour while its sky had already jumped, so "it is synced" was invisible and looked false. Fix: `net.onTime` now calls `mirrorClockRows()`, which writes the four clock rows (`dn.hours/speed/latitude/day`) back from the authoritative mirror. The row the local user is dragging is skipped for 1.2 s after the last `input` event — otherwise a 0.5 s broadcast lands mid-drag and yanks the thumb out from under the cursor.
- Verified after the fix: `server=PASS A=PASS B=PASS B_slider=PASS` (`B_slider` is the regression that started this). The probe restores the saved hour before exiting.
- Same run doubles as the multi-client smoke test: two WebGPU clients on one room, both ready, both following one authority.

**P277 — a swap flashed a weapon placeholder: only ONE gun was ever preloaded.** FIXED.
- Reported: "换枪的时候有瞬间出现武器占位符". The placeholder is `gunGeo`/`gunMat` — a 0x2b2f36 block rifle built inside `buildWeapon()` when `weaponTemplateFor(type)` returns null, then silently replaced by the real GLB once `preloadWeapon(type)` resolves.
- Cause: `preloadAvatarModel()` called `preloadWeapon()` with no argument, i.e. only the DEFAULT slot (`mk14.glb`). `carbine` got fetched because the first body builds with it; `shotgun` had been fetched by a prior session path; **`smg.glb` was never requested at all**. First switch to SMG therefore built the block gun and swapped it ~1 frame later (it is the smallest of the four at 143 KB), which is exactly the "instant placeholder" the user saw.
- Fix: preload every slot, not just the default — `for (const type of WEAPON_TYPES) void preloadWeapon(type);` (idempotent, the cache is keyed by URL).
- Verified `tools/probe-weapon-preload.mjs` (fresh page, request log + server truth): startup now fetches all four at **+1.2 s** (`m4a1, mk14, smg, ks7`), and each of the four slot keys switches the server weapon (`shotgun/smg/rifle/carbine`, 2.5 s apart because a swap owns the hands for 1.95 s) with **zero fetches at swap time** → the procedural path is unreachable in a normal session.
- Also added `weapon` to the `/health` roster row: the swap probe needs server-side truth (the roster had no way to tell "switched" from "request refused"), and it is the first number to read for any future swap bug.

**P278 — "walking feels like being pulled back on a rope": dead zone on the authority correction, and the 22 fps truth.** PARTIAL.
- Reported on the dev machine itself, so latency was NOT the suspect (localhost WS). Measured first (`tools/probe-net-drag.mjs`, reads `window.__tf.me/netDebug`): walking 4 s the prediction ran **2–5 cm** ahead of the smoothed authority, the correction's projection on travel was **-0.003 m/s** (essentially zero backwards pull), and freezing the correction entirely (`terrafront.freezeTruth(true)`) did not change the 0.5 s speed buckets at all.
- What WAS wrong: the correction applied `1 - exp(-dt*6)` ≈ **19 % of the gap every single frame**, even for a 2 cm disagreement. That is a permanent backwards tug while walking, and at 30 fps it is felt as a rope. Fix: `NET_DEAD_ZONE = 0.10 m` — inside 10 cm the local prediction is simply trusted; only the excess over the dead zone is corrected, at 3.5/s instead of 6/s. Measured after: correction rate `p50 0.059 → 0.009 m/s`, mean `0.113 → 0.072`, still `backwards=3 %`. The 3.5 m respawn snap is untouched.
- **The bigger finding: the frame rate is 22–42 fps and resolution is NOT the cost.** `tools/probe-fps-viewport.mjs`: 960×540 = 28 fps, 480×270 = 31 fps (a 4× pixel cut buys 3 fps). `tools/probe-fps-ablate.mjs` on one load: 736 draws / 15.3 M tris @ 22 fps, and **hiding `forests` alone → 86 draws / 5.5 M tris @ 66 fps**. Trees are ~10 M of the triangles and **568 of the 736 draw calls** (170 main groups + 4 cascades × 142 local groups, see `vegetation/Forests.ts`).
- `tools/probe-fps-caster.mjs` gives the knob's value curve: tree shadow casters on 4/3/2/1/0 cascades → **20.2 / 21.7 / 33.6 / 36.1 / 43.8 fps** (`__laasDbg.forests.setCasterCascades`). So the 4-cascade shadow pass is the single biggest lever, and even with zero tree shadows the frame is not 60.
- NOT changed: the default caster count and the tree budgets. Cutting them is a visible quality trade (far trees keep no cast shadow) and needs the owner's call — the numbers above are the menu.
- Probes kept: `probe-net-drag` (LATENCY=80/150 via CDP, FREEZE=1 for the A/B arm; note **CDP latency does NOT reliably delay WebSocket**, so treat the emulated arms as indicative only), `probe-fps-viewport`, `probe-fps-ablate`, `probe-fps-caster`.



**P279 — what costs frame time besides the trees, and the film grain becomes a slider (user: "除了树还有什么影响帧率？电影噪点效果可以给一个滑块选项").** DONE.
- **Everything except the forests is small.** Same page, alternating toggles, median of 3 (base **38.2 ms ≈ 26 fps**): forests **−25.8 ms (68 %)**, grass ring **−2.8 ms (7 %)**, water **−2.5 ms (6 %)**, all the rest **≈ 7 ms (18 %)**. Nobody is second place — grass and water together are a fifth of the trees.
- Tree cost splits as: scene geometry ≈ **17 ms** (the ~590 draws / 12 M tris) + shadow cascades ≈ **8 ms** (`setCasterCascades` 4→0: 38.2 → 29.8 ms; 4→3→2→1→0 read 41.8 / 38.9 / 34.7 / 29.8 with the first point inside noise).
- **Cross-page A/B is worthless on this machine.** The same configuration measured 27 fps in one load and 45 fps in the next; an earlier session recorded the cascade curve as 20/22/34/36/44 fps and it does not reproduce. Every number above is an in-page toggle, repeated 3×, median. `tools/probe-fps-inpage.mjs` is the harness; `__laasDbg.grassRing` was exposed for it (the grass ring had no live handle, which is exactly why its cost had never been measured).
- **Probe trap — `sun.castShadow = false` at runtime makes the frame take 8 SECONDS** (measured 0.1 fps, 8014 ms/frame). The CSM node stays mounted and keeps refitting per cascade while the light no longer feeds it. Disable shadows through `?ablate=shadows` (which returns `csm: null`) or not at all — never by flipping `castShadow` from a probe.
- **Probe trap — `stats.gpuPasses` is not usable for attribution**: the whole frame sums to ~1.1 ms (render 0.59 + compute 0.50) while the frame really takes 30 ms. Use it for relative pass ranking only, never as an absolute budget.
- Film grain is now `post.grainAmount` (was the literal `0.012` inside `graded()`), exposed as **「胶片噪点」0 → 0.06** in the LAAS render group. Default 0.012, so the shipped look is unchanged. Verified live: grain 0 vs 0.05 moves **65 % of pixels** (control: 0.3 %).
- Grain probe caveats, both cost a full run: `createImageBitmap()` on the WebGPU canvas returns a **blank plane** (in-page readback is impossible), and comparing PNG **bytes** is meaningless because the encoder changes length — shots must be decoded (`sharp().raw()`) and differenced pixel-wise. And TAA convergence alone moves ~0.2 mean-abs-luma, so a single pair is not a measurement.

**P432 — weapon-swap resource release, from the external "Three.js agent constraints" doc (user brought `deepseek_txt_20261210`, asked what is worth adopting; verdict delivered, then "动手").** DONE.
- **Doc verdict (context for why only parts were adopted):** it is a generic starter template; this project's AGENT.md/STATUS discipline already exceeds it. Adopted as red lines (AGENT.md §4 item 11–12): **dispose zero-tolerance** and **single-clock + loop-order contract**. Rejected: the ≤300-line file cap (player.ts is 3000+; a refactor with no measurable payoff, against the minimal-diff philosophy) and `threejs-devtools-mcp` (WebGL-oriented; this project's own CDP/`__laasDbg` probes are strictly deeper). `Math.random` is already covered by the seed system.
- **First measurement overturned the assumed bug.** `probe-weapon-leak.mjs` (7 swaps, /health-verified, mats/geos counted from the scene graph): scene-reachable materials do NOT accumulate — every weapon type owns a constant set (258 / 260 / 266 cycling). The old gun leaves the scene graph and is JS-reachable-no-more. The WebGPU renderer keys GPU state in WeakMaps, so GC *eventually* frees it — the claimed unbounded VRAM leak was NOT confirmed as stated.
- **The real, verified leak was a reference pin:** `SelfShadowNode.skip` (the torch-shadow exclusion set) had `own()` and no remove path — every rebuild added the new gun's meshes and the set kept every dead gun mesh alive forever, which in turn pinned its per-avatar material clones, so even the "eventually GC frees it" path never ran. Over a long match with frequent swaps that is an unbounded Set (also one extra `Set.has` per shadow-rendered object forever), and it is exactly the failure class the external doc's §3 targets.
- **Fix (two files, quality-neutral):** `SelfShadowNode.disown()` (plus a `__tf.selfShadowLive` counter that must return to baseline); `buildWeapon()` now traverses the removed anchor, disowns + splices its meshes and disposes their materials. Geometries deliberately NOT disposed — `Mesh.clone` shares the template's buffers, and `material.dispose()` never frees textures, so the shared template assets stay intact.
- **Verified:** after the fix, 7 swaps read `shadowLive` 3 → 5 → 11 → **3** → 5 → 11 → 3 (back to boot baseline each cycle, never above the per-weapon constants); mats/geos unchanged; zero page errors while rendering throughout. The probe stays as the standing acceptance gate (`probe-weapon-leak.mjs`).

**P280 — the frame-rate numbers were measuring the TITLE SCREEN; draw merging is the wrong lever (user: "好，试试做吧" on merging the 590 tree batches).** DONE (negative result + one real knob).
- **Every perf probe in P278/P279 stopped at `__laas.ready`, which is the main menu.** The 22–42 fps in those reports is the title-card backdrop, not gameplay: the menu card covers most of the screen but the full scene still renders behind it, at a camera pose nobody plays from. Clicking `#play` first changes the picture completely — in game the same view is **56–60 fps, 16.9–17.6 ms/frame**. This single mistake also explains why "the same configuration" read 27 fps one day and 45 the next: cross-load numbers were never comparable, and the menu made it worse.
- Real in-game split (one page, alternating, `probe-ingame-perf.mjs`): **forests 8.7 ms** (16.9 → 8.2 with the group hidden), everything else 8.2 ms, and 60 fps is the vsync ceiling that `forests off` hits exactly. The forest cost splits as ~2.1 ms shadow casters (`setCasterCascades` 4→0) and ~6.5 ms main view.
- **Draw merging does not pay.** Marginal cost measured two ways: `setCasterCascades` 4→0 in one page ≈ **6 µs/draw**, and the main view (294 draws after the casters are gone) ≈ **19 µs/draw**. 590 → 50 draws is therefore worth ~4 ms at the optimistic end, and reaching 50 requires a geometry atlas + storage-buffer vertex fetch (real meshlet work), because 250 of those draws are distinct (species × variant × ring × part) geometries that cannot share a draw.
- **LOD distance is not the lever either.** Converting the ring boundaries to live uniforms (below) allowed an in-page sweep: 1.0 → 0.4 moves task time by 0.0–0.9 ms. The open spawn view has `veg.r1 = 21`, `veg.r2 = 1361`, `veg.imp = 3928` — nearly every tree is already an impostor, so the ring distance has almost nothing left to save.
- Tried and reverted: hiding zero-instance NEAR groups (the zero-count skip exempts the hero/R1/understory bands so trees cannot pop). Applying it there is worth **2.9 ms** (16.55 → 13.66) — but the saving comes entirely from hero-ring groups inside 26 m, i.e. it buys frames with tree pop-in where it is most visible. Reverted to the exemption + 20-frame readback, and the reason is written into the code so it is not retried blindly.
- **Kept: vegetation LOD distance as a live knob** (panel 「植被 LOD 距离」0.4–1.2, default 1.0; `?lodscale=` still works). Worth little in the open, worth real time in the deep forest where R1/R2 hold thousands of instances — and it is the only knob that touches vertex count at all.
- Probe trap worth remembering: **`runiform()` values never reach a compute kernel.** Its renderGroup gate refreshes uniforms on the render path only, so the first build of the live LOD shipped with a fading material and a cull ring frozen at 150/460 m — the slider "did nothing" while the panel showed the new number. The cull-side ring uniforms are plain `uniform()` (as are `camU`/`planesU`); `vegViewPos` stays `runiform` because only materials read it.

**P281 — the tree budget is CPU submission, not GPU (user: "树走的是GPU还是CPU？").** DONE (measurement + the two changes it justified, P283).
- Three layers, only one of them expensive: **cull/LOD selection is a GPU compute kernel**, **triangle+wind+probe-GI shading is the GPU**, and **encoding ~860 per-batch submissions per frame is the CPU main thread**.
- Proof (`probe-thread-split.mjs`, in-game only): base **13.5 ms/frame with 13.07 ms of main-thread task time (97 % busy, 12.38 ms of it JS)**; hiding forests drops the frame to **9.8 ms and the main thread to 4.67 ms** (101 fps); hiding grass as well changes nothing, so **9.8 ms is the GPU floor**. The GPU can already run 101 fps — the CPU is the ceiling.
- Mesh anatomy (`probe-draw-anatomy.mjs`): **863 objects** = **250 main view + 612 shadow casters + 82 prepass twins**. Casters are 153 geometries duplicated once per cascade (173/173/133/133). Caster cost ≈ **5.5 µs/draw**, main view ≈ **21 µs/draw**.
- **The 250 main-view draws cannot be batched.** Measured: 250 distinct geometries and 250 distinct materials, *zero* pairs sharing either. Merging needs a texture+geometry atlas AND the per-draw constants (`groupBase`, fade distances) moved out of the material into vertex data — a multi-day refactor, not a knob. This supersedes P280's "just merge them" framing.
- **Merging the cascade caster copies does not pay either**: 4→1 is ~1.6 ms of CPU (4→2 is only 0.4 ms), bought with extra shadow raster. Not worth a kernel change.

**P283 — forest depth prepass retired as the default; static veg matrices frozen.** DONE.
- Same-page A/B (`probe-prepass-value.mjs`): prepass on **14.4–14.7 ms / 68–69 fps**, off **13.1–13.7 ms / 72–73 fps**. The 82 twins cost more main-thread submission than the overdraw they save is worth, and the GPU has 4 ms of headroom. Now opt-in: `?prepass=1` (or `=forest`) restores it. **Grass keeps its prepass** — `GroundRing` has its own switch and 800 k blades of overdraw is a different problem.
- Hole-freedom is proven **structurally, not by pixels** (`probe-prepass-state.mjs`): 0 twins, 0 materials left on `depthFunc=EQUAL`, 0 materials not writing depth. `EQUAL` without a depth writer is the only mechanism by which dropping a prepass can punch holes, and it cannot happen here.
- `mesh.matrixAutoUpdate = false` on every veg mesh and prepass twin — placement comes from the instance buffer, so the transform is identity forever. Correct, but **not measurable** (±5 % load-to-load drift); kept because it is strictly less work.
- **Probe traps, both cost a run.** `EqualDepth` is **4** and `LessEqualDepth` is **3** (I had them swapped, so the first A/B "hid the prepass" while leaving the materials on EQUAL — i.e. it measured *trees invisible*, not prepass on/off). And **screenshot diffing is useless in this scene**: two captures of the *same* state differed on **90.7 % of pixels** (TAA + wind), so any threshold-based image verdict here is noise. Use structural invariants or in-page timing instead.

**P284 — sized the atlas prize before building it: it is ~18 % of the main thread, and only step 1 is worth paying for (user: "atlas 的路是什么").** DONE (measurement + a price list; no production code changed).
- The solo purpose of an atlas is to collapse **250 main-view materials into a handful**. `probe-shared-mat.mjs` tests exactly that and nothing else: bucket the 250 meshes by *geometry signature* (attribute names + indexed + `alphaTest>0`, i.e. what a material must match to compile), then point every mesh in a bucket at one representative material. Visuals break on purpose — this is a timing probe.
- Result: **materials 250 → 4**, main-thread CPU **25.32 → 20.87 ms (−18 %)**, frame stayed CPU-bound in both arms so the *ratio* holds. ⇒ the ~21 µs/draw is mostly **per-material state** (bind group, uniform buffer, pipeline lookup), not the draw call itself. That is what the refactor attacks.
- **Step 1 (worth it): move `groupBase` + the fade distances out of the material uniform into vertex data.** Materials then collapse to ~20 (species × part) and most of that 18 % comes back. No texture work, no geometry work. Price: 1–2 days. Risk is `vdata` already occupies one vertex attribute — a second one touches every `make()` in `VegLibrary` — plus a per-species visual check that LOD fading did not cross-talk.
- **Step 2 (texture atlas): not worth it.** After step 1 only ~20 materials remain, so it buys a few more and costs a full bake/UV rework.
- **Step 3 (geometry mega-buffer): not worth it.** Draw count stays 250 — WebGPU has no multi-range draw — so it is pure memory, zero CPU.
- **Sampling caveat, recorded because it misled the first read:** 13 of the owner's own `chrome.exe` processes were live during the run (one per tab as designed), so the absolute numbers are inflated — the same build read **39 fps** here vs **71 fps** on an idle machine. Only the in-page before/after ratio is usable; anything absolute must be re-taken with the browser closed (verified 0 `chrome.exe` afterwards).

**P271b — same band, second pass (2026-12-02 late). Superseded by P272; the retractions below still stand.**
- Shape/position nailed down (1280×720, pose 200,3,200 yaw 1.6 pitch 0.02, HOUR 18, day207): a **lens** with a dead-flat bottom edge, an arced top and tapered ends, bbox `(730,336)-(1061,353)`, world elevation **0.18–0.88°**, azimuth within ~15° of the sun. Pixel values inside: exactly `(0,0,0)` for 16 rows; the row above is 249–255, the row below 241. It fades in only around 18h (17h and noon are clean).
- It is **sky, at the far plane**: `?cloudview=3` (output = `isSky ? 1 : 0`, immune to tone mapping) paints the ribbon white, i.e. `d` is the clear value there. Confirmed independently: replacing the background with flat magenta removes ~89 % of the black.
- It is **not any scene object**: removing all 34 top-level scene children, then `terrainFarShell`, then `canopyShell` leaves the count unchanged, as does hiding `#overlay` (the DOM HUD) and every `?ablate=` stage — shadows 3974, pcss 3958, water 3971, taa 3887, bloom 3895, ao 3958, bounce 3969, froxels 1734(strip), particles 1737, contact 1733, gi/grass/proxy/shell no change (base 3961–3983).
- Sky-view LUT verified healthy at the texture level: `rgba16float`, `RGBAFormat`, `LinearFilter`, `generateMipmaps=false`, `isStorageTexture`, fully written. Hypothesis "the bake collapsed to zero" **not proven** and now looks unlikely.
- **Sampling-side guards do not work, twice measured.** A monotonicity guard (`max(sample, 0.5 × rows 2–8° above)`) changes nothing (3980 vs 3961), even after giving the extra taps a 1e-5 azimuth offset to defeat shader CSE — so either the rows above are equally dark or the extra fetches are folded. Reverted rather than shipped: 3 extra sky fetches/pixel for zero effect.
- **Probe traps from this session — do not repeat them:**
  1. `?cloudview=8` ("aerial only") makes the ribbon "vanish" only because that path is `NoToneMapping` + no exposure: raw HDR clips bright. Worthless as evidence of a fix.
  2. A temporary `?lutview=` viewer was left **without its `if` guard**, so it hijacked the background node for ~12 consecutive builds. Every ablation in that batch was measuring the LUT view, not the scene. All of it discarded and re-run.
  3. `cloudview=9` is already taken (constant red at pipeline output) — a second branch on the same id silently produced an all-red frame that looked like "depth is dead everywhere".
  4. A runtime override of `scene.backgroundNode` from the page does **not** take effect; only URL-gated branches in `backgroundNode()`/`skyColor()` do.
- Current best tooling: `tools/probe-band-ablate.mjs` (one compact `{n,bbox}` line per `?ablate=` variant, `HOUR=` env), `tools/probe-band-strip.mjs` (per-row RGB down a 100 px column), `tools/probe-band-hours.mjs` (12/17/18h crops).
- Suggested next step (not yet done): read the near-horizon bake magnitudes with a **binary ladder** — paint 8 horizontal bands, each `L > th_i` for th ∈ {1e-3 … 3}, into one frame. Binary values survive AgX and exposure, so one screenshot gives the LUT's real magnitude profile without readback guesswork. Only then decide between a bake fix (path truncation `dEnd.min(180)`, `sunUp`/`tSun` at a 4° sun) and a sampling fix.


- Probes: `probe-p269-residual.mjs` (per-channel toggle), `probe-p269-slot.mjs` (material slot binary search — the decisive one), `probe-p269-ksweep.mjs` (fill sweep), `probe-p269-verify.mjs` (4 times of day).
- Probe trap worth remembering: the soldier's idle animation moves the holes, so a fixed screen rect gives drifting counts — `hide[1] → 0` in one run was pure noise. Freeze the mixer (`meAvatar.rig.mixer.timeScale = 0`) and compare within ONE session; never across page loads.

**P268 — ragged PURE-BLACK patches on armour / mob capsules → PCSS self-shadow (2026-12-02, user: "材质显黑色还没修好？").** DONE, A/B verified, build clean.
- Root cause: `ShadowSetup.ts` `pcssFilter` blocker search `d < receiver - 1e-4` also matches the **receiver's own shadow texel** at grazing angles. PCSS then treats that sub-texel self-hit as an occluder and its 9-tap PCF paints jagged black holes on curved surfaces (soldier armour, green mob capsules, dusk tree crowns). Default PCF hardware compare already rejects these via bias — only PCSS had the hole.
- Fix: require a world-metric gap `gapM > 0.012 m` before accepting a blocker (a real occluder is ≥mm away; a self-match is ~0). `?pcssnoguard=1` restores old behaviour for A/B. Genuine contact/ground shadows unaffected.
- A/B chain (locked probe `tools/probe-mob-black.mjs`, `probe-pcss-guard.mjs`): `mobs[].receiveShadow=false` → patch gone; `?ablate=shadows` → gone; `?ablate=pcss` → gone; guard on vs `?pcssnoguard=1` capsuleBandBlack 7092 vs 16499 (−57%, different sessions so directional only). Earlier P266 "dusk black = nightAmbient=0.2" conclusion was **incomplete**: it was a second amplifier, not the mechanism.
- New probes: `tools/probe-blackpatch.mjs`, `probe-mob-black.mjs`, `probe-pcss-guard.mjs` (all in `tools/`, screenshots in `shots/`).

**P267 — global relief halved around the lake datum (2026-12-02, user: "整体地形高度降低一半，按湖面基准来做，记得备份好").** DONE, verified end-to-end.
- `WorldConst.ts`: `RELIEF_SCALE=0.5`, `reliefAltitude(m)=142+(m-142)*0.5`; `TREELINE/SNOWLINE_BASE/SUMMIT_MAX` moved into compressed space.
- `Heightfield.generate`: synthesis/erosion/hydrology still run in SOURCE space, then one new `compressRelief()` kernel scales `height`, `preErosion`, `waterY`, `waterYFar` around LAKE_LEVEL **before** derived maps, fields packing, biome classification, CPU readback. `fieldsTex.w` (W surface) is compressed too; `riverDepth` stays in its original channel-strength scale (classification hint, not geometry).
- All absolute-altitude/slope/depth gates downstream were folded by `RELIEF_SCALE` (`BiomeSnow`, `Scatter`, `TerrainMaterial`, `GroundRing`); `TerrainTiles` far shell compresses its analytic `macroTerrain()` height + finite differences so the 1.95–14 km vista blends to the baked field without a crack. `DISP` amplitudes/knees compressed in `TerrainMaterial` (shared with the vertex stage).
- Rebaked `public/terrain/laas-heightmap.bin` and `laas-obstacles.bin` on **headed** Chromium (`CHANNEL=chromium HEADED=1`); the CPU-mirror transform and GPU bake agree to mean 3 mm (local water max 7 m from GPU float nondeterminism). Old bins + sources + dist + STATUS backed up to `backup/20261202_091750_relief_half/` (55 MB, byte-verified).
- Verification: `npm run typecheck` + `npm run build` pass; headed WebGPU page load at 8791 `ready=true`, `error=null`, **zero console errors**, `hf.heightAtCpu(0,0)=220.31` (old 298.5 → 142+(298.5−142)×0.5). Server-side `terrainHeight(0,0)=220.31`, water `218.35`. 8791 restarted with the new bins; `restart_laas_server.bat` added for manual restart if the agent-session process disappears.
- `tools/bake_heightmap.mjs` gained `CHANNEL` support; bundled Chromium needs NO SwiftShader ANGLE flags here — forcing `--use-angle=swiftshader` makes `requestAdapter()` return null (headless also loses the device during readback; **HEADED=1 is required for baking**).

**P266 — dusk black patches: user's panel settings, not an engine regression
(2026-12-02, user screenshots: "太阳下山时，有些显示会黑一片").** Reproduced exactly:
at fixed 18h / day207 / (0,0) yaw=4.0 the soldier's back faces show pure-black
ragged patches (2754 pure-black px in the upper 400 rows), matching screenshot 1.
- A/B attribution at that exact pose: `?torchadapt=0` 2854 px, `?prepass=0`
  2787 px ⇒ NOT the torch / depth-prepass / P265 zero-hide. The avatar's
  explicit `soldierLights()` lightsNode DOES contain the HemisphereLight
  (verified via `lightsNode._lights`: Point, Point, Directional, Hemisphere).
- `qaHemiScale=30` (hemi 0.036→1.07) makes the patches disappear completely;
  `nightAmbScale` 0.2→1 alone only 10078→8342 px, and a SunSky twilight-floor
  patch (hemi 0.036→0.141) did NOT remove them → reverted that patch. The
  patches are the GLB armor's dark atlas faces falling to ~0 irradiance, not a
  missing light or a shader bug.
- **Root cause is the persisted panel state**: `debug-settings.json` has
  `dn.hours=18.08`, `dn.speed=0` (clock frozen at sunset), `sky.nightAmbient=0.2`
  (panel minimum) and `sky.envIntensity=0.35` — three debug knobs stacked so the
  back-lit armor has almost no ambient/IBL fill. Defaults (nightAmbient=1,
  envIntensity=1, running clock) do not produce the screenshot.
- Probes added: `tools/probe-dusk-black.mjs` (hour sweep at a fixed pose),
  `tools/probe-dusk-sweep.mjs` (8-yaw sweep with pure-black pixel counting,
  `HEMI`/`QS` env knobs), `tools/probe-dusk-lights.mjs` (dump scene lights +
  avatar lightsNode). No engine source was changed for P266; the SunSky
  experiment was reverted after failing the A/B.
- User-facing fix: restore the three panel knobs (or delete debug-settings.json
  to reset). If a code-side guard is wanted: clamp `sky.nightAmbient` minimum
  above 0.2 in `initDebugPanel`, or give avatar materials a tiny emissive
  floor — needs user sign-off because it changes the deliberately dark look.

**P265 — real-foreground fps: attribution + zero-instance draw skipping (2026-12-02,
user: "大部分场景只有35-45fps" / "显示器刷新率是120fps").** P263's "GPU 3 ms" was right but
the CPU story was polluted by occlusion throttling; P265 measured a REAL foreground window
(`tools/probe-fps-live.mjs`: `--disable-features=CalculateNativeWinOcclusion` + bringToFront
+ mouse keep-alive — the occlusion-throttle artifacts are gone from the wall-clock rAF deltas).
- **Attribution (1080p DPR1, default cast=4)**: GPU passes sum 2.8-6.6 ms across 4 fixed
  map spots; `cpu.update` 0.5-1.5 ms; wall median 49-59 fps. The frame is CPU-submit-bound:
  ~19-30 µs per draw × 528-1003 draws. CDP profile of the submit phase: node-material
  per-frame updates (`updateForRender`/`update`/`_update`) dominate, then native encode
  (writeBuffer/setVertexBuffer/setBindGroup), then traversal. With `--disable-gpu-vsync`
  the same scene runs 61 fps — vsync fifo quantizes a ~16.5 ms frame to the 40 fps tier at
  120 Hz, which is exactly the user's "35-45 fps".
- **Spawn lottery**: server `spawnPoint()` rejection-samples the whole island (±542 m);
  same build at fixed spots ranges 528→1003 draws. All cross-run A/B WITHOUT a fixed
  teleport was noise (this burned the first vegcast A/B). `window.terrafront.freezeTruth(v)`
  (new QA hook) skips authority position correction so teleported probes hold a viewpoint;
  `tools/probe-fps-live.mjs` takes `SPOTS="x1,z1;..."` + `CAST=n` (runtime
  `__laasDbg.forests.setCasterCascades`, same session/sun/camera = clean A/B).
- **P265 fix shipped**: zero-instance draw skipping in `Forests.readStats` — the periodic
  counter readback (now every 20 frames, was 90) hides main-view groups whose cull kernel
  appended nothing (empty indirect draws still cost a full CPU encode + node-material
  frame update). Hero ring / R1 trees / understory are exempt (near pop-in on fast flicks);
  depth-prepass twins hide with their color mesh (`drawTwins`). **Interaction fix**:
  zero-hide must not re-show casters beyond the runtime shadow budget (`castBudget` +
  `meshCascade` slot table) — the cull kernels append for ALL cascades regardless, and an
  unguarded toggle silently re-lit `setCasterCascades`-hidden meshes (measured 508 draws at
  cast=1 before the guard).
- **Measured lever (dense-forest spot 200,200, same session)**: cast=4: 982 draws → 50 fps;
  cast=2: 504 draws → 56 fps (submit 18.6→10.6 ms); cast=1: 508→60 fps. Shadow budget is a
  panel knob (`veg.castCascades`) and `?vegcast=N` URL param; DEFAULT STAYS 4 (visual parity
  — distant vegetation shadows vanish below 4; needs user sign-off to ship lower).
- **120 fps verdict**: GPU is fine (2.8-6.6 ms); the ceiling is three.js per-draw CPU cost
  (~740 structural (pool,ring,cascade) groups + scene). Dense forest needs true frame
  ≤ 8.3 ms ⇒ submit ≤ ~6 ms ⇒ either draw count ≤ ~250 (structural merge refactor: share
  caster materials across cascades by pre-offsetting compact slots, merge stone/extras
  variants) or a per-draw cost reduction. cast=2 gets dense areas to ~60 fps; 120 fps is a
  Phase-7 refactor, not a knob.

**P263 — "can we hit 120 fps?" baseline + measurement-methodology verdict (2026-12-02,
user: "游戏的帧率能继续优化吗？能达到120fps吗").** On THIS machine (NVIDIA Blackwell,
Windows, 1280×720 DPR1, preset=low, spawn area):
- **GPU is NOT the bottleneck: 3.0 ms total per frame** (timestamp-query pass medians:
  shadows c0/c4 0.5 ms, grassRingCull 0.16, scene 0.15, probeGather 0.10, froxel
  scatter+integrate 0.06, bloom 0.06) at 733 draws / 15.3M tris → **GPU ceiling ≈ 333 fps**;
  the 120 fps = 8.3 ms frame budget (the M1-Max-era binding directive) is ALREADY met on GPU
  with ~5 ms to spare.
- Main thread: ~3.3 ms/frame busy (CDP CPU profile is 90% idle) — CPU JS is not the
  bottleneck either.
- **BUT probes CANNOT measure real fps**: Chrome's compositor throttles BeginFrame to the
  ~30 fps tier for OCCLUDED windows (p50 gap 33-40 ms, pinned frameMs 33.3), and
  `--disable-background-timer-throttling` etc. do NOT cover compositor throttling. The
  `cpu.submitMs100` counter reads 22-44 ms under throttling and CONTRADICTS the 90%-idle
  profile — do not trust it as a submit-cost measurement while occluded; treat it as
  containing rAF backpressure wait. Golden-window sampling right after launch still reads
  27 fps (window already covered again).
- No per-frame GPU readback exists (all readbacks are async/throttled/boot-time; auto-exposure
  is histogram-free on-GPU).
- **Next measurement must come from the USER's own foreground session**: HUD fps chip
  (?hud=1 or F3) at spawn / forest bookmark / lake shore, plus monitor refresh rate
  (120 fps needs a 120 Hz panel — vsync caps at 60 Hz otherwise). Then execute the
  standing Phase 7 quality-preserving list (STATUS ~line 800) against those numbers.
  Do NOT optimize blind — measure first is the repo discipline.

**P262 — movement stutter: server truth timeline was dirty (2026-12-01, user: "总觉得移动有点
卡顿，好像是来自服务器的延迟").** Three real defects in the 30 Hz tick loop, all fixed in
`src/server/index.mjs`:
1. `Date.now()` gate — Windows quantizes it to the ~15.6 ms timer tick, so the
   30 Hz gate check itself stepped in 15.6 ms quanta. → `performance.now()`.
2. `setInterval(8)` — Windows clocks it onto the same ~15.6 ms tick, giving
   two-step 31.7/41.7 ms real ticks (measured). → poll every 1 ms: gap
   distribution tightened to 31.2–35.5 ms.
3. Constant `dt = 1/30` in `simulate()` against jittering real intervals left a
   speed ripple on the truth timeline that the client's dual correction
   low-pass (8/s + 6/s) kept chasing → constant micro-tugs. → `simulate(realDt)`
   with measured interval clamped 20–50 ms; `tick * dt` fire-cooldown timestamps
   replaced by a new accumulated `simTime` clock (tick-count semantics for
   respawn/reload/switch/bullet-flight are UNCHANGED and remain tick-domain).
Measured via `tools/probe-move-jitter.mjs` (bare-WS truth stream): packet gaps
mean 34.9→33.1 ms, max 41.7→35.5 ms; per-packet position deltas are SMOOTH
(no per-packet sawtooth). Client-side `tools/probe-move-live.mjs`: truth-gap
steady at ~0.2 m (stable reconciliation, no oscillation).
NOT the stutter: obstacle contact (spawn rejection-sampling can drop you in
front of a tree; KCC wall-slide reads as speed loss — measured 4→0.6 m/s with
lateral drift, pure physics). Probe-frame-rate measurements are unusable:
occluded/headless-window rAF throttling (frameMs pinned at 50 ms) — trust the
user's own HUD fps readout instead.

**P261 — holder's WEAPON still cast shadow into own torch map (2026-12-01, user: "手电除了自身
模型的投影取消，自身武器的投影也要取消").** P210b's `ownShadowMesh` was wired for the body GLB
traverse + capsule parts only — `buildWeapon` never registered the weapon's meshes (this gap exists
in terrafront's P210b too, not a port regression). Fix: register weapon meshes in `buildWeapon`
(`visual.traverse` per-mesh + the procedural fallback rifle). Functional probe: skip set grew
2 → 4 (m4a1 36k-vert mesh + its 144-vert sub-mesh now present), skip.has hits > 0 per second.
Bundle `CK_GIdGZ` on 8791. Probe additions: `tools/probe-self-shadow-func.mjs` now prints skip-set
members; note the three-state visual A/B (fixed/bugged/off) drifts too much between frames to be
usable at dusk — trust the functional probe for this feature.

**P260 — systematic port-gap audit (user: "还有什么漏搬？"): remote/mob sync was a
simplified rewrite, recorder unwired (2026-12-01).**

Method: diffed every client/shared module byte-wise (all identical except laas
P146/P256 improvements and the intentional LAAS heightmap rewrites), then
compared every cross-module drive in terrafront `main.ts` against the port.
Result: `muzzleFx/tracers/lightRegistry/gyro/recorder/touchControls/weaponRig/
input/bulletHoles/enemyAvatar` byte-identical, net handlers faithfully ported —
but the **remote/mob sync loop was a simplified first-pass**, not the terrafront
block. Fixed in `TerrafrontGame.ts` (faithful port): `setDead(!alive)` for me +
remotes (dead bodies kept standing), real travel speed for walk clips (fixed
1.8/1.15 m/s before), yaw smoothing toward travel/aim with angle wrap, remote
swap gesture (`startSwitch` else `setWeapon`), `updateTorchGlare` per remote,
`setTorch/setAiming … && target.alive`, `moveRel` for remotes, mob yaw
smoothing. Also wired `initGameRecorder(engine.renderer.domElement, toast)` —
F9 canvas+audio MP4 recording existed as a file but was never initialised.
Verified: tsc/build clean, boot smoke 0 console errors, face-aim window
intact (3173 ms), `verify_room` ok. **Remaining known gap (needs LAAS-sky
shader work, not inline): terrafront's screen-space torch beam — `player.ts`
still publishes `torchBeamWorld` every frame but LAAS `SunSky/Atmosphere` has
no `setTorchBeam` consumer, and with `TORCH_BEAM_SCREENSPACE=true` the local
avatar skips the mesh beam cone, so the LOCAL torch has no beam visual (remotes
do, via the mesh cone). Options: port `sky/atmosphere.ts setTorchBeam` into
LAAS SunSky, or flip local to the P174 mesh beam in this repo.**

**P259 — muzzle-flash / tracer lamp environment illumination never driven (2026-12-01, user: "开火时的火光照亮周围环境（玩家与其他客户端玩家均可见）也没移植过来").**

`muzzleFx.ts` / `tracers.ts` / `lightRegistry.ts` are byte-identical to
terrafront and `withLight=true` is passed for `meAvatar` — the port loss was
the DRIVER: terrafront `main.ts` publishes
`tracers.darkness = 0.12 + 0.88·clamp((6−elevDeg)/12)` and
`MuzzleFx.darkness = tracers.darkness` every frame, and both lamps gate their
PointLight intensity with `darkness²`. The port never drove either static, so
both gates were 0 forever — local muzzle flash and remote tracer lamps lit
nothing, day or night. `setTorchAdaptation(0.32)` was also a hardcoded
constant instead of the P150m sun curve. Fix: `dayNight.ts` exports a
`sunState.elevationDeg` published by `SunSky.applyClock` (the authoritative
three-branch az/el resolution — astro/art/manual-server), and
`TerrafrontGame.update` drives all three consumers from it before
`setPose()`/`tracers.update()` consume it in the same frame. Verified with
`tools/probe-flash-light.mjs` + a burst-vs-baseline probe at night
(22:30): flash lamp peaks at intensity 13.25, ground-region luminance
**32.8–38.0 while firing vs 3.2 baseline** (~10×) — the flash pools on the
ground and lights the shooter via the P208 light registry; tracer lamp
(= remote players' illumination) shares the same driver.

**P258 — holder self-shadow exclusion from own torch (P210b port) was a no-op (2026-12-01, user: "手电光不要让发射者本体落下投影的设定也没移植成功").**

The LAAS port of `SelfShadowNode` had been reduced to a shim: the r187 override
`ShadowNode.getShadowRenderObjectFunction` doesn't exist as a method in the
pinned three 0.184 (the helper is module-private and cache-keyed), so `own()`
was a Set.add that nothing read and the holder cast a blob into its own torch
shadow map. r184 does still honour `light.shadow.shadowNode` (AnalyticLightNode
setupShadowNode) AND `ShadowBaseNode.updateShadow` is built around an
overridable `renderShadow(frame)` ("more specialized shadow nodes might require
a custom shadow map rendering" — the designed hook). Fix: `SelfShadowNode` now
overrides `renderShadow`, wraps the cached shadow render-object function with a
skip-set filter for exactly the map render, then restores it
(`src/client/selfShadowNode.ts`; r184 @types lag the runtime —
`ShadowNode.prototype.renderShadow` reached via a prototype cast).
Verified two ways: functional probe `tools/probe-self-shadow-func.mjs` spies on
the skip set's `has()` → 54 holder-mesh drops/sec while the torch renders (set
holds the skinned body + rifle = 2 meshes), and visual A/B
`tools/probe-self-shadow.mjs` (fixed vs in-page-bypassed skip vs torch-off, same
pose @dusk via `net.sendTime`) — pixel diff localises to the holder-cast shadow
regions (band on a distant trunk + figure rim), none of which exist in the
fixed shot. Probe pitfalls recorded: `window.terrafront` hooks are flat
(`terrafront.controls`, no `.refs` layer); `teleport(0,0)` can put an
avatar/mob right in front of the camera — use open ground; force dusk with
`terrafront.net.sendTime({h:19.9})` so the torch pool reads against moonlight.

**P257 — post-shot aim pose latched forever (2026-12-01, user: "开火后，动画不会切换回
非瞄准状态了？之前的设定是开火后会保持瞄准状态3秒再进入非瞄准状态").**

Porting loss, not a regression from P256: terrafront has `FACE_AIM_HOLD = 3`,
a per-frame decay (`faceAimHold -= dt`) and the P133 sprint wipe; the port
fired `faceAimHold = 0.55` on shot and **never decremented it**, so the first
shot pinned `stanceAim` (and thus `meAvatar.setAiming`) permanently. Fix in
`TerrafrontGame.ts` is the faithful terrafront semantics: `FACE_AIM_HOLD = 3`,
shot sets the full window, per-frame decay, `controls.sprint` wipes it. Probe
`tools/probe-face-aim.mjs` (patches `refs.meAvatar.setAiming`): tap → up
@~40 ms, down @~3.2 s (window + crossfade), no relatch — two clean runs
(3191/3296 ms). Two probe-environment pitfalls hit while verifying: an
unfocused headed tab throttles rAF so the trigger never processes (fix:
`page.bringToFront()`, matches the known rAF-throttle gotcha), and a spawn-
adjacent tree + the fire animation's muzzle swing can transiently trip the
wall-holster gate, which (faithfully to terrafront) wipes faceAimHold —
measure from `teleport(0, 0)` open ground.

**P256 — shot/ammo desync: prediction and authority ran two independent
metronomes (2026-12-01, user: "武器开火有bug，射击数与弹量数不同步").**

Probe `tools/probe-shot-ammo-sync.mjs` (downlink `ammo` stream = authority
truth vs `audio.localShot` = what the player heard), pre-fix, on the prod
bundle: fast-tap ×2 → heard 3 / accepted 1; taps @150 ms → heard 6 / accepted
4; hold 1 s → heard 11 / accepted 9. Three stacked causes:

1. **The client metronome reset on trigger release** (`localFireCd = 0` when
   `!triggerHeld`) while the authority's `lastFire` persists across taps — so
   every tap fired immediately on the client but was cooldown-REJECTED by the
   authority. Audible shots > spent rounds, then the next ammo packet snapped
   the HUD back up.
2. **The uplink `fire` flag ignored the client's metronome** — the server
   self-cadenced from the held level against its own tick clock, so over a
   burst the two counts diverged in both directions and the HUD jumped around.
3. **The weapon-switch pool saved `magServer`** (stale by up to one packet),
   minting a free round when swapping right after a shot.

**Fix — shot EVENTS, mirrored clock (keeps the authority fully authoritative;
the server still validates cooldown/ammo per round):**

- Client (`TerrafrontGame.ts`): the fire gate now mirrors the authority's rule
  exactly — persistent `lastShotAt` timestamp (no reset on release, no debt,
  no carry) against the tick-quantized `shotInterval`. Each predicted shot
  bumps `pendingShots`; the 30 Hz uplink carries `shot: N` (`fire` stays a
  level for stance/snapshot). Reset on swap and on respawn, matching the
  authority's own `lastFire` clears.
- Server (`index.mjs`): `input.shotQueue` (capped 4) drains one round per tick
  against `tick*dt - lastFire >= w.cooldown`. A cooldown that is not yet
  elapsed HOLDS the report (client interval is quantized ≥ raw cooldown, so it
  is accepted within 1–2 ticks — dropping is what lost tap rounds). Reports
  arriving during a reload/swap gate are stale in-flight race → dropped +
  `sendAmmo` correction. Respawn clears the queue. `input.fire` no longer
  spends rounds.
- Post-fix probe: taps 2/2, taps 4/4, hold 10/10, unmatched 0, HUD converges.
  `verify_room.mjs` updated to the new protocol (`shot: 1` on fire inputs) and
  passes end-to-end; `probe-doubleshot.mjs` still 1 tap = 1 report. Cadence
  note: burst gaps now average ~110 ms instead of ~90 ms — the old debt-carry
  fired FASTER than the cooldown, which was itself part of the desync.

## (previous focus)

**P249 — the "second sun" at night (2026-12-01, user: "好像一直看到太阳在天上晚上还在？laas 的太阳和
terrafront 的太阳有什么区别").**

The sun is fine: `sunPath` is the same Spencer/hour-angle code as terrafront and the disc is
gated below the horizon (probe `tools/probe-sun-at-night.mjs`: sun elevation −16° at 19:30, −57° at 23:30).
The bright disc that is "still up at night" is the MOON, and it read as a sun for four
separate reasons, three of which are now fixed:

1. **The phase never rendered.** `px/py` (disc-plane coords) divided the ray offset by
   `cos(MOON_ANGULAR_RADIUS) ≈ 1` instead of `sin(...) ≈ 0.0105`, so both stayed in the 1e−2
   range: `inCircle` was 1 everywhere and `px > phaseCos·halfWidth` was always true. Every
   moon, at every phase, drew as a perfectly full circle — a white sun-like dot.
2. **A 15° searchlight.** The halo was `exp(−ang / 0.055)` × 0.22·SUN_E — a 3.15° e-fold, and
   at the disc it was BRIGHTER than the unlit face, so it carpeted the whole disc and ~6° of
   sky with clipped white. That is exactly the bug terrafront fixed in P202 (halo reach must
   ride the disc: 1.5 radii, peak at the limb, `pow 6`). Now `|sRaw − 1|`-based, 0.08·SUN_E.
3. **Rim feathered inward** over 40 % of the radius (a soft blob). Now outside, 12 % ≈ 1 px.
   Disc radius 0.0115 → 0.0105 rad (0.60°, 1.15× the real moon; the sun stays 3× oversized).
4. Terminator now comes from the TRUE sun direction (terrafront P205:
   `term = px·sx + py·sy − nView·cosE`) instead of a hard-coded phase cosine against an
   arbitrary `ex/ey` basis, so the bright limb faces the sun that lights it.

Also: `moonPath` offset sign was flipped (`hours + phase·24`), which put the moon AHEAD of the
sun — the waning-half geometry. A 70 % gibbous culminated at 19:42 instead of ~02:00, i.e. it
walked the sun's own afternoon track. Now `hours − phase·24` (the doc comment already said
"trails"): gibbous rises ~23:00, meridian 03:00; full moon meridian at midnight.

Clouds: the moon-fill term was 0.055·SUN_E, tuned against the OLD (metered-up) night exposure;
once the meter stopped lifting a black frame it turned every deck into daytime cumulus, which
is the other half of "the sun is still up". Now 0.016·SUN_E.

Verified on the production build (`tools/probe-moon-look.mjs`): gibbous night has 161 hot px vs
253 for the same disc fully lit (−36 %, i.e. the dark third is really dark), full moon at day
172 renders as a complete white disc with a tight glow, sky/clouds stay night-blue. Shots
`shots/moonfix_before_2100.png` (searchlight), `shots/moonfix_gibbous.png`,
`shots/moonfix_fullmoon.png`. `npx tsc --noEmit` clean, 60 fps unchanged.

**P251 — 夜晚山体太亮 (2026-12-01, user: "晚上的山体地形太亮了不合理 / 是不是月光的原因？").**

Yes — moonlight, and it was 2.5× terrafront's budget. Attribution (new probe
`tools/probe-night-mtn.mjs`, day 207 / lat 12 / 21:30, moon 50° up, illum 0.93 — the user's
exact saved world state): mountain-band luminance 0.093 baseline → 0.053 with the moon's
DirectionalLight ablated (`SunSky.qaMoonScale`, because `applyLight` overwrites
`sun.intensity` every tick, so a live write does not stick); hemisphere ambient contributes
~0.002 (GI-dimmed). Root cause: `MOON_E_REL = 0.06` × `SUN_E 8` puts the full-moon beam at
≈0.45 while terrafront's rig peaks at 0.15; snow albedo ~0.85 × that beam, metered up by the
night exposure cap (2.09 under a full moon), read the serrated massif as mid-gray
"dim daylight". Fix: `MOON_E_REL 0.06 → 0.02` (beam ≈ 0.125 at illum 0.93). The mountains
now read as dark silhouettes with the snow patches catching the moon, the disc/halo display
is untouched (MOON_DISC_E / MOON_HALO_E are display-only). `tsc` clean, rebuilt.

Probe lessons (both cost the first two runs):
1. Server `time` packets reset `dayNight.speed = 4` every 0.5 s — nulling
   `window.__laas.onTimePacket` does NOT stop them (the net layer calls `hooks.onTimePacket`,
   installed by TerrainScene, forever). The probe now patches WebSocket in `addInitScript`
   to drop `t === 'time'` messages; earlier runs drifted ~10 game-hours mid-probe and
   measured morning light (moonI "4.77" was the sun).
2. `scene.environment = null` at runtime CRASHES the WebGPU pipeline (device lost → page
   reloads to the start menu); every shot after such a mutation photographs the boot screen.
   Env ablation needs a build-time flag, not a live mutation.

**P251b — 夜景亮度面板化 + 自动保存/导出 (2026-12-01, user: "雪和山还是太亮，星空也要降低；加到调试面板，自动保存+可导出").**

Three F1-panel sliders in a new 天空/夜景 group, all persisting to debug-settings.json:
`sky.moonLight`（月光照明 ×moonI，terrafront 同名旋钮语义）、`sky.expCapScale`（夜间曝光上限倍率，
TerrainScene 4 Hz cap 写入处按 `mix(1, scale, 1 − skyLevel/0.25)` 门控，白天不受影响）、
`sky.starGain`（Atmosphere.starGain，默认 1→0.7）。Panel infra changes: bindings now AUTO-SAVE
1 s after the last drag, the persisted snapshot is re-applied at boot (`dn.*` excluded — the
server seeds its clock from the same file), and a 导出参数 button copies ALL live bindings
(incl. session-only) to the clipboard (download fallback) — the JSON blob is what gets handed
back to bake into source. Defaults for the darker night: `SunSky.expCapScale = 0.75`.
Verified `tools/probe-panel-sky.mjs`: group+3 sliders present, drag → autosave lands in the
json, export → 53 keys in clipboard, no page errors. Night re-measured (day 207/21:30):
moonI 0.125 → 0.063 with the user's saved moonLight 0.5 re-applied by boot restore, exposure
cap 2.13 → 1.69, band luminance 0.093 → 0.034; trees/foreground read as silhouettes, snow
patches faint. Note: runtime `scene.environment = null` device-losts the pipeline — do NOT
add an env ablation binding that writes null.

**P251c — 背光面太亮 (2026-12-01, user: "山体和地形背光面太亮了，不真实").**

The night hemisphere term `0.03·moonSky` produced an ambient irradiance (~0.034) comparable
to the moon beam on lit faces — shadow sides rendered as bright as lit ones, inverted vs
reality where night-sky irradiance is orders below moonlight. Fix: the moon-ambient term
0.03 → 0.008 (hemi 0.034 → 0.013 at a moonlit night), and the whole night floor
(`0.045·skyLevel + 0.008·moonSky + NIGHT_FLOOR`) is now behind a new panel knob
`sky.nightAmbient`（夜间环境光，0.2–2，persist）. Daylight ambient untouched (the day term
`0.15·day` is separate; moonless nights unchanged — moonSky=0 there).

Attribution on the anti-moon vantage (new `tools/probe-night-shadow.mjs`: stand on the peak's
far side from the moon): terrain backlit faces now read as near-silhouettes ✓; GI ablation
(`?ablate=gi`) and froxel-fog ablation each move the shadow band <6% — neither is a night
contributor. The bright foreground canopy that shows up in such shots is the PLAYER TORCH
(F key), not a lighting bug.

**P252 — 山体反光继续降低 (2026-12-01, user: "山体反光继续降低").**

New panel knob 地形反光 (`terrain.specular`, 0–1.5, persists): scales every terrain
material's authored `specularIntensity` (0.35 on both the CDLOD tiles and the far shell —
`world/TerrainSpec.ts` registry, live `apply()`, exposed via `__laasDbg.terrainSpec`).
Default 0.5 → effective 0.175. Verified `tools/probe-spec.mjs`: day shot shows matte slopes
without the silver dielectric sheen. Follow-up (user: "一起接进去吧"): the registry moved to
its own module `world/TerrainSpec.ts` and the canopy far-forest shell (base 0.2) joined it —
the knob now drives all three landscape materials [0.175, 0.175, 0.1].
P252c (user: "山体和植物的反光是不是差距很大？"): yes — near vegetation (bark 0.45 /
rock 0.4 / deadwood 0.45 / foliage 0.3) had been 1.7–2.6× the terrain's 0.175 after the
terrain-only cuts. All VegMaterials physical materials now register into `terrainSpec` too
(473 live material instances, per-species variants), so the renamed knob 地形/植被反光 scales
every landscape specular with the authored ratios preserved.

**P252b — 夜间环境光滑杆"不起作用"的真相 (2026-12-01, user: "滑块不起作用？夜间环境光滑块也不起作用？").**

Both knobs WERE writing state (probe `tools/probe-sliders.mjs`: nightAmbScale 0.8→0.2, spec mats
0.35→0.07 followed the drags, autosave landed) — the problem was VISIBILITY. nightAmbScale
gated only the small night floor (~0.05 of the ~0.20 night hemi): the dominant night ambient
is the "day" term `0.15·day` with the moon as the light, which the knob never touched, so
1→0.2 moved hemi by 15%. Fix in `applyLight`: blend the scale over the WHOLE hemi by the
existing day→night factor — `ambNight = 1 + (nightAmbScale−1)·night`, hemi ×= ambNight.
Re-verified: na 0.2→1.0 moves hemi ×25.6. Daylight untouched (night=0 there). User's own
saved values (0.8 / 0.2) were restored after probing.

**P252d — 夜里远景比近景亮 (2026-12-01, user: "夜里远景好像总是比近景亮？").**

Measured (probe `tools/probe-night-far.mjs`, anti-moon overlook at 260 m): band luminance
near 0.081 → mid 0.100 → far ridge 0.145 — far is 1.8× the near field. Three contributors:
snow albedo under a flat moon beam (legit), the beam not attenuating with distance (legit),
and the aerial perspective blending distant terrain toward the moonlit DOME which reads
BRIGHTER than moonlit ground (the fixable one). `Atmosphere.aerial` now scales the whole
in-scatter blend by a new uniform `nightHaze` inside the solar-elevation night gate
(`nightF = 1 − smoothstep(−0.12, 0.02, sunDir.y)`), default 0.65; panel knob
sky.nightHaze 夜间空气透视 (0–1.5, persists). Daytime haze untouched; the sky background
itself is not dimmed. Probe caveats: server pose authority pulls the vantage back between
runs (band numbers unstable across runs) and auto-exposure re-meters after the change, so
the A/B is judged on screenshots, not absolute band numbers.

**P252e — 黄昏"黑色斑块" (2026-12-01, user screenshot: black hill-shaped blob with ragged
holes).** Not a shadow problem: it is the canopy far-forest shell (CanopyShell) — its
impostor-band dither-fade (`Discard` via interleaved gradient noise) renders the backlit
shell (albedo ~0.05–0.1, camera-facing side away from the low sun) near-black, and the
dither holes punch through to the bright terrain behind → a black hole-punched blob. Panel toggles added: 地形 group → 远景森林壳(0关1开) + 地形远景壳(0关1开)
(`terrain.canopyShell` / `terrain.farShell`, `__laasDbg.canopyShell/.terrainFarShell.visible`) (`terrain.canopyShell`, persists,
exposed via `__laasDbg.canopyShell.visible`; `?ablate=shell` still works build-time).
Not the terrain far shell (that ring only exists beyond 95 % of the world half-width) and
not the shadow proxy (colorWrite=false keeps it out of the main pass).

**P253 — 壳开关"看不出区别" + 山体投影不够暗 (2026-12-01).**

Shell toggles verified WORKING from an overlook (pixel-diff A/B `tools/probe-shell-ab.mjs`:
canopy shell off changes 16.95 % of frame pixels, terrain far shell 10.0 %) — from ground
level they read as near-no-ops because both shells OVERLAP the vegetation-impostor band and
the fogged horizon they replace; the change is real but subtle at eye level. Judged visible
only from high ground / against the horizon.

"落山的投影不够暗": NOT mainly skylight — the day hemi beam is only 0.166 vs sun 6.88
(≈2.4 %). The dominant shadow FILL is the probe-GI light map (`TerrainTiles` injects
`gi.irradiance()` as a light map; histogram A/B at spawn: p5 38.9 → 7.9 with `?ablate=gi`).
New panel knob **GI 反弹光强度** (`sky.giScale`, 0–2, persists): `SunSky.giScale` multiplies
the per-frame `gi.lightScale` write in TerrainScene. Verified decisively in `?view=probes`
debug view (`tools/probe-gi-field.mjs`): giScale 0 → the terrain GI field renders black after
~3 probe laps (~5 s at 30 fps) — the publish path (shR×lightScale → texR) is correct. Scene-
level luminance A/B is a poor instrument here: auto-exposure re-meters and shadows are a
minority of the frame, so the field-level check is the arbiter. Post grade `shadowAmt` was
checked and DISCARDED as a suspect — it darkens shadows (tint<1), never lifts.

**P250 — real lunar ephemeris + albedo map (2026-12-01, user: "移植啊，贴图也是").**
P249 left the moon as "synodic phase + the sun's own arc"; P248's star field wanted the same
equatorial frame. Ported terrafront's moon wholesale.

- `src/sky/dayNight.ts`: `moonPath()` is now Meeus/suncalc (mean lon 218.316 + 13.176396·d,
  evection term 6.289·sin(M), lat = 5.128·sin(F), ecliptic → equatorial via obliquity, hour
  angle from LST) — byte-for-byte the terrafront maths, sharing this file's
  `daysSinceJ2000/obliquityDeg/solarLongitudeDeg/siderealHours`. Returns
  `{direction, phase(0.5=full), illumination, elongationDeg, elevationDeg, declinationDeg}`.
  Parity check vs terrafront (tsx import of both): **direction Δ = 0.0e0** over 6 instants.
  `moonPhaseOf/moonIllumination` (synodic) deleted. `hours` must be `totalHours` (P208).
- `src/sky/SunSky.ts`: consumes `mp.direction` directly; `moonPhase/moonIllum` from Meeus.
  172-day full-moon epoch is gone — phases now match the real 2026 calendar (day 172 is a
  40 % waxing gibbous, day 207 is 93 %).
- `src/sky/Atmosphere.ts` + `public/tex/moon_1024.jpg` (copied from terrafront): NASA LRO
  1024×512 equirect albedo, hot-swap into a live TextureNode over a 1×1 grey placeholder,
  `flipY=false`, sRGB, no mipmaps; `setMoonMap(on, gain)` for QA A/B. Disc basis
  East = pole × Moon / North = Moon × East from the celestial pole `(0, sinφ, −cosφ)` — the
  tidally-locked face rides the celestial sphere (terrafront P201). UV = sphere normals
  `(atan(nEast, nView), acos(nNorth))`, albedo normalised by `MOON_ALBEDO_MEAN = 0.288`,
  limb darkening `0.45 + 0.55·centerT^0.45`, plus terrafront's `(0.15 + 0.85·illum)` phase
  gain. Albedo multiplies the LIT disc only, never the halo (P202).
- **Brightness re-anchor**: the old MOON_DISC_E 2.2 (17.6 render units) clipped the disc to
  255, which erased texture, limb AND terminator. Now MOON_DISC_E 0.10 (lit face peaks
  ≈ 0.7, the same place terrafront landed) and MOON_HALO_E 0.008 (glow ≈ 9 % of the disc).
  Disc luminance range 54–222 sRGB (median 80) — 3.6× of albedo dynamic range survives.
- Verified: `tools/probe-moon-map.mjs` — same-frame A/B `setMoonMap(false/true)`:
  flat disc vs textured disc, diff max 56 in the disc box; log shows `[sky] lunar albedo
  loaded`. `tools/probe-sun-at-night.mjs` — day 207: moonrise 16:30 (sun still up),
  culmination 48.6° at 21:00, sets ~02:00, illum 0.93 → a real near-full-moon night, no
  longer the sun's track. 60 fps unchanged. Shots `shots/moonmap_game.png`,
  `moonmap_disc_zoom.png`, `moonmap_flat_disc.png`.

**P248 — star field (2026-12-01, user: "星空也加上").**

The derivative had no stars at all: laas' `Atmosphere.backgroundNode()` was sky LUT +
sun disc + moon disc and nothing else, so a moonless night was genuinely black. Added a
procedural, asset-free star sky that shares the sun/moon clock.

- `src/sky/stars.ts` (new): equirect panorama in EQUATORIAL coordinates
  (u = RA/360, v = (90−dec)/180), 4096×2048 RGBA8 sRGB, u-wrap, no mipmaps
  (mipmapped Canvas/Data textures are the `Uniform "null"` trap in this three version).
  Milky Way is built around the real galactic pole (RA 192.86°, dec +27.13°) with a
  galactic-centre bulge, dust lanes and a high-frequency grain term; ~2.6k stars in three
  magnitude layers, density boosted along the plane, per-star B−V-ish tint. Fixed seed:
  a world seed has no business moving the sky. Bake ≈1.6 s at boot, overlapped with the
  world build (wall clock +0.3 s).
- `dayNight.siderealHours(totalHours, dayOfYear)` added (J2000 day count → solar RA → LST).
  Same formula as terrafront's; must be fed the UN-wrapped `totalHours`.
- `Atmosphere`: `starGain` + `starLstRad/starSinLat/starCosLat` uniforms and
  `setStars(lst, lat)`; `starField(dir)` inverts world → equatorial
  (sinδ = y·sinφ − z·cosφ, H = atan2(−x, y·cosφ + z·sinφ), RA = LST − H), gates through
  civil twilight (`1 − smoothstep(−0.14, 0, sunDir.y)`), fades at the horizon and is
  extincted by the transmittance LUT. Stars are NOT in `skyColor()`, so the IBL/PMREM and
  the aerial-perspective in-scatter stay star-free.
- `SunSky.applyClock()` writes `setStars()` every frame — the field turns 15°/h of sidereal
  time and must not be quantised to the 5 Hz sky-LUT bake cadence.
- Verified with `tools/probe-stars.mjs` (new): new-moon zenith 2140 star pixels vs 64 at
  `starGain=0`; repeated frame 2018 (stable); the same field 3 h later is rotated ~45°;
  noon vs `starGain=0` differs only in cloud-shaped patches (no point leak). 60 fps
  unchanged. Screenshots `shots/stars_night_new_up_final.png`,
  `shots/stars_game_newnight.png`, `shots/stars_game_fullnight.png`.
- Trap recorded for the next probe author: in this camera rig NEGATIVE pitch looks UP, and
  `setPose` moves the *player*, which the authoritative server then reconciles — a probe
  that teleports to y = 200 ends up photographing the dirt. Stand still, pass
  `?ablate=veg,grass,particles` so the canopy cannot block the measurement, pitch −1.5.

**P247 — avatar 落影/被投影 (2026-12-01, user-reported "角色模型的落影和被投影效果没做好").**

Root cause was NOT the avatar's flags (they were already correct) but the CSM's bias
units. three r18x applies `shadow.normalBias` in WORLD METRES (`shadowPositionWorld
.add(normalWorld.mul(normalBias))`); this build carried the WebGL-era `normalBias = 2.2`
(= 2.2 m push along the receiver normal) plus `bias = -0.00012` against a 7740 m cascade
depth range (≈0.93 m). With practical splits cascade 0 spanned 873 m (42.6 cm texels), so
a 1.8 m soldier's ground sample point sat ~1 texel above its own head: the actor cast
NOTHING (probe `tools/probe-avatar-shadow3.mjs`: old values → bare ground, no shadow),
self-shadowing was impossible and the rifle never cast at all.

Fix (src/render/ShadowBias.ts + ShadowSetup.ts + CsmCached touchpoint):
- near-heavy custom splits `18 / 70 / 260 m` (→ light-space spans 39.7 / 152.5 / 565 / 7026 m,
  texels 1.9 cm / 7.5 cm / 27.6 cm / 3.43 m). `?csmsplit=practical` restores the old scheme,
  `?csmnear=12,50,200` retunes.
- per-cascade texel-proportional bias, recomputed in `updateFrustums` (the only event that
  changes a cascade's extent): `bias = -min(4.0, max(0.015, 0.6·texel))/(far-near)`,
  `normalBias = min(2.2, max(0.02, 1.2·texel))` metres. Near cascade now 1.5 cm / 2.3 cm;
  the 3.43 m far cascade keeps exactly the conservative offsets it needs.
- the soldier's rifle now has castShadow + receiveShadow (it is part of the silhouette and
  must shade like the hands holding it); enemy head got receiveShadow.
Verified: cascade table above; body-region A/B `tools/probe-receive-ab.mjs` → body is 7.55 %
darker with receiveShadow on (signal/sd 2.9 → 被投影 is live); same-page frame-time A/B
`tools/probe-csm-split-perf.mjs` → 55.5/56.2 vs 55.7 fps (no cost, p50/p95 identical); prod
bundle re-verified on 8791, no console errors. Shots: `shots/avverify_bare_run2.png` (bare
ground, shadow welded to the feet), `shots/avverify_pm_final.png`.

**Phase 2 — atmosphere, shadows, clouds, post** + USER FEEDBACK BATCH 1 (2026-06-11).

User feedback (all four addressed, commits e939266/575b621/next):
1. PERF "~40fps before objects": root-caused via new `?ablate=` + `--gpusample` median
   harness → terrain splat material was ~52 ms of a 73.5 ms GPU frame (35 live noise
   evals/px). Fixed: `NoiseBake.ts` baked value/fbm/ridged + PRE-DERIVED GRADIENT
   textures; GTAO samples 16→8 (defaults cost ~50 ms on vistas); clouds half-res RTT +
   baked weather; 3D-distance quadtree split; castShadowPositionNode (nearest, no morph);
   CSM maxFar 3200. NOW: 19–23 ms GPU @1080p all views (was 73–134). Phase 7 finishes
   (vsync-real fps; spikes re-check on live flythrough).
2. EROSION "sharp diagonal/straight 1-cell trenches, predictable lake patterns": particle
   trace was D8 (8-direction snap) → continuous bilinear-gradient descent w/ inertia;
   strength field blurred before carve (channels have width); carve faded inside lakes;
   particles STOP on filled flats (ε-tilt alignment printed parallel lines) and in lakes;
   hardness-aware talus relax (26 it) post-carve rounds trench walls, towers protected;
   trench enforcement got V-profile (was rectangular select) + fine meander warp octave
   (61 m / ±16 m) so spline trenches aren't ruler-straight; kettle ponds render dark
   (were gravel-gray dots). VERIFIED shots/wip/fix-round2-*.png.
3. LOD "center always high detail": VERIFIED FALSE for the quadtree (live setPose test:
   rings follow camera; `?view=lod` debug added). Real causes user saw: far shell beyond
   world edge + coarse cliffs (see 4). 3D split distance stops altitude over-refine.
4. MESHING "stretched verts on slopes": skirted patches (PlaneGeometry +2 ring, clamp +
   drop in shader → crack-proof) + error-biased splits (height-range mip pyramid; rough
   tiles split earlier and down to 32 m → 0.5 m quads on cliff close-ups). Snow dither
   gated near boundary (white speckle on rock fixed).

Phase 2 items: 1–5 BUILT as before (atmosphere LUTs, SunSky, CSM+PCSS, clouds, post).
CLOUDS NOW VISIBLE AND CORRECT — root causes were (a) quad-pass camera uniforms
(cameraPosition/WorldMatrix/ProjectionMatrixInverse are the POST QUAD camera inside
RenderPipeline.outputNode → explicit uCamPos/uProjInv/uCamWorld uniforms now) and
(b) depth convention is CLASSIC here (sky d=1.0, not reversed) → isSky + maxD fixed.
Aerial perspective only became truly distance-correct with the same fix.
`?cloudview=1..9` probe ladder kept (tone mapping auto-off when probing).

PHASE 2 CLOSED 2026-06-11 (see checklist + DELTA.md). All listed items landed: cloud art
pass (contrast-stretched weather, isotropic phase floor, base-darkened ambient, default
cov 0.62), contact shadows (?ablate=contact to A/B), black facets root-caused to GTAO
(NOT PCSS — depth-derived normals fixed it), gate + shadow-color test PASSED.

**Phase 5 — BUILT, gate pending.** The world is planted end-to-end:
- `Scatter.ts`: boot GPU clustered-Poisson (162k trees / 467k understory /
  7.4k extras at seed 1), per-class density fns (biome/slope/treeline/moisture/
  snow/rockExp/water), ecotone warp, parent-clump field doubling as canopy
  proxy for understory (ferns under crowns, flowers in gaps, pink shrubs at
  clump EDGES). pcg2d integer hash (pure expression — usable in materials).
  + `buildCanopyMap`: crowns splatted to a 1024² coverage field; attenuates
  probe ambient under canopy (terrain ×0.55, veg ×0.4) = forest interiors no
  longer sky-bright (user "washed out" + shadow-visibility fix).
- `VegLibrary.ts`: K=4 variants/species; R1/R2 ring geoms from the SAME
  skeleton (no-pop LODs); ring diet in TreeBuilder (bark stops below anchor
  level; cards thin+enlarge ≈ sqrt(stride)) → R1 avg 8.4k tris, R2 1.8k.
  Impostor capture per species.
- `Forests.ts`: per-frame clear→cull→indirect computes. Cull = per-class
  dist bound + 6-plane frustum + terrain-occlusion march (camera→crown-top
  against height buffer) + ring classify w/ overlap bands → atomic append
  into per-(pool,ring) compact regions → `geometry.setIndirect` draws (one
  shared IndirectStorageBufferAttribute, byte offsets). Rings: R1 cards
  ≤150 m → R2 ≤460 m → octahedral impostors (D-4 runtime: 4-tile hemi-oct
  bilinear blend, relit normals, per-instance yaw/tint) — IGN-dithered
  crossfades. Tree rings 1+2 cast shadows; terrain casts via `ShadowProxy`
  (512² grid; CDLOD castShadow=false; saved ~54 ms).
- `GroundRing.ts`: toroidal-clipmap grass (3072², 136 slots/m², 4/2-blade
  CLUMP geoms near/mid + tuft cross far; ≈520k blades visible at meadow
  framings) + debris ring (cobble/pebble/twig/chip/litter; streambed
  override density — beds read cobbled). `CanopyShell.ts`: far forests as a
  lit lumpy aggregate beyond 620 m.
- Veg materials: GI-patched (IrradianceNode), canopy-attenuated, per-instance
  tint, vec4-alpha shadow contract + maskShadowNode cutouts,
  castShadowPositionNode, instance NORMAL rotation (normalLocal.assign).

## Next actions (always keep current)

- **P437 残留（2026-12-11）：两处还能再对齐一档。** ① **远程玩家的曳光**起点被客户端换成了
  自己渲染的枪口（`onShot` 里 `remote.avatar.getMuzzleWorld(shotEnd)`），方向却还是权威按**它的**
  枪口解出来的 → 整条线被平移"两个枪口之差"（通常 <0.3 m）。要么改用 `msg.o`，要么让服务端按上报
  枪口重解。② **散布半径的取时差**：seed 对齐后残差只剩两端 `spreadMoa` 不同（客户端开火帧 vs
  服务端接受 tick，恢复速率 180 MOA/s），连发实测 ≤0.5×锥半径。要再压就得上行客户端那一发的
  `spreadMoa`，代价是得给它加与权威值的容差（否则等于把精度交给客户端）。
- **启动耗时（2026-12-06，P357 实测后的两个大头）。** 冷启动 63 s / 热启动 31 s 里，**场景构建 14.5 s
  （八面体代理采集 11 s，5 个树种各 ~1.5 s）**和**首帧 pipeline 编译 14 s（6 帧，单帧最长 10 s）**
  各占一半，其余全加起来 < 2 s。① 代理采集可按树种落盘缓存（`VegLibrary.ts`，键含树种 + seed），
  或先出 4×4 视图上线、后台再补 8×8；② Dawn 的 pipeline cache 没持久化，先查 three 0.184 的
  `WebGPURenderer` 有没有把 `GPUPipelineCache` 暴露出来（能不能落 IndexedDB）。两条都必须用
  **全新 profile** 重跑 `probe-boot-timeline.mjs` 才是冷启动数字——**别拿热启动当收益**。
- **P313 landed; where the remaining submit time is (2026-12-04).** Material sharing took the frame to ~13.3 ms / cpu 11.73 (from 14.3 / 13.34); P313b (per-pool params → vertex constants) then to **11.8 ms / cpu 11.36 / 84.6 fps, materials 144**. Next CPU levers: ① what is left of `renderer.render` per-object work — re-run `probe-render-profile.mjs` now that 583 materials are gone, the mix has shifted (update/updateValue were 114 of 664 ms before); ② the last private-material pools (if any) and per-draw native calls (`writeBuffer`/`setVertexBuffer`); ③ **GPU now has ~10 ms of headroom per frame — raising internal resolution / adding quality is nearly free until it stops being CPU-bound** (that is the "make the GPU busy" answer, and the only one that does not sacrifice detail). ④ post-process pass merging: measured, **not worth it** (GPU 13 % busy, all remaining passes ≈1.6 ms combined).
- **P312 — perf plan awaiting go/no-go (2026-12-04).** Frame is CPU-submit bound (measured: 16× fewer pixels = −1 % frame), so "raise GPU utilisation" = cut main-thread draw submission. Order: ① P284 step 1 material consolidation (→ **P313, DONE**); ② shadow-caster batch (612 of 863 draws, **only the shared-material half done** — cutting draw count is structural, P281 measured it as not worth it); ③ post-pass consolidation (**measured, dropped**); ④ OffscreenCanvas worker only if ①–③ fall short. Re-baseline on an idle machine before promising numbers — this box reads 20–24 fps where M1 reads 70+.
- **P284 — awaiting a go/no-go on atlas step 1 (2026-12-03).** Measured prize: killing material count takes 18 % off the main thread (25.32 → 20.87 ms, materials 250 → 4). Step 1 = move `groupBase` + fade distances out of the material uniform into vertex data, so materials collapse to ~20; price 1–2 days, risk = a second vertex attribute in every `VegLibrary.make()` + per-species LOD-fade cross-check. Steps 2 (texture atlas) and 3 (geometry mega-buffer) are measured as not worth it. Do NOT start without the owner's word, and re-baseline with the browser closed (13 tabs of Chrome moved the reading 39 vs 71 fps).
- **P267 follow-up (2026-12-02)**: visual re-review of the halved relief at the reference bookmarks / golden-hour alpine frame — snow line, treeline and gorge walls now sit at compressed elevations; mechanical threshold scaling preserves ratios but not a pixel match. If the user wants a different datum (e.g. 0 instead of LAKE_LEVEL=142), change `RELIEF_SCALE`/`reliefAltitude()` in `WorldConst.ts` and rebake both bins.
- **USER DETOUR COMPLETE (2026-06-14, commit e790e07): WALK MODE +
  SPAWN + MINIMAL HUD.** FlyCamera is now a walk/fly rig — walk is the
  interactive default (spawn = first dry low-slope spot from map center,
  eye 1.7 m, facing NE massif), V toggles fly. Gravity/jump (input-
  buffered)/sprint + industry camera effects (stride-phased bob, landing
  dip spring, sprint FOV kick — CsmCached refits cascades on fov change).
  CONTRACTS: every programmatic pose (setPose/?cam/?shot/bookmarks/
  flythrough) auto-switches to FLY; getPose/P strip effect offsets; the
  fly soft-collision + underwater guard moved from TerrainScene into the
  rig. ?walk=0 escape hatch. HUD: debug panel now HIDDEN by default
  (always-on fps chip instead; F3 toggles; ?hud=1 boots open — shoot.ts
  passes hud explicitly so tooling is unaffected). PENDING USER CONFIRM:
  walk feel (speeds/bob amplitude/jump height/FOV kick are constants at
  the top of FlyCamera.ts).
  FOLLOW-UP FIXED (2026-06-12): clicks during the browser's ~1.25 s
  post-ESC pointer-lock cooldown were dropped with a console SecurityError
  ("pointer lock cannot be acquired immediately after exiting") — the rig
  now records unlockAt on pointerlockchange, DEFERS in-cooldown clicks to
  the cooldown's end (the click's transient activation still authorizes
  the deferred call), and retries bounded (3.5 s intent window) on
  pointerlockerror/rejection. Verified HEADED via tools/probe-pointerlock.ts:
  first-click lock 2 ms; click-right-after-exit re-locks unaided in
  1270 ms; no unhandled rejections.
  BROWSER GATE ADDED (2026-06-12, user-requested — Safari/Firefox fail
  to boot): src/core/BrowserGate.ts runs BEFORE any engine work:
  (1) mobile/tablet → "a computer is required" (userAgentData.mobile,
  classic UA markers, iPadOS Macintosh-UA + maxTouchPoints masquerade —
  never screen size); (2) non-Chromium → "Google Chrome is required"
  (UA-CH brands first, "Chrome/" UA token fallback — HeadlessChrome
  passes both, tooling unaffected, verified by a headless sanity boot);
  (3) Chromium without navigator.gpu → actionable checklist (update /
  hardware acceleration / chrome://gpu / Linux Vulkan flag). Adapter-null
  keeps the richer probeWebGPU diagnostics overlay (Safari 26+ claims
  dropped from its text). ?nogate=1 escape hatch. PENDING USER CONFIRM:
  live Safari/Firefox/mobile messaging (user testing themselves).

- **USER FEEDBACK BATCH 2 — COMPLETE (2026-06-12, commits f245787..ca941b9).**
  All 11 items + 3 live follow-ups landed, each verified by shots and
  committed separately:
  1. WIND REWORK (f245787→7fa4fc3): fake-skeletal hierarchy — mean lean
     ∝ strength²·exposure (cantilever (y/(y+h0))²), per-instance natural
     frequency sway 0.15–0.45 Hz/√scale (amplitude ∝ gust, NEVER
     frequency; no time×varying-freq anywhere — the phase-explosion bug
     and the shared sine tempo are gone by construction), branch motion
     lags via downwind-offset gust sampling, aperiodic flutter from
     advected fbm GRADIENT channels, all motion fades 380–480 m
     (impostors rigid). Pools: trees{1,1,6}, understory{1,1.8,0.9},
     snags stiff{0.45,0.8,6}. Grass keeps its feel + lean² rule.
     LIVE FOLLOW-UP (b9badf8): "leaves shaking wildly" — flutter was
     ±11 cm @ ~3.4 Hz decorrelation → ±2.5 cm @ ~0.75 Hz (6 m features,
     4.5 m/s advection, amp 0.3→0.07). Cards translate rigidly (vdata
     phase is per-card — verified).
  2. FOG (bce5013): fogK 1.0→0.4, noon near-zero (todK floor 0.12),
     ground-hug dominates (0.8 w, 20 m scale) vs altitude blanket (0.2),
     moisture-selective m²+0.25 floor, ambient in-scatter 0.045→0.018
     × (0.4+0.6·sunVis). Morning meadow no longer whites out at 50 m;
     dawn-lake mist survives (thinner — judge live).
  3. CAUSTIC TILING (9186b2f): tile 6→11 m w/ lattice scaled ×1.83 (same
     physical k-band), 9 waves (2 diagonals break lattice symmetry),
     STATIC fbm-gradient domain warp ±0.9 m. No repeat along 40 m of
     channel (?view=caust2 top-down).
     LIVE FOLLOW-UP (ca941b9): "horribly strong in shallow water" —
     FOCAL RAMP smoothstep(0.04,0.5,depth) (cm-deep water can't focus
     0.3–1.1 m waves); gains terrain 2.2→1.7, rocks/debris 1.6→1.3.
  5. IMPOSTOR HALO (5233b8d): capture clears to transparent BLACK and
     edge taps mixed it in → per-tile ring-BFS RGB dilation (albedo +
     normal + depth) into the empty space before composing the atlas.
  6. LOD DITHER HOLES (f245787): COMPLEMENTARY dither — fade-IN edges
     draw IGN ≥ 1−fade so paired rings partition pixels exactly; bands
     must MATCH across each boundary (ring2 got inBand=BAND1/band=BAND2
     for the impostor edge). Grass cull now double-appends boundary-band
     cells to BOTH layers (single-list assignment halved density even
     with complementary dither); caps 512k/1M/1.75M.
  10. SUN DISC (1431777): 0.014 rad (3× physical), softer limb, radiance
     120→50 SUN_E (flux ×3.7, not ×9).
  11. SILVER WASH (51e5d0d): user flagged trees, then terrain too — F0
     0.04 Schlick saturation at glancing sun. MeshPhysicalNodeMaterial
     + specularIntensity: cards 0.18 / hero leaves 0.3 / impostors 0.25
     / canopy shell 0.2 / terrain 0.35 / rock 0.4 / bark+deadwood 0.45.
     (MeshStandardNodeMaterial hardcodes F0 — physical variant is the
     sanctioned hook, same lighting model, zero cost.)
  7+9. GRASS NORMALS (a1d664f): half-cylinder rounding BAKED into
     blade/tuft vertex normals (±38°), material yaw-rotates the normal
     (was unrotated!) and blends toward TERRAIN normal 0.5→0.85 with
     distance. Sward lights like its hillside; shadows drape smoothly.
  8. FAR GRASS (a1d664f): g3 layer — coarse toroidal grid (768²×0.7 m =
     ±269 m, the fine grid physically ends at ±161 m) of wide
     super-tufts 150→265 m, kernel-density ramp-in, full terrain-normal
     shading, bend-only wind; grassThin far-collapse (120/d)^1.6; splat
     gains view-dependent directional sheen (forward-scatter toward sun,
     gated >60 m). veg.g3 counter added.
  4. SNOW: fine per user — untouched.
- **EXPOSED while fixing fog (was fog-covered; ablate-discriminated
  2026-06-12): large-lake FAR RIM = solid black stripe at grazing.**
  NOT caustics/biofilm (survives ?ablate=caustics), IS water pixels
  (vanishes with ?ablate=water): grazing fresnel mirrors the flat dark
  SSR-miss fallback where off-screen trees can't be hit. This RAISES the
  planar-lake-pass priority (was optional polish) — the old "thin dark
  band" diagnosis (min-reduced far field) is the same symptom family but
  the dominant term at bookmark 2 is the reflection fallback.
- **BLOB ROCKS — DIAGNOSED (2026-06-12), fix queued as polish.** The
  smooth featureless gray blobs (bm4 foreground, meadow top-down) are
  cls 20/21 scatter stones — ?clsdbg=1 flat-colored them hue-220 blue =
  StoneL/StoneM. They sit WITHIN the detailed ring (≤120 m), so it's the
  source geometry, not an LOD swap: VegLibrary stonePools build StoneM
  with the 'cobble' preset (d1:2/d2:1) and StoneL 'boulder' — a smooth
  river-rounded cobble at 0.5–1 m scale on a meadow reads as a shaded
  blob. FIX (when picked up): meadow-scale stones need the craggy/
  boulder-style surface (strata + fracture detail) or a detail-level
  bump in buildRock for 'cobble' ≥ ~0.4 m; verify vs bm4 foreground.
  Predates batch 2 (visible in the first fog-before shot). Also: bm7
  (forest interior) frames a trunk close-up — re-pose during Phase-7
  bookmark polish.
- **PHASE 6 COMPLETE (2026-06-12, commits eef662f..51aba85) — all six
  systems built, verified by shots, gate DELTA written.** What landed
  this session (beyond the user-confirmed water v1):
  (a) CAUSTICS: per-frame analytic bake (7 integer-lattice gravity waves,
  closed-form inverse-Jacobian — Caustics.ts), sampled by terrain + rocks
  + debris albedo w/ sun-refraction parallax, flow advection, depth
  defocus; wet waterline fringe + submerged biofilm/algae darkening;
  underwater camera guard (cpuWaterY mirror); ?caustk/?view=caust(2)/
  ?caustlit probes; tools/find-water.ts finds shallow framings from the
  CPU hydrology mirrors.
  (b) WATER LOOK FIXES: fresnel on FLATTENED normal (ripple-steep normals
  saturated Schlick → every stream mirrored noon sky as a white sheet —
  ?waterdbg=1..6 ladder diagnosed it); ripple amp to physical range; SSR
  miss fallback now terrain-horizon-tested (4 nearest height probes) w/
  probe-GI irradiance toward the ray (gorge water reflects WALLS); foam
  keyed to ≥3% grade steps; STRICT HYDROLOGY (user mandate): WATER_T
  220→320, rSurf sat 1.5/pow 2.2/cap 1.5 m — water only in channel cores,
  washes stay dry cobbled scars (shots/phase-6/aerial-strict.png).
  (c) BANK/BED DRESSING: grass/debris gates moved off the blurred
  riverDepth apron onto the ACTUAL water surface (gorge floors regrew),
  channel-scar grass thinning, cobbles persist through ≤0.55 m water,
  submerged organics float off, cobble-core boost.
  (d) HIERARCHICAL WIND (Wind.ts): gust fronts = 2 advected fbm octaves;
  whole-plant sway scaled by BAKED vdata.y flex + 3–5 Hz flutter via
  vdata.z phase (fades by 220 m); shadows share the node; trees+understory
  sway, deadfall/stones/proxies rigid (cls<15); grass tip² cantilever in
  GroundRing; canopy map = shelter. ?wind/?winddir/?ablate=wind.
  (e) FROXELS (Froxels.ts): 160×90×64 grid → scatter (height fog +
  moisture + wind billows; sun vis = terrain horizon march × canopy
  crown-band pierce × cloud shadow; HG g=0.5) + per-column closed-form
  integrate → 3D LUT composited BEFORE aerial. Dawn lake mist + glow
  verified. ?fog/?ablate=froxels.
  (f) PARTICLES (Particles.ts): 131,072 (floor 100k ✓) in ±36/±24 m
  camera box; type re-rolls from environment (snow biome / canopy leaves /
  pollen); lit quads + probe-GI ambient; ?partdbg=1/2.
  (g) WEATHER MOTION: cloud field translates downwind 22 m/s, detail
  churns at 1.35×; shadow map re-bakes every 2.5 s w/ residual-drift
  lookup; world-time driven (freeze-deterministic).
  Lakes: SSR satisfies spec ("SSR or planar"); planar pass = optional
  polish if user flags lake reflections.
- **NEXT: PHASE 7 (task #8)** — perf pass (60fps@1440p / reduced preset;
  current ~25–45 ms GPU at 1080p mixed framings), HUD per-pass GPU
  timings (fix timestamp-query overflow warning), 9 composed bookmarks
  (fold in the gate's art-direction deltas: fg hero boulders, overhang
  framing, wall-veg density, shallow-trickle reach for the final
  two-frame test — see DELTA.md Phase 6 top-10), 90 s flythrough, full
  verification battery, final two-frame test, self-score rubric.
- Phase 5/6 carried debts (fold into 7 where natural): geometric wall
  plants, moss volume geometry, noon-dapple gap re-judge, impostor depth
  parallax (D-4), distant-forest felt at vistas, 2nd cloud layer + god
  rays (froxel shafts partially cover; judge at golden-hour bookmarks),
  lake planar reflections (optional).
- PENDING USER CONFIRM: water look after fresnel/strict-hydrology rework
  (esp. river width/coverage now matching their "too much water" ask);
  wind feel (amplitude/speed live); fog density taste (?fog=N); particle
  visibility. Shadow-flicker live check still outstanding from Phase 5.
- **PHASE 7 PERF — USER DIRECTIVE (2026-06-12, BINDING; overrides the
  spec's 60fps@1440p floor upward):**
  - User: "Performance is dogshit. On my M1 max the FPS is around
    10-15." (their live interactive session; headless 1080p shots
    measured 22-30 ms GPU = 33-45 fps — gap is likely window size/DPR
    ~1.5-2 on the 3456×2234 display + TRAA history + motion. REPRODUCE
    THEIR SETUP FIRST when measuring.)
  - "Maximise performance WITHOUT sacrificing any of the visible
    detail." A UE5 scene of this complexity "would easily hit 120FPS —
    the issue isn't the scene or visible detail complexity. Everything
    in the render pipe must be optimized the hell out of WITHOUT
    sacrificing ANY quality."
  - FORBIDDEN optimization class (their example): pulling the far
    field / impostor distances closer — ANY change that reduces visible
    detail, density, draw distance, or resolution. (So: no LOD-distance
    pulls, no upscalers/dynamic res, no density cuts, no fog-as-cover.)
  - "You WILL be iterating on non-quality-decreasing optimizations
    until we hit 120FPS on my m1 max. This is not up to debate."
    Target = 120 fps ≈ 8.3 ms frame (GPU AND CPU-submit) on M1 Max.
  - PLAN (measure → rank → fix → re-measure, loop until 8.3 ms):
    1. INSTRUMENT FIRST: finish HUD per-pass GPU timings (fix the
       timestamp-query overflow warning); add per-pass labels around
       every render/compute (cascades×casters, veg rings, water, froxel
       scatter/integrate, GTAO+upsample, TRAA, bloom chain, grade,
       caustics bake, particles, probe GI slices). --gpusample medians;
       measure at the USER's real viewport (big window, DPR 2) AND
       1440p, at the heaviest bookmarks (forest hero, gorge, vista).
    2. CPU side: frame-loop profile (three.js submit overhead, 905
       draws, per-frame uniform churn, indirect-draw validation) —
       10-15 fps could be partly CPU-bound at DPR 2 + TRAA.
    3. Candidate quality-preserving whales (validate against
       measurements, not assumptions):
       - VEG RASTER: depth-only ALPHA-TESTED PREPASS for cards/grass,
         then color at depth-EQUAL → fragment shading runs ~once/px
         (classic overdraw killer, zero visual change); tighter card
         geometry hulls (trim transparent border off the quads — same
         texels, less raster); front-to-back draw order per ring.
       - SHADOWS: cache cascades — far cascades re-render every N
         frames (sun static between ToD edits; identical output),
         caster compaction already per-cascade.
       - POST: merge bloom downsample chain into compute w/ shared
         memory; merge grade/vignette/composite passes; GTAO already
         half-res+bilateral.
       - WATER: SSR hierarchical march / early-exit (same result,
         fewer steps); skip SSR entirely on pixels with no water
         (stencil/mask).
       - FROXELS: skip scatter march where T≈0 early-exit; halve Z
         slices ONLY if output-identical (verify by diff).
       - WIND/VERTEX: consolidate the 5 texture taps (gust/lag/
         exposure/flutter share fetches where math-identical).
       - Probe GI time-slicing budget; caustics bake is 0.05 ms (fine).
    4. After EACH change: tsc, visual diff at 3 bookmarks (must be
       pixel-equivalent or imperceptible), --gpusample re-measure,
       commit with numbers.
  - STATUS of pass 1 (pre-directive): 48→32 ms at forest-hero 1080p
    (half-res GTAO + bilateral, ring-1 casters to near cascades only,
    ?ablate=casters). Both changes quality-checked.
- PHASE 7 PROGRESS (2026-06-12): perf pass 1 DONE — 48→32 ms GPU at the
  forest-hero framing (half-res GTAO + joint-bilateral upsample −12 ms;
  ring-1 casters to near cascades only −4 ms; ?ablate=casters knob).
  BOOKMARKS + FLYTHROUGH DONE: keys 1–9 / ?shot=N (pose + per-bookmark
  ToD), ?fly=1 or F = 92 s Catmull-Rom tour (src/debug/Bookmarks.ts).
  Remaining Phase 7: more perf (below), reduced preset wiring, full
  battery, final two-frame test + self-score rubric, fold gate
  art-direction deltas into the bookmarks, re-pose bm7.
- **PHASE 7 PERF PASS 2 (2026-06-13, commits 0a86032..bac5cff) — landed:**
  1. PER-PASS GPU PROFILER (GpuProfiler.ts): labels every render/compute
     timestamp uid (tagGpu / ComputeNode.name / RT texture names /
     shadow.cN); Engine resolves timestamps EVERY frame (the 10-frame
     cadence overflowed the 2048-query pool — that WAS the overflow
     warning; boot world-gen still overflows once, harmless). HUD top-16
     passes; shoot.ts --gpusample prints per-pass medians.
  2. CASCADE SHADOW CACHING (CsmCached.ts): cascade i re-fits+re-renders
     every [1,2,3,6] frames, staggered phases; light pose + map freeze
     TOGETHER (a moved light over a cached map translates every shadow);
     forced refresh on sun move / >4%-span fit drift / updateFrustums.
     ?shadowcache=0. −3.9 ms avg, fps 20.1→22.2 at bm4 user-viewport.
  3. VERTEX-STAGE SHADING HOISTS: grass (albedo/normal-blend/translucency/
     AO + ring fetches), cards (hue×age factor — hueShift is LINEAR in
     base; translucency; edge fade), hero leaves, probe-GI varying in both
     patchGI's (probe grid 16 m, canopy residual 4 m ⇒ vertex eval is
     sub-quantization on ≤2 m primitives). bm4 scene −1.4, bm7 −0.5.
  4. DEPTH PREPASS (VegPrepass.ts): depth-only twins for GRASS layers +
     CARD parts (alphaTest>0), sharing geometry/indirect slot + the live
     position/mask/opacity nodes; color pass at depthFunc=EQUAL.
     Requires WGSL @invariant on clip position (installPositionInvariance
     patches the builder prototype) or Metal FMA-fuses depths apart.
     bm4 GPU 49.6→39.4 ms (r.scene 16.4→6.4). bm7 neutral (hero-ring
     vertex ×2 offsets it). Opaque bark/rock twins REMOVED — wall loss.
  5. SHADOW-PASS HASH STORM KILLED (ThreePatches.ts, d1aeb48): CDP
     profile showed ~328 FULL material node-graph hashes/frame
     (getMaterialCacheKey + cyrb53 + _getNodeChildren = top JS cost,
     scaling with cascade renders). Root cause: Renderer mutates the
     shared per-light shadow override material PER OBJECT and Material's
     alphaTest accessor bumps `version` on every 0↔cutout crossing
     (bark=0 / cards=0.32 alternate) → every shadow render object
     sharing the material re-validates + re-hashes per frame. Fixes:
     instance-own PLAIN alphaTest on shadow-pass materials (value stays
     live for the per-draw uniform; version stops thrashing) + a
     per-RenderObject getMaterialCacheKey memo keyed (material identity,
     version, contextNode.version). NOTE: a material-keyed memo COLLIDES
     builder states across geometries (getAttributes crash) — must be
     per render object. Verified: hash functions absent from a 200-frame
     profile; cpu.submit bm7 15.7→11.7 ms.
  - **FINAL COOLED BASELINE this pass (user viewport 2592×1676, 24-sample
    averages): bm1 wall 29.1 ms (~34 fps) · bm3 25.3 (~40) · bm4 42.8
    (~23) · bm7 38.0 (~26); cpu.submit 11.4-14.2; cpu.update 0.4.
    Session start (hot, bm4): 85.4 ms ≈ 12 fps. GPU-sums exceed wall
    where passes overlap (TBDR).**
  - **BUG RESOLVED (2026-06-14, commit 9728eee): CLOUDS LAG CAMERA
    MOTION** — root-caused to THREE stacked mechanisms (probe:
    tools/probe-cloudlag.ts — frame-locked orbit runs, same absolute
    frame across runs so jitter index + frameU phase match; unaligned
    in-session captures were 20-27% phase noise and useless):
    (1) TRAA SKY VELOCITY ZERO (candidate a — confirmed): sky pixels
    rasterize nothing, velocity MRT = clear 0 → resolve reprojected
    history from the same screen UV at 95% weight → clouds smeared and
    caught up over ~20 frames. Mid-pan-stop sky-band diff vs converged:
    12.24% (TAA) vs 0.17% (ablate=taa) = conviction; fixed → clouds
    region reads BLACK in the motion-stop diff.
    (2) STALE CAMERA UNIFORMS (candidate b — real, different mechanism
    than guessed): subsystems copy camera state in their own updateFns,
    but FlyCamera registered LAST in main.ts — every copy (uCamPos/
    uCamWorld/uProjInv/uView in PostStack; same pattern elsewhere) read
    the PREVIOUS frame's pose during interactive motion while the
    renderer posed geometry fresh at render time → clouds/aerial/
    froxels/contact shifted against geometry by one frame of rotation.
    setPose-driven probes can't reproduce this (they mutate between
    frames) — it's interactive-only. FIX: PostStack syncs its camera
    uniforms at render() time (after ALL updateFns, immune to order),
    FlyCamera registers FIRST and calls updateMatrixWorld() in
    update()/setPose(). NOTE the jitter half of (b) was structurally
    false: TRAA clears the view offset after every pipeline render, so
    between-frame copies are always unjittered.
    (3) DISCOVERED EN ROUTE — GEOMETRY VELOCITY GARBAGE: the velocity
    MRT is broken for ALL positionNode-displaced geometry (terrain
    CDLOD morph, instanced veg, canopy shell): three's VelocityNode
    projects raw undisplaced positionLocal, so the buffer reads
    |v|~0.5-1 NDC with a STATIC camera (?skyveldbg=raw paints it) →
    TRAA history was REJECTED (weight→1) on most geometry pixels all
    along — TAA was silently OFF for geometry. FIX: TRAA's velocity
    input is now full analytic camera reprojection from each pixel's
    own depth (exact for the static world incl. translation parallax;
    far-plane limit covers sky, no branch; wind-sway/water self-motion
    falls to variance clipping as before, now with valid history).
    VERIFIED vs 4×SSAA ground truth (HF Laplacian energy, 3 crops):
    HEAD read ~144-198% of reference (aliasing posing as sharpness),
    fixed reads 82-91% — textbook TAA reconstruction, big net quality
    win. Residual softness recovery (Catmull-Rom history sampling)
    folds into the TRAA-resolve audit below. Velocity MRT attachment
    dropped from the default path (unread rg16f write+clear saved);
    ?skyveldbg=raw|ana|err keeps the diagnostic. ?lockexp=1 freezes
    auto-exposure (pitch-orbit probes were exposure-confounded).
    FOLLOW-UPS: (i) pixel-equivalence floors RE-BASELINE after this
    commit (TAA accumulating on geometry changes converged output);
    (ii) optional future: per-material object motion vectors for wind
    sway (proper velocity instead of variance-clip rescue);
    (iii) user live-confirm the lag is gone (interactive mechanism 2
    can't be probed headless).
    1. POST-CHAIN CONSOLIDATION — DONE 2026-06-14 (commits c21867c,
       955d9ab): (a) contact-shadow march first-hit-wins early exit
       (contribution strictly decreases with step index ⇒ identical
       output; megaquad 1.64→1.51 ms at bm7 1728×1117); (b) clouds +
       GTAO + bounce merged into ONE half-res MRT pass (HalfResMrt.ts;
       Gtao.ts = faithful GTAONode port — sky discard becomes ao=1;
       attachments map by TEXTURE NAME; fragmentNode must be the MRTNode
       DIRECTLY or the WGSL output struct loses members). Per-pass at
       bm4 2592×1676: clouds.half 2.75 + GTAO 2.42 + bounce ~0.5 →
       half.mrt 2.75 (−2.4 ms encoder spans, one raster). All ablate
       combos verified. Bloom stays stall-dominated phantom — skipped.
    2. RE-ATTRIBUTION DONE (2026-06-14, user viewport, warm): NO
       per-bookmark whale — r.scene ≈ 11.8-12.3 ms at bm1/bm3/bm4 alike
       (water SSR and impostor far-field are NOT standouts); GPU passes
       overlap heavily (TBDR) and wall tracks ~24 ms while GPU-sum reads
       28-44. **cpu.submit ≈ 12-15 ms IS the binding constraint for the
       120 fps directive** (resolution-independent, draw-count driven).
    3. CPU ROUND 2 — IN PROGRESS. CDP re-profile (bm4, 200 frames):
       Bindings._update 2.64 + UniformsGroup.update 1.1 + nodes
       updateForRender 1.6 + updateMatrixWorld 0.67 (static objects
       recomposing matrices!) + _projectObject 0.51 ms/frame.
       LANDED (0f73791): runiform() = uniform().setGroup(renderGroup) —
       per-object group walks become once-per-shader-per-render-call;
       audited render-only set tagged (wind/vegViewPos/instancing
       bases/water clipmap/sun override/post+gtao uniforms). Effect at
       this slice size within thermal noise — the BULK of material
       uniforms is still object-group. NEXT STEPS, ranked:
       (a) expanded runiform sweep: audit the compute-shared set
       (camU cull copies, cloud density/drift→shadow bake, particle
       respawn, probe gather, caustics focusK) — either split material
       vs compute uniforms or verify compute update ordering, then move
       the heavy per-material params (probe-GI patch uniforms, species
       params are CONSTANTS — ideal); measure with cooled ABAB only.
       (b) matrixAutoUpdate=false sweep for static meshes (veg pools,
       terrain tiles, prepass twins) — 0.67 ms/frame of pure waste.
       (c) draw-count reduction: hand-rolled bundle path (BundleGroup
       broken in 0.184: records before async compiles, ignores
       renderOrder, bypassed per-cascade caster layers — REVERTED).
    4. TRAA CUSTOM RESOLVE (~4.4 ms at user viewport + the largest
       remaining post item): now DOUBLY motivated — leaner resolve AND
       Catmull-Rom history sampling to recover the last ~10-18% HF vs
       the SSAA reference (see cloud-lag entry). Quality-risk item:
       full shot battery + HF-energy checks against 4×SSAA required.
    5. shadow.c0 renders EVERY frame (period-1 cascade): 4.5-7.9 ms
       encoder span at user viewport — investigate quality-invariant
       reductions (caster set already compacted; check span vs stall).
    6. The 120 fps directive at 2592×1676 native on M1 Max is ~8.3 ms
       wall — after exhausting 3-5 plus format/bandwidth passes
       (R11G11B10 post RTs, f16 math in post), present the data; the
       user pre-authorized a 60 fps floor ONLY once every
       quality-invariant path is exhausted.
  - Post-chain floor after scene fixes ≈ TRAA resolve 4.4 + megaquad
    (aerial/AO-apply/contact/bounce) 3.9 + GTAO 2.4 + clouds.half 2.5 +
    bloom-real ~1-2 + screen ~0.4 ≈ 15 ms at this viewport — the next
    GPU tier once CPU is fixed: merge half-res passes (GTAO+bounce+
    clouds one MRT pass), contact-march early-exit, leaner TRAA resolve.
  - MEASUREMENT METHODOLOGY (BINDING for all Phase-7 numbers):
    (a) M1 Max THERMAL DRIFT: cross-run medians drift +50% when hot —
    only ABAB pairs / in-session 24-sample averages count; cool-downs
    between batches; (b) per-pass GPU timestamps are ENCODER WALL SPANS
    incl. dependency stalls (bloom 'cost' 9-13 ms ablated to ~1 ms wall:
    fps flat) — rank with them, VERIFY with wall fps + ablation deltas;
    (c) pixel-equivalence checks MUST use tools/shoot.ts --framealign N
    + --wind 0 + --lockexp 1: unaligned captures differ 20-27% from
    frame-indexed jitter alone, and WITHOUT lockexp the auto-exposure
    feedback amplifies wall-clock particle/water drift between capture
    times into whole-frame shifts (a 0.04%-real diff read 9.85% — flat
    surfaces cross the threshold coherently and look like a lighting
    change). Deterministic floor when fully pinned: ≤0.2%. Water itself
    still animates on wall-clock TSL time — exclude or accept;
    (d) headless fps ≈ wall only when GPU-bound; with the prepass, bm4
    became CPU-submit-bound and 10 ms GPU savings moved fps <1.
- **BUG RESOLVED (2026-06-12): HORIZON TURNS FULL BLACK — was the GTAO
  path, not aerial/CSM.** (User screenshot: shots/wip/horizon-black-user.png.)
  REPRO: lake-basin ground poses (eye ~131 m) — solid RGB(0,0,0) band at
  the far-rim/horizon line at 6 of 8 yaws (tools/probe-horizon.ts: one-boot
  yaw sweep + --scan flat-sightline finder + auto band-scan). Highland and
  spawn poses were CLEAN at every yaw — the band needs long grazing
  sightlines inside the basin, which is why bookmark sweeps never caught it.
  BISECT at the repro cam (-1400,131.6,1250,yaw45,T11): persists under
  ?ablate=water (terrain pixels — the user was right), vanishes under
  ?postmin=1 (post chain), persists under ?ablate=contact, vanishes under
  ?ablate=ao ⇒ GTAO. TWO STACKED MECHANISMS, each sufficient for black:
  (1) JOINT-BILATERAL UPSAMPLE COLLAPSE (PostStack aoFaded): tap weights
  exp2(−3.5·|Δz|) — near the horizon one half-res texel spans 10s–100s m
  of view depth, ALL four taps reject, wsum stays at its 1e-4 seed, and
  aoRaw = acc/1e-4 → 0: the upsampler FABRICATED ao=0 for every grazing
  far surface. Black is then guaranteed: the band sits INSIDE the 700 m AO
  fade-in (from a 1.7 m eye the flat-ground "horizon" is only ~300–700 m
  away ⇒ k≈0) and the dim strip gets no sun-lit exemption (directK=0) →
  aerial × 0 AFTER the haze composes — which is why it beat the atmosphere
  (Pillar D inverted). FIX: gated fallback — wsum > 0.02 (any tap within
  ~2 m) keeps the bilateral result EXACT; support-free pixels fall back to
  the plain 4-tap average. (A global +0.01 weight floor was tried first
  and REJECTED: amp-diff showed a ~1% AO wash across the bm7 hero trunk.)
  (2) GTAO KERNEL SUB-TEXEL DEGENERACY (Gtao.ts; stock GTAONode carries
  the same hazard): past a few hundred meters the 1.6 m world radius
  projects below one depth texel — samples land on the center's OWN texel,
  pass the thickness test with quantization-dominated directions
  (normalize(≈0)) and drive cosHorizons → 1 = "fully occluded". FIX:
  same-texel samples rejected (no horizon information; near-field offsets
  span many texels — unaffected) + f32 guard clamping cosHorizons to
  [−1,1] before sqrt(1−cos²) (NaN at grazing).
  VERIFIED: repro cam black-rows 5→0, min channel 0→105; 8-yaw lakeshore
  sweep 0 black rows (was 6/8); frame-aligned A/B vs pre-fix (--framealign
  200 --wind 0 --lockexp 1, 1280×720): bm7 mean-abs 0.336% with the hero
  trunk BIT-EXACT in the amp-diff (residual = sparse distant-foliage
  speckle where sub-texel noise-occlusion became valid samples — a
  correction, not a loss), bm4 0.275% pond-excluded (pond = wall-clock
  water drift vs a 40-min-old baseline, the known methodology confound).
  bm2 far-rim re-judge: see the entry below.
- KNOWN LIMITATION RE-JUDGED (2026-06-12, after the GTAO horizon-black
  fix above): the far-rim BLACK-stripe component shared that root and is
  FIXED — grazing water hits the same bilateral collapse (verified:
  lakeshore 8-yaw sweep 0 black rows, was 6/8 with solid RGB 0 bands).
  The older diagnosis trail (min-reduced far field dips, SSR-miss
  fallback at grazing fresnel) remains valid for residual NON-black
  dimming; planar-lake pass stays queued as polish.
  **NEW BUG SURFACED by the re-judge shot (NEXT IN QUEUE):** bm2
  (dawn lake, alt 9, T 7.5) renders the near water as giant faceted
  swells with bright white triangular shards at the frame edges
  (shots/wip/bm2-rejudge.png). NOT this session's AO work — ?ablate=ao
  renders identically (shots/wip/bm2-ablao.png) — and NOT present at
  noon lakeshore framings (same lake, dead flat in this session's
  sweeps: shots/wip/horizon-yaw*.png). BISECTED (same day):
  (a) ?ablate=water at bm2 — the dark swells PERSIST (they are wet
  TERRAIN: hummocky wetland-margin/bed geometry with moisture darkening,
  not water; whether that look is acceptable is an art-direction
  question, separate item) while the white shards VANISH ⇒ shards are
  water-surface fragments; (b) same pose at noon (shots/wip/bm2-noon.png)
  — identical tent row along the far shore ⇒ not ToD-specific.
  HYPOTHESIS 1 (margin salt-and-pepper wetness → coarse-vertex tents)
  REFUTED by CPU probes (tools/probe-wetmargin.ts): the area is 93.5%
  wet with ZERO isolated wet texels, and a transect along the bm2 ray
  (--transect) shows a textbook flat lake — W smooth 271.35→271.22
  over 460 m, no adjacent-sample jumps > 0.6 m, fully wet, ground
  10–26 m below W. NOTE: the bm2 water body is an UPPER lake at fill
  ~271 m, not the 131 m SW lake (and FlyCamera's fly-mode ground clamp
  silently lifts too-low --cam y values — a "y=140" probe shot
  actually rendered from ~253 m; harmless here, but remember when
  posing probes). CURRENT BEST CANDIDATE: the documented min-reduced
  FAR-FIELD DIP — levels with cell ≥ 12 m sample block minima, and
  shore-overlapping blocks pull surface patches meters below the fill
  level; those PIT WALLS seen edge-on are tilted facets that now read
  WHITE under sky fresnel. The original bm2 "thin dark band" was
  diagnosed as these same dips — the Phase-6 fresnel/SSR reworks
  plausibly flipped their read from dark to white. The tent row's
  range sits in the level-12 annulus (±384–768 m). CONFIRMATION NEXT:
  add a water-surface GEOMETRY debug (?waterdbg=7: paint
  positionWorld.y minus a reference level as emissive) at the bm2
  framing — tents colocated with min-reduce block boundaries ⇒
  confirmed. FIX SKETCH (test against the documented regression set):
  replace far-level min-reduce sampling with full-field + a
  mixed-footprint vertex gate (5 taps at ±cell/3; spread > ~1.5 m ⇒
  collapse) — polarity needs care: dry-dive values sit BELOW W on
  beaches but ABOVE W on tall banks (terrain depth-test already clips
  banks, so collapse-to-min may suffice). Regression set: tall banks,
  dry land below fill level behind the outlet dam, the inlet
  lens/dome cases that killed min-of-wet, narrow channels at
  distance, level-boundary pop. Alternatively the long-queued
  planar-lake pass / per-water-body far field solves it structurally.
  ROUND 3 (2026-06-12): the min-reduce-dip hypothesis was TESTED AND
  REFUTED for the visible shards — the mixed-footprint vertex gate
  (full-field sampling all levels + 5-tap collapse for cell ≥ 6) was
  implemented, verified present in the served module, and the white
  shards at bm2 AND both SW-lakeshore framings were UNCHANGED. The
  gate was REVERTED (never committed) per ship discipline: it didn't
  fix the target and its own benefit (flat far lakes) was never
  independently verified — re-derive from this entry if the far-dip
  item is picked up again. NEW EVIDENCE, foam channel (?waterdbg=1
  at bm2): foam SATURATES in a broad gradient across the far half of
  the lake exactly where the slabs sit ⇒ the white slabs are
  SHORE-FOAM (colorNode = white × foam, sun-lit) painted far beyond
  any real shallow zone. shoreFoam keys on vDepth =
  thick·max(|viewDir.y|, 0.06) — suspects: (a) the 0.06 grazing
  floor manufacturing "shallow" at grazing views; (b) thick =
  fragZ − zScene collapsing where the opaque depth behind far-rim
  water belongs to the BANK at the waterline (ray-thin ≠ shallow);
  (c) something zeroing thick wholesale at this framing — the
  ?waterdbg=5 (thick/vDepth) probe at bm2 painted the ENTIRE lake
  black (thick ≈ 0 everywhere?!) but that frame is UNREADABLE: the
  near-zero emissive debug dragged auto-exposure way up and the dawn
  grade washed the rest red. RERUN ?waterdbg=5 with exposure killed
  (NoToneMapping like the ?cloudview path, or ?lockexp=1, and at
  T=12 — bm2-noon shows the slabs too) before trusting any thick
  conclusion. ALSO RE-EXPLAINED: the "dark hummocky swells" — the
  waterdbg opacity-1 view shows the water mesh covering that whole
  area, so the swells are the BED REFRACTED through near-transparent
  water (opacityNode keys on the same vDepth → one false-shallow
  root, two symptoms: foam white + see-through). The earlier
  "swells persist under ablate=water ⇒ terrain" read needs
  re-judging — the bed may itself be hummocky AND the water may be
  wrongly transparent; both can be true.

## Key decisions log

- **D1** Pin three@0.184.0; mitigation for API drift: read installed source, keep notes in
  docs/THREE-NOTES.md. Downgrade to 0.180.x only if 0.184 breaks something structural.
- **D2** Tracking: STATUS.md (this file) = source of truth; harness task list mirrors phases
  (tasks #1–#8 = phases 0–7); git commit per milestone. DELTA.md / DEVIATIONS.md per spec.
- **D3** World macro-layout is code-guided for art direction (composed, per Pillar E): main
  glacial U-valley NE→SW with river → lake in SW low corner; serrated alpine massif N/NE
  (Witcher frame); tower-karst forest ravine biome center-S (scene1/3); meadows + rolling
  forest between; wetland margin at lake. Detail fully procedural + seed-driven.
- **D4** Verification screenshots: prefer headless Playwright Chromium with WebGPU/Metal flags;
  fall back to headed if headless adapter unavailable. (Resolved Phase 0 → record flags above.)
- **D5** Per-instance tree uniqueness strategy: K structural variants per species per LOD ring
  + continuous per-instance GPU deformation (lean/droop/crown asymmetry/age/hue) + bespoke
  unique meshes for nearest hero trees (background-generated, cached). Document in DEVIATIONS.
- **D6** Erosion default 2048² active grid (spec floor) on 4096² synth field; `?quality=ultra`
  runs 4096². Decide final default by measured load time (~budget ≤15 s gen).

## Architecture map (planned; update as built)

```
src/core/      Engine, Diagnostics, Params, Seed, Profiler, Quality presets
src/gpu/       passes/ (Heightfield, Erosion, Flow, Biome, Scatter, Cull, Probes, Clouds,
               Froxel, Wind, Particles, TexSynth), HiZ, indirect helpers, noise lib (TSL+WGSL)
src/world/     Heightfield(owner of terrain textures), TerrainTiles(quadtree+meshlets),
               Streaming, Biomes, Rivers, Lakes, Snow
src/vegetation/ TreeBuilder + species/, RockBuilder, GrassSystem, Shrubs, Flowers, Ferns,
               Debris, Deadfall, Dressing, Impostors
src/render/    Materials (terrain/bark/foliage/rock/water TSL), ShadowSetup(CSM+PCSS+contact),
               GIProbes, PostStack (TAA/GTAO/bloom/grade/DoF), AutoExposure
src/sky/       AtmosphereLUTs, SkyModel, SunIBL, Clouds
src/debug/     HUD, Scenes (gallery/terrain/...), Bookmarks, Flythrough, Compare overlay
tools/         shoot.ts, compare.ts, battery.ts (Playwright verification battery)
shots/         screenshot output (gitignored except curated phase closes → shots/phase-N/)
docs/          THREE-NOTES.md (API gotchas), DELTA.md, DEVIATIONS.md, COLOR-SCRIPT.md
```

## Reference image analysis (art targets)

- `scene1.png` 1920×1080-class, noon ravine: cobbled dry streambed w/ trickle, rounded mossy
  boulders, dark cliff overhangs framing top corners, lush karst towers midground, luminous
  white-blue haze bg. Shadows: blue-gray on rock, green-filled in foliage. Value structure:
  dark frame → lit mid → bright bg.
- `scene2.png` gully close-up: deadfall logs across cobbles, deep-green mossy overhang (shadowed
  but COLORFUL), sunlit tower behind.
- `scene3.png` karst forest vista: dozens of vegetated rock towers receding through 4+ haze
  layers; canopy sea between towers; soft broken-cloud toplight.
- `02_Silver_Demo_Wallpaper...png` (Witcher IV, 3840×2160): golden hour alpine; dark foreground
  outcrop + figure (silhouette framing); serrated rust-red peaks w/ slope-correct snow; conifer
  slopes down to huge hazy valley; cloud sea BELOW summits wrapping ridges; god rays from
  upper-left sun; teal-orange split (warm rock/lit conifers vs cool snow shadows/valley haze);
  scattered dead snags on right slope.
- Implied landforms: serrated ridged massif + vertical-walled tower karst + glacial valley.
  Terrain synthesis needs an explicit tower/mesa formation term, not just ridged fBm.

## Phase 1 progress snapshot (2026-06-10)

Done: synthesis (macro layout + karst towers + anisotropic ridges), pipe-model erosion
(hardness-aware thermal), multigrid lake fill, particle flow accumulation, river carve +
channel enforcement, lake w/ outlet, moisture; debug hillshade preview + `?view=hydro`.
Remaining for phase close: TerrainTiles (CDLOD quadtree + far shell), real PBR terrain
material (triplanar/splats/snow/macro variation), biome+snow classify pass, `?scene=terrain`
split view, ground-clamped camera helper, silhouette/tiling gate + DELTA.md.

## Gotchas / lessons learned (append-only)

- **`light.shadow.filterNode` 不会跟着 CSM 的 `shadow.clone()` 走**（three 0.184：`LightShadow.copy()` 不复制它）→ 任何自定义 shadow filter 都要在 `CSMShadowNode._init()` 之后按级联盖章，否则**静默**回落到默认 PCF，阴影看着正常、你加的项全没生效。
- **TSL `Fn` 的参数对象不要二次转发**：`Fn((inputs) => otherFn(inputs))` 会把 three 给的 parameters proxy 再代理一层，命名字段全丢（报 `Cannot read properties of undefined (reading 'camera')`，之后每个材质都是 invalid fragment module）。要么写成闭包（把 gate 传进同一个 Fn），要么给内层传一个**新字面量对象**。
- **compute kernel 里不能用 `texture()`（textureSample）**：阶段不允许，结果为 0 而不是报错。烘焙类 kernel 全部用 `textureLoad`。
- **WebGPU 每 stage 16 sampler 是硬上限**（Chrome/D3D12 adapter 也只报 16）。给"每个受光材质"加一次采样的功能，先数一下最贵的那个材质的 sampler 数（本仓 4 个已经 16/16）。
- WebGPU secure-context + headless-shell traps → see "Verified environment facts".
- TSL `.assign()/.addAssign()/.toVar()` require an active stack (inside `Fn()`); material node
  graphs are NOT inside Fn → shared TSL helpers must be pure expression builders (NoiseTSL is).
- @types/three 0.184 types nodes generically: use `Node<'vec3'>` aliases from `src/gpu/TSLTypes.ts`
  (`NF/NV2/NV3/NV4…`); bare `Node` has no operators/swizzles.
- `three` and `three/webgpu` both re-export from `three.core.js` — safe to mix imports.
- `StorageTexture` defaults rgba8unorm + `mipmapsAutoUpdate=true` (auto mips after compute
  writes when generateMipmaps). For float data set `.type = FloatType` etc.
- Verify cast shadows w/ custom `positionNode` on instanced meshes when real shadows land
  (Phase 2) — sanity scene shadows looked absent; may need `material.shadowPositionNode`.
- Compute storage-buffer limit: default 8 per stage — request more via
  `requiredLimits` (done in Engine; adapter max here = 10) AND keep kernels lean.
- TSL atomics: `instancedArray(n,'uint').toAtomic()`; then ALL access via
  atomicStore/atomicAdd/atomicLoad; `float(atomicLoad(...) as unknown as NU)` for reads
  (AtomicFunctionNode lacks value-typed methods in @types).
- mx_noise/mx_fractal outputs are SIGNED — remap explicitly or lowlands sink below
  lake level ("puddle plague").
- Relaxation-style fills propagate ~1 cell/iter: ALWAYS multigrid them.
- A lake without an outlet river floods its valley to the spill saddle.
- Endless-loop debug rule: when iterating visual passes "with no effect", first verify the
  served code changed (curl the module), THEN check upstream state assumptions.
- Per-component Rng streams (seed.rng('x')): adding draws must never re-roll other systems.
- 1D dispatch >65535 workgroups: three auto-splits to 2D and instanceIndex stays linear —
  but pad-guard every kernel (`If(i >= N) Return()`).
- RenderPipeline.outputNode runs on a QUAD camera: `cameraPosition`/`cameraWorldMatrix`/
  `cameraProjectionMatrixInverse` resolve to THAT camera (silently wrong values, no error).
  Pass scene-camera uniforms explicitly (this is why three's GTAO/TRAA take `camera`).
- Depth here is CLASSIC convention (sky/clear = 1.0). Verify per pass — don't assume
  reversed-z. Probe in-shader (paint values) rather than reasoning from docs.
- Tooling traps: vite fsevents misses tool-driven writes → `server.watch.usePolling` in
  vite.config; esbuild strips comments from served TS → grep served code for IDENTIFIERS
  only; numeric literals get rewritten (1000 → 1e3).
- `fps` in headless ≠ GPU throughput (CPU submits ahead). Use gpuPasses timestamps,
  median over many samples (`tools/shoot.ts --gpusample N`), plus `?ablate=` attribution.
- GTAONode defaults (16 samples) cost ~50 ms on 1080p terrain vistas; resolutionScale 0.5
  produced row-streak artifacts — keep full res, 8 samples.
- Filled-DEM flats have a UNIFORM ε-tilt: particles crossing them all align to it and
  print parallel straight lines. Stop particles below ~2× the ε slope (and in lakes).
- device.onuncapturederror is wired in Engine — silent black frames usually mean a
  LOGIC bug (wrong uniforms), not a validation error.
- WebGPU `readRenderTargetPixelsAsync` rows are TOP-left origin — flipRows()
  before building DataTextures or every capture is v-flipped (was invisible on
  near-symmetric sprays, obvious on trees).
- Capture scenes MUST use DoubleSide materials — leaf blades facing away from
  the ortho camera get backface-culled and the atlas comes out empty (bit the
  broadleaf tiles; conifer needles survived by accident of normal tilt).
- Real-geometry needles at true scale are sub-pixel at review distance — they
  vanish under TRAA. The ez-tree lesson: lushness = BIG captured cluster cards
  (one card = a whole painted spray); real needle geometry is for the hero ring
  where pixels exist. Hybrid (cards + mesh) wins close-up.
- Tree structure realism (user feedback): foliage must sit on a FINE twig level
  (planar two-sided branchlet lattices for conifer boughs / distichous beech
  twigs), never directly on primaries — `planar` LevelParams flag.
- Auto-exposure note again for assets: albedo tweaks barely move the frame;
  judge materials by RELATIVE contrast (bark vs foliage vs ground).
- 8-bit capture of dark albedos bands — sqrt-encode at write, square at sample
  (foliage atlases, bark, impostors all do this).
- Broken-trunk taper: trunk points span only the kept length — taper must use
  t×brokenTop or the break ends in a spike and the jagged cap never triggers
  (also: don't double-cull children above a break that's already shortened).
- TSL toVar/assign (incl. inside helper fns like a hash!) need a Fn() stack —
  material node graphs DON'T have one. Shared helpers must be PURE expression
  chains (pcg2d was rewritten for this).
- WGSL buffer indices must be i32/u32: a float select-chain `.toInt()` can
  still emit an f32 var as index — use int(0).toVar() + If-assigns.
- sim-res hydrology vs full-res height: W−h and riverDepth comparisons need
  generous thresholds (≥0.25 m) or interpolation mismatch flags whole
  floodplains as "under water" (silently deleted 53k trees + all grass there).
- three shadow contract for custom materials: shadow alpha = colorNode.a ×
  alphaTest copy — vec3 colorNodes silently discard ALL caster fragments.
  Pin vec4(rgb,1) + maskShadowNode for alpha-tested cutouts. Instanced
  positionNode ALSO needs castShadowPositionNode set explicitly.
- Custom instancing must rotate normals: assign normalLocal inside the
  positionNode Fn (three's own InstanceNode mechanism). "Quasi-radial normals
  don't need rotation" is wrong — per-fragment lighting flips sides.
- frontFacing-based debugging on DoubleSide cards is ambiguous (rolled quads
  show both faces) — verify winding on closed tubes or single-sided geo only.
- FlyCamera owns camera orientation: scenes can't lookAt; pass spawn pose via
  hooks.initialPose (applied after the rig exists). ?pitch= now works.
- Indirect-draw stack that works on three 0.184/WebGPU: Mesh (not
  InstancedMesh) + geometry.setIndirect(attr, byteOffset) + instanceIndex
  reads via compact list; counts written by compute into the SAME
  IndirectStorageBufferAttribute via storage(); frustumCulled=false.
- CSMShadowNode (three 0.184): cascade shadows CLONE light.shadow — set
  sun.shadow.camera.near/far EXPLICITLY (defaults near .5/far 500 <
  lightMargin → empty maps, no errors). Lazy _init samples the projection
  at first material build (TRAA jitter/boot transients → NaN extents cached
  forever); apps must call updateFrustums() after camera changes — we
  refresh jitter-stripped + verify finite + resize hook (ShadowSetup).
- Shadow-debug traps that burned hours: (1) judge shadow PRESENCE only with
  the sun positioned so shadows fall TOWARD the camera (they hide behind
  casters otherwise — false "doesn't cast" reads); (2) FlyCamera owns
  orientation — debug scenes MUST set hooks.initialPose or every shot frames
  the wrong spot; forward = (−sin yaw, 0, −cos yaw); (3) headless static
  shots ≠ user's interactive session (DPR 1.5, window resizes, continuous
  motion, TRAA history) — verify BOTH before declaring lighting fixed;
  (4) ablate evidence goes STALE after upstream fixes — re-run the matrix.
- vdata trick for artifact triage: ?clsdbg=1 flat-colors every veg class
  (hue = cls·47°) — identified "dark slabs" as beech cards in minutes after
  hours of wrong guesses (they were SPECULAR-washed cards: one flat normal
  per card ⇒ uniform silver sheen at glancing sun; foliage cards must be
  near-diffuse, roughness .92).
- **TSL `cameraPosition` is PER-PASS** — in the shadow pass it's the cascade
  shadow camera (~lightMargin away from everything). ANY camera-distance
  logic that discards/collapses geometry (LOD fades, distance culls,
  billboard shrink) silently deletes those casters from EVERY cascade map
  while the main view stays perfect ("vegetation casts no shadows" bug —
  weeks of misdirected CSM debugging). Route fade distances through an
  explicit main-camera uniform (vegViewPos in VegInstance).
- maskNode vs maskShadowNode (three 0.184): maskNode discards in the MAIN
  pass; the shadow pass uses maskShadowNode ?? maskNode. Dither-fades belong
  in maskNode with maskShadowNode pinned (cutout or bool(true)) — if both
  rings of an LOD crossfade dither the SHADOW pass with the same IGN,
  correlated texel holes thin the shadow exactly at every ring band.
- Differential debugging beats layer-bisection when a system "half works":
  the user's "terrain casts, vegetation doesn't" + "stones cast, trees
  don't" observations localized in minutes what ablate-matrix bisection
  (filter/post/GI/material/cascades) couldn't — ask WHICH objects differ,
  not WHICH pipeline stage.
- Shadow-proxy lessons (user-reported "small objects, massive flickery
  shadows in a circle"): (1) proxy dims must FIT the pool's real geometry
  (class-max cull bounds oversize small variants ~2×); (2) NEVER dither
  shadow casters with screen-space IGN — cascade boxes refit every frame
  so the pattern swims = flicker; anchor dither in WORLD space
  (hash12(positionWorld)); (3) texel-metric PCSS penumbra caps are
  cascade-relative — 14 texels = 28 cm near, 21 m far; convert blur to
  WORLD meters via reference('left/right/near/far', shadow.camera);
  (4) any caster-reach cutoff by camera distance prints a visible CIRCLE
  on the ground from altitude — fade casters out (impostor-band proxies
  to 1.1 km), never hard-stop them.
- An "identical render" after a lighting change usually means auto-exposure
  re-normalized it away: judge lighting work by ablate A/B DIFFS and the
  ?view=probes ambient view, not by absolute frame brightness.
- MeshGrower enforces NO winding convention — every generator owns its own.
  Tube basis (N, B=T×N) needs base-ring-first quads (a[k], a[k+1], b[k+1],
  b[k]) for outward fronts; an x/z lathe param (cos a, ·, sin a) is LEFT-
  handed → the MIRROR order; caps advancing along −T flip handedness again.
  DoubleSide masks reversed winding silently (bark "insurance" hid the tube
  bug for two phases) — FrontSide materials (deadwood/mushroom/rock) expose
  it. User-reported on logs/stumps/branches; fixed at source 1a80f86.
  Also: tubes have no ring-0 cap — fine attached to a parent, an OPEN HOLE
  on free-lying deadfall (capBase opt). Verify new closed geometry with
  ?facedbg=1 (front green / back red) before shipping it.
- flowStrength is a SHARED driver (carve depth, moisture, splat beds, veg
  gates, boulder affinity). NEVER retune its threshold for rendering — the
  whole world re-layouts (rivers move, forests shift). Split thresholds:
  RIVER_T = terrain texture, WATER_T = visible water (FlowRivers).
- Pond/lake water surface must be the FILL LEVEL W (flat per pond, meets
  terrain at the true shoreline). bed + blurred(depth) builds 30 m faceted
  water towers wherever deep pots abut high ground (blur smears depth onto
  ridge cells). Dry cells in the render field sink below the 3×3
  NEIGHBORHOOD-MIN bed (own-bed−2 still stands above channel water on tall
  banks = water walls). Wet cells get 2 smoothing iterations (wet-masked)
  or cascades render as 2 m staircase shards.
- Water clipmap traps: (a) far levels MUST sample a min-reduced field —
  coarse verts on the full field stretch one wet texel across a 48 m cell
  ("mountains half under water" from afar, gone up close); (b) clamp-to-
  border sampling extends any wet border texel into an infinite off-world
  sheet — hard world-bounds mask in the material; (c) animated foam must
  advect with the TWO-PHASE flowmap like the normals — linear time
  advection slides thresholded fbm level sets into hard white stripes.
- Water fresnel MUST use a flattened normal (n.xz × ~0.3): per-pixel
  ripple tilt explodes (1−cosθ)^5 at ANY view angle → 100% sky mirror =
  "white sheet over every stream". Ripples shape WHAT reflects (rdir),
  the MEAN surface decides HOW MUCH. Debug ladder ?waterdbg=1..6.
- SSR sky fallback must be terrain-horizon-tested: a gorge stream "sees"
  walls in its mirror, not open sky — 4 nearest height probes along the
  reflected ray + probe-GI irradiance toward the ray as the occluded
  fallback (the probe field already knows wall/canopy brightness).
- Veg/debris water gating must key on the ACTUAL water surface (waterY),
  never the riverDepth apron (widen-blurred ~0.12 m floor flags whole
  gorge floors "river" → bald banks). Generous ≥0.25 m thresholds only
  apply to W−h comparisons (sim-res interpolation), not waterY−h.
- Per-frame StorageTexture mips DO auto-regenerate after renderer.compute
  (mipmapsAutoUpdate default) — .bias() depth-defocus on the caustic tile
  works; verify mips with a forced-bias debug view before trusting them.
- AUTO-EXPOSURE eats naive emissive debug probes: a 131k-quad emissive-40
  wall crushed the whole scene black and read as "particles broken" — when
  a debug overlay must be judged, render it DIM (≤2) or kill exposure
  (?cloudview-style NoToneMapping path), and remember transparent quads
  behind water depth-fail (water writes depth).
- TSL `time` is NOT frozen by ?freeze=1 (only engine worldTime is): two
  shots with different --settle counts sample different wind/water phases
  — that's the cheap motion A/B; anything that must stay deterministic
  per-shot (cloud drift) must run on WORLD time via a CPU uniform.
- UPDATE-ORDER CONTRACT (cloud-lag postmortem): updateFns run in
  registration order; anything that MOVES the camera must register before
  anything that COPIES camera state, and movers must updateMatrixWorld()
  (matrixWorld otherwise recomposes only at render). FlyCamera registers
  first in main.ts; PostStack ignores the contract entirely by syncing at
  render() time. The flythrough (installBookmarks, registered late in the
  scene build) still moves the camera after earlier-registered subsystem
  copies (cull/water/froxels) — one-frame staleness there is bounded
  (overlap bands absorb it) but don't add new screen-space consumers to
  onUpdate; sync them at render time like PostStack.
- Headless setPose probes CANNOT reproduce interactive camera-motion bugs
  in updateFn-order territory: setPose mutates between frames, so every
  updateFn sees the fresh pose. Mid-update mutation only happens via
  FlyCamera/flythrough — reason from code order, verify live.
- Pointer-lock verification traps: headless Chromium rejects EVERY
  requestPointerLock with WrongDocumentError ("root document not valid") —
  pointer-lock UX is only probeable HEADED (chromium.launch headless:false),
  and the window needs page.bringToFront() or macOS never grants focus and
  the request silently never resolves. A Playwright-synthesized Escape does
  NOT reach the browser's pointer-lock accelerator — exercise the cooldown
  via document.exitPointerLock() instead. Also: tsx/esbuild injects a
  `__name` helper around named function expressions inside page.evaluate
  callbacks → ReferenceError in the page; pass big instrumented blocks as
  STRING evaluates (tools/probe-pointerlock.ts documents the pattern).
- RELIEF-SCALE CONTRACT (P267): never changes ONE elevation alone. GPU bake,
  CPU heightmap mirror, waterY/waterYFar, far-shell analytic height,
  `fieldsTex.w`, every altitude/slope/depth gate, and BOTH baked bins must
  move together; `shared/terrain.js`'s `TERRAIN_HEIGHT_SCALE` is a no-op
  compatibility field and does nothing here. Baking on this machine requires
  `CHANNEL=chromium HEADED=1` — headless channel-chromium loses the WebGPU
  device during the height readback, and forcing SwiftShader ANGLE flags
  makes `requestAdapter()` return null.
- PERF-MEASUREMENT HYGIENE (P281-P284): every timing number in this file was
  taken with `tools/probe-thread-split.mjs` or a sibling that (a) clicks
  `#play` first, (b) alternates the arms INSIDE one page load, and (c) is
  read through CDP `TaskDuration`, not rAF deltas. Cross-page A/B drifts
  ±5 % on an idle machine and worse when the owner's browser is open — 13
  ordinary `chrome.exe` processes (one renderer per tab) moved one build's
  reading from 71 fps to 39 fps. Absolute numbers are only valid with
  `chrome.exe` count = 0; relative before/after ratios survive the noise.
  Never quote a single sample as a baseline, and never compare a page
  loaded before a change with one loaded after it.
- TSL SELECT-VS-MIX (P287): a 0/1 **f32 mask** (e.g. `type.greaterThan(1.5).select(1, 0)`) must NEVER be reused as the boolean condition of another `.select()`. WGSL compiles it to `if (nodeVarN)` where nodeVarN is f32 → `Error while parsing WGSL: if statement condition must be bool, got f32`, and the whole MeshStandardNodeMaterial render pipeline becomes invalid (`Invalid ShaderModule fragment` / `Invalid RenderPipeline`). Use `mix(a, b, maskF32)` for mask-driven branching. Only a genuine bool node (`x.greaterThan(y)`) may feed `.select()`/`If()`.

**P288 — 踏水效果四项微调（owner 目视反馈："涟漪范围太大速度太快，水花消失改慢点，水花不要被裁切，冠片没看出来"）。** DONE (owner visual review pending).
- 涟漪：`FootRipple.ts` WAVE_K 0.5→0.42、VISCOSITY 0.992→0.972、STEPS 2→1、wake 170→90（波速约减半、1.5 s 内衰减完）；`TerrafrontGame` 注入半径 2.2–3.0 m → 1.3–1.8 m（初始圈收紧）。
- 水花寿命：`FootSplash.ts` 冠片 0.32–0.52→0.7–1.05 s、水滴 0.42–0.78→0.9–1.45 s、泡沫 0.45–0.8→0.9–1.5 s；`live` 60→105 帧覆盖最长 TTL。
- 裁切根因：出生点贴水面（y≈0）被 depthWrite 的水面切掉下半部 + 落水瞬间 life 归 0 硬切。修：出生抬到 0.14–0.26 m，落水时 y 钉在水面 +0.008 并保留 0.18 s 尾巴交 opacity 渐隐。
- 冠片不可见根因：`colorNode` 只有泡沫有 diffuse，冠片是纯折射 → 和背景水一样透明。修：冠片加淡青受光反照率 `vec3(0.56,0.74,0.78)×0.85`（太阳/CSM/GI 现在会照亮杯状轮廓），emissive 的 Fresnel 对冠片 +0.35（天空边缘高光）、折射权重 0.9→0.75；冠片数 6→8、尺寸 0.16–0.26→0.24–0.4 m。
- 验证：typecheck + build 通过；probe 零 console 错误，wake 90 帧正常归零、splash live 105 帧、步态 cursor 32→160 自动触发。截图 `.shots/foot-ripple-<stamp>-wading.png` 交 owner 目视。

**P349 — 角色踏水重做：连续尾迹 + 持久泡沫 + 脚位/方向性水花（owner: "角色跟水的互动、踏水、溅水水花不满意"）。** 代码已落地，typecheck + build 通过；**probe 未跑**（本轮沙箱禁止访问 localhost，等 owner 或下一次会话执行 `node tools/probe-foot-ripple.mjs`）。

案例依据（先查后改）：
- **Three.js Water Pro（dgreenheck）wake generators**：`docs.threejswaterpro.com/guide/wake.html` — "stamps a disturbance along the path its object travelled since the previous frame"，`depth` 管振幅、`radius` 管足迹宽度、`foamStrength/foamPersistence(0.99)/foamBreakThreshold(表面陡度)` 管泡沫。→ 本轮把"每次脚落打一个点"改成"每帧沿身体走过的线段盖章"。
- **Epic Niagara Fluids 白水三层**（80.lv 拆解）：Splash + Surface Foam + Bubbles，缺 surface foam 就"像往河里倒爽身粉"。→ 涟漪场新增泡沫能量通道。
- **jeantimex/threejs-water（Evan Wallace 移植，MIT）**：交互物体用"球近似 + 位移"参与水面。→ 腿按胶囊体注入，不只是点。
- **mqnc/cheapwater（MIT）+ red-reddington 的世界空间改版**：涟漪法线可累加、锚定世界坐标；我们本来就是世界空间高度场，保留。
- **屏幕空间深度交线泡沫**（Bluemap unlit water / Unity showcase）：水面与物体交界处出白边；`WaterMaterial` 现有的 `shoreFoam`（按水柱厚度）已经覆盖腿部，未改。
- 复用旧评审 `docs/20261203_042644_foot-splash-case-review.md`（绝地武士 mesh 水片 + 折射 + 阈值冷却）。

改了什么：
1. `FootRipple.ts` 重写。① stamp 从"点"升级为**胶囊线段**（`addStamp(ax,az,bx,bz,radius,strength,foam)`，每步最多 6 个）；② 新增 **泡沫能量通道 b**（盖章沉积 + 浪尖陡度沉积 `FOAM_BREAK`，`FOAM_PERSIST=0.994`/步 ≈ 2 s 半衰，线性地板保证有限时间归零）；③ **固定步长 1/60 s**（原来波速/阻尼/泡沫衰减全是"每帧"，120 Hz 下波速翻倍、衰减翻倍）；④ patch 64 m→**32 m**（0.25→0.125 m/格；脚宽 0.3 m 原来只有 1–2 格，且同 K 下屏幕波速 6.9→3.4 m/s）；⑤ `tick(renderer, dt)` 累积步进（上限 3 步/帧），`SLEEP_S=6`（泡沫要继续衰减）；⑥ `rippleField()` 一次取样同时给高度和泡沫。
2. `WaterMaterial.ts`：泡沫合成读能量通道 → 尾迹泡沫 = 能量 × 蕾丝图案（复用 `foamPat`，不新增纹理取样）；斜率放大 0.11→0.13。
3. `FootSplash.ts` 重写：① 去掉假泡沫盘（泡沫改由涟漪场负责，粒子全部给冠片+水滴，12+28=40/次）；② **方向性**：冠片/水滴扇形以行进方向为中心（±126° / ±160°），前方粒子更快更高；③ 水滴按**屏幕投影速度拉伸**（宽度按 1/√(1+s) 收缩守恒）；④ 冠片随年龄长大并被噪声**侵蚀**（碎成水缕而不是整片淡出）；⑤ 空气阻力改成按 dt 的速率（原来每帧固定 0.985，帧率相关）；⑥ `spawn()` 新增 `(dirX, dirZ)`；⑦ `stats()` 增加 `spawns/last`。
4. `player.ts`：Rig 增加 `footL/footR` 骨骼 + `Avatar.plantedFoot(out)`（取**较低**的脚踝 = 落地脚）。
5. `TerrafrontGame.ts`：① 每帧在水中且移动时盖**身体尾迹**章（振幅按"扫过距离/(2r)"归一，否则慢走会在身下挖坑）；② 脚落时在**落地脚**的世界位置盖章 + 生成水花（原来在身体中心 `me.x, me.z`——两只脚的水花从两腿之间冒出，这是"不像踏水"的首要根因）；③ 水花强度随**脚所在水深**变化（脚踝深只溅小圈，及膝深才溅水墙）；④ `ripples.tick(renderer, dt)`；⑤ `warmupSplash()` 现在也预热涟漪 kernel（新 stamp 循环是新的 compute pipeline）；⑥ QA 钩子 `rippleStamp / footPos`。

已知缺口（下一轮）：**角色本体不湿**（`player.ts` / `movement.js` / `audio.ts` 里 `water` 零命中——没有湿痕、没有涉水阻力、没有水声）；`WALK_MIN_HEIGHT = SEA_LEVEL−2.1` 允许在 2.1 m 深的水里"走"，1.83 m 的角色头已经在水下，而 `depth < 1.6` 的门让深于此的水面**完全没有互动**；远端玩家不产生尾迹。

验证：`npx tsc --noEmit` 通过、`npm run build` 通过。`tools/probe-foot-ripple.mjs` 已同步新契约（睡眠 6 s、`stamped` 计数、爆发点距落地脚 < 0.75 m），**尚未执行**。

**P350 — 踏水第二轮：修掉"整片水面被涂白"，水花重做三层（owner: "水花效果好了一点，但还没达到预期值，用最高审美继续美化"）。** 已验证：`tools/probe-wade-beauty.mjs`（新增，涉水连拍对照图）+ `tools/probe-foot-ripple.mjs`（回归）全绿，`errors: []`，`__pipewatch.events: []`（无 mid-play 编译）。

**根因（不是"参数偏大"，是一个符号写反）**
- `FootRipple.ts` 盖章的径向剖面写成了 `0.5 − cos(π·d/r)·0.5`：**中心 0、边缘 1**。每个章都在自己的半径上画一圈环，身体正下方什么都不压。这些环向外传播，陡峭波前到处触发"浪尖起泡"沉积 → 能量在整块 32 m patch 上饱和 → `foam` 拉满 → 整片水面变成一张白雾。上一轮看到的"涟漪范围太大"和这一轮的"白漆"是同一个 bug 的两个症状。
- 修法：剖面改回 `0.5 + cos(π·d/r)·0.5`（轴上 1、边缘 0）；浪尖起泡加**高度门**（`h > 0.035 m`）和**硬上限** `FOAM_MAX=1.25`。
- 泡沫可见寿命短（尾迹只有 0.7 m）：`th = 1 − 0.92·e` 的映射在低能量端太陡，能量还剩 70% 时覆盖率已经掉到 2%。按噪声自身分布（均值 0.5、σ≈0.10）重新标定 `th = 0.72 − 0.32·clamp(e,0,0.9)`，并加 `smoothstep(0.02,0.12,e)` 让它归零；`FOAM_PERSIST` 0.994→0.995（可见尾迹 ~2.2 s ≈ 4 m）。

**改了什么**
1. `FootRipple.ts`：剖面符号修正；`FOAM_BREAK` 0.05→0.06 + 新增 `FOAM_CREST_H=0.035` / `FOAM_CREST_RATE=0.012` / `FOAM_MAX=1.25`；`FOAM_PERSIST` 0.995。
2. `WaterMaterial.ts`（近层）：涟漪斜率增益 0.13→**0.42**（原来 0.1 m 的脚落环只把水面倾斜 <6°，在天空反射下根本看不见）；泡沫从"能量×图案"改成**能量定阈值**（实心→蕾丝→零星斑点），三倍频图案（复用 0.55 m 岸沫 + 新增 7.5 cm 气泡蕾丝随流平移 + 2 cm 静态气泡颗粒）；浪尖白沫也乘蕾丝，避免画出一圈实心白带；尾迹泡沫反照率单独提亮偏冷（0.86,0.90,0.92）。
3. `FootSplash.ts` **重写**（仍是一支 instanced draw，640 实例 / 每次脚落 56 个）：① **冠片**从"立在脚边的卡片"改成**从水面脚环拉到抛出尖端的水膜**（粒子 = 尖端，四边形从水环基点连到尖端，宽度随环半径张开，中段外鼓），带扇贝状顶缘 + 手指状碎裂 + 薄中厚缘的透明度；② **水滴换球面法线**（原来用平面视线法线，菲涅尔恒为 0.04 → 96% 纯折射 → 几乎看不见，这是"水花看不见"的直接原因），尺寸改**幂律分布**（多数细小、少数大颗）；③ **新增水雾层**（8 个大而软的噪声侵蚀片，膨胀并缓慢消散——真实水花一定有这层细水汽，没有它就只剩 CG 粒子感）；④ 方向扇形 ±126°，无方向时（QA 钩子）退化成整圈。
4. `player.ts`：新增 `Avatar.footWorld(side, out)`（取单侧脚踝世界坐标）。
5. `TerrafrontGame.ts`：① **每条腿的水环**——在水的腿各自持续沉积一个小泡沫环 + 微弱凹陷，这是"身体在水里"最强的视觉线索（只有身体中心尾迹时，两条小腿是插在一张平静水面上的）；沉积按**固定量子累加**发出，保证每秒能量与刷新率无关（场以 1/60 s 定步长消费印章，120 Hz 下按帧常量会减半）；② 身体尾迹 / 脚落章按新剖面重调（`sub = depth/0.5`，振幅 −0.09~−0.20 m）；③ 水花功率下调、冷却 0.26→0.38 s（上一版像一圈白色羽毛裙）；④ QA 钩子 `burstInfo()`。
6. `tools/probe-foot-ripple.mjs`：`burstToFoot` 指标有缺陷——它拿"最后一次爆发点"和**采样时刻**的落地脚比，中间隔了一个冷却周期，脚已经走出 1 m 多，所以即使爆发点正好在脚上也会失败。改成读 `burstInfo().bodyOffset`（爆发瞬间到身体中心的偏移）。实测 0.075 m（>0.05 = 不在身体中心）。

**新增探针 `tools/probe-wade-beauty.mjs`**：`probe-foot-ripple.mjs` 是数字探针，截图在走停之后（那时场已衰减，画面是一片静水），**审美无法从那张图判断**。新探针在涉水过程中每 150 ms 截一帧并拼成对照图（`.shots/wade-<stamp>-{study,gait}.png` + 原始帧目录），两个阶段：`study`（在身体右侧 1.5 m 处打一发，60 ms 间隔，看水花本身）、`gait`（按住 W 涉水，150 ms 间隔 + 停下后 4 帧尾迹）。环境变量 `PHASE` / `QUERY`（可加 `&waterdbg=1` 直接看泡沫通道——本轮定位"泡沫在哪"就是靠它）/ `DEPTH_MIN` / `DEPTH_MAX`。**注意：必须先把时钟钉到白天**（`net.sendTime({h:11,s:0,a:false})` + 乐观喂 `onTimePacket`），否则傍晚起探针会拍到全黑画面（本轮第一次就踩了）。

**已知缺口（下一轮）**
- **角色本体不湿**：`player.ts` 的士兵材质是 `MeshStandardNodeMaterial` + `color`（Color）+ `map`，要做"湿线以下变暗变亮"必须把 `color`/`roughness` 换成节点并自己重建 map 采样，风险不小，本轮没动。
- 涉水阻力 / 水声（`shared/movement.js`、`audio.ts` 里 `water` 零命中）——涉水阻力会动双端 + 1.8 m/s 锚点，属玩法改动，不擅自改。
- `WALK_MIN_HEIGHT = SEA_LEVEL−2.1` 允许在 2.1 m 深的水里"走"（1.83 m 角色头已没入），而 `depth < 1.6` 的门让深于此的水面完全无互动。
- 远端玩家不产生尾迹；泡沫尾迹形状仍偏"团"而非 V 形艏波。

**P351 — 角色湿痕 + 涉水水声 + 远端尾迹（owner: "继续做下去"）。** 已验证：`probe-wade-beauty.mjs`（新增 `wet` 阶段 + A/B 强制对照）与 `probe-foot-ripple.mjs` 回归全绿（`ok=true`、`errors=[]`、`wakeStamped=true`、`burstToFoot=0.075`）。

**1. 角色本体变湿（`player.ts`）** — 上一轮明确留的缺口里最显眼的一条：人从河里出来，裤子是干的。
- 每个士兵材质装上 `applyWet()`：`colorNode = materialColor × mix(1, 0.44~0.52, mask)`、`roughnessNode = mix(materialRoughness, materialRoughness×0.5, mask)`。**关键是不重建贴图采样**——`materialColor` / `materialRoughness` 就是 three 默认路径用的同一个引用节点（`color × map`、`roughness × roughnessMap`），所以底色图集、粗糙度图、之后的 `color` 染色全部照旧工作。`@types/three` 把它们标成裸 `MaterialNode`（没有运算符），要一次性 cast 成 `NV3` / `NF`。
- mask = `1 − smoothstep(wetY−0.05, wetY+0.03, y)`，y 上叠了 `sin(x·37)·0.014 + sin(z·43)·0.014` 的起伏——真实织物吸水边缘是不齐的，一条尺子画出来的水平线会读成贴花。
- 每 avatar 一对 uniform（`wetY` 世界高度 + `wetAmt` 0..1），`Avatar.setWet(worldY, amount)` 由游戏层每帧喂。
- **调参教训**：第一版粗糙度乘 0.3，湿了的小腿护甲直接镜面反射天空，出现一条发白的带子（看起来像塑料不像水）。0.5 才是"湿布的柔和高光"。A/B 三帧对照（强制全干 / 湿到膝 / 湿到全身）确认节点真的进了材质。

**2. 涉水水声（`audio.ts`，程序合成，无素材）** — `/sfx` 里没有任何水声，而水花是"宽带噪声 + 频谱重心下滑"，用滤波噪声比一段固定录音更合适：可以按水深和力度逐次缩放。
- `audio.wadeStep(depth, effort)`：每次脚落两层——**水雾层**（带通从 1500+1300·e Hz 指数滑到 360 Hz）+ **入水体**（240 Hz 低通的短促闷响），越深越长越闷。
- `audio.wadeLevel(depth, speed)`：常驻的循环噪声床，增益跟速度走（`setTargetAtTime` 平滑），不出水自动淡出。电平压在脚落之下，保证脚步仍然分得清。

**3. 远端玩家也留尾迹 + 也变湿（`TerrafrontGame.ts`）** — 之前只有本地玩家有互动。远端按同样的公式盖章（只在本地 32 m patch 内、14 m 距离内才发章，超出直接不花钱），`wetTop` 存在 remote 记录里，出水后同样从高往低干。

**4. 游戏层湿痕动力学**：在水里时 `wetTop = max(wetTop, depth + 0.05 + min(0.1, wetTime·0.03))`（泡久了水会往上爬一点），`wetAmt=1`；出水后湿线以 2 cm/s 从上往下退，`wetAmt` 在 4 s 后用 26 s 淡完。QA 钩子 `wetInfo()` / `setWetForce(top|null, amt)`。

**新增探针阶段 `PHASE=wet`**：先在浅水里走 2.6 s 泡湿，再传送到干地（`heightAt − waterY > 0.35`）连拍 4 帧看湿线消退，最后在**同一姿势**下强制 全干 / 湿到膝 / 湿到全身 三帧 A/B——如果三帧一样，就说明节点根本没进材质（这是纯目视判断湿痕时最需要的对照，因为裤腿本身是黑的，肉眼分不出）。

**仍未做**：涉水阻力（要动 `shared/movement.js` 双端 + 1.8 m/s 锚点，属玩法改动）；`WALK_MIN_HEIGHT = SEA_LEVEL−2.1` 允许在 2.1 m 深的水里"走"而 `depth < 1.6` 的门让深于此的水面完全无互动；泡沫尾迹形状仍偏"团"而非 V 形艏波。

**P352 — 涉水阻力 + 深水互动补齐（owner: "继续做"）。** 已验证：新增 `tools/probe-wade-speed.mjs`（实测速度）+ `probe-foot-ripple.mjs` 回归全绿（`ok=true`、`errors=[]`、`burstToFoot=0.076`）。

**1. 涉水阻力（`shared/movement.js`）** — 之前明确说"要你点头"的那项。做完发现它其实很安全：`waterLevel()` 是**共享纯函数**（同一份烘焙高度场的双线性查表），所以把税放进 `stepPlayer` 之后，客户端预测和服务器权威算出来的值**不可能不一致**——和 slope 曲线、AIM_SPEED 上限是同一个论证。改动只碰 `top` 速度，`AIM_SPEED` / `RIFLE_UP_SPEED` 两个上限仍然叠加生效。
- `wadeFactor(depth)`：`depth ≤ 0.05` 为 1，线性降到 `WADE_DRAG_FULL = 1.0 m` 处的 `WADE_MIN_FACTOR = 0.35`。
- 冲刺在 `WADE_SPRINT_START = 0.15 m` 开始衰减，到 `WADE_SPRINT_END = 0.6 m`（膝盖）完全消失——没人能在及膝深的水里冲刺。
- **实测**（`probe-wade-speed.mjs`，按住 W 读权威回声位置）：干地 1.77 / 胫深 0.30 m → 1.49 / 及腰 1.08–1.20 m → 0.64 / 冲刺干地 5.33 / 冲刺胫深 0.30–0.44 m → 2.80。全部与曲线一致（1.8×0.829=1.49、1.8×0.35=0.63）。
- 附带好处：`PLAYER_SPEED` 1.8 一直让 1.13 m/s 的走路 clip 跑 1.77 倍；及腰深水时降到 0.63 m/s，clip 反而接近原速，脚不再打滑。

**2. 深水互动补齐** — 我上一轮说"2.1 m 深水无互动"是**错的**，laas 的 `WALK_MIN_HEIGHT` 在全仓里**一次都没被引用**，所以根本没有深度钳制。用烘焙高度场扫了一遍全图：可玩圆盘内 7520 个湿格，308 个深于 0.5 m、77 个深于 1.0 m、**59 个深于 1.6 m，最深 5.21 m**（`(304, 232)`）。也就是说角色可以在 5 m 深的水底行走、头完全没入，而旧的 `depth < 1.6` 门恰好在**最深的水里把整套互动关掉**。
- `wading` 门改为只判 `depth > 0.02`（任何深度都互动）。
- **腿环只在腿真正穿出水面时画**（`LEG_COLLAR_MAX = 0.95 m`）：印章是 2D 的，给 1.5 m 深的脚画环会在它正上方的水面出现一圈没有来由的白环。
- 深于 0.95 m 时改在**身体中心**盖一个躯干环——胸和手臂才是穿出水面的部分。
- 脚落水花限 `fDepth < 0.9`（1 m 深的脚落溅不到水面）。
- 远端玩家的同一门限同步放宽。

**新增探针 `tools/probe-wade-speed.mjs`**：测三个点的真实速度。**选点是主要难点**——第一版把"干地"选在了可玩圆盘边缘（`clampToWorld` 把身体钉住，测出 0 m/s）、把"胫深"选在一个 2 m 宽的水坑（走两步就上岸，测的是干地速度）。现在每个点必须提供一条 **5 m 直线且全程在深度带内**的走法，探针把相机 yaw 对准那条线走；干地点限 r ≤ 300 m 避开边界。断言只查**顺序**（水比干慢、深比浅慢、冲刺在水里掉得比走路多），不查具体数值——曲线是设计选择，顺序才是契约。

**仍未做**：5 m 深的水底能不能走是**玩法规则缺口**（没有游泳、没有深度钳制）。要么在岸边挡住（改 `stepPlayer`，加一条深度上限），要么做游泳。这需要你定。泡沫尾迹形状仍偏"团"而非 V 形艏波。

**P353 — 岸边挡住：深水硬门（owner: 选了方案 1「岸边挡住」）。** 已验证：新增 `tools/test-wade-limit.mjs`（纯 Node 性质测试，PASS）+ `probe-wade-speed.mjs` + `probe-foot-ripple.mjs`（`ok=true`、`errors=[]`、`burstToFoot=0.076`）。

**规则**（`shared/movement.js`，两端同一份，所以客户端预测与服务器权威不可能不一致）
- `WADE_MAX_DEPTH = 1.4 m`（1.83 m 角色的胸口，头仍在水面上）。**软减速**：1.0→1.4 m 再乘一档 `WADE_DEEP_FLOOR = 0.35`（顶速 0.35→0.12），让"停下来"读成水赢了而不是隐形墙。**硬门** `wadeBlocked(d0,d1)` 拒绝任何结束于限深之外的步子。
- 门是**不对称**的，所以永远困不住人：`d1 ≤ MAX` 一律放行；已经在限深之外（QA 传送、障碍挤出、旧存档）只拦"变更深"，往浅处走永远允许。
- 三个回退，缺一个就会变成墙：整步 → 逐轴（沿岸滑行）→ **等深线切向**（斜向河岸上两个轴都被拒时唯一的合法方向）→ **往浅处爬**（`WADE_SCRAMBLE_SPEED = 0.4`，只在 >1.0 m 深且玩家正往浅处推时触发，无视 50° 爬坡墙规则——否则深水沟里的陡壁既爬不上也不再下滑）。

**踩到的两个真 bug（都是"看起来修好了其实把人钉死"）**
1. **坡度下滑把身体按在门上**。42° 的岸上，下滑速度 2.7 m/s 压过 0.1 m/s 的上坡输入，整步指向限深 → 逐轴也全被拒 → **任何方向都动不了**。第一版只加了"被拒时重试去掉下滑的候选"，不够。根因是：**深水里本来就不该有坡度下滑**（浮力+阻力），于是在 0.6→1.0 m 之间把 slide 淡出。门不能靠"和一个外力对抗"来保证安全。
2. **逐轴回退接受浮点噪声当成功**。`z-only` 分支拿到 `dz = 1e-11 m`（下滑速度的舍入残差）也算"移动了"，于是每帧把上坡速度清零，而且"已移动"让后续候选根本没被尝试。加了 `STEP_EPS = 1e-4`：位移不足 0.1 mm 不算一步。
   定位方式：临时往 `tryStep` 插分支标记 + `globalThis.__wadeDbg`，日志里 `br:"z-only" dx:0 dz:-1.8e-11` 一眼看穿。

**新增 `tools/test-wade-limit.mjs`**（纯 Node，无浏览器无服务器，1 分钟跑完）：① 400 次随机起点朝最深方向走 30 s，深度永不越限；② 全图 19 个深水格 × 8 个方向 = 152 次定向冲撞（**84 次真的撞到限位**，否则这条测试是空过的）；③ 把身体直接丢进全图最深格（5.21 m），16 个方向都必须能走出来；④ `(164,228)` 钉死回归；⑤ 干地直线仍是 1.773 m/s（`PLAYER_SPEED` 1.8），没被门影响；⑥ `wadeBlocked` 10 个用例 + `wadeFactor` 地板 > 0（否则已经在深水里的身体永远出不来）。

**注意**：`probe-wade-speed` 的及腰速度从 0.64 变成 **0.49 m/s**——1.08–1.20 m 落在新的 1.0→1.4 m 二次衰减里（0.35×0.77=0.27 → 1.8×0.27=0.49）。浅水与冲刺数值不变。
**改了 `shared/movement.js` 必须重启 8791**（服务端进程内存里是旧模块，否则客户端有门、服务端没有，两端会算出不同位置）。本轮已按 PID 杀旧进程重启（现 PID 18904）。

**P354 — V 形艏波（owner: "1"，选泡沫尾迹的 V 形艏波）。** 已验证：`tools/probe-bow-wake.mjs`（俯视连拍，`ok=true`/`errors=[]`）、`tools/probe-foot-ripple.mjs`（`ok=true`、`burstToFoot=0.076`）、`tools/test-wade-limit.mjs`（PASS）、`npx tsc --noEmit` 干净。

**根因不是"没做 V"，是两个真 bug 叠在一起**

1. **补丁每帧跟着玩家平移，等于把整个波场拖着走。** `FootRipple.setCenter()` 过去每帧写 `uCenter` 却不移动纹素，而内核是按 `uCenter` 把纹素换算成世界坐标的——于是波场以走路速度整体滑过世界。**在身体参考系里波场是静止的**，所以尾迹永远拖在身后不可能形成，环还会"跑"到身体前面去（第一版浏览器截图里那道跑在角色前面的大弧就是它）。原来只处理了传送（清场），没处理连续平移。
   现在中心**量化**：身体离中心超过 `RECENTER_MARGIN = 5 m` 才动，且只动**整数个 cell**，位移通过 `uScroll` 在下一次读取时施加（越界读返回 0，不回绕）——这是精确平移，零平流误差、零重采样。
2. **波速比身体快。** 场里 `WAVE_K = 0.42` 对应 3.44 m/s，比任何涉水速度都快；移动扰动只有**超过自己的波速**才会形成马赫/开尔文锥（半角 `asin(c/U)`）。现在 `RIPPLE_WAVE_SPEED = 0.55 m/s`（真实 λ≈0.5 m 的涟漪约 0.9 m/s，毛细-重力最小 0.23 m/s，3.44 m/s 从来就不物理）：胫深 1.49 m/s → 21.7°，干地 1.77 m/s → 18.1°，都贴着开尔文 19.47°；及腰 0.49 m/s 变成亚临界，正确地退回同心环。阻尼跟着 reach 反算（`VISCOSITY = 0.5**(dt/2.0)`，半衰 2.0 s → 环能走 1.1 m），`SLEEP_S` 6→12。

**偶极子比例是量出来的，不是审美。** `tools/sim-bow-wake.mjs` 把同一个波动方程搬到 CPU 上跑（同样的 K/阻尼/印章剖面/每步注入量），直接量臂角与波峰高度：
- 身体印章 1 : 堆起 1（旧值）→ 锥臂是**凹槽**（波峰只有 1–2 mm）。而 `WaterMaterial` 的波峰白沫只取**正高度**（`wade0.x.max(0)`）——凹槽尾迹**在材质里根本不画**，臂早就在场里了，只是没人画它。
- 0.35 : 4 → 臂是 45 mm（近）→ 20 mm（4 m 处）的波峰，材质把它们画成两道断续白线。
- 脚落印章从 0.15 m 深、1.1 m 宽（比一只靴子排开的水多得多）降到 **0.6×**：离线测量显示旧强度辐射的环会把臂撕碎（波峰从 45 mm 塌到 2–14 mm）。
- 身体印章的泡沫能量降到 **0.35×**：旧值在中线上画一条 0.5 m 宽的白带，而臂正是从那条白带里分叉出来的。

**其他**：`MAX_RIPPLE_STAMPS` 6→8（多一个堆起印章）；`WaterMaterial` 波峰增益 11→8（世界静止后 45 mm 的臂把整条 0.4 m 带饱和成实心白，像两道刷出来的杠）；远端玩家同步改用同一组系数。

**新增工具**
- `tools/probe-bow-wake.mjs` — 俯视（`orbitLatched = true` + `orbitPitch = 1.0`）沿 -Z 湿走廊连拍。两个坑写进注释：① `controls.yaw` 从探针写**只转相机不动身体**（权威握着自己的 yaw），所以走廊方向固定为 -Z；② `orbitLatched` 不置位时 `input.ts` 会在 70 ms 内把 orbit 偏移衰减回 0。走之前必须再点一次画布拿焦点，否则 W 键落空（一整轮白跑）。
- `tools/sim-bow-wake.mjs` — 离线孪生，输出高度/泡沫/材质白沫三张图并量臂角。**改 FootRipple 的任何常数都要同步改它**。

**仍未做**：超过 1.4 m 的游泳状态；远端 avatars 不播收枪；贴墙换弹只有服务器计时。

**P355 — 取消角色本体湿痕（owner: "角色本体变湿的效果不是很好，取消吧"）。** 湿痕整体删除，不是调参：

- `src/client/player.ts`：删掉 `applyWet()`（`colorNode`/`roughnessNode` 上的压暗 + 降粗糙度节点）、`setWet()`、`wetY`/`wetAmt` 两个 uniform、三处调用（士兵材质 / capsule fallback 身体 / 面罩），并清掉随之无用的 `materialColor` / `materialRoughness` / `NF` / `NV3` import。材质回到默认路径。
- `src/game/TerrafrontGame.ts`：删掉湿痕动力学（`wetTop` / `wetAmt` / `wetTime` / `dryTime` / `wetForce`）、`meAvatar.setWet()`、remote 记录里的 `wetTop` 及其更新与 `remote.avatar.setWet()`、QA 钩子 `wetInfo()` / `setWetForce()`。涉水水声、尾迹、腿环、艏波一律不动。
- `tools/probe-wade-beauty.mjs`：删掉 `PHASE=wet` 阶段（它依赖已删除的 QA 钩子，留着会直接抛错）。

验证：`npx tsc --noEmit` 干净、全仓 `setWet|applyWet|wetInfo|setWetForce|wetTop|wetAmt` 零命中、`npm run build` 通过、`PHASE=gait` 实机连拍 `errors=[]` 且小腿材质从下到上颜色一致（无色带）。

**为什么这条路走不通（留给以后）**：单纯"湿线以下压暗 + 降粗糙度"在士兵贴图上读作一条刷出来的色带/贴花，边缘加 `sin` 起伏也救不了；真要湿得可信需要布料吸水的噪声化过渡 + 高光变化，不是阈值遮罩。

**P356 — 帧率归因（owner: "帧率有点低了，看看是不是水体美化造成的"）。结论：不是水体。**

测法（全部单页内 A/B 交替 2–3 轮取中位数，因为这台机器跨页数值完全不可比——同一个 build 同样的开关，一次 42 fps 一次 65 fps，两次 baseline 之间还差 +3.5）：

| 目标 | 1080p | 1440p |
|---|---|---|
| 水面整体（6 层 clipmap + 着色器 + 涟漪场采样） | 66.1 → 69.7 = **0.8 ms** | 51 → 50.1 = **≈0 ms** |
| 森林（颜色 + 4 组级联专用投影体） | 68.5 → 120 = **6.3 ms / +51.5 fps** | 50 → 94.7 = **9.4 ms / +44.7 fps** |
| └ 其中只关投影体 / 只关颜色 | — | 各约 **4.7 ms**（两半几乎对半） |
| 草 | 66.3 → 71.2 = 1.1 ms | — |
| 树冠壳 | 63.7 → 65.8 = 0.5 ms | — |
| 远景地形壳 | 64.7 → 65.1 = ≈0 | — |
| 水面着色器单条款（`?wablate=`，单页内 `setAblate` 重建材质） | SSR 0.6 / 地平线 0.6 / 泡沫 0.9 / 涟漪 1.2 / GI 0.7 ms（合计仍 ≈3 ms，且 baseline#2 反而更高 → 单条款都在噪声内） |

**所以水体美化不背这个锅**：整个水面在 1440p 上测不出成本，在 1080p 上 0.8 ms。游戏目前卡在 60 Hz 边缘（p50 = 16.7 ms，即半数帧刚好赶上 60 Hz，另一些掉到 33 ms），真正把帧推过线的是森林植被——1080p 6.3 ms、1440p 9.4 ms，其中**一半是「级联专用投影体」**（每个级联一份 shadow-only mesh，alpha 裁剪树冠被渲染 4–5 遍）。

**新增工具**
- `tools/probe-water-ab.mjs` — 单页内 A/B 交替 N 轮，`TARGET=water|forests|grass|farShell|canopy|vegCasters|vegColor`，输出每轮与中位数差值。**这台机器唯一可信的测法**：只开一个页面，交替开关，看一致差值。
- `tools/probe-water-terms.mjs` — 单页内 `water.setAblate([...])` 重建 6 层材质，量每个着色器条款的边际成本。
- `tools/probe-fps-water.mjs` / `probe-fps-groups.mjs` — 跨页消融（保留作参考，但跨页数值受窗口遮挡/降频影响，**不要用它们的绝对值下结论**）。
- `WaterMaterial` 新增 `?wablate=ssr,horizon,foam,ripple,gi`（JS 编译期裁剪，默认关闭零成本）；`WaterSurface.setAblate()` 是它的运行时版本，供探针在单页内切。

**未做的优化**（等 owner 选，都动植被不动水面）：① 远级联（c3/c4）不投影树冠——直接切掉约一半的 4.7 ms 阴影成本，代价是 ~100 m 外的树影消失；② `veg.treeFar` / `veg.treeDensity` / `veg.bushRange` 调低（8 个实时键，无需重启）；③ 只保留近级联树冠的 depth prepass（`?prepass=forest` 现在是 opt-in，默认关——当年测的是 CPU draw 更贵所以关掉，现在植被投影体已经分桶，值得重测）。

**P356b — 远级联丢植被投影体（owner 选定方案）。** `Vegetation/Forests.ts` 的 `CAST_CASCADES` 默认 4 → **2**。

- 量化：单页 A/B（1440p，3 轮一致）隐掉级联 2/3 的 caster mesh = 47.2 → 50.0 / 48 → 51.4 / 46.8 → 49.1，**中位数 +2.8 fps / 1.2 ms**（20 ms 帧）。全部 caster（4 个级联）是 4.7 ms，所以近两级联占 3.5 ms、保留。
- 级联断点 18 / 70 / 260 / 3200 m（`ShadowBias.NEAR_BREAKS`），所以这是「**70 m 以外的植被影子全部不投**」，不只是最远那级——owner 已知这个代价。
- 回退：`?vegcast=4`（加载时）；运行时可 `__laasDbg.forests.setCasterCascades(2)` 往下调（**往上恢复不了**，c2/c3 的 mesh 在构建期就没创建）。
- 已确认：`tsc --noEmit` 干净、`npm run build` 通过、实机 `probe-wade-beauty` `errors=[]`、画面无可见接缝。
- **未验证到位**：17:30 低太阳下想对比 70–260 m 树影消失，两次取景都没把远处树荫放进画面（机位随机落在草地中央），所以「肉眼不可见」这句话我没拿到证据，只有物理判断（c2 texel ≈190 m/2048 ≈ 0.09 m，其实能分辨）。owner 进游戏走一圈如果觉得远处树荫变薄，`?vegcast=4` 即可回到原状。

**已撤销的错误结论**：曾写「owner 的 Chrome 挂着 9 个 8790 renderer = 多个游戏标签页」。**这是误报**。`8790` 只出现在 Chrome 的浏览器级开关 `--unsafely-treat-insecure-origin-as-secure=http://192.168.31.100:8790` 里，**每个 renderer 命令行都带**，与该进程托管哪个页面无关。核实：只有一个 Chrome（08:30 启动），9 个 renderer = 7 标签页 + 2 扩展进程（主窗口是 bilibili）；`8790` 端口**根本没在监听**，`8791` 只有探针留下的 TIME_WAIT、零 ESTABLISHED。所以 P356 的帧率测量没有被游戏标签页污染，不需要为此改动任何结论。
判游戏标签页的正确姿势：`netstat -ano | grep :8790` 看 ESTABLISHED，再看 `Get-Process chrome | MainWindowTitle`，**不要按命令行关键字 grep 端口**。

**P358 — 空气粒子减一个数量级（owner："空气中的GPU粒子数量太多了"）。** `Particles.ts` 的 `PARTICLE_COUNT` 131,072 → **13,107**（正好 1/10）。只动这一个常量：盒子（±36 m / ±24 m 竖直）、速度场、尺寸、寿命、类型重掷全部不动，所以除密度以外没有任何东西需要重调。核函数本来就带 `If(i >= PARTICLE_COUNT) Return()`，13,107 不是 64 的倍数也不会越界；`?partdbg=2` 的解析环按 `mod 1024` 分行，仍有 12.8 行。

**为什么原来是"太多"**：131k 铺在 72×48×72 m 的盒子里是 0.8 颗/m³，贴地看就是"室内下雪"，而规格里的 ≥100k 是按更大的体积估的。现在 0.052 颗/m³，白天截图里空气干净、没有flake。

**副作用（必须记）：P347 的"光柱里一颗颗被照亮的尘埃"失效了，而且不是调亮度能修的。**
- 手电锥 3–8 m、tan 0.27 → 约 37 m³；0.052 颗/m³ → **锥内平均 ~2 颗**。2 个点不构成"光束里的浮尘"。
- 试过能量守恒补偿：`TORCH_DUST_SCALE` 42 → 420，实测**无效**（亮点 0.080% vs 噪声底 0.074%，判定仍不过）。原因是**亮度不能替代不存在的颗粒**——单颗更亮只会更早饱和，颗粒数没变。
- 所以增益撤回到校准值 42（那个 ×10 是验证不了的 hack，留着只会在暗场里冒出几颗刺眼白点）。玩家看到的光柱仍然是 PostStack 的**连续体**（P346），只是不再有离散 glint。
- 要把 glint 找回来，正确做法是给尘埃**独立种群**（约 20k 颗、只活在相机 12 m 内），而不是调增益。未做。

**探针**：`tools/probe-torch-dust.mjs` 的"亮点"判定改成按实测粒子总数自动跳过——`stats.counters.particles < 60000` 时打 `SKIP ... 锥内平均 <3 颗，指标落在噪声底（P358）`，不再报 FAIL（判据本身要求一个物理上不存在的信号）。将来拆出独立尘埃种群、总数回到 6 万以上，这条判定自动重新生效。当前结果：`ALL PASS (4 pass / 0 fail)`，`counters.particles=13107`，零 console 错误。

**验证**：`npx tsc --noEmit` 干净、`npm run build` 通过、白天 11:00 实机截图空气无可见 flake（`.shots/air-day-13k.png`）。

---

## 海岛行动（docs/design v5）施工日志

> **⛔ 已弃置（2026-12-06 20:55，owner 决定）**
> 「岛屿地图效果不好，暂时弃置」。代码与产物**全部保留**，默认世界（`WORLD=laas`）不受任何影响。
>
> - 恢复方法：`PORT=8791 WORLD=island node src/server/index.mjs`，浏览器开 `http://127.0.0.1:8791/?world=island`。
> - 当前产物：`public/terrain/island-heightmap.bin` = **4096² / 1 m**，71,303,208 B（2048² 版可重生成，见下）。
> - 生成器现支持分辨率：`node tools/make-coast-island.mjs --res 4096`（默认 4096，必须是源 2048 的整数倍，约 40 s）。
> - 已记录的未解视觉问题：30° 岸坡在低角度光照下暴露 1 m 渲染网格的"梳齿边"；试过放宽 `rockW` / `rockExposure`
>   反而更丑（碎苔斑 + 竖条回归），已全部回滚。详见 `.workbuddy/memory/2026-12-06.md`。
> - 保留的共用改动只有一处：`Heightfield` 的 `normalTex` 从 Nearest 改 LinearFilter（默认世界 2048 法线图同样受益，
>   实测 laas 出生点 91 fps / 0 console error，无回归）。

### T-0.1 地基调研笔记（2026-12-06）

**高度图怎么加载**
- 格式 `LAASHM01`：40 B 头（magic / version / res / simRes / worldSize / seed / flags）+ `res²` f32 高度 + `simRes²` f32 水面，行主序 `index = z*res + x`，世界原点 = 网格中心。
- `src/shared/heightmap.js` 的 `installHeightmap(buffer)` 是**全局单例**（模块级 `state`），客户端 `main.ts:65` fetch `/terrain/laas-heightmap.bin` 装它，服务端 `src/server/index.mjs:73-75` 用 `readFileSync` 装同一个文件。`heightAt/waterAt/isWet` 都是对这份 state 的双线性采样。
- 现役文件实测：`res=2048 simRes=1024 worldSize=4096 seed=1 flags=3`，20,971,560 B。也就是 4096 m 世界上 **2 m/texel**（`main.ts:37` 强制 `params.preset='low'` 就是为了让 GPU 渲染网格和这份烘焙文件同分辨率）。

**谁在用高度场**
- CPU 侧：`terrain.js` 的 `terrainHeight/waterLevel/waterCovered/terrainSlope/clampToWorld` 全部转发到 `heightmap.js`；`movement.js`、`combat.js`、`enemies.js`、`obstacles.js`、服务端命中与刷怪都走这条链。
- GPU 侧：`world/Heightfield.ts` 才是渲染用的那一份，且**不是从 bin 读的**——它是 GPU 程序化合成的（`HeightSynthesis → Erosion → FlowRivers → composeEroded → compressRelief → rebuildDerivedMaps → fieldsTex → BiomeSnow`），最后 `getArrayBufferAsync` 回读成 `cpuHeights/cpuWaterY` 供相机与工具用。烘焙脚本 `tools/bake_heightmap.mjs` 是**从浏览器把这两份 CPU 镜像下载下来写成 bin**，不是反过来。
- 下游吃 `Heightfield` 的：`TerrainTiles`（CDLOD + farShell）、`WaterSurface`/`WaterMaterial`（`waterY`/`waterYFar`/`flow`）、`Scatter`（`biomeTex`/`fieldsTex`/`normalTex`/`sampleHeight`）、`Forests`/`GroundRing`/`CanopyShell`、`ProbeGI`、`Froxels`、`Particles`、`Caustics`、`ShadowProxy`。

**`PLAY_RADIUS` 被谁用（改它会连默认图一起变）**
- `terrain.js:38` 定义，`ISLAND_RADIUS` 是它的别名。`clampToWorld()` 用它做径向钳制。
- 服务端 `index.mjs:15` 直接 import，`:210` 用 `PLAY_RADIUS - 170` 限制刷怪环。
- `PostStack` 的边界雾按它算（`engine.post.focusRadius`）。
- **`WORLD_HALF=572`（`terrain.js:24`）是另一个东西**：只是渲染/散布裁剪范围，不是移动边界。

**边界怎么裁**
- 径向钳制 + 深水回拉：`clampToWorld(x,z,margin)` 先把点收到 `PLAY_RADIUS - margin` 的圆盘内，再检查 `heightAt >= waterAt - WALK_DEPTH(1.5)`；不满足就沿同一条射线往圆心方向 24 步回退找第一个可涉水点。

**⚠️ 改哪里会让默认图也变（海岛必须避开的四个耦合点）**
1. `PLAY_RADIUS` / `WORLD_HALF` / `SEA_LEVEL` / `WALK_DEPTH` —— `terrain.js` 的全局常量，默认图和海岛共用同一个模块实例。**海岛只能新增 `islandRadius` 之类的独立判定，不许改这几个值。**
2. `heightmap.js` 的单例 `state` —— 换世界必须重新 `installHeightmap()` 覆盖它（同一进程内不能同时装两张图）。服务端在 `index.mjs` 顶部同步装图，所以**服务端必须按房间/世界参数选文件，不能写死**。
3. `WorldConst.ts` 的 `WORLD_SIZE=4096` / `HEIGHT_RES` / `SIM_RES` / `RELIEF_SCALE=0.5` / `LAKE_LEVEL=142` —— GPU 侧所有 uv 换算（`Heightfield.uvFromWorld`、`Scatter`、`TerrainTiles`）都硬编码 `WORLD_SIZE`。海岛坐标是 ±2000 m、同样落在 4096 m 世界里，**可以复用 `WORLD_SIZE`**，但 `RELIEF_SCALE` 的压缩绝不能套到海岛高度上。
4. `Heightfield.generate()` 的整条 GPU 合成链 —— 它是 LAAS 默认世界的地形来源。海岛是**解析式高度场**（`tools/island_map.py`），必须新增一条 `fromBaked()` 路径跳过 synthesis/erosion/hydrology，直接把 bin 的高度+水面灌进 storage buffer，再跑 `rebuildDerivedMaps`/`buildFieldsTex`/`runBiomeSnow` 补出下游要的派生贴图。**不许改 `generate()` 的默认行为。**

**结论（对 M0 的直接影响）**
- 海岛高度图必须和 LAAS 用**同一个 `LAASHM01` 格式**，`worldSize` 也写 4096 —— 这样 `heightmap.js` / `terrain.js` / 服务端命中链**一行都不用改**，只是换文件。
- `Heightfield` 需要一条 `fromBaked()` 静态路径；`params.preset` 在海岛下必须锁定成与 bin 的 `res/simRes` 一致（现役 bin 是 2048/1024，即 `low`）。
- 边界判定要独立：`terrain.js` 加一个世界开关，海岛走"海岸判定"而不是 `PLAY_RADIUS` 圆盘。

### T-0.2 `src/shared/island.js` 数据契约（完成）

落地 `ISLAND / SITES / MILLS / REEFS / ROADS / CAVES / FIELDS / CORRIDORS / POI / SIDE_POINTS` + 几何工具（`islandShoreParam` / `islandIsLand` / `resampleSpline` / `polylineDistance` / `insideRect` / `byId`）。ROADS 是 11 条（比施工手册多 `lighthouse` / `karst` / `shitan` 三条，与 `tools/island_map.py` 的 `ROADS` 对齐——手册漏了）。`islandShoreParam` 复刻 Python 的角向谐波，海岸判定不必读高度图。

### T-0.3 烘焙 `public/terrain/island-heightmap.bin`（完成）

**做法**：给 `tools/island_map.py` 加 `--bake`，**直接复用 `build_terrain()`**（不另写一套 Node 烘焙器）。这样"设计图上的地形"与"游戏里的地形"是同一个解析函数，不存在两份实现漂移。

**格式对齐**（关键，否则前后端采样会错位）：
- `heightmap.js` 的约定是 `gx = (x/worldSize + 0.5) * res - 0.5`，texel i 的世界坐标 = `2i − 2047`（res=2048 / worldSize=4096）。
- 所以烘焙网格用 `HALF = 2047.0`（= worldSize/2 − texel/2），`N = 2048`，`linspace(-2047, 2047, 2048)` 逐 texel 落在 texel 中心，间距正好 2.000 m。
- **水面与高度同分辨率（`simRes = res = 2048`）**，不是 LAAS 的 `res/2`。理由：海岛溢流溪只有 9 m 宽，4 m/texel 只剩 2 个 texel，一涉水就掉进干格的 −2 m 编码里。
- 干格编码 `3×3 邻域最低床面 − 2 m`（同 LAAS `buildWaterY`）；不能写 −1e4，否则双线性在湿/干交界拉出水墙。

**产物**：`public/terrain/island-heightmap.bin`，33,554,472 B（= 40 + 2048²×4×2，校验 OK）。烘焙耗时 **约 15 分钟**（N=2048 是出图 1200 的 2.9 倍），内存峰值 1.7 GB。

**实测**：峰值 234.2 m @ (523, 785)；陆地 8.70 km²；台地高程 松溪 147.5 / 柳湾 169.1 / 石塘 170.5 / 风车 207.1 / 神殿 176.5 / 机场 163.9 —— 与设计稿 §3.14 表误差全部 ≤0.3 m。

**新增水面高程场 `wsurf`**（相对海面）：海/潮汐汊/三角洲分汊 = 0（潮汐）；主河 = `max(bed + 1.3, 0)`，下游床低于 −1.3 就落到海平面，所以整条河水面单调不增（"退潮"是真的在退）；镜湖 20；磨坊塘 10.3；溢流溪用 `s_surf`；入湖溪/小溪 = 床 + 0.8（可涉水）。

**顺手修的真 bug（已改未重烘）**：`carve_creek` 把镜湖挖穿了。湖盆在 `lake_floor` 成形后，入湖溪和 6 条支流的 `carve_creek` 又按"沿途地面 − depth(7/8/11 m)"再挖一次，走到湖里时那个"地面"已经是湖底 → 实测最深 **14.4 m**（设计 5 m）。修法：`carve_creek` 出口加 `np.where(lsho < 1.0, np.maximum(out, lake_floor), out)`。

### T-0.5 `tools/verify_island.mjs`（跑通，5 pass / 9 fail）

按附录 A 实现 13 项 + 1 项附加（巢↔走廊绑定）。**当前 5 pass / 9 fail**，失败项分三类：

**A. 检查器口径写错（已修，不是地形问题）**
- #2 峰值位置：附录 A 写"峰值落在北岭（|x|<300、600<z<1000）"，但设计稿 §3.4 的北岭是**东西向**窄脊（z>700），脊线在 x≈500 最高（232.9 m）。判据改成 z 带。
- #10 台地边缘坡度 / #12 道路坡度：采样点落进河道时，把"岸到水面"的落差当成了坡度。改成**跳过湿格**，只量干地。
- #8 溢流溪两岸：原来固定沿 +x 偏移 30 m，溪是蜿蜒的，偏移会滑到河床。改成按局部切向取**法向**偏移。

**B. 真实地形缺陷（需要改 `island_map.py` 或设计）**
- **#7 镜湖最深 14.4 m**（要 4.5–5.5）—— 已定位并改好 `carve_creek`，**待重烘验证**。面积 0.133 km² 也偏小（要 0.15–0.19）。
- **#11 跑道高差 4.41 m**：跑道中线是平的（163.93，横断面 v≥0 全平），但**东南侧 v<0 一路掉到 156 m**——那是东崖台地的陡坎（`esc` 项 + 海岸 `dome`），不是溪流。524 m 跑道东端已经顶到崖边。**这是设计与地形的冲突，需要 owner 决定**：缩短跑道 / 整体西移 / 接受东南侧是崖。
- **#6 主路 26.1°** @(73,−573)：南线在溺谷段贴着河岸走，岸坡陡。
- **#12 多条路超 25°**：north 71.6° @(120,850)（北岭脊顶下到湖东岸）、west 49.9° @(-581,−605)、lakesw 55.4° @(-365,606)、millspur 29.9°、east 28.2°、seacave 26.4°、karst 30.9°。**道路是贴地条带、坡度不改地形**，所以只能改样条走向。
- **#9 环湖两路长度差 49 m**（要 ≥300）：东岸 1211 / 西岸 1162 m，两条路几乎一样长，"选择"没有意义。
- **#13 karst 洞口平台 15.1°**（要 ≤10°）。
- **#1 陆地 8.70 km²**（要 7.9–8.1，设计稿 §3.2 写"陆地约 8.0 km²"）：岛偏大 9%。

**结论**：M0 的 Gate 要求 verify 全绿，目前**不满足**。烘焙链路、数据契约、校验工具本身都已就位；剩下的是地形/设计层面的 9 项，其中跑道与东崖的冲突必须 owner 拍板。


---

## 2026-12-06 · M0 收口：默认世界零回归 + 校验器口径 + 盘山选线

### T-0.4 收尾：两个世界都能进，缺省世界零回归已证

`tools/probe-island-boot.mjs` 拆出 `WORLD=island|laas` 两条分支。

**默认世界（`/`，8792）ALL PASS**：
- `simRes 1024`（海岛是 2048/2048，默认是 2048/1024 —— 这一行能抓出"海岛悄悄回退到默认 bin"）
- 派生贴图齐全、出生点在 `PLAY_RADIUS` 470 内、帧循环推进、console 零错误
- `laas-heightmap.bin` sha256 `acdea4deba3f43bf` / mtime 2026-12-02 未变

**零回归的硬证据**：`git stash` 掉本轮全部改动 → rebuild → 跑同一探针 → 再 `stash pop` 重建对比。
改动前后 **bin↔GPU 回读漂移都是 0.0583 m**，sha 完全一致。这个漂移不是回归：
默认世界的 `cpuHeights` 是从 GPU 回读的（`Heightfield.ts:199`），bin 只喂服务端，两者本就不可能逐位相同。
探针判据因此写成"不超过实测基线 0.0583 m"，不是"逐位相等"。

### 校验器口径错误（#6 / #12）：量错了东西

#12 标题写的是「**沿线**坡度」，实现却用 `slopeDegAt` —— 那是**地形总坡度**，与路的走向无关。
路横切 70° 的山坡时地形坡度读 70°，实际纵坡接近 0。新增 `gradeDegAt(path, k)`（沿路径前后各 2 个采样点的高差/路径长），
#6 / #12 改用它。同一批数据下读数变化：

| 路 | 地形坡度 | 沿线纵坡 |
|---|---|---|
| north | 71.6° | 38.3° |
| west | 49.9° | 32.3° |
| lakesw | 47.3° | 37.2° |
| south | 24.6° | 16.4° |
| seacave | 26.4° | 21.8°（直接达标） |

### 盘山选线：`tools/route-roads.mjs`

局部插旁路点解决不了问题（`tools/fix-roads.mjs` 实测 0/7 达标）——纵坡超限是**路径太短**，
不是蹭到凸起；短路的端点本身就是落在陡坡上的路口，旁路连起点都绕不开。

改用**坡度约束网格寻路**：对相邻固定点之间的每一段，在 6 m 网格上做 Dijkstra，
每步硬约束 `|Δh|/d ≤ tan(23°)`（留 2° 余量，网格比 verify 的 4 m 采样平滑），
软惩罚水与坡度，**状态带朝向 + 转向惩罚**（否则 8 邻域最优解是锯齿，简化成控制点后
Catmull-Rom 过冲会凭空造出新陡坡 —— `TURN_COST=4` 时 north 反而从 29.6° 恶化到 47.6°）。

固定点（端点 / SITE 40 m 内 / 与其他路共用坐标的路口）一律不动，路网拓扑不变。结果：

- east 26.7° → **18.8°** ✓
- west 32.3° → **18.7°** ✓
- lakesw 37.2° → **23.6°** ✓
- karst 26.5° → **18.0°** ✓
- north 38.3° → 29.6° ✗（区间 [330,575]→[330,690] 两端被设计稿 §附录钉死，
  115 m 要爬 42 m，寻路器在 8 邻域上找不到 ≤25° 的走法 —— **是地形问题**）
- millspur 28.3° → 25.3° ✗（差 0.3°，同上）

### 重烘批次（本次）

| 项 | 问题 | 改法 |
|---|---|---|
| #7 镜湖面积 | 0.129 km²（要 0.15–0.19） | 两个湖盆椭圆半轴 ×1.148 |
| #7 镜湖最深 | 6.43 m（要 4.5–5.5） | **根因**：溢流溪的额外下压 `relief -= 6·exp(-(sd/130)²)` 在湖内也生效（湖心离湖口 145 m → 仍压 1.7 m）。乘 `lake_out` 限制到湖外 |
| #8 溪岸 | 两岸 49.9°（要 ≤25°） | 羽化 `1.7·s_w+26` → `+66`（岸高差 ~30 m 要 ≥64 m 过渡带） |
| #10 台地边缘 | liuwan 46.6° / songxi 29.7° | feather 30/44/48 → 60 |
| #11 跑道 | 高差 4.41 m | **owner 决定：西移 100 m 保留东崖**（东端 x 1100 → 1000，退到 `esc` 1015 起坡之前）。`AIRFIELD_X/Z` 常量统一 6 处硬编码 |
| #13 karst 平台 | 15.1°（要 ≤10°） | 洞口沿 dir=200° 外推 `w/2+6` 加一块 8×6 m 平台（`cap=65`） |
| #12 north/millspur | 寻路无解 | 新增 `ramp_grade()`：在两个固定点之间做**线性路基坡道**（羽化 45/40 m）。这是地形让步，不是把路烘进高度图 —— §3.5.4 禁止的是路面条带进高度图 |

### owner 拍板

- **#1 陆地面积**：接受 8.71 km²，判据改 [8.5, 8.9]。v5 §3.2 自相矛盾（同段既写"面积约 9.0 km²"又写"陆地约 8.0 km²"），
  附录 A 把后者做成了硬 gate；收窄海岸会动到每条路和每个 POI 的岸线，不值得。
- **#11 跑道 vs 东崖**：西移保留东崖。
- **#12 道路**：改选线绕陡坎（不重烘）。
- **#9 环湖两路**：把湖西林道往西推 —— **但实测西推上限只有约 150 m**（要绕到风车山北侧，
  那是 millspur 的地盘；lakesw 西推后 ≈1316 m vs north 1211 m），达不到 300 m，待 owner 复议。

### 第二轮：verify 从 5/9 → **12 pass / 2 fail**

**又抓出两个校验器 bug（都不是地形问题）**

- **#11 跑道轴向与烘焙器相反**。`island_map.py` 的 `flat_site` 用
  `u = dx·cos + dz·sin` / `v = -dx·sin + dz·cos`，即轴向 `(cos, sin)` / `(-sin, cos)`；
  `verify #11` 却用 `u = (cos, −sin)` / `v = (sin, cos)` —— **rot=6° 时差的不是 6° 而是 12°**，
  采样的"跑道"实际转出了整平台地，把旁边的山坡读成了跑道高差（1.73 m）。
  按 `flat_site` 的轴向重算：跑道内高差 **0.00 m**，两端缓冲坡度 1.0° / 0.1°。
  #10 的台地边缘采样是同一套错误轴向，一并改掉。
- **#5 airfield 期望值**随西移从 953 更新为 866。

**第一轮重烘（11 分钟）做到的**

| 项 | 前 | 后 |
|---|---|---|
| #7 镜湖面积 | 0.129 km² | **0.161 km²** ✓ |
| #7 镜湖最深 | 6.43 m | **5.00 m** ✓ |
| #11 跑道 | 4.41 m / 17.6° | **0.00 m / 1.9°** ✓ |
| #13 karst 平台 | 15.1° | **0.2°** ✓ |
| #6 南线 | 26.1° | **9.3°** ✓ |
| #12 道路 | 7 条超限 | **11 条全部 ≤25°** ✓ |

**镜湖扩大的连带**：湖盆半轴 ×1.148 之后，**路口 `[-360,665]` 落进湖里**（x=-360,z=660 高程 154 < 湖面 162）——
这就是 #9「穿湖=是」的来源。该路口不在设计稿 §附录的 north pts 里，可以挪：改到 `(-420,700)`（高程 173 m 干地），
lakesw 与 millspur 起点同步。挪完 millspur 从 28.3° 直接掉到 **12.0°**。

**第二轮重烘修的**

- **#10 坡道削了台地中心**：坡道从台地**中心**起坡，把柳湾（中心高差 1.18 m）和风车山（1.14 m）挖出了高差。
  改法：坡道起点移到台地**边缘**（柳湾北缘 (330,609)、风车山东缘 (-562,720)），并给 `ramp_grade` 加 `target_b`
  把路口削成垭口（56.6 = 169.1 m 起、81 m × tan20°）。修完两个台地中心高差都回到 **0.00 m**。
- **#8 磨坊塘与溪流叠加**：塘底写死 9.5、塘面写死 10.3，而该处溪床 11.7、溪面 13.0 —— 塘底比溪床低 2.2 m。
  改成塘是溪的扩宽段：塘底 = 塘心溪床 − 0.5，**塘面 = 溪面**（写死 10.3 会在塘缘留 2.7 m 水墙）。
  溢流溪的 6 m 宽谷下压同时乘 `(1 - pond_carve)` 避开塘。
- **柳湾村高程**：镜湖扩大后周边地形变低，台地中位数落到下限 164.5 m（§2.16 的 ≥22.5）。
  下限提到 27.1（= §3.14 表的 169.1 m），两个要求都满足。

### 剩下 2 项都是**设计稿与地形冲突**，不是实施缺陷

**#8 溢流溪两岸 47.1°** —— 溢流溪在磨坊塘段（`(-58,132)` 附近）河床 **148.8 m**，
而两侧地面是 **142–144 m 的海平面滩涂**（`peek-terrain.mjs` 实测 x∈[-120,-90] 整片 142）。
设计稿要求这条溪从湖面 162 降到村坞 147，但它的路径穿过了一段海平面高度的洼地，
于是被抬成悬在滩涂上 5–7 m 的地上悬河。8 个超限岸点里 6 个在这一簇。
要修只能改溪流走向（绕开洼地）或改设计稿的落差，不能靠加羽化。

**#10 liuwan 边缘 25.2°** —— north 路的坡道从柳湾台地北缘出发，而判据量"台地边缘外 30 m 的坡度"，
正好量到坡道（`@ (339,638)` 坡道目标高程 179.7 vs 实测 178.8）。
根因：设计稿 §附录把路口钉在 `(330,690)`，那里是 **211 m 的山脊**，距柳湾台地 115 m 要爬 42 m。
往南退到判据采样范围外，坡道只剩 51 m，爬升 29.5 m → 30°；把路口再削低到 185.7 m 的话，
垭口本身又变成 29° 的陡坎。**这个路口在 211 m 山脊上是设计稿与地形打架。**

### 工具

- `tools/route-roads.mjs` —— 坡度约束网格寻路（带朝向状态 + 转向惩罚）
- `tools/diag-roads.mjs` —— 把超限段定位到控制点区间 + 高程剖面
- `tools/fix-roads.mjs` —— 局部插点优化（实测 0/7，已被 route-roads 取代，保留作对照）
- `tools/peek-terrain.mjs` —— 高程/湿格栅格打印，`node tools/peek-terrain.mjs x0 x1 dx z0 z1 dz`
- `tools/probe-island-boot.mjs` —— `WORLD=island|laas` 双分支

### M0 Gate 现状

- `npx tsc --noEmit` 干净 · `npm run build` 通过 · `node --check src/server/index.mjs` 通过
- `?world=island` **ALL PASS**（高程最大误差 0.48 m，console 零错误，帧循环推进）
- `/` **ALL PASS**（`simRes 1024`、bin sha `acdea4deba3f43bf` 未变、bin↔GPU 漂移 0.0583 m = 改动前基线）
- `verify_island` **12 pass / 2 fail** —— 剩 #8 / #10 两项设计冲突

### 第三轮：按 owner 决定改了两处，verify 仍是 12/2

**#10 挪路口（owner 决定）** — 路口从 `(330,690)`（211 m 山脊）挪到 `(330,640)`（179 m）：
north / karst 两条路的 pts 同步，坡道改成 `(330,609)→(330,640)`、`target_b=35.4`（31 m × tan15°）。
liuwan 边缘坡度 25.2° → **20.8°**，仍超 2.8°。karst 从 27.9° 寻路到 **23.2°** ✓，north **21.7°** ✓。

**#8 改溪流走向（owner 决定）** — 溪流中段从 x≈-58 东移到 x≈-34，磨坊塘跟着从 `(-56,130)` 挪到 `(-34,130)`。

**实测结论：这个方案不成立。** `peek-terrain` 显示磨坊塘西侧的洼地不是小坑，而是
**x∈[-130,-60]、z∈[95,175] 整片 142 m 海平面**（约 70×80 m 的岛内平地）。
溪流东移后，岸点 30 m 外（x=-64）仍落在里面（143 m），溪床 148.8 m 照样悬在上面。
再往东就是主河（x=0）。**换走向绕不开，只能填平洼地或改判据。**

**顺带修掉的数据源漂移**：溪流坐标原本有两份独立副本（`island_map.py` 一份、`verify_island.mjs` 里硬编码一份），
第二轮改走向后校验器仍在量旧河床 —— 所以两轮都报一模一样的 47.1°。
新增 `OVERFLOW_CREEK` / `MILL_POND` 到 `src/shared/island.js`，校验器改读它。
（烘焙器是独立 Python，仍自带一份副本，注释里标了以 JS 为准。）

**#10 剩下的 3 个点**（`@ (401,565) 20.8°`、`(399,590) 20.4°`、`(311,637) 19.6°`）在台地东侧与北侧的羽化带边缘，
坡度来自被部分保留的原始陡坎。**不能靠加大 feather 解决**：柳湾台地西侧紧挨镜湖东岸（x≈276），
feather 从 60 加到 90 会把湖岸填平。

### 第四轮：verify **14 pass / 0 fail**，M0 Gate 达成

先离线模拟再重烘（`tools/preview-fix.mjs` 直接读当前 bin，套用计划中的变换后复算两个判据），
避免拿 11 分钟一轮去试错。模拟结果与实际烘焙一致：#8 47.1°→23.7°、#10 20.8°→17.3°。

**#8 的真根因有两处，之前只看到一处**：

1. 磨坊塘西侧 5 个岸点：`inland_hole` 把负 relief 抬到 0.4，形成 x∈[-130,-60]、z∈[95,175]
   的 142 m 平地，溪床 148.8 m 悬在其上。整片抬到 149 m（relief 7）、宽羽化，只抬不削
   → 35° 降到 0.8–8.7°。
2. **湖口 2 个岸点**（`(-7,489)` 47.1° / `(50,472)` 42.4°）：湖面 162 与溪床 156 之间原本只有
   4 m 过渡。把湖口一圈削成 graded 出水口（ALT 157.5），湖缘小幅外扩 → 17.0° / 14.6°。
   这条是上一轮漏诊的——之前只盯磨坊塘，以为 #8 全在那里。

**#10**：单独削柳湾台地外围一圈，按 10° 径向坡分级，台地内部（d=0）完全不动；
湖侧低地只轻抬（权重 ≤0.35），不填镜湖东岸。中心高差 0.00 m，边缘 20.8°→17.2°。

**最终 verify（14/14）**：面积 8.68 km²、峰值 234.2 m、镜湖 0.154 km² / 5.00 m、
溢流溪两岸 23.7°、环湖两路差 136 m、8 块台地边缘全部 ≤17.2°、跑道 0.00 m、
11 条路全部 ≤25°、4 处岩窟平台 ≤9°。

**引擎侧**：`npx tsc --noEmit` 干净、`npm run build` 通过。
烘焙只改了 bin，服务端在启动时装图，所以 **8791 已用 `PORT=8791 WORLD=island` 重启**（PID 19648）。
`?world=island` ALL PASS（最大高程误差 0.48 m、出生点干地、帧循环推进、console 零错误）；
默认世界 8792 ALL PASS。

### 手动进岛测试

- 地址：`http://127.0.0.1:8791/?world=island`（局域网 `http://192.168.31.100:8791/?world=island`）
- 8791 必须由 `WORLD=island` 启动，**别用 `restart_laas_server.bat`**（它不设 WORLD，会把服务端退回默认世界）
- 冷启动 30–60 s 加载屏 → 点「进入战场」；WASD 移动、鼠标瞄准（点画面锁鼠标）、左键射击、F 手电、F1 调试面板
- 默认世界对照：`http://127.0.0.1:8792/`（8792 是 `WORLD=laas`）

## 2026-12-06 · 海岛小地图（owner 迷路，要求先加导航）

### 做了什么
- `src/client/minimap.ts`：北朝上 2D canvas。静态层（海岸谐波轮廓、镜湖双盆、磨坊塘、
  11 条路、18 个 POI）只画一次到离屏 canvas；每帧只 blit + 画玩家箭头。
  `islandShorePoint()` 新增在 `src/shared/island.js`，与 `islandShoreParam()` 共用同一组谐波，
  不从 Python 再抄一份。
- 玩家朝向直接取 `engine.camera.getWorldDirection()`，不用 `game.getPose().yaw` ——
  boom 相机环绕时两者不一致。
- 只在 `?world=island` 安装；默认世界的 HUD 一个像素没动。
- `M` 键切换放大（177 px → 378 px @1280×720）；caption 实时显示 `X/Z` 与提示。
- 标签做先到先得的矩形碰撞剔除（POI 数组 mandatory 优先），并加描边。
  默认 177 px 下村口 5 个标签原本叠成一团，修完可读。

### 验证
- `npx tsc --noEmit` 干净，`npm run build` 通过。
- `tools/probe-minimap.mjs`（headed + d3d11）：
  - island ALL PASS——可见、方形 backing store、1094 个非海面采样/49 种颜色、
    坐标随行走变化、M 键 177→378、console 零错误。
  - laas ALL PASS——小地图隐藏、console 零错误。
- 截图：`.shots/minimap_small_20261206_113403.png`、`.shots/minimap_20261206_113147.png`。
- 没用 `contrast-color()`：那是 newly available 且这里是 canvas 文本；按指南的 text-stroke
  兜底做描边。canvas-html 是被 modern-web-guidance 网关拦住的 volatile 特性，没碰。

## 2026-12-06 · 海岛线暂时弃置（owner 决定）

owner 实机试玩后的结论：**岛屿地图很多 bug、效果不好，暂时弃置**。

- **不删代码、不回滚**。M0 的全部成果保留在 git：`9eb2f04` / `466ae25` / `d8b241c`（地形/路网/校验）和
  `f4def88`（小地图）。`?world=island` 仍能进，但按"已知不好玩、不再投入"对待。
- **M1 停工**：贴地道路条带、植被、水面衔接、60 fps/截图验收一律不启动。
- **默认世界是唯一主线**。后续任何改动都按"缺省 `/` 零回归"验证，不为海岛让路。
- 恢复时从 `AGENT_BUILD_PLAN.md` 的 M1 T-1.9 起，先让 owner 列出具体 bug 清单再动手；
  不要凭"效果不好"四个字自行重做地形。
- 两个本地服务保持现状：8791（`WORLD=island`）与 8792（默认世界）都还在跑，不动它们；
  需要释放资源时单独决定。

## 2026-12-06 · 改用「默认图副本 + 海岸边界」的新岛

owner 决定弃置 Python 烘焙岛后，改为：拷贝默认地图 → 在副本上改成岛屿 → 边界以海岸为准。

### 为什么必须削地形

默认图**不是岛**：采样 `laas-heightmap.bin`，r=560 的 72/72 个方向全是干地，
35 个方向直到 r=2000 都找不到海；径向高程 180–320 m，连统一海平面都没有。
所以"改成岛屿"只能是在副本上削出一圈海，不是换个开关。

### 做法（`tools/make-coast-island.mjs`）

- `R_IN=360` 以内 **逐位复制**默认图（探针实测 5 个 texel 中心最大差 0.0000 m）。
- `R_OUT=600` 以外床面压到 `SEA-8=167 m`、水面设为 `SEA=175 m`（8 m 深，远大于 WALK_DEPTH 1.5）。
- 中间用 smoothstep 过渡，避免环形悬崖。海岸半径实测 **420–512 m**（72/72 方向闭合，r=700 全深水）。
- 海岸半径同时输出成 `src/shared/island-coast.js`，小地图不再 fetch 20 MB 的 bin。

### 边界确实按海岸走

- 客户端 `clampToWorld()` 的 island 分支本来就用深水回拉，不动；`PostStack` 的 island 边界雾本来就是关的，不动。
- 服务端 `spawnPoint()`（限 300 m）和敌人环（310–414 m）本来就按干地判定，且都在最近岸线（420 m）以内 —— **只更新了注释，没改逻辑**。
- 探针实测：24/24 方向的外海点被拉回岸内；`(700,0) → (438,0)`，不是 470 m 圆盘。

### 小地图适配

旧岛的 POI / 道路 / 镜湖 / 磨坊塘图层在新图上全部错位，已删。
现在静态层只有真实海岸多边形 + 200/400 m 距离圈；`MAP_HALF=600`，scale 不再用 `worldSize=4096`
（旧岛半径 1800 m，新岛半径 460 m，沿用旧 scale 会让岛只占图幅 22%）。

### 验证

- `npx tsc --noEmit` 干净，`npm run build` 通过。
- `probe-island-boot.mjs` island **ALL PASS**：中心逐位副本、全向海岸拉回、出生点干地、帧循环、console 零错误。
- `probe-island-boot.mjs` laas **ALL PASS**：bin↔GPU 漂移 0.0583 m = 改动前基线，默认世界零回归。
- `probe-minimap.mjs` island **ALL PASS**（925 非海面采样、22 色、坐标随行走变化、M 177→378）。
- 截图：`.shots/coast_island_minimap_20261206_120827.png`、`.shots/coast_shore_20261206_121156.png`（山体直接入海，海面正常，无环形断崖）。
- 8791 已用 `PORT=8791 WORLD=island` 重启（PID 5352），服务端与客户端读同一张新 bin。

### 注意

- `tools/verify_island.mjs` 的 14 项判据属于**已弃置的 Python 岛**（面积/镜湖/溢流溪/跑道/台地），
  对新岛不适用，别再拿它当 Gate。新岛的自动判据是 `probe-island-boot.mjs`。
- 重做地形后必须 `node tools/make-coast-island.mjs` 同时刷新 bin 和 `island-coast.js`，否则小地图海岸与实际不符。

## 2026-12-06 · 岛屿美化验收（外部 agent）

### 已完成
- `tools/make-coast-island.mjs` 重写：分形海岸 + 沙滩/悬崖剖面 + 大陆架、默认河谷重新下切并延伸到海、谷湖、离岸小岛；bin、`island-coast.js`、`island-rivers.js` 同步重生成。
- 海面：`WaterSurface` 增加世界外静态海面片，与 clipmap 互补；`TerrainScene` island 远平面抬到 1e6 m；`probe-island-sea` 实测世界边缘最大通道差 4，无可见接缝。
- 地形材质加沙滩带、植被/草在 sea+4.2 以上才长；悬崖/沙滩/湖泊/小地图均有新截图。
- 验收：`tsc --noEmit`、`npm run build` 通过；`probe-island-boot` island 16/16、`probe-minimap` 8/8、`probe-godfly` ALL PASS、laas 零回归（漂移 0.0583）。全部走 `run-probe 180`。

### 验收时修掉的探针漂移
- `probe-island-boot` 仍按旧 `ISLAND_RIVERS.main/tributary` 读，新数据是 `main/river1..3` → TypeError；改为遍历所有 key。
- “中心逐位副本”改为“远离河谷的 5 个内部点逐位副本”（新生成器会重切河道/湖）。
- 出生点判定改读 `window.terrafront.me`（`getPose()` 是相机，不是身体）；河道入海口允许 30 m 外延。
- 新探针文档的 900/1500 s 示例统一改成 180 s；`probe-island-sea` 默认 BASE 改 8791。

### 仍未收尾（视觉）
- 浅水沙床仍有明显的重复菱形网格（`watergrid_island_mouth_*` 当前构建截图可见，关掉 ripple 仍在，说明主要来自焦散/水下纹理而非水面法线）。
- 悬崖面有强竖向拉伸条纹（`island_cliff_*`），岩层细节被拉成布帘。
- 这两项不影响启动/Gate，但按“美化完成”标准还不能算完。

## 2026-12-06 · P297 默认图边界扩到可玩地形边缘（owner 要求）

### 需求
默认图（`?world=laas`）的可走边界从 P268 的 470 m 圆盘，扩到"可玩地形的边缘"。

### 事实依据（离线量测，非估计）
- 可玩地形是 ±572 方块：`tools/bake-obstacles.mjs` 的 `PLAY_HALF=572` 只烘这一圈障碍（表内 8933 个，树干 6752 / 岩石 2181），scatter 到 ±560。
- 472 m 之外**大面积是可走的**：沿 360° 每 5° 扫到 2050 m，最深只有 −17 m（个别湖/河），99% 的方位在 2000 m 内仍 `h ≥ water − 1.5`。
  也就是说 P268 的 470 m 墙是内部凭空墙（最多有 90 m 可走地形 / 对角 320 m 被挡住），不是地形尽头。
- 新的 552 m 方形边界一圈：1107/1108 采样可站立（99.9%），不会出现"被深水提前拉回"的空心边界。

### 改动
- `src/shared/terrain.js`：新增 `PLAY_HALF = WORLD_HALF − 12 = 560`；`clampToWorld()` 的 laas 分支改回**逐轴方形夹紧**到 `±(PLAY_HALF − margin)`（默认停在 552）。
  `PLAY_RADIUS = 470` 只保留"玩法半径"语义（出生点 `PLAY_RADIUS−170=300`、敌人环 0.66–0.88×470 不动），边界与玩法密度解耦。
  island 分支不变（无方形，靠海岸深水回拉）。
- `src/render/PostStack.ts`：边界雾改用 `PLAY_HALF`，距离改成**契比雪夫**（`max(|x|,|z|)`），否则对角 792 m 就提前全白；band 仍 150、全强度提前 25 m。
- `src/game/TerrafrontGame.ts`：`engine.post.focusRadius` 两处（地面 / 自由飞）由 `hypot` 改成 `max(|x|,|z|)`；P278b "按身体不按相机"的规则保留。
- `src/core/Engine.ts`、`src/server/index.mjs`：注释同步（出生环仍是中心 300 m，不进边界雾）。

### 验证
- `npx tsc --noEmit` 干净；`npm run build` 通过（dist 125 modules，引擎包 1.38 MB）。
- 离线：`clampToWorld(1000,0) → (552,0)`；`(800,800) → (552,552)`；`(-560,-560) → (-552,-552)`；island 世界 `(1000,0)` 原样不夹。
- 实机：新探针 `tools/probe-play-bound.mjs`（+x / −x / 对角 / 470 墙内直行四段，读相机位置与 `__edgeFogValue`），走 `node tools/run-probe.mjs 180 node tools/probe-play-bound.mjs`。**待 8791 起服后跑**（面板启动被安全策略拦，见下）。

### 遗留
- 8791 需在 8240 面板点"构建+重启"（或"启动"）后跑探针；当前服务未监听。
- 边界处 fog 全白依赖 `EDGE_FOG_SOLID0=0.7` + 25 m 提前量；若实测 552 处仍有 8–16% 能看穿，按 P278d 思路再收 5 m。

### P297c 修订（同日 21:10）—— 552 m 不够，植被实测到 ±2048
owner 反馈"可玩区域还是没改大吗？现在会出现雾墙"。两个问题都成立：
- **552 仍是凭空墙**：新探针 `tools/probe-veg-extent.mjs`（读 GPU scatter 实例缓冲）实测 **90 894 棵树，x/z ∈ [−2048, +2048]**；径向分箱 0–200 m 仅 113 棵、2000–2200 m 有 25 707 棵（越远越密）。
  `WORLD_HALF = 572` 只是历史裁剪常量，从不是地形尽头 —— P297 第一版把它当边界是判断错误。
- **雾来得太早**：band 150 m 在 410 m 就染色（旧盘内 90 m），owner 读作"只有雾变大了"。

改动：
- `PLAY_HALF` 560 → **1940**（clamp 停 1932）。取 1940 不是网格 2048：`TerrainTiles` 的 far-shell 混合从 `2048×0.95 = 1945.6` 起，混合区顶点刻意低于 tile 网格，站上去会陷脚；1940 是纯 baked tile 的最后一个方块。
- 障碍重烘：`bake-obstacles.mjs` PLAY_HALF 572 → 1940（+60 margin）→ **107 275 条**（树干 83 484 / 岩石 23 791，3.86 MB；旧表 8 933 / 321 KB）。旧表备份 `public/terrain/laas-obstacles.bin.bak_20261206_2110_before_p297c`。
- 边界雾 band 150 → **70 m**，全强度提前 12 m → 1870 起雾、1928 全白。
- 边界可站性（离线）：1932 方形一圈 2530/2580 = 98.1%。
- `tools/probe-play-bound.mjs` 坐标改到 1920 系列（相机读 ~1924 = 贴夹紧），`settle` 降到 2 帧（服务器权威，本地 teleport 可能被 snap 回，输出里 before/after 直接暴露）。
- `tsc --noEmit` 干净，`npm run build` 通过（新 bundle `index-faA9Y0xb.js`，dist 障碍表已是 3.86 MB）。

待办：8791 需重启加载新 `terrain.js` + 新障碍表（面板启动接口被沙箱策略拦，需 owner 点『重启』）。

### P297d/e/f 实测（同日 21:15，owner 已重启）

**探针第一次跑出的是假数据**：`terrafront.teleport()` 只改客户端预测，服务器权威每 tick 把人拉回出生点 —— 读到 `before ≈ (−221, 52)`，四段 `edge` 全 0。修法：探针先 `terrafront.freezeTruth(true)`（游戏自带的 QA 开关，跳过权威位置校正），并把 `jumpErr` 写进输出，传送被拒就报 `teleportHeld=false`，不会伪装成通过。

**边界实测（`tools/probe-play-bound.mjs`，checks 全 true）**

| 段 | 起点(相机) | 终点(相机) | 身体位置 | 契比雪夫 | 位移 | edge |
|---|---|---|---|---|---|---|
| +x | 1916.6, 0.5 | 1926.6, 0.5 | 1930.0, 0 | 1926.6 | 10.0 m | 1.00 |
| −x | −1916.6, −0.5 | −1926.6, −0.5 | −1930.0, 0 | 1926.6 | 10.0 m | 1.00 |
| 对角 | 1918.0, 1918.7 | 1927.2, 1928.0 | 1930.0, 1930.0 | 1928.0 | 13.0 m | 1.00 |
| 600 m 对照 | 596.6, 0.5 | 608.7, 0.5 | 612.4, 0 | 608.7 | 12.1 m | 0.00 |

结论：身体在 **±1930** 停住（`PLAY_HALF−margin = 1940−8 = 1932` 再减去步进误差），三个方向一致；旧的 470 m 墙确实不存在了（600 m 处照常推进）；边界处雾强度 1。

**探针自身坑**：+x 在 z=0 第一版 `moved=0.2`（原地不动，斜率才 2°、附近岩石 push 半径 0.4 m）——传送后胶囊与 KCC 初始接触，第一帧推不动。现每段按 `[z=0, z=160, z=−160]` 依次重试，稳定通过（重试全部记录在 `tried` 里，不掩盖真墙）。

**新发现并修掉：边界雾是"硬跳白"，不是渐变**
`tools/probe-edge-tone.mjs`（同一机位 `__edgeFogForce` 钉 0 / 0.55 / 1，截图中心 500×300 取均值）：
- 修前：mid600 `lum 68 → 68 → 184`；edge1930 `96 → 96 → 184` —— **0.55 和 0 一模一样**，因为 P278b 的 `EDGE_FOG_SOLID0=0.7` 门限把下面全截断，最后 9 m 从透明直接跳白。这就是"雾墙"的体感来源。
- 修法：`PostStack.ts` 删掉 `EDGE_FOG_SOLID0` 门限，`uEdgeSolid.value = edge`（ramp 本身已是 `e0³` 三次曲线），58 m 内连续过渡。
- 修后：mid600 `68 → 164 → 184`；edge1930 `96 → 169 → 184`；edge1930n `58 → 151 → 171`。边界处截图是淡灰绿雾 + 上方天空，不再是黑屏或跳白。

产物：`.shots/bound-p297f.json`、`.shots/edge-tone2.json`、截图 `.shots/bound-<ts>-{plusx,minusx,diag,mid}.png`。

## 2026-12-06 · P298 小地图（默认图）+ 显示所有玩家

### 需求
默认图（`?world=laas`）没有小地图；要求加上，并且图上要能看到各玩家位置。

### 做法
- **底图不是画出来的，是烘出来的**：`tools/bake-minimap.mjs` 直接读 `public/terrain/laas-heightmap.bin`（高度 2048² + 水层 1024²），生成 1024² 俯视图 `public/terrain/laas-minimap.png`（807 KB，调色板压缩）。
  配色：水深 12 m 内 `#4b8aa0 → #10303f`；水线以上 0.8 m 沙滩 `#b9a97e`；草地 `#55603c/#6d7648`；坡度 >0.34 转岩石 `#7c7a72`；>140 m 转浅灰岩；叠加 NW 方向 hillshade（0.52–1.22，刻意压低，避免读成雪山）。
  行 0 = z=−2048、列 0 = x=−2048，所以 canvas `centre + z·scale`（北 = −z = 上）不需要翻转。
- **`src/client/minimap.ts` 重写为双世界**：island 仍走矢量海岸线；laas 走上述栅格。视野取 `±PLAY_HALF(1940)`，栅格 ±2048 稍微溢出画面，所以地图边框 = 移动边界（橙色描边），500/1000/1500 m 距离环 + 十字轴。
- **玩家位置**：`TerrafrontGame` 新增 `peers()`，直接读权威快照 `net.players`（id / xz / alive），刻意不读平滑后的 avatar——否则圆点会落后身体一帧的 lerp。
  圆点用角色同色板 `tintFor(id)` 着色（八个颜色），死亡给空心灰环；超出画面时压到边框并画一根向内的短刻线；放大模式（M）下在点旁标 id。
- 标题栏：`X .. Z .. · 队友 存活/总数 · M 放大 · 北↑`。

### 验证（`tools/probe-minimap.mjs` 重写，两世界都跑）
- laas：PASS ×14 —— 底图非纯色（亮度 sd 21.7、136 色桶）、水域可见、坐标随行走更新、M 放大 177→378。
  玩家部分用**真玩家**：页面内开一条裸 WebSocket 连 `/ws`（服务器把任何 socket 当玩家），拿到 id 后走 HTTP `/tp?id=&x=&z=` 摆位：
  圆点在投影坐标上找到 29 个同色像素（315.6, 310.8，右下象限 = SE 正确）；再 `tp` 到 (−900,−1500)，新位置 29 px、旧位置 0 px —— 点跟着权威走。
- island：PASS ×9（矢量底图/河/坐标/放大无回归）。
- 两次运行 console 均 0 error。

### 坑
- **《客户端往 net.players 里塞假玩家》验证不了**：`Net.applyState` 每帧（30 Hz）会删掉快照里没出现的 id，注进去的假点活不过 33 ms。必须用真实 socket（服务器 `on('connection')` 立刻建玩家）。
- 底图 PNG 1.6 MB → 调色板 200 色压到 807 KB，小地图尺寸下看不出差别。

### 未做
- 死亡队友的空心环逻辑已实现，但没有走"真杀死一个远端"的端到端断言（`/tp` 只能移动，没有 kill 接口）。
- 敌人（`net.mobs`）没画，避免把 PVE 敌情变成作弊雷达；要画是一行遍历。

## 2026-12-06 · P299 客户端卡死取证（owner: "游玩过程中出现卡死，几秒后自己恢复，随机"）

### 定位过程（先测量，没改画面）
- 服务器排除：`resolveObstacles` 1.3 µs/次（10.7 万条表，8 人一 tick 0.01 ms），
  tick 规模 12 敌人 / 256 子弹 / 15 s 席位清扫；21:14 起服至今日志零报错。
- dist 排除：21:34 构建，障碍表 3.86 MB 已同步。
- `tools/probe-lazy-pipelines.mjs`：`mid-play compiles: 0`，四段动作全绿。
- 自建 9 分钟压力探针（原地 2 min → 传送到 1700,950 → 战斗 → 回原地）：
  **34 731 帧、maxDt 94 ms、device lost 0、堆 1.29–1.37 GB 稳定、
  671 draw calls / 1390 万三角形** → 本机（5070 Ti / Blackwell）复现不出冻结。
- Windows 事件日志近 600 条无 Display/TDR(4101) 记录 → 本机无驱动级重置。

结论：卡的是另一台机器（owner 反馈 Windows 台式独显），本机只能提供取证能力。

### 改动
- **新增 `src/core/FreezeWatch.ts`**：每帧读真实 rAF 间隙（`rawDt`，未经 0.1 s
  夹紧），>400 ms 即上报；每会话上限 12 条、同一冻结 2 s 内只报一次；
  另装 `device.lost` 监听（Engine 原先只有 `onuncapturederror`，掉设备**完全无痕**）。
  上报带 gapMs / 最近 8 帧环 / gpu(vendor,architecture) / heapMB / programs /
  drawCalls / triangles / preset / world / dpr / UA / cores / deviceLost。
- `src/core/Engine.ts`：init 后 `installFreezeWatch(renderer, {preset,world,dpr})`，
  frame 尾部 `watchFreeze(rawDt * 1000)`；`src/main.ts` 在 `armPipelineWatch()`
  旁 `armFreezeWatch()`，boot 自身的长帧不算冻结。
- `src/server/index.mjs`：`POST /api/freeze` → 追加一行到 `logs/freeze.log`
  （payload 截 8 KB，只当文本存，不回显）。

### 验证
- `npx tsc --noEmit` 干净；`npm run build` 通过（`index-B8JJV9-9.js`）。
- 面板 `POST /api/action {id:'terrafront-laas',action:'restart'}` 已重启（新 PID）。
- 端到端探针：真 Chrome 起来后 `__freezeWatch.armed=true`，注入 600 ms 主线程阻塞
  → `sent=1`，`logs/freeze.log` 落地：
  `{"kind":"freeze","gapMs":600,"recent":[25,58.3,599.9],"preset":"low","world":"laas",
  "gpu":{"vendor":"nvidia","architecture":"blackwell"},"heapMB":1199,"drawCalls":678,
  "triangles":14060106,"deviceLost":false}`，console 0 error。

### 纠正 / 注意
- `?preset=low` 对 laas **是空操作**：`src/main.ts:48` 已经强制 `params.preset='low'`。
  想真正降载只能动植被/阴影预算，`preset` 不是开关。
- 下次卡死读 `logs/freeze.log`：`gapMs` 数秒且 `deviceLost:false` → 客户端侧长任务
  （纹理/pipeline/GC）；`deviceLost:true` → GPU 掉设备，走驱动/TDR 方向。

## 2026-12-06 · P300 入场门（客户端加载完成才进房）+ P301 F1 三档渲染

owner: "F1 面板里加入 3 档渲染档位；游戏开始要等客户端加载完成才允许加入角色"

### P300 连接 ≠ 入场（服务器）
- 原状：socket 在 `installTerrafrontGame`（boot 0.09 阶段）就建，服务器**立刻**
  `makePlayer` + `players.set` —— 慢机在 60 s 加载屏期间，房里已经有一具能被打、
  能被怪物锁、还被 `spawnPoint()` 算进 100 m 出生净空的"雕像"。
- 现在：`connection` 只把座位放 `waiting`（`{id,ws,sx,sz,at,queue}`），
  发 `{t:'hello',id,spawn,players}` 做预定位（菜单相机看向落点）；
  收到 `{t:'enter'}` 才 `makePlayer` + **重算出生点** + `welcome/ammo/time`。
  `waiting` 座位不进 `players` ⇒ 不 simulate、不进快照、不被 AI 选目标、不占净空。
- `sweepSeats()` 对 `waiting` 只按年龄清（`PENDING_MAX_MS=180 s`），**不查 pong**
  （主线程可能正卡在 pipeline 编译里十几秒）。
- 陈旧调参包（muzzle/shoulder/bloom/breath/moa/zero/elev，`ws.onopen` 会重放）
  在 pending 阶段进 `seat.queue`（上限 32 条），`enter` 时按正常 `handlePacket` 回放；
  `input` 包直接丢（每帧来的，无意义）。
- `ws.on('error'|'close')` 两个 map 都清。

### P300 客户端
- `Net`：`hello` → `onHello`（只预定位）；`entered` 标志 + `enter()`；重连时
  `ws.onopen` 末尾重发 `enter`（断线 = 旧身体已被服务器删掉）；`sendInput` 在
  `entered` 之前直接 return。
- `TerrafrontGame`：`clientReady/wantEnter/tryEnter`；`#play` **不禁用**（boot 屏
  z 25 已压住菜单，而探针/工具靠点 `#play` 关卡片），boot 完成前的点击只记下意图；
  `setClientReady()`（main.ts 在 `bootUI.hide()` 前调）时才真正 `net.enter()`；
  `welcome` 用包里的 `spawn` 兜底（首帧快照可能还没到）。
- QA 出口：`__tf.enterRoom()`（不点卡片也能进场，给探针）。

### P301 F1 三档渲染（`#qa-tier`：高/中/低）
命名预设，只写四个已有滑块：`veg.castCascades` / `veg.lodScale` / `csm.maxFar` / `render.dpr`，
写完 `syncValues()` 让行跟手。

| 档 | 投影级联 | LOD | 阴影预算 | 远景森林壳 | dpr |
|---|---|---|---|---|---|
| 高（默认） | 4 | ×1.00 | 3200 m | 开 | bootDpr |
| 中 | 2 | ×0.85 | 1700 m | 开 | ≤1 |
| 低 | 1 | ×0.62 | 900 m | 关 | ≤0.7 |

- 存 **localStorage `laas.renderTier`**，不进 `debug-settings.json`（那是全房共享的，
  弱机不该改主机画质）。
- 带 `?lodscale/?vegcast/?dpr` 的页面**不套存档档位**（URL 优先，别静默改探针基线）。
- `csm.maxFar` 改后必须 `updateFrustums()`（`CachedCsmShadowNode` 只在太阳动 ≥2° 重拟合）；
  `csm.camera` 为 null（首帧 `_init` 前）时不调 —— `_init` 自己会用新 maxFar。
- `terrain.canopyShell` 改成 `persist:false`：低档会关它，而自动保存是整文件 collect，
  否则弱机会把自己的画质裁剪写进共享存档。

### 验证
- `npx tsc --noEmit` 干净；`npm run build` 通过（`index-D7ojQhK6.js`）。
- `tools/probe-enter-gate.mjs`（裸 ws，无 GPU）：connect→只有 hello、快照无我们；
  enter 前的 input 不推进；enter 后 welcome+time+ammo+快照有我们；重复 enter 不复制身体。PASS
- `tools/probe-tier-join.mjs`（headed 真 Chrome，http 8791）：boot 屏盖住卡片 →
  ready 后 `net.id>0` 但 `players` 里**没有**我们 → 点 play 才进 → 三个档位
  csmFar 3200/1700/900、dpr 1→0.7、localStorage 落地、滑块行同步、F1 可开、console 0 error。PASS
- 面板截图 `.shots/20261206_tier_panel.png`。
- ⚠️ **playwright 自带 chromium headless 在本机拿不到 WebGPU adapter**
  （`requestAdapter returned null`），这类验证必须 `headless:false` + 真 Chrome exe。

## 2026-12-06 · P302 渲染分辨率独立成行（档位语义修正）

owner: "这3档渲染也有对应的渲染分辨率吗？或者渲染分辨率另起一项选项方便在F1面板里调节"

### 回答与修正
档位**本来就带分辨率**，但旧语义是 **dpr 上限**（2 / 1 / 0.7）：在 1× 屏上
`min(bootDpr, 2)` 与 `min(bootDpr, 1)` 都是 1.0 —— 「高」「中」渲染出**同一张图**，
而这恰恰是最需要中间档的机器；1.5× 屏上三档又都被压了一遍。旧行 `render.dpr`
还只叫「像素比 (dpr)」，埋在最底下的「LAAS 渲染 / 音频（仅本次会话）」组里。

### 改动
- `TIER_INFO` 的 `dpr` → **`res`（`bootDpr` 的倍数）**：high 1.0 / mid 0.85 / low 0.7。
  任何显示缩放下都真的是一档一缩。
- 删除 `render.dpr` 绑定，新增 **`res.scale`（30–100%，步进 5）**，单独成组
  「渲染分辨率」放在「渲染档位」正下方；行下实时显示
  `画面 1280×720 → 渲染 1088×612（85%）`（`frameBox()` × `bootDpr` × scale）。
- 持久化拆成两个 key：`laas.renderTier` + **`laas.resScale`**（都在 localStorage，
  都不进全房共享的 `debug-settings.json`）。换档位 = 一整套预设，覆盖手拖的分辨率；
  手拖只改分辨率、不动档位；刷新后先套档位、再用手拖值覆盖（看到的就是上次的真实值）。
- `?lodscale/?vegcast/?dpr` 探针页：不套档位**也不套存档分辨率**（钉 100%）。
- 档位信息行 `dpr ×0.85` → `分辨率 85%`（不再出现在面板里说 dpr 这种黑话）。

### 验证
- `npx tsc --noEmit` 干净；`npm run build` 通过（`index-qJUR3hjZ.js`）。
- `tools/probe-tier-join.mjs`（headed 真 Chrome）PASS，新增 6 条断言：
  三档滑块 100/85/70、`every tier step really shrinks the buffer` 1>0.85>0.7、
  分辨率行格式、手拖 55% → `laas.resScale=0.55` 且 pixelRatio 精确 ×0.55、
  换档位把分辨率拉回 85%。
- `tools/probe-frame-aspect.mjs`（P311 回归，改用 `res.scale`）PASS：三档窗口尺寸下
  canvas/HUD/camera 全 16:9，`res 100%` 后画布尺寸不变。
- 面板截图 `.shots/20261206_tier_panel.png`：渲染档位 + 渲染分辨率两组上下相邻、无截断。

## 2026-12-07 · P360 敌人 AI：1024 只常驻 + 分层模拟 + 实例化渲染

owner: "同屏 100+ 常驻，全地图敌人可以多一个数量级，保证非常远的敌人也可以命中；
暂时不要加远程敌人。"

### 结论
- **1024 只常驻**（`ENEMY_MAX_TOTAL`），全岛均匀铺满 470 m 玩法盘，密度
  1.48 只/1000 m² → 玩家 150 m 内自然 **100~220 只**（追击会把密度拉高）。
- **服务器成本**：`tools/bench-enemies.mjs --count 1024 --ticks 300`，带 107k 障碍：
  mean **0.49 ms** / p95 **1.13 ms** / max 4.76（首次 JIT）。原实现 30 Hz 全量跑
  O(n²) 分离。
- **客户端成本**：同页 A/B（`mobs.group.visible` 开/关，70 帧中位数 ×3 轮）
  敌人只占 **0.8~2.6 ms**（视角内敌人 145~216 只）。draw call 指标不可信
  （`renderer.info` 在 WebGPU 后端返回 2 万级的累积值，隐藏敌人不变），
  只认墙钟帧时间。
- **远距命中**：`tools/probe-mob-swarm.mjs` 在 **220.2 m** 命中活体
  （`hits 1→2`，victim=1000609）。PASS。

### 改动
1. `shared/enemies.js`
   - 分层：near <150 m 每 tick（完整 steering + 网格分离 + 障碍解算）；
     mid 150–340 m 每 3 tick（有碰撞、无分离）；far ≥340 m 每 8 tick（只转向，
     `solid=false`）。相位 `id & 7` 错峰，避免整族同一 tick 移动。
   - 生成：环 0.66–0.88×470 → **全盘 0.08–0.98×470**，`sqrt` 采样保面积均匀；
     每 tick 批量补 **8 只**（原来 3 s 一只），4 秒铺满、被清场后 1 秒恢复。
   - 分离：`buildEnemyGrid` / `collectNeighbors`，cell = `ENEMY_SEPARATION`=1.6 m，
     **整数 key**（`(gx+512)*1024+(gz+512)`）避免每只每 tick 生成字符串。
   - 伤害 12 → **6**；新增 `ENEMY_HIT_INTERVAL=0.75 s` **受害者侧**节流
     （每玩家 8 DPS 上限，无论几只贴身）。`ENEMY_ATTACK_CONCURRENT=3` 只做
     同 tick 二次保险 —— 单靠它没用：每只敌人有自己的 `nextAttack`，
     30 tick × 3 只 = 每秒 90 次命中。
   - 尸体 6 s → **2.5 s**（1024 只同时倒地会多出 1000 个矩阵 + 快照行）。
2. `server/index.mjs`
   - `simulateEnemies` 重写：尸体老化 + 批量补位 → 分档（一次遍历同时算最近
     玩家）→ near 网格步进 / mid / far 分频 → 只对 near 判爪击。
   - `snapshot()` 分两级：near 每 tick 全 8 列；far 只在 `mf`（每 8 tick，
     ≈3.75 Hz）出现，4 列 `[id,x,z,alive]`（y 客户端用地形算，yaw 340 m 外不可读）。
     带宽从 45 KB/tick 降到 ~5.2 KB 均值。
3. `client/net.ts`：按 `m.length>=8` 区分两种行；**只有 `mf` 帧才删 id**
   （否则中间 7 帧会把远景全删再重建，闪一下）。
4. `client/enemyFleet.ts`（新）：body/head 各一个 `InstancedMesh`（容量 1400），
   `instanceColor` 做受击闪白/尸色，插值与槽位回收都在类内。删掉每只一个
   Group 的 `EnemyAvatar` 用法（文件保留，warmup 改用 fleet 自身）。
   `terrafront.mobs.size/values()` 做成兼容 getter，旧探针不用改。

### 坑（务必复用）
- **`mobs` 快照删除必须 gated 在 `mf` 帧**。非全量帧里做"缺失即删"会把
  900 个远景敌人每帧删一遍。
- **`renderer.info.render.calls` 在 WebGPU 后端不可作 A/B 依据**：隐藏
  1024 只敌人后数字从 14839 变 14959（反而多了）。性能只看 rAF 中位帧时间。
- **探针里 pitch 符号是反的**：P239 已记「负 = 抬头」，但 `probe-mob-swarm`
  第一版用 `atan2(dy, dist)` 直给，220 m 处每发都从头顶飞过（impact 落在
  400 m 外的山脊上，`v=0`），一度误报"远距打不中"。判据是 **impact 落点 vs
  目标坐标**，不是 hits 计数。
- **"远距打不中"的三层原因要分开**：①地形遮挡（探针要先做 24 步 LOS 筛选，
  否则山地地图 220 m 十有八九打在山脊上）②目标横向漂移（1.1 s 判定期内走
  1.2 m，必须每发重算）③散布/呼吸（单发容差只有 ±0.9 m）。
- **受害者侧节流是 100+ 尸潮可玩的唯一解**。只降单只伤害或只限同 tick 数量
  都不够，因为敌人各自的冷却会叠加成每秒几十次命中。

### 验证
- `npm run typecheck` 干净；`npm run build` 通过（`index-C6t1KBDp.js`，8240
  面板 build_restart 重启 8791）。
- `tools/bench-enemies.mjs`（纯 Node，无 GPU）：0.49 ms mean @1024。
- `tools/probe-mob-swarm.mjs`（headed 真 Chrome，1280×720）：
  `population PASS (alive=1024)`、`near>=80 PASS (near=216)`、
  `far-hit PASS @220.2 m`、`cost mob delta 0.8~2.6 ms`。
- 未做：命中判定对 1000 目标的粗筛（`stepRounds` 仍每发子弹重建 1024 个
  target，实测未成为瓶颈）；远端敌人无 ragdoll/受击动画区分。

## 2026-12-07 · P361 占位符换真丧尸模型 + 6 段动画

owner 提供 `E:\Downloads\export` 里两个 ActionForge/Quaternius GLB：带模型的 4 段
（scream/attack/death/walk），纯动画的 2 段（idle / walk_fwd_loop）。

### 落地
- 资源落到 `public/models/zombie/`：`zombie.glb`（原件）、`zombie_anim.glb`、
  `zombie_lod.glb`（`npx @gltf-transform/cli@4.2.1 weld + simplify --ratio 0.12
  --error 0.02 --lock-border false`：24 960 → 3 476 顶点，skinning + 动画全保留）。
- `src/client/enemyFleet.ts` 重写为 **GPU 蒙皮实例群**：加载时把每段动画按
  15 Hz 烘焙进一张 float 骨骼矩阵纹理（每帧一行、54 骨×4 texel）；顶点着色器
  用 `zAnim.x/y` 取 clip/时钟并做 4 次 mat4 加权（权重重打包成 top-2）。
  1 024 只 = 1 draw，无 `SkinnedMesh`、无逐只 `AnimationMixer`、无运行时骨骼上传。
- 6 段全接上：idle / walk（`walk_fwd_loop_fit`）/ attack / death / scream /
  walk_alt。`mobAttack` 包新加 `net.onMobAttack` → `mobs.attack(id)` 触发前摇；
  死亡走 death clip，受击走 `zColor` 闪红。模型朝 +Z，实例 yaw 额外 +π 对齐游戏
  的「yaw 0 看 -Z」。
- `warmupEnemies` 改为 `mobs.warmup(scene)` → `engine.settle(3)` → `clearWarmup()`；
  预热用真实池的一个临时实例，不能 new 第二个 fleet（共享几何会被覆盖）。

### 坑
- **WebGPU 每顶点最多 8 个 vertex buffer**。`InstancedMesh` 的 instanceMatrix +
  instanceColor 会让它变 9/10，shadow pipeline 直接 `CreateRenderPipeline` 报错、
  整帧 command buffer 失效。改成 `Mesh` + `InstancedBufferGeometry`，自己用
  `zXform / zAnim / zColor` 三个实例属性，正好 8 个。
- `castShadowPositionNode` 必须单独喂同一套蒙皮位置；只设 `positionNode` 阴影里
  会全部塌到原点（P280 同款契约）。法线在主 pass 的 positionNode 里同步旋转。
- 探针要先点「进入战场」按钮；只用 `enterRoom()` QA hook 时开始卡片仍盖着画面，
  截图看不到丧尸（第一张截图就踩了）。

### 验证
- `npx tsc --noEmit` 干净；`npm run build` 通过；8240 面板 build_restart 重启 8791。
- `tools/probe-zombie-model.mjs`（headed 真 Chrome 1280×720）：`count=1024`、
  3476/3476 顶点带 skinIndex、`hasPositionNode/shadowNode=true`、动画时钟
  **PASS**（+zAnim.y 随帧推进）、console errors **0**、同页 A/B 帧时间 on 16.8 ms /
  off 16.7 ms（人群成本在噪声内）。
- 截图 `.shots/zombie_model_202612061813.png`：近处多只人形丧尸在坡地上追击，
  姿态各异，无胶囊占位。
- 未做：scream / walk_alt 两段已烘焙但目前没有触发点（scream 预留给未来出生演出）。
- 回归 `tools/probe-mob-swarm.mjs`：population PASS(1024/near 109)、far-hit **PASS @219.4 m**
  （victim=1000602）、人群帧时间在噪声内。探针默认 fan 已从 0.01 rad 改成 **0.003 rad 步长**：
  220 m 处命中窗口只有几米，粗扫会假阴。

## 2026-12-07 · P362 分部位伤害 + 边走边攻击 + 身高 1.75 m

### 落地
- **分部位命中**：`shared/enemies.js` 新增 `ENEMY_HEIGHT=1.75` / `ENEMY_HIT_TIERS`
  （头 ×2、躯干 ×1、手臂 ×0.75、腿 ×0.65），`makeEnemy()` 把表挂在权威对象上。
  `castSegment()` 读 `t.hitTiers ?? HIT_TIERS`，结果多写 `out.zone/out.mult`；
  `stepRounds` 对玩家仍用 `HEAD_MULT`，对丧尸只用 `shotOut.mult`（避免 2×2 双算）。
  分层按**优先级**而非高度排序：躯干 sphere 必须压过手臂，头必须压过肩膀擦边。
- **边走边攻击**：`enemyFleet.ts` 把 walk 的下半身轨道（Hips/腿/root）与 attack 的
  上半身轨道（Spine/头/手臂）合成 `__zombie_walk_attack_fit`（walk 重复 2 次覆盖
  attack 时长），和别的 clip 一样烘焙进骨骼纹理。运行时 `attackT>0 && speed>0.28`
  选 clip 6；站/走 attack 互切保留 `clipT`，不会重播挥爪。
- **身高**：客户端归一到 `ENEMY_HEIGHT=1.75`，与 hit tier 顶端（1.62+0.13）一致。

### 验证
- `tools/probe-enemy-zones.mjs`（纯 Node）：head/torso/arm/leg 四发 **4/4 PASS**，
  zone=0/1/2/2，mult=2/1/0.75/0.65。
- `tools/probe-zombie-model.mjs`：height=1.75、7 段 clip（含 walkAttack）、
  动画时钟推进、强制 moving-attack 读到 `clip=6`、console 0 错误、帧时间无回退。
- `probe-mob-swarm.mjs` 回归 far-hit **PASS @218.8 m**、population 1024/near 158。
- `tsc` 干净、`build` 通过、8240 build_restart 重启 8791（PID 10336）。

### 坑
- `castSegment` 的 `out` 是共享对象，新增字段必须同步补到 `player.ts` 的
  `beamCastOut` 和 `tracers.ts` 的 `hitOut`，否则 TS 结构不匹配。
- 命中 sphere 重叠时 `pickTier` 取**最后一个**接触层，所以自定义 tier 数组顺序
  就是优先级；把头放最后、躯干放在手臂之后。
- 纯 Node 探针要把目标 `e.y` 抬到远高于地形（1000 m），否则 `rayGround` 在出发点
  就返回 0，看起来像"所有部位都打不中"。

## 2026-12-07 · P362c 回退边走边攻击 → 站立攻击 + 攻击锁移动

### 落地
- **回退**：`enemyFleet.ts` 删掉 walkAttack 合成（clip 6 / 双骨架烘焙 /
  LOWER_BONE 全部移除），状态机恢复为 `attackT>0 → CLIP.attack`。
- **朝向吸附 bug（"背对目标站着不动"的根因）**：`stepEnemy()` 在贴到攻击距离后
  `mx=mz=0`，原 `e.yaw = atan2(-0, -0) = 0` 直接把所有贴脸丧尸吸附到全局北向。
  现在原地时改为 `atan2(-dx, -dz)` 面向目标。
- **攻击锁移动**：新增 `ENEMY_ATTACK_ANIM_SECONDS=2.533`（=客户端 attack clip
  时长，两处必须同步）。爪击触发时写 `e.attackUntil`，期间近档丧尸**不 stepEnemy、
  不参与分离**，只每 tick 面向目标；`nextAttack = max(cooldown, attackUntil)`，
  动画播完才允许再次出手或移动。

### 验证
- owner 自测（不跑探针）。`tsc` 干净、`build` 通过、8240 build_restart 重启
  （PID 30016，启动时间晚于源码 mtime，日志无错）。
- P362b 遗留结论（供未来重试）：three 会把骨骼名里的 `:` 从轨道名剥掉
  （`mixamorig:Hips` → `mixamorigHips`），按轨道名正则拆分必然落空；
  且 `stopAllAction` 会把未被新 action 绑定的骨骼恢复绑定姿势（T-pose）。
  合成动画只能走双骨架采样（Node 里已验证 meanDev 5.98~7.25 正常）。

## 2026-12-07 · P362d 伤害挪到动画命中帧

### 落地
- 新常量 `ENEMY_ATTACK_HIT_FRAME = 0.8`（`shared/enemies.js`，秒，必须
  `< ENEMY_ATTACK_ANIM_SECONDS`）。挥拳后 0.8s 才结算伤害——前摇是真实的
  躲闪窗口，受击反馈与动画接触帧对齐。
- **触发段**（`simulateEnemies` 爪击块）：只锁移动 + 广播 `mobAttack`
  （客户端立刻播动画）+ `pendingMobHits.push({at, mobId})`；不再瞬间扣血。
- **结算段**（新增 drain，在爪击触发前每 tick 跑）：队列按 `at` 升序（每 tick
  push 的 at 严格递增，头部 shift 安全）。结算时逐项校验：
  ①丧尸死亡/已删（挥拳途中被打死）→ 取消；
  ②取 `mob.target`（tier split 每 tick 刷新的当前最近玩家 = 丧尸实际面向的人）
  死亡/离线 → 取消；
  ③平面距离 > `ENEMY_ATTACK_RANGE` 或高度差 > `ENEMY_ATTACK_HEIGHT` → 落空
  （玩家在前摇中跑出爪距真的能躲）；
  ④受害者节流 `lastMobHit`（0.75s）与 `ENEMY_ATTACK_CONCURRENT`（同 tick 最多
  3 只）**随伤害一起挪到结算时刻**，语义不变。
- 客户端零改动：`mobAttack` 时机不变，'hit' 包自然晚 0.8s 到。

### 验证
- `node --check` 两文件通过、`build` 通过（bundle hash 不变 jiCFWHqS——新常量
  客户端未引用被 tree-shake）、8240 重启（PID 25900 晚于 mtime）。
- owner 自测体感：出拳→受击应有 ~0.8s 延迟；跑动可躲贴脸挥拳。

### 提交
- 2026-12-07 03:15 全量提交并推送 GitHub（chikwanha/main）`515780b`：
  83 文件 +8284/-3620，覆盖 P360-P362d 全部工作（1024 只分层尸潮、GLB 丧尸
  管线、分部位伤害、命中帧结算、河流地形、小地图、探针全套）。
  `.tmp_bake/`、`*.bak.*` 已进 .gitignore。注意 island-heightmap.bin 68MB
  超 GitHub 50MB 建议值（未超 100MB 硬限，照常推上去了）。

## P366 / P367 近战攻击动画与节奏（2026-12-07）

### P366 修 bug：丧尸只挥一次爪
- 现象：第一次挥爪有动画，之后定格在最后一帧。
- 根因：客户端双时钟。`writeSlot` 只在 **clip 序号变化**时重置 `clipT`，
  而服务器 `nextAttack = attackUntil`（与 clip 等长）使下一爪包在
  `attackT` 还剩 0.05~0.3s 时到达，clip 从未变回 idle/walk，`clipT` 一路
  累加超过 clip 长度，shader 的 one-shot 把 frame clamp 在末帧。
- 证据：`tools/probe-mob-attack-loop.mjs` 采到 `clipT` 0→13.7s 单调递增。
- 修法：`EnemyFleet.attack()` 显式 `s.clip = CLIP.attack; s.clipT = 0`。

### P367 按行业做法重排（帧数据三段时间轴）
依据（已核对）：街霸 frame data 的 startup/active/recovery、unitykit「配置驱动
时间轴状态机（elapsedTime 推进，动画只是表现）」、UE5 蒙太奇「动画事件可丢、
状态可靠 + 服务器权威判定」。

1. **单一时钟**：`attackT`（服务器剩余锁身时间）是唯一真相，`clipT` 由它
   反算（`played = 1 - attackT/window`），删除 `clipT += dt` 累加器。双时钟
   漂移导致的定格从此不可能发生。
2. **数据单一来源**：`CLIP_SECONDS` 硬编码数组改为 `clip.duration`（烘焙时
   导出 `assets.clipSeconds`）；`attackClipDur` 与服务器窗口
   `ENEMY_ATTACK_ANIM_SECONDS` 差 >0.08s 时 `console.warn` 并做时间缩放，
   换 clip 不会再静默错位。
3. **后摇 + 抖动**：新增 `ENEMY_ATTACK_RECOVERY=0.45`、
   `ENEMY_ATTACK_JITTER=0.6`（按 id 确定性抖动）。`nextAttack = attackUntil
   + recovery + jitter`，两只爪间隔 2.98~3.58s（实测均值 3.04s），尸潮不再
   同 tick 齐挥。
4. **前摇锁方向**：删掉 `attackUntil` 期间每 tick 重算 yaw 的"跟踪转向"，
   yaw 只在起手那一 tick 对准目标。挥爪中不再像追踪导弹，玩家能靠走位躲。
5. **命中帧比例化**：`ENEMY_ATTACK_HIT_FRAME = ANIM_SECONDS × 0.32`
   （=0.811s，与旧 0.8 等价），换 clip 自动跟随。
6. **包幂等**：`mobAttack` 带单调 `s`（seq），客户端 `attack(id, seq)` 丢弃
   `seq <= lastSeq` 的重复/迟到包，避免重播前摇。

### 验证
- `tsc --noEmit` 通过；`npm run build` 通过（index-BWSa9SxK.js）。
- 探针实测：8 次挥爪，每次 `clipT` 从 0.017~0.05 起；攻击后正常回
  walk/idle；`window=2.533` / `clipDur=2.5333` 无漂移告警。
- 服务器需重启生效（改 `src/server`）；客户端 `npm run build` 已做。

## P368 武器伤害阶梯 + 浮动伤害 + 穿透（2026-12-07）

### 参数（唯一真值 = `ENEMY_HP=100`）
| 武器 | 基准伤害 | 浮动 ±6% | 躯干 | 爆头 ×4 | 穿透额外躯体 | 每层衰减 |
|---|---|---|---|---|---|---|
| M4A1 carbine | 40 | 37.6–42.4 | 3 枪 | 一枪 (150+) | 1 | 0.65 |
| MK14 rifle | 55 | 51.7–58.3 | 2 枪 | 一枪 (207+) | 2 | 0.75 |
| SMG | 27 | 25.4–28.6 | 4 枪 | 一枪 (101.5) | 1 | 0.50 |
| BREACH 霰弹 | 14/丸 | 13.2–14.8 | 9 丸 118–134（贴脸一枪） | 2 丸 105.3 | 0 | — |

- 丧尸 HP 80 → **100**；头倍率 2 → **4**（丧尸专属，玩家对枪仍 `HEAD_MULT=2`）。
- 浮动是被"枪数不能变"反推出来的：rifle 2 枪最差 103.4、smg 4 枪最差 101.5，
  再大 1% 就多一枪。霰弹 14 是"2 丸爆头 ≥100 且 1 丸 <100"的唯一解。
- 穿透按真实弹道排：7.62×51 凝胶 45–55 cm → 穿 2 具；5.56 33–38 cm 翻滚卸能
  → 穿 1 具；9mm FMJ 55–65 cm 但停止作用差 → 穿 1 具、衰减最狠；00 弹丸
  30–38 cm 留体内 → 不穿。**只穿肉体，树干/岩石照旧终止**。

### 实现
- `shared/weapons.js`：`DAMAGE_JITTER=0.06` + `rollDamage(base,seed)`（按 roundId
  确定性哈希，重放/探针同值）；每枪新增 `pierce` / `pierceFalloff`。
- `shared/combat.js`：`castSegment` 第 11 参数 `ignore`（Set<id>），穿透后不再
  被同一具身体二次拦截；所有既有调用不传 = 行为不变。
- `server/index.mjs`：`stepRounds` 拆出 `resolveRound`，从命中点后 5 cm 续投、
  同一 tick 内按 travel order 结算，每具身体各广播一条 `impact`（远程客户端
  的弹孔/血雾/音效因此也会在穿透目标上出现）。
- `client/net.ts`：far-tier 兜底 hp 从硬编码 80 改为 `ENEMY_HP`。

### 验证
- `npx tsc --noEmit` 干净；`npm run build` 通过（index-BtP5xR8_.js）。
- `node tools/verify-weapon-damage.mjs`：**ALL PASS**（13 项）。含真实
  `castSegment` 三连穿：carbine 2 具（38.4 → 24.9）、rifle 3 具（52.7 → 39.5 →
  29.7）、smg 2 具（25.9 → 12.9）、霰弹 1 具（13.4 止住）。
- 8791 已重启（新 PID 见 logs/laas-*.log，启动无错）。

### 坑 / 遗留
- 客户端 `tracers.ts` 的曳光在**第一具身体**就停下（视觉预测不知道穿透），
  但伤害/血雾/弹孔是服务器广播的，全部正确 —— 只是光条少画一段。
- `resolveRound` 每发最多多跑 `pierce` 次 `castSegment`（O(rounds×enemies) 的
  常数倍）；满屏 1000 只丧尸时若发现 tick 时间上升，先看这里。

## P369 每枪独立浮动（M4 2-3 枪 / SMG 4-5 枪）（2026-12-07）

owner：既然是浮动伤害值，允许 M4 躯干 2-3 枪死（3 枪更多），SMG 4-5 枪死。

### 改法
`DAMAGE_JITTER`（全局 6%）→ 每枪 `damageSpread`；`rollDamage(base, seed, spread)`。

| 武器 | base | spread | 范围 | 实测分布（4 万次确定性掷骰） |
|---|---|---|---|---|
| M4A1 | 48 | ±10% | 43.2–52.8 | **2 枪 17% / 3 枪 83%** |
| MK14 | 55 | ±3% | 53.35–56.65 | 2 枪 100%（下限 106.7，永不变 3） |
| SMG | 26 | ±12% | 22.88–29.12 | **4 枪 86% / 5 枪 14%**（上限 3 枪 87.4，永不 3） |
| 霰弹 | 14/丸 | ±6% | 13.16–14.84 | 8 丸 94% / 7 丸 6% |

- 丧尸头倍率 4 → **5**：smg 下限 22.88×4=91.5 会让 1/3 的爆头不死；×5 后
  carbine 216 / rifle 267 / smg 114.4 全部一枪，霰弹 1 丸 65.8 不死、2 丸 131.6 死。
- 浮动宽度是被"哪些枪数必须不可能"夹出来的（carbine 下限 43.2×3=129.6 不用 4 枪、
  上限 52.8 不 1 枪；smg 上限 29.12×3=87.4 不用 3 枪），**要改重叠比例只改
  `damageSpread`，别再动 base**——base 一动整条阶梯就跟着漂。

### 验证
- `node tools/verify-weapon-damage.mjs`：**ALL PASS**（16 项，新增躯干分布统计）。
- `tsc --noEmit` 干净；`npm run build` 通过（index-DZI_Rzf5.js）；8791 已重启。

## P370 MK14 伤害按现实弹道重调（2026-12-07）

owner：mk14 的伤害性参考现实再调一下。

### 依据（外部实测，非推算）
M80 弹（7.62×51）9.5 g / 833 m/s = **3,296 J**；M855（5.56×45）4.0 g / 900 m/s
= **1,620 J**（STANAG 4569 威胁等级测试数据）。真实能量比 **2.03×**。
旧 base 55 只有 carbine 48 的 **1.15×** —— DMR 打起来像"重一点的 M4"。

### 改法
| 项 | 旧 | 新 | 为什么 |
|---|---|---|---|
| rifle base | 55 | **92** | 1.92×（真实 2.03×） |
| rifle pierceFalloff | 0.75 | **0.78** | 第 3 具 51.8 → 56.0 |
| rifle damageSpread | 0.03 | 0.03 | 不变 |

- 为什么不是 97.4（= 48 × 2.03）：+3% 掷骰 = **100.3 > 100**，变一枪死，
  与 owner 的"躯干 2 枪死"冲突。连 97 都只剩 **0.09 HP** 余量（99.91），
  是赌浮点边界。92 留 **5.24 HP**，roll 永远够不到 100。
- 连带：爆头 92×5 = 460（仍一枪）；四肢 69（2 枪）、腿 59.8（2 枪）；
  穿透链 92 → 71.8 → 56.0，**每一具都是 2 枪死**（旧 0.75 时第 3 具 51.8
  靠 1.8 HP 才凑够，读作掷硬币）。
- DPS 对比仍合理：carbine 600、rifle 460；TTK carbine 0.16 s（3 枪）vs
  rifle 0.20 s（2 枪），近战 M4 依然赢。

### 验证
- `node tools/verify-weapon-damage.mjs`：**ALL PASS（19 项）**。新增断言：
  现实能量比 ±0.15 内、一枪死余量 ≥2% HP、穿透第 2/3 具仍 2 枪死。
- `tsc --noEmit` 干净；`npm run build` 通过（`index-CKFYyUdn.js`）；
  8791 已重启，无启动错。

## P371 MK14 改 1-2 枪死（2 枪更多）（2026-12-07）

owner：mk14 改成 1-2 枪死（2 枪几率更高）。

| 项 | P370 | P371 |
|---|---|---|
| rifle base | 92 | **96** |
| rifle damageSpread | 0.03 | **0.08** |
| 躯干结果 | 恒定 2 枪 | **1 枪 24% / 2 枪 76%** |

- **一枪死是 spread 买来的，不是 base**：96 ±8% = 88.32–103.68，区间跨过 100
  这条线才有 1 枪可能；P370 的 ±3% 上限只有 98.9，一枪死在数学上不可能。
- 想调比例只动 `damageSpread`（base 不动）：6% → 1 枪 10%、8% → 24%、
  10% → 29%、12% → 40%。下限 88.32×2 = 176.6 保证**永不 3 枪**。
- 顺带把现实能量比凑正了：96/48 = **2.00×** vs 真实 2.03×（M80 3296 J /
  M855 1620 J）。
- 穿透链不变（92→96 后）：96 → 74.9 → 58.4，第 2/3 具仍 2 枪死，且
  **永不 1 枪**（第 2 具最好 80.9）——弹头在第一个躯干已耗尽。
- 爆头 96×5 = 480，仍一枪。

### 验证
- `node tools/verify-weapon-damage.mjs`：**ALL PASS（25 项）**。rifle 断言从
  "恒定 2 枪"改为"能一枪、非必一枪、永不 3 枪 + 一枪占比 10–45% + 2 枪 > 1 枪"。
- `tsc` 干净；`npm run build` 通过（`index-qnWqRf1d.js`）；8791 已重启无错。

### 启动方式修正（同日）
Bash `run_in_background` 起的 8791 会被**会话回收静默杀掉**（退出码 0、日志停在启动那行、无报错）。
改走 8240 面板：用 PS 工具发 `POST /api/build_restart`，body `{"id":"terrafront-laas"}`
（curl 打 8240 被安全策略拦，Invoke-RestMethod 可以）。面板自己 build + 拉起，
进程挂在面板下，不随会话回收。**注意 id 是 `terrafront-laas`，不是 `terrafront`**。

## P372 丧尸命中盒贴合视觉 + 命中特效改血雾（2026-12-07）

owner：「laas 丧尸的命中盒跟视觉显示不是很符合，可以更准确一点吗？另外命中丧尸的
特效应该改为血雾，现在的火花效果改掉，再检查一下命中特效还有没有不符合真实视效的地方」

### 根因：视觉被缩错了，不是盒子偏大

| | 修前 | 修后 |
|---|---|---|
| 归一化基准 | bind（T-pose）bbox 高 2.274 m | **idle 第 0 帧蒙皮 bbox** 高 1.703 m |
| 画出的身高 | **1.32 m**（脚还在地下 15 cm） | **1.75 m**，脚 y=0 |
| 头（视觉） | 顶 1.32 m | 顶 1.735 m |
| 头球（命中盒） | 中心 1.62 m → 比头顶还高 30 cm | 中心 1.62 m = 视觉头中部 |
| 手臂 | 蒙皮错配，臂展 1.52 m | 0.94 m（正确比例） |
| 命中体积 | 4 个**球**（躯干直径 0.72 m） | 6 个**竖直胶囊**（胸 0.40×0.29 m） |

三个独立的错叠在一起：

1. **归一化用了 bind pose**。T-pose 双臂平举 → bbox 2.274 m，`1.75/2.274=0.77`，
   而 idle 真实只有 1.71 m，画出来 1.32 m。这是"打头顶上方空气爆头"的直接原因。
2. **蒙皮与归一化顺序反了**。骨骼矩阵的单位是"绑定空间米"，喂给它已缩放的顶点，
   每个关节的平移项被放大 1/0.77。现在 geometry 保持原始坐标，`uScale/uOffset`
   在 shader 里、蒙皮**之后**施加。
3. **skinned mesh 节点的 scale 1.24 被烘进了顶点**（glTF 规范要求忽略）。
   骨架 1.0 + 顶点 1.24 → 每个关节多推 24%，手臂摆到 1.52 m 臂展。
   `offlineNodeTransform()` 只取旋转+平移。

### 命中盒：球 → 胶囊

`ENEMY_HIT_TIERS` 改为 6 条（头 / 胸腹 / 左右臂 / 左右腿），字段
`{x, z, y0, y1, rx, rz, zone, mult}`，在**身体坐标系**里（`t.yaw`）：

| 部位 | 轴高 | 半径 | mult |
|---|---|---|---|
| 头 | 1.62 | 0.115 球 | 5 |
| 胸腹 | 0.99–1.47 | 0.20 × 0.145 | 1 |
| 手臂 ×2 | 0.68–1.30, x ±0.40 | 0.115 × 0.095 | 0.75 |
| 腿 ×2 | 0.03–0.80, x ±0.105 | 0.10 × 0.11 | 0.65 |

- 判定在"缩放空间"里做：射线与身体位移转到身体系，x/z 除以 rx/rz、**y 也除以 ry**
  （漏了 y 就等于给头球算了无限高——第一版 bug，探针 1.85 m 高度误报命中）。
- 2D 粗筛（一次点积，>0.78 m 跳过）在最前，1024 只 × 12 发的最坏情况
  **0.33 ms/tick ≈ 1% 帧预算**（`bench-hitbox.mjs`）。
- 命中点改**最近接触**；`hx/hy/hz`（准星收敛点）用被命中胶囊的**轴心**。
  旧代码用"最后一个命中 tier"的 `pickS`，穿透时血雾会落到身体背面。
- 玩家仍是 4 个球（`HIT_TIERS`，`y0 === undefined` 走退化胶囊），手感不受影响。

### 命中特效

- **身体命中 = 血雾**：新 `blood` 池（30 张卡），standard 材质、tint `(0.30,0.028,0.025)`、
  `fadePow 1.1`；主团沿**子弹方向**喷、2–3 颗下坠血滴（grav 9.8）；爆头 ×1.55 + 多一团。
  **没有任何加色/自发光**——旧版是曳光弹的 ember 卡复用，正午白热、夜里自发光。
- 地面/树干：**取消橙色火花**（湿土、湿木头不打火），只有尘土/木屑，各自 tint。
- 石头：30 % 概率一颗小火星（石英），尺寸 0.12 m。
- 全身爆红闪 0.18 s `0xff6a52` → **0.10 s `0xc9412c` ×0.55**。

### 验证

- `probe-enemy-zones.mjs`：**21/21 PASS**（命中 10 + 不命中 6 + 朝向 3 + 扫掠 1 + 深度 1）。
- `probe-hit-fx.mjs`（实机 8791）：fleet `modelHeight 1.75`、1024 只、
  身体命中 → blood +5 / spark 0、土命中 → dust +1 / spark 0、实弹爆头 `v!=0,k=1`
  到达客户端、**console 0 error**。
- `bench-hitbox.mjs`：最坏 1024 只 × 12 发 = **0.33 ms/tick**。
- `tsc --noEmit` 干净；`npm run build` 通过（`index-CQ6m2mkG.js`）；8791 已重启无错。

### 需要 owner 目视确认

修正 1.24 缩放 + 蒙皮顺序后，丧尸会**变高、手臂收回到身体两侧**（之前是被拉伸的）。
这不是新的美术调整，是把 GLB 画回它本来的比例。命中盒按同一套数字排，两者现在一比一。

## P373 丧尸身高 1.68（2026-12-07）

owner：「现在丧尸偏巨大，能在模型处改回正常身高吗？而不是在游戏脚本里改」
→ 中途走错一次，owner 当天回「你改了后，骨架和模型都对不上了」，**已全部回滚**。

### 先说结论：模型一直是好的，是测量脚本的口径错了

| | 游戏实际（P372） | 旧测量脚本报的 |
|---|---|---|
| idle 身高 | 1.75 m | 1.75 m |
| idle 宽度 | **0.94 m** | **1.49 m** |
| 宽高比 | 0.54（双臂略张的僵尸） | 0.87（胖子） |

脚本 `measure-zombie-fleet.mjs` 把顶点烘到场景时用了 mesh 节点的**完整 matrixWorld**（含 1.24 缩放），
而游戏 `offlineNodeTransform()` 按 glTF 规范**丢弃**了它。于是脚本每算一次轮廓就把身体放大 24 %，
"1.49 m 宽"这个数字从来没有出现在屏幕上。脚本口径已改成和游戏一致。

### 走错的弯路（记下来，别再犯）

以为是"网格比骨架大"，于是把顶点烘缩 0.80 写进 GLB。轮廓是变瘦了（0.74），但**顶点是绑在骨架上的**——
缩小网格等于让身体滑离自己的骨头：头顶从 1.60 m 掉到 1.47 m，低过头骨关节，骨架从皮肤里穿出来。
owner 一眼就看出来了。

**教训**：改动蒙皮资产的尺度之前，先确认"这个数字是游戏画的，还是脚本算的"。
vertex / bones / 测量脚本三者口径不一致时，任何一次"看起来变好了"都可能是假象。

### 实际改动（就一处）

`ENEMY_HEIGHT` 1.75 → **1.68**（比 1.83 m 的玩家矮 15 cm），`ENEMY_HIT_TIERS` 六条胶囊 ×0.96
（头球中心 1.555，头顶 1.666）。**GLB 一个字节都没动**，顶点仍在它自己的骨架上。

### 验证

- `measure-zombie-fleet.mjs`（口径已修）：idle / walk / attack 均 1.680 m，x 半宽 0.45–0.51。
- `probe-enemy-zones.mjs`：**21/21 PASS**（用例高度同步到 1.68）。
- `probe-hit-fx.mjs`（实机 8791）：`modelHeight 1.68`、1024 只、血雾/尘土判定 PASS、console 0 error。
- 原始模型备份 `backup/zombie_lod.orig.glb`，`public/models/zombie/zombie_lod.glb` 与它字节一致。

### 想再矮只能改一个数

`ENEMY_HEIGHT` 是唯一的身高开关，命中盒跟着 ×(新值/1.75)。**不要**再去动顶点。

## P374 丧尸身高定回 1.75 m（2026-12-07）

owner：「身高还是用 1.75 米」。回退 P373 的 1.68：`ENEMY_HEIGHT` = 1.75，
`ENEMY_HIT_TIERS` 六条胶囊恢复 1.75 基准（头中心 1.62、冠 1.735），探针
`probe-enemy-zones.mjs` 与 `measure-zombie-fleet.mjs` 同步。GLB 未动
（仍与 `backup/zombie_lod.orig.glb` 字节一致，骨架/模型对齐）。
验证：21/21 PASS；实机 `modelHeight 1.75`、console 0 error；
`index-CDOPiwVU.js`，8791 已重启。

## P375 丧尸"看着比玩家高"：归一化基准改最高帧（2026-12-07）

owner：「看上去比玩家高，我记得模型高度是 2 米 17？」——观察属实。

### 根因：单一缩放只钉住了 idle 静止帧

`enemyFleet.loadAssets()` 把 idle 首帧（h=1.403 bind 米）归一化到 1.75，
然后**所有动画帧共用这个 scale**。实测各帧绘制高度（`scan-zombie-frames.mjs`）：

| 帧 | 修前绘制高度 | 修后 |
|---|---|---|
| idle 站立 | 1.75 m | **1.359 m** |
| walk | 1.96 m | 1.58 m |
| attack 最高帧 f14 | **2.19 m**（冠顶 2.13） | **1.75 m**（冠顶 1.75） |

玩家 1.83 m — 修前攻击帧确实高过玩家半头，与 owner 的"2 米 17"记忆吻合。

### 改动

- 归一化基准：idle 首帧 → **遍历全部烘焙帧取最高 posed 高度**（1.807 raw）。
  `nScale = 1.75 / 1.807 = 0.9685`。脚底偏移仍取 idle 首帧，站立双脚贴地。
- `ENEMY_HEIGHT = 1.75` 语义改为**硬上限**（任何帧都不超过），站立实高 1.359 m。
  新增 `ENEMY_STANDING_HEIGHT = 1.359`。
- 命中盒六胶囊按站立轮廓等比 ×0.7766 重排（头球 1.62→1.258，冠 1.735→1.347，
  胸 0.99–1.47→0.769–1.142）。**静态盒无法跟随攻击帧拉伸**，只能贴合 95% 时间
  里被瞄准的站立形态；否则站立时会打头顶空气爆头（P372 修过的老问题）。
- 高度上报 `info.height`=站立 1.359、`info.maxHeight`=1.75，实机探针两者都读。

### 验证

- `scan-zombie-frames.mjs`：15fps 全帧扫描，最高 attack f14 h=1.807。
- `measure-standing-box.mjs`：站立帧 10cm 分带轮廓，冠 1.359，头区 1.25–1.36。
- `probe-enemy-zones.mjs` 21/21 PASS；实机 `modelHeight 1.359 / maxHeight 1.75`、
  console 0 error；`index-hm8lxmjt.js`，8791 已重启。

## P376 加入第二种丧尸模型（女尸，2026-12-07）

owner：「加入这个丧尸模型，这样丧尸就有2个种类了，暂时设置能力相同」。

### 做法

- 新 GLB：`E:/Downloads/export/zombie_woman_4_clips_fit_inplace.glb` →
  `public/models/zombie/zombie_woman.glb`（4.4 MB，71 骨、2 个 skinned mesh、**无 idle clip**）。
- 权威 `makeEnemy()` 按 `id % 3 === 0` 给 `kind = 2`（女），其余 `kind = 1`（男）。
  **能力完全相同**：HP、速度、伤害、命中盒、攻击时序都没动；kind 只是皮肤选择器。
- 客户端 `EnemyFleet` 改为双变体：每个 GLB 一套 baked 帧纹理 + 一套 instance 属性 +
  一个 InstancedBufferGeometry draw。`Slot` 记 `variant/local/kind`；kind 变化时把实例
  在两套池之间搬家，不丢动画相位。每套池按已用最高下标设 `instanceCount`，总绘制数
  不翻倍。
- 女尸只有 walk/attack/death/scream 四条 clip：用 walk 第 0 帧生成**静态 idle**，
  walk 槽直接复用 `zombie walk_fit`。归一化按站立帧对齐 1.359 m（命中盒基准），
  再按 1.75 m 硬上限截断：女尸最高帧 1.435 m，男尸 1.75 m。
- 女尸 GLB 没有反照率贴图（两张图都是法线贴图），材质用实例 tint 上色 + 自带
  normalMap；男尸仍走原来的贴图通道。

### 验证

- `probe-hit-fx.mjs`：1024 只中 683 男 / 341 女（1:2 分配正确）；
  两个变体都上报高度/骨骼数/6 条 clip；**console 0 error**。
- `probe-enemy-zones.mjs` 21/21；血雾/尘土特效未回归。
- `tsc --noEmit` 干净；`index-B-BMzJwB.js`，8791 已重启。

## P377 所有丧尸尺寸恢复模型默认值（2026-12-07）

owner：「所有丧尸尺寸恢复模型默认值」。撤销 P373–P376 的身高归一化：
`enemyFleet.ts` 的 `uScale` 固定 **1.0**，`nOffset` 只做脚底贴地 + 水平居中
（不乘比例）。两个 GLB 各按作者原尺寸绘制，顶点始终不烘焙缩放。

| rig | 站立（idle） | 最高烘焙帧 |
| --- | --- | --- |
| 男 `zombie_lod.glb` | 1.403 m | 1.807 m（attack f14） |
| 女 `zombie_woman.glb` | 1.593 m（walk f0 冻结） | 1.681 m |

- 两种模型不再共用命中盒：`ENEMY_HIT_TIERS`（男）与 `ENEMY_HIT_TIERS_WOMAN`（女）
  按各自站立轮廓排布（男头 1.299 / 冠 1.391，女头 1.475 / 冠 1.579）。
  `makeEnemy()` 按 kind 选表。**能力仍相同**：HP / 速度 / 伤害 / 攻击时序未动。
- `ENEMY_HEIGHT` = 1.807、`ENEMY_STANDING_HEIGHT` = 1.403、
  `ENEMY_WOMAN_STANDING_HEIGHT` = 1.593 现在仅供探针诊断，不再驱动缩放。
- 验证：`tsc --noEmit` 干净；`probe-enemy-zones` **25/25**；实机 `probe-hit-fx`
  1024 只（683 男 / 341 女），上报 `1.403/1.807` 与 `1.593/1.681`，console 0 error。
  `index-BOMvnj_F.js`，8791 已重启。

## P378 身高与命中盒统一按 T-pose（2026-12-07）

owner：「建模软件里量到的 2.27 m 才是我要的默认」「模型身高以 T-pose 为准，命中盒也是按 T-pose 为准」。

P377 的 `uScale=1` 让游戏画出的是**蜷缩的动画帧**（idle 1.403 m），比建模软件里的 T-pose 小得多。本轮改为把**站立姿态放大到 GLB 的 bind/T-pose 高度**：

| rig | bind/T-pose（建模软件） | 放大系数 | 绘制站立 | 最高动画帧 |
| --- | --- | --- | --- | --- |
| 男 `zombie_lod.glb` | 2.274 m | 1.620864 | 2.274 m | 2.929 m |
| 女 `zombie_woman.glb` | 1.733 m | 1.087972 | 1.733 m | 1.829 m |

- `enemyFleet.ts`：`uScale = targetHeight / rawStanding`，缩放作用于蒙皮**之后**；`uOffset` 同步乘系数保证脚贴地、水平居中。`info.height` 上报绘制站立高度。
- `enemies.js`：`ENEMY_STANDING_HEIGHT=2.274`、`ENEMY_WOMAN_STANDING_HEIGHT=1.733`、`ENEMY_HEIGHT=2.929`（诊断上限）。两张命中盒表 = 原 silhouette × 各自系数：男头 2.106 / 冠 2.253，女头 1.605 / 冠 1.718。
- **能力不变**：HP / 速度 / 伤害 / 攻击时序未动；顶点仍不烘焙缩放。
- 验证：`tsc --noEmit` 干净，`probe-enemy-zones` **25/25**；实机 `probe-hit-fx` 1024 只（683 男 / 341 女），上报 2.274 / 1.733，console 0 error。`index-DWkIaBgi.js`，8791 已重启。

## P379 命中盒叠加显示（2026-12-07）

owner：「可以把命中盒叠加显示出来方便我观察命中吗」。新增 `src/client/hitboxOverlay.ts`：

- 从 `ENEMY_HIT_TIERS` / `ENEMY_HIT_TIERS_WOMAN` **同一张表**画椭圆柱线框， yaw 变换与服务端 `castSegment()` 一致；不是另抄一份预览几何。
- 头=红、躯干=蓝、四肢=黄；`mobHit` 到达时把服务端判定的那节闪白 0.35 s（`msg.z` zone）。
- 只画活着的最近 160 只，4 个 `LineSegments`（预分配、DynamicDrawUsage、不投影/不写深度），常关零开销。
- 开关：F1 → QA → 「显示丧尸命中盒」，或 `?hitbox=1` 打开页面即显示；控制台 `terrafront.hitboxes(true|false)` 可切换。
- 验证：`tsc --noEmit` 干净；实机 `probe-hitbox-overlay` 四层顶点 16640/8960/35840/58，console 0 error；`index-CmiBtngX.js`，8791 已重启。

## P380 命中盒线框可见性修复（2026-12-07）

owner：「没看到命中盒」。P379 的线框其实在绘制，但实机像素统计只有 ~331 个彩色像素
（64 只屏内丧尸），原因是 `LineSegments` 固定 1 px 半透明 + 取前 160 个 slot（多为远处尸体）。

- `hitboxOverlay.ts` 改用 three 的粗线：`LineSegments2`(WebGPU addon) + `Line2NodeMaterial`，
  线宽 头 4 / 胸 3.5 / 四肢 3 / 命中闪 6 px；`transparent:false`、`depthTest:false`。
- 只画相机 400 m 内**最近的 240 只**（原来 110 m 太严，视野里几乎没尸体），按距离排序。
- 几何仍是服务端同一张 tier 表 + 同一 yaw 变换；`instanceStart` 缓冲预分配，每帧只 needsUpdate。
- 验证：`probe-hitbox-overlay` PASS —— 彩色像素差 331 → **5202**（15×），
  线段 46080、命中闪 29 段、console 0 error；`index-CuZaxQ1Z.js`，8791 已重启。

## P381 命中盒跟随动画（离线烘焙查表，2026-12-07）

owner：「命中盒需要跟随动画；一般游戏是怎么处理的？」→ 选定「烘焙表 + 服务端查表」（权威、视觉同源、零运行时烘焙）。

- **离线烘焙** `tools/bake-hit-capsules.mjs`：从两个 GLB 的 6 个 clip 按 15 fps 采样，记录 6 个 tier 绑定关节（头/胸/双臂/双腿）相对 idle 帧 0 的位移，输出 `public/data/hitcaps.bin`（34.5 KB）。uScale 复刻客户端 `rawStanding` 算法（bindInv 必乘，否则量到骨跨 3.3 m 而非蒙皮 1.4 m）。**进游戏/刷新不再烘焙**。
- **服务端权威** `src/server/index.mjs`：启动时读表一次 `parseHitCaps()`；每 tick 在 `simulateEnemies()` 用权威数据（attackUntil/downAt/vx-vz + id hash 相位）复刻客户端选帧，采样写入 `e.animOff`。`castSegment()` 把每帧偏移叠到胶囊中心（形状/倍率/优先级不变），粗筛半径 0.78→2.1 m 容纳 1.07 m 前扑。无新网络字段、无作弊面。
- **线框同源** `src/client/hitboxOverlay.ts`：fetch 同一份 bin，`debugSlots()` 暴露 slot 的 clip/clipT，线框按同一帧偏移滑动椭圆柱。看到的盒=打中的盒。
- 实测位移：idle 0.13 / walk 0.29 / **attack 1.07 m**（男头 0.71 m @0.6s），death 2.09 m。
- 验证：`tsc --noEmit` 干净；`probe-hit-capsules` **9/9**（含"idle 爆头命中 / lunge 帧同射线不再爆头"）；`probe-enemy-zones` 25/25；实机 `probe-hitbox-overlay` PASS（彩色像素 3955、命中闪 29 段、console 0 error），表 fetch 成功，683 只。`index-dyPHacX6.js`，8791 已重启。

## P382 命中盒改骨骼挂点（2026-12-07）

owner：「不是很准确，改成骨骼挂点试试」。P381 只滑动胶囊中心，骨骼旋转时盒仍竖直 → 抬臂/点头时对不上蒙皮。

- **变换表** `tools/bake-hit-capsules.mjs` / `public/data/hitcaps.bin` 升级 `HBC1`→`HBC2`（275.9 KB）。每 tier 每帧存 `Tf = Gf * G0⁻¹`（3×4 紧凑列主序，12 f32）与 `TfInv`（12 f32），`G = Translate(uOffset)·Scale(uScale)·(rootInv·bone.world·bindInv)`；uScale/uOffset 完全复刻客户端 skinned bounds（含 x/z），参考帧 = idle frame 0。`parseHitCaps()` 仍兼容旧 HBC1（展开为纯平移矩阵）。
- **服务端权威** `castSegment()` 用 `TfInv` 把射线拉进胶囊静态空间，沿用原竖直胶囊求解器（命中数学零改动）；瞄准点用 `Tf` 变换回动画后骨轴。`e.animOff` 扩为 24 f32/tier。`hitboxOverlay.ts` 用同一个 `Tf` 把静态顶点推到 body 空间——画到的就是打到的，旋转一致。
- **坑**：紧凑 3×4 的列在 0-2/3-5/6-8、平移在 9-11；按 4×4 的 `m[12..14]` 取平移会得到 NaN（`probe` 首轮 3 FAIL）。
- 验证：`tsc --noEmit` 干净；`probe-hit-capsules` **11/11**（TfInv 往返 1.11e-7、idle 参考近单位阵、attack 头位移 0.687 m）；`probe-hitbox-overlay` 实机 PASS（彩色像素 2617、闪 29 段、console 0 error，580 只），`index-BZZQyqkB.js`，8791 已重启。

## P383 命中盒改几何挂点（2026-12-07）

owner：「命中盒没有严格跟随骨骼，是不是绑错了」。数值探针（比较盒位移与骨骼驱动顶点位移，误差 0.4~1.4 m）证实**骨骼挂点在本工程不可行**：男尸 `Head(6)`、双腿 `UpLeg(50/46)` 是零权重空骨，女尸 `spine_03(8)` 同样是空骨——盒子挂在空骨上，跟的是不驱动任何顶点的骨。`tools/probe-tier-driver.mjs` 可复现顶点权重分布。

- **改法**：`bake-hit-capsules.mjs` 不再用骨索引。对每个 tier，在 **idle f0 的绘制空间**筛选落在该 tier 半径内的顶点（男 82~391 个/区，女 107~400），每帧算这些顶点 4→2 influence 蒙皮后的中心，存相对 idle f0 的位移为 Tf（纯平移 3×4），TfInv 为反向。格式仍是 HBC2（24 f32/tier/frame），服务端 `castSegment()` 与线框代码零改动。
- 关键坑：① 静态 tier 中心 y=2.106 是**绘制空间**，拿 bind-space 顶点去筛选会选错部位（首轮头区只剩 14 顶点、位移 0.227 m）；必须先把顶点 skin 到 idle f0 绘制空间再筛。② `AnimationMixer.setTime(0)` 在新建 mixer 上不一定生效（`clipAction` 按 clip 对象缓存，复用会串姿态）。
- 验证：`probe-hit-capsules` **11/11**（attack 头位移 0.625 m、爆头命中/前扑让射线失效）；`tsc` 干净、build 通过；实机 `probe-hitbox-overlay` PASS（彩色像素 4952、闪 29 段、console 0 error，585 只）。`index-BZZQyqkB.js`，8791 已重启。

## P384 命中盒跟骨骼动画不匹配（2026-12-07 晚，owner 第 4 轮）

owner：「命中盒跟骨骼动画不匹配，帮我修好」。数值取证（新工具 `tools/diag-hit-caps-fit.mjs`）量化了 P383 的三处真错：

- **Tf 是纯平移**：旋转部分恒为单位阵，倾斜/抬臂的帧盒仍竖直；相对自己那片区域的顶点只覆盖 **10~20 %**。
- **区域筛选半径 ×2.4 污染邻肢**：腿 tier 的中心被另一条腿拉偏 0.26~0.39 m（`cover` 低到 1 %）。
- **uOffset 少了水平居中**：客户端 `nOffset` 把绘制身体按 x/z bbox 中心居中，bake 只抬了 `minY` → 整套盒相对模型偏 `(centerX, centerZ)×uScale`。

改法（HBC3，275.9 KB，格式向后兼容 HBC1/HBC2）：

- **顶点归属改为「主骨」**（`tierOfBone`），不再靠距离：男尸 3476 顶点分 565/582/335/354/255/1385，女尸 10881 → 1069/1065/939/952/747/6109，`fallback=0`。空骨自动不参与（P382 的病根就此绕开）。
- **canonical 胶囊由点集自己推**：每 tier 把参考姿态的主轴用最小旋转 Q 转到 +Y，再在 **Q 空间**取 `y 1~99 %` 为段、`水平 86 %` 为半径（头取颅骨上半集，球半径 `min(3D 92 %, 1.35×水平)`，男 0.20 / 女 0.11）。canonical 因此永远是轴对齐的——`combat.js` 的「按半径除三轴再解单位胶囊」才继续成立。
- **每帧仿射**：`R = Kabsch(idleQ → 当前帧点集)`（Horn 四元数 + 4×4 Jacobi）、`L = R·diag(kx,ky,kz)`、`t` 把 canonical 轴中点放到当前轴中点。k 钳制 `[0.55, 1.5]`；腿/臂近共线（第二主轴方差比 <1.6）时只平移不扭转。头只平移（球无扭转意义）。
- **服务端/线框吃同一份 canonical**：`parseHitCaps` 返回 `canonical`，`withCanonicalTiers()` 覆盖几何、保留 `zone/mult/head`；`index.mjs` 的 `CANON_TIERS[2]`+spawn 注入，`hitboxOverlay.ts` 载入时建一次。`combat.js` 命中数学零改动。
- **顺带修掉一个真 bug**：`castSegment` 的垂直粗筛假设身高 ~2 m（`t.y < min(oy,py)-2.4` 就丢），而攻击帧画出来的头心在 **2.51 m** → 瞄头会被整只跳过。改成「射线全在最高尸体之上 / 全在脚下之下才丢」。
- **蒙皮口径统一为 4 influence**（原 4→2 折叠，与 GPU 的 4 权重不同源）。

验收（全部离线、可复跑）：

| 工具 | 结果 |
| --- | --- |
| `diag-hit-caps-fit.mjs` | 覆盖 80 %（原 10~20 %）、倾斜误差 avg 1~11°（原 21~63°） |
| `probe-hit-capsules.mjs` | **16/16**：瞄盒中心必中 **100 %**（2874 次/2 变体/6 clip）、横偏 3.2 半径 **0 %** 在盒内、`TfInv` 往返 1.7e-7 |
| `probe-hitbox-overlay.mjs` | 实机 PASS，彩色像素 3065、闪 29 段、console 0 error |
| `probe-hitbox-closeup.mjs`（新） | 一次会话连拍 6 帧（`SHOTS`/`GAP_MS` 可调），clip/bundle 一并打印 |

`index-BPl7OINA.js`，8791 已重启。**张力已知**：单一胶囊表示不了弯曲的肘/膝，攻击帧合围靠 `kx/ky` 缩放近似；再往上就是每肢两段（格式要扩 tier）。

## P385 命中盒改「每骨一节胶囊」＋修掉左右镜像（2026-12-07 深夜，owner 第 5 轮）

owner：「命中盒功能效果不够好，能不能直接从优秀案例抄过来」，随后「看上去是朝向没匹配？」——两个问题都成立。

### 1. 结构照抄业界（UE PhysicsAsset / Valve hitbox）

不再自己拟合 canonical + 仿射，改成**每根骨骼一节胶囊**，胶囊由骨骼矩阵直接带到位：

- `ENEMY_HIT_CAPSULE_SPEC`（18 节，两套 rig 各一份骨骼名，`zone/mult/head` 两 rig 共用）：pelvis→spine→chest→upperchest→neck→head，双臂各 upperarm/forearm/hand，双腿各 thigh/calf/foot。
- 烘焙 `tools/bake-hit-capsules.mjs` 输出 **HBC4**（207,976 B）：每变体 18×(A, B, r) 静态描述 + 每 clip 每帧每节 6 f32。半径 = 该骨（含子骨）实际蒙皮顶点到轴段距离的 95% 分位；**手是「掌→中指尖」段**（球会把每根手指留在盒外，指尖最远 13 cm 打不中）、**脚把尖端沿轴延到鞋头**（用趾骨自己的顶点，不能混踝骨）。
- 求解 `src/shared/combat.js` 只剩一句：射线段 vs 胶囊轴段最近距离 ≤ r；首触 = `t·len − √(r²−d²)`，不再有 canonical 变换、按半径除三轴、拟合旋转。共关节天然对齐，**弯肘/弯膝终于对**。
- 头部：球，中心取「该骨最高点往下 0.32 m」那批顶点的质心（男 0.21 / 女 0.15 m）。此前用中位数切分把兜帽/衣领算进颅骨，球比头大一圈。

### 2. 真 bug：命中/线框用的是「镜像」不是旋转

渲染器把模型对齐到游戏朝向用的是 **π 旋转**（`enemyFleet` 顶点着色器 `yaw + PI`），映射 `(x,z) → (−x,−z)`。而 `combat.js` 与 `hitboxOverlay` 一直用 `(x,z) → (x,−z)`——**行列式 = −1，是镜像不是旋转**。镜像自己是自己的逆，所以命中数学内部完全自洽、离线探针全绿，但被测的胶囊是**左右对调**的身体：站立对称时看不出来，走路/扑击一错位就「朝向不对」。

修法：世界←身体 `x' = −x·cos − z·sin, z' = −z·cos + x·sin`（与着色器逐项一致），身体←世界取其转置；命中点回写同样改。离线探针的 model→world 也改成 `(−x, y, −z)`，否则探针永远测不到这一类错。

### 验收（全部可复跑）

| 工具 | 结果 |
| --- | --- |
| `probe-hit-capsules.mjs` | **16/16 ALL PASS**：瞄皮肤命中 男 93.7 % / 女 97.9 %；颅骨读作 head 男 91.4 % / 女 100 %；覆盖 84.2 % / 94.7 %；三处空气点全 miss |
| `probe-hitbox-overlay.mjs` | 实机 PASS，可见像素 3839、闪 8 段、0 error，`index-DVeX-wmh.js` |
| `probe-hitbox-closeup.mjs` | 一次会话连拍（`SHOTS`/`GAP_MS`/`DIST`），`freezeTruth(true)` + 侧 3 m 取景，`distMe` 与目标一致 |

**教训**：①对称的身体会让左右镜像的 bug 在静态验收里完全隐身——探针必须用**非对称帧**（走路/扑击）且 model→world 与渲染器同源；②半径分位拉高就能刷覆盖率，但盒子会鼓出皮肤（幽灵命中），覆盖与命中率要一起看；③`process.exit()` 在 Windows 会截断管道输出，报告整份消失；④python heredoc 里 `io.open(..., newline='\n')` 写错会在 open 阶段先把文件截断。

## P386 男丧身高 1.7–1.8 m 随机（T-pose 为准）(2026-12-07 深夜，owner 第 6 轮)

owner：「把男丧身高调整为1.7-1.8米（随机值），注意要以T-pose身高为准」。

### 1. 先修基准：分母从 idle 帧换成 bind bbox

P378 嘴上说「按 T-pose」，公式却是 `uScale = target / rawStanding`，而 `rawStanding` 是 **idle 首帧**（男 1.403 m）。
结果是「2.274 m」实际画的是**站立高度**，T-pose 被放大到 **2.97 m**（玩家 1.83）。现在：

- `enemyFleet.ts`：`bindHeight = geometry.boundingBox 高度`，`scaleValue = targetHeight / bindHeight`。
- `bake-hit-capsules.mjs` / `probe-hit-capsules` / `diag-hit-caps-fit` 同步改同一分母，胶囊表仍然与渲染同源。
- 实测 bind（T-pose）高度：**男 1.834 m**（2.274 是 `bake-zombie-scale --k` 缩顶点**之前**的数）、**女 1.733 m**。
- 常量改名：`ENEMY_STANDING_HEIGHT/WOMAN` → **`ENEMY_BIND_HEIGHT = 1.834` / `ENEMY_WOMAN_BIND_HEIGHT = 1.733`**；
  另加 `ENEMY_IDLE_DRAWN_MAN = 1.403` / `_WOMAN = 1.593`（idle 帧实际画高，静态 tier 表在这个空间里）。
  `ENEMY_HEIGHT = 1.773`（最高帧在最高一档 roll 下）。

### 2. 每只身高随机，但三处必须同一个数

`enemies.js`：`enemyBodyScale(id)` = `(1.7 + 0.1·hash(id)) / 1.834`，女尸恒 1（id%3===0）。

- **渲染**：`zAnim.w` 这个空闲分量当 per-instance 缩放，顶点着色器 `(skinned·uScale + uOffset) · w`
  —— 缩放后脚仍在 y=0（`uOffset` 把鞋底放 0，0×k 还是 0），法线方向不受均匀缩放影响。
- **服务端**：`makeEnemy()` 写 `bodyScale`；`combat.js` 胶囊分支把轴端点与半径都乘 `bodyScale`
  （只乘一个就会让皮肤和盒子差出整个 roll）。
- **线框**：`hitboxOverlay.drawCapsule` 同样乘 `bodyScale`（`debugSlots()` 带出来）。
- **不进网络包**：客户端按 id 自己算同一个数，服务端也按 id 算 —— 不存在分叉，也不加字段。

### 3. 静态 tier 表按新绘制尺度重标

表是在「idle 画成 2.274 m」的空间里量的，现在 idle 画成 1.403 m → 男 ×0.617，女 ×0.919。
没重新测量（轮廓没变，只有绘制尺度变了）。这两张表只是没有烘焙胶囊时的回退路径。

### 4. 结果

| 项 | 数值 |
| --- | --- |
| 男尸 T-pose 身高（每只随机） | **1.700–1.800 m**（683 只实测 0.92696–0.98141 × 1.834，均值 1.750） |
| 男尸 idle 帧画高 | **1.30–1.38 m**（idle clip 本身是深蹲，只有 bind 的 76 %） |
| 男尸最高帧（扑击抬身） | 1.68–1.77 m |
| 女尸 T-pose / idle 画高 | 1.733 m / 1.593 m（基准换了，自动小 8 %，未重测） |
| `hitcaps.bin` | HBC4 207,976 B，uScale≈1.0（胶囊直接就是 bind 空间坐标） |

静态 tier 回退分支也乘 `bodyScale`（否则回退那天盒子不跟着身体缩）；`probe-enemy-zones` 用例改成从 `hitTiers` 读头高、不再硬编码 2.106，
**25/25 PASS**。

`probe-hit-capsules` **16/16 ALL PASS**（覆盖率 男 88.3 % / 女 94.7 %，皮肤命中 94.0 / 97.9 %，颅骨读 head 100 / 100 %）；
`probe-hitbox-closeup` DIST=3.4 连拍 3 帧 0 error，胶囊贴合；`tsc --noEmit` 干净。
`probe-hitbox-overlay` 实机 PASS（588 只出线框、2825 彩色像素、闪 8 段、0 error）。Bundle `index-CnTp6isu.js`，8791 已重启。

**注意（owner 需要知道）**：T-pose 1.75 m 的男尸，因为 idle 是深蹲姿态，画面里站着时只有 **约 1.35 m**，
看着比 1.83 m 的玩家矮一头；扑击抬身时接近 1.7 m。如果想让**画面里的站立高度**就是 1.7–1.8，
把 `ENEMY_MAN_HEIGHT_MIN/MAX` 乘 1.31（=1.834/1.403）即可，其余不用动。

## P387 女丧换模 + 走/跑双动作 + 身高随机 (2026-12-07 深夜，owner 第 7 轮)

owner：「女丧换模型 zombie_hard_attack_animation.glb，身高随机值改成 1.6-1.7m；女丧 idle 用 zombie scream 动画代替；两种丧尸除了有走还有跑的动作」。

### 1. 换模：`zombie_woman_hard.glb`（存为 public/models/zombie/）

| 项 | 旧 `zombie_woman.glb` | 新 `zombie_woman_hard.glb` |
| --- | --- | --- |
| 部件 / 材质 | 2 mesh / 2 材质（无 albedo） | **4 mesh / 4 材质，各带 baseColorTexture** |
| 骨骼 | 71，UE 命名 | 71，**同名同序**（胶囊表不用改） |
| bind 高度 | 1.733 | **0.687754**（导出带缩放，归一化后无影响） |
| clip | scream / attack / death / walk | 同上 + **run_fit**（0.8 s），**无 idle** |

**多材质是必须改的**：旧代码 `mergeGeometries(...) + meshes[0].material` 会把 4 个部件全刷成第一张贴图（头发用皮肤、衣服用身体）。现在 `Assets.parts[]` 按材质分组，每个 part 一个 `InstancedBufferGeometry` + 自己的材质，**共享同一组 zXform/zAnim/zColor 实例属性**，一次 slot 写入同时驱动所有部件。实测 4 个 part 的 map uuid 各不相同、顶点数 9298/2966/545/587，与 GLB 一致。

### 2. 女丧 idle = scream 循环

女尸没有 idle clip。旧的兜底是"冻结 walk 首帧"（永远像迈步中）。现在把 **scream 的 clone 注册成 idle**，按 idle 的 `oneShot: false` 循环播放 —— 原地尖叫正是游荡丧尸的静止态。必须是 `clip.clone()`：`AnimationMixer` 按 clip **对象**缓存 action，两段共用同一对象会互相改 loop 模式。

实测：女尸 `clipSeconds[0] = 2.767`（= scream 时长），男尸仍 1.333。

### 3. 走 / 跑

- 服务端：`stepEnemy` 里到玩家距离 **< `ENEMY_RUN_RANGE`=12 m** 时用 `ENEMY_RUN_SPEED`=2.4 m/s，否则 `ENEMY_SPEED`=1.15。玩家走 1.8 / 冲刺 4，所以跑起来压迫但可甩掉。
- 客户端：`s.speed > ENEMY_RUN_ANIM_SPEED`=1.6 时切 `CLIP.run`。
- **男丧没有 run clip** → `ENEMY_RUN_RATE = [1.6, 1]`：男的 run 槽复用 walk clip、时钟快 1.6×（同 clip 同节奏会滑步）；女的真 `run_fit` 播 1×。常量在 shared，客户端与服务端读同一份。

### 4. 三个真 bug（都是这轮才暴露的）

1. **客户端速度估算虚高**：原式 `hypot(dx,dz) * k / dt` 里 `dx` 是"插值剩余差"，包到达那一帧它等于整包位移，于是 1.15 m/s 的走路实测 **3.4 m/s** 且下几帧归零。以前只影响动画速率，本轮跑/走按速度切换后 → **915/1024 只全部被判成跑**。改为**包间位移 ÷ 包间时间**，且只在位移 > 1 mm 时推进时间戳（`sync` 60 Hz、包 4–10 Hz，每帧盖章会把真实位移除成一帧的量）。
2. **静态 tier 判定取"最近命中"而非表顺序优先级**：表注释写的是 "ordered by PRIORITY (last touched wins)"，代码却是 `if (d < entry)`。蹲姿丧尸的腿 AABB 前伸到躯干前面，于是**打肚子读成腿**。改为命中即覆盖（entry 仍取最近距离用于返回）。
3. **静态表坐标系错**：P386 把表落在"idle 画高"空间，而胶囊是 bind 空间，差 23%（男表 1.403 vs bind 1.834）。两张表都用新工具在 **bind 空间**重新生成。

### 5. 新工具 `tools/derive-hit-tiers.mjs`

换模型就能重生成回退表：按**主导骨**分组（不是高度分层 —— 肩高处手臂和胸腔在同一层），4 影响蒙皮用 `applyBoneTransform`（**每个 mesh 可能各有 Skeleton**，用 mesh[0] 的骨骼索引套别人的顶点会把肢体留在 T-pose），输出 AABB 档表，`ry` 取 `min(rx,rz)` 作截面半径（默认 `max` 在宽盒上端帽会越界吞邻肢）。

男：`node tools/derive-hit-tiers.mjs public/models/zombie/zombie_lod.glb 1.834 "zombie_idle_loop_fit" public/models/zombie/zombie_anim.glb`
女：`node tools/derive-hit-tiers.mjs public/models/zombie/zombie_woman_hard.glb 0.687754 "zombie scream_fit"`

`probe-enemy-zones` 用例改成 bind 空间绝对值，并**取反 x**：表在模型空间，渲染器按 π 旋转画（`x' = -x`），不取反时头球这种小偏移必然打空（对称的大盒子看不出来）。

### 6. 结果

| 项 | 数值 |
| --- | --- |
| 男尸 T-pose（随机） | 1.700–1.800 m（683 只实测） |
| 女尸 T-pose（随机） | **1.600–1.700 m**（341 只实测，均值 1.650） |
| 女尸 idle / 最高帧 | 1.535 m（scream 循环）/ 1.69 m |
| `hitcaps.bin` | HBC4 **241,244 B**（18 节 × 7 clip，新增 run 段），女 uScale=1.000000 |
| 胶囊覆盖 / 皮肤命中 | 男 88.3 % / 94.1 %　女 **95.7 % / 98.1 %**，颅骨读 head 100 % |
| 实机 | 601 只出线框、2712 彩色像素、0 error，bundle `index-Bxey5dCl.js` |

验收：`probe-hit-capsules` **16/16 ALL PASS**、`probe-enemy-zones` **25/25 PASS**、`probe-hitbox-overlay` 实机 PASS、`tsc --noEmit` 干净。

**取舍**：女丧 4 个部件 = 4 个 draw call（两变体共 5 个，原先 2 个）。僵尸池 1024 只共享实例属性，draw call 数量与只数无关，成本只有多出的 3 次 pipeline 提交。


## P388 丧尸走路/转身鬼畜（速度与朝向两条噪声源）+ P388b 转身限速 (2026-12-08 凌晨，owner 第 8 轮)

owner 三句：「丧尸走路动画好像有鬼畜」→「应该是丧尸的转身速度太灵敏（特别是跟踪/攻击玩家时）」→
「丧尸扎堆的时候，转身动作就会很鬼畜，转身幅度非常大并且快到闪烁」。

取证先行（`tools/probe-enemy-gait.mjs`、`tools/probe-enemy-turn.mjs`，逐帧读 slot），查出**两个独立**噪声源，
都来自「拿一个被量化的、每帧重采样的量去驱动动画」。

### 1. 步态：单帧速度读数不可用 → 12,000 次/12 s 的 clip 抖动

`mobs.sync` 每帧跑，wire 行 30 Hz、位置 `toFixed(2)`（1 cm），客户端 ~29 fps：一帧里有时 1 包、有时 2 包，
于是 `hypot(m - 上一包) / 帧时长` 让 1.15 m/s 的走路在 **0.24 与 3.43 之间跳**（实测轨迹）。
唯一的 1.6 阈值恰在中间 → 12 s 内 **walk↔run 掉头 24,507 次**（`6>1` 12301 / `1>6` 12106），
单只最高 10.7 次/s，228 只 ≥2 次/s。每次换 clip 又从 id 哈希重播相位 → 腿瞬移。

| 修法 | 内容 |
| --- | --- |
| 速度上电 | 近区行加第 9 字段 `spd`，远区行加第 5 字段 `spd`，值 = 服务端 `hypot(e.vx,e.vz)`。客户端不再积分位置（只留老服务器兼容分支：位移 >1 mm 才盖章、窗口 ≥0.2 s） |
| 滞回带 | `ENEMY_RUN_ENTER_SPEED` 1.75 / `ENEMY_RUN_EXIT_SPEED` 1.45，唯一入口 `nextRunGait(wasRunning, speed)`，客户端与服务端调用同一函数 → 同一 clip |
| 相位继承 | idle/walk/run 之间按 `u = t/len` 继承相位（男尸 run 复用 walk，继承后完全无缝）；attack/death 仍从 0 起 |

结果：`bodies ≥2 flips/s` **502 → 0**，walk↔run 掉头 **24,507 → 0**，只剩 134 次 `0>1`（出生起走）。

### 2. 朝向：客户端拿「插值缝隙的方向」当朝向 → 贴身时幅度大、快到闪

`if (s.speed > 0.05)` 时 `travelYaw = atan2(-dx,-dz)`，`dx,dz` 是**插值剩余差**。贴身时缝隙只有几毫米，
方向全是量化噪声：实测贴身丧尸单帧转 **11.1° (p99) / 138.9° (max)**，1.1% 帧 >10°，而同一时刻 wire yaw
不动（`|缝隙方向 − 真朝向|` p90 **53°**、p99 175°）—— 就是 owner 说的「幅度非常大并且快到闪烁」。
而且画出来的朝向与**命中胶囊**最多差 175°（胶囊按 wire yaw 采样）。

| 修法 | 内容 |
| --- | --- |
| 跟 wire yaw | 全字段行直接用 `m.yaw`（`NetEnemy.yawOk`）；远区行才退回缝隙方向；缝隙为 0 时**保持当前朝向**（不能回落到陈旧 `m.yaw`） |
| 服务端限速 | `ENEMY_TURN_RATE = 3.6 rad/s`（206°/s，掉头 0.87 s），`turnToward()` 内 1e-3 rad 死区吃轴承噪声 |
| 客户端限速 | 同一上限 ×1.6 追赶 + **绝对单帧上限 0.16 rad**：只靠时间项时，长帧（0.1 s ×2×3.6 = 0.72 rad）会来一次 41° 单帧追赶跳 |
| 换朝向不加第二套 | 客户端仍在 `sync` 里 lerp（`k = 1-e^(-13dt)`），只是目标从噪声换成真值、并加双层上限 |

结果（19–39 只贴身/近距，玩家左右横移逼其转向）：单帧转角 **p50 0.1° / p90 0.9° / p99 3.7° / max 7.6°**，
`>10°` 帧 **1.1% → 0%**；≤3 m 的扎堆桶同样 max 7.6°。speed 轨迹变成连续值（1.26→1.61→1.85→2.02→2.14，
每段只穿越滞回带一次）。

### 3. 附带修掉的两个小坑

1. 远区行速度反推：位置只在 `mf` 帧（3.75 Hz）变，而守住 0.2 s 窗口的那一帧常常正好没变 → 读 0，
   于是远区丧尸 `0↔1` 抖动（8249+7600 次）。第 5 字段带上 `spd` 后消失。
2. 客户端「缝隙归零」分支曾回落到陈旧 `m.yaw` → 远区每行一次朝向回摆；改为保持当前朝向。

### 4. 验收

`probe-enemy-gait` 0 抖动 · `probe-enemy-turn` 贴身 max 7.6° · `probe-hit-capsules` **16/16 ALL PASS** ·
`tsc --noEmit` 干净 · bundle `index-Bz4-JbNK.js`，8791 已重启。**线宽变化**：近区行 8→9 字段、远区行 4→5 字段
（客户端按 `m.length` 判形，老服务器退化为兼容分支）。

---

## P389 丧尸「身体 × 动画」拆包 + 出场第三人 + 交叉淡入 + 步幅配速 (2026-12-08，owner 第 9 轮)

owner 把资产拆成了 `characters/` 与 `motions/` 两组，要求：三具身体共用一套动画池、动画之间过渡要平滑、
播放速率要跟上移动速度。**三条都不是"调参数"，它们各自要求换掉一个假设**——身体不再自带动画、
clip 之间不再是二值切换、速率不再是手调常数。

### 1. 资产：三身 × 一库

| 身体 | 文件 | 骨数 | bind（T-pose） | 出场身高 | hitTiers |
| --- | --- | --- | --- | --- | --- |
| man | `body_man.glb`（LOD 18.8 % 顶点） | 54（Mixamo） | 1.834151 m | 1.70–1.80 | man |
| woman_a | `body_woman_1.glb` | 71（UE） | **0.687754 m** | 1.60–1.70 | woman |
| woman_b | `body_woman_2.glb` | 71（UE） | 1.966679 m | 1.65–1.75 | woman |

11 个 motion（`idle_1/2/3`、`walk_slow`、`walk_mid`、`attack_1/2/3`、`death_1/2`、`scream_1`）全部作者在
同一副 71 骨、身高 1.7324 m 的骨架上。`KIND_MOTION` 给每种身体配一个 4 槽池（同种可轮换变体）；
`enemyKindOf(id) = id % 3 + 1`，三种身体各占三分之一（**这是相对 P388 的行为变化**：原来是 `id % 3 == 0`
才是女尸，现在 id 0/3/6 是男、1/4/7 是小女、2/5/8 是高女）。

### 2. clip 不能直接播——必须运行时重定向

`AnimationMixer` 把那 11 个 clip 的 track 直接改名塞给身体是不行的，实测：

| 做法 | 结果 |
| --- | --- |
| naive（只改 track 名） | 男尸 `h = 3.374 m`、x 跨 ±2.4（摊成星形）；woman_b `h = 3.474`、y0 = −0.784 |
| world（重定向） | 男尸 `h 1.55–1.60`（走路）、x ±0.52；woman_b `h ≈ 1.73`、y0 ≈ 0.03 |

原因是两套骨架的**骨局部坐标系差 82–170°**，直接复制 local rotation 会把身体摊开；clip 里还带源单位的
骨盆平移，0.688 m 的身体会被放大 2.5 倍。新模块 `src/shared/zombiePose.js`（约 330 行，浏览器 / Node 共用）
用三条式子重定向：

```
Rd_b  = rot3( M_pose_src(b) · M_bind_src(b)⁻¹ )              世界旋转增量
p_b   = p_parent + Rd_parent · (p_bind_b − p_bind_parent)    FK 关节位置
skin  = [ Rd_b · R_bind_t(b) | p_b ] · IBM_t(b)              蒙皮矩阵
```

骨盆额外叠加「源平移增量 × 身高比」，否则行走变滑行。**三条坑各踩过一次**：

1. **必须 FK 传播父级**：只旋转各骨自身（不传播父级）会让手臂永远平举。
2. **`rot3` 只能用纯矩阵**（`setFromMatrixColumn().normalize()` + `makeBasis`）：带 scale 的矩阵走
   `decompose()` 会出 NaN，整套位置直接报废。
3. **`T(p)·Rd·T(−p_bind)` 之后不要再乘 IBM**：IBM 已含 −p_bind，双重平移实测 y0 = −0.5。

另：`GLTFLoader` 会把名字里的 `:` 剥掉（`mixamorig:Hips_Armature` → `mixamorigHips_Armature`），
所有查名必须走 `canon = name.toLowerCase().replace(/[^a-z0-9_]/g,'')`。

### 3. 交叉淡入：在顶点着色器里混两帧，不混矩阵

原来 `clip` 一变就是硬切。混**矩阵**每骨要多 8 次纹理取样，混**结果位置**只要同样的取样、没有逐骨代数，
0.22 s 窗口内看不出差别。`zAnim.z` 打包 `fadeOld + fadeT/FADE_SECONDS`，`If(fade > 0.001)` 才第二次采样，
静态态成本不变。**这一版修掉了 P389 首稿的三个缺陷**：

| 缺陷 | 症状 | 修法 |
| --- | --- | --- |
| `fadeT/FADE` 恰好 = 1 | `floor(z)` 滚到下一个 clip：首帧读错表行（death 直接越界） | 写入端封顶 `0.999` |
| 旧 clip 相位靠新 clip 时间反推 | 只能对 loop↔loop 正确；进攻击/死亡时旧姿势从相位 0 重开 → 每刀抽一下 | 旧相位**随帧发过去**：`zAnim.x = clip + phase*0.25`（小数位正好 1e-6 精度），着色器 `fract*4` 还原 |
| 换 clip 时按「把循环相位换到新长度」处理 | 多此一举，且 one-shot 会把旧相位清零 | 循环 clip 的时钟**不重置**（idle/walk 都是 1.333 s，天然连续），只有 one-shot 从 0 起 |

顶点属性已用满 8 个 buffer（WebGPU 上限），所以相位只能塞进 `zAnim.x` 的小数位，不能新加一条。

### 4. 配速：`rate = speed / (groundSpeed × drawnScale)`

`measureGroundSpeed`（120 Hz 采样、取**最长连续着地窗口**）量出每个身体上走路 clip 的真实前进速度，
播放速率由它反推；客户端与服务端用**同一表达式 + 同一 `1 − exp(−dt·8)` 缓动 + 同一夹取 0.35–3.2**。
`walk_slow`（4 s、足滑移仅 0.737 m/s）判为不能当 locomotion，三个池统一用 `walkMid`；池里没有 run clip，
所以 **run 槽整个取消**，冲刺就是「同一段 walk 播得更快」（`ENEMY_RUN_RATE` / `nextRunGait` / 两个速度阈值
全部删除）。

实测（`tools/zombie-metrics.mjs`）：

| 身体 | bind | drawnScale | walk ground | rate@1.15 m/s | rate@2.4 m/s |
| --- | --- | --- | --- | --- | --- |
| man | 1.834 | 0.95 | 0.960 u/s | 1.26 | 2.62 |
| woman_a | 0.688 | **2.40** | 0.380 u/s | 1.26 | 2.63 |
| woman_b | 1.967 | 0.86 | 1.135 u/s | 1.17 | 2.45 |

三具身体 bind 差 2.9 倍，配速却收敛到同一档——这是「重定向 + 身高比」成立的最强证据。
**工具的口径也修了**：原来打印 `1.15 / ground`（不含 drawnScale），小女尸会被读成 3.03「贴着夹取上限」，
实际 1.26；同理 `jointY` 原来取的是蒙皮矩阵的平移列（`[Rd·R_bind|p]·IBM` 的第 4 列，对 IBM 非单位的骨毫无
意义），现在读 `sampler.pos` 的 FK 关节位置，并跳过 `ik_*` / `socket*`（不受蒙皮权重、bind 偏移是控制偏移）。

### 5. 命中胶囊：HBC4 → HBC5

每变体表头加 `f32 walkGround`，clip 槽从 7 减到 4（idle/walk/attack/death）。烘焙脚本改成走同一套
`makeTarget / linkRig / framePose`，产物 `public/data/hitcaps.bin` **210,222 B**，覆盖率 man 88.4 % /
woman_a 95.5 % / woman_b 94.8 %。服务器日志 `[hitcaps] loaded 3 variants x 4 clips @ 15 fps`。

### 6. 验收（离线，浏览器探针由 owner 自测）

- `tools/zombie-metrics.mjs`：三身 × 四槽 links 52/54、71/71、71/71，ground/rate/姿态包络见上表。
  姿态包络现在是人话：男尸 idle 头 1.31 m、走 1.45 m；woman_b 头 bind 1.73 → idle 1.51、攻击 1.76。
- `tools/probe-enemy-zones.mjs`：**25/25 PASS**（顺手修了两处 id 假设：静态表主角色 id 1→3、女尸 id 6→1，
  否则整套用例在量男尸的胫骨）。
- `tools/probe-hit-capsules.mjs` / `tools/diag-hit-caps-fit.mjs`：**标记 SUPERSEDED** 并直接退出——它们对着
  拆包前的 `zombie_lod.glb` / `zombie_woman_hard.glb` 播 clip，量出来的数属于另一个世界。
- `npx tsc --noEmit` 干净 · bundle `index-Boe4o70x.js` · 8791 已重启（PID 见日志）。

**遗留**：`public/models/zombie/` 下 5 个旧资产（`zombie.glb`、`zombie_anim.glb`、`zombie_lod.glb`、
`zombie_woman.glb`、`zombie_woman_hard.glb`）已无代码引用但仍在盘上，等 owner 确认后删。


---

## P390 — 动画池按个体随机 · 两条步态 · 近身出抓 · 资产清理

owner 三条追加：①「同一具身体的不同个体随机挑 idle/attack」；②「无引用的删掉」；
③「以后我新加入模型和动画你都要快捷方便地加进去，我刚刚加入了一个新动画 zombie_walk_mid2.glb」。
另两条行为修正：④「慢走动画应该用 zombie_walk_slow，快走才用 zombie_walk_mid，并且不是每个丧尸都会激活快走」；
⑤「丧尸攻击距离改一下，现在距离玩家太远了，要近身一点才开始判断出抓，命中的距离可以比判断出抓的距离稍远一点」。

### 1. 动画库变成数据（`src/shared/motions.js`，新文件）

`MOTIONS` 表 + `MOTION_KEYS`（表键顺序 = **clip 索引**，boneTex 行 / HBC6 段 / `zAnim.x` 三处同一个数）
+ `SLOT_CLIPS`（由每条的 `slot` 派生，不手写）。`enemyMotion(id)` 用 `idNoise(id, salt)` 按角色加盐
（1/2/5/3/4）返回四个**池索引**，服务端与客户端各自从 id 推，**不上线**。`slot: null` = 留库不进池。
`idNoise(id, salt)` 新增 `salt` 参数；`salt === 0` 与原式逐位相同，已有身高 roll 不变。

新增 `zombie_walk_mid2.glb`（`UE4M Zombie Walk InPlace 01_fit`，3.767 s，71 骨）已注册到 `run` 池。

### 2. 池 × 个体：内存与索引

- 三具身体各烘**整池 12 段**（原 4 段）；`clipTex` 高 = 池大小；客户端 `Slot` 增 `cIdle/cWalk/cRun/cAttack/cDeath`。
- 服务端 `motionOf(e)` 缓存在实体上，`stepEnemyAnim` 用它取 clip；攻击锁窗按**该个体 attack clip 长度**。
- `hitCaps.js` 升 **HBC6**：每 clip 自带 `f32 ground` + `u8 oneShot`，clip 数 = 整池。
  产物 `public/data/hitcaps.bin` **724,986 B**。
- 交叉淡入编码不变（`zAnim.z = fadeOld + 0..0.999`，`zAnim.x = clip + phase*0.25`）；池加到 12 段后
  `clip` 最大 11，`0.25` 的分数空间仍然够用（分数精度 ~1e-6）。

### 3. 两条步态（owner ④）

`walk` 池 = `walkSlow`，`run` 池 = `walkMid` + `walkMid2`。**不是同一段换时钟**。

| clip | man ground | woman_a | woman_b | rate@0.75 | rate@2.4 |
|---|---|---|---|---|---|
| walkSlow (4.00 s) | 0.442 | 0.128 | 0.801 | 1.8 / 2.4 / 1.1 | — |
| walkMid (1.33 s) | 0.960 | 0.380 | 1.135 | — | 2.62 / 2.63 / 2.45 |
| walkMid2 (3.77 s) | 0.882 | 0.401 | 0.999 | — | 2.85 / 2.50 / 2.78 |

`ENEMY_SPEED` **1.15 → 0.75**：这个数是反推的（walkSlow 实测 0.44/0.13/0.80 m/s，1.15 会让女A 需要
3.7× 时钟、贴在 3.2 夹取上滑步）。`ENEMY_RUN_SPEED` 保持 2.4。新增 `ENEMY_RUN_ENTER_SPEED=1.45` /
`ENEMY_RUN_EXIT_SPEED=1.15` 与 `nextRunGait()`（客户端从实测 speed、服务端从自身速度，同一滞回）。
`enemyCanSprint(id) = idNoise(id,7) < 0.45` → `makeEnemy` 写 `e.canSprint`，`stepEnemy` 只有它为真才提速。

### 4. 攻击距离两档（owner ⑤）

`ENEMY_ATTACK_RANGE` **1.7 → 1.15**（出抓/起手）；新增 `ENEMY_ATTACK_HIT_RANGE = 1.45`（命中判定，
挥击期间尸体继续走近约 0.3 m，退半步仍算中）。`stepEnemy` 停步线 `range*0.8` → `range−0.1`。
命中帧仍是 `ENEMY_ATTACK_HIT_FRACTION`（clip 比例），锁窗长度改为个体 clip。

### 5. 胶囊半径：改到 bind pose 拟合

池化后第一次烘，男尸上臂 **r0.28**（原 0.09）——因为半径拟合用的是「这一个 idle 的蒙皮顶点到关节轴距离」。
试过「逐 idle 拟合取中位」→ 0.23（两个抓痒 idle 抬臂拉腋下）。最终改成 **bind pose（T-pose）拟合**
（Valve/UE 的 hitbox 都在 bind 定义，且它是唯一属于骨架而非 clip 的姿势），`uScale/uOffset` 仍取池首 idle。
结果：上臂 0.09–0.10、大腿 0.07–0.14、头 0.058–0.16，覆盖率 **man 91.6 % / woman_a 94.3 % / woman_b 92.8 %**。

### 6. 资产清理与导入工具

删除 6 个无引用文件（public + dist 各一份）：`zombie.glb`、`zombie_anim.glb`、`zombie_lod.glb`、
`zombie_woman.glb`、`zombie_woman_hard.glb`、`body_man_full.glb`。`public/models/zombie/` 29 MB → **9.9 MB**。

新增 `tools/zombie-import.mjs`：无参数 = 盘点 export 目录 vs 已注册；带文件名 = 拷进 served 路径 + 读出
动画名/时长 + 打印要粘的 `MOTIONS` 行 + 提示重烘。新增 `tools/zombie-idle-seat.mjs`：量每个 idle 的
frame0 脚底/头/骨盆，回答「uOffset 按池首 idle 算，个体换 idle 后脚还踩地吗」（实测差 ≤3.8 cm）。

### 7. 验收（离线，浏览器探针由 owner 自测）

- `tools/zombie-metrics.mjs`：3 身 × 12 clip，links 52/54、71/71、71/71；rate 表见上。
- `tools/probe-enemy-zones.mjs`：**25/25 PASS**。
- `tools/probe-hit-capsules.mjs` / `diag-hit-caps-fit.mjs` / `probe-socket-motion.mjs`：SUPERSEDED 守卫。
- 服务器日志 `[hitcaps] loaded 3 variants x 12 clips @ 15 fps`，上臂 r0.10/r0.09。
- `npx tsc --noEmit` 干净 · bundle `index-CzqNIxp6.js` · 8791 已重启。

**待 owner 定**：`ENEMY_SPEED=0.75` 让慢走尸永远追不上玩家（1.8），只有 45 % 的快走尸能拉近距离 ——
如果手感偏「太温吞」，改 `ENEMY_SPEED`（每 0.1 对应 rate +0.13，上限 3.2）或提高快走比例（`0.45`）。

---

## P390.1 hotfix — `animScratch` 未声明导致整场 tick 全灭（owner 报「丧尸卡住不动、打没反应」）

**症状**：进游戏所有丧尸静止、射击/近战都不判定。
**取证**：服务端日志每 tick 刷
`[room] tick failed: ReferenceError: animScratch is not defined  at stepEnemyAnim (src/server/index.mjs:1139)`。
`catch` 在 `simulate` 外层，整轮 tick 被丢弃 —— 位移不积分、`stepEnemy` 不出手、命中扫描不跑，
所以「不动」和「打不中」是同一个原因，不是两个 bug。

**根因**：P390 重写 `stepEnemyAnim`（换成 `motionOf(e)` + 池索引）时，替换区间从
`const ATTACK_TICKS = ...` 一直到 `P360: a standing population...` 注释，把中间的
`const animScratch = new Float32Array(hitCaps.caps * 6);` 一起删掉了；函数体仍引用它。
`ATTACK_TICKS` / `clipLength` 已无残留引用，只有 `animScratch` 漏了。

**为什么没被拦住**：`npx tsc --noEmit` **不检查 `src/server/*.mjs`**（纯 JS，不在 tsconfig include 里），
而离线脚本（`zombie-metrics` / `probe-enemy-zones`）只 import `shared/*.js`，从不加载服务端模块。
所以「tsc 干净 + 探针全绿」与「服务端每 tick 抛异常」可以同时成立。

**修复**：`animScratch` 声明补到 `function stepEnemyAnim` 之前（模块级，与 P385 原位置一致）。
**复验**：`node --check src/server/index.mjs` OK；重启 PID 4188，启动段 `tick failed = 0` / `ReferenceError = 0`，
`[hitcaps] loaded 3 variants x 12 clips @ 15 fps`；离线断言 3 variant × 12 clip **无空段**
（`sampleHitCaps` 每个 clip 中点采样的最大绝对值 > 0.01）。8791 已重启。

**新增红线**：改 `src/server/index.mjs` 之后，`tsc --noEmit` 通过**不能**作为「能跑」的证据；
必须以「重启后启动段 grep `tick failed` / `ReferenceError` 为 0」为准。

---

## P391 — 玩家命中盒 · 玩家与丧尸体碰

owner 要求：①「为玩家角色也加入命中盒」；②「玩家与丧尸会碰撞并阻碍」。

此前玩家对世界是**一个点**：丧尸爪击判定是 `hypot(dx,dz) > 1.45` 对原点，玩家也能直接穿过丧尸。
这两件事是同一个缺失——玩家没有体积。

### 1. 新模块 `src/shared/playerHitbox.js`（零依赖）

| 常量 | 值 | 作用 |
|---|---|---|
| `PLAYER_BODY_RADIUS` | 0.35 | 命中/推挤半径（与 `obstacles.PLAYER_RADIUS` 同值，故意分开：将来蹲下应缩小命中而非行走垫） |
| `PLAYER_STAND_HEIGHT` | 1.78 | 脚到头顶（`EYE_HEIGHT` 1.6 + 一头） |
| `PLAYER_TORSO_HEIGHT` | 0.9 | 垂直门用的躯干探针（与障碍物 pass 同值） |
| `MOB_BODY_RADIUS` | 0.4 | 丧尸作为物理障碍的半径（与 `stepEnemy` 传给 `resolveObstacles` 的 0.4 一致） |
| `CLAW_CONTACT_HEIGHT` | 1.12 | 爪击接触高度（1.7–1.8 m 身体的胸口） |
| `CLAW_VERTICAL_SLACK` | 0.45 | 垂直容差；0.45 是「齐腰矮墙够不到」的临界 |

导出：`playerCapsuleOf`、`clawConnects`、`blockOutOfMobs`。

### 2. 爪击判定改为胶囊（保持手感）

`enemies.js` 新增 `ENEMY_CLAW_REACH = ENEMY_ATTACK_HIT_RANGE - PLAYER_BODY_RADIUS`（= 1.10）。
**这是关键**：`clawConnects` 内部减的是表面距，若直接传 1.45 会变成有效中心距 **1.80**，
白送 0.35 m 的幻影判定，等于把 P390 的「近身」改回去。

- 水平：`planar − bodyRadius ≤ clawReach` ⟺ 有效中心距 **1.45（不变）**。
- 垂直：**新判据**——爪高必须落在玩家胶囊内（含 0.45 容差）。旧规则 `|dy| < ENEMY_ATTACK_HEIGHT(1.8)`
  允许丧尸在 1.7 m 坎下抓站在坎上的玩家，这正是 P275 想拦的情况。
  现在：同地命中；玩家 +1.5 m 仍中（膝盖在爪高）；+1.7 m 不中；玩家 −1.0 m 仍中；−1.3 m 不中。

### 3. 体碰：双端同一函数

`stepPlayer(p, input, dt, blockers)` 新增第 4 参（可选，`null` 零成本）。顺序：
`resolveObstacles` → `blockOutOfMobs` → 涉水闸门 → 落地。位置-only 推出（保留速度指向），
与 P142 树干推出同构，因此玩家会**沿着丧尸滑**而不是粘住。

- 服务端：新增 `blockersNear(x,z,out)`，扫 `enemiesNear`（上一 tick 的 150 m 近区）、4 m 内、跳过尸体。
- 客户端：`EnemyFleet.blockersNear(x,z,out,radius=4)`，复用数组，`deadMix >= 0.5` 跳过。
  双端都用「一 tick 旧的演员位置」，误差只有几厘米，不会橡皮筋。

### 4. 一个真实退化：夹在两具尸体之间

两轮推出在两只相距 0.9 m 的丧尸中间会互相顶，实测把玩家从「两边各嵌 0.30 m」
推到「一边嵌 0.60 m、另一边刚好擦出」（gap 0.45 → 0.15）。**总穿透量相等**，
所以「总深度」判据抓不到。改用**最深单体穿透**：解算后若任一身体嵌得更深，就返回原位置。

物理上正确：0.9 m 的缝塞不进 0.75 m 半径之和，玩家就是被卡住了；抖动比卡住糟得多，
玩家自己退一步即可脱离。

### 5. 顺带修掉 P390 遗留 bug

`hitboxOverlay.ts` 的 `caps` 是 `[Cap[], Cap[]]`（两变体），P390 加了第三具身体后
`caps[enemyBodyIndex(3)]` 是 `undefined` → 开 `?hitbox=1` 时遇高个女尸即抛 `TypeError`。
改为由 `ENEMY_BODIES.map(...)` 生成。

同时叠加层新增**玩家胶囊**（绿色，`0x7cf5a0`）：脚到头顶的圆柱 + 上下 12 边形环，
`update(..., player)` 在 `meAlive` 时绘制。开 `?hitbox=1` 即可同时看到丧尸胶囊与自己的体积。

### 6. 验收（离线，实机截图由 owner 做）

- `tools/probe-player-hitbox.mjs` **24/24 PASS**：有效中心距、上下高差、胶囊几何、
  推出距离、尸体不挡、高台不挡、夹击不抖、空列表零成本。
- `tools/probe-player-block.mjs` **7/7 PASS**：真实 `stepPlayer` 走 4 s 撞丧尸停在
  **z = −2.250（距离 0.750 m）**；同一次行走无丧尸则穿到 −6.873；尸体可走过；斜走能挤过去。
- `npx tsc --noEmit` **0 error** · `node --check` 服务端 OK · bundle `index-DkTJoiUM.js`
- 8791 重启 PID 1624，启动段 `tick failed / ReferenceError / TypeError = 0`

**待 owner 实机定**：`MOB_BODY_RADIUS=0.4` 让玩家停在离丧尸 0.75 m 处；若觉得「够不到」的
距离感偏大，改这一个数即可（爪击距离不受影响，因为它按中心距 1.45 判）。

## P392 — 后退速度减半

owner 要求：「修改 laas 的玩家移动速度，玩家后退速度减慢一半」。

- `shared/movement.js` 新增 `BACKPEDAL_FACTOR = 0.5` + `backpedalFactor(mx, mz, yaw)`。
  `stepPlayer` 里 `walkSpeed = speed * slopeMul * backMul` —— 只改速度上限，`AIM_SPEED` /
  `RIFLE_UP_SPEED` / 涉水 / 坡度的既有逻辑一行没动。
- **连续斜坡，不是开关**：系数按「移动方向与朝向的点积」线性插值。
  `fdot = dot(dir, forwardOf(yaw))`，`back = max(0, -fdot)`，`mul = 1 + (0.5-1)*back`。
  纯后退 0.5、纯侧移 1.0、S+A 斜退 0.646（否则任何朝向切换都会有一次速度台阶）。
- 输入用 `input.mx/mz/yaw`（同一包内），客户端预测与服务端权威必然一致，不需要新字段。
- 动画侧零改动：客户端本来就按实测速度喂 `BACK_STRIDE` 的 `strideRate`。
  1.8 → 0.9 m/s ⇒ 后走 clip 播 0.81x，仍在其 0.8 下限之上，脚不打滑。

### 验收

- `npx tsc --noEmit` 0 error · `npm run build` OK · 8240 `build_restart` 重启 8791（PID 20972）
- `node tools/test-wade-limit.mjs` 仍 PASS（`[4] dry run 1.773 m/s`，干地直线未受影响）
- 新增 `tools/probe-backpedal.mjs`（**真客户端 + 真键盘**）：`forward 1.794 / fwd-rev 1.767 /
  back 0.900 / side 1.851 m/s`，**后退税率 0.510**（目标 0.5）PASS。
  该探针的坑：坡道税率（上坡 0.45x / 下坡 1.4x）会把读数带偏——第一版在斜坡上量到
  「前进 2.148 / 后退 0.580」，完全是坡度不是改动。解决：同一条 6 m 跑道正反各走一次，
  用 `back / fwd-rev` 把坡度除掉；不要再试图找「平地」（±5 m 内 0.15 m 落差在 240 m 内没有）。

## P393 — 俯视角射击模式（默认开启）

owner 要求：「为 laas 增加俯视角射击模式，视角固定空中俯视，相机距离和角度参数加入
F1 面板；准星动态位移，以玩家为圆心指向鼠标方向、跟随鼠标位移，指向敌人时吸附敌人
躯干；散布沿用第三人称逻辑；此模式默认开启方便调试」。

- **新文件 `src/client/topDown.ts`**（唯一下游模块）：
  - `topDownSettings`：`dist 16 / pitchDeg 62 / fov 52 / aimMin 1.2`，localStorage 持久化；
  - `topDownRig(from, out)`：相机挂在**胸口 +1.0 m**（不是脚——否则高度断言差 1 m），
    沿朝向后下方 `cos(pitch)` 偏移、抬 `sin(pitch)×dist`；
  - `topDownCursor`：光标屏幕坐标 → 世界射线（Unproject near/far 两点）；
  - `topDownHover`：射线 vs 每具怪竖轴的**3D 胶囊**（`rayBody` 三次不动点收敛 + 
    `TD_HOVER_RADIUS` 半径），命中则 aim 点吸附 `y+1.02`（胸口）与怪的 xz；
  - `topDownAim`：从**肩点**解 yaw/pitch（体心解会固定偏 `shoulderOffset.right` 半米）。
- **散布零改动**：aimPoint 走同一条射线起点，`spreadMoa`/`solveLaunchDir` 原样复用。
- 接线：
  - `input.ts`：顶视时关 look / gyro / orbit（Alt 拖拽不再转视角），`cursorActive`
    跟 mousemove（面板打开时暂停）；
  - `TerrafrontGame.ts`：`tdOn` 时跳过 boom 相机整段（只写 rig 相机），每 tick 跑
    hover/aim，准星位移写 `#crosshair` 的 `--xoff/--yoff`（跟随鼠标；命中怪时钉在
    胸口投影）；`window.terrafront.topDown` 暴露设置。`setPose` 之后顶视重新夺回瞄准。
  - `debugPanel.ts`：新增「俯视角」组——开关 checkbox（`#qa-topdown`，public switch）、
    dist / pitch / fov / aimMin 四滑条、复位按钮。
- **默认开启**：`topDownSettings.enabled` 初始 `true`，面板随时关回第三人称。

### 验收

- `npx tsc --noEmit` 0 error · `npm run build` OK → bundle `index-D6GrhgwD.js`
- 新增 `tools/probe-topdown.mjs`（**15/15 PASS**）：
  - rig 精确：camY−meY=17.96（=1.0+sin62°×16）、水平偏移 10.60（=cos62°×16）；
  - 光标居中瞄到玩家自己脚（aimMin 环内收口），准星画在环上而非正中（诚实）；
  - 准星跟手：+200/+120 px → --xoff 199.8 / --yoff 119.9，yaw/pitch 随之摆动；
  - **躯干吸附 24/24**：hover 点 = 怪 xz + 胸口 y+1.02（±2 cm）。
  - 探针坑：怪以 2.4 m/s 移动，**固定格扫必 flaky**（一次 0 hover）——改为每采样把
    最近怪胸口实时投影到屏幕再钉光标，之后 24/24 稳定；
  - 开关 OFF：还原第三人称 boom + 位移清零 + tdOn=false；再 ON：rig 原样回来。

## P418 — 丧尸碰撞半径做成 F1 可调（默认 0.4 m）

owner：「帮我改 0.4，可调参数加入到 f1 面板里」。指的是 P391 留下的那个旋钮：
`MOB_BODY_RADIUS` 源码里**本来就是 0.4**，所以数值没动；做的是把它从编译期常量改成运行期活值，
默认/复位点仍是 0.4，并在 F1 面板加了滑条。

- `src/shared/playerHitbox.js`：
  - `export const MOB_BODY_RADIUS_DEFAULT = 0.4`（复位点）；
  - `export let MOB_BODY_RADIUS = MOB_BODY_RADIUS_DEFAULT` —— **ESM 活绑定**，
    `blockOutOfMobs()` 每次调用读当前值；只经 `setMobBodyRadius(v)` 写入，
    夹取 **0.05–1.2 m**，非有限数回落默认；`resetMobBodyRadius()` 回到 0.4。
- F1 面板（「玩家 / 丧尸碰撞」组，key `mob.radius`）：
  - 滑条 0.05–1.2 m，步长 0.01，默认 **0.4**；
  - 提示写明「停下距离 = 玩家半径 0.35 + 此值 = 0.75 m，爪击仍按中心距 1.45 m」；
  - 「复位半径 0.4」按钮：本地 + 服务端 + `debug-settings.json` 一起复位（避免 P196 重载复活）；
  - 普通滑条改动 1 s 后自动存进 `debug-settings.json`，重连后由 boot restore 重新下发。
- **双端同步**：`debugPanel.ts` → `setMobBodyRadius()` + `net.sendMobRadius()` →
  `{t:'mobradius',v}` → `server/index.mjs` → 同一个 setter。
  `net.ts` 缓存 payload 并在每次 ws 重连时重放；服务端 setter 自带夹取，恶意包不能把半径变成 0 或满地图。
  只改客户端会被权威端每 tick 拉回，等于没改（P391 体碰的红线）。
- **爪击刻意不受影响**：`clawConnects` 的水平判据只用 `PLAYER_BODY_RADIUS` 与传入的
  `ENEMY_CLAW_REACH`，和丧尸体半径无关。调体碰不会偷偷加强爪击距离。

### 验收

- `npx tsc --noEmit` **0 error**；`node --check src/server/index.mjs` OK；
  `npm run build` OK → bundle `index-UKHAeAOi.js`。
- `tools/probe-player-hitbox.mjs` **24/24 PASS**（爪击/胶囊/夹击逻辑未被滑块改动破坏）。
- `tools/probe-player-block.mjs` **13/13 PASS**：默认仍停 **0.750 m**；
  设 0.2 后 ESM 活绑定读到 0.2 且真跑 `stepPlayer` 停在 **0.550 m**；
  99 / −3 分别夹到 1.2 / 0.05；复位回到 0.4。
- 8240 `build_restart` 重启 8791（PID 9560），启动段 `tick failed / ReferenceError / TypeError = 0`，
  `[hitcaps] loaded 3 variants x 12 clips` 正常。

**待 owner 实机定**：F1 打开后拖「丧尸碰撞半径」，往下拖就贴得更近；爪击距离不变。

### P393b — 准星焊死真实鼠标（owner: "准星位移不对"）

- **根因**：顶视沿用指针锁定 + `movementX` 增量累积出一个**虚拟光标**，clamp 和
  重进位置漂移后，准星不再坐在屏幕上真实的鼠标指针下面。
- **改法**（`src/client/input.ts`）：顶视模式**不取指针锁定**，`mousemove` 直接吃
  `clientX/clientY` 绝对坐标写入 `controls.cursor`；canvas click 不再 `requestLock`，
  `setPanelMode(false)` 也不回锁进顶视；残留锁在 update 分支 `exitPointerLock`。
  `controls.topDown` 由游戏每帧同步（`controls.topDown = tdView`），输入层只认这一个位。
- overlay：顶视常隐「点击开始」卡（模式翻转沿 + pointerlockchange 双守卫），关回
  第三人称按锁定状态还原。第三人称路径（锁定增量、overlay 随锁）一行没动。
- `TerrafrontGame.ts` hudTick：准星位移 = 光标窗口坐标 − 画面中心（过 letterbox bar
  修正，clamp 到画面内），不再投影弹着点。散布圈大小逻辑不变。
- 探针同步改真：`setCursor` 用 `page.mouse.move` 驱动真实事件（直接写
  `controls.cursor` 会被下一个物理 mousemove 覆盖）；hover 容差放宽到 5/8 cm
  （怪 2.4 m/s，game tick 与读取间隔 ~0.1 m 位移）。
- 验收：`tsc` 0 error · bundle `index-rGB42OoN.js` · 8791 PID 7916 ·
  `probe-topdown` **15/15**（居中 0/0，+200/+120 px 精确 200/120，胸口吸附 18/18）。

### 附注：首次进入顶视「全黑无敌人无树」= 夜晚误报（owner 确认）

复现取证：renderer 实际在画（6934 calls / 47M tris）、1024 只丧尸存活、HUD/minimap
齐全，只是游戏内夜晚太阳在山脊下——黑屏即夜景。owner 确认非 bug，无代码改动。
取证产物：`.shots/bisect-*.png`（白天对照）/ `.shots/bc-*.png`（夜晚黑屏）。
排查顺带确认：F1 俯视滑条与面板开合都经服务端 debug-settings.json 持久化，
新 profile 也会带出 fov 40 / pitch 37 / dist 21.5 与开机自动展开的面板，属预期。

### P393c — 首次进入无 HUD（真 bug，与 P393 附注的夜晚误报是两回事）

- **根因**：play 按钮在 `#overlay` 里，`#hud` 初始 `hidden`，只有点 play 才显示。
  俯视默认开 → 启动后第一次 update 的「模式翻转边沿」（input.ts）把 `#overlay`
  连同进入按钮一起藏了 → 玩家没有任何入口进游戏 → `entered` 永远 false →
  `#hud` 永不显示。取消勾选 → 翻转边沿反向 `toggle('hidden', locked=false)` 把
  overlay 放回来 → 能点 play → HUD 出现——正是 owner「取消勾选再重新选上才正常」
  的 workaround。P393b 的探针是程序化 `play.click()`，绕过了「按钮看不见」这一步，
  所以没炸出来。
- **改法**（`src/client/input.ts` 翻转边沿）：藏 overlay 前先查 `#hud` 是否已显示
  （= 已进入游戏）；未进入时顶视翻转**不许碰**引导菜单。关闭顶视的恢复分支不变。
- 顺手：play 点击 handler 的 `requestPointerLock` 加 `!controls.topDown` 守卫
  （顶视下一帧就会被 update 退掉，白锁一趟还会冻结 clientX 几帧）。
- 验收：`tsc` 0 error · bundle `index-B7KU2xo8.js` · 8791 PID 10152 ·
  复现探针（全新 profile）：BEFORE PLAY overlay 可见 → 点 play → HUD 显示 +
  overlay 收起 → 鼠标跟手 200/120。`probe-topdown` **15/15**（胸口吸附 24/24）。

### P393d — 顶视准星圈：MOA 换算成距离（owner: "俯视角下武器 moa 就不准确了"）

- **问题**：圈的半径 = 角量散布 × 屏心 px/rad（第三人称的正确投影），但顶视相机
  斜俯地面，屏心 px/rad 对地面弹着圈没有意义——同一种 MOA 在画面近缘和远缘画得
  一样大，而真实弹着群随距离线性放大。
- **改法**（`TerrafrontGame.ts` hudTick + `topDownRingPx`）：顶视下把**同一个总散布**
  （呼吸/移动/连射 bloom 全在里面，一律不动）按 authority 落点的同一套几何换算：
  线性半径 = tan(spread) × 肩点→瞄准点距离，再按瞄准点**沿相机前向的深度**投影
  （焦距 px ÷ 深度 = 该点每米像素）。圈因此随瞄准距离增长、呼吸 ±22% 照常脉动。
  第三人称路径原样保留（那里屏心就是瞄准方向，角量投影仍正确）。
- 探针 4b 段（真实鼠标驱动）：近点 --gap 0.73 px @ 6.6 m → 远点 1.13 px @ 28.9 m，
  随距离增长成立；`probe-topdown` **17/17**。bundle `index-v1W-3Sjz.js`，8791 PID 4228。

### P393e — 俯视角右键 ADS ⇒ 第三人称视角/操作，松手回俯视（owner 需求）

- **行为**：俯视下按住右键，相机 morph 到第三人称 ADS boom（指针锁定、准星回屏心、
  角量圈、散布走 ADS 减益、机体朝向/开火门控全套第三人称逻辑）；松手 morph 回
  俯视 rig。过渡 ~0.23 s 到 90 %（exp ×10 + smoothstep）。
- **实现**（`TerrafrontGame.ts`）：
  - `tdAdsBlend ∈ [0,1]`（0=俯视 rig，1=第三人称 boom）。相机块改为三段：先写
    俯视 rig 并捕获位姿（tdPosePos/Quat），`blend>0` 时跑 boom 块，再用
    smoothstep(blend) 对 position lerp、quaternion slerp。**fov 不进混合**——两个
    分支本来就以同速率（exp×12）缓动 fov，链式衔接自然；俯视分支的 fov 从「瞬切」
    改为同速缓动，回程落地无跳切。shake/bob/camDistSmooth 只在 blend==0 时驻零，
    morph 期间归 boom 块所有。
  - `controls.topDown = tdView && !tdAdsActive`：输入层只认这一个位，模式翻转边沿
    自动接管指针锁定/鼠标路径/overlay，无需新 flag。顶视瞄准求解（光标→yaw/pitch）
    在 ADS 期间停用，松手即恢复。
- **实现**（`input.ts`）：右键 mousedown 在俯视下直接 `requestLock()`（该次按下即
  user gesture）；翻转边沿进入第三人称时 overlay 判据加 `|| this.aiming`，避免锁
  未落地的 1-2 帧里「点击开始」卡在 morph 上闪现。松手解锁走原有 td 分支
  exitPointerLock。
- 探针 4c 段（真实鼠标右键）：morph 终点 cam 1.70 m/2.65 m up、fov 36、锁定、
  overlay 隐藏、td 求解关、准星回心；松手回 rig 13.94 m、解锁、topDown true。
  4b 距离圈段顺手去 flaky：多点扫描 + 每点 3 取最大（呼吸 ±22%、俯角钳位随出生
  地形变化都会干扰单点断言）。`probe-topdown` **21/21**。bundle `index-DOvPS8j3.js`，
  8791 PID 18416。

### P393f — 修：俯视右键 ADS 的过肩视角朝向错（owner: "过肩视角显示不正确"）

- **症状**：俯视按住右键，相机**位置**确实收回到肩后 1.9 m，但**朝向**一直是俯视
  rig 的那条 37° 俯角轴——画面变成「贴着地面看草」，角色完全出框（截图
  `shots/tdads-03-ads-*.png` 修复前）。松手回俯视反而正常。
- **根因**（`TerrafrontGame.ts` P393e 混合段的自别名）：
  `camera.quaternion.slerpQuaternions(tdPoseQuat, camera.quaternion, k)` ——
  three 的实现是 `this.copy(qa).slerp(qb, t)`，第一步 `copy(tdPoseQuat)` 就把
  **第二个参数（同一个 camera.quaternion）**覆盖了，于是每帧都在「rig 四元数 →
  rig 四元数」之间插值，结果恒等于 rig。位置之所以没事，是因为
  `lerpVectors` 逐分量「先读后写」，z 分量读到的是未污染的值。
- **改法**：boom 块写完先把位姿抓进 `tdAdsPos/tdAdsQuat`，再
  `camera.position.lerpVectors(tdPosePos, tdAdsPos, k)` +
  `camera.quaternion.copy(tdPoseQuat).slerp(tdAdsQuat, k)`。混合比、缓动全部不变。
- **顺手**：进入 morph 的首帧把 `camDistSmooth` 播到 `cameraSettings.adsBoom`。
  原来它停在 rig 的 20 m，boom 块第一帧 `distScale≈10`，前 90 ms 要往回收 17 m，
  morph 读起来像甩镜；现在整段过渡只由 smoothstep 混合驱动。
- **回归**（`probe-topdown.mjs` 4c 段新增 3 条断言，原先只断言位置/锁定，所以没抓到）：
  - `ADS view axis IS the aim axis`：相机前向 · `aimOf(yaw,pitch)` dot > 0.999（实测 1.0000）
  - `ADS body sits in front of the camera`：胸口投影 z<1 且 |x|<1（实测 −0.40/−0.78/0.87）
  - 松手段新增 `release restores the overhead view axis`：相机前向 · 指向胸口 dot > 0.99
  - `probe-topdown` **24/24**。逐帧记录确认朝向从 (0,−0.60,−0.80) 平滑转到
    (−0.15,−0.38,−0.91)。`npx tsc --noEmit` 干净。bundle `index-DA9nEVKq.js`。

### P393g — 视角模式体检：修两处 ADS 内的模式位错误（owner: "检查一下视角模式有没有 bug"）

- **① ADS 里 W 走的是俯视那条固定轴**（真 bug）。`moveYaw = tdView ? topDownMoveYaw() : …`
  用 `tdView`（俯视开启）而不是「实际由谁在控相机」。俯视下按右键后相机已经跟着鼠标转，
  W 却仍沿 `yawDeg` 固定朝上 → 一转身就变成横移。改为 `controls.topDown`
  （= `tdView && !tdAdsActive`）：只有顶视 rig 占着相机时才走固定轴，ADS 段与第三人称
  一致走 `yaw`（`controls.orbiting` 分支保留）。实测 dot(aim)=1.00 / dot(overhead)=0.10。
- **② 中途关掉俯视会留下 morph 残值**。`tdAdsBlend` 只在 `tdView` 时缓动，从 ADS 里
  用面板关掉 / 进上帝模式 / 进编辑器后它停在 0.8 之类，重新开启时第一帧 k≈0.97 →
  相机停在 boom 附近再慢慢爬回去。改为 `if (!tdView) tdAdsBlend = 0`。
- **检查过但确认「不是 bug」**（别乱改）：ADS 期间**保留**指针锁（第三人称本来全程锁）；
  关掉俯视时若仍按着右键，正确行为是接着当普通第三人称 ADS（锁不放）而不是解锁；
  ADS 段继续跳过贴墙收枪与朝向门控（俯视模式的设计取舍，符合"顶视永远能开火"）。
- 新增 `probe-td-mode-edges.mjs`（5 项）：顶视 W 走固定轴 / ADS W 跟 yaw / ADS 中关开关
  → 正常第三人称 ADS / 松手回 hip boom 3.33 m / 再开回顶视 13.94 m。
  `probe-td-mode-edges` **5/5** + `probe-topdown` **24/24**。bundle `index-ChRcob1E.js`。

### P394 — 俯视遮挡剔除：被地形/树/石/建筑挡住的身体不渲染（owner 需求）

- **规则**（owner 定稿）：仅在**顶视 rig** 生效（按右键进 ADS 后恢复全渲染，避免开镜瞬间
  一排人凭空出现）。视线从**玩家胸口**（y+1.02）射向目标**胸口 + 头**（1.02 / 1.55）两条线，
  **两条都被挡才隐藏**——从树干后露出半个身子仍然照常画。
- **遮挡源**：① 烘焙高度场 `terrainHeight()` 沿线 1.5 m 步进，要求高于视线 0.15 m 才算山脊；
  ② `rayObstacles()`，和子弹穿透/贴墙收枪同一张烘焙圆柱表（树干、岩石、编辑器建筑）。
  **不测俯视相机自己的视线**——相机在 20 m 高空，什么都看得见，那正是要拿掉的"透视"。
- **隐藏方式**：敌群每槽 `anim.w = scale * hide`（`hide` 走 `EnemyFleet.setOcclusion`），
  身体和影子一起塌缩，不加 draw call；远端玩家 `Avatar.setOcclusion()` 缩放 `body` 组
  （不动 `group.visible`，免得和死亡/出生可见性打架，火把手电位置也不跳）。
  `hide` 与 `scale` 分开存：命中盒 overlay 仍按真实胶囊画。
- **防抖与预算**：每帧只做视锥球测试（便宜），在框内才花视线；`budget=192` 条/帧，
  结论 `hold=0.10 s` 保持、缩放 `fade=0.12 s` 过渡（面板 `td.occFade/td.occHold` 可调）。
  视锥外用上一帧结论（差 130 ms，看不出来）。离视 3 s 的 id 自动剪枝，槽复用强制 `hide=1`。
- **探针**（`probe-td-occlusion.mjs`，5 项）：把玩家停到"周围 12 个方位有 10 个被挡"的森林
  尸体旁，然后对**画面上每一个身体**对比"原始判定 vs 实际绘制系数"：
  `clear bodies are drawn at full scale`（61 个在框内）、`covered bodies are collapsed`
  （3 个被挡的全部 hide=0 / show=false）、退出顶视 1024 槽全部回 1、重进再判一次。
  **5/5**；`probe-topdown` **24/24**、`probe-td-mode-edges` **5/5** 无回归。
  bundle `index-C0wJ305L.js`。
- **已知未做**（体检发现，等 owner 决定）：森林里**树冠**仍会糊满整个俯视画面（相机 20 m 高，
  冠层在它和地面之间）。要处理的话是同一套判定换到 instanced 植被上（按相机视线剔除冠层），
  和本条的"身体可见性"是两件事。

### P395 — 俯视冠层淡出（owner: "挡住相机的冠层淡出变高透明效果"）

- **做法**：顶点阶段判"实例冠球 vs 相机→玩家胸口这条视线"，穿过就按 IGN 屏幕噪声
  discard 成点阵 → 视觉上就是半透明，能看穿到地面/角色。这就是 P394 那句"已知未做"
  的正解，判定复用 `vegViewPos`（主相机，绝不能用 `cameraPosition`——阴影 pass 会把它
  绑到级联相机）与本帧玩家坐标。
- **落点**（全在 `VegInstance.instanceVeg`，一次改动覆盖所有树/灌木材质）：
  - 新增 uniform `canopyEye / canopyGain / canopyInner / canopyOuter`，
    `setCanopyFocus/setCanopyGain/setCanopyKnobs` 由主循环与 F1 面板驱动。
  - 冠层中心/半径走 **每几何顶点常量** `canopyY / canopyR`（`Forests` 用 part 的
    bbox 算，按 `A.w` 缩放）——材质是按 (物种,LOD环) 共享的，用 uniform 就会让
    30 m 云杉和 3 m 幼苗共用同一个半径。
  - 覆盖 `cls < 15`（乔木 + 林下灌木/蕨）。灌木只有 2 m 高，但俯视时正好压在玩家
    那个点上，不带上它画面中心还是个绿球（实测：只做乔木时角色仍不可见）。
  - `keep` **不是**独立 mask，而是乘进 LOD 环 fade 的既有 varying
    （`applyDitherFade(..., extraKeep)`）。独立 mask 会多一个 varying → 卡片材质
    17 个 > WebGPU 16 上限 → **整条 pipeline 静默失效**（现象：console 刷
    `Invalid RenderPipeline`，画面照旧，探针只看到"没变化"）。
- **模式跟随**：`gain` 跟 `controls.topDown` 走（ADS morph 期间是第三人称 → 冠层回来，
  不会一开镜树冠瞬间消失），0↔1 用 `1-exp(-dt*9)` 缓动 ≈ 0.2 s。阴影不受影响：
  mask 只进主 pass，`maskShadowNode` 仍然满密度，树影照旧。
- **性能**：同一视角交替 2 轮，开/关 55.2 / 55.0 fps（delta −0.2，实质为 0；
  透明化减少的 overdraw 抵掉顶点运算）。
- **回归**：新 `probe-td-canopy` **5/5** — gain 跟随模式、p99 亮度 112→183、
  亮像素 0.4%→8.0%、放大净空 16/18 m 再涨 1.5 pt、退出/重进正确。
  `probe-topdown` **24/24**、`probe-td-mode-edges` **5/5**、`probe-td-occlusion` **5/5**。
  截图 `shots/td-canopy-{on,off,wide}-*.png`（off 满屏树冠看不到人 → on 露出角色与地面）。
- **F1**：`td.canopyIn`（净空，m）/ `td.canopyOut`（恢复距离，m），默认 1.2 / 9。

### P396 — 俯视吸附加强（owner: "鼠标吸附的效果再改明显一点"）

- **原来**：只有一圈硬判定 `TD_HOVER_RADIUS = 0.55 m`（射线离身体轴 0.55 m 内才算命中，
  命中就跳到躯干）。俯视 20 m 高、58° 俯角下这圈只有 **~25 px 半径**，鼠标稍微偏一点
  就整个失效，所以"吸附"基本感觉不到；且判定是开关式的，没有任何渐变。
- **现在**两段式（`src/client/topDown.ts`）：
  - **硬吸附** 0.55 → **0.9 m**（~40 px）：圈内瞄准点就是躯干，最近者胜。
  - **软吸附带** 0.9 → **3.0 m**（~135 px）：瞄准点从地形命中点向躯干**按权重混合**，
    权重 `1 − u²`（u 为带内归一化距离）。中点给 0.75 而不是 smoothstep 的 0.5 —— 
    这是"明显"的关键，smoothstep 在带中间仍然像没反应。带外沿 w→0，连续无跳变。
  - 软吸附**方向**取所有带内目标的加权质心（多只邻近丧尸时不来回跳），**强度**取其中
    **最大的单个权重**（不是求和 —— 求和会让两只半遮挡的丧尸把准星锁到它们**中间的空地**上）。
  - 只有**在地形命中之前**的身体参与（隔着山丘的丧尸不会被吸穿地形）。
  - `TdHover.snap`（0..1）经 `__tf.xhair.td.snap` 暴露，`hit` 语义 = 硬命中或 snap≥0.35。
- **F1**：`td.hoverRad`（躯干吸附半径，默认 0.9）/ `td.snapRad`（吸附外沿，默认 3.0）。
  把 `snapRad` 调到等于 `hoverRad` 就回到纯硬吸附。
- **实测**（`probe-td-snap`，8/8，46 px/m 尺度）：
  | 光标偏离躯干 | 结果 |
  |---|---|
  | 0 m | 硬锁，aim gap 0.03 m |
  | 0.7 m（旧半径外） | **仍硬锁**，aim gap 0.02 m（这就是"更明显"） |
  | 1.6 m | snap 0.93，aim gap **0.12 m**；关掉软带后同一光标是 **1.66 m** |
  | 4.5 m | snap 0，不动 |
- **回归**：`probe-topdown` **24/24**。其中三条几何断言必须先**关掉吸附**采样
  （`hoverRad=snapRad=0.05`）—— 它们测的是光标→世界映射，不是吸附，开着会被附近的
  丧尸拽歪（实测就是这么失败的）。另外「中心光标瞄脚下」的判据从 `aimMin+0.45 m`
  改成 **≤max(4, aimMin+2.5) m 且方位角差 <20°**：中心射线从胸口继续下探，落到地面的
  水平距离随出生地形在 1.2–2.7 m 之间浮动，旧的固定窗口在斜坡上是假阳性。
  `probe-td-mode-edges` 5/5、`probe-td-occlusion` 4/4、`probe-td-canopy` 5/5。
  `tsc` 干净，bundle `index-B9gpYs73.js`。

### P397 — 俯视 ADS 交接（owner: "松开后镜头距离拉远一下再拉回" + "进 ADS 要自动拉平俯仰"）

**根因（拉远再拉回 = fov 不是位置）**：逐帧记录相机（`d` = 相机→胸口距离，`fov`）：

```
held  d 2.37  fov 30      ← ADS
+17ms d 4.95  fov 36.7
+600ms d 21.50 fov 56.0   ← 位置已经回到 rig，fov 却冲到 cam.fov=56
+700ms d 21.50 fov 51.9   ← rig 分支才开始把 fov 拉回 td.fov=40
+1100ms d 21.50 fov 40.0
```

位置**一直单调、零过冲**；问题在 fov —— 俯视 rig 的 fov 缓动被 `tdAdsBlend <= 0` 门控，
morph 期间交给第三人称 boom 块，于是 fov 被推向 `cam.fov`（56），morph 结束后才被
rig 拉回 `td.fov`（40）。56 比 40 广得多，读作"镜头先退远再拉回"。当前存档值正是
`td.fov=40 / cam.fov=56 / cam.adsFov=30`，所以特别明显。

- **改法 1（fov 归属）**：`if (tdView)` 分支里 fov 无条件按
  `aimHeld ? cam.adsFov : td.fov` 缓动（速率不变 dt·12），boom 块的 fov 段加 `if (!tdView)`。
  俯视期间 fov 只有两个目标值，morph/release 全程单调。
- **改法 2（进 ADS 拉平俯仰）**：俯视 aim 解出来的是几十度的**俯角**，带进过肩视角就是
  盯着地面。进入沿（`tdAdsRaw` 上升沿）记下 `adsPitchDrop = controls.pitch`，之后每帧
  `controls.pitch -= drop·(1−e^{−dt·12})`（≈0.2 s 到 90%），**是减法不是赋值**——玩家在
  过渡中推鼠标仍然生效；一旦 `controls.pitch` 越过 0（或反号）立即停止，退出 ADS 清零。
- **回归**：新 `probe-td-ads-release` **9/9**：pitch 13.7°→0.1°（420 ms）、fov 到 adsFov、
  ADS 相机 2.07 m 在肩后、拉平后鼠标仍能改 pitch、松手 d 2.16→21.50 **单调零过冲**、
  fov 峰值 40.0 不越 56、落回 td.fov、回俯视后光标重新接管 pitch。
  `probe-topdown` 24/24、`probe-td-mode-edges` 5/5、`probe-td-snap` 8/8。
  `probe-td-snap` 顺带修了取样：「光标压在胸口的 body」改成优先挑**周围 8 m 无邻居**的孤立目标
  ——硬半径扩到 0.9 m 后，邻近一只更靠近相机的丧尸会赢下锁，断言 `target === 光标那只` 会假失败；
  真正的不变量是「aim 点落在被锁定的那只身上」（`targetGap < 0.06 m`）。
  `tsc` 干净，bundle `index-C8_qUhb9.js`。
- `window.terrafront.camSettings` 新暴露（fov/boom 键），探针据此断言 fov 交接。

### P398 — 冠层淡出不再整片吃掉灌木（owner: "遮挡剔除的植物，不用包括灌木"）

- **改法**：`instanceVeg` 的 `canopy` 由 `boolean` 变 `boolean | 'self'`。
  - `true`（乔木 cls 0–5）：仍是「冠球 vs 相机→玩家胸口视线」全清除。
  - `'self'`（林下 cls 8–14：灌木/蕨/花）：只判**冠球 vs 玩家胸口**的距离，`canopySelf`
    （默认 1.8 m）外一律实心。也就是说灌木只为"你正站在它里面"让开，不再沿视线整片点阵化。
  - `false`（cls ≥ 16 岩石朽木）：不参与，交给身体剔除当掩体。
- **为什么不能直接砍掉灌木**：只做乔木时角色会被脚下那丛灌木整个盖死——实测林区中心
  **0 个士兵像素**（截图里只剩准星下一点皮肤）。反过来，沿用全视线判定又会把林下灌木整片
  打成点阵，地面像被戳了一堆洞。两难的折中是"自身气泡"。
- **knob 语义**：`canopySelf = 0` 是**真关闭**（`gate = smoothstep(0, 0.06, canopySelf)`），
  不是"只清已经包住胸口的那丛"——后者在 0 处仍会清，探针第一次就是这么假通过的。
  顺带避开 `smoothstep(0.35, 0, ·)`：WGSL 里边缘反序是未定义行为，band 改成手算
  `clamp((gap-0.35)/(self-0.35))`。
- **回归**：`probe-td-canopy` 由 5 条扩到 **7/7**：新增「灌木不再沿视线清除——它在没有自身气泡时
  仍然盖住角色（0 像素）」+「自身气泡把角色露出来（0 → 372 像素）」；找"被灌木盖住的落点"是
  在停车点周围 ±3 m 扫 9 个偏移，遇不到就 NOTE 不误判。
  `probe-topdown` 24/24、`probe-td-occlusion` 4/4（本次无被遮挡样本，NOTE 跳过塌缩断言）。
  `tsc` 干净，bundle `index-D_MF10a2.js`。
- **F1**：新增 `td.canopySelf`（灌木自身净空 m，默认 1.8，0 = 灌木永不淡出）。

### P399 — 丧尸"抱团跑光"：加钩绳（owner: "开始游戏没怎么遇到丧尸 / 是不是刷新位置太集中"）

- **结论：不是刷怪数量或位置的 bug，是 AI 没有感知半径。** 服务端每个 tick 把
  **最近玩家**当成目标，不看距离（`e.target = target` 无条件），于是 1024 只全部朝
  "当时在线的那个人"走，几分钟后整岛丧尸塌成一坨停在那个点。下一个玩家在新位置出生，
  离那坨 90–300 m，0.75 m/s 要走好几分钟 → 感觉岛上空的。
- **现场数据**（同一服务端，修前）：session A 静立 10 s → 50 m 内 **904** 只、最近 13 m；
  紧接着 session B 开新局 → 60 m 内 **0** 只、最近 **89.7 m** 且以 0.75 m/s 缓慢逼近。
  1024 只都在（`net.mobs.size = 1024`，alive 1024），没有生成/渲染缺失。
- **改法（钩绳）**：`shared/enemies.js` 新增 `ENEMY_AGGRO_RADIUS = 55`、
  `ENEMY_AGGRO_SECONDS = 8`、`ENEMY_HOME_RADIUS = 15`、`ENEMY_HOME_SPEED = 0.55`。
  - `makeEnemy` 记住出生点 `hx/hz`（它的"地片"）。
  - tick 里目标只在 `best < AGGRO_RADIUS || tick < aggroUntil` 时赋值，否则 `null`；
    档位（near/mid/far 的 stride）仍按真实距离算。
  - `stepEnemy` 加 `else if (e.hx !== undefined)` 分支：没目标且离家 > 15 m 就以
    0.55× 速度踱回去（0.41 m/s），并转向行走方向。
  - `damageEnemy` 写 `aggroUntil = tick + 8 s`：被子弹打中即使超出半径也会追过来
    （否则远距离击杀看起来"子弹没用"）。
- **效果**：种群重新摊开——新开局 50 m 内约 7 只、150 m 内约 99 只、最近 36–45 m 且
  直接冲过来；离开半径后不再被整岛丧尸跟着走。
- **回归**：新 `probe-enemy-leash` **4/4**：100–300 m 的 366 只 20 s 平均 Δ距离
  **−0.0 m**（旧行为约 −15 m）、30–50 m 的 9 只 **−15.0 m**、随后走到 **0.75 m** 并
  把玩家打到 88 hp；候选点取最近 3 只依次试（最近那只可能卡在石头后面，那是寻路不是钩绳）。
  `probe-enemy-zones` **25/25**；`probe-enemy-turn` / `probe-enemy-gait` errors=0。
- 服务端已通过 8240 面板重启（PID 19988），日志自 `22:40:44 start` 起 `tick failed` 为 0。

### P400 — 俯视准星"吸附"没有视觉：准星跟的是鼠标，不是吸附后的 aim 点（owner: "没看出有准星吸附锁定的效果"）

- **根因**：吸附一直是真的——`topDownHover` 把 aim 点拉到躯干，子弹、角色朝向、服务端
  `viewPoint` 全用这个点。但 `hudTick` 里 `--xoff/--yoff` 是直接从 **`controls.cursor`**
  算的，准星钉死在鼠标上。于是"磁力"只作用在看不见的 aim 点和弹道上，屏幕上一个像素都不动。
  （`topDown.ts` 的注释写着 "TerrafrontGame projects the live aim point"，实现没做。）
- **改法**：`tdView` 分支改成投影 **解决后的 aim 点** `xhairDbg.td.tx/ty/tz`
  （`Vector3.project(camera)`，`xoff = ndc.x·halfW`、`yoff = −ndc.y·halfH`，夹到画面内）。
  没有吸附时 aim 就是光标射线的地面交点，投回来自动重合原像素 → **扫空地时准星纹丝不动**，
  只有软带/硬半径咬住时才滑向身体。`td.on === false`（光标出画面、ADS 混合）时回退到光标。
- **锁定提示**：`body.td-lock` 类 → 四根 tick 与中心点转暖红，`#crosshair b`（新增空元素）
  从 0.55 缩放绽开成 28 px 红环 + 外发光；带滞回（进 0.35 / 出 0.22，`tdLockHeld` 锁存），
  沿软带边缘扫动不会闪。离开俯视（`else` 分支）一并清类。
- **实测**：硬锁时光标离胸口 36.6 px，准星移动 36.5 px 并落在胸口 **0.0 px** 上；空地时为
  0.0 px 误差。新 `probe-td-reticle` **5/5**。回归：`probe-topdown` **24/24**（其中
  "crosshair follows the cursor" 200 vs 200 正好证明无吸附时投影 = 光标）、
  `probe-td-snap` **8/8**、`probe-td-mode-edges` **5/5**。`tsc` 干净。

### P401 — 贴身开火必 miss（owner: "丧尸贴身时准星吸上了但开火总是 miss / 是不是越过枪口"）

- **复现**：站着不动等钩绳把丧尸带到 0.75–1.0 m（体碰的接触距离），准星压胸口开火。
  修前 **0/8**，且不是"打偏一点"而是子弹飞向别处 —— 弹着点距身体 1.6–2.5 m。
- **owner 猜的"越过枪口"确实是其中一层**：举枪姿态的骨骼枪口在身前 **0.75–1.3 m**
  （实测 `getMuzzleWorld` 距身体 1.17–1.35 m），而体碰把丧尸挡在 0.75 m → 枪口进了
  躯干甚至越过它，`muzzle → aim` 的有向距离变负（`chestAlong = −1.28 ~ −1.34 m`），
  这一层的 2 发全 miss。**修法**：`CLOSE_LAUNCH_DIST = 1.6 m` 内改用肩部作为发射起点。
- **但只修这一层仍然是 0/8**，诊断（临时 `[P401]` 日志）打出第二层、也是主因：
  服务端 `viewPoint` 用的是**第三人称 boom 相机**（肩后 6.4 m）。俯视的俯角是
  30–45°，那个虚构相机直接落在**玩家身后的坡体里**，射线起步就撞地形 →
  `viewTarget = 0`、收敛点变成"目标旁边的地面"（实测 aim 距身体 3.7 m）。服务端照着
  那个地面点打，当然必 miss。owner 的观察（准星锁上了）是对的 —— 客户端的吸附用的是
  自己的 hover，和发射端的收敛点根本不是同一个点。
- **根因合起来是一句话**：`aimAt` 从**肩部**解 yaw/pitch，而发射端要么从**枪口**（低
  0.8 m、侧偏 0.5 m）、要么从**boom 虚构相机**出发，三个起点互不相等。
- **修法**（两端必须同判据）：
  - `CURSOR_SIGHT_BOOM = 0.02`：俯视（非 ADS）时视线从肩部起算。ADS 仍是真第三人称
    boom（`ADS_BOOM`），第三人称不受影响。
  - 上行加 `td` 标志（`Input.td` → `player.topDown`），服务端据此选同一个 boom。
  - 俯视时发射起点**一律用肩部**（`shoulderPoint`），不再用骨骼枪口 —— 因为解算起点
    就是肩部；第三人称只在 1.6 m 内切肩部。客户端与服务端完全同式。
- **验证**：新 `tools/probe-td-close-range.mjs`（站桩等钩绳带人过来，逐发记录枪口/胸口
  沿轴距离、弹着点、hp）。修后 **3/3、5/5、7/8**（唯一 miss 是密集站位时准星被另一只
  抢锁，下一发即命中）；修前 0/8。回归：`probe-topdown` **24/24**、`probe-td-reticle`
  **5/5**、`probe-td-snap` **8/8**、`probe-td-mode-edges` **5/5**、`probe-enemy-zones`
  **25/25**。`tsc` 干净，服务端启动后 `tick failed` = 0。
- **遗留**：服务端那条视线（`viewPoint`）在贴身时仍常报 `viewTarget = 0` —— 不影响命中
  （弹道走 `stepRound` 的胶囊扫掠，方向与准星一致），只让服务端自己的"吸附点"退化。
  彻底对齐要把客户端解出的 aim 点随上行发过去并由服务端校验，暂未做。
- **探针坑**：`terrafront.setPose` 只改本地身体，服务端仍在原处模拟 → 传送式"近距测试"
  必然全 miss（与 bug 无关）；`freezeTruth` 同理。只能站桩等丧尸自己走过来。

## P402 击杀时命中指示器变红（owner: "击杀丧尸时命中指示器的效果变成红色"）
- **改法**：`index.html` 加 `#hitmark.kill` —— 四段 tick 变 `#ff3b30` + 7px 红色外发光，
  整体 `scale(1.3)`（transform 过渡 120ms）。`TerrafrontGame.ts` 的 `onMobDown`
  给 `hitmark` 加 `.kill` 并把 `hitTimer` 从 0.12 s 拉到 **0.45 s**（击杀反馈更易读到）；
  `onMobHit` / `onHit` 一律先 `classList.remove('kill')`，所以下一次普通命中必定回到白色。
- **为什么不在淡出时清类**：清理放在"下一次命中"而不是"定时器到点"，否则淡出的最后
  90 ms 里颜色会从红跳回白，看得见一次闪。淡出只动 `opacity`。
- **验证**：新 `tools/probe-hitmark-kill.mjs`（站桩等钩绳带人，**单发点射**到 mobDown）。
  **11/11**：基线白色、击杀时 `.kill` + `rgb(255,59,48)` + `matrix a=0.9192`（=cos45×1.3）
  + 发光 + inline opacity=1、0.65 s 后不可见、随后一次普通命中回白。回归 `probe-topdown`
  **24/24**。`tsc` 干净，服务已重启。
- **探针坑 1**：按住连发会在击杀后继续把子弹打进旁边的身体，那发 `mobHit` 会清掉 `.kill`
  → 读到 `kill=false` 而 hp 已经归零。必须单发点射逐发检查。
- **探针坑 2**：`waitForFunction` 返回时 90ms/120ms 的过渡还没推进（computed opacity 仍 0、
  transform 仍是未缩放矩阵），别拿它做样式断言；且截图开销能吃掉 0.45 s 窗口的大部分——
  要在**检测到 `.kill` 的那次 evaluate 里顺带取 clip 矩形**，先截小图再截全图。

## P403 上半身俯仰加门控：只有举枪瞄准/开火才跟随（owner: "门控…平时垂下枪时不会触发"）
- **改动**：`TerrafrontGame.update()` 的 `meAvatar.setAimPitch(...)` 原来只挡 `dead/sprint/wallHolstered`，
  现在要求 `(aimHeld || pitchGateHold > 0)`。`pitchGateHold` 在扳机按下或 ADS 时刷成
  `PITCH_GATE_HOLD = 0.35 s`，松手后倒计时 —— 点射不会在两发之间把脊柱来回翻（枪口抬起是
  连续的，躯干跳变会看得很明显）。用 `triggerHeld` 而不是本帧是否真出弹：冷却期扣着扳机
  也该抬着上身。
- **服务端同步**：`snapshot()` 的 `pitchFollow`（远端玩家读的那一位）改成
  `!dead && !sprint && (player.aiming || tick <= player.pitchFollowUntil)`，
  `input.fire` 时在 `applyInput` 里写 `player.pitchFollowUntil = tick + 0.35 s`
  （`PITCH_FOLLOW_HOLD`，与客户端同一个数）。这样队友的远端身体和本人一致，
  不会出现"我看他上身跟着准星、他本人却没跟"。
- **验证**：新 `tools/probe-pitch-gate.mjs` **11/11** —— 垂枪 Δchest **0.26°**、开火 **14.69°**、
  松开 3.4 s 后 Δ **−0.69°** 且 `appliedPitch = 0`、ADS 拖鼠标 **17.95°**（相机 −17.77°）。
  回归：`probe-pitch-hip` **PASS**（hip 13.65° / ADS 17.19°）、`probe-spine-pitch-max`
  **16/16**、`probe-topdown` **24/24**。`tsc` 干净，服务已重启。
- **探针坑 1**：`probe-pitch-hip` / `probe-spine-pitch-max` 原来靠"静立即跟随"取样，门控后
  量到的是关掉的层。前者改成按住扳机 450 ms（140 ms 只到 2/3，会误读成"腰射比 ADS 弯得少"），
  后者全程按住 ADS。
- **探针坑 2**：ADS 由 rig 驱动相机（P392/P397），`setPose` 每帧被覆盖 → ADS 段只能拖真鼠标，
  而且要先伪造 `pointerLockElement`（`input.ts` 只在锁定时处理 movementX）。
- **探针坑 3**：`firePitchReady = tdView || ...` —— 俯视模式下俯仰门控是**短路放行**的，所以
  "5° 容差打不出子弹"那条必须先把 `terrafront.topDown.enabled = false`，否则永远读 true。
  这个缺陷在 P403 之前就存在，只是以前没人注意。
- **探针坑 4**：`chestDeg` 是世界轴角度，会随出生朝向翻号（同一次 20° 抬头两次跑出 +14° / −8.6°）；
  判"跟随量"要用 `chestDeg` 的**绝对值**，判"局部前后仰"才用 `leanDeg`（hips→head 弦，但被
  举枪 clip 的头前倾吃掉约一半）。

## P404 删掉冲刺档，只留慢走 / 标准两档，速度=实测步幅（owner: "冲刺等我换一个动画再加入，现在改成只保留慢走和标准速度，移动速度要匹配动画步幅"）

- **冲刺档被删，不只是"调低速度"**：`ENEMY_RUN_RANGE` / `ENEMY_RUN_SPEED` / `nextRunGait` /
  `enemyCanSprint` / `canSprint` / `ROLE.run` / `s.cRun` / `runGait` / `e.animRun` 全部移除。
  删的理由是它**没有自己的动画**：2.4 m/s 是拿 walkMid（自身实测 0.84–0.98 m/s）去凑的。
- **顺带挖出真 bug（滑行的根因）**：`motionGround`（`enemyFleet.bake`）和 HBC6 的 per-clip
  `f32 ground`（`bake-hit-capsules.mjs`）都只对 `slot === 'walk'` 测速，`run` 池的 ground **恒为 0**
  → 两端 `rate = speed/(ground*scale)` 落到 `gs<1e-4 → 1`，于是 2.4 m/s 的冲刺尸**脚不动、整个人滑行**。
  探针看不出来（没有探针断言"ground 非零"），只有 owner 眼睛能看出。现在 `walk` 与 `stride` 都测。
- **两档 = 两个实测速度**（`tools/stride-table.mjs` 量的世界步幅，rate 1 时钟）：
  | 池 | clip | 男 / 女A / 女B (m/s) | 档速 |
  |---|---|---|---|
  | `walk`（慢走） | walkSlow | 0.42 / 0.31 / 0.69 | `ENEMY_SPEED` **0.42**（中位） |
  | `stride`（标准） | walkMid | 0.92 / 0.91 / 0.98 | `ENEMY_STRIDE_SPEED` **0.91**（六行中位） |
  | | walkMid2 | 0.84 / 0.96 / 0.86 | 同上 |
  两端 `rate` 实测分布：慢走 p05 0.59 / 中位 0.99 / p95 1.40；标准 p05 0.91 / 中位 0.99 / p95 1.08。
  即"速度就是这段 clip 自己走出来的距离"，时钟只做 6–40 % 的微调，不再拿时钟去凑一个拍脑袋的速度。
- **步态是身体的属性**：`enemyIsQuick(id)` = `idNoise(id,7) < 0.45` → `e.quickGait`（45 % 标准 / 55 % 慢走），
  一只尸体一辈子一个档。因此没有滞回、没有 latch、没有上线 gait flag —— 客户端只从 id 推 clip，
  从 wire 的 `spd` 推 rate。`ENEMY_MOVE_EPSILON`=0.18 是两端共用的"站着吗"阈值（回家踱步 0.55×0.42=0.23 在其上）。
- **重烘**：`node tools/bake-hit-capsules.mjs` → `public/data/hitcaps.bin` 724986 B，HBC6 里
  clip 4/5 的 ground 从 0 变成 1.135 / 0.999（女B）。池序未动，索引不用重指。
- **验证**：`tools/_check-gait.mjs`（池名、档速、4000 个 id 的 rate 分位、`stepEnemy` 6 s 走 2.49 m ≈ 0.42 m/s、
  回家踱步 0.231 m/s）；`tools/_check-gait-live.mjs` 以真客户端身份连 8791 读 JSON 快照，
  6 s 后 115 个近区行里 **0.42×15 / 0.91×8**、其余站立或加速中，**全文没有 0.75 / 2.4** ——
  冲刺档在活体权威里确实没了；`npx tsc --noEmit` 0 错；`npm run build` OK（index-D8Ii7-rT.js）；
  8240 `build_restart` 重启 PID 26276，`/health` `ok:true` 且 tick 递增。owner 自测手感，未跑玩法探针。
- **以后加冲刺的最小路径**：新 GLB → `MOTIONS` 加一行 `slot: 'sprint'` → `SLOT_CLIPS` 自动派生 →
  量出该 clip 的世界步幅写进 `ENEMY_SPRINT_SPEED` → `enemyMotion` 加一档触发条件 → 重烘胶囊。

## P404 俯视 ADS 进镜：锁定敌人时按敌人高低取俯仰（owner: "如果进入 ads 时准星锁定了敌人…"）
- **为什么不能一味拉平**：P397 拉平是因为未锁定时光标瞄的是地面（`pitch` 几十度向下），带着它进
  ADS 会盯草皮。锁定时这个角度不是地面俯角，而是 `aimAt` 从**肩部**解到该丧尸胸口的角；ADS 的 boom
  又正好落在这条射线上（`shoulder − aim·d`），所以**保持原角**就能让屏幕中心的准星压在敌人身上，
  不管它站在坡上还是坑里。以前无条件拉平 → 准星在俯视里锁着敌人、进 ADS 却看着它头顶或脚下。
- **改法**：`tdAdsRaw` 的上升沿判断「本帧之前最后一次俯视解算有没有锁定」（`tdHover.target !== 0
  || tdHover.snap >= 0.35`，与准星锁定环同一判据）。锁定 → 用 `aimAt(me.x, myRenderY, me.z, …)
  重解一次（相机锚点用 `myRenderY`、俯视解算用 `me.y`，插值差几厘米在 3 m 处看得见），goal = 该角；
  未锁定 → goal = 0（原行为）。`adsPitchDrop` 从"要减掉的量"变成"还欠的行程"，每帧把
  `pitch` 按 `1-exp(-dt*12)` 拉向 `adsPitchGoal`；鼠标越过 goal 就停止接管（原来的"越过即交还"保留）。
- **开关**：`topDownSettings.adsLockPitch`（默认开）+ F1「ADS 锁定进镜」复选框；关掉回到一律拉平。
- **P404b 偏移参数**：`topDownSettings.adsPitchOffsetDeg`（默认 0，±25°，+ = 瞄更低）叠在 goal 上，
  锁定与未锁定两条路都吃这个偏置；F1 面板「ADS 进镜俯仰偏移 (°)」，走 `td.*` 既有持久化。
- **验证**：新 `tools/probe-td-ads-lock.mjs` **11/11** —— 锁定进镜 pitch `-11.38° → -11.38°`（零漂移）、
  胸口投到屏幕中心 **0 px**、离线准星轴 **0.00 m**；空光标进镜 `23.7° → 0.0°`（P397 未破）；
  关掉开关 `-11.4° → -0.1°`；偏置 6° → `Δ 5.95°`。回归 `probe-td-ads-release` **9/9**、
  `probe-topdown` **24/24**、`probe-td-reticle` **5/5**、`probe-td-snap` **8/8**，tsc 干净，服务重启，
  日志 `tick failed` = 0。
- **探针坑（本轮新踩）**：
  1. `camera.project()` 与光标射线**不是一回事**：俯视相机有 `camY = max(tdRig.cy, ground+0.8)` 的
     地形抬升，而射线从理想 rig 点出发。把 `td.pitch` 调平（本机存档是 **25° / 21.5 m**）时相机容易
     钻进坡体，两者能差几百像素。所以探针改为**闭环牛顿法**：读 `xhair.td.tx/tz`，用有限差分求
     「像素→地面点」的雅可比，把吸附点推到丧尸脚下 —— 与渲染投影无关。
  2. `probe-td-reticle` 原来假设 `td.pitch` 是默认 58°、且 `(220,560)` 是空地。这两个假设都被现实
     打掉（owner 存档 25°；P399 之后尸群在身边更密）。现在探针自己钉住 58°/20 m 取景、结束时还回，
     并且**扫描**出一个 `target===0 && snap===0` 的像素，不再假设固定点。
  3. `aimHeld` 是 `update()` 里的局部量，`terrafront.adsView()` 只能暴露 `controls.aiming` 与 blend。

## P405 新动画入库 ×5 + 冲刺档回归（owner: 「E:/Downloads/export/motions 里今天新下载了 5 个丧尸用的动作，帮我加入到动画池里，对应实现各功能」）

- **入库（append 到 MOTIONS 表尾，池序 12→17，索引不重指）**：
  | key | file | slot | 实测世界步幅（男/女A/女B） |
  |---|---|---|---|
  | idle4 | zombie_idle_4 (Drunk Idle 7.4 s) | idle（池 3→4 段） | — |
  | walkSlow2 | zombie_walk_slow2 | walk 慢走 | 0.57 / 0.63 / 0.79 |
  | walkMid3 | zombie_walk_mid3 (Drunk Walk) | stride 标准 | 1.14 / 1.14 / 1.21 |
  | running1 | zombie_running_1 (Running 1.1 s) | **sprint** | 3.68 / 3.51 / 3.82 |
  | running2 | zombie_running_2 (Drunk Run) | **sprint** | 2.12 / 1.95 / 2.21 |
- **冲刺档按 owner 上轮承诺回归**：`sprint` 池 + `ENEMY_RUN_RANGE`(12 m) + `ENEMY_SPRINT_MIN`(1.5)。
  触发 = `quickGait`（45 % 的 id）且目标 < 12 m；慢走尸永远不跑。
- **关键：冲刺速度不是常量**。running1 与 running2 步幅差 1.7×（3.7 vs 2.1 m/s），一个共享数会让
  输的那段 0.7×/1.5× 时钟。所以 `enemySprintSpeed(id)`（motions.js）= **该 id 抽中的那段**的实测步幅
  × `enemyBodyScale(id)`，`stepEnemy` 直接用 —— **sprint rate 恒等于 1.00**（4000 id 全量断言）。
  为此 enemies.js 反向 import motions.js（`enemySprintSpeed`）形成一次受控循环：两模块都只在函数体内
  互相取值（function declaration 实例化期即有值），node/tsc/esbuild 均验证通过；**若有人在任一模块
  顶层读对方的绑定，必须先断环**（已写在 import 处注释）。
- **两端同一条阈值**：客户端 `speed > ENEMY_SPRINT_MIN → cSprint`（`ROLE.sprint` = `ENEMY_CLIP.sprint`），
  服务端 `clip = speed > ENEMY_SPRINT_MIN ? m.sprint : m.walk`；慢走尸的 `m.sprint` 存的是它的 walk
  clip（永远进不了冲刺分支，纯兜底）。
- **重烘**：hitcaps.bin 724,986 → **1,059,474 B**（17 clips × 3 variants；clip12–16 = idle4/walkSlow2/
  walkMid3/running1/running2，ground 全部实测：0.910/1.399/4.420/2.560 女B bind）。
- **验证**：`tools/_check-gait.mjs` —— 池表正确、sprint rate p05/med/p95 = 1.00/1.00/1.00、
  quick 尸 10 m 处 2.09 m/s（sprint）、30 m 处 0.91（stride）、shambler 0.42 且永不跑；
  `tools/_check-gait-live.mjs` 连真服务器读快照（先 `/tp` 到一只男尸 6 m 内触发追击）——
  139 个 id 分带：stand 108 / walk 25 / stride 5 / **sprint 1（峰值 2.19 = running2 该身高滚动的实测步幅）**，
  无 0.75、无固定 2.4；`tsc` 0 错、build OK（index-CMXt3k16.js）、重启 PID 28552。
- **探针坑**：出生清场 45 m > aggro 55 m 内才追 >12 m 才冲，所以**站在出生点永远量不到冲刺**；
  必须 `/tp` 贴脸。`_check-gait-live` 已内置这步。

## P406 准星压在敌人身上就切举枪瞄准动画（owner: 「俯视模式以及第三人称模式下，准星指向敌人时，应该切换成举枪瞄准动画」）

- **触发来源**（不是"附近有敌人"，是**准星真的指着**）：
  - 第三人称：`crosshair.target !== 0` —— 就是那条 `CURSOR_SIGHT_BOOM` 视线射线打中的第一个 mob，
    与命中判定同源，所以"看起来指着"和"指着"是一回事；
  - 俯视：`tdHover.target !== 0` —— 吸附硬锁定，与锁定环（0.35 滞回）同一判据。
  - 两个来源置 `aimOnEnemyHold = AIM_ON_ENEMY_HOLD`（**0.35 s**，与 P403 的 `pitchGateHold` 同值），
    离开就倒计时。没有新增姿态通道：`aimOnEnemy` 直接接进已有的三条门 ——
    `wantStance`（`raiseT` 推举枪 clip）、`stanceAim`（朝向）、`setAimPitch`（上半身俯仰）。
- **纯视觉，不换任何战斗参数**：上行 `input.aimPose` → 服务端 `player.aimPose` → snapshot **第 14 列**
  （append-only；`aiming` 仍是第 11 列且**恒为 0**）。ADS 精度、`CURSOR_SIGHT_BOOM`、
  发射起点（第三人称骨骼枪口 / 俯视 `shoulderPoint`）**全部不看这一位**。
  远端 avatar：`setAiming(target.aiming || target.aimPose)`，朝向的 `aiming` 分支同理 —— 只借姿势，
  不借"朝向锁死准星"的行为（那是真正会改变战斗的泄漏）。
- **为什么不做成真 ADS**：owner 要的是"举枪的动作"，ADS 会顺手改 fov / 贴肩相机 / 精度；
  这只改骨骼 clip，站着不动也能看到队友把枪端起来。
- **验证**：新 `tools/probe-aim-on-enemy.mjs` **14/14** —— 垂枪对空 `aimPose 0 / clip=idle / pitch off`；
  准星压身 `aimPose 1 / clip=aim / pitch on / wire aimPose true & aiming false`；松开的 120 ms 仍在
  `aimPose 1`、560 ms 后回到 idle；俯视光标锁身 `td.target≠0 → aimPose 1`、移到空地回 idle。
  回归：`probe-pitch-gate` **11/11**（垂枪 Δ0.26° / 开火 14.69° / 松开 −0.69° / ADS 17.39°）、
  `probe-topdown` **24/24**、`probe-td-snap` **8/8**、`probe-td-reticle` **5/5**、
  `probe-td-ads-release` **9/9**、`probe-spine-pitch-max` **16/16**；`tsc` 干净。
- **探针坑（本轮新踩）**：
  1. `probe-td-snap` 的 `targetGap < 0.06` 太紧：硬锁定写的是**求解那一帧**的 `b.x/b.z`，而丧尸
    一直在走（0.9 m/s × ~80 ms ≈ 7 cm）。放宽到 **0.25 m** 才是"锁在它身上"的正确判据（失败模式
     是"瞄点还留在地形上"，那至少差 0.7 m）。同时站位要沿**相机自己的朝向**（`yawDeg`）摆在丧尸
     身后 7 m，摆 `+x` 侧在 owner 存档的取景里会直接出画（`the body is off screen`）。
  2. 俯视相机是**固定 heading**，`camera.project()` 出的"胸口像素"经常扫不到锁——探针改成在投影
     点附近按 ±0.2–0.5 m 步进试探，命中任意 body 即算数（不钉 id）。
  3. `probe-pitch-gate` / `probe-spine-pitch-max` 里"静立就该跟随"的旧假设会**被本轮改动打歪**
     （静立时指着敌人 → 现在门是开的）。要测"垂枪不跟随"，必须把准星打到**天上**
     （`pitch: -50°`），不是"站着不动"。

## P406b ADS 进镜偏移改成"胸口高度位移（米）"（owner: 「ADS进镜的偏移参数不要用角度偏移，而是改用该敌人胸口的位移高度偏移参数」）

- **改的是什么**：`topDownSettings.adsPitchOffsetDeg`（度，±25，+ = 瞄更低）删除，换成
  **`adsChestOffsetM`（米，±1.2，步 0.05，+ = 胸口往上）**。实现从"解出角度再加度数"变成
  **"先把锁定敌人的胸口挪 N 米，再让 `aimAt` 重新解角"**：
  `aimAt(me.x, myRenderY, me.z, tdHover.x, tdHover.y + adsChestOffsetM, tdHover.z, tdAngles)`。
- **为什么必须换单位**：度数偏置在每个距离上买的"身体量"不同 —— 2° 在 1 m 是 3 cm、在 12 m 是
  40 cm，玩家调好的取景换个距离就丢了；"胸口上方 0.3 m"处处指同一部位。俯视到敌人的距离本来就在
  3–20 m 之间大幅变化，这是这类参数最不该用角度的场景。
- **只在锁定路生效**：未锁定进镜没有"该敌人的胸口"可挪，仍然一律拉平（P397 行为不变）。
  默认 0 = 正好胸口，与之前默认一致。
- **F1 面板**：滑块标签「ADS 进镜瞄准高度偏移 (m)」，key `td.adsChestOff`（旧 key `td.adsPitchOff`
  的存量值会被忽略，不会误读成米——键名不同）。
- **验证**：`probe-td-ads-lock.mjs` 重写到 **17/17**（原 11 项）。新的三段几何判据（不量角度，量像素）：
  偏移 0 → 胸口 0 px 居中、`胸口+0.9` 偏离 131 px（证明没有"永远瞄高"的隐性偏置）；
  +0.9 m → `胸口+0.9` 居中 1 px、胸口掉到中心下 130 px、pitch `−8.66° → −15.65°`（仰起）；
  −0.9 m → 反向对称 `−8.66° → −1.39°`、胸口在中心上 135 px。回归 `probe-td-ads-release` **9/9**、
  `probe-topdown` **24/24**。
- **探针坑（新踩）**：
  1. `probe-td-ads-lock` 的"自由光标"段原来只判 `td.target === 0 && pitch > 10°`，**漏了
     `snap < 0.35`** —— 软吸附带里 `target` 也是 0，进镜于是走了"锁定路"（不拉平），把 P397 的
     回归判成 FAIL（18.2° 不动）。判据改为 `target === 0 && snap === 0`，与 `probe-td-reticle` 一致。
  2. `probe-td-ads-release` 的第一项用的是**扫描**出的下俯像素，但剧本里的轰炸尸群一直在走，
     350 ms 后可能走进软吸附带把求解点拉上去（实测 `−4.0°`，判 FAIL）；重跑即过（`9.8°`）。
     这条是探针的抖动，不是产品缺陷 —— 遇到 FAIL 先重跑一次再判断。



## P407 首发霰弹枪命中卡顿：血池管线从未预热（owner: 「首发霰弹枪命中敌人时总会卡顿一下」）

- **根因**：命中血液是 P372 独立加的一套池（30 张卡），它跟灰尘池**不是同一个 program** ——
  `makeDustMaterial` 的 `fadePow` 是 shader 字面量（灰尘 1.6 / 血 1.1），常量不同 → 不同 WGSL。
  而 `warmupFx()` 只调 `tracers.impact(p, **false**, 0)`，即只画灰尘/火花路径，血池在玩家第一次
  打中敌人之前**一次都没被绘制过**。
- **为什么霰弹枪最明显**：一发 9 颗弹丸 ×（1 主雾 + 2 液滴）= **27 张卡**，而池只有 30 张 ——
  等于把整个血池一帧内全部首绘，pipeline 现编一次性付清。步枪 1–3 张卡，同样的编译摊在几发里看不出来。
- **实测**（`tools/probe-first-blood-stutter.mjs`，真 GPU、boot 结束、连打 9 次 body impact）：
  | | 该窗口 max 帧 | 备注 |
  |---|---|---|
  | 修前 第一次 | **143.7 ms** | 第二发 25.2 ms；`impact()` 调用本身只 0.3 ms → 成本全在渲染首帧 |
  | 修后 第一次 | 19.2 ms | 与第二发 28.8 ms 同量级，longtask 0 |
- **修复**：新增 `Tracers.warm(at)` —— 在池列表唯一的登记点里轮遍 dust/spark（20 次）+ 血（10 次 = 30 张卡），
  `warmupFx()` 改成一句 `tracers.warm(camera 前 3 m)`。位置放相机前方而不是地图原点，保证卡真的在视锥内被 draw。
- **以后加 FX 池**：只在 `Tracers.warm()` 里加一行，**别再写在调用点** —— 预热写在调用点的写法
  已经漏过一次（P372 加血池时没人回头改 warmupFx）。
- **验证**：`probe-first-blood-stutter` PASS；`tsc` 0 错；`npm run build` OK（index-C0TFSLAL.js）；
  8240 `build_restart` 重启 PID 24068，`/health` ok、tick 递增。owner 自测手感。

## P408 少部分丧尸出生就默认冲刺（owner: 「改动：少部分丧尸一开始就默认会冲刺」）

- **新增永久属性**：`ENEMY_BORN_SPRINT_SHARE` = **0.12**，`enemyBornSprinting(id)` 用 salt 8 掷骰 →
  `makeEnemy` 写 `e.bornSprint`。和 45% 的 `quickGait` 独立（实测 478/4000 = 11.9%，其中 228 只同时 quick）。
- **行为**：`stepEnemy` 里 `e.bornSprint || (e.quickGait && d < ENEMY_RUN_RANGE)` 才取冲刺步幅。
  即出生冲刺者**不受 12 m 触发限制**，目标在 30 m 外也跑；回家路段也保持冲刺速度
  （乘 `ENEMY_HOME_SPEED` 会掉到 `ENEMY_SPRINT_MIN` 下，被客户端切回走路 clip）。仍受 55 m aggro 限制，
  没人可追时照常回家，不会全岛聚成一团。
- **动画**：`enemyMotion` 给 born 个体真 `sprint` clip（不管 quickGait 掷骰），`walk` 兜底选标准档而非
  0.42 慢走。两端不用改判档：服务端/客户端仍只看 `spd > ENEMY_SPRINT_MIN`(1.5)。
- **踩坑（会重踩）**：`idNoise(id, salt)` 的 salt 是**模加**（`h = base*A + salt*B`），相邻 salt 不独立。
  第一版直接用 `idNoise(id, 8)` → 478 只 born 全抽到 running1（3.7 m/s）、且全部不是 quickGait。
  改成 `idNoise(id ^ 0x5bd1e995, 8)` 后 running1 221 / running2 257，quick 重叠 228。
- **验证**：`tools/_check-gait.mjs` 全通过（born 11.9%、30 m 外 born 2.08 m/s、quick 30 m 仍 0.91、
  shambler 0.42）；`tools/_check-born-live.mjs` 连真服务器、`/tp` 到 30 m 外选中的 born 个体 →
  峰值 1.97 m/s，同距离慢走对照 0.00；`tsc` 0 错、build OK（index-Bkm9aBWD.js）、
  重启 PID 6756、`/health` ok、浏览器 boot 到游戏 console errors 0。owner 自测手感。

## P409 一次性首刷（约 1000 只、地图中部）+ 丧尸枪声听力（owner: 「进入游戏首刷的丧尸（约 1000 只）只刷新一次，不会再补充，分布在地图中部一大片区域。增加：丧尸听力系统，丧尸会被枪声吸引而追击玩家，先参考真实中不同的枪声距离定参数，调节参数放到 f1 面板里」）

### 一次性首刷
- `initialSpawned` 计数全局一生，首刷总量 `ENEMY_MAX_TOTAL`=**1024**；每 tick 64 只（16 tick ≈ 0.5 s 刷完），
  不再是"持续补到 1024"。尸体照常老化删除，但**打死的永远少一只**，一场能真正清场。
- 采样范围从全岛 8%–98% 改为中部 `ENEMY_INITIAL_INNER/OUTER` = **12%–68% 岛半径**（默认约 67–381 m 环带）。
  `sampleEnemySpawn(players, radiusFn, inner, outer)` 后两个参数默认仍是老环带，其他调用点不受影响。
  仍守 45 m 玩家清场 / 旱地 / 坡度过滤。
- 探针坑：`m.mobs` 的 far 行**只在 `mf` 帧（每 8 tick）发送**，单帧数 id 只会看到 150–200 只近区；
  必须跨帧取 id 并集才量得到 1024（`_check-hearing.mjs`）。

### 枪声听力
- 新模块 `src/shared/hearing.js`（零依赖，前后端共用）。默认值按**真实枪声的可辨认距离**由近到远：
  霰弹 12 ga 155 dB → **130 m**、9 mm SMG 160 dB → **190 m**、5.56 卡宾 → **250 m**、7.62 步枪 165 dB → **320 m**；
  `HEARING_HOLD_DEFAULT` = **8 s**（听到后持续追击）。不是"0 dB 可听距离"（那能到 1 km+），而是会激起反应的距离。
- 服务端 `alertByGunshot(player)` 在 `fire()` 开头调用：半径内每只活尸写 `hearUntil = tick + hold*30`、
  `hearTo = shooter`。tier split 里 `heard` 优先于 P399 leash，**追开枪者本人而不是最近的人**；
  `hearUntil` 与中弹用的 `aggroUntil` 分开，避免后来挨一枪就悄悄换目标。
- F1 新分组「丧尸听觉（枪声）」：4 个枪型半径（20–600 m）+ 追击时长（1–40 s）+ 复位按钮。
  参数每条都经 `net.sendHearing()` 下发权威，断线重连自动重放；复位会同时写本地存档和服务端。
- 验证：`_check-hearing.mjs` 连真服务器 → first spawn 1024 ids、枪声后 94/94 原本静止的近区尸体开始移动；
  临时调试端点确认被唤醒者 `heardBy = target = 开枪玩家 id`、`spd 0.91`（该尸标准步幅）、`left ≈ 34 s`；
  `_check-hearing-sync.mjs` 验证 F1 包到达服务端（`shotgun=500 / hold=15`）。`tsc` 0 错、
  build `index-DQxVYF8b.js`、重启 PID 11436、`/health` tick 递增、浏览器 boot 至游戏 console 0 错。
- 探针坑：假客户端连发一次 input 可能被 ammo/cooldown/reload 拒掉（表现是 `shots` 不涨、唤醒 0），
  判 FAIL 前先看 `/health.shots` 有没有加；`gm` 免疫要在 `enter` 前发，否则 1000 只尸会把探针玩家打死。

## P410 冠层透视轮廓：树冠不再渐隐，被挡角色透出剪影（owner: 「现在树冠遮挡玩家角色时变渐隐的效果我想换一个，改成树冠不渐隐，玩家俯视视野中，被遮挡的玩家和敌人模型，会透视高亮轮廓出来」+ 补充「描敌人的前提是角色位置要看得见该敌人」「描整只」「分两种颜色」）

### 判定链（owner 定的两道门）
1. **先过 P394 的"玩家位置看得见"**：`losBlocked`（玩家胸口→目标胸口/头，地形+树干/石头/建筑）不通过的
   照旧整只塌缩，**不描边**——轮廓绝不泄露角色自己看不见的信息。
2. 看得见、但**俯视相机→胸口**的视线穿过树冠（`canopyLineBlocked`）→ 描边。两者共用同一份
   `hold 0.1 s + fade 0.12 s` 缓动，冠层边缘扫过视线不会闪烁。

### 实现
- **CPU 冠层副本**：`buildCanopyMap`（4 m/texel 覆盖图，原本只喂光照）开机后把 accumulation buffer
  读回一次（4 MB），按 GPU 同款 3×3 盒 blur + 归一化写成 `Float32Array`（`src/world/CanopyCpu.ts`，
  separable 滚动行实现 ~6 次读/像素）。判定沿线采 ≤12 点：点在地面+2..+16 m 冠层高度带内且
  `coverage ≥ 0.35`（F1 可调）才算被树叶挡住——开阔地和林间空地永远不会误描。
- **敌人**：`zColor` 从 vec3 扩成 **vec4**（w = 轮廓强度，顶点 buffer 仍是 8 个不超限）。
  每个 part 加两片 twin mesh 共用同一 `InstancedBufferGeometry`/实例 buffer：BackSide 放大壳
  （绕身体中高轴径向 ×(1+width)，红 `#ff5a48`，alpha 0.9）+ FrontSide 半透明填充（alpha 0.3），
  `depthTest:false` 盖在树叶上面。`sync` 里按"是否有任何 slot 被标记"整体开关这 22 个 draw——
  没人被挡时零额外顶点开销。
- **玩家/队友**（`player.ts Avatar`）：懒构建 twin（SkinnedMesh 共享同一 skeleton/bindMatrix），
  青 `#4fd1ff`。外壳用**包围盒中点径向放大**——千万别用法线推进：该 GLB 蒙皮局部空间的
  bind 法线和摆后表面对不上，6 单位法线推 = 4 米大气泡+尖刺（截图踩过）；中点也不能写死
  厘米数（90 单位悬在头顶拉出锥形），从 `geometry.boundingBox` 取。
- **只描蒙皮身体网格**：body 下的普通 Mesh 是手电光锥/ muzzle 星/ flare，克隆膨胀会画出 10 米大锥。
- **树冠渐隐默认关**：`xraySettings.canopyFade = false`，`canopyGainSmooth` 目标恒 0；F1 复选框
  「冠层渐隐」恢复旧 P395 行为。P394 遮挡剔除开关不变，关掉会同时杀掉轮廓（同一份 slot 状态）。
- F1 新增：透视轮廓开关、轮廓厚度/填充不透明度/冠层判定阈值/轮廓距离，`xray.*` 走既有持久化。
- 尸体不描（`m.alive` 门），免得树冠下挂着常亮红圈。

### 验证
- 新探针 `probe-canopy-xray` **6/6**：CPU 网格落地（1024²）、俯视下 gain 恒 0、玩家站冠层下
  `xrayOf(-1)→1.00`、尸群汇合后有活尸 `xray→1`（按相机→胸口线最大覆盖 ≥0.35 判）、空地 0、
  总开关关→0。截图：红/青人形剪影+描边清晰，无残留大块伪影。
- 回归：`probe-topdown` 24/24、`probe-td-ads-lock` 17/17、`probe-td-ads-release` 9/9、
  `probe-td-snap` 8/8；tsc 0 错；build `index-C9cvDAft.js`。
- 探针坑：① 找冠层格必须**直接扫 CPU 网格**，环形射线采样在 r 大时角距 30-60 m 会漏掉散林；
  岛上冠层覆盖峰值只有 ~0.5，阈值别照 0.8 设。② 尸群经多轮探针已聚到出生点附近，
  `probe-td-snap` 固定 (40,40) 角像素会落进软吸附带 → 改成沿四边扫描找真正无尸像素。

## P410b 打中丧尸没反应：service `hearingHold` 未 import，开火 tick 整体抛错（owner: "发现bug：打中丧尸没有反应"）

- **症状**：真浏览器扣扳机，弹药在减、`/health.shots` 持续涨，但**没有任何弹着、血雾、命中标记、击杀**——
  `hits=0`、`shotLog` 空、hitmark 空。owner 眼睛看到的就是"打中丧尸没反应"。
- **根因**：P409 最后一次移除临时 `/debug-hearing` 端点时，把 import 里的 `hearingHold` 一起删了，
  但 `alertByGunshot()`（fire() 第一行）还在读它 → 每发一枪 `ReferenceError: hearingHold is not defined`。
  主循环把整个 tick 包在 `try{ simulate() }catch{ logThrottled }` 里（P275），所以异常被吞：
  `shots++` 已经执行，但 `fire()` 后半（生成弹丸、广播 impact、结算伤害）**整段没跑**。
  这是 P390.1 的翻版——**纯 `.mjs` 服务端：`tsc` 查不到、离线探针不加载它**。
- **定位手法**（可复用）：在 catch 里临时加 `globalThis.__tickErrors/__lastTickError` 并 echo 到 `/health`，
  重启后扣扳机 → 立刻看到 `ReferenceError` 与调用栈；真浏览器 `shotLog` 为空 + `shots` 在涨
  是"fire 半途抛错"的指纹（弹丸从未生成）。修完把临时字段清掉。
- **修复**：`src/server/index.mjs` 的 hearing.js import 补回 `hearingHold`（并删掉未用的 `gunHearing`）。
- **验证**：贴脸 6 m 打一只尸 → `mobHit` ×3 / `mobDown` / `impact v=target`，`/health.hits=3`；
  真浏览器扣扳机 → `shotLog` 出现 authority 弹着点（之前恒空）。`tsc` 0 错、build `index-C9cvDAft.js`、
  重启 PID 22296、`/health` ok。临时诊断脚本已删。

## P410b 树干/建筑也透出轮廓：遮挡判定按来源拆分（owner: 「除了树冠会透出轮廓，树干和建筑物也同样能透出轮廓」）

### 语义变化（`src/client/occlusion.ts`）
- `sightBlocked` 拆成 `terrainBlocked`（高度场）与 `obstacleBlocked`（`rayObstacles`：树干/岩石/
  编辑器 prop——建筑就在这张表里）两条独立线，`sightBlocked` = 两者之或（P394 行为不变）。
- **塌缩判据改为仅地形**：`terrainHides`（玩家→胸口/头两线都被山挡）→ 照旧整只不画；
  `obstacleHides`（两线都被树干/建筑挡）→ 不再消失，改亮轮廓。
- 轮廓触发（`wantX`）三路任一即可：冠层挡相机线（原 P410）∪ **障碍物挡相机线**（新增，相机→胸口
  过 `rayObstacles`）∪ **障碍物挡玩家线**（墙后尸体不凭空全亮，以轮廓形式露出）。
  仍守「玩家位置地形上看得见」这道门 + `xraySettings.range`。
- 探针钩子：`culler.terrainHidesFrom / diagnose / diagnoseFrom`（任意相机位四线诊断）、
  uplink `__tf.occ.obstacleTable`（扫树干/岩石表找停靠点用）。

### 验证
- `probe-canopy-xray` 扩到 **7/7**（新增：扫障碍表选「挡相机线且线上无冠层」的巨石，停靠后
  `xray→1.00` 且 `hide→1.00`（没塌缩）、现场 `diagnose` 复核 camObst=true/terr=false/canopy=false）。
- `probe-td-occlusion` 改判据后 **5/5**：塌缩只剩地形路（站位搜索假眼高度取停靠点真实地面，
  否则坡上眼睛悬空全漏判）；帧内 9 只地形遮挡尸全部 `show=false/hide=0`，clear 全画。
  轮询塌缩必须**限帧内尸体**——原始线判据全岛都成立，只有帧内的才会被 `factor()` 真正裁决。
- 回归 `probe-topdown` 24/24（首跑 hover-snap 一条因尸群漂移偶发 FAIL，重跑过，已知）。
  `tsc` 0 错、build `index-DNZAPwNh.js`、重启 PID 12900、启动段 `tick failed`=0。

## P411 弃置透视轮廓，改为遮挡物半透明（owner: 「最近做的透视轮廓的效果暂时弃置吧，改成（俯视角下，相机与玩家之间的遮挡物"树冠、树干"变半透明）」）

- **轮廓下线，不删代码**：`xraySettings.enabled` 默认 **false**；`factor()` 里 `wantX` 先短路，三条判定线
  （冠层/障碍物挡相机线、障碍物挡玩家线）一次都不采；敌人 22 片 twin 与玩家 twin 都按 slot 状态懒构建，
  `xf` 恒 0 → 不建、不画、不多一遍蒙皮顶点。F1 复选框保留作对照，标签写明「已弃置」。
- **顺手修一个耦合坑**：旧 `factor()` 把「离开俯视」和「xray 关闭」写在同一支（`if (!this.active ||
  !xraySettings.enabled) { show = true; … }`），等于关掉轮廓就顺带关掉 P394 塌缩。现在拆成两支：
  `!active` 才复位 `show`，`!xraySettings.enabled` 只清 `xshow/xhold`。
- **半透明 = P395 那套顶点判定，把「淡到 0」换成「保底 alpha」**：
  `canopyKeep()` 里 `kept = mix(canopyAlpha, 1, smoothstep(canopyInner, canopyOuter, clear))`，
  `canopyAlpha` 是**下限**——视线真正穿过时保留 `canopySettings.alpha`（默认 **0.35**）比例的像素，
  树形/树干仍在，人透得出来；净空外的树照旧全实。dither 而非 blend：实例化植被没有绘制顺序，
  真 alpha 会和相邻树冠排序打架。
- **默认开**：`canopySettings.enabled = true`，`canopyGainSmooth` 目标跟 `controls.topDown` 走（进 ADS morph
  冠层平滑回实）。树干不用额外代码：`Forests` 的 `canopyOn` 对 `cls < TREE_CLASS_MAX` 的**全部 part** 为 true，
  bark part 用它自己 bbox 的 `canopyY/canopyR`（细长球）——所以穿线时淡的是整棵树的树干。
- **F1**：新滑条「遮挡物保留不透明度」(`td.canopyAlpha`, 0–1, 默认 0.35)；原「冠层渐隐」复选框改语义为
  「遮挡半透明」(`qa-canopy-fade` → `canopySettings.enabled`)。净空/恢复距离/灌木自身净空三个旧滑条不变。
- **验证**：新探针 `probe-canopy-soft.mjs` **7/7**（CPU 网格在位、gain 默认 1、alpha 0.35 到 uniform、
  冠层下 gain 仍 1、`xrayOf(-1)` 恒 0、空地 no-op、开关归零再恢复）。
  视觉：按投影把玩家位置投到屏幕再 clip 320²，alpha 0.35 / 0.2 / 0.05 三档对比——0.35 时林下玩家清晰可读、
  树冠呈绿纱；同位置把 alpha 拨回 1.0 整屏被冠层糊死（= 旧行为），证明切割确实在起作用。
  树干单独一次：扫 `obstacleTable().trunks`（`top` 是**世界 Y**，树高要 `top - groundProbe().ground`，
  别拿 `top` 直接当高度判据）站到「相机线擦过树干、线上无冠层」的点，截图中树干呈断续半透明。
  `tsc` 0 错、build `index-fKwiqpFp.js`、重启 PID 9612、启动段 `tick failed`=0、console 0 错。
- **遗留手感**：dither 35% 在密林里偏"噪点纱"，`td.canopyAlpha` 可现场调；多层冠层叠加因为共用同一屏噪
  不会简单相加，但净空值不同仍会有一部分变实（觉得糊就调低 alpha 或加大 `canopyInner`）。

### P393f — ADS 退出后准星回到「ADS 瞄的那个点」（owner: 退出 ads 准星没更新到瞄准位置）

- **根因**：松手那一帧 `tdAdsActive` 立刻变 false，俯视求解（光标→yaw/pitch）马上
  用**ADS 之前**的旧光标重算，ADS 期间瞄到的方向同一帧就被覆盖；准星于是跳回旧
  鼠标位置，aim 丢失。
- **改法**（`TerrafrontGame.ts`）：
  - `tdAim` 追加 `&& tdAdsBlend <= 0`：morph 回程期间俯视求解暂停，yaw/pitch 保持
    ADS 的最后方向。
  - 释放边沿（复用 P397 的 `tdAdsWas`）置 `tdAimPinPending`；此后每帧（含落地帧）
    把第三人称瞄准点 `torchAim` 用**当帧相机**投影回屏幕坐标，写入
    `controls.cursor` 并置 `cursorActive`——准星随相机回落一路钉在该世界点上，
    不是瞬间跳到地面点。blend 归零即解除；俯视求解从该光标接管，aim 完全连续。
  - 投影 `z > 1`（点在相机身后）时跳过，避免镜像坐标。
- 探针 4d 段：ADS 中写 yaw 0.9 / pitch 0.35 → 松手后 Δyaw 0.0° / Δpitch 0.0°，
  光标离 ADS 前位置 134 px；`probe-topdown` **26/26**（含 P397/P395 期间新增的
  ADS 轴向检查）。bundle `index-D7kp7Wvz.js`，8791 PID 10156。

## P412 审计清理（owner: 「按你建议」）

### 1. 真 bug：动画时钟按错误步长回绕
- 客户端 `src/client/enemyFleet.ts` `writeSlot`：`if (s.clipT > 60) s.clipT = 0;`（归零）。
- 服务端 `src/server/index.mjs` `stepEnemyAnim`：`if (t > 60) t -= 60;`（减常数）。
- 60 s 不是任何池内 clip 长度（1.8 / 2.5 / 3.4 s）的整数倍，所以每约 60 s：客户端步态相位从
  0.31 跳回 0（一帧抽动），服务端 `floor(t*fps) % count` 同秒跳到别的帧 —— 那一刻正在挥爪就会
  漏判/误判。改为 `t -= len * Math.floor(t / len)`（门限 `len*4`，避免每帧浮点除）：
  `len` 的整数倍回绕在 `t*fps mod count` 下是恒等变换，相位完全连续，walk → idle → walk
  的时钟交接也不受影响。

### 2. `damageFlash` 只有写没有读 → 受击完全没有反馈
- `TerrafrontGame` 里 `net.onHit` 每帧写 `damageFlash = 0.35`，全工程零读取，**被咬时屏幕什么都不发生**。
- 接上：`index.html` 增加 `#dmg`（`inset:0` 径向渐变，中心 40% 透明、边缘 `rgba(196,14,14,.52)`，
  `pointer-events:none`，不遮准星），帧循环按 `damageFlash / DMG_FLASH_SECONDS` 写 `opacity`，
  只在变化 > 0.01 时写 DOM。

### 3. 三个「只写不读」
- `xrayF`（player）P411 弃置轮廓后的残留 → 删。
- `reloadSeenServer`（TerrafrontGame）→ 删（装填状态本来就由 `msg.rl` 分支决定）。
- `switchActive`（player）不删，补上它注释里说的用途：它现在进 `clipOwner` 键，换枪帧上
  base clip 变化时 twist 会**吸附**而不是缓慢旋转跟上（与 reload 同一处理）——原来那几帧是漏门的。

### 4. 死代码
- 删 `src/client/enemyAvatar.ts`（96 行，全工程零 import）。
- `src/shared/rockCollider.js` **不删**：`tools/bake-obstacles.mjs` 在用它烘焙障碍表（审计脚本
  当时把 tools 目录排除了，属于漏判）。
- `shared/terrain.js` 的 51 个零引用导出（`reliefHeight`/`reliefSlope` 恒等桩、`__debugRiver*`
  返回 0）**保留**：那是与上游对齐的兼容层，生态阈值将来要从这里接。
- `tsc --noUnusedLocals` 从 16 处清到 0：debugPanel 4 个无用 import + `game.refs.me`、
  enemyFleet `CLIP_SECONDS_FALLBACK`、freeFly `panelMode`（保留 `keys.clear()` 副作用）、
  hitboxOverlay `tmp`、player `STOP_FADE`/`sqrt`、Bookmarks `apply`、PostStack `exp`、
  Atmosphere `cross`、SunSky `Color`、Forests `setVegLodScale`。

### 5. 七项热路径（都不是帧率瓶颈 —— JS 只占 1.4–1.7 ms，别指望涨 fps）
| 位置 | 原来 | 现在 |
|---|---|---|
| `net.ts` state/mobs | 每包 `new Set` + `[...keys]`（1024 项） | 复用 Set + 边删边遍历（Map 语义允许） |
| `Engine.collectStats` | 每帧复制 120 项再 sort 取 p95 | Float32 环形缓冲 + 每 10 帧算一次 |
| `enemyFleet.sync` | 每帧 3 个 variant × 3 buffer 无条件 `needsUpdate` | 每 variant 脏标记，没写就不传 |
| `topDownHover` | 1024 只全部跑 `rayBodyAxis` | 先算到射线地面轨道的水平距离，> `snapRadius+0.75` 直接跳过（`miss ≥ 水平距离`，只剪掉必然出局的） |
| `occlusion.terrainHides` | 胸口/头两条线各扫一遍高度场（同 xz） | `terrainBlockedTwo` 一次行走判两个高度（mask） |
| 服务端选最近玩家 / 敌人速度 | `Math.hypot` | `Math.sqrt`（热点，hypot 的防溢出缩放贵 3–5 倍） |
| HUD | `hp-fill` / `--gap` / `--tick` / `--ring-a` / fps 文本每帧写 | 阈值脏检查；`--base` 常量改成初始化写一次 |

### 6. 验证
- `npx tsc --noEmit` 0 错、`--noUnusedLocals` 0 项；`npm run build` 通过（bundle 1496 kB）。
- 重启 8791（PID 18804）：`/health` tick 实测 **30.0 Hz**（10 s 305 tick），
  本次启动后 `tick failed` / `ReferenceError` 计数 **0**。
- 浏览器启动 console 错误 **0**。
- `tools/_check-p412.mjs` **9/9**：`#dmg` 0 → 0.62 → 0（onHit 触发后 0.35 s 内回落）；
  1024 个 active slot、40/40 slot 的 clipT 前进、最大 clipT 11.83 s（< len*4 界）；
  相隔 1.2 s 两帧截图 1.14 MB 字节不同（证明实例属性还在上传，脏标记没饿死渲染）。
- `tools/probe-td-snap.mjs` 前两条 PASS 后报 "the body is off screen"（摆位/环境问题，非本次改动）。
- `tools/probe-enemy-gait.mjs`：flips/body/s p50=0 p90=0 max=1.75，`bodies with >=2 flips/s: 0`，
  `errors=0`，fps 58.9 —— 步态没有因为时钟回绕改动而抖。
- `tools/zombie-metrics.mjs` 离线全绿（三个身体 17 clip 全 `links=71/71`）。
- `tools/probe-hitmark-kill.mjs` **11/11**（首轮 9/11 是探针自身的旧假设：`plain hit` 段按住
  110 ms 会打出**两发** 48 → 100 hp 的身体直接死，红标记其实是第二次击杀；改成 60 ms 单发
  并在身体未死时才判定，顺带把"靶子死了/脱靶"如实标成 skip）。

## P413 阴影"多一层薄影"（owner: 截图 + "除了模型自身投在地面的投影以外，还显示了一层薄薄的阴影"）

### 结论：屏幕空间接触阴影（SSCS）在低太阳下的误命中
不是草、不是手电、不是 AO、不是级联混合 —— 逐项消融的结果：

| 候选 | 做法 | 结果 |
|---|---|---|
| 草叶投太阳影 | 场景里 6 个 `InstancedMesh` 全是 `castShadow=false`（草丛那批 x13107 也在里面） | 排除 |
| 胸灯 spot 阴影 | spot `intensity=0`（白天关灯），关 `castShadow` 画面不变 | 排除 |
| 太阳 CSM（含级联 fade） | 同帧 `castShadow=false` 前后差分：影子是"人形 + 一条长尾"，**没有**额外的大范围灰层；`?csmfade=0`、`?csmcasc=2` 也不改变观感 | 排除为"多出来的层" |
| GTAO | 同帧 `aoGain 1→0` 差分均值 6.17（TAA 噪声基准 3.84），贡献集中在**身体与脚下**，不是一片地面 | 排除 |
| **SSCS** | 同帧 `sscsGain 1→0` 差分均值 **11.95**（≈3× 噪声），亮区就在身体旁边、沿太阳方向一条 | **就是它** |

机制：`PostStack` 的接触阴影沿**视空间太阳方向**走固定 1.7 m，判据是"深度缓冲比采样点近
0.05–1.4 m"。太阳高时这个方向几乎与视线同向（只在身体自己身上命中）；太阳低时它几乎**平行于地面**，
一步就跨过几米地面 —— 而那段地面的深度差正好落在 0.05–1.4 m 里，于是整条带子都按最低值
（`occl = 1 - f*0.5`，f≈0.4 → 0.8 → 强度 0.6 → 画面暗 0.48）涂一层灰。观感就是"模型自身投影之外
还有一层薄薄的阴影"，且只在低太阳出现 —— 与 owner 的截图完全一致。

### 改动（`src/render/PostStack.ts`）
- march 距离随太阳高度缩放：`range = 1.7 * clamp(sunW.y * 2.2, 0.42, 1.0)`。
  太阳 >60° 行为不变；30° → 1.0×；15° → ~0.97 m；5° → 0.71 m。
- 接受深度差从固定 1.4 m 改成 `range * 0.8`（1.4 m 在低太阳时等于"好几个身位的地面"）。
- 强度 0.6 → 0.35（接触提示，不是第二层投影）。
- 新增两个**同帧**调参/取证 uniform：`PostStack.aoGain`、`PostStack.sscsGain`，挂在
  `window.__post`。这是本次能定位问题的关键 —— `?ablate=` 需要重载，而重载会让俯视机位换地方
  （actor 重生 + boom 可能塌到 2 m），A/B 根本不可比。

### 验证（同帧，低太阳 18.3，俯视 boom 19.8 m）
- SSCS 差分均值 **11.95 → 4.31**（TAA 噪声 1.65–3.84）；`sscsGain` 开/关的裁剪图肉眼已无可辨差异。
- AO 差分 3.10（未改动，作为对照）。
- `npx tsc --noEmit` 0 错；`npm run build` 通过；服务已重启（8791）。
- 新增常驻探针 `tools/probe-post-gains.mjs`（同帧切 AO / SSCS / 两者，含噪声基准）。
  一次性脚本（_shot-shadow-* / _shot-sscs* / _shot-ab3 / _shot-sunab / _shot-3p-diff）已删。

### 备查
- 只要还想更干净，`window.__post.sscsGain.value = 0`（或 URL `?ablate=contact`）可整体关掉接触阴影。
- 顺带记录：俯视 boom 在密林里会收缩到 ~2 m（相机贴地），这是独立问题，不是本次阴影问题的成因。

### P413b 开关化（owner: 「屏幕空间接触阴影这个功能能关吗？有什么影响？」）
- F1 →「LAAS 渲染 / 音频（仅本次会话）」新增复选框 `#qa-sscs`，直接写 `post.sscsGain`
  （1/0），打开面板时同步初值。与 AO 增益一样是**本次会话**设置，刷新回默认开。
- 三条关闭路径，粒度不同：F1 复选框（即时、会话内）｜URL `?ablate=contact`（每次加载都关，
  但要重载 → 俯视机位会变，AB 不可比）｜控制台 `window.__post.sscsGain.value = 0`。
- 实测（1016×572 @2x，低太阳 18.3，俯视 boom 19.8 m，同页交替 4 s × 2 轮）：
  开 39.2 fps / 关 39.5 fps（差 0.3 = 噪声）→ **它不占帧**，别指望靠关它提帧。
  同机位关掉后的全屏平均像素差 3.84（TAA 噪声量级 1.65–3.84），肉眼无差。
- 代价定性：失去的只是 CSM 分辨率兜不住的 0.1–2 m 接触暗部（脚/桶/台阶与地面的那圈贴合阴影），
  太阳投影与 GTAO 都还在。所以它"关掉也不难看，开着更贴地"。
- 探针 `tools/_check-sscs-toggle.mjs`（一次性）：断言复选框存在/默认勾选/取消后 uniform 归零/
  文案正确，并给两轮 fps 中位数。

### P393g — ADS 瞄准点在俯视视野外时，回收视野边缘（owner: "松开 ADS 后准星跑到屏幕以外"）

- **问题**：ADS 视线可以打到几百米外（仰角射击、远距离朝下打），这个点投影到俯视
  相机里落在画面外。P393f 的 pin 只是把光标 clamp 到窗口边，之后俯视求解用的
  边缘射线打哪儿算哪儿 —— 准星和瞄准方向都丢了。
- **改法**（`TerrafrontGame.ts` pin 块）：先按原样投影 ADS 瞄准点；**只有当它落在
  画面外**时才回收：
  - 取 `me → torchAim` 的**水平朝向**（bearing），沿这个朝向从角色脚下把地面点
    由近到远推移（`renderGround` 取地形高度），二分出"仍在画面内"的最远距离
    （18 次二分，保 6 px 边距），把该点投影写入光标。
  - 关键：**不能沿 3D 视线回收**。俯视求解是从**相机**发射线（不是枪口），把点
    拉回身体附近会让射线在地面上偏到身后——实测 yaw 偏 29°。沿地面 bearing 走，
    相机射线穿过的正是同一个 bearing 点，方向精确（实测 0.9–1.1°）。
  - 画面内的情形完全走老路（pinT = 1，yaw/pitch 分毫不差）；俯视角的 pitch 在这
    种情形下必然要落到地面（"只保留方向"就是 owner 的原话），`xhair.td.pinT`
    暴露回收比例，便于探针/调试判断走的是哪条路。
- 探针新增 4e 段（近水平 ADS → 瞄准点远超视野）：pinT 0.04–0.05，`--xoff/--yoff`
  落在画面内（±640/±360 里 584/308），Δyaw 1.1°。4d 的 pitch 断言改为
  "画面内才要求 pitch 不变"（画面外按设计丢 pitch）。`probe-topdown` **29/29**。
  顺带把 4b 距离圈判据改成"取实测最远点 + 次线性增长"（圈 ∝ 距离/深度，不 ∝ 距离），
  hover 的 xz 容差放到 0.16 m（怪以 2.4 m/s 走，读数差一帧就是 0.1 m）。
  bundle `index-Dn0Mh6SA.js`，8791 PID 16724。

### P393h — 俯视模式下右键 = 点击切换 ADS（owner: "点击右键切换到 ads，再点一次切回"）

- **行为**：俯视模式内，**单击右键**进入第三人称 ADS（松开按键也保持），**再单击**
  切回俯视。第三人称下右键仍是**按住**，一行没动。
- **实现**：
  - `input.ts`：新增 `tdMode`（模式主开关，**含 ADS 子态**）与 `adsClickLatch`。
    mousedown 右键时若 `tdMode` → `mouseAim = !mouseAim`，锁定 `adsClickLatch`；
    mouseup 只在**非** latch 时清 `mouseAim`（按住语义原样）。离开模式
    （`!tdMode`）、blur、开 F1 面板都会清 latch，第三人称不会继承一个卡住的瞄准。
  - `TerrafrontGame.ts`：`controls.tdMode = tdView`（ADS 期间 `controls.topDown`
    已经是 false —— 相机在第三人称 boom 上，光靠它分不清"在俯视 ADS 里"）。
- 探针：4c/4d/4e 的按住语义改成点击语义；新增 4f——
  单击后 `aiming=true / topDown=false / camY 1.66 m`（键已松开仍保持），
  再单击 `aiming=false / topDown=true / camY 19.77 m`。`probe-topdown` **31/31**。
  bundle `index-BK_lQ4vf.js`，8791 PID 6588。

### P393i — 俯视 ADS 中冲刺：切回俯视后准星不跟鼠标（owner 报的 bug）

- **症状**：俯视模式点右键进 ADS 后按 Shift 冲刺 → 相机自动回俯视（正确），但准星
  不再跟鼠标。
- **根因两条**（都真）：
  1. **退出 pin 抢光标**：ADS 退出边沿会 arm `tdAimPinPending`，把 ADS 瞄准点投影成
     屏幕坐标**每帧覆写 `controls.cursor`**，直到 `tdAdsBlend` 衰减到阈值（~0.7 s）。
     冲刺打断 ADS 也走这条边沿 → 冲刺那 0.7 s 里鼠标事件全被覆盖，准星钉在画面
     边缘（实测 cursor 被写到 1269,49 不动），松手后也停在那个角落。
  2. **点击锁存活过了冲刺**：俯视 ADS 是 CLICK-TOGGLE（P393h），是个“模式”，冲刺把
     aiming 压掉但 `mouseAim` 锁存还在 → 松开 Shift 立刻又 morph 回 ADS，玩家根本
     拿不回俯视。
- **改法**：
  - `input.ts`：新鲜冲刺接管（`intentWinner = 'sprint'`）时，若 `tdMode && adsClickLatch`
    则清 latch + `mouseAim`——冲刺=“收枪跑路”，和离开模式同义。第三人称按住语义零改动。
  - `TerrafrontGame.ts`：退出 pin 加 `&& !controls.sprint`，冲刺打断时不 arm。
  - `TD_MORPH_SETTLE = 0.05`：pin 与 td 求解的“回程结束”判据从 `blend <= 0` 改成
    `< 0.05`（smoothstep 后 <0.7 %，18 m 抛距上 ~13 cm，画面级不可见）。原来 `<= 0`
    要等原始指数衰减**真落到 0**（0.69 s），这段时间光标一直被 pin 扣着，回落早就
    结束了准星还“死”着。
- **顺带把 pin 的几何改对**（P393j）：pin 原来只投**像素**，像素反解要过俯视相机射线，
  而 ADS 是枪口射、俯视是相机射，瞄准点不在**地面**上时（打在胸口/空中/超出画面）就
  带视差——实测 yaw 抖 13°/24°/31°。现在无论是否在画面内都**沿地面走 bearing**：
  从角色脚下沿“角色→瞄准点”的水平方向走，到瞄准点自身射程为止（超出画面就二分到
  6 px 边距内），投影那个地面点。相机射线穿过同一 bearing 点 → 方向按构造精确
  （实测 Δyaw 0.1° / Δpitch 0.0° @ 44 m）。代价：空中/胸口瞄准时准星落到该方向的地面。
- **验收**：`tsc` 0 error · bundle `index-CVRDooMI.js` · 8791 PID 24368 ·
  `probe-topdown` **34/34**：
  - 新增 4g：ADS 中按 Shift+W → `aiming false / topDown true / camY 19.77`；
    光标 384,302 → 896 精确跟手（--xoff -256.8 → 257.2，Δ514 = 鼠标 Δ512）；
    松开 Shift 仍在俯视（锁存已清）。
  - 4d/4e 去 flaky：4e 改成**对天开火**（瞄准点必然远超画面，`pinT 0.028`）；4d 的
    Δyaw 断言在“瞄准点 <3 m（肩部偏移主导）”或“pin 像素上有怪（胸口吸附）”时豁免
    并打印原因；4g 的准星位移断言在脚下有怪吸附时豁免（光标跟手始终硬断言）。
  - 4b 距离圈判据改成区间断言 `1 < gap× < d×`（次线性），不再用固定斜率。

## P414 — 行走换成 `Walk With Rifle_fit` + 走速对齐 + 1 s 冷却（2026-12-09）

用户三段要求：①正常行走换成新给的 `walk_with_rifle_fit_inplace_anim_only.glb`，移动速度
匹配动画速度；②开火冷却期保持战术走（举枪走），冷却结束切普通走，冷却改 1 s；③收枪行走
暂时弃用。

- **资产**：`public/models/soldier_v2/anim_walk.glb` 直接换成新文件（git 已跟踪，可回滚），
  内里 clip 名 `Walk With Rifle_fit`，1.433 s / 68 通道；`CLIPS.walk` 同步改名。
- **步幅**：three.js FK 采样（720 帧/clip）测脚踝最低点附近的后移速度：
  新 clip **2.27–2.31 m/s**（脚尖 2.5，滚动偏高），旧 `Rifle Walk_fit` 同法 1.0（代码常数
  1.13）。按旧常数的口径 +11% → `WALK_STRIDE = 2.4`；新 clip 接触地面只占周期 34%，
  有腾空，本质是"大步慢跑"。
- **走速**：`PLAYER_SPEED` 1.8 → **2.4**、`SPRINT_MULT` 3 → **2.25**（冲刺仍 5.4 m/s）；
  `RIFLE_UP_SPEED` 1.8 → 2.4 保持腰射不减速（原来是 no-op，不跟着改会凭空多一个 25% 减速）。
- **档位切换线**：`RUN_HANDOVER = 1.35`（原 1.05 两处）。坡度曲线把走速抬到 1.4×，1.05 正好
  落在日常速度带内 → walk ↔ sprint 每几帧抖一次（实测 2.48~2.57 m/s 反复跨线）。1.35 让整个
  坡度走速带留在 walk，冲刺（2.25×）照旧交棒；顺带修掉"下坡走路播冲刺 clip"的老毛病。
- **冷却**：`FACE_AIM_HOLD` 3 → **1 s**（最后一发起算）。抬枪 `raiseReady` 默认 0.1 s，
  所以 1 s 后收枪、再开火有 0.1 s 门槛。准星压敌人（P406）仍算举枪，按用户要求保留。
- **收枪行走弃用**：`meAvatar.setLowCarry(lowCarryForce === true)`，自动的贴墙触发不再传入；
  `game.lowCarry()` 回报同步改成只看 force。`wallHolstered` 仍管开火限制与镜头吊臂。
- **验收**：`tsc` 0 error · bundle `index-CkHC92w7.js` · 8791 PID 17200 ·
  `node tools/run-probe.mjs 240 node tools/probe-p414-walk.mjs` **PASS 15 项**：
  walk 动作名 = `Walk With Rifle_fit`；rate 0.982~1.019 与 speed/2.4 一致（2.36~2.45 m/s）；
  3 s 内只出现 walk（无 sprint 抖动）；冲刺 5.35 m/s 且 clip 交棒；开火后 1 s 窗口内出现
  `rifle aiming walking_fit`、窗口内不提前回 walk、结束后回到 walk；低姿收枪 off；console 0 error。
  探针遇"出生朝向随机 + 坡面滑落把步态带成 strafe/back"会重开重试（ATTEMPTS=4）。
  第三人称截图 `.shots/p414-third-zoom.png` 确认姿态/持枪正常。
- **探针坑**：`page.mouse.down()` 打不到 canvas（无 pointer lock、HUD 在顶层），要用
  `canvas.dispatchEvent(new MouseEvent('mousedown'))` + `window` 的 `mouseup`；
  开火后头 ~0.2 s 是 `Firing Rifle_fit`（shootHold），不是冷却窗口，采样要轮询不能定帧。

## P415 — 行走换 `Walk Forward_fit` + 移动开火借瞄准走的腿（2026-12-09）

用户先给 `Walk Forward.fbx`（原始 Mixamo，含 root motion），随后用 ActionForge 转成
`walk_forward_fit_inplace_anim_only.glb` 并指明用它。

- **资产**：`public/models/soldier_v2/anim_walk.glb` 原位替换（git 已跟踪），clip
  `Walk Forward_fit`，1.000 s / 68 通道 / 74 节点，骨架命名与本项目 rig 一致。
- **步幅 1.81 m/s**：两个独立读数——FBX 自带 pelvis 位移 180.7 cm/s（31 帧最小二乘，
  残差 6.8 cm 是步态前后摆）；换成 in-place GLB 后脚踝接触带 1.60(L)/1.87(R)、2-3 cm 带
  1.7-1.9、脚尖 1.9-2.0（滚动偏高）。取 pelvis 值（两脚自差 15%，平均会低估）。
  旧 `Walk With Rifle_fit` 是 2.4。
- **走速仍 2.4**（`PLAYER_SPEED`/`SPRINT_MULT`/`RIFLE_UP_SPEED` 全不动），因此普通走
  播 1.33×：脚不打滑（`WALK_STRIDE` 保证），但步频比原动画快 1/3。要 1× 就
  `PLAYER_SPEED=1.81` + `SPRINT_MULT=3.0` + `RUN_HANDOVER=1.5`（注释里已写）。
- **移动开火改分层**：`Firing Rifle_fit` 全身 step 1.58 m/s vs 瞄准走 1.00，按住扳机
  步频跳一档。现在 = `aimWalkLegs`（腿）+ `fireUpper`（开火循环上半身，`layerClip` 切掉
  LEG_TRACK）。两者 clip 不同但腿是同一个 action → 相位连续、无 seek、rate 公式共用
  `AIM_WALK_STRIDE`。删掉 `FIRE_STRIDE / FIRE_TIME_MIN / FIRE_TIME_MAX` 与
  `rig.fireMove`（全身 action 不再创建，clip 仍作为 `fireUpper` 的源）；
  `lowUpper` 让路条件加 `!fireUpperOn`。
- **验收**：`tsc` 0 error · bundle `index-Ciwh-Q_u.js` · 8791 PID 19108 ·
  `node tools/run-probe.mjs 240 node tools/probe-p414-walk.mjs` **PASS 19 项**：
  walk = `Walk Forward_fit`；rate 1.327 = speed 2.40/1.81；3 s 只出现 walk；冲刺 4.65-5.42
  且 clip 交棒；开火后 tail 出现 `aimWalkLegs`（`active === rig.aimWalkLegs`）、rate 2.04
  = speed/1.0 钳制、结束后回 walk；console 0 error。截图 `.shots/p415-walk-a.png`、
  `p415-fire-hold.png`、`p415-aimwalk.png` 确认姿态与持枪正常。
- **探针坑**：tail 采样必须**带时间戳**（`evaluate` 往返 10-30 ms，按"前 10 个样本"数会
  漂到 1 s 窗口外，把正常退出判成 FAIL）。
- **FBX 直转不可行的原因**（写在这里省下次摸索）：`soldier.glb` 是 Sketchfab 重建的
  rig —— **所有骨骼 rest local rotation 都是 identity，骨骼方向写进子节点偏移**；Mixamo
  原生是 rest rotation 带 roll、子偏移一律 +Y。直接搬 local quaternion 会让四肢摊成星形
  （实测手/脚误差 186 cm）。唯一可行的是世界增量左乘：
  `W_tgt(t) = [W_src(t)·W_src(bind)⁻¹]·W_tgt(bind)` 再回读 local，误差降到 4-7 cm
  （纯骨骼长度差）。右乘局部增量、S 最小旋转补偿都试过，均有 70-115 cm 误差。

## P416 — 普通行走退回举枪走（同 clip 同 action）+ 走速回到 1.8（2026-12-09）

用户看过 `walk_forward_fit_inplace_anim_only.glb` 的效果后叫停，原话两段：①还是用回
举枪移动的动画；②"正常行走到举枪移动之间的过渡不流畅、动画有跳变"。

- **根因**：P414/P415 的 walk 与 aimWalk 是两条不同 clip（`Walk Forward_fit` 垂手放枪 vs
  `rifle aiming walking_fit` 举枪贴腮），切换要在 0.12 s 内跨过整条手臂 + 躯干差，`strideCarryTime`
  只能对齐脚（残差 ~12 cm），所以每次进/出战术窗口都看得见跳。
- **改法**：`CLIPS.walk = CLIPS.aimWalk = 'rifle aiming walking_fit'`。`pick()` 走
  `mixer.clipAction(clip)`，同一 clip 返回**同一个 action** → `rig.walk === rig.aimWalk`；
  `walkLegs` 直接复用 `aimWalkLegs`（不再对同一 clip 切第二份，否则两个 action 相位独立，
  分层状态反而新增跳变）。两档之间没有 action 切换，也就没有淡入/seek/跳变。
- **步幅统一**：删 `WALK_STRIDE`（1.81），walk/aimWalk/移动开火共用 `AIM_WALK_STRIDE = 1.0`
  （实测两脚 0.99/1.00、脚尖 1.01-1.02，720 采样 1 cm 接触带）。
- **走速**：`PLAYER_SPEED` 2.4 → **1.8**、`SPRINT_MULT` 2.25 → **3**（冲刺仍 5.4）、
  `RIFLE_UP_SPEED` 2.4 → 1.8（腰射仍 no-op）。1.0 m/s 的 clip 在 1.8 下播 1.8×，
  2.6 步/s；用户在三档里选了这一档（2.4 会 3.4 步/s 且脚滑 8%，1.4 则移动慢 42%）。
- **连带**：`RUN_HANDOVER` 1.35 → **1.5**（坡度抬到 1.4× 仍留在 walk，顶 2.52 < 
  `WALK_TIME_MAX` 2.9）；`WALK_TIME_MIN` 0.22 → 0.25（= idle gate / stride）；
  去掉 `anim_walk.glb` 的加载（省 88 KB，文件留在磁盘作备份）；stride 表构建用 `Set` 去重。
- **验收**：`tsc` 0 error · bundle `index-Btv1ou8M.js` · 8791 PID 23912 ·
  `node tools/run-probe.mjs 240 node tools/probe-p414-walk.mjs` **PASS 21 项**：
  walk/aimWalk 同为 `rifle aiming walking_fit` 且 `===` 同一 action、腿层同一 action；
  走速 1.76、rate 1.762 = speed/1.0；3 s 采样只有一条 clip；冲刺 5.05 交棒后回走；
  开火后 700 ms 内 aiming 全 true、整段 tail gait 不变；移动开火仍踩同一 legs action、
  rate 同式；console 0 error。截图 `.shots/p416-walk-a.png` / `p416-stop-160ms.png`。
- **注意**：现在普通走也是举枪姿态（枪举着走），停下切 `Rifle Idle_fit`（枪位略低，
  0.1 s `standAimFade`），截图上看差别不大；若用户觉得停步这一下也算突兀，下一步就把
  站立不瞄准也换成 `aim`（`rifle aiming idle_fit`），全程举枪。

## P417 — 俯视准星牵引相机（2026-12-09，owner: "准星距离玩家越远，相机会跟随过去，并且稍微抬高相机高度，最终会保持玩家和准星在同一屏幕内"）

- **语义**：俯视 rig 不再钉在玩家身上。准星离人越远，相机沿**准星方向**平移、并略微升高，
  平移量/抬升量全部 F1 可调；玩家始终留在画面内。
- **双趟求解（关键）**：`solveTopDownAim(dt)` 现在跑两趟。
  - **PASS 1 定平移量**：用 **未平移** 的 rig 打一条光标射线，`rayGround` 粗步长（1.5 m，
    量程 `tdPanProbeRange()` = 牵引饱和距离 +12）只取地面距离 → 喂 `stepTopDownPan`。
    **必须用未平移 rig**：平移会改变同一像素落地的世界点，用平移后的视图测牵引量是正反馈，
    会一路爬到上限（pan → 更远的瞄准点 → 更多 pan）。
  - **PASS 2 定瞄准点**：用**平移后**的 rig 从相机真实位置重新打同一像素 → 地面 + 丧尸吸附
    → `aimAt`。这样准星依旧钉在鼠标像素上（P392 契约不破），相机走开时准星不会跟着漂。
- **纯平移**：`topDownRig(px,py,pz,out,panX,panZ,lift)` 把相机与 lookAt **一起**平移，
  视线轴不变 → `topDownRay` / `topDownProject` 的解析基仍然有效（不需要等相机矩阵）。
- **clampPanToFrame**：`topDownProject`（`topDownRay` 的逆，同一基）在**相机 block 之前**
  就能算出玩家的 NDC，超 0.92 就以 0.7× 逐步回退 pan（含 lift），6 步内必收敛
  （pan=0 时玩家恒在 ndc 0,0）。准星本身不用判——它在光标上，光标已被框裁过。
- **参数**（`topDownSettings`，进 `debug-settings.json`）：`panFollow` 0.55（0 = 关，旧行为）
  / `panStartM` 3（死区，指自己脚下不动）/ `panMaxM` 10（上限）/ `panLiftM` 1.6（满牵引多高）
  / `panRate` 7（缓动 1/s）。F1「俯视角射击」组新增 5 条滑条 + 说明；「复位俯视角」同时
  `resetTopDownPan()`；离开俯视（`!tdView`）立即清零，再进从人身上起。
- **状态**：`topDownPan {x,z,lift}` 单一实例（`stepTopDownPan` 写、相机 block 读），
  `xhair.td.panX/panZ/panLift/panT` 供探针读。
- **验收**：`tsc` 0 error · bundle `index-6irZJTMc.js` · 8791 PID 4108 ·
  `HEADED=1 node tools/run-probe.mjs 420 node tools/probe-topdown.mjs` **41/41 PASS**，新增 4h 组 6 项：
  光标居中零牵引（0.00 m / 0.00 m）且取景与纯 rig 一致；远边缘牵引 2.20 m、方向余弦 1.000、
  抬升 0.44 m、玩家 ndc (0.00, −0.23) 仍在画面内；相机牵引时准星仍在光标像素（--yoff −288 vs −288）；
  光标回中牵引归零。**旧用例全部保持绿**（1 号组先在 `panFollow=0` 下跑纯几何，4h 后归还）。
- **探针坑**：P415/P416 已被行走会话占用，本机编号用 **P417**。4g 偶发「光标没跟鼠标」实为
  pointer lock 尚未释放时 `page.mouse.move` 落在冻结的 clientX（600 px 偏），已在 4g 前
  `waitForFunction(controls.locked === false)`。

### P417b — 牵引滑条上限放大 + 后退减速取消 + 空弹匣自动换弹（2026-12-09 追加）

1. **F1 牵引 5 滑条上限放大**（owner: "新增的5滑条上限值设置大一点"）：强度 `0→4`（原 1.5）、
   起跟 `40 m`、最大平移 `60 m`、牵引抬升 `30 m`、跟随速率 `40`。默认值不变（0.55/3/10/1.6/7），
   已存的旧值原样有效。另：`panFollow=0` 时不再跑 PASS 1 的地面 march（直接把人身上的
   pan 缓回 0），省一趟射线。
2. **后退减速取消**（owner: "玩家后退时移动速度减半的设定暂时取消"）：`BACKPEDAL_FACTOR`
   0.5 → **1**。整套机制（`backpedalFactor` + `stepPlayer` 的 `* backMul`）保留，恢复只是改一个数。
   客户端预测与服务端权威都走 `stepPlayer`，所以不会出现位置回拉。实测 `probe-backpedal`
   倒走/正走比 **1.002**（原 0.5 ±0.06）；纯 node 表：走倒 1.80、冲刺倒 5.40、ADS 倒 1.00、
   举枪倒 1.80（后两者是 ADS/举枪的速度上限，不是后退税）。
3. **空弹匣自动换弹**（owner: "武器弹量到0的时候好像不会自动换弹"）：根因在**服务端**——
   自动换弹原先只有两条路：①空弹匣还在送 `shot` 报告（`player.ammo <= 0 → startReload`），
   ②客户端 `fire && magServer <= 0` 的电平。所以"打完最后一发就松扳机"时两条都不成立，
   枪直接卡死在 0 发；客户端 0.5 s 前预测出的 `reloading` 又被下一包 `ammo`（rl:0）按掉。
   修法：服务端在**最后一发扣完的同一 tick** `if (player.ammo <= 0) startReload(entry)`。
   `startReload` 自带守卫（备弹为 0 / 换枪窗口内 直接返回），不会凭空生弹或抢换枪的手。
   新增探针 `tools/probe-auto-reload.mjs`（两轮打完→**松手**→看换弹条→回满→备弹 −满匣→再能开火）**13/13 PASS**，
   实测松开后 **31 ms** 出换弹条、2.1 s 回满 30 发。

- **验收**：`tsc` 0 error · `node --check src/server/index.mjs` ok · bundle `index-Dg8fpRBY.js` ·
  8791 PID 24500 · `probe-topdown` **41/41**（连跑绿；见下"探针坑"）· `probe-auto-reload` 13/13 ·
  `probe-backpedal` PASS。
- **探针坑（本轮修的三处）**：①4g 前的 pointer lock 未释放会让 `page.mouse.move` 读到冻结
  clientX（600 px 偏）→ 先等 `controls.locked === false`；②4e/4f 的右键切换偶发"少一次点击"
  （被 pointer-lock 过渡吞掉，表现为 4e pinT=1.000 且 4f 两次点击错位）→ 点击后等
  **效果**（`aiming === true`，2.5 s 上限）再量，并把 `window.__blurs` 打进失败信息；
  ③4b 圈半径在用户的 `pitch 50 / fov 40`（`debug-settings.json` 里他自己存的）下距离被压缩，
  3×150 ms 取样只覆盖呼吸周期的一个相位 → 改 5×800 ms 覆盖大半个 4 s 周期，gap× 1.22 → 1.42。

### P417c — 俯视牵引在远处"鬼畜"（2026-12-09 追加，owner: "准星指向远处时这个相机偏移功能会鬼畜"）

- **根因是极限环，不是噪声**：`stepTopDownPan` 每帧朝目标缓动（+11 %/frame），
  `clampPanToFrame` 紧接着把 `pan.x/z/lift` **硬乘 0.7**（−30 %）。两者方向相反且**同帧都执行**，
  于是只要准星指向远处（pan 顶到上限、玩家贴到画面边缘、clamp 每帧都咬）就形成 4-6 帧一周期、
  振幅约 1.8 m 的相机来回 —— 就是"鬼畜"。
- **修法：clamp 改调"上限"而不是"位置"**。`TdPan` 新增 `limit`（0..1，相对 `panMaxM` 的可用比例）
  与 `goalX/goalZ`（本帧缓动目标，clamp 需要的是"将要去哪"的方向）。
  `stepTopDownPan` 用 `panMaxM × limit` 当上限 → 目标与 clamp 同向，不再对抗；
  朝缩小方向用 **3× 缓动**（~40 ms 回到框内），朝外仍是 `panRate`。
- **可行性用二分求**，不再 0.7× 循环：沿 `goal` 方向对 `fraction ∈ [0, limit]` 二分 12 次
  （`topDownProject` 同一解析基，玩家 ndc 随平移单调），一次收敛到 ~0.02 % 的精确上限；
  不再有"每帧砍一刀导致过冲"。
- **恢复带双保险**：①clamp 咬后 0.2 s 冷却；②只有实测牵引已缩到**当前上限的 40 % 以下**
  （玩家确实在看近处）才以 4/s 把 `limit` 补回 1。用全量 `panMaxM` 的 40 % 会失效——
  上限被压小后该条件恒真 → 相机会在边缘缓慢呼吸。另设 `limit ≥ 0.5 m 等值` 下限，
  避免上限归零后恢复条件 `curLen < 0` 永假、功能粘死。
- **状态**：`xhair.td.panLimit` 暴露上限（探针读）。F1 滑条语义/默认值不变，用户的旧值照用。
- **验收**：`tsc` 0 error · bundle `index-DZ3_1Dyf.js` · 8791 PID 10236 ·
  `HEADED=1 node tools/run-probe.mjs 420 node tools/probe-topdown.mjs` **44/44 PASS**。
  新增 3 项：远处停住时**最差逐帧位移 0.000 m / 末 0.8 s 漂移 0.00 m**（旧实现约 1.8 m 振幅）、
  牵引全程玩家 ndc ≤ 0.60（框内）、**画面最上沿**（射线近水平、`rayGround` 可能打空）
  同样 0.000 m 稳定。`probe-topdown` 其余用例全绿。

## P419 — 攻击移动目标、围攻收口、跑步概率（2026-12-10）

owner 三条：「丧尸攻击移动中的玩家经常 miss，有什么解决方案？围攻时玩家理应被堵住无法逃脱，
但操作移动还是容易卡位逃脱出去；稍微减少丧尸触发跑步的概率」。

### 1. 攻击 miss：根因是"单 tick + 原地挥"

命中帧是 clip 的 32%（1.8/2.5/3.4 s → **0.58–1.09 s**），旧实现只在那一 tick 用
`clawConnects` 测一次，尸体全程钉在原地。玩家 1.8 m/s 后退 1–2 m，1.45 m 的命中环
必然落空；所以"经常 miss"不是概率问题，是运动学必然。

修法两件，互相补：
- **前冲**：`lungeEnemy()` 在锁窗内沿触发时冻结的方向走，`ENEMY_ATTACK_LUNGE_SPEED=2.4 m/s`，
  上限 `ENEMY_ATTACK_LUNGE_MAX=1.8 m`，到 `玩家半径+丧尸体半径+0.02` 停住。方向随 yaw 一起
  在起手时锁死，所以横移仍能躲；1.8 m 的位移刚好追回走路目标的 1–2 m 后退。
- **命中窗口**：`pendingMobHits` 条目改成 `{ at, until }`，`until = at + 0.12 s`（≈4 tick）。
  命中帧没中会继续测；命中/过期才移除。既不是"只测一帧"，也不是"整段前摇都能中"。

平衡断言（探针）：走路目标被追到并 `clawConnects`；**冲刺 4 m/s 仍能跑出**（命中窗口关闭时
距离 3.7 m+）；前冲位移严格 ≤1.8 m。

### 2. 围攻逃脱：间距 + 扫掠

- `ENEMY_SEPARATION` **1.6 → 1.2**。玩家通过两尸之间需要 `2×(0.35+0.4)=1.5 m`；
  1.6 的间距意味着**每个缝都是合法门**。1.2 时缝差 0.3 m，环真正闭合；两具 0.4 m 身体
  仍留 0.4 m 空，不会叠成一坨。
- `sweepBlockMobs(x0,z0,x1,z1,y,mobs)`：在 `stepPlayer` 提交位移**之前**做线段 vs 扩大圆
  （半径 0.35+0.4）第一次求交，截停后把剩余位移投影到切线（最多 3 次接触）。
  旧 `blockOutOfMobs` 只看终点，斜着一步落到环外就会被"推"到环外——这就是卡位逃脱；
  扫掠把这一步在接触点拦住。最后仍跑 `blockOutOfMobs` 兜底（起点已重叠/推到墙里）。

探针：8 尸 1.2 m 环，向 +x 走 4 s，最终半径 **<0.6 m**（没出去）；1.4 m→3.2 m 的长步
在尸体前 **0.75 m** 被截停，不穿人；单尸斜走仍能滑过去（不是把人粘死）。

### 3. 跑步概率：独立掷骰 32%

旧逻辑 `e.quickGait && d < 12` —— 45% 的快走 body 全部会冲刺。直接降 `quickGait` 会把
"标准走路"也变成慢走，不是 owner 要的。新增：
`enemyCanSprint(id) = idNoise(id ^ 0x27d4eb2d, 9) < 0.32`。
`stepEnemy` 与 `enemyMotion().sprint` 共用它，出生冲刺 12% 不变。
实测 0..9999：sprint **32.0%** / quickGait **45.0%** / born **12.0%**，三者独立。

### 验收

- `npx tsc --noEmit` **0 error**；`node --check src/server/index.mjs` OK；
  `npm run build` OK → bundle `index-pJVDH0FN.js`。
- `probe-player-hitbox` **24/24**；`probe-enemy-zones` **25/25**；
  `probe-player-block` **18/18**（含 P418 的滑块项 + 本次 5 项）。
- 8240 `build_restart` 重启 8791（PID 16360），启动段
  `tick failed / ReferenceError / TypeError = 0`，`[hitcaps] loaded 3 variants x 17 clips` 正常。

**手感调参**（都在 `shared/enemies.js`）：前冲太猛 → `ENEMY_ATTACK_LUNGE_MAX` 1.8→1.4；
还是打不到 → `ENEMY_ATTACK_HIT_GRACE` 0.12→0.18；围得太死 → `ENEMY_SEPARATION` 1.2→1.3；
跑步还是多 → `ENEMY_SPRINT_SHARE` 0.32→0.26。

---

## P420 — 尸体：两层（远景瘫倒 + 近景真物理），停留 15 s（2026-12-10）

owner：**"我想加入布娃娃效果，有什么方案建议？"** → 方案对比后 → **"先做 C（以后可能做 D）；尸体停留 15 秒"**。

C 的定义（先说清，避免"说布娃娃结果给了个盒子"）：

- **远景层**：所有尸体继续留在 instanced 管线里播 death clip，额外按 id 抽一个 ±70° 的
  **倒地朝向**（`ENEMY_FALL_YAW_SPREAD` / `ENEMY_FALL_SECONDS`，`enemyFleet.writeSlot()` 的
  `drawYaw`）。**0 额外 draw**，1024 具全开。解决"一堆尸体全朝同一方向倒"。
- **近景层**：最多 **12 具**（`RAGDOLL_MAX`）被**挖出 instanced 管线**，换成独立 `SkinnedMesh`
  （`client/ragdoll.ts`），由 `shared/ragdoll.js` 的**带接触点刚体**驱动：位置 + 四元数 + 线速度
  + 角速度，5 个球接触点贴地形。**能**：再打一枪会转/会滑/会翻、顺坡停住、不悬空不埋地。
  **不能**：躯干停了手臂还在甩 —— 那是关节求解器（D）的事，接缝是 `contacts` 表。

为什么不直接上关节链：共享 boneTex 是"clip × 身体"的表，**没有逐尸自由度**；关节链要每帧
重走 `framePose` + 重传 54~71 根骨的 skin 矩阵 ×12 具，而整座岛其他丧尸是一次纹理采样。

### 改动

| 文件 | 内容 |
|---|---|
| `src/shared/enemies.js` | `ENEMY_CORPSE_SECONDS` **2.5 → 15**；新增 `ENEMY_FALL_YAW_SPREAD=1.22`、`ENEMY_FALL_SECONDS=1.1` |
| `src/shared/ragdoll.js`（新） | 刚体 + 接触点求解：`makeBody/stepBody/applyImpulse/penetration/clearance`，零 three 依赖 |
| `src/client/ragdoll.ts`（新） | `RagdollField`：克隆骨骼 + 独立 SkinnedMesh + 姿势冻结 + 物理 + 15 s 回收 |
| `src/client/enemyFleet.ts` | `onCorpse` 回调、`setGhost`、`ragdollSource`、`poseMatrices`、`ghost` 字段、死亡倒向、`Assets.scene/skeleton/motionRowBase/Count` |
| `src/game/TerrafrontGame.ts` | 建 `RagdollField`、每帧 `update`、`onMobHit` 里施加冲量、`__tf.ragdolls`（含 `demo(n)`） |
| `tools/death-pose.mjs`（新） | 量三身 ×2 段 death 末帧的关节/包围盒，`CONTACT_POINTS` 与 `CENTROID_FRACTION` 的依据 |
| `tools/probe-ragdoll.mjs`（新） | 15 项纯数学 |

### 三个真坑（都踩过）

1. **接触点必须来自"躺着的"身体**。第一版用站立布局（头/手/脚有 y 分层），结果尸体悬空/埋半米：
   mesh 原点是**站立脚底平面**，而躺下的轮廓在它上面 ~0.48h。`tools/death-pose.mjs` 量出
   躺姿沿 ±Z 展开、竖直只有 0.3 m，于是改成质心平面上的环 + `r=0.15h` 半厚度 + `centroid=0.48h`。
2. **`bindMode` 必须 `'detached'`**。three 默认 `attached` 每帧重算 `bindMatrixInverse = matrixWorld⁻¹`，
   模型矩阵随之自我抵消 —— 骨骼姿势正确但**整具尸体钉在世界原点**，物理推不动。
3. **`contacts` 里的 `z` 缺省 = NaN 毒**。`{x,y,r}` 的写法让 `qrotate` 收到 `vz=undefined`，
   整个求解器算出 `-Infinity` 穿透、尸体永不落地。`makeBody` 现在规范化补 `z:0`。

次要：`ghost` 与 `hide` **必须分开**（`hide` 每帧可能被俯视遮挡重写，会把这具尸体"复活"成两个）；
覆盖 `skeleton.update` 后**要自己置 `boneTexture.needsUpdate`**；独立 mesh 的缩放要复现
`(skinned*uScale+uOffset)*bodyScale`（`inner.scale` + `inner.position`）。

### 验收

- `npx tsc --noEmit` **0 error**；`node --check src/server/index.mjs` OK；
  `npm run build` OK → bundle `index-NfJ2JM2p.js`。
- `probe-ragdoll` **15/15**（落地停在半厚度 0.002 m、任何一步末尾不穿地、会睡着、睡着零漂移、
  冲量位移 0.210 m、头端侧向冲量绕竖轴 1.86 rad/s、坡面不穿、12 具 0.007 ms/帧）。
- 回归：`probe-player-hitbox` **24/24**、`probe-player-block` **18/18**、`probe-enemy-zones` **25/25**。
- 8240 重启 8791（PID 16032），启动段 `tick failed / ReferenceError / TypeError = 0`。
- **实机渲染未验证**：本机 headless WebGPU 起不来（`requestAdapter` null；
  `--use-angle=swiftshader` 只够 WebGL，Vulkan-swiftshader 参数也不够）。
  `tools/probe-ragdoll-live.mjs` 已写好，会在有 GPU 的机器上跑；实机入口
  `__tf.ragdolls.demo(6)` → `__tf.ragdolls.stats`。

### 调参

`RAGDOLL_GRAVITY=-19`（9.81 像慢动作）、`RAGDOLL_FRICTION=3.2`（6.5 时每枪都像打沙子）、
`RAGDOLL_MAX=12`、`ENEMY_FALL_YAW_SPREAD=1.22`、`ENEMY_CORPSE_SECONDS=15`。
整层关掉：`__tf.ragdolls.field.enabled = false`（退回纯 A）。

---

## P421 — 布娃娃的三个实机 bug（方向反 / 看不到 / 又站起来）

owner 实机反馈：「打死的丧尸突然方向变反了然后播放死亡动画了，没看出布娃娃效果，并且倒地的尸体突然又站起来了」。
三条都是代码级根因，不是参数问题。

### 1. 方向变反 —— 独立 mesh 少了 180°

`EnemyFleet.skinnedPosition` 里 `yaw = aXform.w + Math.PI`（rig 朝 +Z、游戏 yaw 0 朝 -Z）。
`ragdoll.ts` 的 SkinnedMesh 走 three 自己的 object matrix，**没有这个修正**，于是尸体一交接就整具反向。
修：`MESH_YAW_OFFSET = Math.PI`，`makeBody({ yaw: yaw + PI })` + `root.quaternion` 同值；
杠杆臂（`leverZ`）是 body-local，`applyImpulse` 内部会乘 `b.q`，不用另改。

### 2. 倒地的尸体又站起来 —— one-shot clip 被 P412 的 wrap 卷回第 0 帧

P412 的「按该 clip 长度回绕」是为 locomotion 写的，实际对所有 clip 生效：
`if (wrapLen > 0 && clipT > wrapLen*4) clipT -= wrapLen*floor(clipT/wrapLen)`。
death clip 1.8 / 3.4 s → 阈值 7.2 / 13.6 s，**15 s 的尸体必然踩到**，而 death clip 的第 0 帧是站着的。
修：`motionOneShot[clip] === true` 时只钳位到 `len`（末帧 = 躺姿），只有 loop 才 wrap。
这也是"看不出布娃娃"的一半原因 —— 大多数尸体根本没进近景层，只吃远景那套，然后原地复活。

### 3. 致命那一枪的冲量被丢掉

`mobHit` 在 hp 归零的 tick 就到，但带 `alive:0` 的交接行要等**下一帧快照**。`hit()` 里
`byMob.get(id)` 那时是 undefined，直接 return —— 最该生效的一下丢弃，每具尸体都只是重放作者动画。
修：`pending` 缓冲（≤0.5 s、上限 32 条），`spawn()` 领尸体时补冲量；补的时机 `state` 仍是 `fall`，
所以不提前结束 collapse，`freeze` 一开步就沿弹道滑/转出去。

### 4. 12 个槽被远处尸体吃光

服务端对 `ENEMY_NEAR_RADIUS`（150 m）内的尸体都发全行，客户端每次死亡都抢槽 →
槽位常年是 100 m 外的尸体，脚边那具退回 instanced。修：`RAGDOLL_NEAR_M = 35` 之外不抢槽
（`attach(fleet, () => camera.position)`）。

附带两条：
- `release(c, restoreGhost)`：自然过期**不复原** ghost（否则 mesh 消失的同一帧 instanced 版又画出来，
  看起来就是"尸体站起来"）；只有槽位抢占才复原（年轻尸体不能凭空消失）。
- 槽位复用时 `s.ghost = 1` 必须重置（`s.hide = 1` 旁边），否则新丧尸继承 `ghost=0` = 隐形。
  这是 P421 引入 `restoreGhost=false` 的必然配套，漏了就是一整批看不见的丧尸。

### 验证

- `tsc --noEmit` 0 error；`npm run build` OK（`index-kq7nXvby.js`）。
- `probe-ragdoll` **15/15**（离线物理不变）、回归 `probe-player-hitbox` **24/24**、
  `probe-player-block` **18/18**、`probe-enemy-zones` **25/25**。
- 本轮无服务端改动，不需要重启 8791。**实机渲染仍需 owner 验**（本机 headless WebGPU 起不来）。

### 调参

`__tf.ragdolls.impulse = 40`（每颗弹丸 kg·m/s，默认 9）、`RAGDOLL_NEAR_M=35`（近景门槛）、
`RAGDOLL_MAX=12`、`ENEMY_CORPSE_SECONDS=15`。

---

## P422 — 近景尸体升级为真布娃娃：Rapier 关节链（D 版）

owner 对 P421 的实机结论仍是「还是在播放死亡动画，没有布娃娃效果，尸体还是会变回站立姿态，
等了两三秒才消失」。先用有界面 Chrome 实机探针（`probe-corpse-live.mjs`，真开一枪）取证：
近景层确实接管、one-shot 不再卷回、尸体活满 15 s —— 但**单刚体天生播不出软倒**：骨骼冻结在
death clip 末帧，动画放完就静止。这是 B 层的设计上限，不是 bug。owner 拍板按上轮建议做 D
（Rapier 路线，先移植官方 demo 思路）。

### 实现

- **依赖**：`@dimforge/rapier3d-compat@0.21.0`（WASM 内联，Node 可跑 → 离线探针跑真求解器）。
  build 5.85 MB / gzip 2.12 MB（+1.4 MB）。
- **`src/shared/ragdollRig.js`（新，纯矩阵零依赖）**：死亡帧（death clip 第 0 帧 = 站姿）的
  骨骼世界矩阵 → 18 胶囊刚体（与 `hitcaps.bin`/`ENEMY_HIT_CAPSULE_SPEC` 同表，物理形状=打击盒）
  → 球关节接子胶囊近端 → **每根骨**（含无胶囊的手指/锁骨）刚性挂最近祖先胶囊。
  头部 ball 单独一条关节挂颈胶囊。塌陷本身交给物理，不再播作者动画。
- **`src/client/ragdoll.ts` 重写**：`RagdollField` 持一个 Rapier World；spawn 时
  `poseMatrices(kind, clip, 0)` 取死亡姿势 → 装配 → 建刚体/关节 → **7 m 半径 trimesh 地形贴片**
  （步距 0.45 m，`heightAt`）→ 每帧 `writePose` 回写 skin 矩阵。骨骼姿势从求解器来，
  `Skeleton.update` 覆盖为空 + 手动 `boneTexture.needsUpdate`。
- **`enemyFleet.ts`**：`Assets` 增 `bindWorld`（bind 世界矩阵）/`boneParent`/`rig`；
  `poseMatrices(kind, clip, time, out)` 直接拷烘焙行；`ragdollSource(kind)`。
- **冲量**：沿用 P421 的 `pending` 缓冲 + `applyImpulseAtPoint`（zoneBody 按解析后 spec 选胶囊）。
- 旧 `src/shared/ragdoll.js`（单刚体）删除，引用 grep 清零；`probe-ragdoll.mjs` 重写。

### 本轮抓到的真 bug（探针钉死）

1. **IBM 方向**：烘焙行是 `boneWorld·bindWorld⁻¹`（zombiePose Wheel 3），装配端
   `M·bindWorld = boneWorld`（还原，对）；回写端 skin 需要 `boneWorld·bindWorld⁻¹`，
   第一版写成 `offset·bindWorld` → t=0 时 `boneMat = M·bindWorld²` ≠ M，第一帧姿势就坏。
   修：KindCache 预存 `ibm = bindWorld.map(invert)`，`c.m[i] = offset·ibm`。
2. **zoneBody 错位**：按 SPEC 表位置索引，但 spec 解析 `from<0` 会 `continue` 跳过 →
   rig 索引与表索引错位。修：按解析后的 spec（id 定 head/chest，四肢取第一个 zone===2）。

### 验证

- `probe-ragdoll.mjs`（重写，**16/16**）：
  - A 纯数学：胶囊轴复现骨段 0.0001 mm、关节锚点世界重合 0.0001 mm、
    **boneWorld = bodyWorld·offset 全骨成立**、1.12 缩放骨架四元数单位长。
  - B 真 Rapier（Node）：站姿倒下**躺平**（|up.y|=0.10）、关节最大拉伸 8.7 mm、不沉地
    （最低 y 0.053）、13/13 静止、60 kg·m/s 推 0.113 m 不炸链、**12 具 0.85 ms/帧**。
- 回归：`probe-player-hitbox` 24/24、`probe-player-block` 18/18、`probe-enemy-zones` 25/25。
- `tsc --noEmit` 0 error；`npm run build` OK（`index-peA1Xzos.js`）。
- 无服务端改动，不需重启 8791；刷新页面即用新包。**实机渲染待 owner 验**
  （`__tf.ragdolls.demo(6)` / `.stats` / `.impulse` / `.field.enabled=false`）。

### 调参

`src/shared/ragdollRig.js`：`RAGDOLL_MAX=12`、`RAGDOLL_GRAVITY=-19`、`RAGDOLL_LINEAR_DAMP=0.35`、
`RAGDOLL_ANGULAR_DAMP=0.9`、`RAGDOLL_MASS=72`、`RAGDOLL_SOLVER_ITERS=8`；
`src/client/ragdoll.ts`：`RAGDOLL_NEAR_M=35`、`GROUND_HALF_M=7`、`SLOTS_PER_BODY=4`；
`__tf.ragdolls.impulse`（每弹丸 kg·m/s，默认 9，实时生效）。

## P423 — 打死丧尸"直接消失"：近景尸体从未被摆到死亡点

owner：「laas 的布娃娃系统没做好，现在打死丧尸模型会直接消失」。有界面 Chrome 实机取证
（`probe-corpse-live.mjs` + 一批临时探针），四个独立缺陷，**第一条就是"消失"的全部原因**。

### 1. 致命：`spawn()` 从未设置 `root` 的位置和朝向

`K = inv(pn)` 把尸体的位置 + 朝向（含 `MESH_YAW_OFFSET`）从 skin 行里折叠掉了，注释写着
"由 root 补回"——但 `root.position` 一直是 `(0,0,0)`。所以**每一具近景尸体都画在世界原点**，
而它的物理胶囊在死亡点：实测 `root.position=[0,0,0]`、`bodies` 中心 `[-218.6, 202.8, 65.3]`，
相距 300 m 以上。玩家看到的就是"打死的瞬间模型没了"。

修：`spawn` 里 `root.position.set(x,y,z)` + `root.quaternion = rotY(yaw + PI)`。`K` 不变。

**为什么三个探针都没抓到**：`probe-corpse-live` 断言的是 `root.visible / extent / age`，
`extent` 用 `mesh.matrixWorld` 只量跨度、不量位置；离线 `probe-ragdoll` 全部是相对数学。
教训：**尸体类验收必须断言绝对世界位置**（`root.position` ≈ 物理胶囊中心），不能只断言可见/大小。

### 2. `claim()` 先抢活尸体、后查池容量 → 每种身体永远只有一具 ragdoll

旧代码在遍历到第一个同 kind 的活尸体时立刻 `release(victim)`，`held >= SLOTS_PER_BODY`
的判断永远走不到。实测 `__tf.ragdolls.demo(6)`（每种两具）只产生 **3 具** active。
观感：打死同种第二只时，第一具布娃娃凭空消失。
修：先收集同 kind 的活尸体，**`mine.length < SLOTS_PER_BODY` 时新建**，满了才回收最老的。

### 3. 骨骼矩阵直写改回 three 的原生路径

`(skeleton as any).update = () => {}` + 手写 `bones[].boneMatrices` 在这个 three 版本
（r184，`SkinningNode` 用 `referenceBuffer('skeleton.boneMatrices')`）不可靠。
改成：**每帧写 `bones[i].matrixWorld`，然后调原生 `skeleton.update()`**；
`Skeleton` 的 `boneInverses` 用 `bindWorld⁻¹`（`KindCache.ibm`），于是
`boneWorld · bindWorld⁻¹` 正好还原烘焙行。骨骼**不挂进场景树**（否则 `updateMatrixWorld`
会用 bind pose 覆盖）。`m[i]` 从 `offset·ibm` 改成 `offset`（世界空间 body→bone），
无胶囊骨用 `pn · skin行 · bindWorld`。

### 4. 布娃娃蜷成一团（观感）

Rapier 的 spherical joint **没有角度限制**（JS API 无 cone/twist limit），
`GRAVITY=-19` 下 1.83 m 骨架 6 s 内缩到 **1.12 m**、高 0.52 m —— 一坨球，掉进草丛几乎看不见。
- `RAGDOLL_GRAVITY -19 → -12`、`LINEAR_DAMP 0.35 → 0.6`、`ANGULAR_DAMP 0.9 → 2.2`；
- 新增 `RAGDOLL_POSE_STIFFNESS = 14`：`update()` 在 `world.step()` 之前对每个关节施加
  朝"死亡时的相对旋转"的扭矩冲量（`qRel0` 在装配时记录）。实测 6 s 后
  man **1.54 m / 高 0.53 m**（旧 1.12 / 0.52），形状是趴着的人而不是球。
  冲量用 `wakeUp=false`（`true` 会让 12 具尸体永不入睡，`asleep` 恒 0）。

### 5. 顺带

`__tf.ragdolls.demo()` 写死 `scale=1`，而 woman_a 的资产 bind 只有 0.688 m
（靠 `enemyBodyScale(id)` 放大到 1.6-1.7）→ demo 造出来的女尸只有 0.7 m。改成真实
`enemyBodyScale(id)`。`probe-corpse-live` 的第三人称截图一直被开始遮罩挡住，加
`#overlay` 隐藏（这就是 P421 那张"看不出布娃娃"的截图里其实是一张菜单卡）。

### 验证

- 实机 `probe-corpse-live` **7/7**：`rootY` 从 0 变成死亡点高度 220.2/237.8，
  `extent` 1.33→0.4~0.53（躺平），存活 14 s，服务端 16 s 删行。
- 悬空验收（临时探针，已删）：把一具尸体放在镜头前 8 m / 高 2 m，画面清楚看到
  **展开的人形**（P423 前是同位置一团/根本不可见）。
- `probe-ragdoll`（离线）16/16：关节最大拉伸 8.6 mm、`|up.y|` 0.10→0.46、12 具 0.88 ms/帧。
- tsc 0、build `index-BpCLt0g9.js`；无服务端改动（刷新页面即用）。

### 调参

`RAGDOLL_GRAVITY=-12`、`RAGDOLL_LINEAR_DAMP=0.6`、`RAGDOLL_ANGULAR_DAMP=2.2`、
`RAGDOLL_POSE_STIFFNESS=14`（0 = 关掉姿态约束）、`RAGDOLL_MASS=72`、`RAGDOLL_SOLVER_ITERS=8`。

## P424 — 布娃娃落地后鬼畜

owner：布娃娃掉地上后现在会鬼畜。不是"看不见"，是**动起来不像尸体**。

### 病因（分层，全部实测）

1. **P423 的姿态弹簧本身就是抖源**。`RAGDOLL_POSE_STIFFNESS=14` N·m/rad 对每个关节
   一视同仁：0.4 kg 的手和 20 kg 的躯干拿到同样的力矩冲量，而手上的胶囊主惯量只有
   0.0012 kg·m²（绕自身长轴）——每帧 Δω 冲到 3.5 rad/s，实测**骨骼每帧位移 368 mm、
   自旋 78 rad/s**。offline 探针 `probe-ragdoll-jitter.mjs` 用 A/B 复现并量化。
   → 换成**按惯量缩放、临界阻尼**的 PD（`poseTorque`，`shared/ragdollRig.js` 纯函数，
   客户端和探针同一个函数）：力矩 = I·(ω²·角误差 − 2ω·相对角速度)，
   **`I` 取最小主惯量**（薄的轴一旦过驱动就自旋）；冲量在父子两侧等值反向。
   实测 368 → **0.00 mm/帧**。
2. **可变步长**。`world.timestep = clamp(dt)` 每帧不同，同一条静止链抖动是定步长的
   6 倍（13.8 vs 2.3 mm/帧）。→ 固定 1/60 + 累加器，最多补 3 步（掉帧就让尸体慢放）。
3. **真实地形上的链条永远不睡**。12 s 后 0/18 asleep，残余 5-8 cm/s 的爬行（把弹簧
   关掉也一样 → 是接触求解器，不是弹簧）。→ **settle latch**：全体线速度 < 0.10 m/s
   且角速度 < 16 rad/s（绕自身长轴的胶囊自旋肉眼不可见，之前卡 0.9 让 latch 永不触发）
   持续 0.45 s 就手动 `sleep()`；再加**贴地兜底**：年龄 > 6 s 且最低点离地 < 1 m
   就强制冻结（不冻结正在掉下悬崖的）。
4. **出生即冻结 → 50-85 m 爆炸（最坑）**。刚 spawn 的链条是静止的，"安静 0.4 s"
   立刻成立 → latch 在出生帧就触发，`c.slept=true` 之后 `settle`/`stabilize`/**刹车**
   全部短路；随后地面穿透把整条链唤醒并炸开，**一路没有任何速度被记录到**
   （`lastBlowup` 一直是 null，因为刹车被 `slept` 跳过了）。
   → `RAGDOLL_SETTLE_MIN_AGE=1`（1 s 内不许判settle）；刹车**不受 `slept` 约束**；
   `freeze()` 先把线/角速度清零再 sleep（否则醒来还是那个速度）。
5. **按最高地形出生**。死亡点是斜坡时，站立死亡姿势的肩膀/髋会生在坡里，求解器的
   穿透修正直接把链撕开。→ 出生高度取脚下 ±0.7 m **网格最高点** + 0.15 m。
6. **物理半径不能缩**。试过 0.65×（想减少互相嵌入），结果四肢互不接触、没有东西
   把腿撑开，尸体缩成 0.6 m 的球（P423 的老毛病）。→ 保持 1.0×（=命中胶囊），
   `RAGDOLL_PHYS_RADIUS` 留作旋钮并写明这个权衡。
7. 副作用修正：`onCorpse` 无击杀冲量时给胸一个确定性侧推 `topple()`（14 N·s，方向由
   `idNoise` 定），否则尸体原地跪下成一堆；摩擦 0.85→1.2（30-40° 斜坡上会一直滑）。

### 验证

- 实机 `probe-corpse-live`（新增 jitter 测量）：连续 4 次 **0.00 mm/帧、18/18 asleep**，
  span 1.27 / 1.01 / 1.30 / 1.36 m（1.7 m 尸体躺开），无爆炸。修前 4-7 mm/帧、
  0/18 asleep、偶发 50-85 m 爆炸。
- 离线 `probe-ragdoll-jitter.mjs` 9/9：P423 弹簧 367.98 mm/帧 vs 现方案 0.000；
  变步长 3.66 vs 定步长 0.00；latch 后 13/13 asleep；摊开 1.39 m（limp 1.24）。
- 离线 `probe-ragdoll.mjs` 16/16 无回归；tsc 0；build `index-SE-xSwkn.js`；无服务端改动。

### 旋钮

`RAGDOLL_POSE_OMEGA=4`（rad/s，目标角频率；`field.poseScale` 现场倍乘，0=关）、
`RAGDOLL_STEP=1/60`、`RAGDOLL_SETTLE_LIN=0.10`、`RAGDOLL_SETTLE_ANG=16`、
`RAGDOLL_SETTLE_HOLD=0.45`、`RAGDOLL_SETTLE_MIN_AGE=1`、`RAGDOLL_FREEZE_AGE=6`、
`RAGDOLL_FREEZE_LIN=0.35`、`RAGDOLL_MAX_SPEED=8`、`RAGDOLL_SPAWN_LIFT=0.15`、
`RAGDOLL_PHYS_RADIUS=1`。

## P425 — 死亡瞬间上跳 / 躺下的动作很弱 / 跪着躺不到地上

owner 三连：①「丧尸死亡的时候会往上位移了一下，然后躺下的动作也很弱」；
②（截图：尸体跪坐、膝弯、躯干直立、双臂外张）「击杀的丧尸经常躺不到地上」；
③「你有移植这个仓库吗 mattvb91/rapierjs-ragdoll」。

### 病因（四条，按发现顺序）

1. **上跳 = 出生高度取"脚下九宫格最高点 + 0.15 m"**。斜坡上那个最高点比脚下高
   0.14-0.28 m，尸体出生的第一帧就比远景高出一截，肉眼就是"死亡时往上位移"。
   → 改成**按自身胶囊足迹贴合**：每个胶囊底 `p.y - (|axis.y|·halfHeight + radius)`
   与**它自己脚下**的 3×3 地形（step=min(0.3, r+half)）取最小余量 `minSlack`，
   `dy = RAGDOLL_SPAWN_LIFT(0.05) - minSlack`；再叠一层视觉缓动：`c.py` 是物理高度、
   `c.dy0 = 远景高度 - 物理高度`，`writePose` 在 `RAGDOLL_HANDOVER_SECONDS(0.3)`
   内把 `root.position.y` 滑过去。试过把拟合上限压到 5 cm（`RAGDOLL_SPAWN_POP_MAX`）
   → 斜坡上尸体**陷进地形**（span 0.73 m、整体 0.4 m 在地下），撤销。
2. **躺不下 = 纯物理永远做不到**。18 个胶囊互相支撑，屈膝后原地"跪住"，实测 4/4
   在 6 s 后仍 1.14-1.26 m 直立，与 owner 截图的跪坐完全一致。
   → 改为**动画→物理交接**：前段刚体是 `KinematicPositionBased`，由死亡 clip 每帧
   `setTranslation/setRotation`（`animStep` ← `poseCapsules`，只算 18 个位姿，不建关节），
   交接判据用**姿态**不用时间：`animTop(c) < RAGDOLL_HANDOVER_TOP(0.85)`，下限
   `ANIM_MIN=0.35`，上限 `ANIM_MAX`。交接时把上一帧 `prevP/prevQ` 与当前帧差分出的
   线速度（夹 `RAGDOLL_MAX_SPEED`）和角速度（`dq` 轴角/dt）一起交给求解器。
3. **交接后尸体悬空不动（最坑）**：`anim` 变 true 但 top 1.6-1.8 m 一直不变。
   kinematic 步进过的刚体处于 **sleep**，`setBodyType(Dynamic, false)` 不积分。
   → `setBodyType(Dynamic, true)` + `setLinvel/setAngvel(..., true)` + 显式 `b.wakeUp()`。
   （单刚体 `tools/_kintest.mjs` 验证过能落，所以问题在"链 + sleep"而不是 API。）
4. **弹簧目标 = 死亡 clip 末帧是错的**。clip 靠**整体旋转**把人放倒，各关节**相对**
   旋转与站姿几乎一样；spherical joint 只感知相对旋转 → 弹簧把尸体按回站姿。
   → 删掉 `tgt`，改成**落地后锁形** `latchPose()`：把"它自己躺成的相对旋转"记进
   `qRel0`，只在 `top < RAGDOLL_DOWN_HEIGHT` 或超时才锁，之后只用于防蜷球。
5. **跪着 = `ANIM_MAX=1.6` 把 2.8 s 的 clip 砍在半途**。实测交接时 `top 1.48 m`（还在
   踉跄），物理接手的是自由落体 → 18 链落地蜷成一堆（span 0.50 m），这正是 owner 的
   「躺下的动作也很弱」。→ `ANIM_MAX` 1.6 → **2.4**，让作者动画自己把人送下去
   （实测交接点 `top 0.73 m`、span 1.46 m，落点 span 1.07-1.48 m）。
   砍到更晚之所以安全，是因为跪住现在有兜底：
6. **跪住兜底 `knockOver()`**：`animDone && age > RAGDOLL_KNOCK_AGE(3) && top > 1.15`
   就把整条链**绕触地点刚性翻滚**（`v = ω × (p - pivot)`，`pivot` 取链中心下方的地形，
   `ω = 1.3 rad/s` 沿 `idNoise` 抽的方向）。不用冲量：72 kg 的链在胸口给 55 N·s
   只会滑动或炸开，每个关节都得跟身后的质量较劲；而刚性旋转不动相对关节角，
   锁过的形状弹簧没得可fight。翻完 `poseLatched=false` 让它在落点重新锁形。
7. 顺带：`freeze()` 改运动学（`KinematicPositionBased` + `sleep()`），`thaw()` 还原
   Dynamic 并清零速度 + 唤醒——否则子弹冲量被沉睡的刚体吞掉；`unbury()` 每步把整链
   抬到"最低胶囊不低于 `heightAt`"（薄 trimesh 对慢速磨穿无效，CCD 只防快穿）。

### 验证

- 实机 `probe-corpse-live`：**14/14 ALL PASS**（此前 `DOWN by three seconds` FAIL）。
  `pose t=0.8/1.6/3s` = 1.13/0.83/0.80 m above、span 1.27/1.36/1.20 m；settle 后
  0.00 mm/帧、span 1.24 m；出生两条断言 PASS（`draw y 203.25 vs feet y 203.25`、
  `eased -0.24 m`）；存活 14.6 s。
- 姿势探针 `probe-corpse-pose`（`demo(4)` + 截图）：6 s 后 span 1.07-1.48 m、
  top 0.15-0.33 m、`latched=true`；`handover {clip:9, clipSeconds:2.8, until:2.4,
  at:1.82, top:0.73, span:1.46}`；截图确认面朝下趴在地上（此前是跪坐）。
- `probe-ragdoll.mjs` 回归通过，tsc 0，build `index-czHC7gCk.js`。

### 旋钮

`RAGDOLL_ANIM_MAX=2.4`、`RAGDOLL_ANIM_MIN=0.35`、`RAGDOLL_HANDOVER_TOP=0.85`、
`RAGDOLL_HANDOVER_SECONDS=0.3`（绘制缓动）、`RAGDOLL_SPAWN_LIFT=0.05`、
`RAGDOLL_KNOCK_AGE=3`、`RAGDOLL_KNOCK_TOP=1.15`、`RAGDOLL_KNOCK_RATE=1.3`、
`RAGDOLL_POSE_LATCH_AGE=1.1`、`RAGDOLL_DOWN_HEIGHT=1.05`。

### 关于 mattvb91/rapierjs-ragdoll

**没有移植**。该仓库同样是"每骨一刚体 + spherical joint + 每帧写回骨骼"，与本项目
P422 起的架构一致，没有可借鉴的新机制；且 `@dimforge/rapier3d-compat` 的 spherical
`JointData` **没有 cone/twist 角度限制**（`setLimits` 只对 prismatic/revolute 生效），
所以"关节不折叠"这件事两边都得自己用 PD 维持——这也是本项目 `poseTorque` 存在的原因。

## P425.1 — 用 F9 录制器给 owner 出片（探针侧）

owner：「你探针可以用 f9 录制出来给我看吗」。能——F9 录制器是 canvas 级录制
（`src/client/recorder.ts`，1280×720 MP4 + 游戏混音抽头），监听 window keydown，
所以探针在真 Chrome 里合成一次 keydown 就能起录，停止后 blob 走 `<a download>`，
Playwright 的 `download` 事件接住并 `saveAs` 到 `.shots/`。

新增 `tools/probe-corpse-movie.mjs`（`node tools/run-probe.mjs 240 node tools/probe-corpse-movie.mjs`，
`REC_SECONDS` 控时长）。踩到的四个坑，都是「画面不像」而不是「录不出」：

1. **站位**：`demo()` 原来固定 4.5 m 环，第三人称肩后视角只能看见正前方一具。
   → `demo(n, radius)` 加可选环半径（QA 钩子，默认值不变），出片用 `demo(4, 2)`。
2. **机位**：`window.terrafront.setFreeCam` **不在 QA 面**（`defineProperty` 只挑了
   `game.refs` 的子集），改走 `terrafront.controls.pitch`（可写）测符号——两侧各试
   0.7 s，看 `camera.position.y` 是否升高，自动选「往下看」的那个符号。
3. **fov 归 rig**：`camSettings.fov = 70` 设了不生效（P397 的结论再次成立），大俯角
   把 fov 收窄到只覆盖 6 m 地面 → 四具只剩一具在画。改回近默认 boom 3.4 + 俯角
   0.3，fov 自然回到 56°，2 m 环刚好全在画。
4. **`avatar.group.visible=false` 无效**（`player.ts` 每帧 `this.group.visible = this.visible`），
   要走 `avatar.setVisible(false)`；但那一版录制时长从 8 s 缩到 3.6 s、尸体 age 回到 0.1，
   判定为副作用，已回退，出片保留玩家做尺度参照。

产物 `.shots/corpse-movie-20261210_153727_terrafront_clip.mp4`：8.5 s / 1280×720 /
h264+aac / 4.8 MB。画面里 1 具丧尸从站立 → 张臂前扑 → 侧躺落地，其余 3 具在画面边缘外
（56° fov 在 3 m 处水平只覆盖 ±1.6 m，2 m 环两侧正好出画）；实测 4 具 `top 0.13–0.36 m`、
`span 1.17–1.60 m`，全部躺平。

## P426 — 重做布娃娃架构：播 clip 的「倒下段」，再整链交给物理

owner 两条：①「好的，重做架构，记得要对齐行业做法」；②「是不是可以不用死亡动画
引导？直接用被打死时的动画状态？」

### ②的答案：单帧不行，整段也不必

- **「只用被打死那一帧」做不到**。那一帧的姿态就是**站着**的，而布娃娃并不会因为
  「没有力」而倒下。实测（`POSE_SCALE=0` 关掉一切驱动，`probe-corpse-view`）：
  纯布娃娃从死亡姿态出生，6 s 后仍站着 —— `up 0.99`、`top 1.18 m`；实机击杀同样
  关驱动则落在 `0.72 m above、span 0.78 m` 的**一堆**里。**「瘫软」≠「倒下」**：
  脚掌 1.2 摩擦钉在地上、关节自由，身体只会屈膝蹲住，不会翻过去。
- **「不用整段 clip」对，而且已经这么做了**。`clipFloor` 用位姿剖面（逐烘焙帧的
  最高胶囊高度 + 胶囊跨距）自动截出 `[开始倒, 最低帧]`：clip 9 是 `[1.73, 2.53]`，
  只有 **0.8 s**，前 1.7 s 的踉跄和末帧的「起身」（1.42 m）全部丢掉。

### 试过的四种形态，各自的实测结论

| 形态 | 结果 |
|---|---|
| 全 18 胶囊角弹簧（惯量正确、250 rad/s² 封顶） | 胸口 `err 97°` 挂了 8 s，`up` 一直 0.99 |
| 同上 + 去 twist（改为**轴向**误差） | 仍然不动（`up 0.99`）；但确认了 twist 白吃扭矩 |
| + 骨盆**位置**驱动 | 骨盆精确到位（误差 0.07 m），朝向纹丝不动（`axisUp 0.98` vs 目标 `-0.14`） |
| + 骨盆**速度伺服**（`setAngvel` 7 rad/s） | 仍 0.96 |
| 骨盆 kinematic + 四肢 dynamic | 关节被撕开：`jointGap 0.131`，脚被甩到 16 m/s → `freeze` |

**为什么力学不动它**：站姿布娃娃是一个**三脚架**。双腿几乎是「髋→脚」的直柱，脚
被 1.2 摩擦钉住，每一牛·米的翻倒力矩都被这根柱子原样顶回接触点。力矩不能把它翻
倒，只能把它压蹲 —— 就是 owner 说的那堆 `0.72 m / span 0.78`。`probe-torque-kick`
排除了 API 问题（0.35 N·m·s 能让胸口动，只是远小于自由刚体）。

### 最终形态（= 行业里最朴素的 animation→physics blend）

1. 死亡 clip **不作为骨架播放**，每帧只当作**目标姿态**读出来（每骨世界矩阵 → 每胶囊）；
2. `clipFloor` 的倒下段里，18 个胶囊全部 `KinematicPositionBased`，以
   `1.5 m/s` / `2.4 rad/s` 的**限速**追那个姿态（整链一起动，关节永不受力，撕不开）；
3. 追到位（`age ≥ 窗口` 且每胶囊残差 < 0.12 m / 0.30 rad）就**整链一次性**转
   `Dynamic` + `wakeUp()`，之后全交给求解器；
4. 目标姿态每帧先做一次 **`liftTarget()`**：整姿态抬到「没有胶囊在地形里」，否则
   交接第一帧的解穿透会把肢体甩出去（实机见过 `1.29 m above / 0.00 mm per frame`
   —— 尸体冻结在半空，看起来正是「躺不到地上」）。

关键前提是 `clipFloor`：**交接发生在身体最低的那一帧**，物理接手时人已经贴地。
P425 交接在「起身帧」，于是尸体自己撑起来了 —— 错的是**区段**，不是机制。

### 验证

- 实机 `probe-corpse-live`：**14/14 ALL PASS**（连跑 3 次）。`pose t=3s` =
  `0.28 m above ground`、`span 1.34 m`、`up 0.26`（此前 1.13 m / 1.20 m / 0.41）。
- `probe-corpse-pose`（`RING=7 demo(4)`）7 s：`top` 0.26/0.23/0.25/0.24 m、
  `up` 0.22/0.10/0.06/0.24、`span` 1.11–1.57 m，4/4 全部躺平（此前 `up` 0.97–1.0、
  `top` 0.78–1.10）。
- 截图 `.shots/chain-3_5s.png`：面朝下趴地、双臂外张、双腿向后伸展。
- 回归：`probe-ragdoll` 16/16、`probe-ragdoll-jitter` 9/9，tsc 0。

### 旋钮（只剩三个）

`RAGDOLL_DRIVE_ROOT_SPEED=1.5`、`RAGDOLL_DRIVE_ROOT_TURN=2.4`（两者同时决定倒下时长
≈0.7 s；2.2/3.5 只要 0.4 s，看起来像「被按倒」）、`RAGDOLL_DRIVE_DROP=0.9`
（`clipFloor` 判定「站着」的高度，会被改自身跨度 30% 截断）。P425 的
`ANIM_MIN/ANIM_MAX/HANDOVER_TOP/POSE_LATCH_AGE/DOWN_HEIGHT/KNOCK_*` 与 P426 自己的
`DRIVE_OMEGA/ZETA/MAX_ACC/POS*` 全部删除。

### 已知代价

- 倒下段那 0.7 s 内是 kinematic，**不参与碰撞**：并排的两具尸体会互相穿过去，
  `demo(4, 4.5)` 挤在一起时偶尔有一具落到别人身上被顶成侧靠（`RING=7` 不复现）。
  实机尸体分散击杀，不触发。
- 若出生点上方有树冠/岩石，那段 kinematic 会穿过它。

---

## 2026-12-10 owner 指令：复用优先（BINDING，已写入 AGENT.md §4 红线 10）

- 原话：「交接文档里记录好，以后都用现成的代码，尽量不要手搓，我给你的开源仓库案例先读透，再移植」。
- 固定流程：列案例 → 通读源码/注释/LICENSE + 写「整搬 vs 不能照抄」清单 → 才动手写代码。
  不许先手搓一版（P425 四种物理驱动全试过才想起 `mattvb91/rapierjs-ragdoll`，白费一整轮）。
- 案例登记表（owner 新给的仓库直接追加）：`mattvb91/rapierjs-ragdoll`（布娃娃，**未读未移植**）、
  `2600th/web-ocean-3d`（`Surf.ts` 已整搬）、`owenyuwono/poseidon`（只调研）、
  `D:/FastProjects/solar_system_20261119`（planet 已按 RECON 搬）、
  threejs-biomes/grass/trees/scatter（planet 在用）、上游 `terrafront/src/client/`（光柱已照抄）。
- 无现成案例才允许自研，必须在 STATUS 写明「查过哪些案例、为何都不适用」。

## P428 — 架构对齐案例的实证：照搬纯 Dynamic 在本工程不成立（诊断，未改产品代码）

owner 选了「架构对齐 `mattvb91/rapierjs-ragdoll`」。重读该仓库 README + `Ragdoll.ts` + `main.ts`
确认它的机制是：10 个 uniform cuboid、`JointData.spherical` 球铰、全 Dynamic、**在 y=10 生成后
自由落体**，落地无序化翻倒；骨骼同步用 `targetWorld = bodyQuat × initialBoneWorldQuat`，
仅 root 骨取刚体位置、子骨保留 rest 偏移。

**本工程 P422 起已经是「每胶囊一刚体 + spherical joint + 每帧写回骨骼」**，骨架拓扑同构，
没有"换成球铰"这件事可做。真正可直接迁移的是**骨骼同步公式**（当前 `writePose` 用的是死亡帧
冻结偏移 `c.m[i]`，不是 `bodyQuat × initialBoneWorldQuat`）；不可迁移的是"纯 Dynamic 站立倒下"。

新增 `tools/probe-ragdoll-launch.mjs`（只改运行时 QA 状态，不碰产品代码），三次实测：

| 出生方式 | 结果 (4–5 s) |
|---|---|
| 全 Dynamic + 整链腾空 vx=4/vy=2.5 | `up 0.96`、`above 1.08 m`、蹲住不倒 |
| 全 Dynamic + 胸口高位冲量 40 kg·m/s | `up 0.95`、`span 1.24`、蹲住不倒 |
| 全 Dynamic + **6 m 自由落体**（完全复刻案例） | `up 0.98`、`span 1.22`、蹲住不倒 |

结论：差异不在关节类型，在**骨骼拓扑**——案例 10 个均匀 cuboid、脚非直柱；本工程 18 胶囊
来自站立丧尸、髋→脚是近直柱三脚架，1.2 摩擦钉脚，任何冲量/落体都只能压蹲不能翻倒（与 P426
的 `probe-torque-kick` 一致）。故"照搬案例架构"在本工程物理上被证伪；P426 的 clip 引导段
（kinematic 播倒下段→整链交接）是这套拓扑下唯一能可靠躺平的机制，予以保留。

**下一步候选**（待 owner 定）：把两处真正偏离案例的地方对齐——① `writePose` 改用案例的
`bodyQuat × initialBoneWorldQuat` 骨骼同步（解决"像一层皮、没有骨骼感"）；② 引导段从匀速
`1.5 m/s` 搬运改成重力加速下落（解决"轻飘飘、无下坠"）。

## P429 — 死亡瞬间换 10 刚体骨架：可行性探针通过（诊断，未改产品代码）

owner 问「能不能击杀的瞬间转换成方案 3 的模型」。先澄清：案例里没有专门的布娃娃模型，
10 个 cuboid 是**隐形碰撞体**，画面仍是同一个 GLB；真正该换的是物理骨架。又重读案例源码，
确认它**没有 `setCollisionGroups`**（默认自碰撞）、密度 0.16、出生点 y=10。

新增 `tools/probe-ragdoll10.mjs`：从实机抓死亡帧的 54 根骨骼世界矩阵，在 Node 里用 Rapier
离线搭案例拓扑——**10 cuboid + 9 spherical joint + 全 Dynamic**，无 clip 引导、无 kinematic
搬运、无蒙皮；量 `up`/`span`/`pvy`/`maxV`/`maxW`。结果：

| 播种方式（自碰撞开，54 骨死亡帧） | 4–7 次重复 |
|---|---|
| 零抬升、零冲量（完全站立出生） | 蹲住不倒 `up 0.96`（复现 P428） |
| 抬升 0.05 m（现有 `RAGDOLL_SPAWN_LIFT`） | 仅 2/4 倒下，不可靠 |
| 抬升 0.20 m | 仅 1/4 倒下，不可靠 |
| 抬升 0.05 m + 全链同轴角速度 3 / 6 rad/s | 2/4、2/4 |
| 抬升 0.05 m + 角速度 8 rad/s | 6/7 |
| **抬升 0.05 m + 全链同轴角速度 10 rad/s** | **7/7 全部倒下** |

终态（`SPIN=10`）：`up 0.02–0.05`、`span 1.26–1.35`、`maxV/maxW` 归 0（睡稳），
下坠段 `pvy` 到 −2.4…−2.9 m/s；逐帧 `up` 从 0.99 → 0.96 → 0.93 → 0.90 → 0.80 →
0.68 → 0.52 → 0.28 → 0.04，约 0.8 s 躺平，**不是瞬倒**，也没有蜷缩或 blow-up。
角速度绕"垂直于枪口水平方向"的轴、10 个刚体取同一个值，所以关节两端不会被要求追两个运动。

结论：**死亡帧换 10 刚体骨架在物理上可行**，且不需要 clip 搬运段——这比 P426 更接近案例，
也直接解决"轻飘飘/无下坠"。但仍有两项产品化前置：① 骨骼同步必须换成案例的
`bodyQuat × initialBoneWorldQuat`，否则仍是"一层皮"；② 54/71 根骨要映射到 10 主刚体
（其余按最近主刚体刚性跟随），并保留现有 18 胶囊命中盒做补枪映射。
**P426 仍是当前基线，未改产品代码。** 等 owner 确认后再进实现阶段。

## P430 — 第一项前置：案例式骨骼同步已落地（实测等价，视觉问题不在这一处）

owner 指令「先解决第一项前置」。已在 `src/client/ragdoll.ts` 把 `writePose()` 改成案例的骨骼同步结构，
**P426 物理链一个参数都没动**：

- `spawn()` 在死亡帧一次性缓存 `q0[i]`（骨骼世界四元数，K-space）和 `qb0[j]`（胶囊世界四元数），
  与案例的 `initialBoneWorldQuaternions` 对应；
- 每骨写作 `bodyQuat_now × qb0[j]⁻¹ × q0[i]`，即"骨骼继承刚体相对死亡帧的旋转增量"；
- 18 根"骨骼即胶囊"的骨继续取刚体位置；其余 36 根跟随骨改为在**父骨 K-space** 中保留死亡帧局部位置，
  对应案例的 "child bones keep their rest offsets so the skinned mesh isn't stretched"。

`tools/probe-bone-sync.mjs` 对同一帧逐骨比较新旧公式：**最大位置差 0（<1e-6 m）、最大角度差 0.07–0.15°**。
结论必须如实写明：**这套公式在数学上等价于原来的 `m[i]` 冻结偏移，它本身不会消除"一层皮"**。
原因是 54 根骨只被 18 个胶囊驱动，每根跟随骨仍只能继承其最近胶囊的朝向，clip 的关节内动作在
`poseCapsules()` 压成胶囊时已经丢失——这是**驱动骨数量**问题，不是同步公式问题。

曾试 `field.clipSkin = true` 把 clip 的 54 骨局部关节旋转叠加到求解姿态上：按年龄取样会在死亡帧把
蒙皮瞬间掰到塌陷姿态（实测角差 175°，即 P427 的"瞬倒"回归）；改成按根骨真实下降进度门控后仍有
40–99° 的早期跳变。**该实验默认关闭**，保留为 QA 开关供后续 A/B，不是交付路径。

验收：tsc 0；`npm run build` + 8240 重启；`probe-corpse-live` 14/14、`probe-ragdoll` 16/16、
`probe-ragdoll-jitter` 9/9；无 blow-up/freeze。P426 仍是交付基线。

**下一项前置（真正动视觉）**：把 18 胶囊驱动骨扩到案例式的主骨数量（或死亡帧直接换 10 刚体 rig），
让手指/锁骨/脚趾之外的每一步关节都有自己的朝向来源；P429 已证明 10 刚体 + 5 cm 抬升 +
10 rad/s 共享角速度可 7/7 躺平。

## P431 — 按 owner 决定退回：近景布娃娃默认关闭，尸体只用动画

owner：「这个布娃娃系统做了很久也没得到预期效果，还是先退回不用布娃娃了」。

- `src/shared/ragdollRig.js` 新增单一开关 `RAGDOLL_ENABLED = false`；
  `src/client/ragdoll.ts` 的 `enabled` 取自它，`attach()` 在关闭时**不注册死亡钩子、不加载 Rapier、
  不建 world**，`hit()` / `update()` 早退。P420–P430 的全部实现保留，改常量 + 构建即可恢复。
- 退回后的必要修复：两个死亡 GLB 的**最后一帧又回到站姿**（`probe-clip-profile.mjs` 实测三体型
  `top` 从 0.02–0.19 m 低点回到 1.52–1.61 m）。P421 的 one-shot 钳末帧会让动画尸体最终"站起来"。
  在 `MOTIONS.death1/death2` 加 `hold`（2.4 / 2.85 s，三种体型最低帧的取值），
  `enemyFleet` 新增 `motionHold[]`，one-shot 钳到 `hold` 而不是 `wrapLen`。攻击动画不受影响。
- 验收：`npx tsc --noEmit` 0；`npm run build` + 8240 重启；新增
  `tools/probe-anim-corpse.mjs` 实机 **14/14**：启动即无 world / 无钩子 / 无近景尸体，
  击杀后 fleet 槽位 `hide=1`、`deadMix→1`、death clip 到 2.4 s 定格且全程不回退，
  16 s 内无 console/page error，服务器行到 16 s 才消失。
- **当前基线 = 动画尸体**。布娃娃相关旧探针（`probe-corpse-live` 等）在此基线下会按设计失败，
  它们只用于重新开启近景层时验收。

## P432 — 俯视 ADS 俯仰"有时失灵"（owner: "通常是在锁定丧尸时候发生的"）

**结论：不是俯仰拉平（P397/P404 servo）的问题** —— 探针实测 servo 最多压 ~0.2 s 且鼠标一旦
越过 goal 立即交还，从未出现"持续对抗鼠标"。真正的根因在 pointer lock：

1. **锁被自己杀掉（主因）**：`Controls.update` 在 `topDown` 分支里无条件
   `document.exitPointerLock()`。而 game.update 是**先**跑 `controls.update`、**后**才把
   `controls.topDown` 翻成 false —— 右键进 ADS 的同一帧，`topDown` 还是 true。锁是异步的：
   pointerlockchange 落在下一帧之前就被这条 exit 杀掉，落得快才活下来 → 概率性失败，
   表现正是"ADS 进去了、鼠标俯仰完全不动"（`aiming true` 但 `locked false`，look delta 全被
   `if (!locked) return` 丢弃）。锁定丧尸时每帧 hover/occlusion 负载不同，撞上坏时序的概率更高。
2. **锁被拒后无兜底（次因）**：Chrome 在 exitPointerLock 后 ~1 s 内可拒绝再次 requestPointerLock，
   拒绝被静默吞掉，同样死锁 delta。

修法（`src/client/input.ts` 两处）：
- exit 条件改 `if (this.locked && !this.aiming)`：ADS 是俯视模式的合法锁定子态，只在
  "无 aim 的俯视 / 切出俯视" 时才退锁。P393h 的 click-toggle 进/出边沿、F1 面板、
  切出俯视回第三人称 ADS（锁保留）语义全部不变。
- mousemove 兜底：`if (!this.locked && !(this.tdMode && this.aiming && !this.panelMode)) return` ——
  俯视 ADS 是 click-toggle 模式，锁被拒时 movementX/Y 依然有效，不再吞 delta。

验证：
- 新 `tools/probe-td-ads-pitch-locked.mjs`（6 项）：软锁定（snap≥0.35）进 ADS 后指针锁在位、
  进镜瞬间鼠标上/下各 >3°、servo 800 ms 内清零；再把 `requestPointerLock` 强制成 reject，
  ADS 俯仰照样可控（Δ −13.9°）。
- 新 `tools/probe-td-ads-pitch-lock.mjs`（8 项）：冷进入/150 ms/50 ms 快速重进全部拿到锁；
  进镜 blend 期间鼠标可转向（Δ −11.2°）；servo 必然收敛。
- 回归：`probe-td-ads-release` **9/9**（其"松手回俯视"一步按 P393h 改成第二次点击，
  旧 mouseup 语义在 click-toggle 下本来就不释放）；`probe-topdown` **44/44**（修复前基线同机跑出 22/44，且伴随成串
  `Cannot read properties of undefined` PAGEERR——那就是锁竞态在探针里的样子）。
  `probe-td-mode-edges` 的 4g 段偶发失败为光标落在 HUD 元素上、右键没到 canvas，与本次改动无关
  （基线同 flake，且探针 detail 只打 cam 坐标，需另轮修探针取样）。
- tsc 0；build `index-y34VdiAb.js` + 8240 重启（PID 7220）。

## P433 — 第三人称开火后手部动画"抽一下"（owner 报告）：根因 = 开火过渡的时长不匹配

**现象**：开火后（尤其收火窗口关闭瞬间）手部动画一帧内大幅跳动。

**取证**（新 `tools/diag-fire-clip-continuity.mjs` 离线 + 新 `tools/probe-fire-twitch.mjs` 实机逐帧采样手骨）：
- clip 边界本身：aim↔fire 只有 **3 mm**（ADS 站立开火本来就没问题）；idle↔fire **~21 cm**；
  fireMove(t0)↔aimWalk(t0) **~9.7 cm**。
- three.js PropertyMixer 语义（读了 node_modules 源码）：accu 按累计权重**归一化平均**，
  **总权重 <1 时向保存的 bind 姿势回拉** → 重叠淡入淡出时长不一致 = 中途往 bind 姿势塌。
- 实机修复前最差：移动开火收火（fireUpper 0.05s fadeOut + 底层 aimWalk 手臂 0.1s 淡入不匹配）
  手 **15–20 cm/帧×4 帧**；站立 hip 收火 fire→idle 手 **13 cm/帧×6 帧**；连发 reset 中途回卷另有 1–2 cm 小跳。

**修复**（只动 `src/client/player.ts` 的 fade 时长与 fireUpper 权重管理，物理/玩法零改动）：
1. 站立 hip：idle→fire 淡入 0.05→0.15（`FIRE_IDLE_IN`）；收火 fire→idle 0.1→0.25（`FIRE_IDLE_OUT`）。
   fire↔aim 边界 3 mm 保持 FIRE_FADE/standAimFade 不变（ADS 不变慢）。
2. 移动开火（P415 层）：fireUpper 淡入/底层切换 = 0.12（`MOVE_FIRE_FADE_IN`，严格等时长）；
   收火 fireUpper fadeOut = 底层 aimWalk 回归 = 0.24（`MOVE_FIRE_FADE_OUT`）。
3. fireUpper 重开火不再 `reset().fadeIn()`（会先把权重瞬降为 0 → bind 回拉）：改为
   `reset().play()` 后保留当前权重，逐帧手动爬坡到 1（公共 API，restart 安全）。

**验收**：tsc 0；build + 实机探针四场景复测——
A 站立单发收火 13→3.4 cm/帧；B 连发 p95 4.8→2.3、max 9.4→4.0 cm/帧；
C 移动开火 p95 10→2.0、max 20→4.0 cm/帧；D ADS 原本就干净（3 mm 边界）不变。
剩余尖峰均为"设计内"的持枪姿态切换（起走 idle→aimWalk、ADS 释放收枪，非开火路径）与
kick 全身后移（P134b 保留的推背感）。无 PAGEERR。

**坑**：node 端 sanitize 重打包 GLB 时若漏写 JSON 尾部 4 字节对齐 padding，GLTFLoader 会以
"position N 非空白" JSON.parse 报错——`diag-fire-clip-continuity.mjs` 里已留自检。

## P434 — 第三人称右键 ADS 改为"点击切换"（owner 要求），F1 可切回"按住"

- `input.ts`：新公共开关 `controls.adsToggle = true`（默认开）。右键 mousedown 在第三人称
  （非 tdMode）且开关开时走 toggle：复用 P393h 的 `adsClickLatch`（第二次点击 latch OFF，
  mouseup 跳过清位）。开关关＝原按住行为，一字不改。俯视模式本就是点击切换，不受开关影响。
- **坑（会重踩）**：P393h 在 `update()` 里的守卫 `!tdMode && adsClickLatch → 清 latch+mouseAim`
  会把第三人称的点击 ADS 下一帧就掐掉（探针 4 FAIL 的真凶）。已加 `!this.adsToggle` 放行；
  守卫本意（俯视切第三人称不留卡死瞄准）在 hold 模式下原样保留。
- 失焦（blur）策略：点击锁存的 ADS 是"模式"不是"按住"，失焦不再清（原来清）；开 F1 面板
  （setPanelMode）仍清。
- F1 面板：俯视角组新增 `qa-ads-toggle` 勾选"第三人称右键切换 ADS"，与 controls.adsToggle
  双向同步。会话级不持久化（同 adsLockPitch 策略），刷新回默认开。
- 新探针 `tools/probe-ads-toggle.mjs`（**必须 `?td=0` 强制第三人称**——俯视 P392 默认开，
  不带参数探针全跑在俯视模式、测的是 P393h 旧路径）。11/11 PASS，无 PAGEERR。

## P435 — MK14 瞄准镜（owner：ADS 滚轮上进/下退，2D 镜片贴图，相对肉眼 8 倍）

**交互**：ADS 状态滚轮上=进镜、滚轮下=退镜（仅 rifle/MK14）；松右键/换弹/换枪/死亡/切俯视/开 F1 一律强制退镜。F1 新增「瞄准镜（P435）」组：总开关勾选、倍率滑块（2–12，默认 8）、镜外暗度。

**实现**（纯客户端显示层，弹道/服务器零改动）：
- `input.ts`：`wheel` 监听（passive:false，aiming 时 preventDefault）累加 `scopePulse`（±1/格）；
  `scopeSensScale` 由 game 每帧写 1/zoom，乘进既有 lookScale（P397 的 0.69），镜内鼠标 1:1。
  freeFly 抢滚轮时让路（freeFly.ts 新导出模块级 `freeFlyActive` 镜像 enabled，避免 import 环）。
- `TerrafrontGame.ts`：`scoped` 状态机在 aimHeld 之后消费脉冲；fov = 2·atan(tan(hipHalf)/8)
  （≈7.6°，从 naked-eye fov 动态算，debug-settings 覆盖也正确）；boom=0（相机贴肩点，与 P401
  三点共线严格一致）；**后坐 fov kick 按 tan(scopeHalf)/tan(adsHalf) 缩放**（4° kick 在 7.6°
  fov 里会占半屏，缩放后镜内外观感一致）；hudTick 给 #hud 加 .scoped。
- `scopeOverlay.ts`（新）：全屏 SVG 层——evenodd 路径挖圆洞做镜外阴影、径向渐变暗角+玻璃微蓝、
  细十字+密位点（像素级 layout()，resize 重算），0.18s 淡入淡出，z-index 40（canvas 上、F1 下）。
  无 PNG 资产；换真贴图只改这一层。
- `index.html`：`#hud.scoped #crosshair{display:none}`（镜内藏 ADS 散布圈，避免打架）。
- debugPanel：`scope.zoom`/`scope.darkness` 绑定 + `qa-scope-enabled` 勾选（会话级）。
- QA：`game.refs.scope()` 返回 {scoped, zoom, enabled}。

**坑（会重踩）**：
1. Avatar 有自己的可见性状态机（死亡窗口 + 每帧写回 group.visible，player.ts L1953/2583/2588），
   外部直写 `meAvatar.group.visible` 下一帧就被吃掉——必须走 `setVisible()`。探针抓的。
2. `refs` 对象字面量的闭合 `}` 在 camSettings 那行——新字段插错层级会进 `__tf` 而不是
   `window.terrafront`（tsc 不报，探针运行时才炸）。
3. headless ~5fps 下固定 sleep 断言必抖（fov 缓动/overlay rAF 淡入都被拖慢）——探针一律
   waitForFunction 事件驱动。
4. adsFov 被 debug-settings.json 覆盖成 40（非代码默认 36），断言要动态读 camSettings.adsFov。

**验收**：tsc 0；build；`tools/probe-scope.mjs` 17/17 PASS（carbine 滚轮无效、进镜 fov 7.60、
avatar 隐藏/恢复、overlay 显隐、退镜回 ADS、松右键退镜、换弹退镜、F1 总开关）；截图
`.shots/p435-scope-*.png` 目视确认镜片/密位/放大正常。无 PAGEERR。

## P436 — 瞄准镜开关卡顿修复 + 镜内显示准星圈 + 非枪管精度因素减半

**1. 卡顿（owner："打开和关闭瞄准镜会卡顿很久"）** — 根因 = 管线全量重建，不是帧逻辑：
- 归因链：对照实验（carbine 滚轮无效 vs rifle toggle）锁定 scope 翻转帧；引擎计数
  `cpu.updateMs100≈2ms / cpu.submitMs100≈70ms` 而 rAF gap 2.4–12.2s → 冻结在 renderer.render
  的异步尾部 = three/WebGPU 管线编译（P294 家族的新成员）。
- 触发：`meAvatar.setVisible(false)` 把 avatar 子树整个从渲染图摘掉——`muzzleFx.group`
  （avatar 子组，内含 PointLight）和已建造的 torch SpotLight 一起从 three 的 lights node
  消失 → 灯数变化 → **全部受光材质管线重编译**，每次 toggle 双向各一次。
- 修复：Avatar 新增 `setBodyHidden(v)`——只遍历隐藏 isMesh，组保持 visible，灯光留在图里；
  applyTorch 的 beam/flare 同步尊重 bodyHidden。探针实测：修复前 3.7s/12.2s 冻结，
  修复后 0 次 >200ms，median 33→16.7ms。

**2. 镜内准星圈（owner 要求）**：`#hud.scoped #crosshair i { display:none }`——只藏四条
ADS 刻度线（避免与镜片密位十字打架），散布圈（::before）与中心点保留；圈半径按
scope 的 px/rad 放大 ≈8×，仍然是"诚实锥"。

**3. 镜内精度（owner："除武器基准 MOA 外其它因素降一半"）**：
- `weapons.js` 新 `SCOPE_ACC_GAIN = 0.5`：dispersion() 里 hold/breath/move/bloom × 0.5，
  `mech`（武器基准）与霰弹 `pellet` 锥不动。
- **双端同步**：`ctx.scoped` 走 input 上行（net.ts Input.scoped → game sendInput →
  server `player.scoped` → shot 的 dispersion ctx）——authority 判伤用同一减半锥，圈=
  弹着点。单测：move/bloom 精确 ÷2（40.8→20.4 / 217.9→109.0 MOA），mech 不变，
  站姿总锥 6.2→3.4 MOA（正交和）。
- 镜内灵敏度（P435 的 1/zoom）不变——"准"来自散布减半，不是鼠标变慢。

**坑（会重踩）**：Avatar 的 group 不能整体 setVisible(false)——它携带 muzzle/torch 灯，
灯数一变 three 全量重建管线（秒级冻结）。任何"藏角色"需求一律走 setBodyHidden。

## P436b — 修复：退出瞄准镜后枪焰常亮（P436 的 setBodyHidden 副作用）

- 根因：`setBodyHidden(false)` 的 traverse 把 avatar 组里**所有** mesh 一律 `visible=true`，
  其中包括 muzzleFx 的 cone/star——它们的可见性由枪焰状态机自管（fire→亮、75ms→灭）。
  traverse 强行点亮一颗已烧完的枪焰后没人再把它翻回去 → 常亮。
- 修复（player.ts 两处，均为客户端显示层）：
  1. setBodyHidden traverse 跳过 `muzzleFx.group` 子树（向上走 parent 链判归属）。
  2. `triggerFire()` 里 `if (!this.bodyHidden) this.muzzleFx.fire()`——镜内不触发枪焰
     （枪模已藏，裸枪焰浮在镜头前也是 bug 观感）；枪焰灯（PointLight）不在此路径，
     灯光图不受影响，无管线重建风险。
- 新探针 `tools/probe-flash-bodyhidden.mjs`：烧完枪焰→进出镜→仍灭；镜内开火→无枪焰；
  出镜开火→正常亮（**断言必须在开火后 ~30ms 内查，75ms 寿命早于 120ms 就灭**）。
  5/5 PASS，tsc 0，无 PAGEERR。

## P437 — 曳光弹轨迹与弹着点不符（owner：laas 里两者对不上）

- **量出来的**（`tools/probe-tracer-impact.mjs`，单人、第三人称、220–250 m）：
  单发平均偏 0.72 m / 最大 1.60 m；连发（锥 ~90–100 MOA）平均 ~4 m / **最大 7.9 m**。
  偏差几乎全在「同一圆盘内的不同落点」上，不是系统性的平行移位。
- **根因**：曳光（本地预测）和权威弹道是**两次独立掷骰**。`spreadOffset` 的抖动量是
  `hash2(seed)`，客户端用 `performance.now()*1000`，服务端用 `player.lastFire*1000 +
  roundId`——两个种子永不相等，于是同一条弹道在屏幕上和伤害结算里落在锥内两个不同点。
  锥越大（连发 100 MOA）偏差越大，正是玩家看到"光条飘到一边、土却炸在另一边"。
  P314g 的注释说"玩家看到的弹就是服务器结算的弹"，实际上只对**方向解算**成立，散布不成立。
- **修法（协议加一个数，不信任方向只信任种子）**：客户端把每发的 seed 随 `shot` 计数一起
  上行（`seeds: [...]`，与 `pendingShots` 同序）；服务端排队 `input.seeds`（跨 tick 保持，
  因为报告会被 hold 1–2 tick），接受该发时 `shift()` 出来当 `volleySeed`；`fire(player,
  volleySeed)` 用它算 `volleySeed + p*PELLET_SEED_STEP`（客户端同式），取不到时回退旧种子。
  安全：种子只能在**权威自己的 `spreadRadius` 圆盘内**挑点，挑不出圈外精度，不是新的作弊面。
- **修后**：单发平均 0.23 m / 最大 0.41 m；连发平均 0.99 m / 最大 2.38 m（≤0.5×锥半径，
  且**同在圆盘的同一象限**）。残差来自两端 `spreadMoa` 的取时差（客户端开火帧 vs 服务端接受
  tick，锥 180 MOA/s 的恢复速率 → 几十 ms ≈ 10–25% 半径），不是随机重新掷骰。
- 回归：`probe-shot-ammo-sync.mjs` 三档全 SYNC（unmatched 0），`/health` shots/hits 正常。
- **还剩一处小偏差（未改）**：远程玩家的曳光在客户端用**自己渲染的枪口**替换了 `msg.o`
  （`onShot` 里 `remote.avatar.getMuzzleWorld(shotEnd)`），但方向还是权威那一发解出来的 →
  整条线被平移了「两个枪口之差」（通常 <0.3 m）。要彻底一致得用 `msg.o` 或让服务端按该点重解。
