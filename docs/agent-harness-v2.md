# 0.4.1：将自由交还智能 —— Agent Harness V2

> 状态：**部分已实现**（2026-12-16）。基线 `0.4.0`。
> 已实现：Layer 1 感知层（除 `look_library`）、Layer 2 工程色板 / Design Token / 分镜与意图声明 / 字体三档清单 / Agent 特效描述（§6.5）与分组（§6.6）、Layer 5 的 Wish/Edit 两档模式与空状态开关（§9.1）；其余仍为设计稿。
> 约束真源：根 `AGENTS.md` §1.9 + `src/agent/AGENTS.md`；本文只写取舍与部件，不复制约束原文。
> 证据标注：标「已复核」的结论读过源码并能给出 `file:line`；标「未复核」的来自统计或估算，落地前要自己量一遍。

**这份文档回答一个问题**：为什么 Artmatic 的 Agent 只能当「施工队」，
以及把它变成「导演台」需要哪些部件、什么顺序、怎么验证。

---

## 0. 结论

Artmatic 的 Agent Harness 在**操作**这件事上已经是同类里最扎实的一档：
撤销事务、写栅栏、校验前置、写后回显、能力发现、三级技能披露、截图回执（`image: attached | withheld`）。
问题不在这里，而在它被优化成了**另一个目标函数**：安全、可审计、确定地操作工程。

导演需要的三样东西现在被系统性地拿走了：

1. **感知** —— 看不到材料，也看不到中间结果；
2. **资产** —— 色板、字体、范例、数值配方都只存在于散文里；
3. **批评** —— 回路里没有任何一个角色被允许判美丑。

所以 0.4.1 的方向是：**控制平面不动，在它上面补齐感知层、资产层、批评层，并给创作面加一条受限的代码路径。**

| 部件 | 处置 |
|---|---|
| 控制平面（撤销 / 写栅栏 / 校验 / 回显 / 能力发现 / 技能披露） | **保留，不重写** |
| 工具面 | 改造：核心集 + 按需挂载；意图分组；默认值 provenance |
| 提示词 | 改造：去锚定、删探针禁令、taste 提前、来源标记 |
| 感知层 | **新造（已实现，除 `look_library`）**：`variant_sheet`（兼静态 `def_gallery`）/ `param_sweep` / `layer_sheet` / `time_sheet`（既有 `render_sequence`）/ `font_sheet` / `palette_sheet` |
| 资产层 | **新造（部分已实现）**：已实现工程色板、Design Token、分镜与意图声明、字体三档清单、Agent 特效描述；待实现范例库、数值配方 |
| 批评层 | **新造**：美术指导 critic（三分类判据 + 意图声明） |
| 创作面 | 扩展：预设路径加 provenance；代码路径加沙盒片段；排版加意图级 API |
| 编排 | 改造：模式轴改为「自主度」，吞掉 plan / goal |
| 评测 | **新造**：Wish-Bench，作为所有改动的回归闸门 |

诊断结论：**B+** —— Harness 思路正确，创作面是 C 级（需要新造而不是修补），
但**不需要重写控制平面**（理由见 §4）。

---

## 1. 症状与归因

### 1.1 观察到的症状

- 放手让 Agent 设计画面时，结果保守、难看；细节被反复打磨，整体构图一塌糊涂；
- 同一模型在通用 coding agent 里从零搭出来的画面反而更好看；
- Agent 会写探针去「盲人摸象」Artmatic 的行为；
- 内置 Skill 全是流程与禁令，没有「要做什么」。

### 1.2 归因表

| # | 根因 | 证据 | 后果 |
|---|---|---|---|
| R1 | 模型看不见 def 长什么样 | 260 个 def（92 特效 / 47 生成器 / 122 转场）；生成器与转场在能力清单里只有 `{id, 名字}`（`capabilities.ts:154`、`:195`）；仓库里 264 张缩略图在 Agent 树里零引用；没有 gallery / 预览工具 | 只能按名字猜，默认值是唯一安全落点 |
| R2 | 看一个候选的代价太高 | 看一个生成器 = `add_clip` + `render_frame`（2–3 次调用 + 1 张图）；联系表只走**时间轴**（`render_sequence`），没有候选轴 | 探索不划算，模型放弃比较 |
| R3 | 默认值被落库，读回看不出是默认 | `add_clip` / `add_effect` 合并整套默认值（`control-plane.ts:1833`、`:3272`），`get_scene` 原样读回（`scene.ts:236`） | 「未动默认值」只是散文警告，模型没有仪器去查 |
| R4 | 调色板被锚到编辑器界面 | 系统提示要求「从 `describe().look` 取色」，而 `getLook()` 返回界面 CSS 变量（`app-boot.ts:441`） | 画面配色向软件界面收敛 |
| R5 | 批评回路里没有审美 | 审查任务书写死「A different taste is not a defect」（`review.ts:89`）；能跑的检查全是可测量的（`frame_signature` / `typo_measure` / 覆盖率） | 「没坏」= 满分，局部打磨是唯一有反馈的方向 |
| R6 | 探索被明令禁止 | 系统提示禁止 probe clip / probe curve | 模型要么不探索，要么违规探索 |
| R7 | 工具面过宽且扁平 | 127 个工具、79 个写工具（已复核）；描述字符串合计约 7.4 万字符（已复核，量法见 §2.1） | 每次请求的固定税 + 选择歧义 |
| R8 | 排版对 Agent 是 schema 地狱，且有真 bug | 见 §2.3 | 第二个元素开始就失控（层级、边距、换行、字体） |
| R9 | Skill 是「流程完备、审美空白」 | 见 §2.4 | 只有禁令，没有目标 |
| R10 | 子代理的结果通道是纯文本 | `SUMMARY_MAX_CHARS = 1200`；子代理看过的画面不回传父代理 | 子代理的眼睛对父代理无效 |

### 1.3 为什么不是模型能力问题

同一个模型在 coding agent 里更好看，是**产物形态**的差异：
coding agent 的产物是一段代码 + 紧反馈，模型用训练分布里的先验「想象」画面，并能一帧一帧改；
Artmatic 的产物是一张由 260 个它没见过的预设组成的图谱，名字是唯一线索。

