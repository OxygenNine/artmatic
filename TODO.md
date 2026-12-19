# Artmatic 0.4.1

大规模更新，旨在提升0.4版本的稳定性，并改进使用体验，添加更多实用的生成器/特效；进一步优化Agent功能，将Agent Harness的效率和能力全面提升，见agent-harness-v2.md。

## 优先：极简模式（Three-only Mode）与 three 片段操控页

以下两项是下一版本的首要工作：前者把 Agent 的创作面收敛到 three.js 一条路径，后者为 three 片段建立人类可实时操控的高频操作层。

### 一、极简模式（Three-only Mode）

**定位**：会话级 Agent Profile，而不是单纯的工具集开关。面向自由创作与由 Agent 生成画面的场景，作为默认或优先的会话配置；完整模式继续服务人工排版、字幕、插件制作与 3D 草稿，已有 `text` / `subtitle` 工程不受影响。

**依据**：排版编辑器拥有数十个 `typo_*` 工具与庞大的排版文档 schema，对 Agent 的注意力与上下文构成持续负担；three 片段只需少量工具即可覆盖文字排版、构图、动效与镜头，并已有代码契约与 `params()` 参数面。对照试验显示，同一模型在 three 片段上的工具轮次、表达带宽与成片完整度明显优于逐元素排版写入。

**隐藏与拒绝**（工具公布、执行入口、子代理、MCP 四个入口保持一致）：

- 全部 `typo_*` 与 `get_typography_*`；
- 生成器相关：`set_generator`、`seed_pattern_from_asset` 及能力清单中的 `generators`；
- 新建与编辑字幕（已有字幕轨照常渲染）；
- 全部 `plugin_*`（含 SDF 库）；
- 全部 `layout3d_*`；
- `add_clip` 的 `kind` 收窄为 `three` / `solid` / `image` / `video`；已有 `text` / `subtitle` / `algo` / `layout` 片段照常渲染并保留通用片段操作，但不可新建或修改其专用内容；
- `use_toolset` 不得重新挂载上述工具组。

**保留**：

- three 片段：`add_clip({ kind: 'three' })`、`set_three_code`、`three_view`、`three_grep`、`three_status`、`set_params`；
- 合成与动效：`add_effect`、`add_effect_clip`、`set_transition`、`clear_transition`、`set_clip_props`、轨道与片段基础操作、曲线与调制、调色板与设计 token；
- 观察与评估：`render_frame`、`render_sequence`、`frame_signature`、`variant_sheet`、`param_sweep`、`layer_sheet`、`font_sheet`、`palette_sheet`、`ui_screenshot`、音频分析；
- 过程与协作：`plan_write` / `note_write`、`read_skill`、子代理、`ask_user`、导出；
- Demo 只读学习：`demo_search`、`demo_open`、`demo_close`，以及沙盒内只读读取（排版 Demo 的文档可读，不可写）。

**能力清单与提示词**：

- `get_capabilities()` 按 Profile 裁剪 typography / generators / layout3d / plugin 等段落；
- `features.three` 放在清单前部或独立能力入口，避免被长清单截断；契约包含 `params()` 的新类型、分组与 `controls()`；
- Profile 附加提示词写明默认创作路径为 three 片段、排版编辑器不在能力范围内；
- Demo 解读方法（单变量研究、Bad Case、黑白作为控制变量）写入 Demo 元数据与 `demo_open` 回执，不依赖 `create-mv` 技能（会话中可能被用户要求不读该技能）。

**实现要点**：

- `src/agent/` 新增 Profile 定义：id、默认工具集、允许 / 禁止工具、`add_clip` 允许的 kind、能力裁剪、提示词片段；会话保存 Profile 选择。
- `AgentSession` 在公布前按 Profile 过滤，在 `execute` 前再次拒绝；`use_toolset` 与 `toolsets` 汇总按 Profile 收窄。
- 子代理预设工具来自父工具面，并在白名单闸门处同样检查 Profile；MCP 网关（`mcp/toolsets.mjs`、`mcp/tools.mjs`）使用同一 Profile 与同一拒绝规则。
- `add_clip` 的控制平面入口校验 Profile 允许的 kind，不能只在 schema 层隐藏。
- 单测覆盖 Profile 工具过滤、`use_toolset` 拒绝、`add_clip` kind 拒绝、应用内与 MCP 工具清单一致。

### 二、three 片段操控页

**原则**：代码是唯一真相；参数表由代码 `params()` 声明，值住在 `source.params`。人类操控层只是参数的投影与写入入口。宿主不反解 Three 场景树，不保存与代码平行的镜头轨迹数据，只可视化高频、成块的操控对象（文字块、色块、主要构图元素、取景框）；着色器与程序化细节不进入该层。

