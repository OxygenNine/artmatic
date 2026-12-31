# src/agent/ —— Agent 控制平面 + 应用内模型运行时

**这是 agent 的唯一操作面**：读场景 / 写工程 / 出图 / 导出 / 排版 / 插件。
面板（`ui/agent/`）与 MCP 网关（`mcp/`）都只是它的传输壳。

**何时读我**：加 / 改工具、改控制平面方法、动插件作者面或排版写入、
改模型运行时（provider / session / executor）、抬 `CONTROL_API_VERSION` 时。

相关：根 `AGENTS.md`（依赖方向 · 一轮一笔撤销）、`src/typography/AGENTS.md`
（文档模型）、`src/plugins/AGENTS.md`（插件安全边界）、`docs/agent-control-plane.md`（方案与契约全表）。

---

## 分层与依赖

```
tools.ts        工具表（名字 / 描述 / 参数 / writes）—— 应用内与 MCP 的共同真源
control-plane.ts 所有方法的唯一实现（读写看导 + 排版 + 插件）
scene.ts        纯函数：场景快照（可在 Node 里单测）
capabilities.ts 能力发现（ids / params 两档）
typography.ts   排版写入（校验前置，落库走 store.commit）
plugin-spec.ts  运行期组装的协议说明书（help 按需取）
plugin-author.ts 试挂 / 安装 / 丢弃 / 移除
llm/            provider（SSE）→ session（工具循环）→ executor（工具名映射）
skills/         内置技能（builtin/<name>/SKILL.md + references，见 skills/AGENTS.md）
```

- **不 import `ui/`**：运行期实例全部走注入的 `ControlContext`。
- **可以 import `typography/` 的纯模型层**（`document` / `shapes` / `svg-gen` /
  `theme` / `animation` / `agent-ops`），**禁止** import `typography/render-dom`（DOM）。
- **不 import `project/plugins`**：写盘走 `ctx.persistPlugin` / `ctx.removePlugin`，
  插件宿主走 `ctx.getPluginHost()`（结构类型 `AgentPluginHost`）。
- `getStore()` 每次重新取 —— 多工程下缓存它必然错。

## 写操作的纪律

- 一律走 `ProjectStore` 的既有方法或 `store.commit`；**不许裸改 `project`**。
- 写之前 `beforeWrite()`：先 `stopTextEditing()`（打字是直接改 `doc.runs`，
  不停会被编辑器下一次提交覆盖），再 `cancelPendingGesture()`。
- **一轮对话 = 一笔撤销**：session 用 `beginTx` / `endTx` 包住整轮，
  而 `CommandStack.commit` 在事务打开时**不单独入栈**（`core/commands.ts`）。
  不要在事务内再手动 begin 第二层事务。
- **会话历史不在 `project.json` 里**（v12 起）：数据模型在 `agent/history.ts`，
  落盘在工程目录的 `agent/sessions/<id>.json`（`project/agent-history.ts`），
  一个会话一个文件。理由：挂在工程上时「聊一句 = 原子重写整份工程」，而且撤销
  栈要专门剔除它 —— 那条特例本身就是设计味道。现在一轮对话只写自己那个文件，
  删会话是 unlink，坏文件只丢一条会话。
  上限仍是 30 会话 / 400 条 / 20k 字（`sanitizeAgentSessions`），图片只留说明。
  被上限挤掉的会话**要连文件一起删**（`upsertAgentSession` 回传 `evicted`），
  否则下次打开它又回来了。
  内存副本挂在 `OpenProject.agentSessions`（切选项卡各看各的）；没有目录
  （工程还没保存）时只在内存里，首次保存由 `flushAgentHistory` 补写。
- **恢复会话走摘要，不落 `tool_calls`**：`resumedMessages()` 只把 user / assistant
  的文本接回线格式（相邻同角色合并），工具调用与截图不进上下文 —— 存下来既臃肿，
  又会和换过的模型不兼容；硬造一对出来还会因为孤立的 `tool_call_id` 直接 400。
  起点经 `SessionOptions.initialMessages` 注入，`session` 在末尾补
  `RESUME_NOTE`（「工具调用没保存，改前先读工程」）。**别把 RESUME_NOTE 拼进
  系统提示**：那是每次请求的前缀缓存锚点，必须整会话不变。
  恢复**不进控制平面**（也就不进工具表 / 能力清单）：会话日志不是工程内容，
  而且模型换掉自己正在跑的那条会话没有意义 —— 它属于 §1.9 那个「改动 Artmatic
  自身」的例外，由 `ui/agent/agent-state` 直接读写。
- 校验全部**前置**：参数不合法时在改动之前抛 `ControlFailure`，绝不半途修改。
  `setCurve` 额外校验贝塞尔手柄的形状（`handles` 4 元组 / `hOut` / `hIn` 2 元组，
  全是有限数）—— 形状不对会在求值侧变成 NaN，表现为「整条曲线在画面上静默消失」。

## 工具面

- **根 AGENTS §1.9：新功能必须 Agent 可达。** 加功能时把「纯函数原语 → 控制平面方法 →
  两处工具表 → 能力清单 → 描述」一次走完；漏掉能力清单，模型连试都不会试。
- 工具描述是**给模型读的 API 文档**（英文），界面文案走 i18n 的 `agent.*`。
  工具卡的标题用 `agent.toolName.<camelCase>`（`ui/agent/tool-labels.ts` 把
  `ask_user` 这样的 snake_case 转成键段；i18n 守卫只允许 `[a-zA-Z0-9]`）。
  加工具时**同时**加显示名 —— 缺键会回落到英文 id，那正是漏登记的可见信号。
- `writes: true` 决定「是否计入本轮改动数」。漏标的后果是面板说「没改」，
  而工程其实变了。
- **每加一个工具，两边都要有**：`src/agent/tools.ts` 与 `mcp/tools.mjs`
  （应用内短名 ↔ `artmatic_` 前缀）。`tests/unit/agent-tools-parity.test.ts`
  断言名字集合与必填参数一致；MCP 独有工具要显式列进允许清单。
- **两端都按工具集公布**（应用内 `toolsets.ts`，MCP `mcp/toolsets.mjs`）：只有
  `core` / `typography` / `plugin` / `layout3d` / `look` 五组，默认只公布 `core`；
  应用内默认公布 `core` + 两个 meta（`toolsets` / `use_toolset`），不再整批直发 130 多个工具。
  归属只看名字前缀（`typo_` / `plugin_` / `layout3d_`）与 look 四个显式工具名，其余兜底进
  `core` —— 新增排版 / 插件 / 3D 工具必须用对应前缀，否则会落进 core 把默认公布数推高；
  感知层新工具要同时进 `toolsets.ts::LOOK_TOOLS` 与 `mcp/toolsets.mjs` 的 look 名单。
  `tests/unit/agent-toolsets.test.ts` 断言两端逐工具组归属一致。
- **Profile（会话级能力面，`profile.ts`）在工具集之上再收一道**：`full` / `minimal`
  （three-only，Wish 下默认生效，三态偏好在 `AgentPrefs.profile`，生效值随会话记录保存）。
  `minimal` 隐藏并拒绝 `typo_*` / `layout3d_*` / `get_typography_*` / `set_generator` /
  `seed_pattern_from_asset`；工具集只允许 `core` / `plugin` / `look`（`use_toolset` 与 summary
  同规则收窄）；`add_clip` kind 只收 `three` / `solid` / `image` / `video`（控制平面入口也校验）；
  已有 text/subtitle/algo/layout 片段照常渲染但专用内容不可写；`plugin_*` 保留，但插件清单只允许
  `effects` 与 `three`（静态检查在 `import` 之前拒绝 `generators` 与 `typography`）。
  四个入口保持一致：公布前过滤（session / MCP `list`）、执行前拒绝（session / executor / MCP
  `CallTool`）、子代理 `presetTools(preset, profile)`、控制平面方法显式接 `profile` 参数。
  `getCapabilities` 按 Profile 裁剪并把 `features.three` 放在清单最前。MCP 侧镜像规则在
  `mcp/profile.mjs`，由 `tests/unit/agent-profile.test.ts` 逐工具对齐。加受限能力时四处同改。
- **应用内切换工具集是会话内的**：`AgentSession.activeToolsets` 默认 `{core}`；模型调
  `use_toolset({ name, on? })` 后立刻重算 `tools`，**下一次模型调用**的 schema 就换；
  `toolsets` 返回索引与挂载状态。两个 meta 工具标 `meta:true`，永远可见、不计数、不进
  组，也不经过控制平面（不写工程 / 不进撤销）。`clear()` 重置回 `core`；子代理走
  `opts.tools` 预设清单，绕过工具集且白名单挡住 meta。MCP 侧继续用
  `artmatic_use_toolset` + `notifications/tools/list_changed`。
- 工具表里的 `requires` 过滤（`search` / `fetch` / `subagents`）在工具集之前
  生效；`toolsets` 的组计数按过滤后仍可用的工具算。
- `web_search` / `web_fetch` 是 **appOnly**：它们要用页面里那份 API key，网关拿不到。
  还带 `requires: 'search' | 'fetch'` —— 由 `toolsFor(apis)` 按注册表过滤，
  没有该端点的提供商根本看不到这两个工具（声明了它就会调，然后拿到「不支持」）。
- 拒绝未知参数键（拼错一个字母就静默取默认值是最难查的一类）。
- **写操作必须回显改后的值**：`changed:true` 让模型只能再读整份文档 / 再渲一张图
  来确认，而一次往返的成本远高于一句回执。排版写返回 `element` / `elements`，
  `set_params` 返回 `values`，`set_clip_props` 返回 `applied`。
