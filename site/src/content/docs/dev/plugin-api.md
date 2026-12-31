---
title: 插件 API v5 参考
description: 插件清单结构、权限、参数类型、宿主 PluginApi、导出器与导入器接口契约。
sidebar:
  order: 9
---

本页给出 Artmatic 插件 API v5 的清单结构与运行时接口契约。入门与生命周期说明见 [写一个插件](../plugins/)。

## 清单结构

模块须导出具名对象 `export const plugin = { ... }`：

```ts
interface RawPluginManifest {
  format: 'artmatic-plugin';
  apiVersion: 1 | 2 | 3 | 4 | 5;
  id: string;                 // [a-z0-9][a-z0-9._-]*，长度 <= 64
  name: string;
  version?: string;
  author?: string;
  license?: string;
  description?: string;
  permissions?: PluginPermission[];
  effects?: PluginEffectDef[];
  generators?: PluginGeneratorDef[];
  three?: PluginThreeDef[];
  typography?: { hooks?: PluginTypographyHookDef[] };
  panels?: PluginPanelDef[];
  actions?: PluginActionDef[];
  exporters?: PluginExporterDef[];
  importers?: PluginImporterDef[];
  activate?: (api: PluginApi) => void | (() => void);
}
```

- 清单至少须包含一个扩展条目或 `activate`。
- `effects`、`generators`、`three`、`typography.hooks`、`panels`、`actions`、`exporters`、`importers` 共享同一局部 `id` 命名空间，重复会被校验拒绝。

## 权限（`permissions`）

| 权限 | 门控范围 |
|---|---|
| `timeline:write` | `api.timeline.command()` |
| `typography:write` | `api.typography.command()` |
| `export:fs` | `exporters[]` |
| `import:file` | `importers[]` |

v5 插件未声明对应权限时，宿主在校验期或运行期拒绝调用。v1–v4 插件沿用原有隐式行为。

## 参数定义（`params`）

所有参数共有 `key`、`labelKey` 与 `type`。

### 画面参数（特效 / 生成器）

| `type` | 必填字段 | 说明 |
|---|---|---|
| `range` | `min`, `max`, `step`, `defaultValue` | 支持关键帧曲线 |
| `select` | `defaultValue`, `options: [{ value, labelKey }]` | 在 `setUniforms` 中按索引以 `uniform1i` 派发 |
| `checkbox` | `defaultValue`（`0` 或 `1`） | 以 `uniform1i` 派发 |
| `color` | `defaultValue`（`#rrggbb`） | 以 `uniform3f`（0..1）派发 |
| `bitmask` | `bits`, `defaultValue`, `groups` | 生成器位掩码 |
| `pattern` | `defaultValue`（string） | 生成器手绘位图 |
| `text` | `defaultValue`（string） | 文本参数 |
| `asset` | `defaultValue`（string） | 素材池图片 `assetId`，空串表示未绑定 |

### 动作 / 导出器 / 导入器参数

除 `range`、`select`、`checkbox`（`defaultValue` 须为 `0` 或 `1`）、`color`、`text` 外，v5 新增引用型参数：

| `type` | 可选过滤字段 | 说明 |
|---|---|---|
| `asset` | `kind?: 'image' \| 'audio' \| 'video'`, `required?: boolean` | 缺省 `''`，非空时校验目标存在且类型匹配 |
| `clip` | `kind?: 'source' \| 'effect' \| 'audio'`, `sourceType?`, `required?: boolean` | 校验片段存在与源类型 |
| `track` | `kind?: 'visual' \| 'audio'`, `required?: boolean` | 校验轨道存在与种类 |

## 画面扩展

- **`effects[]`**：`{ id, name, desc?, intent?, params, shader: { fragment, setUniforms, prePasses?, feedback?, hdrFeedback?, linearFilter?, opaqueOutput?, stateful? } }`。`fragment` 不重复声明共享头中的 uniform（`u_time`、`u_resolution`、`u_texture`、`u_feedback`、`u_seed` 等）。
- **`generators[]`**：`{ id, name, desc?, params, auxTextures?, fragment, setUniforms }`。`auxTextures` 条目为 `{ uniform, kind: 'asset-image' | 'logo-sdf' | 'glyph-atlas', assetParam? }`；`assetParam` 须指向同定义的 `asset` 参数，且不在 `setUniforms` 中手动绑定 sampler。
- **`three[]`**：`{ name, label, desc?, code }`。`code` 与内联 `three` 片段契约一致（`create(THREE, ctx)`、可选 `params()` / `resize` / `dispose`），片段通过 `ref: { plugin, name }` 引用。
- **`typography.hooks[]`**：`{ id, name, phase: 'open' | 'save' | 'render', run(doc, ctx) }`。`doc` 为深度冻结副本，须返回克隆修改后的完整 `TypographyDocument` 或 `undefined`；抛错或结果不合法时 fail-closed 保留原文档。

