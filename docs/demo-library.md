# Demo Library：范例工程库 + Agent 无头沙盒

> 状态：**设计稿**（2026-12-17），未实现。
> 取代 `agent-harness-v2.md` 里的两处：`look_library`（感知层表与「Look library 与数值配方」）
> 与「代码路径：沙盒片段」。范例帧 + 数值配方 + 沙盒合并成一件东西。
> 约束真源：根 `AGENTS.md`（Agent 可达 · 一轮一笔撤销 · 内核与宿主解耦 · 工程真相在磁盘）
> 与 `src/agent/AGENTS.md`、`src/project/AGENTS.md`、`src/ui/AGENTS.md`。

**这份文档回答一个问题**：一批「用 Artmatic 自己渲出来的范例工程」怎么存、怎么给 Agent 看、
怎么给用户复用，以及它怎么顺带把 Agent 的沙盒做出来。

---

## 0. 结论

1. 库里每一条是一个**体积极小的真实工程**（`project.json`），不是一张图。
   范例帧、数值配方、可操作性三件事合成一件：能被打开就说明这套东西在当前 def 库里成立。
2. **Agent 走无头会话**：不建 tab、不进工程列表、不打断用户；看完立刻关。
   **用户走可见 tab**：点「载入演示」或画廊卡片 = 新开一个 tab，改完可另存为自定义范例。
3. 沙盒不是第二套控制平面，而是**一层路由**：控制平面本来就每次 `ctx.getStore()` 重新取，
   所以只要换掉 `ControlContext` 的解析结果，全部 130 多个工具就落在沙盒上，一行方法都不用改。
4. 旧的「演示工程」（`core/demo-project.ts`）并入库，成为默认条目；演示音频提升为**共享素材**。
5. 入库走 CLI，不做「浏览器直接写仓库」。

---

## 1. 现状坐标（已读源码核实）

| 事实 | 位置 |
|---|---|
| 多工程并存已有：每份打开的工程是一个 `OpenProject`（自带 `store` / `assets` / `view` / `playT` / `agentSessions` / `pluginPanels`），切换 = 换 `activeProjectId` | `src/ui/app-state.svelte.ts`、`src/ui/TopBar.svelte` |
| 渲染器只有一台：`createRenderCore(canvas, { getProject: () => this.store.project })` 读**当前激活**工程 | `src/ui/app-state.svelte.ts::createRenderServices` |
| 控制平面一次装配、每次重新取 store：`createControlPlane(ctx: ControlContext)` | `src/agent/control-plane.ts:1550`；`src/agent/AGENTS.md`「`getStore()` 每次重新取 —— 多工程下缓存它必然错」 |
| 事务记账是**控制平面单例**：`createControlPlane` 闭包里的 `txOpen` / `txOwner`（注释：`ProjectStore` 不暴露 `inTx`，只能在这里记账）；`beginTx` 已开即 `conflict`，`endTx` 用**当前** `ctx.getStore()` 去关 | `src/agent/control-plane.ts:1574`、`:4427`、`:4438` |
| 会话层每轮包一笔：`send()` 开头 `beginTx('session')`、结尾 `endTx('agent: turn', 'session')`；子代理 `tx: false`（写留在父事务里） | `src/agent/llm/session.ts:1139`、`:1754` |
| `beginTx` / `endTx` / `cancelTx` **本身是模型可调的工具**；写栅栏 `txState()` 读那两个标志 | `src/agent/llm/executor.ts:1213`、`src/agent/control-plane.ts:715` |
| 写前钩子：`beforeWrite()` = `ctx.stopTextEditing?.()` + `ctx.cancelPendingGesture()` + `needStore()`，被 30 多个写方法调用 | `src/agent/control-plane.ts:1646` |
| Agent 取帧的离屏面**必须共用主链的 `AlgoRuntime` 与 `SourceManager`**（注释：不能 new，否则有状态模拟每次从 0 重跑） | `src/render/capture-surface.ts` |
| `AssetStore` 可无目录句柄构造（空状态的占位工程就这么用）；`put(id, bytes, input, content?)` 登记内存字节，`mode` 默认 `bundled` | `src/project/asset-store.ts`、`src/ui/app-state.svelte.ts::createPlaceholder` |
| `ControlContext` 的可选接缝（`getCapture` / `getUiContext` / `getActiveTypoClipId` / `stopTextEditing` / `mediaPool` / `outlineText` / memo / `getLook` / `getLocalFonts` / `getThreeRuntime`），注释里已写「headless / MCP 那几条路没有 GL 装配」 | `src/agent/types.ts:1885` 起 |
| 离屏渲染有先例：三套缩略图渲染器各自 `createRenderCore(offscreenCanvas, …)` | `src/render/effect-thumb-renderer.ts`、`algo-thumb-renderer.ts`、`transition-thumb-renderer.ts` |
| 已有演示工程：24s @120BPM、六条视觉轨、零外部素材、三条自制（参数只写覆盖键 / 不用外部素材 / 层级顺序有讲究） | `src/core/demo-project.ts` |
| 演示音频已是独立模块：程序生成、无外部文件 | `src/audio/demo-audio.ts`（`DEMO_ASSET_ID = 'demo-song'`） |
| 演示素材登记与全局注册 | `src/ui/project-actions.ts`（`putGenerated`）、`src/app-boot.ts:177` |
| 演示工程的 i18n 与守卫 | `app.loadDemo` / `proj.newDemoFlash` / `tl.demo*`；`tests/unit/stack.test.ts` 盯 z 映射 |
| 感知拼图预算与缩略图索引 | `src/agent/shot-size.ts`（`sheetLayout`）、`src/assets/thumbnails.ts` |