- **片段 / 段落 / 特效实例的四个后补入口**（2026-10-22）：`set_clip_props` 的
  `fadeIn` / `fadeOut` / `srcIn` / `crop` / `quad` / `key`、`edit_sections`（add /
  split / rename / remove / move 五合一）、`set_params({ enabled })`（参数变可选）、
  `set_generator`。共同纪律：`null` = 关掉那个效果；只回**落库值**；需要两笔提交时
  靠 `store.inTx` 判断要不要自己包事务 —— `beginTx` 会覆盖外层快照，嵌套调用会把
  会话层的起点抹掉。
- **片段级开关**（`ClipBase.hidden`，走 `set_clip_props({ hidden })`）：任意 kind 都能写，
  `true` = 这一段不参与合成与混流（视觉片段不进画面、音频片段 / 视频内嵌音轨不出声），
  但**片段仍在时间轴上**（位置 / 时长 / 参数 / 曲线全保留）—— 它是 A/B 一个效果的廉价
  手段，不要让模型去「删片段再重建」。回执是布尔（`applied.hidden`），`get_scene` 的
  `detail:full` 同名读回（读到的 `true` 能原样写回）。注意它与轨道 `enabled` 是 AND：
  「画面里没有它」可能是轨道关着，先看 `TrackView.enabled`。
- **批量写优先**：`typo_add_elements` / `typo_update_elements` 一次调用 = 一笔撤销，
  数组顺序即 z 序。不要把一个元素一次往返当成「更安全」——21 个元素就是 21 次
  整工程快照。
- `typo_measure` 是**纯读**的几何体检（文字实际内容高度 / 溢出 / 相交 / 出画）。
  文字度量优先用 DOM，没有 DOM 时标 `estimated:true`；别把估算当实测。
  `fontResolved:false` / `summary.unresolvedFonts` 报「声明了但没装」的族（含行内覆盖），
  此时读数是回落字体的宽度。字体三档清单在 `get_typography_capabilities({sections:["fonts"]}).fonts`。
- `render_frame` / `frame_signature` 的 `only` 是**观察用**隔离（浅拷贝一个
  project 给渲染器，不改 store、不 bump version）。它只在出图这一帧生效。
  `trackId` / `elementId` 都接受数组。**隔离会连特效轨一起隐藏** —— 它是「看某一层
  自己的画面」，不是「试特效」；绑定在目标片段上的链除外（那是这一层的一部分）。
- **观察必须回显「合成了哪些层」**：`render_frame` / `frame_signature` 的返回里带
  `layers`（由 `buildStack` 的产物算出）。没有它时，「隔离把特效轨藏了」与
  「我改的参数没生效」给出**一模一样**的截图，模型只能靠猜。
- **联网检索的出处走 `ToolOutcome.sources`**（标题 + URL），**不进模型上下文**：
  模型看到的 `text` 里已经有 url，再塞一遍只是多花 token。它的消费者是面板与历史
  —— 工具卡没展开也显示那一排 chip（「这句话是查来的」不该藏在折叠区里），
  `AgentStoredMessage.sources` 跟着会话落盘（只收 http(s)、上限 12 条）。
  助手气泡里「哪句话引用了哪一条」不做：模型不标注就无法从文本反推。
- **出图工具的文本里必须带 `image: attached | withheld`**：图进不进模型上下文取决于
  「截图回传」开关与模型能力，两处都是静默的。缺这个字段时，模型收到的只有
  `{w, h, bytes}`，它不知道刚渲了一张自己看不见的图 —— 于是继续采样数值；而面板上
  那张缩略图又让父代理以为它看过画面。`ExecutorDeps.screenshots` 只用于这句回执。
- `render_sequence({ from, to, step, size, cols })` 是**节奏自检的入口**：多帧拼成
  一张联系表（时间戳烧在每格底部）。单帧回答不了「这个重音落在拍上没有」。
- **感知拼图（Layer 1）**：`variant_sheet`（按 `get_capabilities().intents` 选组；
  不传 `target` 是静态缩略图总览，传了才在工程浅拷贝上现场应用）、`param_sweep`
  （参数被曲线/关键帧覆盖时拒绝）、`layer_sheet`（逐层隔离 + 特效开关对照）、
  `font_sheet`（系统字体目录校验后分页，未知系统退回内置；显式 families 没装进 missing；scope:'user' 看本机用户自装）、`palette_sheet`
  （配色方案拼图：角色色带 + 明暗底样张 + WCAG 对比度；支持 `paletteIds` 与
  不落库的 `roles` 临时覆盖）。它们全部只读：
  不 commit、不抬版本、不改 `store.project`；现场批量取帧都在 `serialView` 锁内、
  有离屏面走离屏、整批只钉一次尺寸。隔离视图扩展了 `clipId`（`RenderOnly`）。
  **跨帧历史特效要预热**（`effects/history.ts` 的 `shaderNeedsHistory`：`feedback` /
  `hdrFeedback` / `stateful` / pre-pass feedback）：`variant_sheet` / `param_sweep` /
  `layer_sheet` 的格子在此之前按工程 fps 推演约 0.4s（4..12 帧，`warmupTimesFor`），
  否则流线等高 / 培养皿这类新实例只渲目标帧会是纯黑。预热只在同一格的第一帧
  `seek` 清历史，之后累加，不能每帧都清。
- **three 代码的读取**：`get_scene` 只原样带回 ≤16K 字符的内联代码；更大的给
  `codeChars` / `codeLines`，正文走 `three_view` / `three_grep`（引用型片段没有
  自己的代码，读改走 `plugin_view` / `plugin_grep` / `plugin_edit`）。
- **three 参数走 `set_params`**（`target:'source'`）：键来自代码里的 `params()`，
  与插件时间轴命令 `timeline.command('set_params', …)` 是同一条路径（控制平面
  `setClipSourceParams`）。不要再分出一个 `set_three_params` 工具 —— 那会让插件
  看不见 three 的参数面。
- `region: { x, y, w, h }`（0..1）是**局部放大**：裁完按最近邻放大到 ≥480px 宽。
  看 ASCII / 半调 / 小字用它，不要为了细节把整帧提到 1920（token 一样贵）。
- `ui_screenshot` 截**整个界面**（`#app` 子树，长边 ≤1600，走 snapDOM）。
  `render_frame` 只回答「画面是什么样」，插件面板 / 抽屉 / 工具栏画错了只有这张图
  看得见。portal 到 `body` 的 Modal 不在图里（那是刻意的：它不该成为「界面长什么样」
  的答案）。截图要内联界面字体，一次约 0.5–1.5 s，别每次改完都截。

### 特效片段的作用方式：影响深度 vs 绑定片段

- `affectDepth`：adjustment layer，作用于下方 N 条启用轨的合成结果（要占一条轨）。
- `boundClipId`（v11）：链只跑在**那一个 source 片段的层**上（placement 之后、
  blend 之前），与 z 序无关、不影响别的层。**节拍级短促特效用它**，否则每一段
  卡点都要开一条轨道，而「叠在哪一层上」这个意图在轨道序里反而看不出来。
- 两者**互斥**：`makeEffectClip` / `setClipProps` / `validateProject` 三处都按
  「绑定优先」处理（同一次 patch 给两个直接拒绝）。目标必须是存在的 source 片段。
- 工具描述里因此写了「不要吝啬轨道也别滥开」：一条长链 > 一特效一轨，
  `boundClipId` > 一卡点一轨。
- **排版 / 字幕片段也是 source 片段**，绑定同样可用（同轨排除是时间不重叠，不是
  类型白名单）。
- 复制出来的片段带 `keySyncAt`；`sync_clip_keyframes` 用它平移**锚定到拍**的关键帧
  （见 `core/clip-key-sync.ts`）。相对片段起点的曲线已经被片段带走了，不要用这个
  工具去「修」它们。

### 曲线寻址（`set_curve` 的 `param`）

`<instanceId>.<key>` 是规范形式；同时接受**唯一前缀**、**唯一 defId**（`blur.radius`）
与**单独的参数键**（全链只有一个实例有它时）。歧义一律报错并在
`detail.candidates` 里列出 `chainIndex` + 完整 `instanceId` —— 随便挑一个的表现是
「曲线跑到了另一个特效上」，从画面上极难看出来。`add_effect` 返回
`{ instanceId, chainIndex, keyPrefix }`，`keyPrefix + key` 永远可直接用
（实例 id 是完整 `newId()`，不再截短 —— 两种 id 形态并存是这条反馈的根因）。
曲线对象缺 `interp` 时按 `smooth` 落库，不要再用报错逼模型学这个字段。

## 技能（`skills/`）

内置技能是**按需读的打法**，不是工具也不是 `help`。三级披露落在三个地方：

| 层 | 内容 | 出口 |
|---|---|---|
| 1 | name + description | 系统提示末尾的一段索引（`skills/registry.ts::skillIndexText`，拼在 `llm/prompt.ts`） |
| 2 | SKILL.md 正文 | `read_skill({ name })`，**或**用户在输入框里点名（斜杠菜单） |
| 3 | `references/*.md` | `read_skill({ name, file })` |

- **索引必须是整条会话的纯常量**。内置技能是构建期 `?raw` 常量，所以直接拼进
  `SYSTEM_PROMPT` 成立（前缀缓存按字节比，见「缓存纪律」）。将来支持运行期装技能时，
  新技能只能走 user 消息尾部（`context.ts` 那条路）——在会话中途改系统提示会让全部历史
  按未命中计费。
- **正文有两条入口，走的是同一份数据**：模型自己判断（`read_skill`）与用户点名
  （`renderAttachedSkills` → 拼在那条 user 消息尾部，和标注同一层）。后者是**指令**：
  用户点了技能就是「这一轮按这个打法做」，不能让模型再决定一次要不要读。
  两条路都读 `SKILLS`，不要为斜杠菜单另建一份清单。