结论：**差距是结构性的**。把同一模型放到任何预设库上都会这样。

---

## 2. 现状盘点（带量法）

### 2.1 工具面

| 项 | 数值 | 量法 |
|---|---|---|
| 工具数 | 127（core 72 / typo 30 / plugin 12 / media 7 / three 3 / layout3d 3） | `tools.ts` 里 `name: '...'` 计数（已复核） |
| 写工具 | 79 | `writes: true` 计数（已复核） |
| 描述字符串总量 | ≈ 7.4 万字符（≈ 2 万 token） | `tools.ts` 里长度 ≥4 的单引号字面量求和（已复核；**未实测请求体**） |
| 应用内过滤维度 | 3（search / fetch / subagents） | `session.ts`（已复核） |
| MCP 侧 | 有 toolsets 分组 | `mcp/toolsets.mjs` |

### 2.2 def 与素材

| 项 | 数值 | 量法 |
|---|---|---|
| 注册特效 / 暴露 | 92 / 91（1 个归档） | `src/effects/defs/*.ts` 文件数（已复核）；暴露数未复核 |
| 注册生成器 / 暴露 | 50 / 47（3 个归档） | 缩略图 50 张（已复核）；暴露数未复核 |
| 转场 | 122 | 缩略图 122 张（已复核） |
| 现成但未接入的描述 | 生成器 50 条 + 转场 122 条 | `ALGO_CATALOG.descKey` / `catalog-info.ts` 的 `descKey`（存在已复核；未接入已复核） |
| 预渲染缩略图 | 264 张 WebP（640×360） | `src/assets/*-thumbnails/`（已复核） |

### 2.3 排版（已复核的硬伤）

- `autoHeight` 存在于文档模型与 Agent 层，**渲染侧零引用**（`css.ts` 文本层是 `height:100%; overflow:hidden`）。
  默认元素 16% 高 + 9% 字高，两行标题上下被裁 —— 而 `typo_measure` 会报 overflow，模型越修越乱。
- 能力清单的 `themes` 只给 `{id, name, builtin}` + 槽位名，**不给色值**（`capabilities.ts:720`）→ 对比度盲选。
- `defaultFontFamily` 只有一个值，内置四款字体全是拉丁；`fontFamily` 接受任意字符串 → 中文标题静默回退。
- 两套阴影单位：元素阴影是 px，文字阴影是**字号倍数**（`css.ts:442`），能力清单只写了前者。
- `typo_layout` 对齐到画布 = 贴边（`geometry.ts:311`）；唯一带 margin 的 op 是 `grid`，它会重排所有元素；
  `defaultMargin()` 已存在但未暴露（`agent-ops.ts:2224`）。
- 所有 `kind:'json'` 参数被降级成「任意 JSON」（`tools.ts:2156`），排版文档的形状只活在英文散文里。
- 写一个带样式标题之前的文档地板：约 18–22k token（估算，未复核）。

> 已修复（2026-12-15）：`autoHeight` 渲染侧生效（文本层 / 动画层 / 脚本层走正常流，
> `typo_measure` 对 autoHeight 的 `overflowY` 记 0、相交 / 出画按内容高度算）；
> 能力清单补字体清单与主题色值（§6.4 / §6.1）；元素阴影 px 与文字阴影字号倍数分别写清；
> `typo_layout` 的 `align` 支持 `margin` 并在能力清单暴露 `defaultMargin` 公式；
> `ToolParam.schema` 给 `kind:'json'` 补真实 JSON Schema（排版文档 / 元素 / Paint / Stroke）；
> `typo_replace_doc` 的图形默认值改成与 `typo_add_element` 一致（没给 fill = none、stroke = null）。

### 2.4 Skill（统计，未逐条复核）

- 操作句 : 建议句 ≈ 1 : 1.15；决定画面的两个 taste 参考里**数值个数为 0**；
- taste 参考在「选完主视觉之后」才被点名阅读（`create-mv/SKILL.md:128`）；
- `create-mv` 里 19 行禁令对 4 组色板；克制类词汇约为强度类词汇的 3 倍；
- 规则违反：`frame-diagnosis` 缺 `## Traps`；三份技能的首段不是「怎么做」；
  `parse.ts` 的描述上限 1024 与 `skills/AGENTS.md` 的 480 不一致。

---

## 3. 设计原则

1. **一切视觉信息以「一张图、多个格子」交付。** 单次调用 ≤1.5k token、覆盖 8–24 个候选。
2. **审美落在资产与对象上，不落在散文上。** 色板、Token、范例帧、数值配方模型能直接用；「要有呼吸感」不能。
3. **不能看的就给便宜手段看。** 不许看又不给手段，模型就会去写探针 —— 这是所有新工具的正当性来源。
4. **阈值只能开问题，不能结案。** 软信号永远配一个「这是有意还是意外」的追问。
5. **自主度是模式轴，规模不是。**
6. **偏差必须声明。** 破格、计划外写入、探针残留，统一走「声明」而不是「禁止」。
7. **硬约束一步不让。** 唯一时钟 `t`、带种子随机、Agent 可达、一轮一笔撤销 —— 新部件全部建在它们之上。

---

## 4. Layer 0：控制平面（保留）

**不重写的理由**：撤销 / 事务、写栅栏、校验前置与回显、能力发现、截图回执、
子代理 scope 冲突即拒 —— 这些是「让模型在真实工程里动手还能被信任」的全部依据。
重写它们换来的只是「更自由」，代价是用户不敢让 Agent 碰自己的工程。

新部件必须遵守的既有纪律（不因「创作需要」而豁免）：

- 一切写操作走 `store.commit` / `ProjectStore` 既有方法，不裸改 `project`；
- 校验全部前置，参数不合法时在改动之前抛 `ControlFailure`；
- 写操作回显改后的值；
- 感知类工具**不改工程**（沿用 `only` 的隔离渲染路径：浅拷贝一份工程给渲染器，不 bump version）；
- 新增写工具必须登记 `WRITE_TARGETS`（子代理写栅栏）与两处工具表。