---

## 2. 已定的决策

1. **Agent 无头，用户可见。** 同一份 demo 数据两条入口：Agent 的 `demo_open` 不碰 `appState.projects`；
   画廊卡片与「载入演示」开一个普通 tab。
2. **沙盒 = 路由层。** 包一层 `DemoAwareContext`：沙盒激活时 `getStore` / `getAssets` / `getRenderer` /
   `getCapture` / `getPlayT` / `setPlayT` / `getAudioBuffer` / `getMusicSampler` / `getThreeRuntime` 指向沙盒，
   其余（`getUiContext` / `getLook` / `getPlatformOs` / `getLocalFonts` / `listProjects` / 编辑器手势钩子）仍指向用户。
   沙盒没有编辑器，所以 `getActiveTypoClipId` 必须返回 null（否则省略 `clipId` 的排版工具会去用户工程里找片段）。
3. **沙盒不落盘、不进用户撤销栈、不碰用户的手势。** 沙盒 store 有自己的 `CommandStack`；
   路由层在沙盒激活时把 `stopTextEditing` / `cancelPendingGesture` 变成 no-op —— `beforeWrite()` 每次写都会调它们，
   而用户此刻可能在打字或拖拽，不该被打断。**会话事务与撤销永远绑用户工程**（见 §4.3）。
4. **沙盒渲染器单例，且是另起的一台 render core。** `CaptureSurface` 绑死主链的 `AlgoRuntime` 与 `SourceManager`，
   不能把主预览那一面借给沙盒（反馈历史、尺寸、`t` 对齐都会串）。所以沙盒 = `createRenderCore(offscreenCanvas)`
   （三套缩略图渲染器的同款做法），自带 `core.capture`；按 demo 换绑工程，并发子代理排队取帧（复用 `serialView` 锁）。
   不给每个会话开一台 —— WebGL 上下文数与显存都撑不住 8 个并发子代理。`demo_close` 要 `release()` 并整台丢弃。
5. **库里 JSON 是真源。** `createDemoProject()` 保留为生成器 + 守卫单测（断言库 JSON 与工厂输出一致），
   避免两份真相。
6. **体积不设预算**（分发形态是桌面壳）；只保留懒加载，50 个工程不进首屏包。
7. **素材**：立绘是项目自有 AI 生成素材；演示音频是程序生成。两者都作为**共享素材**登记，不进 `CREDITS.md` 的移植节。

---

## 3. 目录与数据形状

```
src/demo/
├── index.ts                 懒加载索引（import.meta.glob，非 eager）
├── shared/                  共享素材：固定 assetId + 字节来源（bundled bytes / 程序生成）
│   ├── mascot.*             看板娘立绘
│   └── demo-audio.ts        复用 src/audio/demo-audio.ts，登记为 demo-song
├── builtin-default/         旧的「演示工程」，schema 与其它条目一模一样
│   ├── demo.json
│   └── project.json
└── <id>/
    ├── demo.json            元数据
    └── project.json         工程本体
```

`demo.json`：

