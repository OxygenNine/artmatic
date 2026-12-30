/**
 * api-types.ts — 插件向宿主声明的**面板 / 动作 / 宿主 API** 的类型契约。
 *
 * 单独一个文件的理由与 `typography/hook-types.ts` 完全相同：
 * `plugins/manifest.ts` 是**纯校验层**（要能在 Node 里单测、不许拖 DOM / GL /
 * 注册表进来），而 `ui/` 那一侧要实现这套 API。把类型放在这里，两边都只依赖它。
 *
 * ## 三条约定
 *
 * 1. **这里只有类型**（外加两个 const 清单），没有运行时实现。谁实现谁负责
 *    （`ui/plugins/plugin-bridge.ts`）。
 * 2. **读是冻结快照，写只走命令**。`snapshot()` / `doc()` 返回的对象是深拷贝 +
 *    `Object.freeze` 的（与 `hook-registry.ts::frozenHookInput` 同口径）：
 *    插件改它会在严格模式下抛错，而不是悄悄改掉 store 里那份。想改就走
 *    `typography.command()` / `timeline.command()`，那条路会经过控制平面的校验与 `store.commit`，
 *    于是撤销栈、脏标记、`coerceDocument` 的唯一性都不必复制第二份。
 * 3. **没有逐帧事件**。`on()` 只收 `project` / `typography` / `save` 三种
 *    （内容版本级别），且回调按微任务合并。暴露播放头等于把插件拉进 rAF 循环，
 *    直接违反「主线程每帧只做 rAF 与 uniform 写入」。
 */

import type { Label } from '../i18n/label';
import type { Asset, Project, SourceClip } from '../core/schema';
import type { TypographyDocument } from '../typography/document';
import type { ThemeFamily, ThemeMode } from '../ui/tokens';

/* ------------------------------------------------------------ 只读视图 */

/** 递归只读。工程 / 排版文档都是纯 JSON，函数与 Map 不出现，所以这样够了。 */
export type DeepReadonly<T> = T extends (infer U)[]
  ? ReadonlyArray<DeepReadonly<U>>
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

/** 画在宿主里的只读快照类型（实际对象已冻结，这里只是让作者少写错）。 */
export type PluginSnapshot = DeepReadonly<Project>;
export type PluginDocSnapshot = DeepReadonly<TypographyDocument>;

/* --------------------------------------------------------------- 面板 */

/**
 * 面板形态：
 *  - `float`：无遮罩的可拖曳浮窗（默认 360×420）；
 *  - `modal`：套 `ui/controls/Modal.svelte`，有遮罩、Esc 关闭；
 *  - `dock` ：右侧常驻列，多个面板共用一条 tab 条。
 */
export type PluginPanelKind = 'float' | 'modal' | 'dock';

/**
 * 停靠侧。只有 `dock` 读它：`left` = 紧贴左侧图标栏的那一列，`right` = 检查器之外那一列。
 *
 * 缺省 `right` 是刻意的：v3 先有的形态就是右侧，老插件一个字都不用改。
 */
export type PluginDockSide = 'left' | 'right';

/**
 * 面板的渲染函数。
 *
 * `host` 是一个**已经挂在 Shadow Root 里**的普通 `div`：插件可以自由写
 * DOM / 追加 `<style>`，而主界面的样式与它互不影响。返回值如果是函数，
 * 会在面板关闭（或插件被卸载）时调用一次 —— 定时器、`ResizeObserver`、
 * 全局事件监听都在那里清。
 *
 * **不要**在这里做重活（渲染只在面板打开时发生一次）；也不要指望宿主帮
 * 你重绘 —— 数据变了要自己订阅 `api.on('typography' | 'project')`。
 */
export type PluginPanelRender = (host: HTMLElement, api: PluginApi) => unknown;

export interface PluginPanelDef {
  id: string;
  name: Label;
  /**
   * 图标名（`ui/icons.ts` 里的具名导出）。有图标才进 Rail；
   * 不认识的图标降级成 `puzzle` 并记一条 `unknown-meta`。
   */
  icon: string | null;
  kind: PluginPanelKind;
  /**
   * 停靠侧，**只对 `dock` 有意义**（归一后一定有值，缺省 `right`）。
   *
   * 别把它当「面板放哪」的通用字段：浮窗位置在会话里（用户拖过就算用户的），
   * 只有常驻列必须由清单决定 —— 它决定的是 `.body` 里哪一条轨道被撑开。
   */
  side: PluginDockSide;
  /** 仅 `float` 用；渲染时按视口 clamp。 */
  width: number | null;
  height: number | null;
  render: PluginPanelRender;
}