- **加一份技能 = 一个目录**，不动工具表、不动控制平面、不动 MCP，也**不用动菜单**：
  `ui/agent/slash.ts` 的条目由 `SKILLS` 派生。作者约束在 `skills/AGENTS.md`
  （名字与目录同名、描述 ≤480 字符、正文 ≤200 行、`references/` 只有一层）。
- **读正文与读引用共用一条路径**（`control-plane.ts::readSkill` → `registry.ts::readSkillSource`），
  文件名只从 glob 的键里查、不做路径拼接：`../SKILL.md` 得到的是 `no-file`，不是读穿。
- **`read_skill` 两边工具表都要有**（`tools.ts` + `mcp/tools.mjs`）。MCP 客户端看不到我们的
  系统提示，所以工具描述里必须写「省略 name 返回索引」——那是它唯一发现技能的入口。
- **子代理不给技能**：它们的预设系统提示里没有索引（模型不知道有哪些名字），而
  `presetTools` 的白名单里也没有 `read_skill`。三个预设的活都很窄，真需要时再加，
  不要顺手塞进去。
- **不进 `getCapabilities()`**：那份清单是「工程里有哪些合法 id / 参数」，技能是 agent
  自己的知识。两处都放会让索引有两份真源，而漂掉的那份一定没人读。
- 写坏的技能**不影响启动**：`SKILL_ISSUES` 记下原因、该技能被排除在索引外，
  `tests/unit/agent-skills.test.ts` 把它变成红色。

## 斜杠菜单（`ui/agent/slash.ts`）

输入框里打 `/` 弹出的一张表，**两类东西共用一个菜单**：

- **命令**（`SLASH_COMMANDS`）：宿主动作，自己执行，不过模型、不花 token。本轮只有
  `compact` → `session.compact()`。
- **技能**（`SKILLS` 派生）：选中后变成输入框上沿的胶囊，正文随那条消息进上下文。

- **识别只看词首的 `/`**（前一个字符是行首或空白），词里一出现空白就让位 —— 这是
  不误解 `a/b`、`https://`、`3/4` 的全部实现（`slashToken` 是纯函数，单测钉着）。
- 菜单里**不做「命令 / 技能」分组标题**：`/compact` 与 `/beat-sync-edit` 的 id 已经
  说明差别，加标签只是噪声。
- **`/compact` 与自动压缩共用 `summarize()`**，只跳过阈值判断。返回值分四种
  （`ok` / `busy` / `short` / `failed`）：`short` 与 `failed` 必须分开显示，
  「没什么可压」和「压了但没成功」是两件事。
- 技能胶囊跟着**这一条消息**走：排队成插话时也带上（`QueuedInterjection.skills`），
  不能在队列里静默丢掉。

## v21：粒子与素材参数

| 想做什么 | 工具 | 读回 |
|---|---|---|
| 调粒子参数 / 应用预设 | `set_params`（把预设的参数值一次写进去） | `{ values }` |
| 绑精灵图 / 发射密度图 | `set_params({ spriteAsset: assetId })` | `{ values }` |
| 解绑 | `set_params({ spriteAsset: '' })` | `{ values }` |

- **`asset` 型参数的值是字符串**：assetId 或空串。视频、数字、图片对象都不收。
  `checkAssetParams` 在写库**之前**校验 id 存在且 `kind === 'image'`。少了这一关，
  模型会凭空编一个 id，回执说改好了，渲染侧却静默回退无贴图。
- **形状与单位在 `getCapabilities().features.particles`**：`presets` 给预设名，
  `assetParams` 给键，`units` 说明 `rate` 是步/秒、`life` 是秒。
  `serializeParam` 给 `asset` 带上 `accept`，给所有参数带上 `group`。
- **预设不整表替换**：`applyParticlePreset` 只改预设声明过的键。模型要一次写全组值，
  就得把这组键值一起传给 `set_params`；单独传一个不存在的 `preset` 键会被
  `checkKnownKeys` 拒掉，这是有意的（不留「选项能选、画面不变」的静默入口）。
- 两处工具表的 `set_params` 描述都写了 asset 形状，改描述时两边同改。

## v13 新增的能力面（别漏了其中任何一处）

| 功能 | 控制平面 | 工具 |
|---|---|---|
| 转场两端 | `setTransition(..., side)` / `clearTransition(clipId, side)` | `set_transition.side` / `clear_transition.side` |
| 预剪辑范围 | `getAssetRanges` / `setAssetRange` / `removeAssetRange` / `setActiveRange` | 同名四个工具 |
| 视频音频 | `detachVideoAudio` / `setAudioLock` / `setClipAudio` | 同名三个工具 |
| 素材显示名 | `renameAsset`（只改 `assets[id].name`，**不动**文件名 / 路径 / 片段 label） | `rename_asset` |
| 手动节奏点（v21） | `setBeatMarks`（整表替换，秒 / 升序 / 不改 `beatGrid`） | `set_beat_marks` |
| 画面批注（v23） | `editIssues`（add / update / remove / clear；时间段 + 归一化矩形 + 注释） | `edit_issues` |

- `getCapabilities().features` 是模型唯一能看到「转场有 in/out、视频自带声音、增益单位是
  dB、-60 是静音」的地方。新增跨子系统语义时先加这一块，再加工具描述。
- 转场 `transitionCut` **不要求转场已存在**：控制平面靠它判断「首次设置放不放得下」。
  别在那里加 `if (!clip.transitionOut) return no-transition` —— 首次设置会永远被拒。
- `detail:'full'` 的片段读回包含 `transitionIn` / `transitionOut` / `audio` /
  `linkedAudioId` / `gainDb` / `linkedVideoId` / `lockedTo`，写回端必须能原样吃回。

## v20：调制器（参数的第二层）

| 想做什么 | 工具 | 读回 |
|---|---|---|
| 看有哪些调制器、谁在引用它们 | `list_modulators` | `{ modulators: [{ id, name, expr, unit, refs }], functions }` |
| 建 / 改表达式 | `set_modulator`（省略 `id` = 新建） | `{ id, created, expr, refs }` |
| 删除（连带摘引用） | `remove_modulator` | `{ removed, refs }` |
| 绑到参数上 | `bind_modulator`（`param` 用 `set_curve` 的可读名规则） | `{ param, slots }` |
| 解绑 | `unbind_modulator`（给 `modulatorId` 只摘一档） | `{ param, slots }` |

- **表达式先解析再落库**：文本模式的逃生舱允许用户写错（他会看到错误位置），但模型
  拿不到那种反馈 —— 它会以为自己改对了。所以 `set_modulator` 在写之前 `parseCached`。
- 词汇表只有一份：`core/expr.ts::EXPR_FUNCS`。`capabilities.ts::exprFunctions()` 与
  `list_modulators` 都读它，**别在工具描述里手写第二份参数个数**（描述里那张清单是
  给人读的摘要，改词表时一起改）。
- `add` 模式的增益是**参数自己的单位**（`transform.x` 的 40 = 40 个单位），`mul` 是
  0..1 的混合系数。把这两句写进工具描述，否则模型会给 `mul` 传 40。
- 调制与关键帧**共存**：`set_curve` 与 `bind_modulator` 不互斥，绑定时别顺手清曲线。

## v14：视频变速（两个入口，别混）

| 想做什么 | 走哪 |
|---|---|
| 整体快放 / 慢放（保持片段长度） | `set_clip_props({ speed })`，正数 0.05..100 |
| 变速动画 / **倒放** | `set_curve(clipId, "speed", …)`，负值 = 倒放 |

- 写常速会**清掉 `speed` 曲线**（曲线是求值的唯一真源，留着就是「改了值但画面没变」）。
- 素材不够时片段会被缩短（用户点名的「除非因速度过快导致可用时长不足」），所以
  回执里多一个 `applied.end` —— 只回 `speed` 会让模型下一句说错长度。
- `getCapabilities().features.videoSpeed` 是模型唯一能看到「保持长度 / 负值只走曲线」
  的地方；工具描述别只写区间。
- 内嵌音轨在速度 ≤ 0 时**静音**（预览与导出同规则）。不要在工具描述里承诺「倒放有声」。

## v15：静音（片段 + 轨道）

| 想做什么 | 走哪 |
|---|---|
| 单条视频的嵌入音轨静音 | `set_clip_audio({ muted: true })` |
| 整条视觉轨的声音静音（画面保留） | `set_track({ muted: true })` |
| 临时让某一段整段不出现 / 不出声（不删片段） | `set_clip_props({ hidden: true })` |

- 两种静音都只关**声音**，画面照常，导出同样生效（预览 / 导出 / 预热表读同一张
  `audioSpans`）。
- 音频轨拒绝 `set_track.muted`（`invalid-argument`）：它的 `enabled` 就是喇叭。
  「整条音频轨闭嘴」用 `set_track({ enabled: false })`。
- 读回：`get_scene().tracks[].muted` 只在视觉轨上出现（**总是**给布尔，模型不用猜
  缺省）；片段侧读 `clip.audio.muted`。`set_track` 的回执对音频轨给 `muted: null`
  —— null 就是「这条轨没有这个概念」，不是 false。

## 工程色板 / Design Token（Layer 2）

- **工程色板库在 `get_capabilities().palette`**（`roles` / `roleSlots` / `current` /
  `themes`：id / 名称 / 内置与否 / Agent 描述 / 五个角色色值）；完整槽位色值在
  `get_typography_capabilities({sections:["themes"]}).themes`（含 `description` / `roles` / `colors`）。
  `get_scene().palette`、`describe().palette` 给当前工程色板；`get_scene().clips[].palette`
  给片段私有方案（文本片段读 `doc.theme`）。
- **写工具在 look 工具集**（默认不公布，避免 core 超过 80 条告警线）：`set_palette`
  （`scope:'project'` 写工程基线、不动已有私有方案；传 `clipId`/`scope:'clip'` 写该片段
  私有方案，`paletteId` 空串清除）、`save_palette`（自定义方案，`colors` 支持槽位或角色
  名补丁，可选 `apply:'project'|'clip'|'none'`，被共用时写时复制）、`set_design_tokens`
  （局部合并，校验前置）。三者都登记了 `WRITE_TARGETS`（`project` 或 `clip:<id>`）。