| 字段 | 说明 |
|---|---|
| `id` | kebab-case，与目录同名；文件名与索引的主键 |
| `title` / `description` | description 直接写「内容说明 / 成立依据 / 可以参考什么 / 失效条件」 |
| `when` | 情境（这张画面在片中的位置 / 任务）：`type-only` / `shape-only` / `footage-bg` / `footage-subject` / `title-card` / `lyrics-space` / `transition` / `color` / `rhythm` |
| `mood` | 气质（视觉 temperament，不是特效名）：`minimal` / `bold` / `graphic` / `editorial` / `classical` / `cinematic` / `dark` / `bright` / `energetic` / `retro` |
| `tags` | 可复用的具体技法（如 `weight-contrast` / `swiss-grid` / `camera-rotation` / `beat-cut`），禁止写 `bake` / `sim` / `realtime` 这类引擎名 |
| `palette` | 配色口径：`mono`（黑白控制变量）/ `color`（彩色） |
| `coverT` | 封面取帧时间（秒）；封面由脚本渲，不手截 |
| `assets` | 引用的共享素材 assetId 列表（加载时登记进该会话的 `AssetStore`） |
| `kind` | `builtin` / `user` |

**共享素材**是这套设计的关键：50 个 demo 用同一张立绘、同一条演示节拍，
所以 demo 的 `project.json` 里只出现 assetId，字节由 `shared/` 在加载时提供：每个会话 `new AssetStore()`（无目录句柄），
共享素材用 `put(id, bytes, input, content)` 登记，`content` 用 `contentOfBytes` 现场算。沙盒不落盘，所以不需要台账文件。
加载时 `declareSharedAssets()` 会把**全部**共享素材补进 `project.assets`（即使当前条目没引用它），
于是每个演示工程的媒体池共享同一套素材（看板娘与演示节拍都在）。

---

## 4. Agent 面

### 4.1 三个工具

| 工具 | 做什么 | 成本 |
|---|---|---|
| `demo_search({ q?, when?, mood?, palette?, tags?, page? })` | 回**文本索引**（id / title / when / mood / tags / palette / description）+ 全库可用筛选值 `facets`；别名与中英文自由词见 `src/demo/vocab.ts` | 约 1.5k token，零 GPU |
| `demo_open({ id })` | 开一个无头沙盒会话并把控制平面的目标切过去；同一时刻只允许一个 | 一次 `get_scene` 的量 |
| `demo_close()` | 拆掉沙盒，目标切回用户工程 | — |

两阶段是硬要求：50 个 demo 全开等于 50 次 `get_scene`，模型要么不开要么开爆。
封面联系表就是原来 look_library 想给的东西 —— 不需要单独的工具。

### 4.2 沙盒里被禁的操作

`saveProject` / `openProject` / `newProject` / `import_media` / `media_op` / `export` / 插件安装 /
写 memo 与 plan：一律 `ControlFailure`（`unsupported`），不静默成功。
**事务与撤销类（`begin_tx` / `end_tx` / `cancel_tx` / `undo` / `redo`）在沙盒激活时同样 `unsupported`** ——
否则模型在 demo 里按一次撤销，撤掉的是用户工程（见 §4.3）。
`listProjects` 仍列用户的工程，并标出当前沙盒。

### 4.3 事务与撤销（已核实，方案因此调整）

核实结果：会话层**每轮 `send()` 开头就 `beginTx('session')`、结尾才 `endTx`**（`session.ts:1139` / `:1754`），
所以**一轮里的每一次工具调用都发生在事务打开期间**；而记账是控制平面的**单例标志** `txOpen` / `txOwner`
（`control-plane.ts:1574`），`endTx` 用**当前** `ctx.getStore()` 去关。

⇒ 原方案写的「事务打开时拒绝 `demo_open`」等于**这个工具永远调不动**，作废。
⇒ 中途换 `getStore()` 的后果很具体：`beginTx` 打在旧 store 上、`endTx` 去关新 store，旧 store 的事务**悬空**
（`ui/AGENTS.md`：「绝不能让 `beginTx` 悬空，否则撤销栈整个错乱」），而 `txOpen` 已被清掉，再也关不掉。

**改用的做法：事务与撤销永远绑用户工程，沙盒不参与会话事务。**

- `ControlContext` 增加一个取「用户工程 store」的接缝（路由层同时暴露 `getStore()` = 当前目标、`getHomeStore()` = 用户工程）；
- 控制平面的 `beginTx` / `endTx` / `cancelTx` / `undo` / `redo` 一律走 home store —— 会话层每轮那对调用因此永远打在用户工程上；
- 沙盒激活时这五个工具对模型返回 `unsupported`（在 demo 里按撤销不该撤用户工程）；
- 沙盒上的写直接 `store.commit` 逐笔入沙盒自己的栈（沙盒无所谓撤销）；
- 沙盒期间不写用户工程，所以用户工程上仍是**一轮一笔撤销**。