/* --------------------------------------------------------------- 动作 */

/**
 * 动作 / 导出器 / 导入器参数的窄集合。
 *
 * v5 新增三种引用型参数（`asset` / `clip` / `track`）：缺省值为 `''`，
 * 可选 `required`（默认 false）与 `kind` / `sourceType` 过滤，非空时由
 * `plugins/action-args.ts` 校验目标存在且类型匹配。
 */
export type PluginActionParamType =
  | 'range'
  | 'select'
  | 'checkbox'
  | 'color'
  | 'text'
  | 'asset'
  | 'clip'
  | 'track';

export interface PluginActionOption {
  value: string;
  labelKey: Label;
}

export interface PluginActionParam {
  key: string;
  labelKey: Label;
  type: PluginActionParamType;
  defaultValue: string | number | boolean;
  /** `range` 必填。 */
  min?: number;
  max?: number;
  step?: number;
  /** `select` 必填。 */
  options?: PluginActionOption[];
  /** `text` 可选。 */
  maxLength?: number;
  /** `text` 可选。 */
  placeholderKey?: Label;
  /** 引用型参数（`asset` / `clip` / `track`）可选过滤器。 */
  kind?: 'image' | 'audio' | 'video' | 'source' | 'effect' | 'visual';
  /** `clip` 可选源类型过滤。 */
  sourceType?: SourceClip['source']['type'];
  /** 引用型参数是否必填（空串视为缺失）。缺省 false。 */
  required?: boolean;
}

/** 参数值：四种标量。缺省由宿主补齐，未知键在调用前拒绝。 */
export type PluginActionArg = string | number | boolean;
export type PluginActionArgs = Record<string, PluginActionArg>;

/**
 * 一个动作。**面板只是它的一种触发方式**：同一个函数还会经
 * `plugin_invoke` 被 Agent 调用，所以它不能依赖「面板正开着」。
 *
 * `run` 可以是 async；Agent 侧等 5 秒，超时记 `action-failed`。
 * 返回值会原样回给调用方（面板自己决定怎么显示；Agent 侧超过 16KB 截断）。
 */
export type PluginActionRun = (api: PluginApi, args: PluginActionArgs) => unknown;

export interface PluginActionDef {
  id: string;
  name: Label;
  desc: Label | null;
  params: PluginActionParam[];
  run: PluginActionRun;
}

/* ------------------------------------------------------------ 权限（v5） */

/**
 * 声明式能力权限（API v5）。
 *
 * 用于清单校验、运行期闸门与导入确认展示（**不构成 JS 沙箱**）。
 * v1–v4 老插件沿用既有隐式行为；v5 插件未声明即拒绝相应能力/命令。
 */
export const PLUGIN_PERMISSIONS = [
  'timeline:write',
  'typography:write',
  'export:fs',
  'import:file',
] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

/* ----------------------------------------------------- 导出与导入（v5） */

export type PluginExportOutputMode = 'file' | 'zip' | 'directory';

export interface PluginExportPreflightWarning {
  code: string;
  message: string;
  clipId?: string;
}

export interface PluginExportPreflight {
  warnings: PluginExportPreflightWarning[];
  estimatedBytes?: number;
  estimatedFiles?: number;
}

export interface PluginExportEntry {
  /** 包内或目录内相对路径，禁止 '..' 与绝对路径。 */
  path: string;
  data: Blob | Uint8Array | string;
}

export interface PluginExportOutput {
  readonly mode: PluginExportOutputMode;
  writeFile(name: string, data: Blob | Uint8Array | string): Promise<void>;
  writeZip(
    name: string,
    entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
  ): Promise<void>;
  writeDirectory(
    entries: AsyncIterable<PluginExportEntry> | Iterable<PluginExportEntry>,
  ): Promise<void>;
}

export interface PluginAssetMeta {
  readonly id: string;
  readonly kind: Asset['kind'];
  readonly name: string;
  readonly size?: DeepReadonly<Asset['size']>;
  readonly durationSec?: number;
  readonly hasAudio?: boolean;
}

export interface PluginEvaluatedClip {
  readonly clipId: string;
  readonly active: boolean;
  readonly localT: number;
  readonly opacity: number;
  readonly fade: number;
  readonly transform: {
    readonly x: number;
    readonly y: number;
    readonly sx: number;
    readonly sy: number;
    readonly rot: number;
  };
  readonly sourceParams: Readonly<Record<string, number | string>>;
  readonly effects: ReadonlyArray<{
    readonly id: string;
    readonly defId: string;
    readonly enabled: boolean;
    readonly params: Readonly<Record<string, number | string>>;
  }>;
}

