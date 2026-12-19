# src/ui/ —— Svelte 界面层

组件 + 控件库（`controls/`）+ 主题与偏好状态。
**时间轴本体是 Canvas2D 自绘，框架只管面板。**

**何时读我**：改 `ui/**`（`ui/typography/**` 与 `ui/ribbon/**` 另有三级文件，见下）；
动抽屉 / 工具栏 / 媒体池 / 剪贴板粘贴 / 设计 token / 选择器；
或遇到「改了 store、界面不动」这类问题时。

相关：`src/ui/typography/AGENTS.md`（排版编辑器）、`src/timeline/AGENTS.md`（时间轴手势与重绘）、
`src/i18n/AGENTS.md`（一切文案）、根 `AGENTS.md`。

---

## 顶栏选项卡是**工程**

一个网页里可以同时开多份工程。`OpenProject` 承载所有「跟这一份工程走」的状态：
`store` / `assets` / `view` / `dir` / `savedDocVersion` / `playT` / `selectedClipId`。
**切换工程 = 换一个 `activeProjectId`**，不是把一堆散落状态逐个同步一遍（后者每加一个
工程级状态就多一个漏同步的机会）。

- 脏圆点读的是 **`savedDocVersion !== store.docVersion`**（内容版本），不是 `version`
  （重绘信号）。拖动播放头 / 选中片段 / 视频取帧都不该让工程变脏。
- 「演示」徽标看 `OpenProject.demo` 是否非空；它只表达**来源**（内置 / 自定义 /
  主界面「载入演示」的副本），所以任何入口打开都要带上：自定义演示由打开目录时读
  `demo.json` 识别，不依赖画廊传递。**不落盘 / 禁保存等策略只看 `kind === 'builtin'`**，
  别把可保存的演示副本也套上这套策略。
- `playT` / 选中集 / `view` 是**会话状态**：改了不算工程内容，但会经
  `appState.onSessionChange` 落进 `<工程>/session.json`，下次打开回到原处。
  写 `view` 走 `setProjectView()`、写选中走 `writeSelection()` —— 绕过它们就记不住。

- `appState.store` 与 `appState.assets` 是 **getter**，永远指向当前前台那份 ——
  所有写库代码本来就写 `appState.store.xxx`，所以调用点一行都不用改。
  **代价是一条纪律：`const store = appState.store` 之后不能跨越工程切换**，需要跨就重新取。
- 每份工程有自己的 `AssetStore`（`createAssetStore()`）。**任何地方都不许再 import 模块级
  素材仓**（已经没有那个单例，编译期强制）。共用一份的后果不是「看起来不对」，是数据损坏：
  保存 A 时会把 B 导入的素材一起写进 A 的台账。
- **切换工程的顺序不能改**：
  ```
  if (playing) pause()       ← 必须最先：pause 把播放位置写回「当前工程」，
                               而 getter 在改完 id 之后就指向新工程了
  pendingGestureCancel?.()   ← 绝不能让 beginTx 悬空，否则撤销栈整个错乱
  activeProjectId = id
  subscribeActive()          ← version 是 per-工程的，必须换订阅
  refreshPreview()           ← 两份工程分辨率可能不同，必须重同步显示尺寸
  player?.stop()             ← 音频位置属于上一份工程
  ```
- **新建 / 打开 = 再开一份**（`appState.adoptProject()`），不是替换。装配顺序是
  「**先把素材读进来，再登记**」—— 读盘失败时不会在顶栏留下一个半成品 tab。
  因此加号**不需要脏检查**（它不覆盖任何东西）。
- **关闭**：`closeProject(id, { force })` 返回 `'ok' | 'dirty' | 'missing'`。脏的返回 `'dirty'`
  由 UI 弹 `ConfirmDialog`，确认后才带 `force` 再调一次。**不是拒绝** —— 拒绝等于死胡同
  （关不掉，又不知道下一步干什么）。确认框要说清后果是**丢失**，并带一个「保存并退出」
  （`ConfirmDialog` 的 `extraLabel` / `onextra`）：先按 id 保存那份工程（`saveProjectById`，
  没目录时走另存为），成功才带 `force` 关；目录选择失败或保存失败时选项卡保留。
- **工程列表允许为空**。`appState.hasProject` 是唯一判据；空集时 `activeProject` 回落到一个
  **丢弃用的 `placeholder` 空白工程**，既不是抛错也不是「自动补一份新的」（后者正是
  「关掉空工程看起来没反应」的根因）。空界面（`ui/EmptyState.svelte`）仍是一层
  `position: fixed` 的覆盖层，**只有 `.page`（主界面那一格）挂 `inert`**。
  > ⚠️ **主界面（尤其 `<canvas>`）绝不能在空状态下卸载** —— WebGL 上下文会永久失效。
  > 并且 `appState.tick()` 在无工程时直接返回（否则背后那台渲染器一直按占位工程出帧）。
- **首页只盖内容区（`left/top/bottom` 让开 `--rail-w` / `--topbar-h` / `--statusbar-h`）。**
  顶栏 / 窄侧栏 / 底栏在零工程时**照样可见、且有一部分照样可点**：`inert` 只加在
  `.page` 上，不是整条 shell。零工程时 rail 分两类 ——
  - **可用**：关于（logo）/ 快捷键 / 设置 / 试炼场 / 明暗 / 工程面板。它们属于应用本身，
    与「有没有工程」无关；封死的代价是「换个主题得先建一份工程」。
  - **禁用**（`disabled`，不是隐藏）：保存 / 媒体池 / 插件 / 导出 / Agent。它们全都要
    一份真工程，占位工程写进去等于无声丢掉。**禁用态必须既有可机读的 `disabled`、
    又有看得见的弱化**（`controls.css` 的 `.ic-btn:disabled`：`--btn-disabled` 色 + 0.42
    不透明度，且压过 `aria-pressed` 的激活色）。
  工程面板在零工程时会自己收窄成「操作 + 最近」两页（概览 / 清理描述的是当前工程），
  操作里「另存为 / 打包」两条也禁用；设置面板同理隐藏「当前工程」页。
  对应地，TopBar 在无工程时不画选项卡与「+」，StatusBar 不画工程名 / 提示 / 帧率。

  首页内容只有两件事：左侧品牌（含 `v{__APP_VERSION__}` 与 GitHub / Bilibili 外链）、
  右侧「新建工程」（弹窗：名称 / 比例 / 分辨率 / 帧率）+「最近的工程」。**导入工程与
  载入演示不在这一页**（rail 的工程面板里一直有），首页也不再有任何说明文案。
  - 背景是 `src/assets/home/{light,dark}.png`（**无渐变遮罩**那份）+ CSS `linear-gradient`
    压深顶部：位图里的渐变经 WebP 压缩会出色阶跳变，看起来像裁切断层。背景层只做
    `translate3d` 位移，不做缩放 / 透视。
  - 封面卡 `ui/home/RecentTile.svelte`：这一页**不受**下面「微动效只动 opacity」那条约束
    （它不出画面），指针位置驱动一点透视旋转 + 高光；`theme.motionEnabled` 与
    `prefers-reduced-motion` 都会整个关掉。没有封面时用 `Brand mono`（单色水印）——
    彩色标记会跟左侧大 logo 抢视线。
  - 最近工程的右键菜单定义在 `ui/recent-menu.ts`（首页与工程面板共用一份，三条动作
    不许各写一遍）。**菜单要放进它所属的那个层叠上下文**：`.home` 是 `--z-modal`，
    菜单的 `--z-menu` 放在它外面会被整层盖住（能看见、点不动）；工程面板里的那份必须
    放进 `Modal` 内部 —— Modal 被 portal 到 body，`#app` 里的浮层同样被它盖住。
  - 外链走 `ui/external-link.ts`：桌面壳交给系统浏览器（`platform.shell.openExternal`，
    preload → `artmatic:openExternal`，主进程只放行 http/https），浏览器走 `window.open`。
    **不要**只写 `target="_blank"` —— 壳里会开出一个没有菜单的外站窗口。图标走
    `ui/home/SocialMark.svelte`（内联 SVG + `fill: currentColor`）。
- **关页面 / F5 要拦**：`beforeunload` 判据是 `anyDirty`（**任何一份**脏就拦，因为关页面会
  把**所有**打开的工程一起丢掉）。弹**浏览器自己的**确认框 —— 页面内伪造一个会撒谎，
  它挡不住真正的离开。
- 排版视图是**工程内部的第二个视图**（`OpenProject.view`），不是 modal、也不是新 tab。
  时间轴视图**常驻且永不卸载**（卸载 `Preview` 的 `<canvas>` 会丢 WebGL 上下文，且无法恢复），
  所以切视图只是 `display:none` + `appState.tick()` 早退。
- 工程 tab 里可能同时有「回到时间轴」与「关闭工程」两个动作，所以前者用 `arrow-left`
  （`project-tab-timeline-N`），后者用 `x`（`project-tab-close-N`）—— 两个 `×` 会让人分不清。
- **用词约定**：Artmatic 产出的那个目录一律叫「**工程**」，不叫「项目」。
  「项目」只用于指代**这个软件本身**。代码标识符仍是 `project` / `Project`。

---

## Agent 抽屉的子代理入口（`ui/agent/SubagentDock.svelte`）

**没有「对话 / 子代理」页签**：主聊天流始终是唯一挂载的 `.stream`（`bind:this` 与自动跟随
滚动挂在它上面，卸载会让 `scroller` 变 null）。有子代理时，输入框上方悬浮一个 `bot` 图标
的胶囊按钮「子代理 N」（`agent-subagent-fab`），点击开关浮窗：

- 多子代理浮窗里显示列表（每行 `bot-check` 图标 + 档位胶囊 + 任务摘要 + chevron，
  `agent-subagent-list`）；点某一行会让**整个抽屉**切到该子代理界面
  （`agent-subagent-view`）：主聊天 `.stream` 只加 `.hidden` 不卸载（保留 scroller 绑定与
  滚动位置），最开头是「主代理」任务（`agent-subagent-task`），下面按序展示完整过程
  （`agent-state` 把里层 `reasoning` 增量合并进 `subagent.tools` 时间线，与工具调用 / 图片 /
  通知同槽）与结论；输入框换成底部「返回主代理」条（`agent-subagent-back`），悬浮入口与
  输入框在子代理视图里不渲染。返回时只是 `viewingId = null`。
- 主聊天流里仍保留 `SubagentCard`（表示「派生了子代理」），展开体与子代理界面共用
  `SubagentTimeline`；`subagent.tools` 是唯一的转录数组，别另存第二份。
- 列表浮窗是绝对定位在抽屉内的层（`bottom = composerH + 10`），不是第二个 `{#if}` 视图；
  样式遵守零阴影零渐变，靠 border + surface 分层。
- **空状态不是欢迎语**：中间是品牌字标（`Brand variant="word"` + Outfit 400 的 `Harness`）与 Wish / Edit 两档开关
  （Lucide `sparkles` / `pen-line`，激活项展开成胶囊、未激活项收成圆钮的平滑切换，下方一行
  模式说明），未配置 Key 时保留「去设置」入口。模式存在 `AgentPrefs.mode`（localStorage，
  默认 Wish），随每条消息传给 session 作为提示词指令，**不改变工具集**。`/plan` 与 `/goal`
  斜杠命令已移除，只剩 `/compact`。
- 计划弹窗挂在**根级**（`App.svelte`，与 Agent 设置/历史同级）：抽屉是层叠上下文，
  挂进去会被右侧检查器盖住遮罩。入口在**抽屉标题栏**那一排图标里（不是顶栏：它属于
  「这个 Agent 的工作」，不属于「这份工程」），且**只在有计划时出现** —— 平时点开
  总是空弹窗的按钮是噪声。
- **流式性能纪律**：`agent-state` 把 assistant / reasoning 增量攒到 rAF 一帧一次提交
  （普通字段缓冲，不是每个 token 重建 messages 数组）；`AgentDrawer` 在 `busy` 期间对
  最后一条助手消息渲染纯文本（`.streaming`，`white-space: pre-wrap`），完成才
  `renderMarkdown` 一次。自动跟随只在 `stick` 时写 `scrollTop`。
  消息图片一律走 `AgentImage.svelte`（base64 → Blob objectURL、`loading="lazy"` /
  `decoding="async"`、销毁时 revoke、CSS 封顶显示高度），不要把 `data:` URL 直接塞进
  `<img src>`。`.cv`（非最后一条消息）上有 `content-visibility:auto` 跳过屏外消息的布局绘制；
  **不要加在流式最后一条上** —— 它常比视口高，会被按固有尺寸估高导致贴底滚动失效。
- 弹窗宽度用 `tall`（760px）不用 `split`（1080px）：那是**一篇文档**，行宽超过 90 字
  之后阅读速度就掉了。默认渲染 markdown（复用 `agent/markdown.ts`），点「编辑」才
  换成源码 textarea。
- `Modal` 的 `flushBody` 是 **flex 行**：自绘 body 必须 `flex: 1; width: 100%`。
  漏了这两行，内容是**按宽度收缩**的 —— 读模式被长段落撑着看不出来，编辑模式
  （textarea 默认 `cols=20`）一眼就露。
- 思考块只在**最后一条且模型在跑**时展开（`ReasoningBlock` 的 `active`），被下一条
  消息顶掉就收起。用户手动开合过的块（`touched`）不再自动变。

## 设计 Token 与视觉

- **唯一真源是 `src/ui/tokens.ts`**（纯数据 + 纯函数，不碰 DOM），由 `theme-apply.ts` 写成
  `:root` 的内联自定义属性，`theme.svelte.ts` 管运行时态（亮暗 + 品牌色 + 自定义 hex）。
  **`app.css` 没有也不该有 `:root` 变量块** —— 时间轴是 Canvas2D 自绘，`ctx.fillStyle`
  写不了 `var(--x)`，只写 CSS 必然在 TS 侧养出一份同值的影子副本（改漏就是「面板变了、
  网格没变」这种极难定位的偏色）。Canvas 走 `canvasPalette(spec)`。