### 4.4 登记（一次走完，缺一项模型就当它不存在）

- 纯函数层：`src/agent/demos/`（索引读取、匹配打分、条目类型），可单测；
- 控制平面方法 + `src/agent/tools.ts` + `mcp/tools.mjs` 两处工具表 + `tool-labels.ts` 显示名；
- `toolsets.ts::LOOK_TOOLS` 与 `mcp/toolsets.mjs` 的 look 名单（`tests/unit/agent-toolsets.test.ts` 守两端一致）；
- `get_capabilities()` 里列出条目索引（id / when / tags / 一行描述）—— 模型只信这张表；
- 子代理：沙盒会话是**会话级**的，`spawn_agent` 的 scope 与 `WRITE_TARGETS` 仍按用户工程算；
  子代理要开 demo 自己开（同一时刻一个，并发取帧排队）；
- 提示词：看完就关；不要在 demo 里做用户工程的事；要试参数可以试，但结论要搬回用户工程。

---

## 5. UI 面（用户）

- Rail 入口 → **画廊页**：自定义 / 内置两段、搜索框、筛选（when / mood / tags）、封面网格。
  做成与四个工程视图同级的视图（`display: none` 切换），**不卸载 `Preview`**（卸载 = 丢 WebGL 上下文）。
- 打开 = 新开一个 tab，用户工程原封不动。
- 内置 demo tab 不落盘：`dir: null`（既有状态）+ **关掉自动保存**（否则草稿会堆进 OPFS `drafts/`）+
  关闭时不弹「要保存吗」直接丢 + tab 上打「演示」标记。
- 内置条目不可删。新建自定义 demo = **空白工程（一空视觉轨 + 一空音频轨）+ 共享媒体池**，
  不复制当前工程、也不隐藏内置条目；落盘到用户选的范例目录后刷新仍在画廊里。
  「隐藏」仍只是可丢弃的 UI 偏好，存 IndexedDB。
- 自定义 demo 必须落盘（工程真相在磁盘）：首次另存时让用户选一个「演示工程」目录，之后记住。
- 「载入演示」指向 `builtin-default` 条目。

---

## 6. 旧演示工程的并入（逐处）

| 现在 | 之后 |
|---|---|
| `core/demo-project.ts::createDemoProject()` | 保留为生成器；`builtin-default/project.json` 由脚本导出，单测断言二者等价 |
| `audio/demo-audio.ts`（`demo-song`） | 提升为共享素材：多个 demo 引用同一 assetId，加载时 `renderDemoAudio()` 现场生成 |
| `app-boot.ts` 全局注册 demo buffer | 保留（默认条目仍需要）；按需生成可选 |
| `project-actions.ts::putGenerated(DEMO_ASSET_ID)` | 走共享素材登记，UI 路径与沙盒路径共用 |
| i18n `app.loadDemo` / `proj.newDemoFlash` / `tl.demo*` | 文案不动；入口指向库条目 |
| `tests/unit/stack.test.ts` 盯 z 映射 | 改成读库 JSON（或断言与工厂等价），守卫不能弱 |

默认条目保留它的三条自制（参数只写覆盖键 / 零外部素材 / 层级顺序）：它同时是**全通路冒烟测试**，
不只是范例 —— 任何一条通路断了都能立刻看见。

---

## 7. 入库管线（开发者）

`cli/main.ts` 已有 `new` / `validate` / `clip add` / `diff` / `render`，以及 `demo add <源工程目录> [--id ID] [--force]`：

1. 读一个导出的工程目录 → 迁移 + 校验后规范化进 `src/demo/<id>/`（只写 `project.json` 与 `demo.json`，不复制 `assets/` / `thumbs/` / `agent/` / `session.json`）；
2. 跑 `validateProject` + 素材白名单（只允许 `src/demo/shared` 里的共享素材或零素材；引用未知素材直接失败）；
3. 元数据先按 `src/demo/vocab.ts` 的词表归一化：`when` / `mood` / `palette` 必须是词表值或中英文别名，未知值直接失败；`tags` 也走技法别名归一化；`assets` 取工程素材表里实际声明的共享素材 id；
4. 索引由 `import.meta.glob` 自动发现，不手改。封面目前只记 `coverT`（按 `coverT` 渲封面的管线尚未接入）。