- **Design Token** 在 `get_scene().designTokens` / `describe().designTokens`；格式与默认值在
  `core/design-tokens.ts`。`llm/session.ts::projectAssetsText` 每轮把当前色板角色 +
  Token 拼成带 `rev` 标记的一段贴在 user 消息尾部（按 tag 去重，绝不进系统提示），
  色板或 Token 改了下一轮自动重注入。
- **渲染侧**：非排版颜色引用（`@bg`/`@accent`/`@accent.d25`）由 `engine/stack.ts` 按片段
  私有色板解析；`validateProject` 不再把引用钉成 hex。
- **子代理**：`view` 预设可读 `get_capabilities` / `get_scene`（含色板与 Token），
  写色板 / Token 属于 `STRUCT_WRITES`（只有 `full`）。

## 能力清单（`getCapabilities`）

- **说明文本按读者分**：内置特效的 `desc` 来自 `EFFECT_CATALOG[].agentDescKey`（Agent 详细版，
  含输入条件与参数离开默认值后的质变；界面短 gloss 是 `descKey`）；内置生成器 / 转场用各自
  目录的 `descKey`（`ALGO_CATALOG` / `TRANSITION_CATALOG`）。插件自带 `meta.desc`。
  `variant_sheet` 的 effect 候选格同样回传详细版。
- `detail:'ids'` 只给 id；`params` 给完整参数表（键 / 类型 / 区间 / 选项 / 默认值 /
  能否打关键帧）。**参数表可以很大**，所以支持 `ids` 过滤。
- **排版能力清单必须分段读**：完整 `getTypographyCapabilities` 有 58k+ 字符，超过
  `TOOL_TEXT_LIMIT`（20k），直接返回会被 `clip` 从某个 generator 参数中间剪断（非法
  JSON）。所以控制平面无参只回**索引**（`TypographyCapabilitiesIndex`：段键 + JSON 字数），
  `sections` 取顶层段、`generatorIds` 过滤最大的 `generators` 段；`executor` 在所选段仍超限时
  回 `invalid-argument`（带 limit / chars）而不是把 JSON 剪半。单测守卫每段都落在 20k 内。
- **`defAliases` 是「中文名 → id」的反向索引**（`def-aliases.ts`），两档都给：
  显示名从 `nameKey` 自动派生，口语同义词表在 `i18n/locales/<lang>/aliases.ts`
  （别名是语言相关的用户词汇，不是 def 的属性）。写入侧五个入口
  （`add_effect` / `add_effect_clip` / `set_generator` / `add_clip(algo)` /
  `set_transition`）都先 `resolveDefId` 再校验，**落库的永远是 id**。
  同名冲突（归档版 / 插件版 vs 在用版）按「在用优先」让位，静默歧义由
  `tests/unit/agent-def-aliases.test.ts` 挡。
- `ParamDef.visibleWhen` 是函数，序列化时必须剥掉（`serializeParam`）。
- **单位是能力清单的一部分**：排版清单的 `units` 说明 frame 是 px / `rot` 是
  弧度、形状参数谁是 px 谁是 0..1、生成器参数在 0..100 authored 盒里；
  生成器的 `notes`（`SvgGenSpec.notes`）只写参数表看不出来的夹取 / 覆盖。
  少了这两处，模型只能靠渲染图反推量级。
- 文本片段的 `source.doc` 在快照里只给摘要（`ClipTextSummary`），详情走
  `getTypographyDoc` —— 这是 `CONTROL_API_VERSION = 2` 的读形状变更。
- **字幕（v24）不是排版文档**：`source` 是 `{ type:'subtitle', text, style }`，
  快照里原样给出 `text` + 样式（一行字幕很小，没有摘要的必要）。创建走
  `add_clip({ kind:'subtitle', text, subtitleStyle? })`，改值走
  `set_params({ target:'source' })`（键 = `text` + `SUBTITLE_STYLE_KEYS`）。
  `features.subtitle` 给出参考画布高度与全部键 / 区间 —— px 是 1080 参考画布上的值，
  不是输出分辨率（模型最容易猜错的一条）。字幕**没有** `typo_*` 工具。
- 段落标记（v3）在 `head()` 里给**两份快照**：`sections: { id, name, start, color? }`。
  只给起点（结尾 = 下一段起点），否则 agent 读到的是「视图的算法」而不是数据。
  音频片段另给 `fadeIn` / `fadeOut`（0 不铺开）。
- 抬版本时同步 `mcp/index.mjs` 与 `tests/e2e/agent.spec.ts`（后者 import 常量）。

## 排版写入

- 纯函数在 `typography/agent-ops.ts`，这里只做校验 + `store.commit`。
- 每个写方法一次 `commit`（一个工具调用 = 一笔撤销）。
- `coerceDocument` **永不抛**：坏元素整条丢弃，工程必须打得开。
- 文本元素的三层填充别混：`fill`（字形）/ `boxFill`（文本框底）/ `boxStroke`（边框）。
- **文本的纯色 `fill` 在写入时翻译成 `style.color`**（`agent-ops.ts::applyTextFill`）。
  渲染侧本来就只让渐变 / 径向 / 纹理走 `background-clip: text`；不翻译的话
  「同一个字段渐变有效、纯色被静默忽略」，模型会以为自己写错了字段名。
  读回的视图因此是 `style.color`，`fill` 只在渐变类时出现。
- **agent 造的形状默认是空的**：没给 `fill` ⇒ `{kind:'none'}`，没给 `stroke` ⇒ `null`
  （`line` 在工厂里那条白色 4px 描边也一样被覆盖）。面板路径的实心紫是为「人先看见
  再改色」服务的，agent 的默认值必须**不改动画面** —— 一块没打算要的紫足以毁掉
  一张合成图，而 640 宽的截图里分辨不出它是不是默认值。默认值写在
  `get_typography_capabilities({sections:["units"]}).units.defaults` 里，别只写在代码注释里。
- **生成器用 `fill` 画**：`barcode` / `hudticks` 这类是密集的闭合矩形，`stroke`
  会描每一根的轮廓，宽度一过就煳成实心板。这条写进了各自 spec 的 `notes`。
- 布局优先走 `typo_layout`，别让模型手算坐标。布局结果回显每个元素的新 frame。
  `margin` 是文档 px，对 `align`（target `'canvas'`）、`grid`、`row`、`column` 生效；
  `align` 省略时贴画布边，其余默认 `round(shortSide × 0.06)`（`defaultMargin(doc)`，
  公式与比例 `DEFAULT_MARGIN_RATIO` 在能力清单 `units.layout` 里，不另写第二份）。
- `ToolParam.schema` 给 `kind:'json'` 的嵌套 payload 提供真实 JSON Schema（不写就退回
  「任意 JSON」，字段形状只剩散文）；排版文档 / 元素已带 schema，改字段时同步
  `mcp/tools.mjs` 的 `schema`（`fieldSchema` 已支持）。schema 仍只是给模型看的形状，
  校验仍由控制平面前置做。
- **画幅 / 组框 / 配色 / 图层下标**（2026-10-22 P2）：`typo_set_canvas_size`
  （`scaleContent` 决定要不要过 `resizeDocument`）、`typo_update_group`（成组只建壳，
  不给样式壳不可见）、`typo_save_theme` / `typo_remove_theme` + `typo_set_theme({scope})`、
  `typo_reorder_element({op:'index'})`。配色的 `colors` 是**局部补丁**，槽位键从
  `get_typography_capabilities({sections:["themeSlots"]}).themeSlots` 取；删方案要连引用一起抹。
  `typo_save_theme` 带 `id` + `scope:'clip'` 时若**别的文本片段也在用那份方案**，
  会另存副本（返回的 `theme.id` 是副本 id）—— 与 UI「编辑方案」同一条写时复制
  判据（`core/schema.ts::textClipCountUsingTheme`）。要改所有用它的人就
  `scope:'project'`。
  `typo_set_theme` 的 `scope` 有三档（`clip` / `default` / `project`，判据
  `typography.ts::themeScopeOf`）：`default` **只**写工程默认方案（新片段继承、
  非排版取色卡按它解析），已有文本文档一个都不动 —— 与检查器取色卡那颗
  「选择配色方案」同一口径。**除非用户明确要全工程换色，别用 `project`。**
- 图片元素的 `key` / `quad` 与片段共用 `core/image-fx.ts` 的 `coerce*`：两处各写一份
  的形态是「同一个 `{tolerance}` 在时间轴有效、在排版里被静默丢掉」。
- **图片几何工具**（`typo_image_op`）：`crop-aspect` / `crop-reset` / `crop-box` /
  `clip-shape` / `align-canvas` 与编辑器 Ribbon 同名动作共用 `image-geometry.ts`
  （`setImageCropAspect` / `cropImageElementToBox` / `alignImageToCanvas`）和
  `shape-convert.ts::clipImagesToShape`。别在控制平面另写一份裁剪几何。`crop` 字段
  的 `null` 是「恢复整图」（删字段），`imageFill` 在 `typo_add_element` 图形分支
  也会落库（否则读回再新建会丢图）；图片 `adjust` / `recolor` / `border` / `filter`
  同样可以随新建一次写入。`typo_image_op` 的 `crop-aspect` / `crop-box` 读
  `project.assets[id].size`；缺尺寸直接 `unsupported`，不猜比例。
- **路径族**（2026-10-22 P3）：`typo_boolean`（差集按 z 序，最底下的是被减数）、
  `typo_divide`、`typo_convert_to_path`（文本轮廓走注入的 `ctx.outlineText` ——
  `text-outline` 拉 `render-dom`，控制平面不许 import）。几何逻辑在
  `typography/shape-convert.ts`，编辑器与 agent 共用；顶点编辑不需要新工具
  （`path` 可写）。