export interface PluginEvaluatedTypographyElement {
  readonly id: string;
  readonly kind: string;
  readonly visible: boolean;
  readonly opacity: number;
  readonly frame: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly rot: number;
  };
}

export interface PluginEvaluatedTypography {
  readonly clipId: string;
  readonly localT: number;
  readonly size: { readonly w: number; readonly h: number };
  readonly elements: ReadonlyArray<PluginEvaluatedTypographyElement>;
}

export interface PluginEvalApi {
  curveAt(clipId: string, paramKey: string, tSec: number, baseValue?: number): number | null;
  clipAt(clipId: string, tSec: number): PluginEvaluatedClip | null;
  typographyAt(clipId: string, tSec: number): PluginEvaluatedTypography | null;
}

export interface PluginExportResult {
  files?: number;
  bytes?: number;
  message?: string;
}

export interface PluginExportContext {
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
      opts?: { t?: number; scale?: number; static?: boolean; size?: { w: number; h: number } },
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

export interface PluginExporterDef {
  id: string;
  name: Label;
  desc: Label | null;
  extensions: string[];
  /** 支持的落盘目标形态，归一后至少含一项，缺省 `['file']`。 */
  outputModes: PluginExportOutputMode[];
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

export interface PluginImporterDef {
  id: string;
  name: Label;
  desc: Label | null;
  extensions: string[];
  params: PluginActionParam[];
  /** 为 true 且前台已有工程时，导入弹窗会询问导入到当前工程或新建空白工程。 */
  targetProject?: boolean;
  run(api: PluginApi, file: File, args: PluginActionArgs): Promise<unknown>;
}

/* ------------------------------------------------------------ 宿主 API */

/** 命令白名单。新增一条要同时改 `ui/plugins/plugin-commands.ts` 与 `agent/plugin-spec.ts`。 */
export const PLUGIN_COMMANDS = [
  'typo_add_element',
  'typo_update_element',
  'typo_remove_element',
  'typo_set_canvas_size',
  'typo_set_theme',
  // v5 批量与编排命令（需 typography:write 权限）
  'typo_add_elements',
  'typo_update_elements',
  'typo_set_animation',
  'typo_set_camera',
  'typo_set_camera_animation',
  'typo_layout',
  'typo_reorder_element',
] as const;

export type PluginCommandName = (typeof PLUGIN_COMMANDS)[number];

/**
 * 时间轴命令白名单（`api.timeline.command()`）。
 *
 * 与 Agent 工具同名同形状，写法与排版那组一致。v5 补齐高频编排命令
 * （均需 `timeline:write` 权限，v3/v4 仅保留原有三条）。
 */
export const PLUGIN_TIMELINE_COMMANDS = [
  'set_params',
  'set_clip_props',
  'set_generator',
  // v5 高频编排命令
  'add_track',
  'remove_track',
  'add_clip',
  'add_effect_clip',
  'remove_clip',
  'move_clip',
  'resize_clip',
  'add_effect',
  'remove_effect',
  'set_curve',
  'set_beat_marks',
  'edit_sections',
  'set_project',
  'set_transition',
] as const;

export type PluginTimelineCommandName = (typeof PLUGIN_TIMELINE_COMMANDS)[number];

export type PluginNotifyKind = 'info' | 'success' | 'error';

/** 只在发生内容或主题变化时触发；播放头 / 选中 / 视图切换不算（见文件头第 3 条）。 */
export type PluginEventType = 'project' | 'typography' | 'save' | 'theme';

export interface PluginTextClip {
  clipId: string;
  /** 片段显示名（`label`）。给面板列表用，不用再自己查一遍。 */
  name: string;
}

export interface PluginThemeInfo {
  mode: ThemeMode;
  family: ThemeFamily;
}

/**
 * 插件拿到的全部宿主能力。
 *
 * 这个对象是**按 (plugin, project) 一份**的：同一个插件在
 * 两个工程标签页里各有一份实例，`snapshot()` 永远只看到**自己那个工程**。
 */
export interface PluginApi {
  readonly pluginId: string;

  /** `console` 的宿主侧收集（进插件面板的诊断，限长）。 */
  log(...args: unknown[]): void;

  /**
   * 原子事务（savepoint）：回调内所有写命令合并为一笔撤销，抛错精准回滚到本层起点。
   * 禁止在 `api.on(...)` 监听回调内开启。
   */
  transaction<T>(label: string, fn: () => T | Promise<T>): Promise<T>;

