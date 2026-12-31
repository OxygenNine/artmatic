# osu! Storyboard（`.osb`）导出可行性与架构方案调研

> **状态**：调研稿（2026-12-29），未实现。  
> **回答的问题**：Artmatic 导出 osu! Storyboard（`.osb` + 配套素材）是否可行？在纯插件、内置功能、通用插件底座加独立插件之间应如何取舍？

## 结论

**可行，推荐采用「通用插件 API v5 导出底座 + 独立 / 官方 osu! 插件」。**

宿主底座的通用接口定义见 [plugin-v5.md](plugin-v5.md)，本文只保留 osu! `.osb` 专属的可行性映射、方案取舍与实现坑位。

- **纯现行 v4 插件**：无法读取素材字节、无法调用排版高保真光栅化、无法烘焙特效序列帧且跨工程需重装，不作为目标形态。
- **直接做成内置导出格式**：封装成本最低，但垂直游戏格式会持续耦合 `schema.ts`、排版属性、i18n 与测试，且抽象无法被其他导出格式复用。
- **通用底座 + 独立插件（推荐）**：宿主保持通用，用户仍可在原生导出窗中选择 `.osb`、调参、查看预检并走原生进度条写出谱面目录。

## 数据模型映射矩阵

### 时间、坐标与层级

| 维度 | Artmatic 模型 | osu! `.osb` 映射规则 |
|---|---|---|
| 时间 | `clip.start` / `clip.end`（秒）、`project.fps`、`project.beatGrid`、`project.beatMarks` | 整数毫秒 `round(t * 1000) + audioOffsetMs`；`Animation` 帧延迟须采用累计取整求差避免漂移（参照 [gif-plan.ts](../src/exporters/gif-plan.ts)） |
| 坐标 | `project.resolution`（`w × h`）与片段中心偏移 | 映射到 osu! `640×480`（4:3）；宽屏（16:9）支持扩展至 `x ∈ [-107, 747]` |
| 原点与旋转 | `transform`（`x, y, sx, sy, rot`） | 使用 `Origin: Centre` 与包围盒中心对齐；统一旋转方向，负缩放以 `P,H` / `P,V` 翻转指令表达 |
| 缩放与适配 | `fit`（`contain` / `cover` / `stretch`）与 `asset.size` | 按目标画布与原图尺寸换算为 `S` 或 `V` 指令 |
| 图层与 Z 序 | `VisualTrack` 顺序、`track.enabled`、`clip.hidden` | 按视觉轨顺序映射 `Background` / `Foreground` / `Overlay` 与声明顺序；禁用轨与隐藏片段跳过 |

### 源类型与属性支持

| Artmatic 源 / 属性 | 支持等级 | 映射说明 |
|---|---|---|
| `image` | 原生直译 | 导出 `Sprite` 并打包原图至 `sb/` |
| `solid` | 原生直译 | 生成 1×1 白像素 `sb/pixel.png`，以 `V` 缩放与 `C` 染色还原 |
| `text`（`TypographyDocument`） | 光栅化单图 + 补间 | 拆分为透明底最小包围盒 PNG 与 Sprite 补间。排版 CSS 动画依赖 DOM/WAAPI（见 [bake-animation.ts](../src/typography/bake-animation.ts)）；含纯 CSS 动画或文档脚本时须按步长烘焙或整帧降级 |
| `subtitle` | 光栅化单图 + 补间 | 走同一排版管线处理 |
| `AudioClip` | 可选直译 | 按需导出为 `Sample` 事件，或仅作偏移参考 |
| `opacity` / `fadeSec` | 原生直译 | 合并求值后映射为 `F` 指令 |
| `transform` | 原生直译 | 映射为 `M` / `MX` / `MY`、`S` / `V`、`R` 指令 |
| `blend: 'add'` | 原生直译 | 映射为 `P,A`（Additive blending） |
| `algo` / `three` / `layout` / `video` | 可选烘焙 `Animation` / 跳过告警 | `.osb` 无原生指令；按模式跳过告警，或降分辨率低帧率烘焙为序列帧 |
| `EffectClip` / `transitionIn` / `transitionOut` | 可选烘焙 `Animation` / 跳过告警 | GLSL 特效链、反馈与转场均无原生指令，策略同上 |
| 非 `normal` / `add` 混合模式 | 不支持 / 预检告警 | `multiply`、`screen`、`overlay`、`difference`、`exclusion`、`subtract` 无等价指令，除非整段烘焙 |
| `quad` / `crop` / `key` | 不支持 / 预检告警 | 四角透视、局部裁剪、色键抠像在直译模式下须在预检报告中列出，或随烘焙处理 |

