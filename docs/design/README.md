# docs/design — 《亡者之夜：退潮》设计目录

本目录只保留**当前有效**的设计与施工文档。旧稿（v1–v4 与 900 m 口径旧图）已删除，需要追溯请查 git 历史。

## 读什么

| 顺序 | 文件 | 作用 | 状态 |
|---|---|---|---|
| 1 | `operation_ebbtide_20261206_v5.md` | **唯一需求源**：世界观、地形分区、三村、道路网、岩窟巢机制、14 个地表地点、九幕流程、技术方案、已定项 | 定稿 |
| 2 | `AGENT_BUILD_PLAN.md` | **施工手册**：数据契约、文件地图、M0–M7 阶段任务与验收 | 现行 |
| 3 | `ACCEPTANCE.md` | 整体测试与调优方案（验收口径据此执行） | 现行 |
| 4 | `canon_alignment_20261205.md` | 《亡者之夜》官方设定对照（含被 v4/v5 推翻的历史结论） | 历史资料 |

## 图

| 文件 | 内容 |
|---|---|
| `maps/island_topo_20261206.png` | 3.6 × 3.2 km 地形图（只标地理信息：等高线、海岸类型、水系、道路、聚落、岩窟、地名） |
| `maps/island_profile_20261206.png` | 三条地形剖面（A 南北 / B 东西 / C 南纬，纵向放大 4×） |

出图脚本：`tools/island_map.py`（Python 3.12 + numpy + matplotlib）。重出：

```
C:\Users\VOS_User\AppData\Local\Programs\Python\Python312\python.exe tools\island_map.py
```

只查高程/坡度、不出图（约 30 秒）：

```
set ISLAND_N=500 && ...python.exe tools\island_map.py --sample
```

> 脚本同时是**地形口径的参考实现**：`SITES` 的台地整平、`CAVES` 的位置、`ROADS` 的样条都在这里先算一遍，烘焙器（`tools/bake_island.mjs`）必须复现同一套结果。

## 一句话设定

TerraFront PMC 配属海军陆战队 E 连 3 排，登上拉阿斯岛撤侨；岛北是镜湖，湖水沿溢流溪穿过村西，从村坞汇入主河；白天修发电机、夜里守教堂，第 54 分钟开闸出海，船冲出海口即结束。**完全 PVE，友伤默认开；没有载具（船除外）、没有第二章、岛上没有任何人工地下设施。**

## 红线速查

- 不改默认 LAAS 世界与 `laas-heightmap.bin`；海岛走 `?world=island`。
- 尸潮锁 **700 可见 / 120 全 AI**。
- Boss 只有执灯者；无 41 号、无核弹、无普洛米休斯。
- 单局 40–60 分钟，标准 54；单局经验上限 3,000。
- 1080p 60 fps，死守段 ≥55 fps。
- **三个村只有一个"活村"**：松溪村 16 人护送；柳湾村空、石塘村 3 人不跟随。
- **四个岩窟是天然地貌，不是设施**：单腔、进深 ≤24 m、必须带天窗。
- **机场不能飞**、**码头没有第二条船**、**神殿不加第二结局**。
- 每局只点亮 **3 个可选项**（8 选 3），其余锁死。

## 常用命令

```
npm run dev                      # 5173，加 ?world=island
PORT=8791 node src/server/index.mjs
npm run typecheck && npm run build
npm run battery                  # 性能采样
```
