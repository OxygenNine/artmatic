# 0.4.0 发版前的待办

> 2026-12-02 · 基线 `0.3.1`。来源：`AGENTS.md` §7 的 15 条未决、`TODO.md` 的 22 个未勾选项、
> 本轮全量 E2E 实测、以及逐条 grep 复核（标「已复核」的今天读过代码，其余按记录）。
>
> 分级只看一件事：**用户会不会因此丢东西、看到错的、或者说不清为什么不行**。
> 「做不做」是产品判断，这里只给成本和后果。

## 0. 一页速览

| 级 | 条数 | 能不能发 |
|---|---|---|
| **A 数据安全** | 3 | 三条已修（2026-12-05） |
| **B 静默错误** | 7 | 已修 / 已归因（2026-12-05）；B7 里三条只记档 |
| **C 打磨** | 3 | 可发版后再做 |
| **D 功能缺口** | 15 | 逐项判；本轮做了 3 条（2026-12-05） |
| **E 文档** | 3 | 官网两条进 0.4.0（发版说明要指向它们） |

---

## A. 数据安全（阻塞）

### A1｜保存校验降级在界面上看不出来 —— 已修

原状：`project/fs.ts` 分三档校验（≤4 MB 全量比哈希、≤64 MB 只比长度、>64 MB 不读回），
而保存提示只看 `warnings`，`verified` 不进 UI ——「磁盘写坏了」和「保存成功」长得一样。

修法（2026-12-05）：

- 阈值按实测校准：`VERIFY_HASH_MAX` 4 MB → **8 MB**，`VERIFY_ANY_MAX` 64 MB → **32 MB**。
  实测一个约 1 分半、10 条轨道的复杂 MV 工程 `project.json` 约 1.5 MB，原来的 4 MB
  留着不够余量，而 64 MB 那条等于从来不会触发。
- `writeTo()` 的保存提示按 `report.project.verified` 分支：`size` 档报
  `proj.savedSizeOnly`（只比了长度）、`none` 档报 `proj.savedUnverified`，
  两者都是**中性色 info**，不是绿色 —— 绿字会说「一切都好」。
- 顺手修掉一处不一致：`writeStreamAtomic`（素材流式写）原来也受 `VERIFY_ANY_MAX`
  约束，>64 MB 的素材连长度都不查。它只查一次 `size`（不重读内容），所以那条
  上限对它没有意义 —— 现在只要 `verify !== false` 就查。
- 守卫：`tests/unit/project-io.test.ts` 一条把三档的**数值**钉住（1 KB = hash、
  9 MB = size、33 MB = none）；`project.spec.ts` 新增一条把 9 MB 的 `project.json`
  真写一遍，断言提示里有「只比了长度」且 `data-level` 是 `info`（不是绿色）。

### A2｜撤销栈按步数裁，每条是一整份工程快照 —— 已修

原状：`core/commands.ts::pushUndo` 只按 `getLimits().undoSteps` 裁，而每条记录是
整份工程 JSON ⇒「能存几步」实际是工程大小的函数（80 步 × 5 MB ≈ 400 MB），
用户只看到「还能撤」。

修法（2026-12-05）：**加一条并列的字节预算**，不是二选一换掉步数 ——
小工程撞的是步数，大工程撞的才是字节。

- `core/capacity.ts` 新增 `undoBudgetMB`（份额 `ramBudget × 0.25`，夹 [32, 512]，
  出厂默认 64 MB），与 `undoSteps` 一起每次入栈时读。
- `CommandStack` 增量记账两份栈的估算字节（`snapshotBytes(json) = length × 2`，
  V8 双字节串的上界；纯 ASCII 会高估一倍，方向安全）。撑破时从**最老**的一端丢，
  保底留 2 步 —— 一条都撤不了比「只能撤两步」糟得多。redo 侧同样按预算裁，
  丢的是**最远程**的几步重做。