### 曲线与调制器

[curve.ts](../src/core/curve.ts) 与 [modulation.ts](../src/core/modulation.ts) 的转换规则：

- `mode === 'keyframe'` 且无 `mods`：`linear` 映射 Easing `0`；`step` 用同值保持加跳变指令表达；`smooth` 与常见缓动按误差阈值匹配 osu! 内置 Easing；复杂 `bezier` 按误差阈值或固定步长分段线性采样。
- `impulse` / `follower` / `beatAnchor` / 叠加 `mods`：统一经宿主 `resolveParam` 求值，按误差阈值自适应细分或固定步长采样，控制 `.osb` 行数与体积。

## 架构方案对比与取舍

| 维度 | 纯 API v4 插件 | 直接内置导出格式 | 通用 API v5 底座 + 独立插件（推荐） |
|---|---|---|---|
| 宿主改动 | 无 | 引入 osu! 专属逻辑 | 仅增加通用导出/导入/全局插件底座 |
| 入口体验 | 独立插件面板，与导出窗割裂 | 原生 ExportModal 格式 | 原生 ExportModal 格式，共享进度条/取消/互斥锁 |
| 原图打包（`sb/`） | 不支持 | 支持 | 支持 |
| 排版元素保真 | 低（Canvas2D 近似） | 与舞台一致 | 与舞台一致 |
| 曲线与调制器求值 | 需自行重抄 | 直接复用宿主 | 直接复用宿主 |
| 特效/生成器烘 `Animation` | 不支持 | 可复用离屏帧渲染 | 支持 |
| 跨工程复用 | 每工程重装 | 开箱即用 | 全局插件源，装一次全工程可用 |
| 长期维护成本 | 核心干净但功能残缺 | 垂直格式耦合主干 | 低，底座可复用于 RPE/Lottie/AE 脚本/SVG 动画 |

### 被否决方案及依据

- **纯 API v4 插件**：缺少素材字节与宿主渲染/求值原语，只能覆盖纯坐标脚本子集，且每工程重装体验差。
- **直接内置导出格式**：`osu! .osb` 属垂直游戏格式，进主干后每次扩展工程模型或发布校验都必须连带维护转换器与文案测试，抽象也无法开放给其他导出生态。

## 依赖的 plugin-v5 能力

具体接口契约见 [plugin-v5.md](plugin-v5.md)。osu! 插件直接消费以下通用能力：

- `exporters[]`（挂进 [ExportModal.svelte](../src/ui/ExportModal.svelte) 并渲染参数表单、运行 `preflight`）；
- `ExportContext` 的 `assets.readBlob`、`typography.rasterizeElement`、`eval`、`output.writeZip` / `writeDirectory`，以及增强阶段的 `renderFrame`；
- 应用级全局插件源（跨工程开箱即用）；
- 增强阶段可选：`importers[]` 配合时间轴受控写命令（`set_beat_grid` / `set_beat_marks`）与 `api.transaction()`，实现 `.osu` `[TimingPoints]` 导入。

## 插件自身设计要点与坑位