- **字体栈也只有一份**：`tokens.ts` 的 `FONT_UI`（`--font-ui`，`html, body` 用它）与
  `FONT_MONO`（`--font-mono`，时间码 / id / 代码 / 标尺刻度）。组件 CSS 一律写
  `var(--font-mono)`，**不许再写族名**：`ctx.font` 读不到 var()，Canvas 只能从 TS 取，
  两处各写一份是必然漂的形态。`@font-face` 在 `app.css`，族名是**别名**
  `Artmatic UI`（Sarasa Gothic SC）/ `Artmatic Mono`（JetBrains Mono），字体文件在
  `public/fonts/`。**别名不许改回真名**：排版文档存的就是族名，真名会让界面那份
  @font-face 盖过用户本机字体，13 MB 的 CJK 就被内联进每次排版捕获（20 → 514 ms/帧）。
  **也别把界面字体换成等宽那套** —— 全界面会变成终端，中英混排的字宽也对不齐。
- **四层**：primitive（`--p-*`，只描述值）→ semantic（`--surface-*`，描述用途，不含颜色词）
  → component（`--btn-*`，值必须是 `SemanticKey`，写错层直接编译报错）
  → **content**（`--clip-*`，数据类别色，随亮暗变但**永不随品牌变** ——
  它编码的是「这是哪类数据」，不是界面角色）。
- **外观是四套，不是两套**（`THEME_MODES`：`light` / `dark` / `gray` / `contrast`）。
  **rail 的明暗按钮只切 light↔dark**，灰与高对比度**只能**从设置→外观里选
  （`theme.toggleMode()` 从这两套按下去 = 回亮色，图标与结果一致）。
  「亮底还是暗底」一律读 `theme.family` / `themeFamily(mode)`，**不要写
  `mode === 'light'`** —— logo 墨色、Canvas 网格、原生 `color-scheme`、强调色
  的钳制方向都靠它，而写死两态的地方加模式时不会报错。
- **灰色模式有两层底色**：深色 chrome（面板 #525252 + 白字）与**纸面**
  （Modal / 菜单 / 下拉 / Ribbon / 曲线编辑器 = #BDBDBD + 黑字，定位是 Office /
  Unity 那种「长时间盯着看」的一档）。纸面**不是 surface 的某一档**，而是整块
  反相的上下文：容器挂 `data-paper`，`theme-apply.ts` 注入的 `[data-paper]` 规则
  把 semantic 与 component 变量整体重指向 `--paper-*`（规则文本由
  `tokens.paperScopeRule()` 从同一张表生成，**不要手写进 CSS**）。
  于是组件 CSS 照旧写 `var(--text-primary)`，**不要为主题写分支**；新增浮层时
  判据只有一条：它是「叠在面板之上的弹层」就挂 `data-paper`（亮 / 暗 / 高对比度
  下这个属性是空操作）。
- **component 层的值是 `var(--semantic)` 引用**，不是展开后的字面色：自定义属性
  的 var() 在**声明它的元素**上就替换完了，写死颜色的话纸面覆盖追不到
  `--menu-bg`。有单测钉着这条。
- **高对比度模式的分类只靠边框颜色**：表面全 #000、正文全 #FFF；
  `border` 白（结构分隔）、`border-control` 青（按钮 / 输入框 / 下拉 / 数字框）、
  `border-icon` 青（纯图标按钮**只有这一档**有边框，其余三套是 `transparent`，
  对应「图标按钮永远无框」那条纪律的唯一例外）。hover / active 允许离开纯黑
  —— 否则「这里能点」没有任何反馈。Ribbon 的按钮共用 `--ribbon-btn-border`。
  Tab 条与菜单项这类「条状 / 列表里的项」不另加边框：它们已经被所在容器的
  一条边框界定，逐项描边会把面板变成表格。
- **生成器默认色（`#3a6ea5` 之类）不是 token**，那是 Project 文档内容（schema 字段）。
  Inspector 里颜色控件的**外观**走 component 层，**值**走内容。
- **z 刻度（`tokens.ts` 的 `z-*`）有个非显然的约束：抽屉（`z-drawer`）必须比
  时间轴内部那一整套（`z-grid`..`z-ruler`，0..5）都大。** 抽屉是**层叠上下文**，
  从它里面打开的 modal（特效选择器）会被困在那一层：backdrop 写的是
  `--z-modal`（150）也没用，只要抽屉比时间轴内部刻度低，**ruler（5）与播放头（4）
  就会盖到 modal 上面**。实际表现是「选择器开着，缩略图上横着一条白色标尺 +
  一根播放头」—— 排查时盯着时间轴的 z 看是找不到的，问题在 modal 被关得太低。
  规则：**根上下文里除 modal/tooltip 之外的 z 都必须 < `z-drawer`**
  （工具栏 3、底栏 2、时间轴内部 ≤5）。守卫在 `tests/e2e/modal-layering.spec.ts`。
- **视觉纪律**：零阴影零渐变，层次只靠 surface-0→3 的纯色深度 + 1px 实线；圆角 4/6px；
  **唯一例外是 `--shadow-float`**（只给根级浮动面板：曲线编辑器与插件浮窗 —— 它们没有
  布局槽位，纯边框与背景分不开）；
  纯图标按钮永远 `background: transparent`，hover 只改图标颜色；主题色只出现在
  **选中 / 激活、焦点环、播放头、底栏数字**这几处。默认**亮色**。
- **密度**：轨道行高 28px、标尺 24px、字号阶梯只有 10/11/12。数值在 `tokens.ts` 的
  `DENSITY`，CSS 与 Canvas 数学（`timeline/view-model.ts`）都从它取，不许各写一份。
- **界面微动效**：基准只在 `tokens.ts` 的 `MOTION`，经 `resolveMotionTokens()` 与
  `theme-apply.ts::applyMotion()` 下发 `--motion-*`；组件**不许自己写时长**。
  只动 opacity、颜色，以及弹层自身不超过 2px 的位移；全部严格小于 200ms，不做退场等待
  （关闭、焦点恢复、快捷键与 `modalDepth` 清理必须立即完成）。
  Modal 只做透明度，**绝不能在遮罩或浮层祖先上加 transform / filter / backdrop-filter**
  （会改变内部 fixed Select 的包含块）。系统 `prefers-reduced-motion: reduce` 永远优先于
  应用内开关；降级只定向到本轮的界面控件，不用全局 `*`，以免误伤排版文档动画。
  开关与三档速度属于外观偏好（`theme.svelte.ts`，与 `fontScale` 同一存储），设置在
  「外观」页；加载/思考态与 Mascot 不参与速度倍率。

---

## 键盘与焦点（`focus.ts` / `focus-panels.ts`）

这一层的目标只有一个：**Space 永远播放，Tab 永远能走到想去的地方**。它坏掉时
界面看起来完全正常，只有用键盘的人会撞上，所以 `tests/e2e/focus.spec.ts` 里的
每条断言都是必需的。

- **Space 的归属**：自研控件（下拉 / 滑杆 / 勾选框，靠 `data-exempt` 或 role 识别）
  仍然自己吃 Space；**原生按钮与 `role="button"` 不再吃** —— 按钮的激活键还有
  Enter（片段这类 `role=button` 的元素自己处理 Enter）。⚠️ 原生按钮的激活发生在
  **keyup**，只在 keydown 上 `preventDefault()` 在 Chrome 里会漏成「播放 + 点了按钮」
  双触发，所以 `App.svelte` 记了 `spaceTaken` 并在 keyup 上再拦一次。别删那个 keyup。
- **Esc 是「逃离焦点」的第一层**：`focus-panels.ts::releaseFocusOnEscape` 必须排在
  全局快捷键的 `isExempt` **之前**（文本框命中豁免就整段早退，而离开输入框正是要做的
  事）。控件自己处理 Esc 时会 `preventDefault`（数字框取消输入、搜索框清空查询），
  那种情况一律让路。所以覆盖层 / 页面级 Esc 的语义是「逐层退出」，不要指望一次就关页面。
- **面板 = 带 `data-focus-panel` 的容器**（时间轴 / 左抽屉 / 右侧检查器）。`Shift+1…6`
  打开或跳转、`Ctrl+Shift+.` 在**在场**面板间轮询、聚焦后 Tab 在面板内回绕。
  面板模式下 Tab 被接管，`Esc` 是那个出口；默认浏览（鼠标点完再 Tab）完全不受影响。
  新增面板只做两件事：容器加属性、`FOCUS_PANELS` 里加一条（编号即轮询顺序）。
- **高亮线是纯 CSS**（`[data-focus-panel]:focus-within` 的 inset box-shadow）：
  不要用 JS 状态记「哪个面板有焦点」—— 那会出现状态与实际焦点不一致的假高亮。
- **焦点环一律画在内侧**（`outline-offset: -2px`）。界面里到处是 `overflow: hidden`
  的容器，向外画的环会被裁掉半圈（看起来像渲染坏了）。自研控件把内部 input 的
  outline 关掉之后，必须由容器用 `:focus-within` + inset 环接手：`.sel` / `.num` /
  `.txt` 三处是既有实现，新控件照抄。
- **Modal 自己管焦点圈**（`controls/Modal.svelte`）：打开时聚焦弹窗、Tab 在弹窗内回绕、
  关闭时把焦点还给触发它的元素。`focusablesIn()` 是「什么算可聚焦」的唯一判据，
  面板回绕与弹窗圈共用它 —— 两处各写一份会出现「同一个 Tab 在弹窗内外不一样」。
- **排版页的 Esc 有自己的分层**（`typography/keys.ts`：画笔 → 文本编辑 → 顶点编辑 →
  取消选择）。焦点在 body 时全局那条不抢（`document.activeElement === body` 直接返回），
  焦点在按钮 / 面板上时会先释放焦点 —— 这是刻意的逐层退出。

---

## 选择器（特效 / 转场）

### 特效选择器（`添加特效`，2026-10-04）

特效到七十多个之后，检查器里用一个 `<select>` 加特效已经不能用了：搜不了、筛不了、
看不见效果。现在换成一个 modal（`src/ui/effect-picker/`）。

- **目录表在 `effects/catalog.ts`，不在各 `defs/`**：七十多条说明要**成批读一遍**
  才能保证语气与长度一致，散在七十多个文件里做不到；而且它是**展示信息**，
  不是 shader 协议。代价是「新增特效 = 三个地方」，由 `tests/unit/effect-catalog.test.ts`
  断言「每个注册的特效都有条目」+「没有孤儿条目」变成明确报错。
- **画面意图是唯一分组**（`effects/taxonomy.ts`）：选择器按调色 / 扭曲 / 画面劣化 /
  通道分离 / 颜色故障 / 画面撕裂 / 画面抽动 / 碎片故障 / 模糊 / 残影与频闪 /
  几何重构 / 叠加质感 / 图形风格分小标题与筛选。旧的 `category` / `tags`（含
  `overlay`、`structuralTags` 自动标签）已整体删除，不要往 `catalog.ts` 里加回第二套分类；
  结构事实只留在能力清单的 `flags`。意图名与说明的文案键是 `fx.intent.*` / `fx.intentDesc.*`，
  新增特效漏登记会被 `effect-catalog.test.ts` 的覆盖守卫抓住。
- **缩略图底图的选择规则**（`effects/thumbnails/bases.ts` 顶部有表）：
  先问这个特效改的是**颜色 / 阶调 / 形状 / 细节 / 径向 / 运动**，再选底图。
  两条被需求点名、且已经写进 E2E 的：
  **去饱和度必须用高饱和彩条**（参考稿这里就是错的：一个把画面变灰的特效配一张
  本来就灰的底图 = 缩略图上看不出任何变化），**通道错位必须用纯黑白底图**
  （它在彩条上是一堆分不开的色块）。
  `mandel` 底图走**注册的** `mandelbrot` 生成器，所以它的默认色改成了纯黑白
  （顺带改正了 `colorA/colorB` **标签反了**：`t` 随迭代次数增大，`colorA` 是快逃逸端）。
  `scroll` 底图是唯一会动的 —— `motion-mask` / `fast-mosh` / `kino-datamosh` 在
  **静止**底图上运动量恒为 0，缩略图会是纯黑。
- **缩略图用独立的离屏 render-core 渲染**（`ui/effect-picker/thumbnails.ts`），
  与 lab 同款：`createRenderCore` 挂在一块 320×180 的离屏 canvas 上，`thumb:` 前缀的
  伪 generator id 由它自己的 resolver 拦截。**不借预览那台** —— 借的话要
  `setExportSize` 改画布尺寸再还原，一不小心就把预览留在错的尺寸上。
  建不出上下文时卡片退化成「只有名字与说明」，功能仍可用。
- **`readPixels` 是自下而上的，必须翻行**（GL 原点在左下，`ImageData` 第 0 行在顶部）。
  守卫：E2E 拿 `pixelate`（底图 `ramp` 上半灰、下半彩）比上下两半的饱和度，
  翻转之后关系会反过来。
- **懒渲染**：IntersectionObserver 只给滚到可见的卡片排队（用 `peek` 而不是 `get`
  读缓存，否则 `{#each}` 一渲染就把七十多张全排上队）。渲染按**时间预算**分块
  （10 ms/帧），因为 `relief` 那类重着色器 × 12 帧会一次占住主线程一百多毫秒。
  有历史的特效（反馈 / 用到「上一帧输入」/ 会动的底图）要**连渲 12 帧**才有内容。
- **多选**：底部「保存并应用（N）」，按**点击顺序**追加到链尾，**只算一笔撤销**
  （逐个 push 各自成一笔的话，按一次撤销只退掉最后一个）。

---

## 分组小标题与拼音搜索（特效 / 算法艺术选择器，2026-10-22）

两个网格选择器都是「小标题 + 分隔线 + 该组自己的卡片网格」，不再是「一大片卡片」：

- **筛选与排序先完成，分组只负责切标题**（各自的 `picker-model.ts::groupItems`）。
  特效组序恒为 `EFFECT_INTENTS`（转场为 `TRANSITION_INTENTS`），生成器为 `ALGO_GROUPS`，
  **空组不出现** —— 筛到只剩一条时不留空标题占位置；排序只影响**组内**顺序。
- 因为分组已经承担了「按分类看」，排序里那一档「分类」**删掉了**（`PickerSort` /
  `AlgoSort` 现在只有 `default` / `name`）—— 再加回来就是与分组重复的两个入口。
- **卡片网格挂在组内自己的容器上**（`.fxp-tiles` / `.ap-tiles`），列表形态的两列规则
  跟着搬进去：留在滚动容器上会把所有组挤进同一个网格，小标题变成网格里的一格。