- **行内富文本**：`runs` 读侧只在真有覆盖时给（否则 `text` 能重建），写侧过
  `rich-text.ts::coerceRuns` —— `normalizeRuns` 只合并不校验，拼错的 key 会静默失效。
- **镜头是文档级、景深是元素级**（P5）：`typo_set_camera` 按出现的键合并、`null` 复位；
  每个元素靠 `typo_update_element.depth`（0 缺省 = 无穷远、1 = 完全跟随）决定吃多少。
  单位是 px / 倍 / **度**（与 `transform3d` 同口径，不是 `frame.rot` 的弧度）。
  两条不能猜错的语义：**镜头不改变图层矩形**（位图永远覆盖 `doc.size`，推出画布 = 出画）、
  **全 depth 0 时画面与没有镜头逐像素相同**（缓存键也逐字相同 —— `docHash` 刻意不含
  camera / depth，它们的效果由 `camera.ts::parallaxSignature` 表达）。
  模型的判断依据在 `get_typography_capabilities({sections:["units"]}).units.camera / depth / cameraTracks`。
- **镜头关键帧是第二条求值路径**：`typo_set_camera_animation({ channel, keys })`
  写 `doc.animations` 里的 `camera.*` 轨道（**整条覆盖写**，`null` / `[]` 删轨道），
  读回在 `get_typography_doc → cameraTracks`。三条不能猜错的语义：**有帧的通道
  忽略 `typo_set_camera` 的基准值**；`t` 是片段内绝对秒、`v` 的量纲随通道
  （px / 倍 / 度）；一旦有关键帧，这份文档就变成逐帧光栅化（缓存键逐帧不同）。
- **媒体池**：`media_list` / `media_op` 经 `ctx.mediaPool` 注入（实现需要目录句柄
  与播放器）。默认要用户确认（偏好 `mediaPoolConfirm`）：未确认 = `needs-approval`，
  `confirm:true` 只由会话层在用户点过之后传。返回值是「真的改了几条」，0 = 什么都没做。
- **媒体导入**：`import_media` 经 `ctx.importMedia` 注入（`ui/media-import.ts`）。
  这是音频进工程的**唯一**通道 —— `analyze_music` 要的是片段，没有它就只剩 no-audio。
  `bytes` 那一支只给 MCP 网关（node 读盘 → 页面内直传），模型只能给 `path` / `url`。
- **动画是文档的一部分**：`typo_set_animation` / `typo_add_element.animation` 写的是
  `typography/animation.ts` 的 CSS 动画（预览与导出同一条求值路径）。
  `keys[].at` 收 0..1 或 `{ beat: n }`（换算在 `control-plane.ts`，文档模型只收 0..1）；
  预设名必须从 `get_typography_capabilities({sections:["animations"]}).animations.presets` 取 —— 猜错拼写
  的表现是「动画没生效、也不报错」。视图里回显**完整动画字段**，否则模型读不回
  自己设过什么。
- **格式刷 / 动画刷**（2026-10-24）：`typo_copy_style({ sourceId, targetIds, what })`
  与编辑器两个按钮走**同一条纯函数**（`typography/format-painter.ts`）。`what:'format'`
  只搬外观（填充 / 描边 / 圆角 / 文本样式 / 图片处理 / 阴影与虚化），不搬内容、几何、
  `opacity` / `blend`；`what:'animation'` **整份替换**并重新发号。返回 `changed`
  = 真的改了几个（0 = 本来就一样，不是错误）。能力清单在
  `get_typography_capabilities({sections:["styleCopy"]}).styleCopy` —— 少了它，模型会拿它当 duplicate 用。
- `typo_replace_doc` 的 `droppedKeys` 是契约的一部分：未知键逐条报出来（
  `elements[2].colour`），静默归一化会让模型照着一份自己以为对的文档继续做。
  同理 `docView` 的 `full` 对缺 `fonts` / `elements` 的旧文档必须兜底（曾经整档崩 `internal`）。
- **图标（Lucide）**：`typo_search_icons` → `typo_add_icons`，元素名 = 图标名。
  清单 / 搜索 / 路径转换全在 `typography/icon-library.ts`（与编辑器选择器**同一份**），
  控制平面 `await import()` 它 —— glob 表一千多条键，静态引入会进主 bundle。
  **默认描边不能省**：图标路径是一条描边线，`fill:none` + `stroke:null` 会让它彻底
  不可见（与生成器那条默认相反）。未知名字在改动之前报错并列全部错名，别改成
  「跳过坏的、插好的」—— 那会留下半批元素而模型以为成功。能力清单在
  `get_typography_capabilities({sections:["icons"]}).icons`（模型只信这张表）。

## 排版文档脚本（`doc.scripts`）

- 工具：`typo_set_scripts({ clipId, scripts })` 整表替换（一笔撤销，数组顺序 = 执行
  顺序）；`[]` 清空，**省略字段保留**（与 `animations` 同一条无损往返纪律）。
  `get_typography_doc({detail:'full'})` 带 `scripts`；`typo_replace_doc` 省略时保留。
- **能力清单是 API 的唯一真源**：`get_typography_capabilities({sections:["scripts"]}).scripts` 给
  `ctx` 字段 / 元素与逐字句柄 / 纯函数 / `needs` / 上限 / 模板 / `running` / `rules`。
  改 `ctx` 的任何方法都必须同时改这里与 `mcp/tools.mjs` 的 `typo_set_scripts` 描述。
- 写入前**编译检查**（`checkScriptSyntax`，只编译不执行）：语法错误在改动之前抛
  `invalid-argument`，带脚本名与引擎消息。结构错误（重复 id / 未知 needs / 超长）
  也拒绝而不是 `sanitize` 后静默降级 —— 降级的表现是「回执说成功、画面没变化」。
- **不要承诺效果已经可见**：脚本总开关默认关（`UiPrefs.runTypoScripts`），关闭时
  画面与没有脚本逐像素相同。`scripts.running` 就是写给模型看的那句话。
- `scripts` 是可选字段 ⇒ 不抬 `SCHEMA_VERSION`；但 `coerceDocument` 的 `DOC_KEYS`
  必须包含它，否则整份替换会把它当未知键丢掉。
- 诊断（编译失败 / 运行错误 / 超预算）不进文档，在 `typography/script/diagnostics.ts`；
  工具回执不返回它们（本轮不把运行期状态混进读形状）。

## 插件作者面

- **改写循环是五件套**，不是「整份重发」：`plugin_view`（分页读）→ `plugin_grep`
  （正则定位）→ `plugin_edit`（唯一字面量替换）→ `plugin_check`（静态检查）→
  `plugin_try`（试挂）。Agent 起不了终端，这五个工具是它唯一的插件编辑面。
- **插件源码不设体积上限**（2026-11-25 移除了 256 KB 的写入检查）：它挡住过模型
  塞 base64，也挡住了真实的大插件；读取侧已有分页，体积不再等于上下文体积。
  别在写入路径再补一个「防呆」上限。
- **`plugin_edit` 只改内存草稿，不执行、不写盘**。执行只发生在 `plugin_try`，
  所以编辑工具的确认门是「没有」而不是「也要确认」——但反过来，`plugin_try`
  **省略 `source` 时用的是草稿**；若它仍然强制整份源码，「只改一行」既省不下
  token，又给了模型把无关处改回去的机会。改这条链路时两件事必须一起改。
- **源码来源是草稿优先、磁盘兜底**（`resolveSource`）：`plugin_view` / `grep` /
  `check` / `edit` / `try` 都走同一条。已安装插件从磁盘读，靠注入的
  `ctx.readPluginSource`（控制平面不 import `project/plugins`）；读源码**不执行**
  任何代码，所以没有确认门。
- **`plugin_check` 用 acorn 真解析，绝不 `import()`**：后者会执行插件，正是
  `plugin_try` 才该做的事。acorn **动态加载**（只在调用该工具时进 bundle）。
  它报 `syntax | import | dynamic-import | no-export | bad-format`：插件是单文件、
  经 blob 载入，任何模块说明符都解析不了。
- **源码在确认之前就进草稿区**（`tryPlugin` 的 `drafts.set` 在 confirm 判断之上）：
  审批卡的「查看源代码」读的是草稿。改到确认之后再写的话，那张卡永远只有一个破折号
  —— 因为那一刻草稿还不存在，磁盘上也没有这个插件。
- 两级安装：`plugin_try`（内存载入 + 真 GL 编译，可预览）→ `plugin_install`（写盘）。
  **两级都必须用户确认**，否则返回 `needs-approval` —— 试挂不是「只看一眼」：
  `host.importBytes` 会 `import()` 源码，也就是**立刻在主世界执行**。确认必须挡在
  它之前，否则「未确认时没有实例」这条判据不成立。省略 `source` 走草稿时也一样。
- `plugin_try` 的 `confirm` **不暴露给模型**（工具面没有这个参数，模型不能自批）；
  它只由 session 在用户点了审批卡之后带 `confirm:true` 重调。MCP 面的 `confirm`
  由客户端用户决定。「本次会话允许试挂」只活在 UI 会话里，不进协议。
- 草稿只活在控制平面实例的内存里；安装之后磁盘才是真源。
- **`plugin_ui` / `plugin_invoke`（manifest v3）**：前者列面板与动作、开关面板；
  后者执行 `actions[].run`。动作与插件面板里的按钮是**同一条代码路径**，
  所以「界面里能做、Agent 看不到」不成立：面板必须是动作的视图。
  - 参数由宿主补默认值并拒绝未知键（`plugins/action-args.ts`），控制平面只透传
    `args`；拼错键得到的是 `invalid-argument`，不是「默认值生效、画面没变」。
  - 返回值超过 16KB 截断（`truncated: true`）。`writes: true`：动作可能写工程。
  - `getCapabilities().plugins` 是模型选 id 的唯一依据（由控制平面合并，
    模块级 `getCapabilities` 拿不到插件宿主）。
  - 宿主视图要 `Label` → 字符串，翻译在 `ui/plugins/plugin-agent-view.ts`；
    控制平面不 import `ui/`，`plugins/` 也不 import `agent/`。