- **两阶段分层**：纯编译层（`planOsb` / `emitOsb`，无 DOM/GL，可直接单测）与运行时采集层（原图读取、元素光栅化、透明边缘裁切、内容哈希去重）。
- **体积与性能预算**：osu! 对谱面包体积和活跃 Sprite 数量敏感；可选的序列帧烘焙必须提供分辨率档位、低帧率档位与导出区间（参照 [gif-plan.ts](../src/exporters/gif-plan.ts)），大面积纯色一律使用 1×1 `sb/pixel.png` 加 `V` / `C` 指令。
- **时间取整与漂移**：所有时间戳以工程秒乘以 `1000` 加 offset 取整；`Animation` 帧延迟避免单向舍入累积漂移。
- **预检报告**：列出被跳过或降级的片段与属性，统计估算 Sprite 数、指令行数、文件数与总字节数。
- **Agent 可达性**：导出落盘属壳层例外；兼容性预检、导出规划与节拍解析导入通过 `actions[]` 暴露给 `plugin_invoke`。

## 分阶段路线

- **基础版**：在 plugin-v5 的导出闭环与全局插件源就绪后，实现 `image` / `solid` / `text` / `subtitle` / `AudioClip` / `curves` / `mods` 直译、透明裁切去重与预检报告。
- **增强版**：配合 `ExportContext.renderFrame` 支持将 `algo` / `three` / `layout` / `video` / `EffectClip` 烘成 osu! `Animation`；配合 `importers[]` 支持导入 `.osu` `[TimingPoints]`。

## 仓库关键坐标

| 文件路径 | 职责 / 关联 |
|---|---|
| [src/plugins/manifest.ts](../src/plugins/manifest.ts) | 插件清单契约与纯校验 |
| [src/plugins/api-types.ts](../src/plugins/api-types.ts) | 面板、动作、宿主 API 与写命令白名单 |
| [src/plugins/host.ts](../src/plugins/host.ts) | 插件宿主、引用计数与全局插件源落点 |
| [src/plugins/missing.ts](../src/plugins/missing.ts) | 缺失插件检测 |
| [src/ui/ExportModal.svelte](../src/ui/ExportModal.svelte) | 原生导出弹窗挂载点 |
| [src/ui/export.ts](../src/ui/export.ts) | 导出编排、进度状态与体积估算 |
| [src/exporters/export-runner.ts](../src/exporters/export-runner.ts) | 紧循环逐帧导出驱动 |
| [src/exporters/export-gate.ts](../src/exporters/export-gate.ts) | 跨 UI / Agent 共享的导出互斥锁 |
| [src/exporters/gif-plan.ts](../src/exporters/gif-plan.ts) | 降分辨率 / 抽帧 / 区间与累计取整参考 |
| [src/exporters/png-sequence.ts](../src/exporters/png-sequence.ts) | `fflate` 增量流式 zip 参考 |
| [src/render/export-frame.ts](../src/render/export-frame.ts) | `withExportFrame` 钉尺寸确定性取材与 `pinnedTail` 串行队列 |
| [src/core/schema.ts](../src/core/schema.ts) | 工程 / 轨道 / 片段 / 素材数据真源 |
| [src/core/curve.ts](../src/core/curve.ts) | 曲线求值 |
| [src/core/modulation.ts](../src/core/modulation.ts) | `resolveParam` 参数求值入口 |
| [src/typography/element-export.ts](../src/typography/element-export.ts) | 单元素子文档与透明底光栅化导出 |
| [src/typography/bake-animation.ts](../src/typography/bake-animation.ts) | 排版 CSS/WAAPI 动画的 seek 与烘焙 |
| [src/project/asset-store.ts](../src/project/asset-store.ts) | 工程目录素材字节持久化 |
| [src/engine/media-assets.ts](../src/engine/media-assets.ts) | 运行期图片 / 视频图源登记 |
| [src/platform/types.ts](../src/platform/types.ts) | 平台抽象与 `SaveStream` 流式落盘接口 |
| [src/agent/plugin-api.md](../src/agent/plugin-api.md) | 现行面向 Agent 与作者的插件 API 手册 |