- **拼音搜索是手写表**（`i18n/locales/zh-CN/pinyin.ts`）：要转的只是目录里的一百多个
  名字，运行期拼音库带的是整部字典，不值。**新增特效 / 生成器 / 分类必须补一行**，
  漏了只是「打拼音搜不到那一个」，不报错 → 守卫 `tests/unit/pinyin.test.ts` 同时钉
  覆盖与孤儿两个方向。表放在 `locales/` 下是因为**它的键是中文**，属于硬编码文案
  守卫的豁免范围（文件头写了它不是文案）。进 haystack 的是三种形态：带空格全拼 /
  连写全拼 / 首字母 —— 用户三种都会打。
- **`AlgoCard` 的「当前」标记必须与名称在同一个 flex 行里**（`.ap-title`，
  `align-items: baseline`）。名称是 `display: block`，标记若是它前面的独立块，
  「当前」自己占一行、名字另起一行，卡片高度还会随有没有标记跳一格；E2E 用几何
  判据守（标记中线落在名称的高度带内，且在名称左侧）。

---

## 转场选择器（`ui/transition-picker/`）

- **转场也按画面意图分组**（`effects/taxonomy.ts::TRANSITION_INTENTS`），选择器有分组小标题
  与意图筛选；与特效选择器仍有三处不同：**单选**（一个片段只有一条出画转场）、
  **带一个「无转场」磁贴**（对应旧下拉的第一项「无」）、只在有转场时出现当前项回填。
- **两个选择器的列表形态都在各自的组内容器上并两列**（组内 `.fxp-tiles` / `.trp-tiles`：
  `repeat(auto-fill, minmax(340px, 1fr))`）。模态宽 `min(920px, 94vw)`，一排到底只用掉左半幅。
  窄屏（窗口 < 约 720px）自然退回一列 —— 所以 E2E 断的是「同一组内前两张同一行、左右并排」，
  **不是**某个固定列数。

---

## 预览的三条渲染分支（`appState.tick`）

同一帧只走其中一条，判据在 `tick` 里，别的层不要自己再判一遍：

1. **播放中** → 预览渲染缓存（`previewCacheCtl.draw`）。命中不了时**重复上一帧**，
   **绝不回精确合成** —— 精确合成一旦把帧率拖到 10 fps，播放头（音频钟）反而跑得
   更快，就再也追不上，那是正反馈不是抖动。
2. **暂停 + 250 ms 内动过播放头**（`seek()` 推的 `scrubHold`）→ 缓存，随机访问解码。
   拖动是定位不是审片，糊一帧无所谓；**停手之后**才需要那张锐利的定格。
3. **其余**（停顿、改参数）→ 精确渲染。

⚠️ 精确合成只在第 3 条和第 1 条的「这一段根本没有缓存」时发生。谁把第 1 条改回
「没货就精确合成」，等于把这个功能的收益全部还回去（`docs/preview-cache.md` §5）。

⚠️ **底栏的 `fps` 是 tick 率，不是出图率**（`countFrame` 每帧 +1，上限 = 刷新率）。
着色器还在链接、这一层根本没画出来的那几秒，它照样读到 240 —— 实测 `tunnel-3d`
首帧后 2.5 s：fps 240、非黑像素 0 %。所以它只能回答「主线程有没有被拖住」。
要判断「画面真的在动」得看 `pendingCompiles`（Preview 里那个转圈）或回读像素。
把它当性能指标用之前先读这一条，否则会得出「新着色器比旧的好 4 倍」的错觉。

## 预览画面上的叠加控件（四角手柄 / 取色吸管）

`ui/agent/PlanShotOverlay.svelte` 是同一类 DOM 浮层：按 `playT` 显示当前镜头的
`## Shots` 说明并可原地编辑（写回 `plan.md`），开关是预览工具条的
`appState.shotNotes`（进 UI 偏好）。它不进 GL，所以不会进导出；指针事件必须在
卡片上 `stopPropagation`，否则右键会弹批注菜单、拖拽会触发两帧并排。

`ui/QuadHandles.svelte` 是覆盖在**预览画面**上的交互层（四角调整的四角 + 四边中点手柄），
取色吸管则是同一块画面上的「点一下取色」模式。三条纪律：

- **坐标只算一次、只共一份**：手柄位置 = `core/quad.ts` 的 `layerUvToFrameUv`（层空间 →
  画面 uv）+ canvas 的 `getBoundingClientRect()`；图层默认矩形的尺寸用
  `engine/placement.frag.ts` 的 `drawSizeFor`（与合成同源），源尺寸取
  `Project.assets[assetId].size`。**别在 UI 里另写一套 fit/transform 数学** —— 与渲染差
  半像素的形态是「手柄看着对、拖出来画面偏」，没有任何报错。
- **手柄拖动 = 一笔撤销**：`store.beginTx()` → pointermove 里原地改 `clip.quad` +
  `store.touch()` → pointerup `store.endTx()`；pointerdown 必须
  `stopPropagation()`（Preview 的「横向拖 = 两帧并排」会抢走手势）。
  结束路径（pointercancel / Esc / 切工程）一律 `cancelTx()` + `registerGestureCancel(null)`
  —— **绝不能留下悬空的 beginTx**（切工程时的 `pendingGestureCancel` 会兜底，但那是
  事故路径）。覆盖层本体 `pointer-events:none`，只有手柄本身 `auto`。
- **取色吸管（`appState.keyPickClipId`）读的是「只渲染这一轨」的一帧**：
  `renderer.renderFrame(project, playT, { onlyTrackId })` → `readPixels()` → **同一次同步
  任务内立刻** `renderFrame(project, playT)` 还原（中间没有 rAF，屏幕不闪）。
  两条坑：`readPixels` 的行是**自下而上**（GL 原点在左下，uv.y 要翻）；绝不能借用
  `setExportSize` 去放大画布（预览尺寸会被永久短路）。取色结束 / 切选中 / Esc 都要退出模式。

## 批注层（`ui/issues/`，v23）

- 预览上的矩形由 `IssueOverlay` 画在 `<canvas>` 之上（**不进 GL**）：批注不参与出图，
  而且需要 DOM 的右键 / 双击 / 文本框。坐标只认 canvas 的 `getBoundingClientRect()`，
  与四角手柄同一条纪律。
- **只在播放头落在标记的 `[start, end)` 里时渲染**。默认时长一帧；「标记一直贴在
  画面上」是 bug 而不是特性（用户看不出自己在看哪一条）。
- 时间轴那条线是 `.tl-issue`（绝对定位、`pointer-events: none`）：只有起点线与两端
  手柄接收指针，时长带本身不接收 —— 它可能横跨很多片段，吞事件会整块点不动。
- **类名不要叫 `.sel`**：`controls/controls.css` 里的 `.sel` 是下拉控件的全局类
  （`flex: 1` + 固定高度）。批注面板的条目与时间轴的线都曾命中它：条目被拉成整列高、
  线被压成一条轨道高。这里统一用 `is-sel`。
- 取色卡写回的是**主题色引用**（`@accent1`），批注存裸 hex：写入端必须
  `resolveThemeColor`（`issue-actions.ts::resolveIssueColor`），否则 store 会把非 hex
  当坏值静默保留原色 —— 表现正是「颜色点了不变」。

---

## 检查器（`ui/Inspector.svelte`）

- **特效链卡片可折叠、可拖拽排序**。折叠态按 `instanceId` 记在组件本地（不落盘）；
  拖拽复用 `ui/drag-reorder.ts`，**必须给 `handleSelector`** —— 卡片里全是滑杆 / 数字框，
  整卡起拖会把「拖一下滑杆」变成「拖走整张卡片」。链顺序 = 合成顺序（上面的先作用于
  画面），所以排序是内容操作，一笔撤销（`insp.reorderEffect`）。
- **「缩放 X / Y」默认联动**（`appState.scaleLinked`，默认 `true`，存 UI 偏好）。
  拖任一轴的滑杆 / 数字框会把**两个基准值**写成同一个；只同步基值、**不碰 `curves`**
  （两轴的关键帧是独立编排的）。「分离 XY」勾选 = 关掉联动。
- 时间轴右键 / 轨道 ⋯ 菜单的「特效片段」「算法片段」只列**最近用过的 5 个** + 「全部…」。
  最近项存 localStorage（`ui/recent-defs.ts`），**按注册表过滤后再截 5** —— 失效 id
  不许占展示位。新增「用过了」的写入点必须调用 `rememberRecentEffect/Algo`，
  否则下次菜单顺序不变（静默、无报错）。
- **特效片段的「绑定片段」是「可搜索下拉 + 拾取按钮」**（`effect-bind-target` /
  `effect-bind-pick`）：候选只列**其它视觉轨上的 source 片段**（同轨在时间上不重叠，
  绑了也看不到），首项是「不绑定（按影响深度）」。绑定与影响深度**互斥**，所以绑定时
  深度输入框整个让位 —— 两个可编辑项同时存在时，用户会以为它们叠加生效。当前绑定值
  若不在候选里（目标被删 / 被移到同轨）要补一条原值，否则下拉显示「不绑定」而实际
  仍是绑定。时间轴对应角标是 `clip-effect-bound`（`→片段名`），与深度角标同位、互斥。
  - **排版 / 字幕 / 图片 / 视频都是 source 片段，绑定一律可用**。曾被误报「不能绑定
    排版」—— 真因是目标与特效**同轨**（那是设计上的排除，不是类型白名单）。
  - 拾取模式（`ui/clip-pick.svelte.ts`，`clipPick.intent`）：时间轴上可选的片段
    **灰显**，hover 变主题色，点一下即写入并退出；Esc / 点空白 / 再按按钮取消。
    判定与下拉**同一份**（`clipPick.candidates`），两处各写一遍会漂。片段与时间轴的
    pointerdown 都要先问 `clipPick`，否则一次拾取会先起拖拽。
  - **同一套拾取也服务「蒙版」**（`MaskField`，`effect-mask-pick`）：候选是全部
    视觉轨上的 source 片段，只排除**会成环的**（依赖边与绑定边一起建图，同轨目标
    也能接）。`MaskField.pickable={false}` 给调色页 —— 那里时间轴不可见，进拾取
    模式只会剩一个「整页灰掉、不知道点哪」的死状态。
- **复制出来的片段在检查器多一个「同步关键帧」**（`sync-clip-keyframes`）：只有
  `keySyncAt` 存在且有关键帧时出现。它只平移**锚定到拍**的曲线（绝对时间的那一类），
  相对片段起点的曲线本来就跟着走；重复按只补最后一段位移（基准会更新）。语义在
  `core/clip-key-sync.ts`，粘贴时的来源起点由剪贴板 `originStart` 带过来。

### 多选（`ui/inspector/MultiInspector.svelte`）

选中不止一条片段时，`Inspector.svelte` 整块换成 `MultiInspector`（不是「在上面叠一块」）：
单选的每一行都假定「有一条主片段」，混着渲染会让读取端到处判空。

- **基础属性只显示选中共有的**：全 source → 混合 / 适配 / 不透明度 / 位置 / 缩放 / 旋转；
  全 audio → 音量；混合种类只剩「可见」。开关的语义与 H 键一致（有一个可见就整组隐藏）。
- **批量参数只在参数表完全一致时出现**。判据在 `ui/clip-params.ts`：逐项比对
  「键 + 类型 + 枚举域」（`sub.size:range` / `algo.zoom:range` …），数量或顺序不同一律
  `null`。**不做参数名求交集** —— 字幕的 `size` 是字号、算法片段的 `size` 是网格边长。
- 一条没有参数表就算不一致（否则「字幕 + 图片」会显示一张只作用于字幕的表）。
  真的不一致时给一行 `insp.multiNoParams`；全都没有参数时不显示任何东西（那是噪声）。
- **写入走 `ProjectStore.updateClips`（一笔撤销）**。逐条 `updateClip` 会在撤销栈里
  留下 N 条记录，用户拖一下滑杆要按 N 次撤销。
- **值不同不假装相同**：数字行标 `≠`（`NumericField` 的 `mixed`），下拉多一条「混合」
  （选中它不写入），复选框按「全为真」显示，点击按整组切换。

### 字幕片段

字幕**没有子界面**：`clipEditorOf` 对它返回 `null`，双击只打开检查器（不要再弹
「功能尚未实现」）。全部属性在检查器里 —— 文本 + `SUBTITLE_PARAMS` 那张表 + 通用变换。

- 时间轴显示名取第一行文本（`subtitleLabel`）；改文本时**只在标签仍等于旧文本第一行**时
  跟着改 —— 用户手动改过名就保留他的名字。
- 抠图 / 裁剪 / 转场对字幕**不显示**：它只有字形，抠色等于把字抠没；一条字幕轨是几十个
  首尾相接的片段，逐个配转场没有意义。
- SRT / VTT / LRC 拖进轨道区走 `ui/media-import.ts::importSubtitleFile`：
  **不进素材池**，经 `planSubtitleTracks` 分轨后调用
  `ProjectStore.addSubtitleTracks` 建**一条或多条最前景**（`tracks[0]` 起）字幕轨并整批
  建片段，一笔撤销；双语字幕（同一时刻 / 重叠时间段的原文与译文）因此分到不同轨并带
  不同默认 `vertical`（底 / 顶 / 中），多轨名为「原名」「原名 2」…。时间完全按文件
  （不吸拍、不接上一段）。拖到媒体池时明确报错 —— 「什么都没发生」最难查。
- 渲染走排版管线（`typography/subtitle-doc.ts`），合成结果必须缓存；详见 `src/core/AGENTS.md`。

## 参数行与全局错误

- **非关键帧的「滑杆 + 数字框」只有一份实现**：`controls/NumericField.svelte`。
  检查器烘焙入参 / 转场参数、lab 源 / 特效参数都用它；testid、宽度、tip 走 props。
  `KeyableField` 是它的超集（多了 ◆、曲线键列表、播放头处 key 的读写），不要把两者
  再合并成一份 props 爆炸的分派器。
- **滑杆刻度只有一份换算**（`controls/slider-math.ts` 的 `SliderScale` +
  `param-scale.ts` 的 `sliderScaleOf(p)`）：参数表写 `curve`（幂律）或
  `scale: 'log'`（对数，跨数量级的量必须用它），渲染点一律 `scale={sliderScaleOf(p)}`。
  刻度只改**像素 ↔ 值**：数字框、关键帧、落库值仍是绝对值，所以「拖动时数字框与
  store 逐帧一致」那条 E2E 契约不受影响 —— 前提是 `valueAtX` 与 `fractionOf`
  拿到的是**同一个** `scale`（写入与把手各用一套刻度 = 把手在左、数字在右）。
