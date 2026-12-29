# 插件系统 API v5 演进建议

> **状态**：设计建议稿（2026-12-29），未实现。  
> **范围**：Artmatic 插件系统在现行 v4 基础上如何演进到 v5，涵盖能力边界、兼容策略与实施顺序。

## 目标与范围

聚焦工作流与宿主底座：导出器与导入器原生挂载、受控写命令与原子事务、应用级全局插件源、面板主题契约与引用型参数。

渲染内容扩展（转场、有状态或烘焙型生成器、特效着色器高级字段）不在主线内，留作附录供后续独立评估。

## 现行 v4 局限

对照 [manifest.ts](../src/plugins/manifest.ts)、[api-types.ts](../src/plugins/api-types.ts)、[host.ts](../src/plugins/host.ts)、[PluginPanelFrame.svelte](../src/ui/plugins/PluginPanelFrame.svelte) 与 [plugin-commands.ts](../src/ui/plugins/plugin-commands.ts)：

- 导出与导入缺少原生入口，也缺少素材原件字节、排版元素高保真光栅化与离屏帧渲染通道。
- 写命令白名单窄且无批量事务；循环写入会逐笔压入历史并冲爆 `undoSteps`（定义在 [capacity.ts](../src/core/capacity.ts)）。
- 仅支持工程目录挂载（`<project>/plugins/`），工具类插件在新建工程中无法直接复用，未保存工程也无法落盘。
- 面板 Shadow Root 虽继承 CSS 变量，但缺少 `color-scheme` 桥接、稳定语义 Token 契约及 JS 侧主题族查询，暗底模式下原生表单控件配色失配。
- 动作参数只接受标量（`range` / `select` / `checkbox` / `color` / `text`），无法直接选择 `asset`、`clip` 或 `track`。

## 清单扩展：`exporters[]` 与 `importers[]`

`PLUGIN_API_VERSION` 升至 `5`，沿用既有兼容规则：低版本插件声明的缺省能力静默忽略，高于宿主版本整份拒收。

### `exporters[]`

```ts
export interface PluginExporterDef {
  id: string;
  name: Label;
  desc: Label | null;
  extensions: string[];
  params: PluginActionParam[];
  preflight?(
    api: PluginApi,
    args: PluginActionArgs,
  ): PluginExportPreflight | Promise<PluginExportPreflight>;
  run(
    api: PluginApi,
    args: PluginActionArgs,
    ctx: PluginExportContext,
  ): Promise<PluginExportResult | void>;
}

export interface PluginExportPreflight {
  warnings: { code: string; message: string; clipId?: string }[];
  estimatedBytes?: number;
  estimatedFiles?: number;
}
```

宿主在 [ExportModal.svelte](../src/ui/ExportModal.svelte) 中将其与内置格式（MP4 / PNG / GIF）并列展示：

- 参数表单由宿主用原生控件渲染；
- 执行期间统一占用 [export-gate.ts](../src/exporters/export-gate.ts) 互斥锁，绑定进度条、`AbortSignal` 取消与完成/失败提示。

### `importers[]`

```ts
export interface PluginImporterDef {
  id: string;
  name: Label;
  desc: Label | null;
  extensions: string[];
  params: PluginActionParam[];
  run(api: PluginApi, file: File, args: PluginActionArgs): Promise<unknown>;
}
```

按 `extensions` 挂入导入菜单与文件拖拽落点。写入工程必须经过 `api.transaction()`。

## 重能力隔离：`PluginApi` 与 `ExportContext`

### 常规 `PluginApi` 新增（只读）

- `api.assets.list()` / `api.assets.meta(assetId)`：工程素材元数据只读访问。
- `api.eval`：`curveAt`、`clipAt`、`typographyAt`，直接复用 [curve.ts](../src/core/curve.ts)、[modulation.ts](../src/core/modulation.ts) 的 `resolveParam` 以及排版轨道与相机求值。
- `api.ui.theme()`：返回 `{ mode, family }`（复用 [tokens.ts](../src/ui/tokens.ts) 的 `themeFamily`），配套 `on('theme', fn)`，供面板内 Canvas2D 绘图同步主题。

### `ExportContext`（仅在 `exporters[].run` 内有效）