---

## 5. Layer 1：感知层

设计约束：每个工具都是**一次调用、一张图、多格**；格子带标注（id / 参数 / 时间戳）。

| 工具 | 回答什么问题 | 输入 | 输出 | 成本 | 复用 | 状态 |
|---|---|---|---|---|---|---|
| `def_gallery` | 这一组 def 大概长什么样 | `kind` + `group` 或 `ids`（≤24） | 一张联系表 | ≈1.5k token，零 GPU（拼预渲染 WebP） | `sheetLayout()`、`src/assets/*-thumbnails/` | **已实现**（并入 `variant_sheet` 静态模式） |
| `variant_sheet` | 这些候选**加在当前帧上**会怎样 | `clipId` / `t` + `variants[]`（参数组或 defId） | 一张联系表，工程不动 | ≈1.5k token / 8–24 格 | 隔离渲染路径 + `sheetLayout()` | **已实现** |
| `param_sweep` | 这个参数扫一圈是什么效果 | `clipId` + `key` + `values[]`（或 min/max/steps） | 一张联系表 | 同上 | 同上 | **已实现** |
| `layer_sheet` | 每一层各自长什么样 | `t` + `trackIds[]`（可选 `clipIds[]`） | 逐层纵向拼接 + 特效开关对照 | 同上 | `only` 隔离（需补 `clipId`） | **已实现** |
| `time_sheet` | 这段随时间怎么动 | `from` / `to` / `step` | 一张联系表 | 已有 | `render_sequence` | **已实现**（既有 `render_sequence`） |
| `font_sheet` | 这些字体长什么样 | `families[]` 或 `role` + 样张文本 | 一张联系表 | ≈1.5k token | 排版后端 | **已实现**（见 §6.4） |
| `palette_sheet` | 这套配色在明暗底上什么效果 | `paletteId` 或角色色值 | 色块 + 对比度表 | ≈0.5k token | 新造 | **已实现**（见 §6.1） |
| `look_library` | 「好看」长什么样 | `tag` / `mood` / 自由词 | 范例帧 + 3–5 行说明 | 每条 1 张图 | 新造（人工内容） | 待实现（人工内容） |

实现要点：

- `only` 补 `clipId`（现在只有 `trackId` / `elementId`，`types.ts:1376`）；**已实现**：`RenderOnly` 已支持 `clipId`（只保留指定画面片段，同轨其它片段临时隐藏，绑定特效跟随）。
- 时间类 def（抖动、拖影、回声）用**四帧条**缩略图，与 UI 的 Hover 实时预览共用一个渲染器；
- `def_gallery` 用人工挑过参数的那套图（`src/assets/AGENTS.md` 说的「逐张手挑」），不用 lab 的自动底图；
- 所有新工具进对应 toolset，**不进默认核心集**（见 §9.2）。

> 已实现（2026-12-15）：感知拼图统一进 `look` 工具集（默认不公布，`use_toolset` 按需挂载）。
> `def_gallery` 不单独出工具，而是 `variant_sheet` **不传 `target`** 的静态模式：拼预渲染缩略图、
> 零 GPU、无工程也能用（生成器只支持该模式）；候选按 `get_capabilities().intents`
> （effects / transitions / generators 三轴的意图组 id、描述与计数）或显式 `ids` 选取，分页返回
> `page` / `pageCount` / `total` 与按图序排列的 `cells`（id / name / desc）。
> `variant_sheet` 传 `target` 时在工程浅拷贝上现场应用同一 t：`scope: frame | clip | track | cut`
> （转场为 `cut`：替换 `clipId`/`side` 处转场，每候选 3 格显示 25% / 50% / 75%）；每页最多 12 个
> 候选（现场转场 4 个），跨帧历史特效（`effects/history.ts::shaderNeedsHistory`：`feedback` / stateful）
> 自动预热后再取帧。
> `param_sweep` 作用于 effect 实例（`instanceId` / `defId` 定位）或算法生成器源，`values` 或
> `from`/`to`/`steps`（2–12 格，值夹到参数区间）；被曲线 / 关键帧驱动的参数**直接拒绝**
> （改字面值不会出现在画面上 = 假对比），历史特效逐值预热。
> `layer_sheet` 对 `t` 时刻实际参与合成的每个视觉轨（或指定 `trackIds` / `clipIds`）逐层隔离出格，
> 带特效链的轨再出一格「隐藏特效」对照（`effects: compare | only`）。
> 全部感知工具只读：不 commit、不抬版本、不改 `store.project`；批量取帧在 `serialView` 锁内串行、
> 整批只钉一次尺寸。未实现：`look_library`（依赖范例帧内容产出）。

被否决：把 264 张缩略图全量喂给 Agent —— 上下文预算撑不住，
而且它回答的是「在通用底图上长什么样」，不是「加在我这一帧上会怎样」（见 §13）。

---

## 6. Layer 2：资产层

原则：**能变成对象的，就不要留在散文里。**

### 6.1 工程色板（一等对象）

- 结构：若干**角色**（bg / ink / text / accent / muted）+ 实际色值 + 来源（内置方案 id 或自定义）。
- 引用：生成器 / 特效 / 排版都能写 `@role`，而不是各自写死 hex —— 「镜头 2 和镜头 9 像同一部片子」
  从散文纪律变成机械保证。
- 内置配色方案库带 Agent 描述；`palette_sheet` 出色块与对比度。
- **流程强制先行**：许愿模式第一步是「选配色方案 → 写分镜」，不是先挑生成器。
  配色是成本最低的审美杠杆，且不需要任何视觉能力就能用对。