- **禁用态是一个 props，不是三处各写一遍**：`NumericField` / `Slider` / `NumberInput`
  的 `disabled` 同义（滑杆与数字框一起变灰、不可拖、不可键入）。`Slider` 用
  `aria-disabled` + `controls.css` 的 `.sld[aria-disabled='true']`，别在组件里另加
  一个布尔量控制外观 —— 「数据层禁用了、看着还能点」已经被踩过一次（见 controls.css 里
  `.sel` 那段注释）。
- **全局错误兜底在 `ui/runtime-errors.svelte.ts`**：`main.ts` 最早安装，底栏
  `runtime-error` 段只显示计数，详情在 `runtime-error-modal`。同一条 message 2 秒内
  去重；只留最近 5 条错误 + 10 条 `console.error`。诊断文本包含版本 / URL / UA，
  由 `diagnosticText()` 生成 —— **不要在别处另拼一份**。

## 调制器面板（`ui/modulator/`，v20）

两个界面，各有各的理由：

- **列表在左抽屉**（`ModulatorDrawer`，rail 的 `square-function`）。它必须与右侧检查器
  **同时可见** —— 绑定手势是把列表条目拖到参数行上。所以它不是 modal。
  与媒体池 / Agent 共用左列与同一份宽度（三者互斥，见 `appState.setModulatorOpen`）。
- **编辑器是 modal**（`ModulatorEditor`，`width="wide"`）。节点图要画布（可平移缩放），
  而抽屉只有三百来像素。

表达式视图是**节点图**（`GraphEditor` + `graph-model.ts`），不是缩进树：

- 节点位置是**会话级 UI 状态**（`graph-layout.ts` 的模块 Map，按调制器 id 记），
  不进工程、不进 `UiPrefs`。表达式改了之后对不上的旧键直接忽略。
- 布局是树形分层（输入在左、输出在右）；`nodeSize()` **同时**喂布局与渲染 ——
  两边各估一份的形态是「导线接到节点外半米」。
- 导线端点：**子节点输出口 → 父节点那一行的输入口**。接成「父右缘 → 子右缘」
  会横穿父节点。允许斜线：节点高度按行数定、子树可以更高，对不齐才是正常的。
- 改接 = 从输出口拖到输入口（指针手势；落点判定走 `elementFromPoint`，别自己算矩形）。
  从**已占用的输入口**拖出是同一个手势的反向。四条拒绝理由见 `moveSubtree`。
- 头行是拖动柄，里面的控件必须 `stopPropagation` 拦 `pointerdown`，否则拖数字框
  会把节点一起拖走（两个手势抢同一个指针）。
- 调色板里显示的是**函数原名**（`sin` / `fract` / `noise`），不翻译：它就是用户在文本
  模式里打的标识符，翻译了积木与文本就成了两套词汇。
- 超出词汇表的子树（条件 / 比较 / `param(...)`）节点里显示只读源码（`fitsBlocks`）。
  别假装能编辑 —— 能编的形状必须能打印回同一棵树。
- 二级菜单是**兄弟节点**（每层一个 `div.menu`）：E2E 里在一级菜单内找子项永远找不到。
- E2E 量端口坐标前必须等 modal 入场动画结束（`getAnimations().length === 0`）：
  动画中途的 `boundingBox` 是变换后坐标，按下与抬起会落在两个地方。

两条**导线错位**的成因，都不是「布局算错了」：

| 现象 | 真因 |
|---|---|
| 拖完节点，所有线整体按比例缩一圈（比例 = 两次 zoom 之比） | 端口坐标拿视口位置**除以状态里的 `zoom`**，而 DOM 的 transform 还没跟上（`fit` 在 effect 里写、DOM 下一帧才生效）。正解：只用**节点自己的 rect** 自校准（`rect.width / node.w`），同一 rect 里的两点相减，缩放平移自然消掉，不依赖任何状态量 |
| 拖动时画布自己缩放（用户没滚滚轮） | `fit()` 挂在 effect 里、`fitted` flag 写在 effect 体内 —— 每次重跑都是新的 `false`。正解：flag 放组件级 + `untrack(fit)`（`fit` 读 `layout`，不 untrack 就等于挂上「任何位置变化都重跑」） |

- 节点宽度估窄的后果是「⋯ 与输出口被挤出盒子」（线接不到小圆），所以 chip 一律
  `flex: 0 1 auto` 可压缩、数值框走 `fluid` 吃掉多余宽度。数值节点**不画 chip**：
  输入框里的数字本身就是它的身份，再加一个标签只会抢宽度。

参数行的落点（`KeyableField`）：

- 拖放载荷是自定义 MIME（`modulator/drag.ts`），`dragover` 阶段只能靠 `types` 判
  「这是不是我们的拖拽」（Chromium 那时不给 `getData`）。
- 徽标三态 `KC` / `M` / `KC+M`，**没有调制也没有关键帧时不画**（否则每个参数行都挂一个）。
- **滑杆读数不含调制**：写入端改的是基值 / 关键帧，读数要是 `基值 + 调制`，把手就永远
  追不上指针。实际值放槽面板里（`mod.slot.live`）。

## 可调项过多的功能做成全屏子系统

参数超过约 20 项时，检查器的一列平铺放不下。这类功能要做成工程视图，双击片段进入。
排版、调色、粒子与 three 操控页都遵守下面几条。

工程视图存在 `ProjectView`（`ui/app-state.svelte.ts`）上。切到别的工程再切回来，
页面还停在原处。页面只存 `clipId`，内容始终读 `store.project`。

三个入口共用同一份判据：`ui/clip-editor.ts::clipEditorOf`。双击分派、时间轴片段角标、
检查器按钮都读它。新增视图时先在这里加分支，再补 `ProjectView`、`TopBar` 的 tab 标记、
`App.svelte` 的 Esc 分支和快捷键收口。漏掉 `TopBar` 的表现是页面开着，tab 上却看不出来。

`Preview` 只有一块，挂在 `App.svelte` 的 `.stage` 里。换页只改三列里左右两列的内容，
谁都不许卸载它。卸载 canvas 会丢 WebGL 上下文，重新挂载也恢复不了。时间轴用
`display:none` 隐藏，滚到哪和缩放到哪都留在组件内部。

画面必须一直在屏上。弹窗会盖住预览，等于闭着眼调参。降级与状态读数用侧栏的状态条，
不要用 modal。

Esc 回时间轴。离开时调 `appState.refreshPreview()`，否则预览尺寸停在编辑页那一档。
片段被删或撤销成别的类型时，页面自动退回时间轴，判据写在 `App.svelte` 的 `$effect` 里。

## 粒子编辑器（`ui/particles/`）

进这一页的判据是 `clipEditorOf` 里的 `hasFullscreenEditor(generatorId)`，而它读的是
**`def.fullscreenEditor`（生成器自报有没有配界面）**，不是 `kind === 'gpu-sim'`。

⚠️ 这两者的区别是实测吃过的：流体复用了粒子的 `gpu-sim` 内核，按 kind 判会让它双击
进到一页大半控件与它无关（预设、发射器形状、素材精灵都是粒子的），看起来像「复用的时候
忘删了」。**共内核不等于共界面** —— 新写 gpu-sim 时只有真的配了 `ParticlePanels` /
`ParticleDock` 能渲染的参数，才在 def 上设 `fullscreenEditor: true`。

三列布局写在 `App.svelte` 的 `.body.is-particles`：左列 `ParticlePanels` 按 `group`
折叠参数，中列是常驻的 `Preview` 与工具条里的 `Scrubber`（时间轴隐藏了，`Transport`
那一排编辑控件在这里没有对象），右栏 `ParticleDock` 放预设和状态。
窄窗口（≤1100px）右栏折成抽屉，由左栏头部的按钮开合。

**三列的「行」必须显式写**（`grid-template-rows` + 三个子项都 `grid-row: 1`）：
`.stage` 在 DOM 里排在两个 aside 之后，而自动排布的列游标只往前走 —— 列号回退一次
就整块落到下一行，于是「面板只有半屏、画面贴到窗口下沿」，两行还都被
`align-content: stretch` 拉成半高。同一条坑对 `.body.is-grade` 不成立（那边
`.stage` 是第一个子项），但也别指望自动排布替你记住顺序。

参数写入一律走 `store.updateClip` 的一笔提交。预设叠加当前参数表，只改预设声明过的键。
状态读数来自 `AlgoRuntime.stats()`，500ms 轮询，不给每帧加同步 `readPixels`。

`clip` 派生必须 `structuredClone` 出一份新引用（同 `Inspector.svelte::found`）：
只 `void appState.version` 时 store 是原地改的、`found.clip` 恒等 ⇒ Svelte 5 判定
「派生没变」⇒ 拖滑杆时**画面在动、把手与数字不动**（`ui/AGENTS.md`「根因一」）。

## three 操控页（`ui/three/`）

双击任意 three 片段进入（`view.kind === 'three'`）。三列写在 `.body.is-three`：
左列 `ThreePanels` 按 `params()` 的 `group` 列可调项，中列仍是常驻 `Preview`，
右列 `ThreeSourcePanel` 是只读源码 + Agent 面板入口，工具条换成片段内时间条
`ThreeClipBar`。时间轴角标用 `data-adjustable` 区分是否声明了 `params()` / `controls()`。

画面叠加层 `ThreeOverlay` 挂在 `Preview.svelte` 的 `.pv-stage` 里（与 canvas 同一
坐标基准），矩形全部来自代码的 `controls(params)`，宿主不存平行几何数据。拖拽是
`beginTx → touch → endTx` 的一笔撤销，Esc / pointercancel / 卸载都 `cancelTx`；
被曲线或调制器驱动的参数面板禁用滑杆、叠加层 `data-movable="false"` 且不可手拖。
曲线值用 `resolveThreeParams` + `resolveParam` 求值（与渲染同一入口），
`ThreePanels` 的滑杆必须自己接 `NumberInput` 的 `onliveend`（`NumericField` 不转发
它；值实时更新时 NumberInput 不再触发 `onchange`，事务会悬空）。

## 调色页（`ui/grade/`）

双击 `grade-*` 特效片段进入（`appState.openClipEditor` 分派，与排版页同一手势）。
它是**工程视图**（`view.kind === 'grade'`），不是 modal —— 与排版页同一套：切走再切回来
还停在那一页，顶栏 tab 上带一个色轮图标，Esc / 侧栏底部的箭头回时间轴。

**「这个片段双击进哪里」只有一份判据：`ui/clip-editor.ts::clipEditorOf`。**
四处都读它 —— 双击分派、时间轴片段角标（`timeline/ClipView.svelte`，调色 `palette` /
排版 `type`）、检查器的「编辑调色 / 编辑排版」按钮、底栏提示（`Timeline` 解析
`HintTarget.editor` → `hints.ts`）。别在任何一处另写 `isGradeDef` / `source.type === 'text'`：
各写一份的失败形态是**片段上画着 palette，双击却只打开了抽屉**，不报错。
判据随链变（加 / 删 grade 模块）⇒ 角标与底栏都必须在 `void appState.version` 之后重算。

布局不是「一个面板」，而是把主界面的三列换掉内容（见 `App.svelte` 的 `.body.is-grade`）：

| 位置 | 内容 |
|---|---|
| 左下角 | `GradeRail`：对照原片 + 四个面板开关 + 退出。**只占工具条 + 面板那一条**（`.stage.is-grade` 的行 2–3），不满屏 —— 五颗图标占一整列纯属浪费 |
| 中列 | 还是那一个 `Preview`（**不卸载**，卸载就丢 WebGL 上下文）；工具条换成 `Scrubber`，底部 `Timeline` 只是 `display:none`，那一格换成 `GradePanels`（色轮 / 曲线） |
| 右列 | `GradeDock`：示波器 + 查找表，宽度复用 `drawerWidth`，两块之间的高度可拖（`scopeFrac`） |

- **画面必须一直在屏上**。这是整页改造的原因：原来的 modal 把画面盖住，等于闭着眼调色。
  任何「把调色塞进弹窗 / 抽屉」的方案都会退回同一个毛病。
- **它是专用编辑器，不是检查器的皮肤。** 检查器是「一参数一行」，表达不了色轮位置、
  曲线形状与波形；`grade-curves` 之所以**一个 `ParamDef` 都没有**就是这个原因。
- **前 / 后对比走渲染旁路**（`renderer.setBypassEffect(clipId)`），不改工程数据。
  改 `inst.enabled` 会留下撤销记录，用户按着「看原片」时工程其实被改了 ——
  离开调色页忘恢复就是静默的数据损坏（`closeGradeEditor` 里复位）。
- **分级信息条在工具条里**（`GradeInfo`）：绑定片段还是按影响深度，用
  `affectedVisualIndices` 算（与检查器同一份判据，别在 UI 里另算）。
- **示波器只在示波器面板挂载期间采样**（`Scopes` 的 `onMount/onDestroy` 开关 `setScopeProbe`），
  UI 按 100ms 取最新一帧重画。口径是**编码值**：示波器的意义在于和画面一致。
- **面板显隐在 `grade-panels.svelte.ts`**：侧栏图标与面板标题栏的 × 读同一份 state，
  不写进 `UiPrefs`（页内偏好，不该让工程变脏）。
- **`clip` 是 store 里的普通对象**，所以这个目录里每个 `$derived` 都要 `void appState.version`
  （见上一节「根因三」）。漏了的症状：点了「加上曲线」右边什么都不出现、拖完控制点曲线不重画、
  **拖色轮时把手不动而画面在动**（E2E 有一条用例专门盯这个：松手前读 store 与把手 transform）。
- **谁展示，谁写入：调色页禁止「写当前模块」。** 每个面板都自己派生它要编辑的实例
  （色轮/滑杆 → `basicInst`、曲线 → `curvesInst`、LUT → `lutInst`），写入一律
  `writeOn(inst.instanceId, …)`。`appState.gradeInstanceId` 只用于「多个 `grade-basic`
  时选一个」，**不许**拿它当写入目标：曾经有一个 `write()` 走它，而「加上曲线」正是把它
  改成曲线模块的那一步，于是五个滑杆把 `contrast/saturation/…` 写进一个没有这些参数的
  实例 —— 把手不动、画面不动、不报错，离开调色页再进来又好了（用户报的「偶发滑块无响应」，
  `grade-editor.spec` 的「参数滑杆」用例里有一段盯它）。