```ts
export interface PluginExportContext {
  readonly signal: AbortSignal;
  reportProgress(ratio: number, label?: string): void;

  assets: {
    meta(assetId: string): Asset | null;
    readBlob(assetId: string): Promise<Blob | null>;
  };

  typography: {
    rasterizeElement(
      clipId: string,
      elementId: string,
      opts?: { t?: number; scale?: number },
    ): Promise<{ blob: Blob; box: { x: number; y: number; w: number; h: number } } | null>;
  };

  eval: PluginEvalApi;

  renderFrame(
    tSec: number,
    opts?: {
      onlyTrackId?: string;
      size?: { w: number; h: number };
      replay?: boolean;
      format?: 'png' | 'webp';
      quality?: number;
    },
  ): Promise<Blob>;

  output: PluginExportOutput;
}

export interface PluginExportEntry {
  /** 包内或目录内相对路径，禁止 '..' 与绝对路径。 */
  path: string;
  data: Blob | Uint8Array | string;
}

export interface PluginExportOutput {
  writeFile(name: string, data: Blob | Uint8Array | string): Promise<void>;
  writeZip(
    name: string,
    entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
  ): Promise<void>;
  writeDirectory(
    entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
  ): Promise<void>;
}
```

关键约束：

- `assets.readBlob` 对接 [asset-store.ts](../src/project/asset-store.ts) 与 [media-assets.ts](../src/engine/media-assets.ts)。
- `typography.rasterizeElement` 复用 [element-export.ts](../src/typography/element-export.ts) 的子文档与 `rasterizeOnce`，输出透明底最小包围盒位图与精确 `box`。
- `renderFrame` 走 [export-frame.ts](../src/render/export-frame.ts) 的 `withExportFrame` 与 `pinnedTail` 串行队列，严守 `t` 为唯一时钟源并在 `finally` 中还原预览尺寸与导出模式。
- `output.writeZip` 复用 `fflate` 流式打包与 [platform/types.ts](../src/platform/types.ts) 的 `SaveStream`（或 OPFS 中转），避免大导出驻留内存。
- **保存或选目录对话框由宿主在进入 `run` 前弹出**，同时满足浏览器的瞬时激活要求并收口落盘目标，避免插件在耗时渲染后丢失手势激活或静默写任意路径。

**被否决方案**：将 `renderFrame` 与写盘暴露到常规 `PluginApi`。  
否决依据：任意面板可在预览期抢占 WebGL 上下文并破坏 rAF 预算，同时绕开用户显式触发落盘的门禁。

## 受控写权限、事务与声明式能力

### 高频编排写命令子集

在 [plugin-commands.ts](../src/ui/plugins/plugin-commands.ts) 既有白名单上补充高频编排能力，统一复用控制平面校验，不直接透出内部 `ProjectStore` 或 1:1 暴露全部控制平面方法：

- **时间轴**：`add_track` / `remove_track`、`add_clip` / `remove_clip` / `move_clip`、`add_effect` / `remove_effect`、`set_curve`、`set_beat_grid` / `set_beat_marks` / `set_sections`（与既有 `set_params`、`set_clip_props`、`set_generator` 并列）。
- **排版**：批量元素样式与动画轨道写入，输出仍经 `coerceDocument` 强校验。

### 原子事务

`api.transaction(label, fn)` 将回调内所有写命令合并为一笔可撤销提交；回调抛错时整笔回滚，避免留下半截工程或刷爆历史记录。

### 防重入守卫

禁止在 `api.on(...)` 监听回调内调用写命令或开启事务，违反直接抛错，防止「监听 → 写入 → 再触发」的递归死循环与后台静默篡改。

### 声明式能力清单（`permissions`）

清单显式声明所需能力分组（如 `timeline:write`、`typography:write`、`export:fs`、`import:file`）。宿主据此控制对应入口与命令的可用性，并在 [PluginImportDialog.svelte](../src/ui/plugin-manager/PluginImportDialog.svelte) 中向用户逐项展示。

> 该声明仅用于降低误用与提高透明度，**不构成 JS 沙箱**；插件仍运行在页面主 realm，风险提示文案不得弱化。