> 已实现（2026-12-15）：色值口径与引用解析在 `core/palette.ts`（五个语义角色 bg / ink / text /
> accent / muted 分别映射到槽位 lt1 / dk1 / dk2 / accent1 / lt2），内置方案的 Agent 描述在
> `typography/palette-catalog.ts`。工程色板 = 项目基线（`Project.typographyTheme`）+ 片段私有
> 色板（文本片段 `doc.theme`，其它视觉片段 `clip.palette`）；非排版颜色引用（`@bg` / `@accent` /
> `@accent.d25` 等）在 `engine/stack.ts` 按「片段私有 → 工程」解析，`validateProject` 不再把引用钉成 hex。
> 工具：`set_palette`（`scope: project | clip`，写工程基线不动已有私有方案；传 `clipId` 写片段私有；
> `paletteId` 为空串 / null 清除回归继承）、`save_palette`（自定义方案，`colors` 支持槽位或角色名
> 局部补丁，可 `apply: project | clip | none`；被多片段共用时写时复制 fork，不会一处改全片变色）、
> `palette_sheet`（见 §5：`paletteIds` 每页 6 个 / 省略看当前 / `roles` 临时覆盖预览不落库）。
> 读回：`get_capabilities().palette`（roles / roleSlots / current / themes 含角色色值 + description）、
> `get_typography_capabilities({sections:["themes"]}).themes`（完整槽位色值）、`get_scene().palette` / `describe().palette`
> / `get_scene().clips[].palette`。每轮经 `llm/session.ts::projectAssetsText` 贴在 user 消息尾部注入
> （带 rev tag 去重，色板改动后下一轮自动重注入，不进系统提示）。提示词改为以工程色板为基线，
> 先用 `set_palette` 选定再铺开。未实现：把「先选色板 → 写分镜」做成硬流程（目前是提示词引导）。

### 6.2 Design Token

字号阶梯、边距、缓动、强调时长、密度 —— 与色板同级的工程对象，
随 note / plan 一起在轮首注入（保持前缀缓存纪律：注入走 user 消息尾部，不改系统提示）。

> 已实现（2026-12-15）：模型、默认值、清洗与校验在 `core/design-tokens.ts` ——
> `typeScale { display 64, title 44, body 24, caption 16 }`、`spacing { margin 64, gap 16 }`（px，
> 以 1080 高参考画布为口径）、`motion { easing, accentDuration 0.02–5s }`、
> `density compact | normal | airy`。工具 `set_design_tokens({ patch })` 局部合并、校验前置、
> 一笔撤销、回显完整 Token；读回 `get_scene().designTokens` / `describe().designTokens`；
> 每轮与工程色板一起经 `llm/session.ts::projectAssetsText` 以带 rev tag 的 user 消息尾部注入，
> 按 tag 去重（Token 变了下一轮自动重注入）。Token 是共享规格，不自动改写已有元素。

### 6.3 分镜与意图声明

`plan.md` 升级出结构化的镜头段，每镜至少含：时间段 / hero / support / motion / 文字 / handoff，
以及**意图声明**字段（见 §8.3）。保持 markdown 为真源（模型友好），
由解析函数派生视图（`memo.ts::planChecklist` 已有先例）。

> 已实现（2026-12-15）：`plan.md` 的 `## Shots` 约定每镜一个
> `### <start>–<end>s · <title>` 标题（秒、结束开区间），其下 `- hero:` / `- support:` /
> `- motion:` / `- text:` / `- handoff:` / `- intent:` 六行（字段支持中英文别名，`intent` 承载
> §8.3 的意图声明）。纯函数解析与单镜回写在 `llm/memo.ts::planShots` / `activePlanShot` /
> `updatePlanShot`；**markdown 仍是唯一真源**（不另存副本，不进 `project.json` / 撤销 / `.artmatic` 包），
> 预览上的当前镜头卡（`ui/agent/PlanShotOverlay.svelte`）与计划弹窗都只读该解析、编辑经
> `updatePlanShot` → `writeAgentMemo` 写回；`plan` 字符上限由 8k 提到 16k。
> 未实现：critic 对意图声明的消费（见 §8）。

### 6.4 字体三档清单

| 档 | 内容 | 描述来源 |
|---|---|---|
| A 内置 | Inter / JetBrains Mono / Lora / Outfit | 手写 |
| B 平台默认（OS 门控） | Windows：等线 / 微软雅黑 / 宋体 / 黑体 / 楷体 / 仿宋 / Consolas / Segoe UI…；macOS：PingFang SC / Hiragino Sans GB / Songti SC / Kaiti SC / SF Mono / Menlo… | 手写，带性格与适用场景 |
| C 长尾（用户自装） | Local Font Access 枚举 | 自动：族名 / 字重 / CJK 覆盖 / 类别猜测；靠 `font_sheet` 看 |

配套：

- **按角色推荐**：`display` / `text` / `mono` / `cjkDisplay` / `cjkText` 各推 2–3 个候选；
- **声明了但没装要报出来**，绝不静默回退；
- **可移植性写进描述**：系统字体只在本机成立；工程要外发时优先内置字体，或在 note 里声明依赖；
- `typo_measure` 在族名不存在时返回 `fontResolved: false`（现在它会自信地量错）。

> 已实现（2026-12-15）：`typography/system-fonts.ts`（两张目录 + 性格描述 + 别名 + 角色推荐）、
> `typography/font-inventory.ts`（三档清单，tier C 由 Local Font Access 枚举结果对预装目录做
> 族名集合差得出，经 `ControlContext.getLocalFonts` 注入）、`get_typography_capabilities({sections:["fonts"]}).fonts`、
> `font_sheet`（`system` / `builtin` / `all` / `user`，显式 `families` 未安装进 `missing` 并标
> `resolved:false`）、`typo_measure` 的 `fontResolved` / `summary.unresolvedFonts`。
> 预装目录来源：Microsoft Learn「Windows 11 font list」+ 中文按需功能包、Apple Support
> 「Fonts included with macOS Sequoia」。tier C 是启发式（其他软件附带的字体也会落入、
> 同名替换无法识别），已在 `local.note` 中声明。

### 6.5 Agent 描述（两套）


- UI 用短 gloss；Agent 用详细版，**必须包含输入条件**：
  「需要画面里有可追踪的运动物体」「需要暗背景」「对静态画面几乎无影响」「需要 alpha」。
  这四条恰好是缩略图永远无法表达的信息。
- 写在 catalog 里（与 def 同处），守卫要求每个 def 都有 —— 与缩略图守卫同形。
- 生成器 / 转场的现成 `descKey` 优先接进能力清单（约 20 行）。