**协议扩展**（契约真源仍是 `src/three/code.ts::THREE_CODE_CONTRACT`）：

1. `params()` 新增 `text` 类型：`{ key, type: 'text', label, defaultValue }`，值为字符串（上限沿用 `THREE_PARAM_VALUE_MAX` = 128），供 CanvasTexture 文字等短文案使用；检查器与操控页以文本输入呈现。
2. `params()` 支持可选 `group`（字符串，面板分组名）：按声明顺序分组，未声明者归入默认组。
3. 可选 `controls(params)`：纯函数，无 THREE 依赖，接收求值后的参数值，返回屏幕对齐矩形的声明列表：

       [
         {
           id: 'title',
           label: '标题',
           rect: { x: 0.08, y: 0.62, w: 0.6, h: 0.14 }, // 画面归一化坐标 0..1
           drag: { x: 'titleX', y: 'titleY', w: 'titleW' }, // 可选：各轴绑定的参数键
         },
       ]

   - `rect` 由代码按当前参数计算，宿主只负责命中检测、绘制选择框与手柄；
   - `drag` 绑定的键必须是 `range` 且非 `rebuild` 的参数；拖拽产生的归一化位移乘以该参数 `max - min` 的跨度后写入 `source.params`；
   - 仅支持屏幕对齐矩形，旋转与其他复杂变换走参数面板；
   - `controls()` 缺失、返回空数组或参数无绑定时，操控页仍可进入并显示空状态。

4. 镜头轨迹不新增 `source.camera` 等平行数据：相机位置、缩放、滚转等由代码声明为 `range` 参数（如 `camX` / `camY` / `camZoom` / `camRoll`），轨迹用现有曲线与调制器表达；操控页可将取景框绑定到这些参数。参数被曲线或调制器驱动时标注为自动驱动并禁止手拖。

**界面**：

- 入口：双击 three 片段进入全屏工程子视图（`ProjectView` 新增 `three`，`clipEditorOf` 对 `source.type === 'three'` 返回 `'three'`，`openClipEditor` 分派）；检查器保留现有参数面板，时间轴角标区分是否声明了可调项。
- 画面：复用主 `Preview`、渲染器与 `playT`，不另开 WebGL 上下文；操控页只叠加 DOM 选择框与手柄，画面与导出保持同一条求值路径。
- 布局：左侧为按 `group` 分组的可调项面板（range 滑杆、select、checkbox、color、asset、text）；中间为合成画面与选择框（点击选中，拖拽写 `source.params`，实时预览，松手提交一笔撤销）；底部为片段内时间条（`clip.start`..`clip.end`，可拖动播放头）；右上为源码页签（首版只读查看代码，后续接入 CodeMirror 编辑）与 Agent 面板入口。
- 空状态：片段未声明 `params()` / `controls()` 时显示空状态与「源码 / 让 Agent 添加可调项」入口，不显示空白面板。
- 交互约束：曲线或调制器驱动的参数显示驱动标记并禁止手拖；`rebuild: true` 参数不绑定拖拽；一次手势对应一笔撤销。

**不做**：

- 不做通用 three 可视化编辑器、完整 3D AST、场景树 / 材质检查器 / 通用 gizmo，也不做节点式编程界面；
- 不从 Three 场景反推对象树或几何属性；
- 不删除排版编辑器，也不把人工排版迁入 three 片段；
- 不要求 Agent 另存镜头轨迹或控件布局数据，避免与代码形成双真相；
- 不为程序化 / 着色器内部细节生成可视化控件。

**实施顺序**：

- [x] `params()` 扩展：`text` 类型、`group` 分组；同步 `coerceThreeValue`、控制面校验、场景读回与 `THREE_CODE_CONTRACT`；
- [x] `controls(params)` 协议：编译期摘取、归一化与校验纯函数（`src/three/code.ts`）、拖拽映射纯函数（换算参数跨度、曲线/调制锁定判断）；
- [x] 操控页 UI：`ProjectView` / `clipEditorOf` / `openClipEditor` 分派、全屏页面组件（复用主 Preview）、左侧面板、画面叠加层与手柄、片段内时间条、源码页签占位、空状态、i18n 文案；
- [x] 时间轴角标与检查器入口；操控页拖拽一手势一撤销接入 `ProjectStore`；
- [x] Profile 定义与四个入口过滤、capabilities 裁剪与 `features.three` 前置、Profile 提示词；
- [x] 子代理与 MCP 的 Profile 继承和拒绝；
- [x] 测试：单测（参数归一化、`controls` 校验与拖拽换算、Profile 过滤与拒绝、MCP 一致性）；E2E（双击进入操控页、拖拽写参数、单次撤销、曲线驱动禁拖、空状态、极简模式隐藏并拒绝排版 / 生成器 / 插件 / 3D 草稿工具且保留 three 与观察工具）；
- [x] 文档同步：修订 `docs/three-clips.md` §6 与「不暴露参数 / 不做代码编辑器」等过时表述；修订 `src/three/AGENTS.md`「不要做」中「不要给它加参数」；在 `src/agent/AGENTS.md` 与 `docs/agent-control-plane.md` 记录 Profile 与工具入口约束；
- [ ] 后续（不阻塞首版）：源码页签引入 CodeMirror，高亮 `params()` 定义与引用位置。理由：用户可能是专业创作者或具备基础代码能力，不必看懂全部代码，至少可以手动修改参数默认值、上下限或常数项，无需消耗 token 指挥模型。