- **工具条换成进度条**（`ui/Scrubber.svelte`，粒子页共用）：时间轴被隐藏之后，
  「拖播放头看别的帧」没着落。拍网格 / 吸附 / 时长 / 重叠 / 波纹 / 缩放全是编辑
  时间轴用的，在这一页一个都用不上。`testid` 由调用方给（`grade-scrub` /
  `particle-scrub`），进度条是它本身、同行其余控件是 `-play` / `-time` / `-row`。
- **四个色轮**：阴影 / 中间调 / 高光 / 偏移（`lift/gamma/gain/offset`）。偏移是「整体」，
  shader 里先给一点底再乘再减回去 —— 于是它连黑位一起动，而 gain 是纯乘（黑留在黑）。
- 色轮的一行四值（主 / R / G / B）用 `NumberInput fluid`：格子只有 26–30px，写死宽度会
  把 `-0.20` 裁成 `-0.2`。整格还有 `max-width` 上限，免得窗口一宽数值漂离轮盘。
- **面板接缝可拖**：底部两块宽度（`wheelsFrac`）、码头两块高度（`scopeFrac`），都只存
  在 `grade-panels.svelte.ts`（页内偏好，不落盘）。
- **调色模块被停用时必须显式提示**（`grade.moduleDisabled` + 启用按钮）：否则拖曲线
  完全没有反应，看起来就是「曲线坏了」——实测被这样报过。
- **没有专用面板的调色模块在色轮区下方有一块自己的地方**（`extraModules`：既不是
  `grade-basic`、也不是 curves / lut 的那些，今天只有 `grade-qualifier`）。判据按 defId
  白名单排除，不按「有没有参数」—— 曲线与查找表各有面板，在这里再列一遍就是两套真源。
  那一块同时是**蒙版接线口**：调色页把时间轴换掉之后检查器不在屏上，不在这里给入口，
  接蒙版就只能退回时间轴，而「接哪里」正是要边看边定的东西。缺了它的表现是
  「明明加了局部选取，色轮区却只显示『需添加基础调色』」。
- **蒙版接线是一个共用组件**（`ui/controls/MaskField.svelte`）：检查器与调色页同一份，
  候选用 `maskPathExists(边表, 目标, 所有者)` 过滤（一次建图，不逐候选重建）。通道下拉
  旁还有一个「反色」复选（`invert`，`1 - 通道`），切换时写回同一个引用；拾取意图也带
  当前 `channel` / `invert`，否则「先勾反色再点时间轴」会被静默丢成非反色。
  检查器里**每个特效实例都有这一行**（缺省 `composite` 模式在链上混回），不要再按
  def 决定要不要显示 —— 那会把「只有声明过的才能用」重新引进来。
- 曲线是**四张并排**（主 / R / G / B），不是页签：调色最常做的是「提主曲线之后 R 偏了」，
  页签来回切两下就忘了上一条长什么样。一页放几张由**面板宽度 ÷ 图边长**决定
  （允许图缩到面板高度的 2/3 来多放一张），放不下的用两侧的翻页按钮 —— **不要横向滚动条**：
  拖曲线时手本来就在图里，滚轮会跟「拖控制点」抢手势。
- 曲线图的网格 / 参考线 / 曲线本体必须 `pointer-events: none`。它们只是「画」，
  双击加点要落在 `<svg>` 自己身上；不写的话在恒等线上双击（最自然的位置）什么都不发生。

### 示波器（`grade/Scopes.svelte` + `scope-draw.ts`）

- **后备尺寸跟盒子走**（每次重画按 `clientWidth/Height` 设 `canvas.width/height`）。
  固定 256×144 再被 CSS 拉伸的版本里，面板一变高波形就被纵向拉长、矢量图的圆变成椭圆。
- 矢量图取 `min(宽, 高)` 作边长并**居中**：圆是它的坐标系本身，不能椭圆。
- 只在挂载期间采（`setScopeProbe`），限帧 10Hz；`readPixels` 是同步 stall。

### 渐变滑块（`ui/controls/GradientSlider.svelte` + `grade/gradients.ts`）

普通滑杆的轨道只有 3px，表达不了「这一段颜色」；调色的主量与色温 / 饱和度这类量本身就是
一条渐变。所以轨道做成 12px 的渐变条、把手压在上面（16px）。

- 渐变是**内容**（说明往哪边推会发生什么），色值写死在 `gradients.ts`，不跟主题。
- 主量轨道按**影调范围**取灰阶的一段（阴影只暗段、高光只亮段、偏移整段）——
  取整成六档色板会让「中间调」与「偏移」长得一模一样（有单测钉住两条渐变必须不同）。
- 参数改名 / 删掉时渐变表会留死键，症状只是「这条滑杆没有渐变」：`grade-gradients.test.ts`
  把表与参数键钉在一起。

### 环形滚动条（`ui/controls/RingSlider.svelte` + `ring-math.ts`）

色相是**周期量**：线性滑杆的头尾同色却相距最远，红要么被切成两段要么藏在一端。
所以做成一维环（`radius` 不传）与二维盘（传 `radius`）两种形态，数学全在 `ring-math.ts`。

- 角度 0 在 +X、**逆时针**增大；屏幕 y 向下，所以每次换算都取负。写反的症状是
  「色轮上下镜像」—— 拖动看起来正常，只有拿截图比对才发现。
- 半径用**把手活动半径**（`size/2 - 7`）而不是容器半径，否则永远拖不到 1.0。
- 环 / 盘是**内容**（必须显示真实色相），把手与容器是 chrome。把手刻意用白 + 深描边：
  它要压在任意色相上，跟着主题走会在浅色块上消失。
- 轮盘写的是**三分量方向向量**（`lift#r/g/b`），不是「角度/半径」—— 存极坐标会让
  关键帧在 0.99 → 0.01 处跳一圈。换算在 `ui/grade/wheel-model.ts`（零亮度色度平面，
  红 0°、绿 120°、蓝 240°，逆换算是闭式的）。

## 关键帧曲线编辑器（`ui/curve-editor/`）

- **是独立浮层，不进检查器**。曲线要同时看「时间 × 值」两维，塞进一列表单只能得到
  「选一个 key → 改一个数字」。检查器里只留一个曲线图标入口（`KeyableField` 的
  `curve-open`）；插值切换、手柄、批量全在浮层里。**不要再往检查器关键帧行加控件**。
- **三个呼出入口都只调 `curve-editor-state.svelte.ts::openCurveEditor`**：检查器按钮、
  时间轴右键片段「编辑关键帧曲线…」、选中片段后按 **K**。不要在组件里各存一份
  「开着没」的布尔量。
- **多开：一个片段一个面板，不同片段可以同时开**。`targets` 数组顺序 = 层叠顺序
  （后开的 / 刚点过的在上）；再次打开同一片段只切属性并提到最上层。不要再加
  「全局只有一个 target」的旧假设。
- **面板可拖标题栏移动、拖右下角改尺寸、标题栏按钮折叠左侧参数栏**。折叠后图占满
  整宽；尺寸与位置是面板本地状态，不落库。
- **左键单击图内 = 在点击处新增 key；双击 key = 删除它**。拖空白 = 框选，拖 key /
  手柄 = 调整；点时间刻度只挪播放头。不要恢复「双击空白加点」—— 左键已经承担了它。
- **`interp` 是出向语义**（见 `core/curve.ts` 的 `Key` 注释）：选中一个 key 只出现它的
  出向手柄；要改两侧就把相邻两个都选上。工具栏说明文字必须讲清这一点。
- **手势 = 一笔撤销**：`beginTx` → 直改 + `store.touch()` → `endTx`；没拖动就
  `cancelTx`（否则点一下 key 也留一条空撤销）。`registerGestureCancel` 要挂，
  切工程时不能留悬空事务。
- **坐标映射与路径生成在 `curve-geometry.ts`（纯函数 + 单测）**：SVG 用固定 viewBox，
  指针坐标先按 boundingRect 归一化再乘回 viewBox —— 直接拿 clientX 减 viewBox 值会
  在大窗口下整体偏移。
- **左侧参数表是自服务入口**：列出片段上所有可关键帧参数（含尚未建曲线的）；点一个
  没有曲线的参数 = 在播放头建一个 key。量纲与「能不能打关键帧」的唯一来源是
  `curve-meta.ts`（与检查器的 `keyframable` 同一条判据），不要在这里另抄一份 min/max。
- **时间轴片段上的迷你曲线读 `lastCurveKeyOf(clipId)`**：它是「最后一次在编辑器里显示
  的属性」，退出编辑器后保留（会话级视图状态，不进工程）。一个片段只画一条 ——
  片段高度只够一条，多条叠在一起什么都读不出来。路径复用 `curve-geometry.ts` 的
  `clipCurvePath`，与编辑器形状一致。

## 插件面板（`ui/plugins/`，manifest v3）

插件可以带自己的界面。三种形态，放置规则不同：

| kind | 挂在哪 | 为什么 |
|---|---|---|
| `float` | `App.svelte` 根级（`PluginPanelLayer`） | 无遮罩浮窗；右列带 `z-index`，是层叠上下文，放里面会被背景盖住 |
| `modal` | 同上，套 `controls/Modal.svelte` | 遮罩 / Esc / `modalDepth` 全部复用现成实现，不自造 |
| `dock` | `.body` 第 1 列（`.left-col`）或第 3 列（右列）里的**一节** | 常驻；只出现在时间轴页；停哪一侧由清单的 `side` 决定 |

- **两侧都是一个容器**（`ui/plugins/DockStack.svelte`），里面按顺序堆若干
  **可折叠分节**：标题栏点一下收起，内容卸载、标题栏留着。
  - **右列**：检查器 + `side: 'right'` 的插件分节。宽度只有一个来源 ——
    `--drawer-w`（用户拖的 `drawerWidth`）。给分节另开宽度变量就是
    「插件面板和检查器各占一条」的老路（两块都只能看半截）。
  - **左列**（`.left-col`，见 `App.svelte`）：原生面板（媒体池 / Agent / 调制器 /
    问题标记，四者互斥）**在上**，`side: 'left'` 的插件分节在下。宽度 `--pool-w`
    （`mediaPoolWidth`，抽屉自己的内联宽度与它同源）。
  - **边框 / 背景只由容器画**。抽屉与 `DockStack` 都不画（`DockStack` 的左侧实例
    连背景都不铺）—— 各画一条会得到「同一个容器被切成两半」的观感。
    摘抽屉那条 `border-right` 时必须带类名（`.left-col > aside.agent-drawer`）：
    它们自己的选择器是两个类。
  - 原生面板的标题栏**不换成通用分节头**：那一行里有搜索 / 形态 / 排序 /
    新对话等控件。特殊处理指的就是「保留了它自己的头」。
  - 折叠状态：插件分节在 `SessionPanels.collapsed`（跟工程走，与 `open` 分开：
    折叠 ≠ 关闭，关闭会摘掉 Rail 的激活态）；检查器那一节在 UI 偏好
    `appState.drawerCollapsed`（它跟人不跟工程）。
  - **顺序**：拖标题栏上下换位置，落盘在 `SessionPanels.order[side]`
    （`'@inspector'` 代表检查器那一节）。拖动用 5px 阈值区分点击；拖完那一下的
    `click` 必须吃掉，否则松手会顺带把那一节折叠。
  - **展开的分节平分高度**（`flex: 1 1 0` + `min-height: 140px`）。按内容算会把
    `height: 100%` 的插件面板压成 0 高；平分时单开一节就等于吃满，与改造前的
    抽屉逐像素相同。左列里原生抽屉的 `flex-grow / flex-basis` 由 `.left-col` 给。
  - 检查器关掉（`drawerOpen = false`）但还有插件分节时，**右列仍然在** ——
    不用为了看一块插件而先开着检查器。两者都没有时才让出宽度。
- **分节只在时间轴页渲染**。调色页与粒子页各自改写了 `grid-template-columns`，
  往里塞轨道会把两套模板一起改坏。切走时保留「哪些开着 / 哪些收着 / 什么顺序」。
- **`.body` 的每个直接子项都必须落到第 1 行**（`.body > * { grid-row: 1 }` 已经写好）。
  只给 `grid-column` 会踩自动排布的「列游标只往前走」：DOM 里排在后面的子项若声明了
  更小的列号，会被推进**下一行**，表现为「某块面板塌成一条掉到舞台下面」——不报错，
  只在截图里看得见。新增列 / 新增列内组件时，别去改这一条，改成显式落行。
- 判「哪侧有没有面板」只走 `plugin-panels.ts` 的 `dockItems(side)`：`App.svelte`
  与 `DockStack` 各写一份 `.some/filter` 时，改一处会得到「列宽有了但没有组件」
  或反过来。
- **状态是一份普通对象**：`OpenProject.pluginPanels`（`session.json` 的 `panels`）。
  改完必须调 `appState.touchPluginPanels()` —— 它同时负责界面重算与会话落盘。
  漏掉后者的表现是「拖完浮窗、下次打开回到原位」，不报错。
- **浮窗几何只在 pointerup 写一次**。拖动过程每帧写会把 0.9 s 的落盘防抖一直重置。
- **拖动 / 缩放复用 `ui/floating.ts`**（曲线编辑器与插件浮窗同一份实现）。
- 面板内容在 **Shadow DOM** 里，`:host` 只桥接 token 与 `box-sizing`。**不要注入控件样式**：
  用户要能一眼分清哪块是应用、哪块是插件。
- **不要预渲染面板**。`render(el, api)` 只在该面板被打开时执行；挂载时跑任意 DOM 代码
  等于把「打开工程」这一步交给插件。
- 插件 revision 变化（安装 / 停用 / 移除 / 热重载）时，`PluginPanelLayer` 调
  `prunePanelState()` 把已经不存在的键从会话里摘掉。少了它，下次打开会尝试渲染一个
  不存在的面板 —— 那一格空着，且没有任何错误。
- Rail 的插件区在 `RailShell` 的**主块内部**，主块是 `overflow-y: auto`（滚动条隐藏）。
  插件图标多了之后，品牌与底部设置组保持固定。

## 菜单浮层：缩略图预览