## 面板与动作

### `panels[]`

```ts
interface PluginPanelDef {
  id: string;
  name: string;
  icon?: string | null;       // ui/icons.ts 具名图标；有图标才进左侧 Rail
  kind?: 'float' | 'modal' | 'dock';
  side?: 'left' | 'right';    // 仅 dock 生效，缺省 right
  width?: number | null;      // 仅 float 生效
  height?: number | null;
  render: (host: HTMLElement, api: PluginApi) => void | (() => void);
}
```

`host` 位于开放 Shadow Root 内，宿主自动维护 `:host { color-scheme: light | dark }`，并透传语义 CSS 变量：

- 表面：`--surface-0`..`--surface-3`、`--surface-hover`、`--surface-active`
- 文本：`--text-primary`、`--text-secondary`、`--text-muted`、`--text-disabled`
- 边框：`--border`、`--border-strong`、`--border-control`、`--border-focus`
- 强调与语义：`--accent`、`--accent-strong`、`--accent-weak`、`--accent-border`、`--accent-on`、`--danger`、`--success`、`--warning`
- 排版与间距：`--font-ui`、`--font-mono`、`--fs-xs`、`--fs-sm`、`--fs-md`、`--radius-sm`、`--radius-md`、`--sp-1`..`--sp-6`

`render` 返回的清理函数在面板关闭或插件卸载时调用。数据变更通过 `api.on(...)` 自行重绘。

### `actions[]`

```ts
interface PluginActionDef {
  id: string;
  name: string;
  desc?: string | null;
  params: PluginActionParam[];
  run: (api: PluginApi, args: Record<string, string | number | boolean>) => unknown;
}
```

动作同时对插件面板与 Agent（`plugin_invoke`）开放，不可假设面板正处于打开状态。

## 宿主 `PluginApi`

按 `(pluginId, projectKey)` 独立实例化。读取返回深度冻结快照，写入一律经受控命令。

```ts
interface PluginApi {
  readonly pluginId: string;
  log(...args: unknown[]): void;
  transaction<T>(label: string, fn: () => T | Promise<T>): Promise<T>;

  project: {
    revision(): number;
    snapshot(): Readonly<Project> | null;
    textClips(): { clipId: string; name: string }[];
  };
  assets: {
    list(): ReadonlyArray<PluginAssetMeta>;
    meta(assetId: string): PluginAssetMeta | null;
    import(
      input: File | { name: string; data: Blob | Uint8Array; mime?: string },
    ): Promise<PluginAssetMeta | null>; // 需 import:file 权限
  };
  eval: PluginEvalApi;
  typography: {
    doc(clipId: string): Readonly<TypographyDocument> | null;
    selection(): { clipId: string; elementIds: string[] } | null;
    command(name: PluginCommandName, args?: Record<string, unknown>): Promise<unknown>;
  };
  timeline: {
    command(name: PluginTimelineCommandName, args: Record<string, unknown>): Promise<unknown>;
  };
  ui: {
    openPanel(panelId: string): void;
    closePanel(panelId: string): void;
    openTypography(clipId: string): void;
    notify(text: string, kind?: 'info' | 'success' | 'error'): void;
    theme(): { mode: ThemeMode; family: ThemeFamily };
  };
  state: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  on(type: 'project' | 'typography' | 'save' | 'theme', fn: () => void): () => void;
}
```

- **事务语义**：`api.transaction(label, fn)` 支持嵌套 savepoint，回调内全部写命令合并为一笔撤销；抛错时精准回滚到本层起点。禁止在 `api.on(...)` 回调内开启事务或执行写命令。
- **只读求值（`api.eval`）**：
  - `curveAt(clipId, paramKey, tSec, baseValue?)`: `number | null`
  - `clipAt(clipId, tSec)`: `{ clipId, active, localT, opacity, fade, transform, sourceParams, effects } | null`
  - `typographyAt(clipId, tSec)`: `{ clipId, localT, size, elements } | null`
- **事件**：`on()` 仅在内容版本或主题变化时按微任务合并触发，不暴露逐帧播放头事件。
- **私有状态**：`api.state` 按 `(pluginId, projectKey)` 落盘至 `plugins/<id>.state.json`。