- `depth()` 多回 `bytes` / `budgetBytes` 两个诊断读数。
- 守卫：`tests/unit/commands.test.ts` 四条（字节优先于步数、单条超预算时保底两步、
  小工程仍按步数、undo/redo 记账不漂）。

### A3｜音频 / 图片打开工程时仍全量读进内存 —— 按折中修（真修待 0.5）

真正的修法是流式解码，但 `decodeAudioData` / `createImageBitmap` 吃的就是整块 buffer，
0.4.0 做不到。按本条自己写的折中落地（2026-12-05）：

- `core/capacity.ts` 新增 `inlineAssetMB`（`ramBudget × 0.125`，夹 [32, 192]，默认 64 MB）。
- 导入**复制进工程**的图片 / 音频超过这条线时，排一次确认
  （`ui/media-import.ts::askIfBigAsset` → `ui/BigAssetPrompt.svelte`）：
  说出「整份读进内存」，并且可以一键「引用本机文件…」—— 走既有的
  `project-actions.relinkAsset`（选文件 → 内容指纹比对 → 换成 linked），
  工程目录里从此不再存这份副本。两个按钮都不阻塞导入，取消的代价为零。
- linked 条目本来就不写 `assets/`、同内容复用也不问 —— 那两种情况下提示是噪声。
- 守卫：`tests/e2e/media-big-asset.spec.ts` 用**真实 WAV 字节**走一遍生产导入
  （9 MB 弹确认、1 秒不弹；「保持复制」之后仍是 bundled）。为了能驱动这条，
  `app-boot.ts` 加了 `importAudioBytes`（与既有的 `importVideoBytes` 同一条理由：
  系统选择器驱动不了）。
- 仍然留在 0.5 的：几百 MB WAV 在**打开工程**时的那次全量读回（峰值 = 文件大小），
  以及解码后的 `AudioBuffer` 本身。这两项要流式解码 / 分段解码才动得了。

---

## B. 静默错误

### B1｜有状态模拟的 seek 回放与顺序播放不一致 —— 已归因

`生命游戏：seek 回退再前进与顺序播放逐像素一致` 偶发 `diff = 102`：34 个像素、
同一行 `y=78`、`x ∈ [195,359]`，形状完全固定，**先于转场功能存在**。
单测里 `seek ≡ 顺序推进` 逐字节相等，所以嫌疑在渲染层（R8 上传 / tint pass / `outPool`）。
更便宜的复现：`sim` 生成器**不用回退**，同一个 t 连渲两次就差（Brian's Brain 15 字节、
沙堆 489 字节，数值每次一样）。

结论（2026-12-05）：这就是 `AGENTS.md` §1.3 第 1 条那只 **GPU 非整数倍缩放采样鬼影**
—— 状态哈希逐字节相同，差的只是采样的低位；`64×64 → 558×314` 正是它点名的形态。
**应用层修不掉**，AGENTS 已明写「别为它改渲染代码」。

落地：
- `tests/e2e/algos.spec.ts` 的断言**仍是逐像素相等**，只是按 §1.3 的约定在取样前
  多渲一帧丢弃（`algo-sim.spec.ts` 不断这条，确定性交给单测那条不变）。
  现在红 = seek 回放真的坏了。
- `AGENTS.md` §1.3 / §7.2 都改成「已归因」，并写明那条更便宜的复现也属于同一只鬼影
  —— 免得下一轮又从头查一遍。

用户可见性低（单行 34 像素、只在回退路径），但**导出与预览走的正是这两条不同路径**，
所以它留在记录里，而不是被删掉。

### B2｜播放期视频解码失败没有文案 —— 已修

原状：`err.video.unreadable` 只用在导入路径（`ui/media-import.ts` 三处）。播放中解码失败只进
`stats().failures` 与 `console.error`，界面表现是「这一层不出画面」。

修法（2026-12-05）：`video-source.ts` 的粘性失败经新增的 `VideoSourceOpts.onFailure`
→ `RenderCoreOpts.onVideoFailure` 回到宿主，`appState` 用 `err.video.playbackFailed`
（带素材名与原因）进底栏，**同一 `assetId` 只报一次**（失败本身粘性，每帧刷一条等于
把界面变成日志）。lab 不传这个回调，只在控制台留痕。