**被否决方案**：全量对齐 Agent 控制平面方法且不设重入限制。  
否决依据：使宿主内部重构背负过重的兼容债，并容易在回调中制造难以定位的写入循环。

## 应用级全局插件源与工程可移植性

在 [host.ts](../src/plugins/host.ts) 中新增应用级插件目录（浏览器走 OPFS，桌面壳走用户数据目录），与工程级 `<project>/plugins/` 并存。全局插件允许声明任意能力。

- **自动随工程拷贝**：保存或打包工程时，检查工程是否引用了全局插件的画面 def（`effects` / `generators` / `three`）；若引用且工程 `plugins/` 尚无副本，自动拷贝一份进入 `<project>/plugins/`，保证工程自包含、不抬 `schemaVersion`。纯工具或导出器插件不写入工程引用，也不会触发 [missing.ts](../src/plugins/missing.ts)。
- **版本冲突裁决**：工程内副本与全局同 id 插件共存时，**工程内副本优先**，保证既有工程画面逐帧稳定；插件管理器比对版本或内容指纹，检测到全局有更新时仅给出提示，由用户手动点击「同步到本工程」。

**被否决方案**：

- 禁止全局插件声明画面类能力（硬隔离）：迫使同一作者拆分工具与着色器包，增加分发与维护成本。
- 全局新版优先：升级全局插件会静默改变旧工程的渲染结果，违反确定性要求。

## 面板主题契约与引用型参数

### Shadow DOM 主题桥接

[PluginPanelFrame.svelte](../src/ui/plugins/PluginPanelFrame.svelte) 已通过 CSS 自定义属性继承向 Shadow Root 透传主题变量。v5 补齐：

- 在 `:host` 注入跟随 `themeFamily(mode)` 的 `color-scheme`，修正暗底模式下原生表单控件与滚动条的白底失配。
- 在 [plugin-api.md](../src/agent/plugin-api.md) 中固定语义 Token 白名单（表面色、文字色、边框、强调色、字号、圆角、间距）；未列出的内部变量不承诺跨版本兼容。

### 引用型参数

在 `PluginActionParam` 中新增引用类型（供动作、导出器与导入器表单共用），并由 [action-args.ts](../src/plugins/action-args.ts) 统一校验目标是否存在：

- `asset`：支持可选 `kind` 过滤；
- `clip`：支持可选 `kind` 与 `sourceType` 过滤；
- `track`：支持可选 `kind` 过滤。

## Agent 协同边界

按项目根约束保持能力可达：

- `exporters[].preflight` 对 Agent 开放，便于检查工程兼容性与预估输出；最终导出落盘保持壳层例外，不交给 Agent。
- `importers[]` 的核心逻辑与 `actions[]` 对齐，允许 Agent 经控制平面调用。
- 同步更新 [plugin-spec.ts](../src/agent/plugin-spec.ts)、[plugin-api.md](../src/agent/plugin-api.md) 与 [subagents.ts](../src/agent/llm/subagents.ts) 中的 `WRITE_TARGETS`。

## 分阶段落地顺序

1. **底座与体验**：应用级全局插件源、自动随工程拷贝与冲突裁决、`api.transaction` / 防重入守卫 / `permissions` 声明、面板 `color-scheme` / 语义 Token 契约、引用型参数。
2. **导出闭环**：`exporters[]` 清单与 [ExportModal.svelte](../src/ui/ExportModal.svelte) 挂载、`ExportContext`（`assets.readBlob`、`typography.rasterizeElement`、`eval`、`output`）。
3. **烘焙与编排**：`ExportContext.renderFrame`、`importers[]`、高频编排写命令扩展。

## 附录：暂不纳入主线的渲染扩展候选

以下能力涉及渲染管线或确定性契约改造，待独立评估：

- **`transitions[]`**：需对 [catalog.ts](../src/effects/transitions/catalog.ts) 双层化并接入 `TransitionParamDef` 校验。
- **`sim` / `bake` / `gpu-sim` 生成器**：需解决 Worker 隔离及 `seek(f) ≡ 顺序 step f 次` 确定性验证。
- **特效着色器高级字段**：放行 `mask: 'input'`、`glyphs`、`curveTable`、`lut`、`stateful`（协议见 [shader-def.ts](../src/effects/shader-def.ts)）。