**验收**：

- 独立 three 片段声明 `params()` 与 `controls()` 后，可在操控页选中、拖拽并实时看到画面变化；松手一次即可撤销；刷新或重开后参数保持；导出帧与预览一致。
- 被曲线或调制器驱动的参数在操控页有明确标记且不可手拖。
- 极简模式下模型无法看到或调用被禁止的工具，`use_toolset` 无法重新挂载；`add_clip` 拒绝被收窄的 kind；MCP 与应用内行为一致；已有排版与字幕片段仍正常渲染。
- 极简模式的能力清单不被截断，`features.three` 可直接读到。

## 交互优化

### UI

- [ ] 略微放大Rail的icon大小（不改变Rail宽度）
- [ ] 跟随系统深色/浅色，并自动设置主题色
- [x] 未保存状态下直接关闭标签页，弹出的Modal加一个「保存并退出」

### 文件系统

- [x] 文件目录可见、可复制路径（包括文件路径）
- [ ] 过大的音频流式加载

### Agent

- [x] 直接Ctrl+V粘贴图片/拖入图片作为参考图
- [ ] 跨工程记忆：用户偏好的做法、跨工程的一般经验和事实
- [ ] MEMORY、PROJECT和GLOBAL都支持直接修改
- [x] 修复切换到其他抽屉会清空Agent抽屉的所有内容，prompt白写
- [x] 修复切到其他项目，输入框的内容反而又不会清空
- [x] 可选Enter发送/Shift+Enter发送

### 排版编辑器

- [x] 更符合习惯的裁剪交互：直接拖出一个「裁剪框」，裁剪后直接缩小图片到裁剪区域
- [x] 让排版编辑器在缩放元素时也能吸附

### 时间轴

- [ ] three 片段操控页与源码页签（设计见顶部「优先：极简模式与 three 片段操控页」）；源码页签引入 CodeMirror，并高亮参数定义与引用
 - 理由：用户可能是专业创作者，或者对代码有基础的了解，不必看懂整个代码，至少手动改一下参数默认值/上下限/其他什么常数项是可以做到的，这种情况下不需要浪费token指挥模型。

## 表现优化

## 新功能

### 通用

- [x] 蒙版支持反色模式（通道：亮度→亮度取反，其它类似）
- [ ] 色区抠图：在色键抠图的基础上，只消除连续色块的不透明度。这样就防止类似“人物衣服上印了个彩虹然后不得不扣掉一块”
- [ ] 类似Office/VSCode的全局功能/片段/文本匹配搜索

### Agent

见docs

## 稳定性

## 修复

- [x] iteration null导致的元素始终不显示
- [x] 偶发的字幕片段更改参数不实时起效，表现为「点一下字幕片段才会生效」
- [x] 排版编辑器的形状旋转后，点击选择的命中区域不合直觉
- [x] 排版编辑器图片滤镜的「色调分离」实际上是「量化色阶」
- [x] 排版编辑器图片滤镜的「双色调」不能自定义是哪两个颜色
- [x] 排版编辑器文本框的文本垂直对齐模式（顶部、中间、底部）失效，可能和引入autoHeight有关
- [ ] 字体描边会让部分字体的每个组成部分都描边——实际上是CSS text-stroke自己的bug，这个可能无法解决，实在不行就算了
- [x] 排版编辑器裁剪图片，用自定义比例裁剪后再恢复整图，会几乎截掉整个图片
- [x] 排版编辑器的形状放在一个刚好能撑出滚动条的位置时，会让界面陷入每帧频闪抖动的状态
- [x] 排版编辑器在缩放时，如果画布之外上方没有形状，那么在缩小时画布始终吸在最顶上；这大概是因为HTML排版就是从上往下排的，但我们希望缩小时画布能位于画面中间
- [x] 图片重新着色自定义颜色不起效（表现为取色卡控件不更新）
- [ ] 使用配色方案设置three.js片段时，更换片段配色方案，画面要重进工程才更新（疑似，未实测现在是否仍有此bug）