  project: {
    /** 内容版本号（`docVersion`）。插件缓存快照时用它当判据。 */
    revision(): number;
    /** 只读冻结快照；工程已关闭时 null。 */
    snapshot(): PluginSnapshot | null;
    /** 这个工程里的文本片段（排版编辑器能打开的那些）。 */
    textClips(): PluginTextClip[];
  };

  /** 工程素材元数据读取与受控导入（v5，`import` 需 `import:file` 权限）。 */
  assets: {
    list(): ReadonlyArray<PluginAssetMeta>;
    meta(assetId: string): PluginAssetMeta | null;
    import(
      input: File | { name: string; data: Blob | Uint8Array; mime?: string },
    ): Promise<PluginAssetMeta | null>;
  };

  /** 复用宿主求值逻辑（曲线 / 调制器 / 排版镜头，v5）。 */
  eval: PluginEvalApi;

  typography: {
    /** 只读冻结文档；片段不存在 / 不是文本片段时 null。 */
    doc(clipId: string): PluginDocSnapshot | null;
    /** 排版编辑器当前选中的元素（没打开排版页时为 null）。 */
    selection(): { clipId: string; elementIds: string[] } | null;
    /**
     * 受控写入。参数形状与同名 Agent 工具一致（`clipId` 可省略 = 当前文档）。
     * **一次调用 = 一笔撤销**（事务内合并）；校验在写之前，失败时抛错且不改文档。
     */
    command(name: PluginCommandName, args?: Record<string, unknown>): Promise<unknown>;
  };

  /**
   * 时间轴的受控写入。`clipId` 视命令要求（时间轴没有「当前片段」这个概念）。
   *
   * 与 `typography.command()` 同一套纪律：参数形状 = 同名 Agent 工具，
   * 一次调用 = 一笔撤销（事务内合并），校验在写之前。读用 `project.snapshot()` 找片段与
   * 特效实例（`chain[].id` / `chainIndex`）。
   */
  timeline: {
    command(name: PluginTimelineCommandName, args: Record<string, unknown>): Promise<unknown>;
  };

  ui: {
    openPanel(panelId: string): void;
    closePanel(panelId: string): void;
    /** 切到排版页并打开这个片段。 */
    openTypography(clipId: string): void;
    notify(text: string, kind?: PluginNotifyKind): void;
    /** 当前界面主题模式与亮暗族（供 Canvas2D 绘图同步，v5）。 */
    theme(): PluginThemeInfo;
  };

  state: {
    /** 插件私有的配置 / 缓存（按 (plugin, project) 落盘到 `plugins/<id>.state.json`）。 */
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };

  /** 返回退订函数。同一阶段多次变化合并成一次微任务回调。 */
  on(type: PluginEventType, fn: () => void): () => void;
}

/* ----------------------------------------------------------- 宿主注入 */

/**
 * 一份 API 的句柄。
 *
 * 单独给 dispose 而不是让 `PluginApi` 自己带：宿主卸载插件时要先让插件自己
 * 收尾（`activate` 返回的那个函数），再退订事件、把 state 刷盘 —— 后者属于
 * 实现侧的职责，不该出现在插件作者看见的 API 面上。
 */
export interface PluginApiHandle {
  api: PluginApi;
  dispose(): void;
}

/**
 * 宿主（`ui/`）注入给 `PluginHost` 的运行期。
 *
 * `plugins/` 里不许 import `ui/`（依赖方向），所以这里只有接口：
 * 装配点在 `app-boot.ts`，实现是 `ui/plugins/plugin-bridge.ts`。
 */
export interface PluginApiMeta {
  apiVersion: number;
  permissions: readonly PluginPermission[];
}

export interface PluginRuntime {
  /**
   * 为 (plugin, project) 造一份 API。工程没开 / 装配未完成时返回 null。
   *
   * ⚠️ **异步**：插件状态要先从 `plugins/<id>.state.json` 读回来，
   * 否则 `activate(api)` 里的第一次 `api.state.get()` 永远拿到 undefined
   * （而作者会以为是自己的键名写错了）。所以宿主那边的激活也是异步的。
   */
  createApi(pluginId: string, projectKey: string, meta?: PluginApiMeta): Promise<PluginApiHandle | null>;
  /** 图标名是否在本版本的图标表里（决定 `unknown-meta` 警告）。 */
  hasIcon(name: string): boolean;
}

/** `activate(api)` 的返回值：函数 = dispose，其它一律忽略。 */
export type PluginActivate = (api: PluginApi) => unknown;