> 已实现（2026-12-15）：两套描述彻底分开。界面选择器继续用 `EFFECT_CATALOG[].descKey`
> → `fx.desc.*` 短 gloss（保持原样）；Agent 读 `EFFECT_CATALOG[].agentDescKey` →
> `fx.agentDesc.*`（`src/i18n/locales/zh-CN/effects.ts`，92 个内置特效逐条重写）。
> 每条除输入条件外，还写清**参数离开默认值后的质变**：三段色阶三色可任意设置、
> 鱼眼 `reverse` 切到向内凹的逆向映射、很多参数的 0 并非恒等或单点采样等。
> `get_capabilities({detail:'params'})` 与 `variant_sheet` 的 effect 候选格返回详细版；
> 守卫在 `tests/unit/effect-catalog.test.ts`（每条都有、非空、不与短 gloss 相同、
> 不重复、≥40 字）。生成器（`ALGO_CATALOG`）与转场（`TRANSITION_CATALOG`）的现成
> `descKey` 也已接进能力清单。

### 6.6 分组

特效 / 生成器 / 转场都分组，方向更细。**分组是检索索引**：模型不该浏览全库，
它该按意图查组、再拉那一组的拼图。

> 已实现（2026-12-15）：特效按画面意图（`effects/taxonomy.ts`，14 组）、转场按转场意图
> （10 组）、生成器按浏览分组（`algos/catalog.ts`）；`get_capabilities().intents` 给出
> 组 id / 名称 / 说明 / 计数，`variant_sheet` 按组取拼图。

### 6.7 Look library 与数值配方

- **Look library**：30–50 条范例帧（用 Artmatic 自己渲，保证可实现），每条 = 一张图 + 3–5 行
  （这是什么 / 为什么成立 / 可以偷什么 / 什么会毁掉它）。制作者要的是范例，不是判据。
- **数值配方**：6–10 个完整构建（生成器 + 6–8 个参数 + 2 个特效及取值 + 色板 hex + 一条曲线）。
  它不是「抄参数表」（`skills/AGENTS.md` 禁止的那类），不会因为加字段而漂移。

---

## 7. Layer 3：创作面

### 7.1 预设路径

- **provenance**：读回时标出「等于默认值的键」（`overriddenKeys` / `effective`），
  让「未动默认值」从散文警告变成可查事实；
- `randomize_params` 扩展：支持 effect 链（现在只作用于 source，`control-plane.ts:2757`）、
  带 `seed`、支持 `count`（一次返回 K 组候选而不是 1 组），并改写成「探索工具」的描述；
- `add_clip` 允许省略 `trackId` 时自动建轨（现在是必填，每加一层多一次往返）。

### 7.2 代码路径：沙盒片段（scratchpad）

这是「终端」的正确形态：**受限作用域的代码面，而不是 OS 终端。**

- 契约：沿用 three 片段的 `create(THREE, ctx)` 形态，遵守硬约束 ——
  唯一时钟 `t`、带种子随机（`withSeededRandom` / `u_seed`）、3D 必须暴露 `intRes` 且默认最低档；
- 隔离：**不进工程**、不 bump version、不进撤销栈、无审批；可渲、可读自己的报错、可反复改；
- 提升：满意后一键提升为真实 three 片段或插件（走正常校验与撤销路径）；
- 审批：`plugin_try` 的确认挪到 `plugin_install`（沙盒里跑不再需要人点头；
  install 仍然要人确认，因为那是要长期留在用户工程里的代码）。

### 7.3 排版

- 修 bug 清单（按影响排序）：`autoHeight` 生效或删除；能力清单补字体清单与主题色值；
  统一阴影单位说明；`typo_layout` 支持 margin 对齐并暴露 `defaultMargin()`；
  `typo_add_element` 与 `typo_replace_doc` 的图形默认填充不一致；
- 意图级 API：`typo_compose({ blocks: [{ role, text }], grid, palette })` ——
  模型给角色，引擎给字号比例、边距与坐标；
- 或者给嵌套 payload 真 JSON Schema（现在是 `type: ['object','array','string','number','boolean','null']`）。

---

## 8. Layer 4：批评

### 8.1 三分类

| 类别 | 例子 | 性质 |
|---|---|---|
| **硬不变量** | 空帧、文字被裁、出画、导出报错、闪烁安全 | 机械事实，**是闸门** |
| **软信号** | 主体占比、对比、色彩数量、留白比例 | **只能开启问题，不能关闭问题** |
| **审美** | 好不好看、成不成立 | 永不数值化；靠范例比较 + 意图 |

配套推论：`frame_signature` / `typo_measure` 难用，是因为被要求去干审美的活。
它们的正确岗位是**硬不变量**（「有没有变」「是不是空帧」「是不是过曝」「字有没有被裁」）。
把岗位说明书改对，工具立刻好用。

### 8.2 美术指导 critic

- 输入：用户原始愿望 + 计划里的意图声明 + 它自己渲的帧；
- 输出：**具体缺陷指令 + 证据帧**，不返回分数、不返回指标值；
- 一次审一个镜头（lens 轮换：构图 → 色彩 → 节奏 → 可读性），避免一套廉价手法同时满足所有维度；
- 与现有完成度审查（`review.ts`）**分开**：那个继续判「做完没有」，这个判「成立不成立」。

### 8.3 意图声明：破格的合法出口

制作者在分镜 / note 里声明「这一镜故意单色」「这一镜主体极小」。
critic 的任务变成「画面是否兑现了声明」—— 兑现了就不是缺陷，没兑现才是。
这把「钻判据的空子」变成「作者身份的声明」，也是唯一能区分
「算法攻防」与「合法破格」的机制。

### 8.4 谄媚防护

- 不给分数（分数招来优化，指令招来行动）；
- 换上下文（与制作者不同的会话）；
- 必须拿到原始 brief（否则它会审自己想象的任务）；
- 每轮缺陷条数上限。

保留意见：已发表的多智能体 MV 系统承认 VLM 评委仍落后于人类专家。
所以 critic 应当**产出证据与具体缺陷**，最终裁决权留给人。