- **v5 扩展**：`plugin_export_preflight`（只读预检导出器警告与文件数/体积估算）、
  `plugin_import`（事务包裹执行导入器，MCP 侧另收 `path` 从盘读取），
  以及 `plugin_list` / `plugin_install` / `plugin_remove` 的可选 `scope`（`project` 缺省 / `global`）。
  最终导出落盘仍属壳层例外，不交给 Agent。`getCapabilities().plugins` 同步列出
  `exporters` 与 `importers`。
- 只写 `plugins/<合法 id>.js`（`isValidPluginSegment`），没有任意路径写、没有 eval。
- `plugin-spec.ts` 的说明书由 `EFFECT_HEAD` / `ALGO_HEAD` 常量拼出 ——
  加 uniform 时文档自动跟上；单测断言「两个头的每个 uniform 都出现在文档里」。
- 插件是单文件、不能 import，所以说明书里要带可直接粘贴的 helper。

## 上下文注入（`context.ts`）

三件事共用一份纯函数（单测 `tests/unit/agent-context.test.ts` /
`agent-usage.test.ts`）：

- **用户标注**（右键「添加进上下文」）：片段 / 排版元素拼进**那条 user 消息的末尾**，
  不独立成一条 —— 独立消息会被模型当成「之前某轮说过的话」，而它其实是这句话的宾语。
  元素按所属片段分组（`typo_*` 都要 `clipId`）。**id 与显示名必须同时写**：只给名字
  模型定位不了，只给 id 它读不懂「这个」指的是哪个。
- **界面快照**（`renderUiContext`）：播放头（秒 / 帧号 / 小节拍）+ 在哪一页 +
  选中了什么，**同样只贴在 user 消息尾部，绝不进系统提示**。数据源是注入的
  `ControlContext.getUiContext`（装配在 `ui/agent/context-bridge.ts`：id → 显示名
  要走 i18n）。它**不是工具** —— 多一次往返只会拿到更旧的状态。
- **插话**（`interjectionText`）：模型干活期间用户发的话，在**下一次模型调用之前**
  追加成一条 user 消息（见下节）。

### 缓存纪律（2026-10-24 核实四家文档）

**系统提示必须是整个会话不变的纯常量。** 前缀缓存按**字节**比前缀，而
`prompt_tokens` 就是账本：`messages[0]` 一变，后面全部历史按未命中计费
（DeepSeek 文档的例子 2：`A+B` → `A+C` 命中不了，要等第三次认出公共前缀）。
所以动态语境（播放头 / 选区 / 标注）只能加在**尾部**，且同一输入的拼装顺序固定。

其余会打碎前缀的动作，都是「必须付」的代价，别在上面做优化：
`maybeCompact`（历史被摘要替换）、`trimMessages`（硬裁剪）、400 后清空历史。
它们一旦发生，这一轮的命中率会掉到 0 —— 那是**真的**，不是显示 bug。

各家机制（细节与出处见 `docs/provider-matrix.md` §8）：

| 家 | 开启 | 上报字段 |
|---|---|---|
| DeepSeek | 自动（默认开） | `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` |
| 智谱 / Kimi / 通义 / OpenAI | 自动（隐式，无法关） | `prompt_tokens_details.cached_tokens` |
| Anthropic | **必须打 `cache_control` 断点** | `cache_read_input_tokens` / `cache_creation_input_tokens` |

Anthropic 的断点由 `protocol/anthropic.ts::markCacheBreakpoint` 打在**最后一个
user 回合的最后一个可缓存块**上（每轮往后移；旧消息字节不变，所以旧缓存仍然命中）。

命中率由 `llm/usage.ts` 归一（各家分母口径不同，直接混读会算出 >100%），
按**一轮所有请求**求和后在 `turn-end` 事件里上报；面板只在有数据时显示 ——
「没上报」与「命中 0%」是两件事，不要合并。

## 插话（模型干活时用户说话）

- 面板不阻塞输入：`agentState.send` 在 `busy` 时**入队**（`queued`，卡片可编辑 /
  撤销），session 在每次模型调用之前用 `takeInterjections()` 取走。
- 注入时机只有两处，都在 `session.send` 的循环里：**工具批 + 截图注入之后**
  （OpenAI 要求 `tool` 消息紧跟 `assistant.tool_calls`，夹在中间 = 400）、
  以及**模型这一步说完但用户还插了话时**（那就再请求一次，不结束本轮）。
- 注入的是普通 `role:'user'` 消息（带一行 `interjection` 说明）。**不要**把它塞进
  系统提示或改写历史：那是缓存杀手，而且模型会以为这是上一轮的旧话。
- 轮末还没送出去的（模型已收尾 / 步数用尽）由面板当**下一条消息**自动发出；
  用户主动按停时不发 —— 那时他多半是想改这句话。

## 模型运行时（`llm/`）

分层：`transport`（fetch / SSE 取帧 / 直连降级）→ `protocol/*`（请求体 · 鉴权 ·
流式归约）→ `session`（工具循环）→ `executor`（控制平面）。

- **协议有三种**：`openai`（Chat Completions）、`anthropic`（Messages）与 `gemini`
  （原生 `v1beta/models/{model}:streamGenerateContent?alt=sse`）。
  差异全部在 `providers/registry.ts` 的数据里，别在适配器里写
  `if (providerId === ...)` —— **`session.ts` 里一个 provider 分支都不许有**。
  `gemini` 原生端点必须原样回传 `thought: true` 与 `thoughtSignature`（`gemini-parts`）、
  思考参数走 `generationConfig.thinkingConfig`、工具 schema 清洗掉 Gemini 不认的键
  （`additionalProperties` / `$schema` / `default` / `const` / 数组型 `type`）。
- **一家可以有多种路由与模式**：`ModelRule.protocol / pathPrefix / endpointPath / stripPrefix / auth / query`
  让网关（Cloudflare AI Gateway、Microsoft Foundry / Azure）按模型前缀切协议、子路径、
  鉴权与查询串；`custom` 另支持在三种协议间切换。`resolveProviderDef(def, config)` 是
  派生有效定义的唯一入口，问「这个模型走哪条路」只问 `providers/routing.ts::protocolFor`
  （连带 `thinkingPolicyFor`）—— `transport.ts` 不许读 `def.protocol`。
- **结构化端点字段与双凭证**：资源级 / 网关类端点（Cloudflare / Microsoft Foundry / Azure）
  通过声明式 `endpointFields` / `endpointModes` 在「访问」页实时拼接 `baseUrl` 并展示预览，
  同时保留手动覆写完整 URL 的入口；标了 `secret: true` 的扩展字段（如 Cloudflare 的可选
  `upstreamApiKey`）在 `sessionOnly` 落盘时与 `apiKey` 一并剥离。
- **新增一家 = 注册表一条 + 一张 logo + 一个 i18n 键**；资源级端点（Azure /
  网关 / 自定义）把 `baseUrl` 留空并标 `baseUrlRequired: true`，由用户填。
  端点 / 思考形态 / 回传策略 / 方言 / 代理白名单 / UI 下拉全部由这条数据派生。
  自检：`tests/unit/agent-providers.test.ts` 的注册表守卫。
- **上游 `/models` 探测优先于 `models.dev` 与静态预设**：`providers/model-probe.ts`
  统一解析 OpenAI / Anthropic / Gemini / 裸数组响应（Gemini `/models` 剥掉 `alt=sse` 与
  `models/` 前缀，并按 `generateContent` 过滤）。`ui/agent/model-catalog.svelte.ts` 按
  `(providerId, baseUrl, protocol, endpointMode)` 缓存 6h；探测成功时不截断为 16 条（下拉可搜索），
  失败或未探测时回落到 `models.dev`（缓存 24h）+ 静态预设。新增一家必须在 `MODELS_DEV_SOURCE`
  或 `MODELS_DEV_UNMAPPED` 里登记，否则单测会红。
- **方言（`compat`）是数据，不是分支**：`maxTokensField` / `streamUsage` /
  `supportsReasoningEffort` / `requiresToolResultName` /
  `requiresAssistantAfterToolResult` / `temperature`。来源三层：默认 →
  **自填端点的** `detectCompat()` → `ProviderDef.compat` → `ModelRule.compat`
  （`providers/compat.ts`）。官方端点不做嗅探 —— 那里已经有实测结论。
  危害：多发一个端点不认的键（例如 `reasoning_effort`）= 400，而且只在
  「开了思考」的那一轮出现。
- **鉴权 / 端点 / 头部也是数据**：`AuthSpec`（`bearer` / `anthropic` /
  `{header, scheme}`）覆盖 Azure 的 `api-key`、Gemini 的 `x-goog-api-key` 与网关的
  `cf-aig-authorization`；`endpointPath` 支持 `{model}` 占位符，`query` 拼固定查询串
  （Azure 的 `api-version`、Gemini 的 `alt=sse`）；Cloudflare 可同时携带网关 Token 与
  按协议派生头的上游 `upstreamApiKey`；头部叠加顺序是适配器默认 → provider → model，
  值为 `null` 表示**删掉**同名头。解析点都在 `providers/endpoint.ts`。
- **厂商独有参数走 `body` / `extraBody`**，顺序 provider → model → 请求级；
  三者都空时**一个键都不加**（DeepSeek 的 golden 字节基线靠这个）。
  不要为了一个参数在适配器里开分支。