**菜单浮层的实现**（`ui/controls/Menu.svelte`）：`MenuItem.thumb` / `.desc`
有值就渲染浮层，贴在**当前高亮项所在的菜单面板**旁边 —— 位置由
`computePreviewPosition`（`ui/controls/popover.ts`，纯函数 + 单测）算，不能用普通的
`computePopoverPosition`：后者只会「右放不下翻左」，**不理解菜单栈的形状**。二级菜单
在屏幕右侧左翻时，按高亮项右侧算出来的预览正好压住一级菜单（2026-10-19 截图实拍）。
现在的候选顺序是「当前面板右 → 当前面板左 → 整个菜单栈左 → 整个菜单栈右」，取第一个
放得下且**不与任何面板相交**的位置。位置在同一个 `$effect` 里算，与子菜单面板同一套
`data-menu-index` 量 rect 的手法。**不引入额外的 hover 状态**：`menu.levels` 就是唯一
真源，鼠标划过与方向键都会更新它，于是浮层自动跟着键盘导航走。三条踩过的：

1. `submenu()` 不接 `testid` —— 二级菜单父项原本没有 testid，测试点不到它。
   在 `clipItems` 里展开时补一个。
2. 浮层的 testid 用**固定**的 `menu-preview`，不跟 `testid` 拼：拼出来的名字
   （`track-menu-panel-preview`）会让测试绑死「从哪个入口打开的菜单」。
3. `bind:this` 挂可变 `let` 会被 svelte-check 报 `non_reactive_update` →
   用**单元素数组**（与同文件的 `panels` 同一手法）。

---

## 界面实时性（本项目最容易反复踩的一类 bug）

症状统一是「store 改了、界面没改，退出重进才更新」，控制台一片安静、不抛任何错。
**测试抓不到这类问题，除非你按下面的纪律写断言。**

**根因一：Svelte 5 的 `$derived` / `{#each}` 靠 `===` 判断传播。**
元素是**原地改**的普通对象（`clip.frame.x = ...`），引用不变 ⇒ 派生重跑了但「值没变」
⇒ 依赖它的模板 effect 静默断更。

> **规则：模板里凡是读嵌套对象字段的地方，来源派生必须换引用。**
> 写法是 `$derived.by(() => { void appState.version; return xs.map(e => ({ ...e, ...e.frame })); })`
> —— `map` / `filter` / 显式字面量都会产生新引用，`return xs` 不会。
> 判据：**模板里凡是 `{@const}` 取的嵌套对象，来源派生就必须让它换引用。**

**根因二：改了文档，但没改 DOM。** 排版编辑器里文档是数据、舞台是 DOM，中间靠
`syncDocDom()` 同步。两次踩坑：传错根节点（函数只看**直接子节点**，外层容器传进去就
全部 `continue`，表现是「拖了半天画面纹丝不动」且不报错）；容器与选择层坐标系不一致
（`toBeVisible()` 抓不到，它只要求元素在 DOM 里有尺寸）。
**能让错误不可能发生，就别指望调用方记得传对。**

**根因三：读的是「类实例」的字段 —— 那个读取压根不可追踪。**
`$state` 只深代理**普通对象与数组**；类实例（`ProjectStore`、`AssetStore`）原样留着，
于是 `p.store.version` 是一次普普通通的属性访问，**不产生任何依赖**。

> **规则：派生里凡是要读类实例的字段，必须同时 `void` 一个可追踪的信号。**
> 本项目的标准信号是 `void appState.version`（「当前工程 version 的镜像」，每次 commit 都变）。
> 判据：问一句「这个字段变的时候，**谁会通知 Svelte**？」答不上来就是漏了。

**根因四：`$effect` 里 `x += 1` 读写同一份 `$state` = 无限自触发。**
`x += 1` 先**读**再写，于是这个 effect 依赖了自己写的状态，每轮 flush 重跑，
Svelte 跑满 1000 次才抛 `effect_update_depth_exceeded` —— 主线程被占死，
**整页掉到 1~2 FPS**，而且欢迎界面（没有工程）也一样慢，因为组件照常挂载。
2026-10-17 在 `QuadHandles.svelte` 的 `geomTick` 上踩过。
> **规则：effect 内只「赋值」不「读取」的计数器，计数放在普通 `let` 上。**
> 写法是 `let seq = 0; let tick = $state(0); const bump = () => { seq += 1; tick = seq; };`
> 同理，任何 `$state` 的 `++` / `+=` 都不许出现在会以它为依赖的 effect 体里。

**根因五：props 是父组件状态的 getter，不是快照。**
`<Child pick={pending} />` 编译成 `{ get pick() { return $.get(pending); } }`。于是子组件
「先调父组件回调收起自己、再读另一个 prop」这个**看起来很自然的顺序**会读到 null：

```js
ondone();                    // 父组件把 pending 清成 null
await confirmImport(pick);   // pick 是 getter → null → 抛 TypeError
```

症状是「弹窗里点确认一定失败」，而同一份数据换条入口进来完全正常（`PluginImportDialog`
2026-12-05 就这样让「导入插件」整条路不通，且只在 `pick.name` 上报一句看不懂的类型错误）。
> **规则：`ondone` / `onclose` 之前先把要用的 prop 固化成 `const`。**
> 模板里读同一个 prop 的地方也要一起换 —— 清空之后子组件还会再渲一次。

**配套的测试纪律（比上面三条更重要）**：

> **E2E 只负责「操作」，不看「UI 表现」—— 所以上面这一整类 bug 它一条都抓不到。**
> 断言 store 是必要的，但**不等于验证了功能**：文档改了 ≠ 用户看得见。

- **凡是用户能看见的状态，就断言 DOM**：内联样式、`getBoundingClientRect()`、
  子节点类型 / 顺序、`innerHTML`（图标是否换了）。`tests/e2e/typography-ribbon.spec.ts` 里那几条
  「实时跟随」用例是模板。
- **图标切换必须真的换图标**，不要只改颜色 —— 只改颜色的话 DOM 里什么都看不出来。

---

## 前端实现坑

1. **别把变量命名成 `state` / `props` / `derived` / `effect`** —— svelte2tsx 会把
   `$state` 当成「订阅名为 `state` 的 store」，报一堆看不懂的错。
2. **`use:` action 的 `destroy` 与 `pointerleave` 都可能跑在卸载流程里**：组件被移除时
   浏览器会**被动触发** `pointerleave`，那一刻仍在 Svelte 的 flush 内，同步写 rune 会抛
   `state_unsafe_mutation`。状态写入要挪进 `queueMicrotask`，并用代际号防止迟到的
   clear 抹掉新 hint。
3. **grid 子项要显式约束列**：隐式列默认是 `auto`，会被子项的**最小内容宽度**撑开
   （工具条里几乎全是 `flex-shrink: 0` 的控件）。修法是
   `grid-template-columns: minmax(0, 1fr)`。
4. **自研控件必须带 `data-exempt`**：全局快捷键原来只对 `INPUT/SELECT/TEXTAREA` 放行，
   而自研下拉 / 滑杆 / 数字框都不是原生元素 —— 在它们上面按 Space 会「打开下拉 + 开始播放」
   同时发生。判据统一在 `ui/focus.ts` 的 `isExempt()`。
5. **`NumberInput` 键入的值不要做 step 量化**：`min=0.1 step=0.5` 时键入 30 会被吸附成 30.1。
   量化只留给拖动 / 方向键（`commitValue(raw, cfg, { quantize: false })`）。
6. **删掉组件再新建同名文件，Vite dev server 会继续提供旧模块**（HMR 不报错，表现为
   「改了半天界面纹丝不动」）。验证方法：`curl` 那个模块 URL 搜新代码里的字符串。
   **修法是重启 dev server**（必要时连 `node_modules/.vite` 一起删）。正常编辑不会这样。
7. **样式没热更新时，别急着改选择器**。判据是**同一个元素上「JS 驱动的部分变了、CSS 驱动的
   部分没变」**（图标更新 = 组件逻辑是新的；颜色没更新 = 样式表是旧的）。验证要
   **dev 与 prod 各跑一遍**：Vite dev 把 `<style>` 注入成标签、prod 走独立 CSS 文件，
   两条路径的 scoping 类名都不一样，**只验一边等于没验**。
8. **浮层里不要用 `transform` / `filter` / `backdrop-filter`**：它们会让祖先成为 `position:
   fixed` 后代的**包含块**，于是 `Select` 弹层按视口算出的坐标被当成「相对祖先」解释 ——
   表现是弹层整体偏到一边。居中请用 `left/right: 0 + margin-inline: auto + width: fit-content`。
9. **一次用户手势只够开一个选择器，而且选择器必须是调用链里的第一个 `await`。**
   `showDirectoryPicker` / `showOpenFilePicker` / `showSaveFilePicker` 要求**瞬时激活**
   （约 5 s，且被一次选择器用掉）；`<input type=file>` 那条路则在用户选完文件、
   回包 resolve 时早就没了。两种咬法：
   - **两步流程不能写成一次点击**：「选包 → 选目录」必须由用户在新的一层确认里再点一下
     （`ProjectModal` 的导入工程包，见 `package-actions.ts::pickProjectPackage`）；
   - **中间的重活会吃掉窗口**：导出把 `showSaveFilePicker` 排在保存工程 / 探测编码器 /
     解码视频音轨之后，重工程必然超窗（`export.ts::pickOutput`，2026-12-05 修）。
   超窗的报错只有一句 `SecurityError: Must be handling a user gesture`，界面上是「点了没反应」。
   而 E2E 因为 `setFiles` 快到激活还没过期，一步写法反而可能「看起来能跑」——
   别用 E2E 绿不绿来判断这条。
10. **取色卡给的是「色板引用」，非排版字段也存引用。** `ColorField` / `ColorPickerPanel`
   对所有颜色入口一视同仁地提供 `@accent1` / `@bg` 这类引用；0.4.1 起纯色 / 生成器 /
   特效 / 字幕 / 抠图键色的引用由渲染栈（`engine/stack.ts` → `core/palette.ts`）按
   「片段私有色板 → 工程色板」解析成 hex，**写入端要原样存 `v`，不要再 `resolveThemeColor`
   钉成裸 hex**（那样换色板就不会重绘）。守卫：`tests/e2e/color-picker-refs.spec.ts`、
   `tests/unit/schema.test.ts`、`tests/unit/palette.test.ts`。
11. **非排版入口一律用 `ui/ProjectColorField.svelte`，不要直接用 `controls/ColorField`。**
   它只多做一件事，但这一件是「各入口各写一遍必然漏掉」的：配色方案读**片段/工程生效的
   色板**（传 `clipId` 读片段私有 `palette`/`doc.theme`，否则 `Project.typographyTheme`，
   唯一读取口在 `ui/project-theme.ts::projectTheme()` / `clipTheme()`）。直接 `ColorField`
   不传 `theme` 就是默认方案，工程换过方案之后色卡还画着 Office。
   **取色卡里不再有「选择配色方案」**：工程色板在「设置 → 当前工程」里选；片段私有色板
   在检查器顶部的 `clip-palette` 下拉（`setClipPalette`，文本写 `doc.theme`、其它写
   `clip.palette`，首项「跟随工程」）。排版编辑器仍不用它（方案在 Ribbon 图库）。
   守卫：`tests/e2e/color-picker-refs.spec.ts` 的设置页 / 片段私有色板两条。

## CSS 命名空间：组件类名会被全局样式命中

`src/app.css` 与 `src/ui/controls/controls.css` 是**全局**样式表（`main.ts` 直接 import）。
Svelte 组件的 `<style>` 是 scoped 的，组件规则不会外泄 —— **但反过来成立：
组件里用的类名会被全局规则命中。**（真事：排版选中框用了 `class="sel"`，而编译器里
`.sel` 是 Select 控件类名，于是选中框变成一个不透明白块把图形整个盖住。）

- **跨组件的复用类名加前缀**（`typo-sel` / `rcolor-swatch`），别用
  `sel` / `swatch` / `box` / `row` / `item` 这种通用词。
- **有守卫**：`tests/unit/css-namespace.test.ts` 解析那两张全局表，再扫 `SCANNED_DIRS`
  （`src/ui/typography` + `src/ui/ribbon` + `src/ui/effect-picker` + `src/ui/mascot` +
  `src/ui/pattern` + `lab`）里所有 `.svelte` 的 `class=` / `class:xxx`，
  撞车即失败。加新目录时要把它加进 `SCANNED_DIRS`。
- 这类 bug 只在「那个元素正好被选中」时才出现，控制台没有任何提示 —— 所以必须靠守卫。

---

## 界面约定

- **操作按「逐帧/逐拍」与「对整份工程」分工**：播放、拍网格、吸附、重叠策略、工程时长、
  缩放这些**时间轴操作**一律放在轨道正上方的工具条里（不要挪回窗口顶部）；保存、导出这类
  **工程级动作**放在最左侧的窄图标栏。新增入口时先想清楚它属于哪一边。
- **时间轴形态（节奏 / 标准）的开关也在工具条上**，是**两态按钮**不是下拉
  （只有两个状态时，下拉展开再选另一个是多余的一步）：图标 `activity` / `timer`。
  它只改三处 —— 标尺文案、工具条显示哪组参数（BPM 组 ⇄ 帧率）、吸附档位表；
  **不改数据、不改渲染管线**。吸附档位按形态各记一份（标准模式没有「拍」可吸）。
  详见 `src/timeline/AGENTS.md`。
- **打点计时（v21）入口在工具条 BPM 组里**（`audio-lines`，只在节奏模式显示）。
  Modal 是 `ui/beat-tap/`：录制时**空格 / 左键只打点，不暂停播放**（modal 期间全局
  快捷键本来就让路，这里自己监听 keydown）；停止录制 / 关闭弹窗才把整轮结算成**一笔**
  撤销。节奏点存 `Project.beatMarks`，只供吸附与显示，**不改 BPM / offset**。
  它的时间线按 `秒 × zoom` 横向滚动（适应整首为缩放下限），非录制模式左键框选、
  右键菜单新增 —— 手势与虚拟化细节见 `src/timeline/AGENTS.md`。
- **节拍器按钮紧挨打点计时**（`metronome-toggle`，Lucide `metronome`），同样是两态
  按钮且只在节奏模式出现。开关存 UI 偏好（`UiPrefs.metronome`）；播放中切换立即
  生效，暂停时只记住状态、不试音。声音与调度细节见 `src/audio/AGENTS.md`。