---

## 9. Layer 5：编排

### 9.1 模式 = 自主度

Wish / Edit 区分的是**谁拥有美术方向的决定权**，不是改动规模。
「我写好详细计划你去执行」是大规模 Edit；「我做了一半你补完」是小规模 Wish。

**删掉**：按模式分步数 / 工具集 / 预算（规模与自主度正交，长程任务也不该被步数卡住）。

**保留（性质是保护用户信任，不是限制模型能力）**：

| 项 | Wish | Edit |
|---|---|---|
| 提示词 | 先色板 → 再分镜 → 先做一个代表性镜头 → 验证 → 铺开 → 整体自检 | 先读 → 最小改动 → 回显 → 只验证被改的那一处 |
| 收尾契约 | 「完成」= 交出整片联系表 + 通过一次 critic | 「完成」= 请求的改动已落地并验证，且没碰别的 |
| 快照 | 轮前自动快照，可一键回到「许愿之前」 | 一轮一笔撤销（现状） |
| 偏差 | 自由 | 计划外写入必须带 `reason`，UI 显示 chip |
| 回复风格 | 做了什么；对已有工程做许愿式编辑 / 新增画面时说明假设了什么 | 改了什么、diff 在哪 |
| `ask_user` | 带着假设继续，事后说明；用户只有模糊想法时，写计划阶段先对齐需求 | 偏离计划即歧义，先问 |

一个附带简化：这一根轴**吞掉现有的 plan 模式与 goal 模式** ——
「写详细计划」是 Edit 的一种形态，「别停一直做」是 Wish 的强化。
UI 上一个两档开关 + 现有斜杠命令作快捷方式，比三个重叠概念清楚。

> 已实现（2026-12-16）：`/plan` 与 `/goal` 命令已移除；空状态 Agent 抽屉中心是 Wish / Edit 两档开关
> （Lucide `sparkles` / `pen-line`，激活项展开成胶囊、未激活项收成圆钮的平滑切换），
> 子代理入口是输入框上方的悬浮胶囊与列表浮窗；点列表项后整个抽屉切到子代理界面（最开头
> 是主代理任务 + 完整思考过程 / 工具调用 / 结论，输入框替换为底部「返回主代理」）。不再有
> 「对话 / 子代理」页签；两档**共享完整工具集**，
> 能对工程做的操作完全一样，差别只在提示词（`agent/mode.ts`）：模式指令贴在本轮 user 消息尾部，
> 同一模式不重复注入，切换时追加一条新指令 —— 系统提示仍保持整会话常量，不破坏前缀缓存。
> Wish 的「假设了什么」只用于**对已有工程做许愿式编辑 / 新增画面**；从零构建时没有既有画面要守，
> 不需要列假设，除非用户中途给出了自己的意见。Wish 内部还要区分两种输入：用户只有一个模糊想法、
> 想让 Agent 扩充成完整作品时，在写计划（`plan_write`）阶段用 `ask_user` 对齐无法推断的需求；
> 用户完全放手时由 Agent 决定一切，不拿审美问题打断流程。

**显式切换，不自动判定**：分不清文本来源的模型，判断「这次是许愿还是改细节」同样不可靠。

### 9.2 工具集：核心 + 按需

- 公布一个核心集，其余**按名可达**（执行期白名单仍是全集，`session.ts` 已有 `toolNames`）；
- 切工具集是一次**显式的缓存断裂**，模型自己知道；
- 整轮内工具集必须稳定（前缀缓存按字节比）；
- 分组按**意图**：`look` / `build` / `type` / `code` / `music` / `project` / `meta`。
  意图分组还有个副作用收益：模型在「我要看」和「我要改」之间切换时，
  schema 里的工具跟着变，这本身就是在提示它「现在是在观察还是在动手」。

### 9.3 子代理

- 保留 claim（spawn 时声明 scope、冲突即拒、不排队），补一个**预检**：
  这 N 个 scope 互不相交 + 每个子代理禁止碰什么；
- 派活必须带 **shot brief**：时间段 / hero / support / motion / 文字 / handoff + 工程色板与 Token；
- 子代理**回传联系表**，不只是 1200 字符文本；
- **收口在父代理**：全部完成后渲一张全片联系表，交 critic 审**整体**（节奏、色板一致性、镜头衔接），而不是审每个镜头；
- 结构类写（轨道、段落、工程设置）继续只留给父代理。

真正会让并行子代理产出四不像的不是锁，是**共享的审美语境**：
子代理看不到父代理脑子里的分镜、色板与 Token，结果通道又只有文字。

> 已实现（2026-12-16）：并发上限提到 8 并在 `spawn_agent` 描述与系统提示里告知主代理；
> `SUMMARY_MAX_CHARS` 20K；子代理工具产出的图片登记成持久化地址
> `artmatic-image://<id>`（`<工程>/agent/images/<id>.png` 落盘 + 内存副本），
> 结果契约可带 `images` / 内联 markdown 引用，父会话收到地址文本 + 图片本体。
> 11.1 的流式性能项已处理：rAF 攒批增量、流式期间纯文本 / 完成再 Markdown、
> rAF 滚动跟随保持贴底、`AgentImage` 的 Blob objectURL 惰性图片、`content-visibility`。
> 未做：critic / shot brief / scope 预检扩展（critic 未实现，按用户要求暂不动）。

### 9.4 提示词修订清单

1. 删掉「Colour: start from `describe().look`」，改为「先定色板角色，再写进 note」；
2. 删掉探针禁令，改为「探索用沙盒和对照图；如果确实往工程里写了探针，结束前删掉并说明」；
3. 工具结果加 provenance 前缀（`user` / `tool:<name>` / `subagent` / `system`），用户原话用引用块包起来；
4. taste 参考从「选完主视觉之后」提到「选主视觉之前」；
5. 「六大 tells」禁令换成 3 个带数值的正面范例；
6. 每条禁令配一个范例 + 一个可检查项（「别用未动的默认值」→ 读回标默认键；
   「别做幻灯片排版」→ 一张好版式的参考帧）；