- **手写 SSE**（不引 SDK）：`delta.tool_calls[i].function.arguments` 是**分片**，
  按 `index` 累积再拼。Anthropic 的 `partial_json` / `signature` 同理，
  且 `signature` 是**追加到块上**而不是拼进正文；Gemini 的 `thoughtSignature` 随原 part 保留。
- **思考参数有六形态**（`thinking` / `enable_thinking`+`thinking_budget` /
  `reasoning_effort` / `reasoning.effort` / `thinking.budget_tokens` / `thinkingConfig`），
  翻译**只在** `providers/reasoning.ts::thinkingParamsFor`。UI 档位固定四档，
  不要把档位写成提示词。
- **「关不掉思考」是模型级的**（GLM 5.3 / MiniMax M3）：传 `disabled` 直接 400。
  写在 `ModelRule.alwaysThinking` 上，UI 据此隐藏「关闭」档。
- **思维链回传策略是 per-provider 的** `thinking.echo`：
  `required`（DeepSeek 带 tools 漏传 = 400、Anthropic 的 signature 与 Gemini 的
  `thoughtSignature` 必须原样）、`optional`、`never`（智谱明确不回传）。判据在适配器的
  `serializeMessages`，session 只管把 `reasoning_content` 与 `providerMeta` 写进历史。
- **`WireMessage` 是内部表示**，`providerMeta`（Anthropic 的 thinking 块、
  OpenRouter 的 `reasoning_details`、Gemini 的 `gemini-parts`）**绝不上线**，任何序列化器都要剥掉它。
- **图片只能出现在 user 消息**。不支持图片的模型（`ModelRule.noImages`）要
  **跳过注入**，否则模型会凭空描述画面。截图在工具轮结束后以一条 user 消息注入。
- **图片走 Files API 的 `file_id`，不走 base64**（`llm/files.ts`）。一张 640px 截图
  base64 是 1–3 MB，而它的信息量是 **1024 token** —— 环量 token、服务端卡 48 MiB
  字节，两者不是一回事。`llm/body-budget.ts` 是字节那一侧的防线（超 32 MiB 从最老的
  内联图开始换成文字）。`file` 块只发给声明了 `apis.files` 的提供商，其余降级成
  `[image]` 文字（**降级不是删除**：模型得知道这里本来有张图）。
- **附加 API（搜索 / 抓取 / 上传 / 余额）全在 `ProviderDef.apis`**，走
  `transport.providerFetch`（与对话同一条直连→代理）。裸 `fetch` 的后果是
  「对话正常、搜索永远不通」，且只在一部分宿主上出现。工具侧用
  `toolsFor({search, fetch})` 过滤 —— 没有这个端点的模型不该看见那个工具。
- **费用与余额不是「有没有数字」的问题，是「有没有数据」**：`llm/billing.ts` 是唯一
  价格表，峰谷按 **UTC+8** 判（读本机时区会整整差一倍），节假日表留空表示按高峰价
  计（偏高，不会少算）。没有价目数据的提供商，面板什么都不显示。
- `t` 是秒；工具表里帧号字段一律带 `Frame`。
- 传输：**先直连**，在收到第一个字节之前失败才切 `<proxyPath>/<providerId>/<端点>`。
  `preferProxy` 按 provider 记忆。已经吐过字之后**不重试**（会重放半截回答）。
  OpenAI 官方端点拒绝带 `Origin` 的请求，`transport.browserDirect: false` 只走代理。
  代理的转发目标取自注册表 —— 端点由用户填的 `custom`、`azure` 与 `cloudflare`
  通过 `x-artmatic-upstream` 带目标给 `/__llm` 代理；其中 `azure` 与 `cloudflare`
  受严格域名白名单限制（仅 `https:` 及各自官方域名），`/__llm` 同时保留查询串并
  透传 `x-goog-api-key` / `api-key` / `cf-aig-authorization`。
- **断线重连**（`transport.ts::shouldReconnect`）：`network` / `server` 且**一个字节
  都没收到**时，整轮候选路径（直连 + 代理）失败后再来，最多 4 次尝试、退避
  0.8 / 1.6 / 3.2 s、**无抖动**（单用户没有雪崩可防，随机只会让复现变难）。
  401 / 402 / 429 / 400 都不重试：那是上游给出的答复，重发一遍还是它。**超时也不重试** ——
  已经静默判死，再等一轮预算只是把卡死拉长。
  重试期间发一条 `notice`（`StreamHandlers.onRetry`），不写成 error —— 任务没死。
- **重连不许重新构造请求体**：`streamChat` 在进循环**之前** `JSON.stringify` 一次，
  所有尝试用的是**同一个字符串**。前缀缓存按字节比前缀，重连时改一个字段就是整段
  历史按未命中计费，而用户只看到「网络抖了一下」。
- **响应必须是 `text/event-stream`**：静态站点会把 `/__llm/*` 回落成 200 + HTML，
  没有这条守卫时表现为「一条空回答且没有任何错误」。
- **重复调用先引导、别掐断**：同一个「工具 + 参数」**连续**第 3 / 6 次把引导
  **附加在那条 tool 结果末尾**，第 12 次才判死。⚠️ 不能插 system 消息（DeepSeek
  带 tools 会 400，且坏历史会让之后每条都 400）。
  判据只数**连续**（`advanceStreak`）：插进别的工具、`ask_user`、用户插话或新一轮
  任务都立刻清零 —— `plugin_try` 那种「试一版看一眼再试一版」的反复调用是正常
  工作方式，累计计次会把它误报成死循环。
  `render_frame` / `frame_signature` 的判据额外带 `sceneVersion()`（内容版本 +
  播放头）——工程变了就是新问题，不该被「你调用过三次了」拦住。
- **400 自愈**：`bad-response + 400` 之后清空模型历史并提示。**上下文超限例外**
  （归 `context`）：那是装不下，不是历史被污染 —— 压缩，不要清空。
- `ask_user` 是 **appOnly** 工具：由 session 直接拦截并向 UI 要答案（`onAskUser`）。
  它一次可问最多 5 问（`questions[]`，每问可带 `options` 与必须属于选项之一的
  `recommended`；旧的单 `question` / `options` 写法继续兼容），归一化在纯模块
  `agent/ask-user.ts`。回执是 `{ answers: [{ question, answer }] }`；跳过由 UI
  写入固定文案（i18n `agent.ask.skipped`）。问答卡在等待期间**替代输入框位置**并
  隐藏输入框，结束后恢复原草稿。
- **上下文窗口按 `(provider, model)` 取**（`contextLimitOf`，从 32k 到 1M）；
  75% 时用同一个模型（不带 tools）把前半段压成交接说明，保留最近 8 条。
  硬裁剪兜底，**绝不能切在 assistant/tool 之间**。
- `AbortController` 贯穿请求；**超时是静默判据，不是总时长**（`transport.ts::silenceBudget`）：
  首字节之前等 `LLM_THINKING_MS`（15 min）—— 思考阶段可能一个字节都不发（没有 reasoning
  增量、没有 keep-alive，连头都押后），按「从发请求算起」计时必然把「想得久」判成卡死；
  流开始之后，两块数据之间静默 `LLM_IDLE_MS`（5 min）判死，每收到一块就续一次。
  **不设总时长上限**：长回答 + 长工具循环本来就可以跑很久，刹车是用户按停与子代理的墙钟。
- **挂起（`suspend-gate.ts`）与取消是两件事**：宿主换工程容器时关闸，会话在
  **每一次模型调用之前**停下等（工具一个都不执行 —— 工具写的是当前激活工程，
  那时它已经不是宿主了）。在飞的那个请求不打断：让它自然结束，已生成的回答不作废。
  闸门只认 `suspend` 选项，不认识工程与 UI；**父子共用一个实例**（子代理写的是同一份
  工程）。新增取帧 / 写库入口若发生在循环之外，也要自己过闸门 —— 否则「切走之后
  还在改工程」会静默发生。
- 步数默认 200、上限 2000（`MAX_STEPS` / `MAX_STEPS_LIMIT`）。
- **配置**：`agent-prefs.ts` 是纯函数层（迁移 / 解析），`agent-state.svelte.ts`
  只负责接到 `$state` 上。key / 模型 / 端点**按 provider 各存一份**，只覆盖与
  注册表不同的部分。Key 只存 `localStorage` 的 `artmatic.agent`，**不进
  `project.json`**；`sessionOnly` 在落盘时剥掉所有 key。

## 子代理（`llm/subagents.ts` + `llm/subagent-runner.ts`）

**子代理 = 第二个 `AgentSession`**，不是新写的循环。要改工具循环逻辑，先问「主代理
是不是也需要」—— 需要就改 `session.ts` 一处，**不要 fork 一份**。

- `SYSTEM_PROMPT` 有**四个**写入点（构造 / `clear()` / 压缩重建 / 400 自愈）。
  一律走 `this.sysPrompt`，漏一处的表现是「子代理某次 400 之后变回主代理的人格」，
  只在异常路径复现。
- **`tx` 是进程级单标志**（`control-plane.ts` 的 `txOpen/txOwner`）。子代理必须
  `tx: false`（父轮已持一笔，再开必然 conflict），它的写因此留在父的事务里 ——
  一次 Ctrl+Z 仍然撤整轮。父轮 `endTx` 之后子代理**降级为只读**（栅栏返回
  `tx-closed`），否则它的写会变成一笔笔独立撤销记录、撤不掉。
- **工具白名单闸门必须在 `execute` 之前、也在 `ask_user` 分支之前**。`TOOL_BY_NAME`
  是全集，光靠「schema 里没给」挡不住模型自己编一个名字；而 `ask_user` 与审批重放
  （`media_op` / `plugin_try` / `plugin_install`）**不经过 executor**。