### B3｜超过上限的静默夹小 —— 已修

原状：`maxUploadWidth` / `rasterEdge` 由容量派生，「8K 缩到 4096」只是变糊，没有任何提示。

修法（2026-12-05）：
- 素材池每一行：素材宽度超过 `limits.maxUploadWidth` 时在名称下方挂一个 info 图标，
  tooltip 写「宽度超过本机上限 N px，画面按 N px 宽采样」（`pool.downscaledHint`）。
- 排版「画布大小」浮层：`max(size.w, size.h) > limits.rasterEdge` 时多一行
  `typo.canvasClampNote`（位图按上限光栅化、放大会糊）。
两条都是图标 / 一行字，不写段落（硬约束 1.6）。

### B4｜`addTrack` 的命名与位置自相矛盾 —— 已修

原状：命名 `V${n}`（暗示 V 号越大越靠前）与 `push` 到数组末尾（z 最低）冲突。
用户新建轨道后加特效片段会踩到「特效看不见」。

修法（2026-12-05）：
- `ProjectStore.addTrack(kind, name?, at?)`：**视觉轨默认插到最前**（`tracks[0]`，
  与 `V${n}` 的语义一致），**音频轨默认接末尾**（`A${n}` 没有层级含义）；
  `at` 可指定插入下标。
- 轨道 ⋯ 菜单 / 右键菜单新增「在上方建立新轨道」「在下方建立新轨道」，
  传入 `index` / `index + 1`。页脚那两个加轨按钮照旧走默认位置。
- **Agent 侧同步**：`add_track` 加可选 `index`，`src/agent/tools.ts` 与
  `mcp/tools.mjs` 的描述都写明「`tracks[0]` 是最前景 = 最后合成」，`move_track`
  的描述不动（它本来就写了）。`docs/agent-control-plane.md` 的方法表跟着加了参数。
- E2E 里所有「新轨恒在最后一行」的假设都改成显式下标或 `.first()`；几个需要
  「A 在 B 之下」的夹具改为显式排轨（`_stage.ts::buildStage` 反而更短了：
  特效轨后加就天然在源轨之上）。

### B5｜后台烘焙的「自适应让路」量错了区间 —— 已修

原状：`render/preview-encoder.ts::step()` 的 `costMs` 起点在 `await prepareFrame()` **之后**，
而排版捕获与视频取帧就在那一行里 ⇒ `bakeCostEma` 恒为 2–4 ms、间隔恒等于
`1000 / PREVIEW_BAKE_MAX_FPS`。`core/preview-cache.ts` 注释承诺的「排版每帧 30 ms
就自动退化成歇 90 ms」**不会发生**。详见 `typography-perf.md` §8.3。

修法（2026-12-05）：计时起点挪到 `prepareFrame` 之前（`BakeStep.costMs` 现在含
捕获与取帧的同步部分）。副作用是重排版文档的烘焙变慢 —— 那正是原意。

**同时把预览缓存改成默认关**：这条功能只在「调完反复审阅」时是收益，工程前期
「改一个参数看一帧」的工作流里它只是把主线程分给一段马上作废的烘焙。设置页照旧可开，
开了之后行为与之前一致（这次修的就是那个行为）。

### B6｜「缺素材」只报告、不给按钮 —— 已修

原状：工程面板（概览 → 素材审计）把 `missing` / `changed` 列出来了，但那一列**只有文字**。
能力其实早就有了：`ui/project-actions.ts::relinkAsset`（选文件 → 内容指纹比对 →
不匹配报 `pool.relinkMismatch`），`MediaPool` 右键也挂了「重新链接」。

修法（2026-12-05）：审计列表在 `missing` / `changed` 那一行右侧直接给「重新链接…」，
点完把这条素材的问题从列表里去掉（整份重扫要探全目录，代价不值这个点击）。
`unhashed` / `untracked` 不给 —— 那两个没有「重新链接」这个动作。