- **波纹删除的开关也在工具条上**（`ripple-edit`，同样是两态按钮，默认关，存
  `UiPrefs.rippleEdit`）。删片段的入口（Delete 键、检查器删除按钮、右键菜单）**一律走
  `appState.removeClips`**，由它把 `ripple` 交给 store；某个入口直接调 `store.removeClip`
  的形态是「开着波纹、那个按钮却不补位」，看起来像偶发 bug。语义（只动同轨、保留原有空隙）
  见 `src/core/AGENTS.md`。
- **菜单不要无谓地加层级**：一级平铺能放下的就平铺，只有**会变长**的列表才收进子菜单。
- **窄侧栏的入口用全屏 modal，不是 flyout**：flyout 只有两百多像素宽，快捷键清单或导出
  信息塞进去就成了带滚动条的小盒子。（**例外是媒体池**：它是一条贴着左侧栏的抽屉，
  与检查器镜像 —— 内容是一列素材，不需要宽度。）
- **两个抽屉分居两侧**：检查器在右（`.body` 最后一列，选中片段时自动展开），媒体池在左
  （第一列，Rail 上的 `images` 图标或排版页 Ribbon 的「媒体池」开合，默认收起）。宽度是
  **实例值**（`--pool-w` / `--drawer-w` 内联在容器上，不进 token），关掉时是 `0px`。
  ⚠️ **每一列都必须显式写 `grid-column`**：抽屉都是条件渲染的，靠自动排布会在缺一个的
  时候把主体填进 0 宽那一列 —— 表现是整块画面凭空消失（`.body` 与排版页的 `.main`
  各踩过一次，后者是「关掉媒体池，舞台整个不见」）。
- **时间轴高度也是实例值**（`appState.timelineHeight`，`TRACKS_H` 钳 120–560，走
  `UiPrefs` 落 localStorage；`.stage` 上内联下发 `--tracks-h`）。两个热区：
  工具条下缘那条 4px 横带（只调高度）、轨道区底角与抽屉的夹角的两个方块（一次手势
  同时调高度与该侧抽屉宽度）。**方向都是「边界跟随光标」，因此两条热区的竖直符号相反**
  —— 上沿那条是 `startH - deltaY`，下沿那条是 `startH + deltaY`。写反的形态是
  「拖动手感是反的」，用一次就知道不对，但没有任何报错。
- **工具条（`Transport`）窄窗口下横向滚动，不折行**：`overflow-x: auto` + 隐藏滚动条 +
  纵向滚轮转横向（与 Ribbon 面板同源），内容 `width: max-content`（否则控件被压扁
  而不是滚动）。两侧渐变遮罩只在**可滚且没到端**时显示（按 `scrollLeft / clientWidth /
  scrollWidth` 算，容器尺寸变化靠 RO 重算）。
  ⚠️ **绝不加「刷新时把 scrollLeft 归零」的 effect** —— 那句话 Ribbon 的
  `lastScrollResetTab` 注释里记着：挂在 `version` 上的重算会把用户正在点的按钮永远
  打回视口外。
- **媒体池在两个视图各有一份渲染位，同一时刻只有一个实例在 DOM 里**：排版编辑页打开时
  `.body` 里那份靠 `{#if mediaPoolOpen && !editorOpen}` 卸载（主界面只是 `display:none`、
  **不卸载**，少了 `!editorOpen` 就会有两份列表 + 两份视频缩略图队列）。开关是**同一个**
  `appState.mediaPoolOpen`（切视图不重置），条目落点由 `MediaPool` 的 `oninsert` 注入：
  不传 = 插入时间轴，排版页传「图片置入画布」（视频/音频给一句说明）。
- **Agent 抽屉与媒体池共用左列，互斥**：`appState.agentOpen` / `mediaPoolOpen`
  各记各的意图，但 `setAgentOpen(true)` 会收起媒体池、`setMediaPoolOpen(true)` 会收起
  Agent（左列只有一个位置）。宽度共用 `mediaPoolWidth`，拖宽热区同一套。
  两个视图各挂一份、条件互斥（与媒体池同一条），**排版页也必须能开 Agent** ——
  「让模型排字」就是在那页发生的。rail 的入口是 `AgentRailButton`（状态弧 / 计数角标 /
  待确认点，全部 CSS 动画 + `prefers-reduced-motion` 退化）。
- **Agent 任务跟着工程走，不跟着抽屉走**（2026-11-13）：运行态按工程分家
  （`agentState` 里一份工程一个 `AgentChannel`），切选项卡**不是**取消任务 ——
  只关那道 `SuspendGate`，会话在下一个模型调用之前停下，切回来接着跑。
  真正的停止只有三处：用户按停、关掉工程（`appState.onProjectRemoved` → `dropProject`）、
  关页面。所以**别在组件卸载 / 视图切换里顺手 `stop()`** —— 抽屉是条件渲染的，
  卸载恰恰是最常发生的事。会真中断的三个位置都要先弹确认：
  关工程选项卡（`confirm-close-project-agent`）、新会话（`confirm-agent-new-chat`）、
  关页面（`beforeunload`，判据 `anyDirty || anyBusy`）。

- **Agent 输入框发送键是偏好**（`AgentPrefs.sendKey`）：`enter`（默认，Enter 发送 /
  Shift+Enter 换行）或 `shift-enter`（反之），在设置 → 行为里选。斜杠菜单仍先吃 Enter 选中。
- **Agent 的输入框是浮动的，不是流里的最后一块**：`position: absolute` 贴底，
  消息区用 `bind:clientHeight` 量出来的真实高度留底部内边距。它内部有附图、
  模型 / 思考强度的二级菜单。消息列表里每个子项必须 `flex: 0 0 auto`
  （工具卡组件自己也钉了），否则 flex column 会把它们压扁、滚动条永不出现。
- **输入框上方是「标注胶囊」**（`agentState.contextRefs`）：时间轴片段与排版元素的
  右键菜单都有「添加进上下文」，点了就打开抽屉、焦点交给输入框（按数量判断，
  去重后数量不变就不抢焦点）。状态必须放 `agentState` 而不是抽屉组件里 —— 抽屉是
  条件渲染的，关着的时候用户也会右键。发送后清空（它已经进了那条 user 消息）、
  `×` 只撤一条、换工程整批清掉（旧 id 在别的工程里是悬空的）。
  id 与显示名的解析在 `ui/agent/context-bridge.ts`。
- **斜杠菜单与标注胶囊同一排、两种东西**（`ui/agent/slash.ts`）：命令（宿主动作，
  本轮只有 `/compact`）与技能（`SKILLS` 派生）共用一个菜单，选中命令立刻执行，
  选中技能变成胶囊。**识别只看词首的 `/`**（前一个字符是行首或空白），词里出现
  空白就让位 —— 这三条是不误判 `a/b` / `https://` / `3/4` 的全部实现，纯函数在
  `slash.ts` 里单测，别把这套判断写进组件。
  菜单与「模型 / 思考强度」抢同一个位置，所以打开斜杠菜单时要关掉那个。
- **运行期间输入框不锁**：`busy` 时发送 = **插话**，进 `agentState.queued`，
  虚线卡片贴在输入框上方（可编辑 / 撤销），由 session 在**下一次模型调用之前**
  取走。按钮在 busy 时同时给「停止」与「插话」—— 只剩停止的话，用户会先停再发，
  等于白丢一次已经跑完一半的工具循环。
- **轮末摘要带缓存命中率**（`agent.cache`，`data-pct`）：`agentState.lastCache` 为
  `null` 时整段不渲染（服务商不上报 ≠ 命中 0%）。
- **Agent 的历史入口在 Agent 抽屉顶栏、面板本身是根级 modal**：抽屉带 z-index 是
  层叠上下文，modal 挂进去会被检查器盖住遮罩。会话记录在工程目录的
  `agent/sessions/<id>.json`（不在 `project.json` 里，见 `src/agent/AGENTS.md`），
  打开工程时由 `appState.loadAgentHistory` 读进 `OpenProject.agentSessions`；
  底部可导出 JSON 日志。
- **历史面板是「悬浮侧栏 + 内容」型**（Modal 的 `width="split"` + `flushBody`）：
  左栏是自己的滚动容器（背景 / 边框 / 圆角的独立卡片），右栏按剩余宽度铺开，
  **两栏谁都不许把外层撑高** —— 一旦外层出现滚动条，左栏就又会跟着一起滚。
  右侧正文的搜索是 **Ctrl+F 浮层**（关掉即清空关键词，命中数 + `<mark>` 高亮，
  不走 innerHTML）：别把它改成常驻输入框 —— 与左栏的会话搜索并排时分不清谁在
  过滤什么；也别让浏览器自带的查找栏接管这组键（它搜的是整页）。
- **「继续对话」= 恢复摘要，不是回放线格式**：`agentState.restoreSession` 把历史
  投影成面板消息，并把 `resumedMessages()` 的结果交给下一次 `AgentSession`
  构造（`initialMessages`），沿用的是**同一条会话 id** ⇒ 下一轮落库是覆盖，
  不是新建。历史里没有工具调用与截图（见 `src/agent/AGENTS.md`），所以面板上
  会多一条 notice 说明，工具卡退化成「名字 + 状态 + 结果」，截图退化成一行文字
  （`agent-image-note`）。
- **对话内容必须可选中**（`app.css` 默认全局不可选）：`.stream` 显式恢复
  `user-select: text`；右键走自绘菜单（复制 / 全选 / 添加到输入框 / 复制整段），
  输入框保留原生菜单。全局 contextmenu 已在 `App.svelte` 禁止。
- **助手正文渲染 Markdown**（`ui/agent/markdown.ts`，`marked`）：模型回答天然是
  Markdown，按纯文本显示时用户看到的是 `**加粗**` 与 `- 条目`。三条安全约束
  **必须保留**：解析前把 `<` 转义（模型输出是不可信输入）、链接白名单
  （`javascript:` 落到 `#`）、图片只回显 alt（不请求第三方 URL）。
  正文是 `{@html}` 注入的 HTML，**不在 Svelte 模板里** ⇒ 样式必须写
  `.md :global(...)`，否则作用域类加不到注入节点上（表现是「有结构、完全没样式」）。
- **工具卡显示的是「设置轨道」而不是 `set_track`**：`ui/agent/tool-labels.ts`
  把 id 转成 `agent.toolName.<camelCase>`；图标与「哪些工具保留卡片」在
  `ui/agent/tool-icons.ts`（大部分工具是无边框 icon + 名字，hover 只加深文字；
  截图 / 拼图 / 派生子代理保留卡片）。状态用整行颜色编码：成功灰、运行中主题色、
  失败红。整轮结束后过程行自动折叠；展开后的入参与结果在同一个 `div.detail` 里，
  不分段卡片、不设内部滚动条。`theme.showDetails`（设置→外观「详细信息显示」）
  控制是否显示响应时间、token 数与每秒 token 数。
- **`ask_user` 问答卡替代输入框位置**（`AgentDrawer` 的 `activeAsk` 分支）：等待
  回答期间输入框隐藏并阻断输入，但抽屉组件保持挂载，`input` / 附件草稿原样保留，
  回答或跳过后恢复。多问的上一问 / 跳过 / 推荐项与「全部作答后发送」都在
  `AskUserCard.svelte`；跳过直接填 i18n `agent.ask.skipped` 文案。
- **Modal 打开期间全局快捷键整段让路**（`appState.modalDepth`，由 `controls/Modal.svelte`
  增减）。两个 keydown 都挂在 window 上时 `preventDefault()` 挡不住对方 —— 少了这条，
  弹窗里按空格会把主时间线一起播起来。计数刻意**不是 `$state`**：`$effect` 里
  `+=` 会自追踪，直接把响应式系统打崩。
- **弹窗内的视频预览按墙钟配速**（`ui/preclip/preclip-preview.ts`）：`samples()`
  的解码吞吐远高于实时，不等待就会 4–8 倍速。等待只用于 pacing，画面时间仍来自
  `sample.timestamp`，不要把它接进确定性渲染路径。稀疏取帧带「最新一次」令牌，
  拖动打点时旧帧晚到会被丢弃（否则画面回跳）。
- **预剪辑（v13）的入口是单击视频条目**：弹窗在 `ui/preclip/`，范围存 `Asset.ranges`
  （秒落库、帧展示，取整只在 `core/preclip.ts`）。单击与双击必须**人为区分**
  （220ms 定时器；`+` / `⋯` 要 `stopPropagation`），否则双击会先开弹窗再插入。
  排版页（`oninsert` 有值）不打开它 —— 那里没有时间线可插。
- **拖片段首尾裁剪时显示名要跟着被裁**（v13）：`timeline/live-trim.svelte.ts` 记录
  手势起点的内容原点，`ClipView` 把 label 的 `left` 反向偏移；松手清空。只靠边框变色
  不够 —— 裁剪与移动必须在按下那一刻就能区分。
- **媒体池的列表是「合成」出来的**：`Project.assets`（kind / 名字 / 时长 / 尺寸）与
  `AssetStore`（来源 / 字节数）各说一半，合成规则与「素材 → 片段」的默认值都在
  `ui/media-pool.ts`（纯函数，有单测）；面板只管把 `appState` 喂进去。想改
  「图片默认几拍 / 什么 fit」时改那一处 —— 抄进组件就意味「导入」与「从池里插入」
  两条路会给出两个结果。
- **媒体池的搜索 / 形态 / 排序都在 `media-pool.ts`**（纯函数，有单测），组件只画：
  `filterPoolItems`（展示名 + 原始文件名 + id，包含 / 拼音 / 子序列三种命中）·
  `sortPoolItems`（**只决定组内顺序**，方向写进下拉标签）· `assetUsageSeconds`（「时间轴
  时长」那一档的数据，与 `clipsUsingAsset` 共用 `clipAssetId` 这一条判据）。
  **搜索输入框在抽屉头部（`MediaPoolDrawer`）**，查询词是那一刻的临时状态，不进偏好。
- **媒体池的拼音走按需加载的 `pinyin-pro`**（`ui/pool-pinyin.ts`）：`i18n/pinyin.ts` 的
  手写表只覆盖固定词表，而素材名是**用户数据（开放集）**。库只在搜索框 `focus` 时
  `import()`，加载完把 `appState.poolPinyinReady` 翻真让列表重算一次。**别改成静态
  import** —— 那会把几百 KB 的字典塞进首屏与排版页；也**别为「一致」把手写表删掉**：
  它仍是加载失败时的兜底。