**不做**浏览器内「开发者模式直接写仓库」：要句柄、权限与路径规则，收益只是省一次命令行。

---

## 8. 复用（跨工程拷贝）

第一版：**打开看明白 → 自己在工程里重建**，或只做整轨 / 整片段的粗粒度拷贝。
真正的难点是素材 id 重映射（共享立绘 → 用户工程台账里一条新素材，指纹机制 `fp1:<size>:<sha>` 可借）、
排版文档、three 代码、色板引用、镜头关键帧。
**待核实**：UI 里是否已有跨 tab 复制 / 粘贴片段 —— 有的话复用会便宜一大半。

---

## 9. 风险与未决

- **已核实（2026-12-18）**：`AssetStore` 可无句柄构造、`put(bytes)` 即可（§3）；`CaptureSurface` **不能**与主链分离，
  沙盒要另起一台 render core（§2.4）；会话事务是每轮包一次 + 控制平面单例记账 ⇒ 事务方法必须绑用户工程、
  「事务打开时拒绝切换」会让 `demo_open` 永远调不动（§4.3）；`beforeWrite()` 在 `control-plane.ts:1646`，
  沙盒里靠路由层把两个手势钩子变 no-op（§2.3）。
- **仍待核实**：`serialView` 锁的粒度（沙盒与主预览各一台 capture 时是否仍串行）；`AssetStore.readAll()` 在 `bytes` 源下的行为；
  UI 里是否已有跨 tab 复制 / 粘贴片段。
- **显存**：沙盒离屏渲染器与主预览同时占显存；时间类 / 反馈类特效的预热在沙盒里也要做。
- **会话状态归属**：Agent 的会话历史、note、plan 属于用户工程 —— 沙盒里读不到是对的，但提示词要说明。
- **信任模型**：沙盒里的 three 片段与插件沿用现有规则（不执行包里的插件）；沙盒不写盘所以风险面更小。
- **锚定风险**：范例都是同一套素材与配色时，模型会向它收敛。库里要有意铺开（黑白控制变量的条目在
  description 里写明「配色为控制变量」），彩色条目不低于四分之一。
- **评测**：先做 8–10 个条目覆盖 4 个情境，拿两三个许愿任务做 A/B（开 demo 前后产出有没有变好），
  再铺开到 50。分数没动的方向就停。

---

## 10. 分期

| 期 | 交付 | 验证 |
|---|---|---|
| P0 | `src/demo/` 索引 + 1 个条目 + 共享素材 + `DemoAwareContext`（含 home store 接缝）+ 离屏 render core + `demo_search` / `demo_open` / `demo_close` | 单测（路由、沙盒写不落盘、事务不悬空、沙盒里撤销类工具被拒）；E2E：开 demo 改参数渲一帧，用户工程零变化、撤销栈无悬空事务 |
| P1 | 默认演示并入 + 演示音频提升为共享素材 | `stack.test.ts` 守卫不弱；「载入演示」照常 |
| P2 | 画廊页 + 自定义 demo 落盘 + 隐藏与副本 + tab 标记 | E2E：内置 tab 关闭不弹保存、不产生草稿；另存后能再打开 |
| P3 | CLI `demo add` + 封面生成 | 脚本往返一次；索引与目录对齐的守卫 |
| P4 | 复用（整轨 / 整片段拷贝 + 素材重映射） | 拷贝后素材不缺失、撤销一笔 |

---

## 11. 被否决的方案（留档）

| 方案 | 否决依据 |
|---|---|
| 范例帧图片库 + 3–5 行说明（look library 原方案） | 图片无法操作、无法保证可实现、会随 def 库漂；同一件事用工程表达更强 |
| Agent 开 demo 时占用一个可见 tab | 打断用户：切 tab 会挂起 Agent 任务（`TopBar.svelte` 的注释），且用户会以为自己在改工程 |
| 每个沙盒会话一台渲染器 | 8 个并发子代理 = 8 个 WebGL 上下文 + 8 套纹理池 |
| 独立沙盒 store + 第二套控制平面方法 | 控制平面已经每次 `getStore()` 重新取，路由层足够 |
| 浏览器内开发者模式直接写 `src/demo/` | 句柄 / 权限 / 路径规则换来的只是省一次命令行 |
| 范例里放外部版权素材 | 库随应用分发；只允许共享素材与零素材 |