### B7｜需要用户手势的调用：三处已修，三处只记档

浏览器把一批能力绑在**瞬时用户激活**上（Chrome 约 5 s，且一次手势只够开一个选择器）：
三个 FSA 选择器、`clipboard.write*`、`requestPermission`、`queryLocalFonts`。
超窗的报错都是一句英文 `SecurityError: Failed to execute …`，界面上表现为「点了没反应」
或「失败：Failed to execute…」。触发点是一次「导入插件报 `Cannot read properties of null`」，
顺着查出来的。

**已修（2026-12-05）：**

- **导入插件**（`ui/plugin-manager/PluginImportDialog.svelte`）—— 不是手势问题：
  Svelte 5 的 props 是父组件状态的 **getter**，`ondone()` 把 `pending` 清成 null 之后再读
  `pick` 得到 null，`pick.name` 抛 TypeError。整条 UI 导入路一直不通，而把同一个文件
  拷进 `plugins/` 一切正常（那条路不经过这个组件）。
- **导入工程包**（`ui/package-actions.ts`）—— 选包走 `<input type=file>`，用户挑完文件时
  那次手势早已过期，紧接着的 `showDirectoryPicker` 必抛。拆成「选包 → 确认框 → 选目录」，
  第二步由确认框的点击提供新手势。
- **导出 MP4 / PNG 的流式保存**（`ui/export.ts::pickOutput`）—— 原来排在
  `saveBeforeExport`（第一次保存要写全部新素材）、`probeMp4Codec`、
  `prepareProjectVideoAudio`（逐段解码视频音轨）之后，重工程必然超窗；而**恰恰只有
  over-budget 的大工程才走这条路**。现在位置先要，之后失败 / 取消用 `discardStream()`
  作废这次写入（siloed 写入下目标文件原样，不留空壳）。

**只记档、暂不改（都有可接受的降级或只影响边界）：**

- **截图到剪贴板**（`ui/Transport.svelte`）：`snapshotFrame` 要先渲一帧，极端工程
  （首次编译 SDF 4–7 s）会超窗；已有明确降级（写不进就转成下载并提示一句）。
- **本机字体轮廓**（`typography/local-fonts.ts::resolveLocalFont`）：用户没点过「本机字体」时，
  文字转路径会在非手势上下文里第一次 `queryLocalFonts()` → `failed` → 读不到轮廓（已有提示）。
  根治要让它只用缓存记录，没缓存就提示先点那颗按钮。
- **打开工程时 `requestReadPermission`**（`project/asset-handles.ts` ←
  `ui/project-actions.ts::resolveLocalHandles`）：在 `readProject` 之后，大工程可能超窗 →
  该 fsa: 素材变脱机（有 issue 记录 + 「重新链接」入口）。

**顺带记两笔：**

- 控制平面的 `saveProject` / `openProject()` 目前没有任何工具调用它（`tools.ts` 与
  `mcp/tools.mjs` 里都没有）。接上 Agent 那天，「工程还没有保存位置」会去弹目录选择器 ——
  那条路上没有手势，必定失败且回给模型的是一句英文浏览器异常。接工具时应先拒绝成
  `ControlFailure('unsupported', …)`（属于 §1.9 允许的壳层例外）。
- `platform.saveProject` / `openProject`（`browser.ts` 里内联了 `showSaveFilePicker` 与
  `<input>`）全仓无调用方，是死代码。另外 `openRecentProject` 在弹选择器前已有
  `dirForKey` / `queryPermission` 两个 await（毫秒级），与 `relocateRecentProject` 注释里
  「选择器必须先弹」略有出入 —— 目前安全。

纪律写在 `src/ui/AGENTS.md`「前端实现坑」§9：**选择器必须是调用链里的第一个 await，
而且一次手势只够开一个**。

---

## C. 打磨（不阻塞）