- **紧凑形态用 CSS grid `auto-fill` 决定列数**，不在 JS 里算「够不够宽」：条目只留名字，
  缩略图整个不渲染（也就不为它解视频帧）。两种形态共用一个偏好 `appState.poolView`。
- **重命名素材只改 `Project.assets[id].name`**（`ProjectStore.renameAsset`，一笔撤销）：
  台账的 `originName`（决定落盘文件名 / 扩展名）、linked 的原文件路径、已有片段的 label
  **都不动**。素材仓里的展示名镜像由 `appState.renameAsset` 一起改，否则「未使用素材」
  会继续报旧名字。Agent 侧是 `rename_asset`（不经过 media_op 的确认闸门 —— 它不碰文件）。
- **右键与 ⋯ 是同一个菜单**：`Menu` 的 `at`（右键坐标）/ `anchorEl`（按钮）两条入口，
  条目列表只写一份。行上的 `oncontextmenu` 必须 `preventDefault`（全局右键已禁用）。
- **linked 素材的三种状态都有唯一出口**：媒体池行内徽标（`引用` / `源已变化`）、
  右键「收集到工程 / 重新链接」走 `project-actions.collectAsset` / `relinkAsset`。
  桌面版的文件监视在 `ui/asset-watch.ts`，**只标 `stale`，绝不自动重读**——
  自动换内容会让「同一帧两次渲染用了不同字节」变得无法复现。
- **拖入 / 粘贴都走 `media-import.importFiles`**：进入函数时**同步**把
  `platform.pathForFile` 取完（Electron 的 `webUtils` 只在 drop 事件期间可靠），
  再 `await platform.allowPath` 登记主进程 allowlist，最后走
  `importLinkedPath`。拿不到路径（浏览器 / 剪贴板）才退化成字节导入。
  **不要**在 drop handler 里自己 `await` 后再取路径 —— 那样会静默退化成 bundled。
- **超过 `capacity.inlineAssetMB` 的图片 / 音频要明说**：这两类没有流式解码
  （`decodeAudioData` / `createImageBitmap` 吃整块 buffer），代价藏在导入里。
  判据与提问都在 `media-import.ts::askIfBigAsset` → `ui/BigAssetPrompt.svelte`：
  只对**复制进工程**的那条路问（linked 与同内容复用不问），确认走的是既有
  `relinkAsset`（指纹比对 → 换成 linked）。**别把这条做成静默的** —— A3 那条
  数据安全项的形态就是「素材进来了，用户不知道刚才吃了多少内存」。
- **「未使用素材」只在工程面板的「清理」页（`ProjectModal.svelte`）**，数据是 `assets.retainedIds()` /
  `retainedInput()` / `retainedSize()`。三个动作都有唯一实现：恢复走
  `project-actions.restoreUnusedAsset`（要 await 素材来源重建，之后画面才能出来）、
  清理与真删走 `trashUnusedAsset` / `deleteUnusedAsset`。**不要在组件里直接调
  `moveAssetToTrash` / `fs.remove`** —— 少了 `store.touch()` 台账就不会被下一次
  保存写下去，表现是「删了又回来」。
- **素材进来有五个入口，一份实现**：时间轴菜单（文件选择器）、从系统拖文件到时间轴
  （落成片段）、从系统拖到媒体池（只登记素材）、从池子里拖条目到时间轴、**剪贴板粘贴**。
  全部走 `ui/media-import.ts`（素材那一半）+ `ui/media-pool.ts::insertAssetClip`（片段
  那一半）；`ImportTarget.trackId` 的三种取值就是三种落点：**`undefined` = 只登记素材、
  字符串 = 建片段且优先这条轨、`null` = 建片段但由 `insertAssetClip` 自选**（没有装得下的
  会补一条轨）。**不许在组件里另写一份 probe / 进仓 / 建片段** —— 那样「拖进来的视频」与
  「菜单导入的」迟早会在默认 `fit`、默认长度、落点上分叉，而这种偏差没人会去查。
- **粘贴走 window 上的 `paste` 事件，不是 Ctrl+V 的 keydown**：`clipboardData` 只在事件
  派发期间可读（同步、零权限），keydown 里够不到它（只能去要授权的
  `navigator.clipboard.read()`）。三条纪律：剪贴板里**没有素材时必须整段放行**
  （不 preventDefault，否则输入类控件的文本粘贴整个失灵）；`isExempt(e.target)` 放最前
  面；文本编辑区的守卫用 `e.defaultPrevented` 让路。时间轴视图弹 `PasteAssetsModal` 问
  落点（播放头 / 仅入池），排版视图按类型直接落地（图片进画布、视频音频进池子）——
  那边只有一种合理解释，不值得再问。类型判定在 `ui/clipboard-assets.ts`（纯函数，
  **认不出的静默跳过**：粘一段文字不该弹「不支持的文件」）。
- **文本通道里先试片段 JSON**（`core/clipboard.ts` 的 `parseClipboard`），命中才接管；
  没命中**照旧整段放行**。剪贴板里不可能同时是片段 JSON 又是素材文件，两条路互斥；
  排版页不接片段 JSON（那边有自己的元素剪贴板，时间轴片段粘进去没有意义）。
  Ctrl+C/X 写系统剪贴板**之外**还留一份内存副本：写不进去（权限 / 非安全上下文）时
  Ctrl+V 才拦截并粘内存里那份（`clipClipboardFallbackActive()`）—— 写得进去时一律
  不拦截，让 `paste` 事件读系统剪贴板里**最新**的内容（包括从别的窗口粘进来的）。
- **拖动期间只读得到 `dataTransfer.types`，读不到 `getData`**：所以「认不认得这个拖拽」
  必须靠类型判定 —— 媒体池的条目用自定义 MIME `application/x-artmatic-asset`，
  系统文件用浏览器的 `Files`。落点提示（行底色 + 竖线）只在两者之一时才亮。
- **落点判定挂在 `.rows` 上，不是每一行**：行下标由 `clientY` 算（拖到行区下方的空白
  处算最后一行），时刻由 `timeAtClientX` 算 —— 与右键菜单同一套换算，竖线画在**吸附后**
  的位置上，看见的就是会落下的位置。
- **视频的缩略图是惰性的**（`ui/media-thumbs.svelte.ts`）：列到某一条视频时才解一帧
  （`engine/video-source.ts::videoThumbnail`，一次性 Input、用完 dispose），**串行**、
  失败不重试。导入时不预热 —— 十个视频就是十次解码，而用户可能根本不打开媒体池。
  图片不需要这一套：导入时 `registerImageBytes` 已经解出一张 canvas 了。
- **工具条的 tooltip 朝上**（`tipPlacement="top"`）：工具条紧贴轨道区，下方没空间。
  `tip.ts` 在 `pointerdown` 时会收起气泡 —— 否则点开的下拉会被悬停气泡挡住第一项。
- **UI 文本一律 `user-select: none`**（`app.css` 在 `html,body` 上设，输入类元素单独放行）。
- **drag-to-tweak 撞到视口边缘时上 Pointer Lock**：检查器在屏幕右侧，往右拖几下就撞边、
  位移不再增加。只在 `clientX` 贴边（3px 内）时才启用，所以普通拖动的手感完全不变；
  锁定被解除（Esc / 失焦）＝取消这次拖动。
- **音频片段的底色必须半透明**：波形画在 `canvas.grid` 上，而那张画布在片段 DOM **下面**；
  填充不透明就会把波形整个盖住，看起来是纯色块。
- **列表拖曳排序只有一份实现**（`ui/drag-reorder.ts`）：顶栏选项卡（横向）、时间轴轨道行、
  排版图层面板（纵向）、检查器特效链（纵向）都用它。三条硬约定：位移超 4px 才算拖
  （否则按钮点按被 1~2px 抖动吃掉）；拖完那一次 `click` 必须吞掉（否则「拖一下选项卡」
  会顺带切一次工程）；**项内有交互控件时必须给 `handleSelector`**（特效链靠它只认 grip，
  不然滑杆的按下会被当成起拖）。图层列表是**倒序**渲染的，视觉下标 → 数组下标要
  `len - 1 - i`，换算只在调用处做一次。
- **设置面板 = 草稿 + 保存并应用**（`ui/SettingsModal.svelte`）：工程参数与界面偏好只在
  Apply 时写回，取消 = 什么都不做。标签前的 `*` 表示「与**打开面板时**的值不同」。
  那份基准快照是**普通 const，不是 `$derived`** —— 做成派生的话 `version` 一动基准就变，
  星号会在自己刚亮起时又熄掉。「当前工程」页除基础/音乐外还有**配色方案**（带色带卡片，
  直接写 `Project.typographyTheme`，不动任何片段私有方案）与**设计规范**（Design Token
  九项，写 `Project.designTokens`）。**「许可」与「桌面」是只读页**：没有草稿，底栏只有「关闭」。
  许可页列第三方名称（数据表在组件里，只列名称，用途与移植细节留在仓库根的 `CREDITS.md`，
  抄进界面就是第二份会过期的账）；桌面页是壳层动作（开发者工具 / 重新加载 / 退出），
  **只在 `platform.shell` 存在时出现** —— 浏览器里没有窗口可管，列出来就是一页按了没反应的按钮。
- **「侧栏 + 内容」型面板只用 `controls/SideNav`**（设置 / 工程）：navside 固定宽、内容列
  自己滚动、modal 高度固定（切页不跳）。工程面板的四页是**按发生时刻**切开的
  （概览 / 清理 / 操作 / 最近），动作页是竖排列表而不是一排按钮 —— 六个动作的标签长度
  差一倍，排一行会被最长那条撑开，「另存为」与「打包」的区别也没地方写。
- **`.editor` 这类 grid 的行数必须与子项数一一对应**。条件渲染的子项一律先包一层再进 grid，
  否则缺席时后面的子项会落到错误的行上（表现为某条 bar 被拉高或被挤出屏幕）。
- **`$derived` 返回新对象时，读它的 `$effect` 会每轮重跑**。需要「只在 X 真的变化时做一次」
  的动作（如 Ribbon 归零）必须用普通 `let` 记住上一次的值，不能靠 effect 依赖。
- **禁用必须同时是功能上的与视觉上的**：看着能点、点了没反应只会被判定成卡死。
- **操作提示分三级**：`appState.flash(text, level)`，`level ∈ info | success | error`，
  默认中性，颜色与图标都跟着 level 走。不要只有红色 —— 「已保存」也是红的会让人以为失败。

### 底栏提示（`ui/hints.ts` + `ui/status-hint.svelte.ts` + `StatusBar`）

「现在能做什么」，**不是**「这个控件叫什么」。后者是悬浮气泡（`use:tip`）的活；
底栏原来抄气泡的文字，于是屏幕上同一句话出现两次（而且气泡能换行、底栏不能，
抄过去还得被截断）。三层，优先级从高到低：

1. **手势**（`statusHint.gesture`）：拖片段 / 框选进行中，报「松开会怎样、Esc 会怎样」。
   写在手势代码里（`timeline/drag.ts`、`timeline/marquee.ts`），**结束必须清**。
2. **悬停**（`statusHint.hover`）：片段 / 轨道行空白 / 标尺 / 轨道头。这些目标
   **没有气泡**，是底栏唯一无可替代的一类。判定走 `Timeline.svelte` 里**一个**委托的
   `pointerover`（`data-clip-id` 压过 `data-hint="rows|ruler|track"`）——
   用冒泡的 `pointerover` 而不是 `pointerenter`，否则在行内滑动时判定不会更新。
3. **场景**（`sceneHint`）：空时间轴 → 右键新建片段（Blender 报 Shift+A 的位置）；
   选中集 → 切分 / 改名 / 删除；播放中 → 最前面压一个「空格 暂停」。

- 构图全在 `ui/hints.ts`（**纯函数**，不 import appState，快照由 StatusBar 组装成
  `HintContext` 传进去 ⇒ 可单测；`timeline/` 也要用它，不能把 appState 拖进手势代码的模块图）。
  文案键集中在 `i18n/locales/zh-CN/hint.ts`（`hint.*`），角标复用 `sc.*` 的
  「按键 + 说明」对（`shortcutOf` 按描述键回查，查不到就抛）。
- **一条提示最多四件事**（含播放中那个暂停角标），`tests/unit/hints.test.ts` 按上限
  守着全矩阵；`tests/e2e/status-hint.spec.ts` 守接线（`data-hint` 写错就是一片空白）。
- **不能报假的快捷键**：F2 / S / Del 只作用于选中集，悬停一个**没选中**的片段时不许出现；
  切分键随「操作习惯」变（`splitKeysKeyOf`），说错键比不说更坏。
- 场景快照里 `void appState.version` 不能省（片段增删是原地改）——否则删光片段后底栏
  不会切回「右键新建片段」。

---

## 品牌资源

`ui/Brand.svelte` 内联 SVG（不用 `<img src>` —— 那是独立文档，页面 CSS 进不去），
按 `variant` + 当前主题取用，把资源里写死的品牌紫换成 `var(--accent)`，**墨色保持资源原值**。
标记在 `size >= 44px` 时换成 3×3 版（20px 的位子放 3×3 会糊成一团）。

> ⚠️ **文件名说的是「墨色」，不是「目标模式」** —— 这里极容易搞反：
> `-dark` 里的墨是深灰，配**亮背景**（亮色主题）；`-light` 里是近白，配**暗背景**。
> 也就是 `mode === 'light'` 取 `-dark` 文件，反之亦然。
> 搞反的后果不是「颜色不太对」而是 **logo 整块隐形**，肉眼验收很容易放过 ——
> 所以有 `tests/e2e/brand.spec.ts` 钉着（查墨色取值 + 与底色的对比度）。

## 补记：三处看不出原因的失效

- **色相环的角度翻了两次**：CSS `conic-gradient` 从**十二点顺时针**走，而把手位置按 +X 轴
  **逆时针**给 ⇒ `c = 90 - hue`。写成 `from -90deg` 会让红落在九点，**拖动仍然看起来正常**。
- **`class:foo-bar`（带连字符）会被当成表达式解析** ⇒ 带连字符的状态类一律改用 `data-*`。
- **模板字符串（含 `String.raw`）里不许出现反引号；块注释里不许出现 `*/`**。两者都报
  `SyntaxError`，但行号指向无关处。