- **预设 = 能力档位，不是任务类型**：`view`（只读）/ `modify`（只改片段内容）/
  `full`（父的工具面减掉几样）。任务由主代理写在 `task` 里。早先按任务分
  （勘察 / 画面审查 / 插件源码）的代价是「勘察」档拿不到渲染工具，模型只能反复采样
  `frame_signature` 的数值，最后交不出有用的结论 —— **三档都必须带渲染工具**，
  `needsImages` 也是三档都为真：看不了画面的子代理只会在数字里打转。
- **写权是预设的属性，不是 spawn 的参数**（旧的 `canWrite` 已删）。`modify` / `full`
  必须声明 scope：栅栏对没有 reservation 的子代理会拒掉每一笔写（`scope`），
  开机就拒比让它写一半更容易懂。
- **只能拿到与父不同、且不拆父地板的写工具**：`modify` 没有轨道 / 工程设置 / 素材 /
  段落 / 插件；`full` 有这些，但没有 `undo` / `redo` / 事务 / `load_scene` /
  `new_project` / `export` / 需要人工审批的（`plugin_try`、`plugin_install`、
  `media_op`）。撤销属于父轮，整文档替换会让父手里的 store 与上下文一起失效。
- **调制器要单独进 scope**（`modulators: []`）：`bind_modulator` / `set_modulator`
  的域是 `modulator:<id>`，只给 `clips` 会撞 `scope`。没有 id 的 `set_modulator`
  （新建）解析不出目标 = 父代理的活。
- **写栅栏是声明式 scope，不是锁**：spawn 时定死，运行期不变，冲突即 `conflict`，
  **不排队不重试**。父代理的隐式 claim 是「全域减去所有 reservation」，所以父也撞
  栅栏 —— 这才是「明确分开」。只读子代理 scope 为空、不占位（否则两个 `view`
  会互斥，并发上限形同虚设）。
- **新增写工具必须在 `WRITE_TARGETS` 登记域键**（`tests/unit/agent-subagents.test.ts`
  会枚举 `writes: true` 逐个断言）。漏一个走 fail-closed 兜底 `global`，而 `global`
  在父代理单干时是放行的 —— 「两个代理同时改同一个片段」不会有任何报错。
- `typo_*` 的 `clipId` **可省略 = 当前打开的那份文档**。省略时域键只能给空数组
  （不是 `global`）：父单干合法，有子代理在跑则拒绝。预设提示要求子代理显式传。
- **事件不透传**：`user` / `turn-end` / `context` / `error` 必须挡掉（会污染父的
  用户气泡、父轮费用、父的进度环、父的顶层错误）。`SessionEvent` 的 switch **没有
  穷尽检查**，加变体不会有编译错误，只会静默漏渲染。
- **`callId` 只在会话内唯一**，父子都从 `call_0` 起，必然撞号。子代理的工具卡按
  数组渲染，不进 `indexByCall`。
- **投递只有两条路**：父轮进行中在 loop 顶部 drain 收件箱（下一步调模型之前）；
  父轮已结束就排队，随用户下一次输入送出。**不在「模型没有 tool call → break」
  那个点注入** —— 那等于自动续轮。
- **并发上限 8**（`MAX_CONCURRENT_SUBAGENTS`）：工具描述与系统提示都明确告诉主代理，
  派活时按 8 个并行来分。`SUMMARY_MAX_CHARS = 20_000`（结果 summary 的上限），
  契约正文里的字数说明与常量同步。
- **子代理回传图片**：工具产出的每张图都经 `llm/image-store.ts::registerAgentImage`
  登记成持久化地址 `artmatic-image://<id>`（内容哈希，同图同址；字节写
  `<工程>/agent/images/<id>.png`，内存里留副本给本进程读取），地址写进工具回执 JSON
  的 `data.imageUrl`。子代理结果契约的 `images` 数组（或 summary 里的内联
  `![alt](artmatic-image://...)`）被 `parseSubagentResult` 收进 `SubagentResult.images`；
  投递时 runner 解析回图片本体，父会话既收到带地址的文本也收到图片（走
  `mediaParts` → 图片注入 / 事件）。只解析 `artmatic-image://`，不请求外部 URL。
- **禁轮询靠工具面**：只有 spawn / wait / cancel，没有状态查询，`wait_for_agent`
  也不带 timeout 参数。加任何一个「查进度」的入口，这条保证就没了。
  用户可见性是另一回事：抽屉里有「子代理」页签（`SubagentCard` 的第二个视图）。
- **墙钟 30 分钟**（`SUBAGENT_WALL_MS`）是上限不是预算；到点记 `timeout` 而不是
  `cancelled` —— 两者在卡片上是不同的话，混用等于让用户看不出为什么停了。
- **`detached` 的一次性任务**（轮末审查）：`silent` 里的 run 不发事件、不进收件箱，
  结果由调用方接走。它的 token 记在 `carry` 上，由下一次 `resetUsage()` **结转**到
  新一轮的账 —— 记进 `spent` 会被抹掉（审查发生在 `turn-end` 之后）。
- **取帧走离屏面，不许再 resize 可见 canvas**（`render/capture-surface.ts`）。
  早先每次取图都 `setExportSize` 把画布改成截图尺寸：那几百毫秒里预览是一张被
  CSS 拉大的小图，而 `ui_screenshot` 正好把这个窗口截下来发给模型。现在
  `Compositor.render` 从 `dst.w/h` 推导尺寸，`drawAndReadLocked` 优先走离屏、
  拿不到才回落到 `withPinnedSize`（headless / MCP）。**新增取帧入口必须过
  `serialView` 那条链** —— 并发交错的结果是**尺寸错误的图**，不报错。
- **`serialView` 不可重入（这把锁不是可重入锁）**：`viewChain` 记的是「上一次排队
  的整段任务」，在自己的段里再 `serialView` 一次，等的就是自己那段的结果 ⇒ 永久
  挂起。症状是「工具卡一直转、不报错、停止按钮也没反应，之后所有截图都不再返回」。
  已经在锁里的批量取帧（`renderSequence`）要调 `renderAndReadPinned`，并且**整批
  只 `withPinnedSize` 一次**（每格 pin → 还原 = 每格一次 canvas 重建 + 一次 DOM
  量测）。

## 笔记、计划与轮末审查

几样东西共用一条判据：**模型的失败是「忘了」和「局部最优」，不是「不会」**。

- **`<工程>/agent/project.md`（笔记）与 `plan.md`（计划）是过程，不是工程数据**：
  不进 `project.json`、不进撤销、不进 `.artmatic` 包（`project/agent-memo.ts`）。
  改它们不该让工程变脏，也不该抬 `SCHEMA_VERSION`。
- **`plan.md` 的 `## Shots` 是结构化分镜**：每镜一个 `### <start>–<end>s · <title>`
  标题（秒、结束开区间）+ `- hero:` / `- support:` / `- motion:` / `- text:` /
  `- handoff:` / `- intent:` 行。解析与改一镜的纯函数在 `memo.ts::planShots` /
  `activePlanShot` / `updatePlanShot`；**markdown 是唯一真源**，预览上的镜头卡
  （`ui/agent/PlanShotOverlay.svelte`）与计划弹窗都只读它、写回也走
  `updatePlanShot` → `writeAgentMemo`，不另存一份。新增字段键要同时改
  `PLAN_SHOT_FIELDS` 与提示词 / `plan_write` / 能力清单。
- **注入点在 user 消息尾部**（`session.memoText()`），不是系统提示：系统提示是整会话
  常量，改它等于让全部历史按未命中计费。去重靠**扫标记**（`[project memo — plan, rev X]`）
  而不是记账 —— 压缩与硬裁剪是唯一会让注入消失的两条路，扫描天然自愈。
- **计划提醒每 8 步一次**（`PLAN_REMINDER_STEPS`，只在还有 `- [ ]` 时发），位置在
  工具批 + 截图之后、插话之后。每次注入都是一次前缀断裂，给 3 会让缓存基本失效。
- **Wish / Edit 是唯一的自主度轴**（`agent/mode.ts`）：两档工具集完全相同，能对工程做的操作
  一样，差别只在提示词规定的「画面决定权归谁」——Wish 归 Agent，Edit 归用户。模式指令由
  `session.send(..., { mode })` 贴在本轮 **user 消息尾部**，按历史里最后一条 `[agent mode — X]`
  标签去重，切换模式时追加一条；**绝不进系统提示**（整会话常量是前缀缓存的前提）。
  `/plan` 与 `/goal` 命令已移除（`goal.ts` / `goal_done` 一并删掉）；`plan.md` 仍是 Wish 写分镜、
  Edit 对照计划的地方。Wish 的「假设了什么」只在**对已有工程做许愿式编辑 / 新增画面**时说明；
  从零构建不列假设，除非用户中途给出自己的意见。Wish 里若用户只有模糊想法，写计划阶段可以
  `ask_user` 对齐需求；完全放手则自主决定，不打扰。
- **轮末审查是独立上下文的只读子代理**（`agent/review.ts` + runner 的 `detached`，
  预设固定 `view`）：闸门七条（`shouldReview`），结论只产出一张卡，用户点「继续修」
  才回到主代理。审查失败**不留红字** —— 它是加分项，不是任务的一部分。

## 测试

- 纯逻辑（参数序列化 / 文档原语 / SSE / 裁剪 / 工具表）在 `tests/unit`。
- 需要真 GL 与页面状态的在 `tests/e2e/agent*.spec.ts`：用 `page.route` 伪造 SSE，
  不依赖真 Key；插件那条走真编译（坏着色器 → `compile-failed`）。
- 真 Key 冒烟脚本与日志放 `scratch/<日期>/`（已 gitignore），别提交。

- **`analyze_music` 写段落用 `Section.source = 'auto'`**：可选字段 + 缺省语义唯一 ⇒ 不抬
  `SCHEMA_VERSION`（先例是 `ClipBase.hidden`）。用户改过即转正。