| 编号 | 项 | 说明 |
|---|---|---|
| C1 | 两处近义 tooltip | `app.beatAnchorTip` 与 `insp.anchorTip` 只差斜杠空格，合并要一次独立文案改动 |
| C2 | `tr()` 的响应式路径从未实测 | 只有 `zh-CN` 一门语言，`setLocale()` 没有可切换目标 ⇒ 「切语言自动重渲」只有设计依据。**不要在多语言之前宣传这个机制** |
| C3 | 文字转路径的剩余边界 | 用户导入的 woff2 拿不到 SFNT、CSS 通用族没有具体族名、合成斜体拒绝转换、本地化族名兜不住全部。前三条应有明确提示文案（部分已有） |

---

## D. 功能缺口（逐项判，默认不进 0.4.0）

来自 `TODO.md` 的未勾选项。**判据**：这一项缺了，0.4.0 的定位（算法艺术 + 故障艺术 +
排版的一体化 Web 剪辑）还站得住吗？站得住就往 0.5 推。

| 项 | 归口 | 成本 | 建议 |
|---|---|---|---|
| 排版层的 `mask` 属性 | P2 收尾 | 小（CPU 侧，不用 GL） | 押后：蒙版现有的三个消费者（`grade-qualifier` / `tile-shuffle` / 3D 深度）已经够用，排版这一档是扩展不是缺口 |
| 景深（按 depth 分 3 桶） | P5 后置 | 中 | 不进：镜头已经能用 |
| 3D 自由镜头与曲线轨迹 | P4 | 中 | 不进 |
| 元素式场景光源（点 / 平行 / 聚光） | P4 | 中 | **已做（2026-12-05）** |
| ASCII 的「字形外」策略 | 效果打磨 | 小 | 押后：现在是有字形的格子涂字、无字形处填 `u_bgColor`（或 `keepOriginal` 时填原图），TODO 里那条要的是「透明」这第三个选项 ⇒ 一个新参数，不是修 bug |
| 在面上绘制 2D 形状并挤出 | 3D 网格 | 大 | 不进 |
| 3D 对象的 UV / 贴图 | 3D 网格 | 大 | 不进 |
| 跨工程插件（全局目录 + 优先级） | P8 | 中 | 不进 |
| 工程记忆 / 跨工程记忆 | P8 | 中 | 不进：`.artmatic/` 的格式还没定 |
| 生图 MCP、本机字体列表、生成器源码可见 | P8 | 小~中 | 生图 MCP 单独判；后两项是工具面补齐，进 |
| 搜索的来源标注（对话里有出处） | P8 | 小 | **已做（2026-12-05）** |
| `def` 别名表（中文别名进能力清单） | P8 | 小 | **已做（2026-12-05）** |
| 内置 skill 内容（构图 / 平面 / 动效 / 调参 / 选型 / 转场） | P8 | 人写 | 进 2–3 册，不追全量 |
| 数值上限审计（逐 def 过 `max`） | P6 | 小 | 进：判据是「拉到上限还有没有意义」 |
| 杀掉防御性文案（硬约束 1.6） | P9 | 小 | 进，和发版说明一起做 |

### D 本轮实际做的三条（2026-12-05）

**D-a｜`def` 别名表。** `agent/def-aliases.ts`：显示名（`fx.<id>` / `algo.<id>` /
`tns.name.*`）自动变成别名，口语同义词（「马赛克」「老电视」「生命游戏」）住在
`i18n/locales/zh-CN/aliases.ts`（别名是语言相关的用户词汇，不是 def 的属性）。
`getCapabilities().defAliases` 两档都给；五个写入入口先折回 id，**落库的永远是 id**。
同名冲突（`黑洞` 同时是 SDF 版与 three 版）按「在用、内置优先」让位，歧义由
`tests/unit/agent-def-aliases.test.ts` 挡。

**D-b｜搜索来源标注。** `web_search` / `web_fetch` 的 `ToolOutcome` 带 `sources`
（标题 + URL），工具卡**不展开也显示**一排 chip（点击走 `openExternal`），并跟着
会话历史落盘（只收 http(s)、最多 12 条）。助手气泡里「哪句话引用了哪一条」没有做
—— 那要模型自己标注，而模型不标注时我们无法从文本反推。