7. 轮末自检：本轮新建、时长 ≤2 帧或未被引用的片段，列出来自证或删除。

---

## 10. Layer 6：评测（Wish-Bench）

**这是 0.4.1 的第一件事**，因为没有它，后面每一层改动都是凭感觉。

- 提示集：10–20 个「许愿式」请求（MV / PV / 文字 PV / 卡点 / 海报），覆盖有无音乐、有无歌词、中英文字幕；
- 两个配置：Artmatic Agent vs 同一模型在通用 coding agent 里从零做；
- 盲评：人工评分 + 视觉模型按 rubric 分维度评分（不给总分）；
- 维度：首 payoff 帧质量、色板一致性、构图、节奏 / 卡点、可读性、是否跑题；
- 成本指标：token、步数、图片数、墙钟；
- 回归闸门：**每次改动都跑；分数没动就别继续往那个方向加东西**。

量法要求（`docs/README.md` 的纪律）：数字要带机器、脚本、轮次与取值方式。

---

## 11. Agent UI

### 11.1 性能：三个已定位的热点

| 热点 | 位置 | 问题 |
|---|---|---|
| 流式期间每 token 重解析整篇 Markdown | `markdown.ts::renderMarkdown` 的缓存以**整段文本**为键 | 流式回答每来一个 token 就是一次 miss，对已累积的全部正文重新 `marked.parse`（O(n²)）；同步主线程工作与预览 rAF 直接抢 —— 这是「狂吐 token 时 FPS 暴跌」的主因 |
| 自动跟随每 token 强制布局 | `AgentDrawer.svelte:469` `el.scrollTop = el.scrollHeight` | 先读 `scrollHeight`（强制同步布局）再写，每个 delta 一遍 |
| 截图以 base64 data URL 内联 | `AgentDrawer.svelte:709` / `:745` | 单张 1–3 MB 常驻 DOM，无 `loading` / `decoding` 提示，显示框远小于解码尺寸 |

修法（按性价比）：

1. delta 用 rAF 攒批：先累加到普通字符串，一帧一次提交进响应式状态；
2. 流式期间用纯文本（`white-space: pre-wrap`），**完成时渲染一次 Markdown**；
3. 滚动跟随后移到同一个 rAF 里，且只在 sticky 时做；
4. 图片转 Blob + objectURL，`loading="lazy" decoding="async"`，显示尺寸 CSS 封顶，淘汰时 `revokeObjectURL`；
5. 消息块加 `content-visibility: auto` + `contain-intrinsic-size`（CSS 级虚拟化，先别上真虚拟列表）；
6. `AgentDrawer.svelte`（1985 行）拆成 MessageList / Composer / ToolCard / SubagentPanel / StatusStrip；
7. dev-only performance mark 包住 flush 与 markdown 渲染，跑一次长回答确认谁占大头；
   再补一条 E2E：流式期间主循环帧间隔不得低于阈值。

### 11.2 布局：抽屉降级成「对话 + 状态」

**留在抽屉**：消息流、输入区、模式开关（Wish / Edit）、停止、上下文 / 花费条、计划进度一行。

**搬出去**（沿用 `PlanModal` 的根级弹窗做法）：计划与分镜、色板、审查结论与证据帧、快照 / 历史、设置。

**新增**：

1. **「Agent 的眼睛」条** —— 它最近渲染的 N 帧缩略图，点开跳到那一时刻。
   这是信任建立价值最高的元素：用户能看见它看见了什么，并在跑偏早期介入；同时让 critic 的证据帧可读。
2. **偏差 chip** —— 声明的破格与计划外改动。
3. **许愿前快照**入口。

工具卡**默认折叠**成一行摘要（做了什么 / 改了几处 / 耗时），点开看参数 —— 同时解决视觉噪声与 DOM 量。

遵守 `src/ui/AGENTS.md` 的实时性纪律（模板里读嵌套对象必须换引用、读类实例字段要 `void` 可追踪信号、
effect 内不许自读写同一份 `$state`）。

---

## 12. 排期（4 周）

| 周 | 交付 | 验证方式 | 主要风险 |
|---|---|---|---|
| 1 | Wish-Bench 骨架；170 条描述接入能力清单；`def_gallery`（按组）；`only` 补 `clipId`；读回标默认键；工具分组；提示词去锚定 + 删探针禁令 + provenance 标记 | Wish-Bench 跑通并出基线分 | 评测本身不可靠（评分维度没定好） |
| 2 | `layer_sheet` / `variant_sheet` / `param_sweep`；工程色板 + 配色方案 + `palette_sheet`；排版硬伤修复；字体三档清单 | 分数对比第 1 周；排版用例（两行标题不再被裁） | 图片成本估算偏乐观 |
| 3 | Look library（30–50 条）；rubric；美术指导 critic；Skill 三类拆分（流程 / 范例 / 判据） | 分数对比第 2 周；critic 单独评估（是否谄媚） | critic 让结果变差 |
| 4 | 沙盒片段；Wish / Edit 模式；子代理 shot brief + 回图 + 整体收口；排版意图级 API | 分数对比第 3 周；长程许愿任务端到端 | 沙盒的确定性 / 性能 |

每一周结束跑一次 Wish-Bench 并记录分数。**分数没动的方向就停。**

人工内容（Agent 描述、字体性格、范例帧、配色方案、缩略图重做）是**内容工程**，
工期按月算，且与代码并行 —— 它不是第 3 周才开始，而是从第 1 周就并行铺开。

---

## 13. 被否决的方案（留档）