### 受控写命令白名单

命令名与参数形状与 Agent 控制面工具一一对应：

- **`timeline.command`**（需 `timeline:write`）：
  `set_params`、`set_clip_props`、`set_generator`、`add_track`、`remove_track`、`add_clip`（支持 `kind: 'audio'`）、`add_effect_clip`、`remove_clip`、`move_clip`、`resize_clip`、`add_effect`、`remove_effect`、`set_curve`、`set_beat_marks`、`edit_sections`、`set_project`、`set_transition`。
- **`typography.command`**（需 `typography:write`）：
  `typo_add_element`、`typo_add_elements`、`typo_update_element`、`typo_update_elements`、`typo_remove_element`、`typo_set_canvas_size`、`typo_set_theme`、`typo_set_animation`、`typo_set_camera`、`typo_set_camera_animation`、`typo_layout`、`typo_reorder_element`。

## 导出器（`exporters[]`）

需声明 `export:fs`。导出器挂载于原生导出弹窗，共享导出互斥锁、进度条与取消信号。

```ts
interface PluginExporterDef {
  id: string;
  name: string;
  desc?: string | null;
  extensions: string[];
  outputModes?: ('file' | 'zip' | 'directory')[]; // 缺省 ['file']
  params: PluginActionParam[];
  preflight?(api: PluginApi, args: PluginActionArgs):
    | { warnings: { code: string; message: string; clipId?: string }[]; estimatedBytes?: number; estimatedFiles?: number }
    | Promise<...>;
  run(api: PluginApi, args: PluginActionArgs, ctx: PluginExportContext):
    Promise<{ files?: number; bytes?: number; message?: string } | void>;
}
```

### `PluginExportContext`

```ts
interface PluginExportContext {
  readonly signal: AbortSignal;
  reportProgress(ratio: number, label?: string): void;
  assets: {
    meta(assetId: string): PluginAssetMeta | null;
    readBlob(assetId: string): Promise<Blob | null>;
  };
  typography: {
    rasterizeElement(
      clipId: string,
      elementId: string,
      opts?: { t?: number; scale?: number; static?: boolean },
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
  renderVideo(
    range: { fromSec: number; toSec: number },
    opts?: {
      onlyTrackId?: string;
      size?: { w: number; h: number };
      fps?: number;
      bitrate?: number;
      onProgress?: (ratio: number) => void;
    },
  ): Promise<Blob | null>;
  output: PluginExportOutput;
}
```

### `PluginExportOutput`

宿主在进入 `run()` 前已在用户点击手势内完成文件或目录目标申请；不支持 `showDirectoryPicker` 的浏览器（如 Firefox）自动禁用 `directory` 模式，`file` 与 `zip` 走流式写入或下载回退。

```ts
interface PluginExportOutput {
  readonly mode: 'file' | 'zip' | 'directory';
  writeFile(name: string, data: Blob | Uint8Array | string): Promise<void>;
  writeZip(
    name: string,
    entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
  ): Promise<void>;
  writeDirectory(
    entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
  ): Promise<void>;
}

interface PluginExportEntry {
  path: string; // 相对路径，禁止绝对路径、盘符与 '..'
  data: Blob | Uint8Array | string;
}
```

- `mode === 'file'` 仅调用 `writeFile(name, data)`（文件名在前，数据在后）。
- `mode === 'zip'` 仅调用一次 `writeZip(name, entries)`，传完所有条目后宿主自动结束并关闭压缩流；切勿在循环内反复调用。
- `mode === 'directory'` 调用 `writeDirectory(entries)` 逐项原子写入。

## 导入器（`importers[]`）

需声明 `import:file`。挂载于拖拽与素材池导入分流路径。

```ts
interface PluginImporterDef {
  id: string;
  name: string;
  desc?: string | null;
  extensions: string[];          // 小写带点后缀，如 '.otio'、'.osu'
  params: PluginActionParam[];
  targetProject?: boolean;       // 为 true 且当前已有工程时，弹窗询问导入当前工程或新建空白工程
  run(api: PluginApi, file: File, args: PluginActionArgs): Promise<unknown>;
}
```

- 内置媒体、字幕、字体与工程包扩展名永远优先，插件不可劫持。
- 当用户选择「新建空白工程」时，宿主先创建新工程并将当前工程级插件克隆过去，再执行 `run()`。
- 涉及多次时间轴写入的导入器应以 `api.transaction()` 包裹，确保单笔撤销与失败回滚。