**D-c｜元素式场景光源。** `kind:'light'`（`LAYOUT_DOC_VERSION` 3 → 4）：点 / 平行 /
聚光，位置与朝向走元素自己的变换（平行光与聚光沿本地 -Z），参数是颜色 / 强度 /
范围 / 衰减 / 张角 / 边缘。右键「添加灯光」，检查器给灯的参数面，`codegen` 输出
`THREE.PointLight` / `DirectionalLight` / `SpotLight` + `target`。视口把灯参数从
内容签名里剔出去（拖滑杆只换灯，不重建布尔）；片段渲染与离屏烘焙走完整签名。
Agent 面 `op:'addLight'` + `update.light`，目录在 `getCapabilities().layout3d.lights`
（写清「点光强度不是百分比」）。

### 附带修：排版布尔忽略旋转

`path-ops.ts::shapeToMultiPolygon` 原来把 `frame.rot` 与 `flipX/flipY` 丢掉了
（注释里写着「旋转不参与」）。表现是「转了 30° 再布尔，结果按没转的样子算」，
不报错。现在绕框心把旋转与镜像烘焙进顶点（顺序与 `css.ts::elementStyle` 的
transform 列表一致：先转再镜像），结果元素的 `rot: 0` + 翻转清空（已在顶点里，
再留一份就是转两次）。`transform3d` 仍然不参与：透视 / 斜切 / 非中心原点不是
平面多边形能表示的变换。

---

## E. 文档

### E1｜`docs/` 已整理（本轮）

删了 3 份（内容已进代码 / AGENTS / 官网，git log 可查）：`plan-0.3-hardening.md`、
`three-adoption.md`、`tech-note-html-css-rasterization.md`。新增 `docs/README.md`
作为索引与分工说明（仓库/AGENTS/官网各写什么）。

**功能定型的 2 份已迁走**，仓库里只留内部笔记：

| 原文件 | 迁到 |
|---|---|
| `particles.md` | `site/.../dev/particles.md` |
| `typography-scripts.md` | `site/.../guide/typography-scripts.md`（怎么写）+ `site/.../dev/typography-scripts.md`（求值顺序 / 缓存键 / 插件钩子 / Agent 面） |

### E2｜`AGENTS.md` §7 有两条已过期（本轮一并修）

- ~~素材重定位「只能报告不能修」~~ —— `project-actions.ts::relinkAsset` 已实现，
  `MediaPool` 右键可用（选文件 → 内容指纹比对 → 不匹配报 `pool.relinkMismatch`）。
- 「`analysis/` 与 `thumbs/` 只建了目录」—— `thumbs/` 已落地（`refreshProjectCover`
  在手动保存时写盘）；`ANALYSIS_DIR` 仍无引用，**要么实现要么删声明**。

### E3｜官网（P9 四条）

技术文档重写 / 使用指南重写 / API 可读性（先瘦身注释再生成）/ Vibe Coding 指南。
发版前最低要求：**0.4.0 新增的功能在官网上有对应页面**，否则「发版说明」里点了没处去。

---

## 5. 本轮测试基线

`AGENTS.md` §1.3 记着两类已知的非确定性（GPU 非整数倍采样、`sin` 家族 hash），
判据是「同一条用例单独复跑 3 次」，不是一个 lenient 的阈值。

### 5.1 基线（2026-12-02，snapdom 3.9.0 之后）

| 项 | 结果 |
|---|---|
| `pnpm run check` | 0 error / 0 warning |
| `pnpm run test` | 258 文件 / 5113 条全绿 |
| 全量 E2E | 117 spec / **697 条：696 绿、1 红**（下面那条，当天已修） |
| `pnpm run build` + `check-bundle` | 通过（preload 5/8 · entry 1/2 · lucide 25/30 · assets 295/450） |