| 方案 | 否决依据 |
|---|---|
| 给 Agent 开放 OS 终端 | 内核是标准 Web 应用（硬约束 1.5）；安全面过大。正确形态是**受限沙盒代码面**（§7.2） |
| 把 264 张缩略图全量喂给 Agent | 上下文预算；而且它回答的是「在通用底图上长什么样」，不是「加在我这一帧上会怎样」 |
| 按模式分步数 / 工具集 / 预算 | 规模与自主度正交（§9.1） |
| 判据阈值当闸门 | 会演变成算法攻防，且合法的破格会被误判（§8.1） |
| critic 打分 | 分数招来优化；已测量的 critic 失败模式是谄媚与自我偏好，不是太严 |
| 在线字体源 | 0.4.1 否：许可、离线、属于壳层动作；v2 再议（§6.4） |
| 重写控制平面 / 重写排版 schema | 控制平面的纪律是资产（§4）；排版先用意图级 API 绕过 schema 复杂度（§7.3） |
| 无限轨道 / 删掉「新建轨道」按钮 | 轨道数不是瓶颈（提示词已声明轨道不花钱）；按钮是用户 affordance。真正缺的是「便宜地单独看一层」（§5） |
| 自动判定 Wish / Edit | 模型连文本来源都分不清；显式开关更可靠 |

---

## 14. 风险与未决

- **工具膨胀**：新增的每个感知工具都必须进对应 toolset，绝不进默认核心集，否则只是把 127 变成 140。
- **critic 失效**：若第 3 周分数没动，先怀疑 critic 而不是继续加规则。
- **内容工程工期**：Agent 描述 / 字体性格 / 范例帧 / 配色方案 / 缩略图是真正的瓶颈，需要懂设计的人。
- **许愿跑题**：critic 的第一条判据永远是「是否符合用户的原始愿望」，不是好不好看。
- **本方案未经实测**：全部结论来自代码审查与外部文献；Wish-Bench 建起来之后，A / B / C 的判断才有实证基础。
- 未决：沙盒片段的确定性细节（`three` 那条豁免是否延伸到沙盒）、图片 token 的实测成本、字体自动分类的准确率。

---

## 附录 A：外部依据

| 结论 | 来源 | 证据强度 |
|---|---|---|
| 反对「把软件 API 逐个包成工具」；建议合并成意图级工具、命名空间、响应默认上限 | Anthropic, *Writing effective tools for agents* — https://www.anthropic.com/engineering/writing-tools-for-agents | 实读 |
| 「bloated tool sets」是最常见失败模式之一；人类工程师都说不出该用哪个工具时，别指望 Agent 更好 | Anthropic, *Effective context engineering for AI agents* — https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents | 实读 |
| 工具定义前置加载是主要成本；改成代码 API + 渐进披露后 150k → 2k token（98.7%） | Anthropic, *Code execution with MCP* — https://www.anthropic.com/news/code-execution-with-mcp | 实读 |
| 平台已提供 tool search / defer_loading / programmatic tool calling | Anthropic, *Advanced tool use* — https://www.anthropic.com/engineering/advanced-tool-use | 实读 |
| 只检索相关工具描述，工具选择准确率 13.62% → 43.13% | RAG-MCP — https://arxiv.org/abs/2505.03275 | 摘要 |
| 视频创作 agent 的收敛形态是「代码级创作语言 + 实时预览 + 技能只给知识」 | Remotion agent docs — https://www.remotion.dev/docs/agents | 实读 |
| 商业视频公司选择「让 agent 写 web 代码」而不是「暴露编辑器操作」 | HyperFrames — https://github.com/hyperframes/hyperframes | 实读 README |
| 41 个工具只公布 12 个核心；写工具自报 `unverified`；联系表工具；先 plan 后 render | ffmpeg-skill — https://github.com/kajisho5/ffmpeg-skill | 实读 README |
| MV 评测把 Art 列为独立评分维度；LMM 评委仍落后人类专家 | AutoMV — https://arxiv.org/html/2512.12196v1 | 实读 |
| 具体反馈带来约 20% 绝对提升 | Self-Refine — https://arxiv.org/abs/2303.17651 | 摘要 |
| 没有外部反馈的自我纠错会变差 | https://arxiv.org/abs/2310.01798 | 摘要 |
| critic 的失败模式是谄媚（91.7%）与自我偏好 | https://arxiv.org/abs/2604.04735 、 https://arxiv.org/abs/2410.21819 | 摘要 |
| 视觉 token 计费公式 | 二手来源（厂商文档在本区不可达），**引用前需自行核实** | 弱 |
| 「预设工具 vs 代码创作面」的同模型盲评对照 | **不存在** | 缺口 |

---

## 附录 B：证据索引

- 工具面：`src/agent/tools.ts`（127 工具 / 79 写；`kind:'json'` 降级在 `:2156`）；`src/agent/llm/session.ts:1059`（过滤维度）、`:672`（无 Files API 时 `detail:'low'`）、`:1441`（审批）；
- 能力清单：`src/agent/capabilities.ts:154`（生成器 desc）、`:195`（转场无 desc）、`:262`（归档过滤）、`:720`（themes 无色值）、`:727`（单一默认字体）；
- 隔离渲染：`src/agent/types.ts:1376`（`RenderOnly` 只有 trackId / elementId）；`src/agent/shot-size.ts`（联系表预算）；`src/agent/control-plane.ts:4719`（`render_sequence`）；
- 默认值与随机：`src/agent/control-plane.ts:1833`、`:3272`、`:2757`；`src/agent/clip-factory.ts:237`；`src/agent/scene.ts:236`；
- 调色板锚定：`src/app-boot.ts:441`；`src/agent/llm/prompt.ts`；
- 批评：`src/agent/review.ts:89`；`src/agent/llm/subagents.ts`（`SUMMARY_MAX_CHARS`、预设、写栅栏）；
- 排版：`src/typography/css.ts:442`（文字阴影字号倍数）、`:461`（文本层 100% 高 + overflow hidden）；`src/typography/geometry.ts:311`；`src/typography/document.ts:774`、`:1246`（`autoHeight`）；`src/typography/agent-ops.ts:2224`（`defaultMargin` 未暴露）；
- 资产：`src/assets/AGENTS.md`（三套缩略图，人工挑参）；`src/algos/catalog.ts`（`descKey` / `group` / `previewT`）；`src/effects/transitions/catalog-info.ts`（122 条 `descKey`）；
- UI：`src/ui/agent/markdown.ts`（整段文本为键的缓存）；`src/ui/agent/AgentDrawer.svelte:469`、`:709`、`:745`、`:702`；`src/ui/AGENTS.md`（界面实时性）。