两条历史 flaky 本轮**都绿**：`algos.spec` 的「生命游戏 seek 回退再前进」
（§7.2 那条）与 `determinism.spec` 的「同 t 连续求值 100 次」。按记录前者是
「全量跑才挂」，所以**一次全绿不等于它不存在**。

### 5.2 唯一那条红：用例把 catalog 顺序当成了契约（已修）

`algo-three.spec.ts:86`「归档组默认折叠，展开后能选回 SDF 版」断言归档组的
**第一张卡**是 `black-hole`。但 `tunnel-3d` 被 three 版取代并归档
（`cdf7728`）之后，第一张变成了 `tunnel-3d` —— 单独复跑 3 次全红，是**确定性
失败**，不是 flaky。

修的是用例，不是产品：改成按 `data-algo-id="black-hole"` 定位。原来那种写法
比它想测的东西弱得多 —— 断言的本意是「老工程的 SDF 版还能选回来」，与它排第几
无关；拿顺序当契约，每归档一个生成器就红一次。修后 `algo-three.spec` 4/4 绿。

---

## 6. 发版闸门

按顺序，任一条红就停：

1. `pnpm run check` = 0 error；`pnpm run test` 全绿。
2. 全量 E2E 绿；`AGENTS.md` §7.2 那条按「单独复跑 3 次」判，不为了绿去放宽断言。
3. `pnpm run build` 通过（含 `scripts/check-bundle.mjs` 的产物守卫）。
4. **npm 发布形态**：`pnpm run serve` 起 `dist/`，页面能开工程、能导出；`package.json`
   的 `dependencies` 仍为空；`files` 白名单含 `CREDITS.md`（MPL-2.0 的分发义务）。
5. **桌面产物**：`desktop:artifact` + `desktop:smoke` —— **已验（2026-12-06）**，
   `release/Artmatic-0.4.0-win32-x64` 362.4 MB，冒烟 PASS（bridge / Range 206 / 本机路径
   工程写入与删除守卫）。`sandbox: true` 仍需在干净机器上再验一次（本机渲染进程崩溃，
   产物冒烟带 `--nosandbox`，见 `electron-compat.md`）。
6. **官网**：`site:build` 通过（`scripts/check-content.mjs` 会抓缺失的 slug）；
   子路径部署用 `MSYS_NO_PATHCONV=1 BASE_PATH=/artmatic`。
7. **版本号**：`package.json` 是唯一真源 —— **已抬到 `0.4.0`（2026-12-06）**。
   `SCHEMA_VERSION` **不用再动**：0.4.0 期间已因 `layout` 源类型从 24 抬到 **25**
   （`890c084`）；`three` 片段按 `schema.ts` 的注释**有意不抬**（旧版打开时那一层
   不出图、数据无损往返）。`layout3d` 的 `LAYOUT_DOC_VERSION` 4 是嵌套文档版本，
   与工程 schema 无关。
8. 打 tag；`TODO.md` 里这一版的条目同步勾掉，未做的移到下个版本标题下。

---

## 7. 实测记录

（每次全量 E2E 追加一行：日期 / 结果 / 失败清单 / 归因）

| 日期 | 结果 | 备注 |
|---|---|---|
| 2026-12-02 | 697 条：696 绿 / 1 红 | snapdom 3.9.0 之后首次全量；红的是 `algo-three.spec` 的顺序假设，当天改成按 id 定位并复验 |
| 2026-12-05 | 分片全绿（agent 50 / layout3d 6 / typo-ribbon 71） | D 类三条 + 排版布尔旋转修复之后；`pnpm run test` 262 文件 / 5183 条、`pnpm run check` 0 error。**未跑全量**：改到的子系统（排版几何、3D 构建、Agent 工具面）都覆盖到了 |
| 2026-12-06 | 全量 E2E 697 条全绿 | 15 条假警报已改用例：14 条是 `addTrack` 默认插到 `tracks[0]`（B4）之后的旧假设，1 条纯文案。`check` / `test` / `build` / `serve` / `site:build` 全过；桌面产物 362.4 MB + 冒烟 PASS |
