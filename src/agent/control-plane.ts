/**
 * control-plane.ts — ★ 控制平面：agent 的唯一操作面（方案 `docs/agent-control-plane.md`）。
 *
 * 四类能力全部**复用既有内核**，一行求值路径都不新开：
 *
 * | 能力 | 落点 | 纪律 |
 * |---|---|---|
 * | 读 | `store.project` → `scene.ts` | 紧凑、确定、可序列化；纯读无副作用 |
 * | 写 | `ProjectStore` 的既有方法 | 每一笔都入撤销栈；**不许裸改 `project`** |
 * | 看 | `renderer.renderFrame` + `readPixels` | 出图只准「临时钉尺寸 + 用完还原」 |
 * | 导 | `runExport` + 三个 `FrameSink` | 与导出面板同一条驱动循环 |
 *
 * ## 关于 `t` 的单位
 *
 * **秒**，并且一律吸附到帧栅格（`round(t·fps)/fps`）。理由见 `types.ts` 顶部。
 * 要帧号的地方字段名一律带 `Frame`（`frameRange.from` / `frameStep`）。
 *
 * ## 关于 `label`
 *
 * 方案 §4 说写类的 label 统一形如 `agent:<tool>`。这里只在**自己 `commit`** 的
 * 那几处做到了；包给 `ProjectStore` 既有方法的那些（`addTrack` / `setFps` /
 * `setTransitionOut` …）用的是 store 自己的 i18n 标签 —— 要统一就得给那些方法
 * 加一个 label 参数，而方案 §2.1 明确「内核一行不改」。另外 `CommandStack` 的
 * `onChange(label)` 目前无人消费（`ProjectStore` 收到 label 就直接丢掉），所以
 * 这个差异对用户不可见。将来做「撤销历史」面板时若要区分 agent 的改动，
 * 得先把 label 透出来 —— 那是另一件事。
 *
 * @remarks
 *
 * ## 四条容易静默坏掉的纪律（方案 §2.4）
 *
 * 1. **写操作一律走 `ProjectStore` 的方法**（`commit` / `beginTx→endTx`）。
 *    裸改的后果不是「看起来不对」，是撤销栈整个错乱 —— agent 的改动用户撤不掉。
 * 2. **读接口不得有副作用**：不推 `playT`、不改 `store.version`、不 `setExportSize`。
 * 3. **出图必须还原尺寸**：`setExportSize` → 渲 → `clearExportSize` + `syncSize`。
 *    忘了还原的表现是「预览停在导出分辨率」，而且不报错（`main.ts:234-235`）。
 * 4. **不新增语义**：本文件里的每个写方法都在 `ProjectStore` 里有唯一对应项
 *    （映射表见方案 §3.3）。「更聪明的打包方法」是活的来源。
 */

import {
  BLEND_MODES,
  SCHEMA_VERSION,
  migrateProject,
  newId,
  textClipCountUsingTheme,
  type AnyClip,
  type BlendMode,
  type EffectClip,
  type OverlapBehavior,
  type Project,
  type SourceClip,
  type VisualTrack,
  type ThreeSource,
  type Track,
} from '../core/schema';
import type { Curve } from '../core/curve';
import {
  addClipKindAllowed,
  addClipKindsForProfile,
  applyProfileToCapabilities,
  frozenClipCurveKeyAllowed,
  isFrozenSourceType,
  type AgentProfileId,
} from './profile';
import { hashSeed, mulberry32 } from '../core/prng';
import { randomizeValues } from '../core/randomize';
import { maskRefCreatesCycle, maskRefOf, sanitizeMaskRef, type MaskRef } from '../core/mask';
import { sanitizeBeatMarks } from '../core/beat-marks';
import { isIssueColor, normalizeIssueSpan, type IssuePatch } from '../core/issues';
import type { CaptureSurface } from '../render/capture-surface';
import { MAX_SEQUENCE_FRAMES, SHEET_GAP, sheetLayout } from './shot-size';
import {
  SUBTITLE_PARAMS,
  SUBTITLE_STYLE_KEYS,
  applySubtitleParam,
  readSubtitleParam,
  sanitizeSubtitleText,
  subtitleParamDef,
  type SubtitleParamKey,
} from '../core/subtitle';
import { tr } from '../i18n/index.svelte';
import type { ProjectStore } from '../core/project-store';
import type { Renderer } from '../engine/renderer';
import { frameOf, timeOf } from '../engine/clock';
import { timeAtBeat } from '../core/time';
import { buildStack, transitionSources, walkOps } from '../engine/stack';
import { resolveTransition, transitionCut, type TransitionSide } from '../core/transitions';
import { activeRangeOf, newRange, nextRangeName, normalizeRange, rangeFrames } from '../core/preclip';
import { defaultValues, type ParamDef } from '../effects/types';
import { EFFECT_CATALOG, isEffectArchived } from '../effects/catalog';
import { sheetWarmupFrames, shaderNeedsHistory, warmupTimesFor } from '../effects/history';
import { defaultEffectValues, getEffect, listEffects } from '../effects/registry';
import { TRANSITION_CATALOG } from '../effects/transitions/catalog-info';
import {
  EFFECT_INTENTS,
  TRANSITION_INTENTS,
  effectIntentOf,
  transitionIntentOf,
  type EffectIntentId,
  type TransitionIntentId,
} from '../effects/taxonomy';
import { listTransitions } from '../effects/transitions/registry';
import { ALGO_CATALOG, algoGroupOf } from '../algos/catalog';
import { resolveLabel } from '../i18n/label';
import { contrastRatio } from '../core/color';
import {
  designTokensEqual,
  projectDesignTokens,
  mergeDesignTokens,
  type DesignTokens,
} from '../core/design-tokens';
import { clipPaletteTheme, projectPaletteTheme } from '../core/palette';
import {
  BUILTIN_THEMES,
  PALETTE_ROLES,
  isKnownTheme,
  mergeThemeColors,
  paletteRoleColors,
  themeById,
  themeIds,
} from '../typography/theme';
import { paletteDescription } from '../typography/palette-catalog';
import { effectThumbUrl, transitionThumbUrl, algoThumbUrl } from '../assets/thumbnails';
import { familyRenders } from '../typography/font-registry';
import { buildFontInventory, classifyLocalFamilies, inferFontTraits } from '../typography/font-inventory';
import {
  BUILTIN_FONT_DEFS,
  FONT_PAGE_SIZE,
  detectFontOs,
  fontSampleFor,
  sliceFontPage,
  sortFontDefs,
  systemFontDefs,
  type FontOs,
  type SystemFontDef,
} from '../typography/system-fonts';
import { defaultParams, getGenerator, listGenerators } from '../algos/registry';
import { labelAfterGeneratorChange } from '../algos/clip-label';
import { threeParamDefs } from '../algos/three-generator';
import { encodePattern } from '../algos/pattern-codec';
import { bitmapFromImageBlob } from '../algos/pattern-image';
import { gridSizeFromDefs } from '../algos/grid-dims';
import { coerceCropEdges, coerceKeySettings, coerceQuadCorners, identityCrop, isIdentityCrop } from '../core/image-fx';
import { defaultTransitionValues, getTransition } from '../effects/transitions/registry';
import { Mp4Sink, probeMp4Codec } from '../exporters/mp4-sink';
import { PngSequenceSink } from '../exporters/png-sequence';
import { GifSink, GIF_SINK_CODEC } from '../exporters/gif-sink';
import { planGif } from '../exporters/gif-plan';
import { mixdown } from '../exporters/mixdown';
import { ExportCancelled, runExport, type ExportOptions } from '../exporters/export-runner';
import { exportOwner, tryAcquireExport } from '../exporters/export-gate';
import { compileAll, type CompileResult } from '../effects/compile-all';
import { estimateTempo } from '../audio/tempo';
import { analyzeAsset } from '../audio/analysis';
import { clearMusicMaps, musicMapFor, pickAnalysisClip } from '../audio/music-store';
import { drawMusicMap, layoutMusicMap, MAP_COLORS } from './music-map-draw';
import { createTypographyDocument } from '../typography/document';
import type { TrackKey } from '../typography/animation-tracks';
import { makeAudioClip, makeEffectClip, makeSourceClip, type EffectClipInput, type SourceClipInput } from './clip-factory';
import { compileThreeCode, coerceThreeValue, readThreeParams, THREE_CODE_MAX_CHARS } from '../three/code';
import { resolveThreeCode, threeRefOf } from '../three/ref';
import { grepSource, viewSource } from './plugin-text';
import {
  exprFunctions,
  getCapabilities,
  getPaletteCapabilities,
  getTypographyCapabilities,
  selectTypographyCapabilities,
} from './capabilities';
import { frameSignatureOf } from './frame-signature';
import { buildClipView, buildSceneSnapshot, issueViews, projectStats, type ProjectStats } from './scene';
import * as typo from './typography';
import type { TypographyThemeScope } from './typography';
import {
  checkPlugin,
  discardPlugin,
  editPlugin,
  grepPlugin,
  installPlugin,
  listPlugins,
  removePlugin,
  tryPlugin,
  viewPlugin,
  draftSource,
  type DraftStore,
} from './plugin-author';
import { helpText } from './plugin-spec';
import { resolveDefId } from './def-aliases';
import {
  applyLayoutEdit,
  layoutEditFromArgs,
  layoutGeneratorCatalog,
  layoutLightCatalog,
  layoutReadView,
  layoutShapeCatalog,
  type LayoutEditInput,
  type LayoutReadView,
} from './layout3d-ops';
import type { Layout3DDoc } from '../layout3d/document';
import { readSkillSource, skillIndexText } from './skills/registry';
import {
  MAX_MODULATORS,
  MOD_DEFAULT_GAIN,
  modulatorRefs,
  type Modulator,
} from '../core/modulation';
import { defaultModulatorExpr, parseCached } from '../core/expr';
import {
  CONTROL_API_VERSION,
  ControlFailure,
  fail,
  ok,
  type AssetRangesView,
  type Capabilities,
  type CapabilityDetail,
  type AnalyzeMusicView,
  type ClipView,
  type ControlContext,
  type ControlResult,
  type DescribeInfo,
  type ExportRequest,
  type ExportArtifact,
  type ExportArtifactBase64,
  type ExportState,
  type ExprFnView,
  type IssueEditView,
  type IssueOp,
  type ModulatorView,
  type FrameSignature,
  type OpenProjectView,
  type NewProjectSpec,
  type OpenedProjectBrief,
  type PluginCheckView,
  type PluginEditResult,
  type PluginGrepResult,
  type PluginInfoView,
  type PluginTryResult,
  type PluginUiCapability,
  type PluginViewResult,
  type RenderOnly,
  type MediaPoolOp,
  type MediaPoolSnapshot,
  type ImportMediaRequest,
  type ImportMediaView,
  type SceneDetail,
  type SceneIdSnapshot,
  type SceneSectionView,
  type ThreeProbeView,
  type ThreeGrepResult,
  type ThreeViewResult,
  type SceneSnapshot,
  type ScenePaletteView,
  type SceneVersion,
  type SectionOp,
  type SkillView,
  type TypographyDocIdView,
  type TypographyDocView,
  type TypographyElementInput,
  type TypographyElementPatch,
  type TypographyElementUpdate,
  type TypographyElementView,
  type TypographyCapabilities,
  type TypographyCapabilitiesQuery,
  type TypographyCapabilitiesView,
  type TypographyLayoutRequest,
  type TypographyMeasure,
  type UndoState,
  type AgentMemoKind,
  type DemoOpenView,
  type DemoSearchQuery,
  type DemoSearchView,
} from './types';
import type { UiContextSnapshot } from './context';

/* --------------------------------------------------------------- 小工具 */

const label = (tool: string) => `agent:${tool}`;

function paletteDisplayName(t: { name?: string; labelKey?: string; id: string }): string {
  return t.name ?? (t.labelKey ? tr(t.labelKey as never) : t.id);
}

/** 工程色板（或某个片段生效的色板）→ 读回摘要。 */
function paletteViewOf(project: Project, clip?: AnyClip | null): ScenePaletteView {
  const theme = clip ? clipPaletteTheme(project, clip) : projectPaletteTheme(project);
  return {
    id: theme.id,
    name: paletteDisplayName(theme),
    builtin: BUILTIN_THEMES.some((t) => t.id === theme.id),
    description: paletteDescription(theme),
    roles: paletteRoleColors(theme),
  };
}

/** 片段显式挂的私有色板 id（文本片段是 doc.theme）。 */
function privatePaletteIdOf(clip: AnyClip): string | undefined {
  if (clip.kind === 'source' && clip.source.type === 'text') return clip.source.doc.theme;
  if (clip.kind === 'source' || clip.kind === 'effect') return clip.palette;
  return undefined;
}

/** 素材的预剪辑范围 → 控制平面的读回形状（帧数与秒都给，调用方不必自己算）。 */
function rangesView(store: ProjectStore, assetId: string): AssetRangesView {
  const asset = store.project.assets[assetId];
  if (!asset) throw new ControlFailure('not-found', tr('agent.args.unknownAsset', { id: assetId }));
  const fps = store.project.fps;
  const ranges = (asset.ranges ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    inSec: r.inSec,
    outSec: r.outSec,
    frames: rangeFrames(r, fps),
  }));
  return {
    assetId,
    durationSec: asset.durationSec ?? null,
    fps,
    ranges,
    activeRangeId: activeRangeOf(asset)?.id ?? null,
  };
}

/** 与导出面板同档位（`ui/export.ts` 的 GIF_DEFAULT_*）。agent 也可以直接给 size。 */
const GIF_FALLBACK_WIDTH = 480;
const GIF_FALLBACK_FPS = 12.5;
const GIF_MAX_COLORS = 256;

const MIME: Record<ExportRequest['format'], string> = {
  mp4: 'video/mp4',
  png: 'application/zip',
  gif: 'image/gif',
};

interface Size {
  w: number;
  h: number;
}

/** 0..1 的裁切框（`render_frame` 的局部放大）。 */
interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** H.264 的 4:2:0 需要偶数边长；统一到偶数，免得编码器静默裁一列。 */
function normalizeSize(size: Size): Size {
  return {
    w: Math.max(2, Math.round(size.w / 2) * 2),
    h: Math.max(2, Math.round(size.h / 2) * 2),
  };
}

/**
 * 取帧尺寸：夹到**工程分辨率**。
 *
 * 两条理由，都跟「取帧是一次观察」有关：
 *  - 比成片更清楚是没有意义的：那些像素不存在，放大只花显存与 base64；
 *  - `normalizeSize` 不设上限，一个 `{w:7680,h:4320}` 的请求会让离屏面去申请
 *    一张 132 MB 的目标 —— 模型并不知道自己在申请什么。
 *
 * 等比缩到上限之内（不改变画幅），再取偶。
 */
function clampShotSize(size: Size, resolution: Size): Size {
  const n = normalizeSize(size);
  const capW = Math.max(2, resolution.w);
  const capH = Math.max(2, resolution.h);
  if (n.w <= capW && n.h <= capH) return n;
  const k = Math.min(capW / n.w, capH / n.h);
  return normalizeSize({ w: n.w * k, h: n.h * k });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 定长数值数组（贝塞尔手柄）。`Number.isFinite(Number(x))` 会把字符串 "1" 放进来。 */
function isNumberArray(v: unknown, len: number): v is number[] {
  return (
    Array.isArray(v) &&
    v.length === len &&
    v.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

/** `Record<string, number | string>` 的校验 + 拷贝（拒绝 NaN / 对象 / 数组）。 */
function checkScalars(values: unknown, what: string): Record<string, number | string> {
  if (!isRecord(values)) {
    throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what }));
  }
  const out: Record<string, number | string> = {};
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) {
        throw new ControlFailure('invalid-argument', tr('agent.args.notFinite', { what, key: k }));
      }
      out[k] = v;
    } else if (typeof v === 'string') {
      out[k] = v;
    } else {
      throw new ControlFailure('invalid-argument', tr('agent.args.notScalar', { what, key: k }), {
        key: k,
      });
    }
  }
  return out;
}

/**
 * 只保留这个特效 / 生成器**声明过**的参数键。
 *
 * 别的键会被渲染路径静默忽略（uniform 写不进去），于是 agent 会看到「参数设了
 * 但画面没变」而完全不知道原因。这里是唯一能提前拦住它的地方。
 */
function checkKnownKeys(values: Record<string, number | string>, known: string[], what: string): void {
  const unknown = Object.keys(values).filter((k) => !known.includes(k));
  if (unknown.length > 0) {
    throw new ControlFailure(
      'invalid-argument',
      tr('agent.args.unknownKeys', { what, keys: unknown.join(', ') }),
      { unknown, known },
    );
  }
}

/**
 * `asset` 型参数的写入前置（第一个使用者是粒子的精灵 / 发射密度图）。
 *
 * 模型会凭空编一个 assetId；不留这一关的话回执说「改好了」，渲染侧
 * `AssetResolver` 返回 null → 静默回退无贴图，模型只能靠截图反推自己写错了。
 * 空串是合法的（= 解绑），非空必须指向工程里一张**图片**（不收视频 / 音频 / LUT）。
 */
function checkAssetParams(
  values: Record<string, number | string>,
  defs: ParamDef[],
  assets: Record<string, { kind?: string }>,
): void {
  for (const p of defs) {
    if (p.type !== 'asset') continue;
    const v = values[p.key];
    if (v === undefined) continue;
    if (typeof v !== 'string') {
      throw new ControlFailure('invalid-argument', tr('agent.args.assetMustBeId', { key: p.key }));
    }
    if (v && assets[v]?.kind !== 'image') {
      throw new ControlFailure('invalid-argument', tr('agent.args.unknownAsset', { id: v }), {
        key: p.key,
      });
    }
  }
}

/** `ParamDef[]` → 参数键列表（校验用）。 */
function paramKeys(params: ParamDef[] | undefined): string[] {
  return (params ?? []).map((p) => p.key);
}

/** 媒体池动作白名单（顺序即工具描述里的顺序）。 */
const MEDIA_POOL_OPS: MediaPoolOp[] = [
  'collect',
  'relink',
  'restore',
  'trash',
  'delete',
  'trash_all',
  'delete_all',
  'clear_trash',
  'cleanup_orphans',
];

/* ------------------------------------------- 片段视觉字段（key / quad / crop）
 *
 * 校验在 `core/image-fx.ts`：排版图片元素与片段共用同一组字段，两份校验必然分叉。
 */

async function bytesToBase64(buf: Uint8Array): Promise<string> {
  let latin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    latin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return btoa(latin);
}

/* ------------------------------------------------------------------ 契约 */

/** 事务所有者：整轮对话的事务不允许被模型工具提前关掉。 */
export type TxOwner = 'session' | 'model';

export type SheetTargetScope = 'frame' | 'clip' | 'track' | 'cut';

export interface SheetTarget {
  scope: SheetTargetScope;
  clipId?: string;
  trackId?: string;
  side?: 'in' | 'out';
  t?: number;
}

export interface VariantSheetRequest {
  kind: 'effect' | 'transition' | 'generator';
  group?: string;
  ids?: string[];
  page?: number;
  target?: SheetTarget;
  cols?: number;
  size?: Size;
  signal?: AbortSignal;
}

export interface SheetCellInfo {
  index: number;
  id: string;
  name: string;
  desc?: string;
  /** 静态缩略图缺失（插件或资源未导出）。 */
  missing?: boolean;
  /** 现场转场格子的进度标记（0..1）。 */
  progress?: number;
}

export interface VariantSheetResult {
  png: Uint8Array;
  w: number;
  h: number;
  cols: number;
  rows: number;
  mode: 'static' | 'live';
  page: number;
  pageCount: number;
  total: number;
  cells: SheetCellInfo[];
}

export interface ParamSweepRequest {
  clipId: string;
  /** 特效实例 id（缺省按 defId 或唯一实例解析）。 */
  instanceId?: string;
  /** 特效 defId（缺省用唯一实例 / 所在片段）。 */
  defId?: string;
  param: string;
  values?: number[];
  from?: number;
  to?: number;
  steps?: number;
  t?: number;
  only?: RenderOnly;
  size?: Size;
  signal?: AbortSignal;
}

export interface LayerSheetRequest {
  t?: number;
  trackIds?: string[];
  clipIds?: string[];
  effects?: 'compare' | 'only';
  size?: Size;
  signal?: AbortSignal;
}

export interface FontSheetRequest {
  page?: number;
  scope?: 'system' | 'builtin' | 'all' | 'user';
  sample?: string;
  families?: string[];
  size?: Size;
}

export interface FontSheetResult {
  png: Uint8Array;
  w: number;
  h: number;
  page: number;
  pageCount: number;
  total: number;
  /** 实际采用的来源（system 不可用时退回 builtin；user = 本机用户自装）。 */
  source: 'system' | 'builtin' | 'user';
  os: FontOs;
  cells: { index: number; family: string; role: string; scripts: string[]; resolved: boolean }[];
  /** 显式 `families` 里本机渲染不出来的族名（声明了但没装，绝不静默画成回落字体）。 */
  missing: string[];
}

export interface PaletteSheetRequest {
  /** 要预览的方案 id 列表（省略 = 当前工程色板）。每页 6 套。 */
  paletteIds?: string[];
  /** 临时角色/槽位覆盖：在这些方案之上先补一份预览方案（`roles` 也接受槽位名）。 */
  roles?: Record<string, string>;
  /** `roles` 预览方案的基准 id（缺省 = 当前工程色板）。 */
  base?: string;
  page?: number;
}

export interface PaletteSheetCell {
  index: number;
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  roles: Record<string, string>;
  colors: Record<string, string>;
  /** WCAG 对比度（1..21，0 = 颜色解析失败）。 */
  contrast: {
    textOnBg: number;
    mutedOnBg: number;
    accentOnBg: number;
    bgOnInk: number;
    accentOnInk: number;
    mutedOnInk: number;
  };
}

export interface PaletteSheetResult {
  png: Uint8Array;
  w: number;
  h: number;
  page: number;
  pageCount: number;
  total: number;
  cells: PaletteSheetCell[];
}

export interface PaletteSaveInput {
  /** 更新已有自定义方案（必须存在）；省略 = 新建。 */
  id?: string;
  /** 复制基准（内置或自定义方案 id）；省略 = 当前工程色板 / 片段色板。 */
  base?: string;
  name?: string;
  description?: string;
  /** 局部色槽 / 角色补丁（`accent`、`bg` 这类角色名会映射到对应槽位）。 */
  colors?: unknown;
  /** 保存后应用到哪里；省略 = 有 clipId 时为 clip，否则 project。 */
  apply?: 'project' | 'clip' | 'none';
  clipId?: string;
}

export interface AgentControlPlane {
  /* 元信息 */
  describe(): Promise<ControlResult<DescribeInfo>>;
  /* 读 */
  getScene(opt?: { t?: number; detail?: SceneDetail }): Promise<ControlResult<SceneSnapshot | SceneIdSnapshot>>;
  getCapabilities(
    opt?: { detail?: CapabilityDetail; ids?: string[] },
    profile?: AgentProfileId,
  ): Promise<ControlResult<Capabilities>>;
  /**
   * 读一份**给模型看的笔记**（`<工程>/agent/project.md` 或 `plan.md`）。
   *
   * 与 `getScene` 的区别：那是工程真相，这是过程（进度 / 色板 / 计划）。
   * 不在工程里 ⇒ 返回 `null`，**不是错误**：还没写过是正常状态。
   */
  readAgentMemo(kind: AgentMemoKind): Promise<ControlResult<{ text: string; rev: string } | null>>;
  /** 写一份笔记。超长**拒绝**（不静默截断），由调用方决定怎么告诉模型。 */
  writeAgentMemo(
    kind: AgentMemoKind,
    text: string,
  ): Promise<ControlResult<{ rev: string }>>;
  /**
   * 排版能力清单。缺省返回**分段索引**（完整 58k+ 字符会超工具结果上限）；
   * 给 `sections` 取对应顶层段，`generatorIds` 过滤生成器段。
   */
  getTypographyCapabilities(
    opt?: TypographyCapabilitiesQuery,
  ): Promise<ControlResult<TypographyCapabilitiesView>>;
  getTypographyDoc(
    clipId: string | undefined,
    detail?: 'ids' | 'full',
  ): Promise<ControlResult<TypographyDocView | TypographyDocIdView>>;
  getClip(clipId: string): Promise<ControlResult<ClipView | null>>;
  /**
   * 3D 草稿的读口（`layout3d` 工具集）。
   *
   * `detail:'tree'`（缺省）给树结构与参数、**不给**挤出轮廓的正文；
   * `'full'` 才带 `path`；`'shapes'` 只给形状目录（新建之前查参数用）。
   */
  layout3dRead(
    clipId?: string,
    opt?: { detail?: 'tree' | 'full' | 'shapes' },
  ): Promise<
    ControlResult<
      | LayoutReadView
      | {
          shapes: ReturnType<typeof layoutShapeCatalog>;
          generators: ReturnType<typeof layoutGeneratorCatalog>;
          /** 元素式光源的字段区间 / 每种灯的默认值（3D 打光之前先查这张表）。 */
          lights: ReturnType<typeof layoutLightCatalog>;
        }
    >
  >;
  /**
   * 3D 草稿的写口。`input` 是**扁平的 op 参数**（`{ op:'add', type:'box', ... }`）——
   * 与应用内 Agent、MCP 网关三条入口同一形状，转换只在
   * `agent/layout3d-ops.ts::layoutEditFromArgs` 里做一次。
   */
  layout3dEdit(
    clipId: string,
    input: Record<string, unknown>,
  ): Promise<
    ControlResult<{
      changed: string[];
      nodeId?: string;
      nodeIds?: string[];
      counts: LayoutReadView['counts'];
    }>
  >;
  /**
   * 草稿 → **three.js 片段**（同轨紧邻，草稿保留）。
   *
   * 转换在控制平面里做而不是控制器里：它要读几何（`import('three')`），
   * 而「Agent 想要一份能改代码的版本」这件事与界面无关。
   */
  layout3dConvert(
    clipId: string,
    opt?: { trackId?: string },
  ): Promise<ControlResult<{ clipId: string; warnings: string[] }>>;
  /**
   * 工程规模的一次算全（`project_stats` 工具）。
   *
   * 纯数据来自 `scene.ts::projectStats`，这里只补一个宿主才知道的
   * `assetBytes`（要 `AssetStore`）。`project.duration`（时间轴长度）与
   * `clipSeconds`（片段 span 之和）**不是一回事**：跨轨重叠时后者更大。
   */
  projectStats(): Promise<ControlResult<ProjectStats & { assetBytes: number | null }>>;
  /**
   * 事务的当前状态。**同步**：读的是控制平面闭包里那两个标志，没有 IO。
   *
   * 写栅栏用它判「父轮还在不在事务里」—— 父轮 `endTx` 之后，子代理的写会退化成
   * 一笔笔独立撤销记录，「撤销本轮」就撤不掉它们了。
   */
  txState(): { open: boolean; owner: TxOwner | null };
  listProjects(): Promise<ControlResult<OpenProjectView[]>>;
  /** 媒体池快照：每条素材的归属 / 字节 / 引用次数 + 磁盘占用。 */
  listMediaPool(): Promise<ControlResult<MediaPoolSnapshot>>;
  /**
   * 媒体池动作。**默认要用户确认**（偏好 `mediaPoolConfirm`）：未确认时返回
   * `needs-approval`，`confirm: true` 只由会话层在用户点过之后传。
   */
  mediaPoolOp(req: {
    op: MediaPoolOp;
    assetId?: string;
    confirm?: boolean;
  }): Promise<ControlResult<{ op: string; changed: number; bytes?: number }>>;
  /**
   * 导入一份素材（v7）。**音频分析唯一的入口**：`analyze_music` 要的是音频片段，
   * 而在此之前客户端没有办法把音频带进工程。
   *
   * 默认顺手建一条片段（否则拿到素材也没法分析）；同内容复用已有素材。
   */
  importMedia(req: ImportMediaRequest): Promise<ControlResult<ImportMediaView>>;
  /**
   * 改素材的**展示名**（媒体池里显示的那个名字）。
   *
   * 只改工程里的 `assets[id].name`：磁盘文件名、落盘路径、linked 的原文件路径
   * 一个都不动。**不经过 `mediaPoolConfirm`** —— 它不碰用户的文件。
   */
  renameAsset(assetId: string, name: string): Promise<ControlResult<{ assetId: string; name: string }>>;
  undoState(): Promise<ControlResult<UndoState>>;
  /**
   * 场景版本（内容版本 + 播放头）。给会话层的**重复调用判据**用：
   * `render_frame` 的同一组参数在工程变化之后是**有意义的重试**，不该被
   * 「你调用过三次了」拦住。
   */
  sceneVersion(): Promise<ControlResult<SceneVersion>>;
  /**
   * 用户此刻的界面状态（播放头 / 在哪一页 / 选中了什么）。
   *
   * **不是工具**：只在会话层拼系统提示时被读一次（`context.ts::renderUiContext`）。
   * 模型不该自己调它 —— 它拿到的那段就是最新的，多一次往返只会更旧。
   * 同步返回：读的是宿主注入的钩子（`ControlContext.getUiContext`），没有异步步骤。
   */
  getUiContext(): UiContextSnapshot | null;
  /** 按需取协议 / 模型说明（plugin-api · timeline · typography · workflow · images）。 */
  help(topic?: string): Promise<ControlResult<{ topic: string; text: string }>>;
  /**
   * 读一份技能（`src/agent/skills/builtin/`）。
   *
   * 省略 `name` = 返回索引（一级披露的同一段文本）。`file` 是
   * `references/` 下的文件名，走三级披露。
   *
   * 为什么它是工具而不是系统提示的一部分：正文可能有几 KB，而一份技能在
   * 一次会话里通常只用到一两次。索引在系统提示里（`llm/prompt.ts`），
   * 正文只在这里出现 —— 两条路径都读同一份 `SKILLS`，不会漂。
   */
  readSkill(name?: string, file?: string): Promise<ControlResult<SkillView>>;
  /**
   * 着色器体检：把上下文里**所有**着色器编一遍（特效 + realtime 算法 + 全部转场）。
   *
   * 为什么 agent 需要它：着色器是**惰性编译**的，一个语法错误的
   * GLSL 在它被用到之前不报任何错。agent 在一次挂完一批特效之后自查一遍，是它
   * **唯一**能提前发现自己选错了特效 / 参数的手段（`effects/compile-all.ts`）。
   */
  compileAll(): Promise<ControlResult<{ okCount: number; total: number; failures: CompileResult[] }>>;
  /* ------------------------------------------------------------ 范例库 */
  /**
   * 搜索范例库（纯索引，零 GPU）。
   *
   * 两阶段是硬要求：先用它挑条目，再 `demoOpen` 一次只开一个 —— 全开等于
   * 几十次 `get_scene`。
   */
  demoSearch(query?: DemoSearchQuery): Promise<ControlResult<DemoSearchView>>;
  /**
   * 打开一条范例 → 无头沙盒会话，并把后续工具的目标切到沙盒。
   *
   * 同一时刻只允许一个沙盒；用户工程、撤销栈、手柄状态都不受影响。
   */
  demoOpen(id: string): Promise<ControlResult<DemoOpenView>>;
  /** 关闭当前沙盒并释放离屏渲染器；目标切回用户工程。 */
  demoClose(): Promise<ControlResult<{ closed: boolean; was: string | null }>>;

  /* 写 */
  /** `at` = 插入下标（0 = 最前景）；缺省时视觉轨进最前、音频轨接在最后。 */
  addTrack(kind: 'visual' | 'audio', name?: string, at?: number): Promise<ControlResult<{ trackId: string }>>;
  removeTrack(trackId: string): Promise<ControlResult<{ removed: string }>>;
  moveTrack(from: number, to: number): Promise<ControlResult<{ moved: boolean }>>;
  setTrack(
    trackId: string,
    patch: { enabled?: boolean; name?: string; muted?: boolean },
  ): Promise<ControlResult<{ changed: boolean; enabled: boolean; name: string; muted: boolean | null }>>;
  addClip(
    trackId: string,
    input: SourceClipInput | (Omit<SourceClipInput, 'kind'> & { kind: 'audio' }),
    profile?: AgentProfileId,
  ): Promise<ControlResult<{ clipId: string; start: number; end: number; three?: ThreeProbeView }>>;
  addEffectClip(trackId: string, input: EffectClipInput): Promise<ControlResult<{ clipId: string }>>;
  removeClip(clipId: string): Promise<ControlResult<{ removed: string }>>;
  moveClip(clipId: string, targetTrackId: string, newStart: number): Promise<ControlResult<{ start: number; end: number }>>;
  resizeClip(clipId: string, edge: 'start' | 'end', time: number): Promise<ControlResult<{ start: number; end: number }>>;
  splitClip(clipId: string, at: number): Promise<ControlResult<{ leftId: string; rightId: string | null }>>;
  /** 复制出来的片段：把**锚定到拍**的关键帧按当前起点整体平移（见 core/clip-key-sync.ts）。 */
  syncClipKeyframes(clipId: string): Promise<ControlResult<{ shifted: number }>>;
  setClipProps(
    clipId: string,
    patch: Record<string, unknown>,
  ): Promise<ControlResult<{ changed: boolean; applied: Record<string, unknown> }>>;
  setClipSourceParams(
    clipId: string,
    params: Record<string, number | string>,
    profile?: AgentProfileId,
  ): Promise<ControlResult<{ changed: boolean; values: Record<string, number | string> }>>;
  /**
   * 「一键随机」：按参数表里声明的规则重抽一组值，**一笔撤销**写进工程。
   * `keys` 限定只随机某几个（「只换配色」），不传 = 全部可随机项。
   */
  randomizeSourceParams(
    clipId: string,
    keys?: string[],
    profile?: AgentProfileId,
  ): Promise<ControlResult<{ changed: boolean; values: Record<string, number | string> }>>;
  /**
   * 把媒体池里的一张图片（SVG / PNG）按模拟网格采样成 `pattern` 参数，
   * 并把 `seedMode` 切到 `'pattern'`（生成器有这一档时）。
   *
   * 采样判据是**不透明度**（见 `algos/pattern-image.ts`）；颜色 / 亮度不参与。
   * 一次调用 = 一笔撤销（图案 + seedMode 一起换，否则会出现「图案写了但
   * 生成器还在随机撒种」的半截状态）。
   */
  seedPatternFromAsset(
    clipId: string,
    param: string,
    assetId: string,
    profile?: AgentProfileId,
  ): Promise<ControlResult<{ param: string; pattern: string; w: number; h: number }>>;
  /**
   * 改一个特效实例：参数 / 启用开关 / 外部蒙版。三者至少给一个 ——
   * 「只关掉这一条看差异」「只调一个参数」「只换个蒙版源」都不该被迫带上别的。
   *
   * `mask`：`null` = 摘掉引用；`{ kind: 'none' }` = 保留一个空引用；
   * `undefined` = 不动。只有声明了蒙版的特效（`flags.mask`）接受它。
   */
  setEffectParams(
    clipId: string,
    chainIndex: number,
    values?: Record<string, number | string>,
    enabled?: boolean,
    mask?: MaskRef | null,
  ): Promise<
    ControlResult<{
      changed: boolean;
      values: Record<string, number | string>;
      enabled: boolean;
      /** 写完之后实例上的蒙版引用（`null` = 没有）。 */
      mask: MaskRef | null;
    }>
  >;
  /**
   * 换掉算法片段的生成器（参数重置为新生成器的默认值 + 给定值）。
   *
   * 旧生成器的参数曲线会被删掉：它们的键在新生成器上不存在，留着只会在下次
   * 「加一条曲线」时变成噪声（与 UI 的 `changeAlgo` 同一处置）。
   */
  setGenerator(
    clipId: string,
    generator: string,
    params?: Record<string, number | string>,
    profile?: AgentProfileId,
  ): Promise<ControlResult<{ generator: string; params: Record<string, number | string> }>>;
  /**
   * 改一个 three 片段（实验）的代码。**这就是它的全部内容** —— 没有参数。
   *
   * 写入前编译（只编译不执行）；写完立刻**试跑一帧**并把结果一起回执，
   * 否则「代码写错了」的表现是「画面一块空白」，模型拿不到任何原因。
   * 试跑只能在有渲染器时做（`checked:'syntax'` 表示只过了编译）。
   */
  setThreeCode(
    clipId: string,
    code: string,
  ): Promise<ControlResult<{ clipId: string; chars: number; lines: number; three: ThreeProbeView }>>;
  /** 重跑一次试跑（改了别处 / 想确认这一版还能不能出图）。**纯读**，不改工程。 */
  threeStatus(clipId: string): Promise<ControlResult<ThreeProbeView & { clipId: string }>>;
  /**
   * 分页读内联 three 代码（带行号）。
   *
   * 抓 `get_scene` 装不下的那份正文：代码超过 `THREE_CODE_SCENE_INLINE_MAX`
   * 时快照只给 `codeChars` / `codeLines`。引用型片段没有自己的代码，
   * 走 `plugin_view`。
   */
  threeView(input: {
    clipId: string;
    offset?: number;
    limit?: number;
  }): Promise<ControlResult<ThreeViewResult>>;
  /** 在内联 three 代码里按正则找行（引用型走 `plugin_grep`）。 */
  threeGrep(input: {
    clipId: string;
    pattern: string;
    ignoreCase?: boolean;
    context?: number;
    max?: number;
  }): Promise<ControlResult<ThreeGrepResult>>;
  /**
   * 改 three 片段的参数值。键必须来自代码里 `params()` 声明的那张表
   * （未知键拒掉并回 `validIds`），值按定义夹取。
   *
   * **工具面已统一到 `set_params({ target:'source' })`**；这个方法保留给
   * 旧的直接调用方（E2E / 宿主代码），实现与 `set_params` 共用一份。
   */
  setThreeParams(
    clipId: string,
    params: Record<string, number | string>,
  ): Promise<ControlResult<{ clipId: string; changed: number; params: Record<string, number | string> }>>;
  setCurve(
    clipId: string,
    param: string,
    curve: Curve | null,
    profile?: AgentProfileId,
  ): Promise<ControlResult<{ changed: boolean; param: string }>>;

  /* --------------------------------------------------- 调制器（v20） */
  /**
   * 全部调制器 + 它们被哪些参数引用 + 表达式词汇表。
   *
   * 引用清单是**删除前必须看的东西**：调制器是工程级实体，删掉它会让所有
   * 绑定了它的参数静默回到静态值。
   */
  listModulators(): Promise<ControlResult<{ modulators: ModulatorView[]; functions: ExprFnView[] }>>;
  /**
   * 新建或修改一个调制器（`id` 省略 = 新建）。
   *
   * `expr` 会先解析一遍再落库：文本模式的逃生舱允许用户写语法错误的表达式，
   * 但**模型不许** —— 它不会看到「画面没变」，只会以为自己改对了。
   */
  setModulator(req: {
    id?: string;
    name?: string;
    expr?: string;
    min?: number;
    max?: number;
  }): Promise<ControlResult<{ id: string; created: boolean; expr: string; refs: number }>>;
  /** 删除调制器，同时摘掉所有引用（一笔撤销）。 */
  removeModulator(id: string): Promise<ControlResult<{ removed: boolean; refs: number }>>;
  /**
   * 把一个调制器绑到某片段的某个参数上（`param` 接受与 `set_curve` 相同的可读名）。
   *
   * 同 ref 同 mode 的槽已存在时只改增益，不叠第二条 —— 两条一模一样的槽会让
   * 增益翻倍，而列表里看起来只有一行是「重复」的。
   */
  bindModulator(
    req: {
      clipId: string;
      param: string;
      modulatorId: string;
      gain?: number;
      mode?: 'add' | 'mul';
    },
    profile?: AgentProfileId,
  ): Promise<
    ControlResult<{ param: string; slots: { ref: string; gain: number; mode: 'add' | 'mul' }[] }>
  >;
  /** 解绑：给了 `modulatorId` 只摘那一档，否则清空这个参数的全部调制。 */
  unbindModulator(
    clipId: string,
    param: string,
    modulatorId?: string,
    profile?: AgentProfileId,
  ): Promise<ControlResult<{ param: string; slots: number }>>;
  /**
   * 往链里加一个特效。返回的 `keyPrefix` 就是 `set_curve` 该用的前缀
   * （`keyPrefix + paramKey`），所以调用方不必再读一次片段去凑实例 id。
   */
  addEffect(
    clipId: string,
    defId: string,
    values?: Record<string, number | string>,
    index?: number,
    enabled?: boolean,
  ): Promise<ControlResult<{ instanceId: string; chainIndex: number; keyPrefix: string; enabled: boolean }>>;
  removeEffect(clipId: string, chainIndex: number): Promise<ControlResult<{ changed: boolean }>>;
  reorderEffect(clipId: string, from: number, to: number): Promise<ControlResult<{ changed: boolean }>>;
  /**
   * 设一段转场。`side` 缺省 `'out'`（出画）；`'in'` = 入场。
   * 无邻片段时另一侧是全透明，仍然可以设。
   */
  setTransition(
    clipId: string,
    defId: string,
    duration: number,
    values?: Record<string, number>,
    side?: 'in' | 'out',
  ): Promise<ControlResult<{ changed: boolean; side: 'in' | 'out' }>>;
  clearTransition(clipId: string, side?: 'in' | 'out'): Promise<ControlResult<{ changed: boolean }>>;

  /* 视频预剪辑（v13） */
  getAssetRanges(assetId: string): Promise<ControlResult<AssetRangesView>>;
  setAssetRange(
    assetId: string,
    range: { id?: string; name?: string; inSec: number; outSec: number },
  ): Promise<ControlResult<AssetRangesView & { rangeId: string }>>;
  removeAssetRange(assetId: string, rangeId: string): Promise<ControlResult<AssetRangesView>>;
  setActiveRange(assetId: string, rangeId: string | null): Promise<ControlResult<AssetRangesView>>;

  /* 视频音频（v13） */
  detachVideoAudio(clipId: string): Promise<ControlResult<{ audioClipId: string | null; trackId: string | null }>>;
  setAudioLock(clipId: string, locked: boolean): Promise<ControlResult<{ changed: boolean; lockedTo: string | null }>>;
  setClipAudio(
    clipId: string,
    patch: { gainDb?: number; fadeIn?: number; fadeOut?: number; muted?: boolean },
  ): Promise<ControlResult<{ changed: boolean }>>;
  setProject(patch: {
    name?: string;
    fps?: number;
    resolution?: { w: number; h: number };
    duration?: number;
    beatGrid?: { bpm?: number; offset?: number; beatsPerBar?: number };
    overlapBehavior?: OverlapBehavior;
  }): Promise<ControlResult<{ changed: string[] }>>;
  /**
   * 整表替换手动节奏点（v5，打点计时）。秒、升序、不限条数（服务端清洗去重）。
   * **不碰 `beatGrid`**：这是两套东西，见 `core/beat-marks.ts`。
   */
  setBeatMarks(marks: number[]): Promise<ControlResult<{ changed: boolean; beatMarks: number[] }>>;
  /** 段落标记的增 / 切 / 改名 / 删 / 移动。返回改后的完整列表（已按 start 排序）。 */
  editSections(req: SectionOp): Promise<ControlResult<{ changed: boolean; sections: SceneSectionView[] }>>;
  /**
   * 画面批注标记（Issues）的增 / 改 / 删 / 清空。返回改后的完整列表（按时间升序）。
   *
   * 标记是**批注**，不参与渲染：它不会改变任何一帧的像素，只回答「用户觉得
   * 哪里有问题」。所以这里的写操作不需要出图确认，也不该被当成画面修改。
   */
  editIssues(req: IssueOp): Promise<ControlResult<IssueEditView>>;
  /**
   * 从工程里最早的那条音频片段估 BPM / offset，并写进 `beatGrid`。
   *
   * 与时间轴的「一键估计」同一条实现（`audio/tempo.ts`）。没有音频 / 估不出来
   * 时是 `unsupported` 而不是静默写一个默认值 —— 拍网错位会让所有卡点都偏。
   */
  estimateBeatGrid(): Promise<
    ControlResult<{ bpm: number; offset: number; confidence: number; sourceClipId: string }>
  >;
  /**
   * **给 agent 装耳朵**：把一首歌分析成小节级音乐地图，并（默认）把段落边界
   * 写进 `project.sections`（`source: 'auto'`，只替换上次自动写入的那些）。
   *
   * 做四件事：确保拍网格可用 → 小节级结构分段（Foote 新奇度，对齐小节线）→
   * 段落归组（字母 A/B/A）+ 客观量 + **推断**的 roleHint → 逐小节能量表。
   *
   * 没有音频时 `unsupported`；估不出拍时**不抛错**（`grid.source = 'default'`）——
   * 无鼓的 ambient 曲仍然有结构可言，抛错等于把整条链堵死。
   */
  analyzeMusic(opt?: {
    clipId?: string;
    minSectionBars?: number;
    markSections?: boolean;
    includeBars?: boolean;
  }): Promise<ControlResult<AnalyzeMusicView>>;
  /**
   * 把音乐地图画成一张 PNG（段落色带 + 包络 + 频段 + onset 密度 + 新奇度）。
   *
   * 数字表说得出「第 23 小节能量 2.7」，说不出「这一段是平的」。模型是多模态的，
   * 一张图比三百行 JSON 有效得多。
   */
  renderMusicMap(opt?: {
    clipId?: string;
    width?: number;
    height?: number;
    t?: number;
  }): Promise<
    ControlResult<{
      png: Uint8Array;
      w: number;
      h: number;
      sections: number;
      bars: number;
      windowStart: number;
      windowEnd: number;
    }>
  >;
  loadScene(project: unknown): Promise<ControlResult<{ tracks: number; clips: number }>>;
  beginTx(owner?: TxOwner): Promise<ControlResult<{ open: boolean }>>;
  endTx(label: string, owner?: TxOwner): Promise<ControlResult<{ changed: boolean }>>;
  cancelTx(owner?: TxOwner): Promise<ControlResult<{ open: boolean }>>;
  undo(): Promise<ControlResult<{ changed: boolean }>>;
  redo(): Promise<ControlResult<{ changed: boolean }>>;
  /* 看 */
  renderFrame(opt?: {
    t?: number;
    size?: Size;
    only?: RenderOnly;
  }): Promise<ControlResult<{ t: number; w: number; h: number }>>;
  readPixels(): Promise<ControlResult<{ w: number; h: number; rgba: Uint8Array }>>;
  frameSignature(opt?: {
    t?: number;
    size?: Size;
    grid?: number;
    only?: RenderOnly;
  }): Promise<ControlResult<FrameSignature>>;
  /**
   * 整个界面的截图（左侧抽屉 / 时间轴 / 检查器都在里面）。
   *
   * 与 `snapshotPng` 的分工：那个回答「画面是什么样」，这个回答「界面长什么样」
   * —— 插件面板 / 抽屉 / 工具栏画错了只有这张图能看见。
   * 长边上限 1600 px，`scale` 只能在这个上限之内继续下调。
   */
  screenshotUi(opt?: { scale?: number }): Promise<
    ControlResult<{
      bytes: Uint8Array;
      w: number;
      h: number;
      warnings: string[];
      /** 预览缓冲此刻的真实尺寸（见 `ControlContext.captureUi`）。 */
      preview?: { bufferW: number; bufferH: number; previewScale: number };
    }>
  >;
  snapshotPng(opt?: {
    t?: number;
    size?: Size;
    only?: RenderOnly;
    /** 局部放大：0..1 的裁切框（裁完再放大到至少 480px 宽）。 */
    region?: Region;
  }): Promise<ControlResult<Uint8Array>>;
  /**
   * 联系表：一段时间里的若干帧拼成一张图（节奏 / 卡点自检）。
   *
   * `from` / `to` / `step` 都是**秒**；默认 6 帧均匀铺开，最多 24 帧。
   * `signal` 在**格子之间**检查（与导出同一条纪律）：abort 之后抛 `cancelled`，
   * 已渲的格子作废 —— 面板的「停止」靠它才真的停得下来。
   */
  renderSequence(opt?: {
    from?: number;
    to?: number;
    step?: number;
    size?: Size;
    cols?: number;
    only?: RenderOnly;
    region?: Region;
    signal?: AbortSignal;
  }): Promise<ControlResult<{ png: Uint8Array; times: number[]; cols: number; rows: number; w: number; h: number }>>;
  /** 这一帧实际参与合成的图层（`only` 生效之后的那一份）。 */
  frameLayers(opt?: { t?: number; only?: RenderOnly }): Promise<
    ControlResult<{ t: number; layers: { trackId: string; name: string; clips: { id: string; kind: string }[] }[] }>
  >;
  /** 候选对比联系表：不传 target = 静态缩略图总览，传 target = 在浅拷贝工程上现场应用。 */
  variantSheet(opt: VariantSheetRequest): Promise<ControlResult<VariantSheetResult>>;
  /** 参数扫掠：同一片段的某个参数依次取不同值，不落盘。 */
  paramSweep(opt: ParamSweepRequest): Promise<ControlResult<VariantSheetResult>>;
  /** 分层联系表：每层单独隔离，并在有特效时给出开关对照。 */
  layerSheet(opt?: LayerSheetRequest): Promise<ControlResult<VariantSheetResult>>;
  /** 系统字体样张（分页；省略 page = 第一页）。 */
  fontSheet(opt?: FontSheetRequest): Promise<ControlResult<FontSheetResult>>;
  /* 导 */
  export(opt: ExportRequest): Promise<ControlResult<ExportArtifact>>;
  exportBase64(opt: ExportRequest): Promise<ControlResult<ExportArtifactBase64>>;
  exportState(): Promise<ControlResult<ExportState | null>>;
  abortExport(): Promise<ControlResult<{ aborted: boolean }>>;
  /* 工程级动作（需要 ui 层的编排，走注入的 ctx） */
  saveProject(): Promise<ControlResult<{ saved: true }>>;
  openProject(name?: string): Promise<ControlResult<{ opened: boolean }>>;
  /**
   * 新建并激活一份工程。
   *
   * 唯一一个**不需要已有工程**的写方法：外部客户端（MCP / CLI）进来时手上是空的，
   * 没有它每个写工具都只返回 `no-project`。
   */
  newProject(spec?: NewProjectSpec): Promise<ControlResult<OpenedProjectBrief>>;

  /* ------------------------------------------------------------- 排版 */
  /**
   * 省略 `clipId` 时用排版编辑器当前打开的那份（`ctx.getActiveTypoClipId`）——
   * 用户在排版页说「把标题改大」时不该被迫先报一个 id。
   */
  addTypographyElement(
    clipId: string | undefined,
    input: TypographyElementInput,
  ): Promise<ControlResult<{ elementId: string; element: TypographyElementView }>>;
  /** 批量新增：一次调用、一笔撤销。数组顺序即 z 序（后面的在前）。 */
  addTypographyElements(
    clipId: string | undefined,
    inputs: TypographyElementInput[],
  ): Promise<ControlResult<{ elementIds: string[]; elements: TypographyElementView[] }>>;
  addGeneratedShape(
    clipId: string | undefined,
    input: {
      genId: string;
      params?: Record<string, number | string>;
      seed?: number;
      frame?: { x?: number; y?: number; w?: number; h?: number; rot?: number };
      name?: string;
      fill?: unknown;
      stroke?: unknown;
    },
  ): Promise<ControlResult<{ elementId: string; element: TypographyElementView }>>;
  /**
   * 按关键词搜 Lucide 图标名（只读，不碰文档）。
   *
   * 与编辑器图标选择器共用同一套归一化与排序；`total` 是命中总数，`names` 只截前
   * `limit` 条 —— 模型据此决定「换个更准的词」还是「就用这几个」。
   */
  searchTypographyIcons(
    query: string,
    limit?: number,
  ): Promise<ControlResult<{ total: number; names: string[] }>>;
  /**
   * 插入一批 Lucide 图标：`ShapeElement(shape:'svg')`，无填充 + 等比描边，
   * **一次调用 = 一笔撤销**。元素名就是图标名（`arrow-up` 这样）。
   *
   * 名字不存在时**先报错、不改文档**（`unknownIcons` 列出全部错名）。
   */
  addTypographyIcons(
    clipId: string | undefined,
    input: {
      names: string[];
      frame?: { x?: number; y?: number; w?: number; h?: number; rot?: number };
      stroke?: unknown;
    },
  ): Promise<ControlResult<{ elementIds: string[]; elements: TypographyElementView[] }>>;
  updateTypographyElement(
    clipId: string | undefined,
    elementId: string,
    patch: TypographyElementPatch,
  ): Promise<ControlResult<{ changed: boolean; element: TypographyElementView }>>;
  /** 批量改属性：一次调用、一笔撤销。 */
  updateTypographyElements(
    clipId: string | undefined,
    updates: TypographyElementUpdate[],
  ): Promise<ControlResult<{ changed: number; elements: TypographyElementView[] }>>;
  /**
   * 设 / 清 / 追加一个元素动画（CSS 动画系统，预览与导出同一条路径）。
   *
   * `animation === null` = 清空；`mode:'add'` = 叠一条（一个元素可以有多条）。
   * 输入里 `keys[].at` 既可以是 0..1，也可以是 `{ beat: n }`（按工程 BPM 换算）。
   */
  setTypographyAnimation(
    clipId: string | undefined,
    elementId: string,
    animation: unknown,
    mode?: 'replace' | 'add',
  ): Promise<ControlResult<{ changed: boolean; element: TypographyElementView }>>;
  /**
   * 整表替换文档级脚本（每帧求值）。`[]` = 清空。
   *
   * 与动画一样是文档数据的一部分；**总开关在 UI 偏好里**（默认关），
   * 控制平面不替用户打开它。
   */
  setTypographyScripts(
    clipId: string | undefined,
    scripts: unknown,
  ): Promise<ControlResult<{ scripts: Record<string, unknown>[] }>>;
  /**
   * 把**一个元素**的格式 / 动画刷到一批目标上（编辑器「格式刷 / 动画刷」的同一路径）。
   *
   * `what:'format'` = 填充 / 描边 / 圆角 / 文本样式 / 图片处理 / 阴影与虚化；
   * `what:'animation'` = **整份替换**动画条目（不是追加）。目标没有的字段静默跳过。
   * 返回真的改了几个（0 = 本来就一样）。
   */
  copyTypographyStyle(
    clipId: string | undefined,
    sourceId: string,
    targetIds: string[],
    what?: 'format' | 'animation',
  ): Promise<ControlResult<{ changed: number; elements: TypographyElementView[] }>>;
  setTypographyText(
    clipId: string | undefined,
    elementId: string,
    text: string,
  ): Promise<ControlResult<{ changed: boolean; element: TypographyElementView }>>;
  removeTypographyElement(
    clipId: string | undefined,
    elementId: string,
  ): Promise<ControlResult<{ changed: boolean }>>;
  reorderTypographyElement(
    clipId: string | undefined,
    elementId: string,
    op: 'front' | 'back' | 'forward' | 'backward' | 'index',
    /** `op:'index'` 时的目标下标（0 = 最后面；末尾 = 最前）。 */
    index?: number,
  ): Promise<ControlResult<{ changed: boolean; z: number }>>;
  groupTypographyElements(
    clipId: string | undefined,
    elementIds: string[],
    name?: string,
  ): Promise<ControlResult<{ groupId: string | null }>>;
  ungroupTypographyElements(
    clipId: string | undefined,
    elementIds: string[],
  ): Promise<ControlResult<{ changed: boolean }>>;
  layoutTypography(
    clipId: string | undefined,
    req: TypographyLayoutRequest,
  ): Promise<
    ControlResult<{
      moved: number;
      elements: { id: string; frame: { x: number; y: number; w: number; h: number; rot: number } }[];
    }>
  >;
  /**
   * 几何体检：文字实际内容高度 / 被裁掉多少 / 元素相交 / 出画。
   * 纯读（不渲染、不写文档），是「挪了几次还是对不齐」的替代品。
   */
  measureTypography(
    clipId: string | undefined,
    elementIds?: string[],
  ): Promise<ControlResult<TypographyMeasure>>;
  setTypographyBackground(
    clipId: string | undefined,
    paint: unknown,
  ): Promise<ControlResult<{ changed: boolean }>>;
  /**
   * 换配色方案。`scope:'clip'` = 只改这一个片段；`'default'` = 只写
   * `Project.typographyTheme`（新片段默认 + 非排版取色卡按它解析），已有片段不动；
   * `'project'` = 默认 + 所有文本文档（「一键全工程换色」）。都是一笔撤销；
   * `theme: null` = 回到默认方案。
   */
  /**
   * Layer 1 感知：配色方案拼图（色块 + 明暗底样张 + WCAG 对比度表）。纯读。
   */
  paletteSheet(opt?: PaletteSheetRequest): Promise<ControlResult<PaletteSheetResult>>;
  /**
   * 选工程色板 / 片段私有色板。`scope:'project'` 只写 `Project.typographyTheme`
   * （没有私有色板的片段跟着变，已有私有色板不动）；`scope:'clip'`（或传了
   * clipId 且未指定 scope）只改这一段（文本片段写 doc.theme，其它写 clip.palette）。
   * `paletteId: null` = 回到工程色板（clip）/ 默认方案（project）。
   */
  setPalette(
    paletteId: string | null,
    opt?: { scope?: 'project' | 'clip'; clipId?: string },
  ): Promise<
    ControlResult<{
      changed: boolean;
      scope: 'project' | 'clip';
      paletteId: string | null;
      clipId: string | null;
      palette: import('./types').ScenePaletteView;
    }>
  >;
  /** 新建 / 更新一份自定义配色方案（槽位或角色补丁），可选立即应用。 */
  savePalette(
    input: PaletteSaveInput,
  ): Promise<
    ControlResult<{
      theme: { id: string; name: string; description?: string; colors: Record<string, string> };
      appliedTo: string | null;
      forked: boolean;
    }>
  >;
  /**
   * 改工程级 Design Token（局部补丁，合并到当前值）。校验前置，一笔撤销。
   * 读回：`get_scene().designTokens` / `describe().designTokens`。
   */
  setDesignTokens(
    patch: unknown,
  ): Promise<ControlResult<{ changed: boolean; designTokens: DesignTokens }>>;
  setTypographyTheme(
    clipId: string | undefined,
    theme: string | null,
    scope?: TypographyThemeScope,
  ): Promise<ControlResult<{ changed: boolean; scope: TypographyThemeScope }>>;
  /** 新建 / 更新一份自定义方案（局部色槽合并），并立即设为当前方案。 */
  saveTypographyTheme(
    clipId: string | undefined,
    input: {
      id?: string;
      base?: string;
      name?: string;
      colors?: unknown;
      scope?: 'clip' | 'project';
    },
  ): Promise<ControlResult<{ theme: { id: string; name?: string; colors: Record<string, string> }; scope: 'clip' | 'project'; appliedTo: string | null }>>;
  /** 删除一份自定义方案，并抹掉工程里对它的引用（`typographyTheme` + 各文档）。 */
  removeTypographyTheme(
    themeId: string,
  ): Promise<ControlResult<{ removed: string; clearedDocs: number }>>;
  /** 改画幅：`scaleContent` = 过 `resizeDocument`（元素 / 字号 / 描边一起缩放）。 */
  setTypographyCanvasSize(
    clipId: string | undefined,
    size: { w: number; h: number },
    scaleContent: boolean,
  ): Promise<ControlResult<{ changed: boolean; size: { w: number; h: number } }>>;
  /**
   * 设文档镜头（2.5D 视差）。`null` = 复位；对象**按出现的键合并**。
   *
   * 元素的景深不在这里：那是 `typo_update_element` 的 `depth`（0 = 无穷远，
   * 1 = 完全跟随镜头）。镜头对 `depth = 0` 的元素没有任何影响。
   */
  setTypographyCamera(
    clipId: string | undefined,
    camera: unknown,
  ): Promise<ControlResult<{ changed: boolean; camera: { x: number; y: number; zoom: number; rot: number } | null }>>;
  /**
   * 镜头**关键帧**：整条通道覆盖写。`null` / `[]` = 删掉这条轨道（回到基准值）。
   *
   * `channel` 收 `'x' | 'y' | 'zoom' | 'rot'`（也收 `'camera.zoom'` 这种全名）。
   * `keys` 是 `{ t, v, ease? }`，`t` 为**片段内绝对秒**，`v` 的量纲由通道决定
   * （px / 倍 / 度）。有关键帧的通道以轨道为准，`setTypographyCamera` 的基准值
   * 对那条通道不再生效。
   */
  setTypographyCameraAnimation(
    clipId: string | undefined,
    channel: string,
    keys: unknown,
  ): Promise<ControlResult<{ changed: boolean; channel: string; keys: unknown[] | null }>>;
  /** 改分组底板：`{ name?, fill?, stroke?, radius?, padding? }`（`stroke:null` = 去边框）。 */
  updateTypographyGroup(
    clipId: string | undefined,
    groupId: string,
    patch: Record<string, unknown>,
  ): Promise<ControlResult<{ changed: boolean; group: Record<string, unknown> }>>;
  /**
   * 图形布尔运算。**差集按 z 序**：最底下的那个是被减数。
   * 结果为空时不改文档、返回 `unsupported`。
   */
  booleanTypographyShapes(
    clipId: string | undefined,
    elementIds: string[],
    op: 'union' | 'difference' | 'intersection' | 'xor',
  ): Promise<ControlResult<{ elementId: string }>>;
  /** 拆分：重叠区域切成互不重叠的若干片（每片沿用最上面那个操作数的外观）。 */
  divideTypographyShapes(
    clipId: string | undefined,
    elementIds: string[],
  ): Promise<ControlResult<{ elementIds: string[] }>>;
  /**
   * 转路径：参数化 / 生成器图形就地转，文本走宿主注入的轮廓计算。
   * 任何一条失败都不改文档（整批原子）。
   */
  convertTypographyToPath(
    clipId: string | undefined,
    elementIds: string[],
  ): Promise<ControlResult<{ elementIds: string[]; converted: number }>>;
  /**
   * 手绘风格：把图形轮廓改成平滑的随机崎岖（就地烘焙成 `shape:'svg'`）。
   * 结果路径是 px 空间，同一批元素可以反复调用（每次都继续加噪）。
   */
  handDrawnTypographyShapes(
    clipId: string | undefined,
    elementIds: string[],
    opts?: { amplitude?: number; wavelength?: number; seed?: number },
  ): Promise<ControlResult<{ elementIds: string[]; changed: number }>>;
  /**
   * 图片几何工具（Ribbon「图片格式」的同名动作）：
   *  - `crop-aspect`：按源图比例居中裁剪（`ratio` 宽/高）；
   *  - `crop-reset`：恢复整图（删 crop）；
   *  - `crop-box`：拖拽裁剪框（元素局部 px，框缩到裁剪区域）；
   *  - `clip-shape`：裁剪为形状（就地换成图形 + imageFill，沿用 id / 动画）；
   *  - `align-canvas`：对齐画布（center / center-h / center-v / fit / fill / stretch）。
   * 返回实际改动的元素 id（`changed` = 个数）。
   */
  imageTypographyOp(
    clipId: string | undefined,
    req: {
      op: 'crop-aspect' | 'crop-reset' | 'crop-box' | 'clip-shape' | 'align-canvas';
      elementIds: string[];
      ratio?: number | null;
      box?: { x0: number; y0: number; x1: number; y1: number };
      shape?: string;
      mode?: 'center' | 'center-h' | 'center-v' | 'fit' | 'fill' | 'stretch';
    },
  ): Promise<ControlResult<{ elementIds: string[]; changed: number }>>;
  /**
   * 整体替换文档。坏元素丢弃（`dropped`），**未知键逐条报出来**（`droppedKeys`）：
   * 静默归一化会让模型照着一份自己以为对的文档继续往下做。
   */
  replaceTypographyDoc(
    clipId: string | undefined,
    doc: unknown,
  ): Promise<ControlResult<{ elements: number; dropped: number; droppedKeys: string[] }>>;

  /* ------------------------------------------------------------- 插件 */
  /**
   * 试挂（载入内存 + 校验）。`confirm: false`（默认）**只返回 `needs-approval`**，
   * 不 import 源码、不产生任何实例 —— 试挂会在主世界执行这份代码。
   * 面板弹卡，用户点了才带 `confirm: true` 再调一次。
   */
  pluginTry(
    input: {
      id: string;
      name: string;
      /**
       * 省略 = 用草稿（这次会话里经 `plugin_view` / `plugin_edit` 得出来的那份），
       * 没有草稿再读磁盘上的已安装文件。改插件不必复述整份源码。
       */
      source?: string;
      confirm?: boolean;
    },
    profile?: AgentProfileId,
  ): Promise<ControlResult<PluginTryResult>>;
  /** 分页读源码（带行号）。`offset` 是 1-based 起始行，`limit` 默认 200 / 上限 500。 */
  pluginView(input: {
    pluginId: string;
    offset?: number;
    limit?: number;
  }): Promise<ControlResult<PluginViewResult>>;
  /** 正则搜索源码，返回命中行号与整行（`context` 给前后行）。 */
  pluginGrep(input: {
    pluginId: string;
    pattern: string;
    ignoreCase?: boolean;
    context?: number;
    max?: number;
  }): Promise<ControlResult<PluginGrepResult>>;
  /**
   * 唯一匹配的字面量替换。**只改内存草稿**（不执行、不写盘）：
   * 生效走 `pluginTry`，落盘走 `pluginInstall`。命中 0 处或多处都失败。
   */
  pluginEdit(input: {
    pluginId: string;
    oldString: string;
    newString: string;
  }): Promise<ControlResult<PluginEditResult>>;
  /** 静态检查（acorn 真解析，**不执行**）。 */
  pluginCheck(pluginId: string): Promise<ControlResult<PluginCheckView>>;
  /**
   * 安装。`confirm: false`（默认）**只返回 `needs-approval`**，不写盘 ——
   * 面板拿到 detail 后弹确认，用户点了才带 `confirm: true` 再调一次。
   */
  pluginInstall(
    pluginId: string,
    confirm?: boolean,
    profile?: AgentProfileId,
    scope?: 'project' | 'global',
  ): Promise<
    ControlResult<{
      pluginId: string;
      persisted: boolean;
      effects: string[];
      generators: string[];
      hooks: string[];
      /** three 代码池的引用（`${pluginId}/${name}`）。 */
      three: string[];
    }>
  >;
  pluginList(scope?: 'project' | 'global'): Promise<ControlResult<{ plugins: PluginInfoView[] }>>;
  pluginDiscard(pluginId: string): Promise<ControlResult<{ discarded: boolean; stillInstalled: boolean }>>;
  pluginRemove(
    pluginId: string,
    scope?: 'project' | 'global',
  ): Promise<ControlResult<{ removed: boolean }>>;
  /**
   * 面板审批卡用：拿要执行的源码（用户要能看一眼自己批准了什么）。
   *
   * 草稿优先，没有草稿时读磁盘上的已安装文件 —— `pluginTry` 省略 `source`
   * 可以直接重挂已安装的插件，那条路的审批卡同样不能是空白的。
   */
  pluginSource(pluginId: string): Promise<ControlResult<{ source: string | null }>>;

  /* ------------------------------------------------- 插件 UI（manifest v3） */
  /**
   * 已安装插件声明的面板与动作。与 `getCapabilities().plugins` 同一份数据 ——
   * 模型靠它知道「这个插件能做什么」，而不是靠猜动作名。
   */
  listPluginUi(): Promise<ControlResult<{ plugins: PluginUiCapability[] }>>;
  /** 打开一个面板（UI 状态，不改工程内容）。 */
  openPluginPanel(pluginId: string, panelId: string): Promise<ControlResult<{ panel: string; open: true }>>;
  closePluginPanel(
    pluginId: string,
    panelId: string,
  ): Promise<ControlResult<{ panel: string; open: false; closed: boolean }>>;
  /**
   * 执行插件动作（`actions[].run`）。
   *
   * 参数由宿主补默认值 / **拒绝未知键**（`plugins/action-args.ts`）——
   * 模型拼错一个字母时得到的是一条可读的拒绝，而不是「默认值生效、画面没变」。
   * 返回值超过 16KB 会截断（`truncated: true`）：一次动作能把整份文档吐回来。
   */
  invokePluginAction(
    pluginId: string,
    actionId: string,
    args?: Record<string, unknown>,
  ): Promise<ControlResult<{ value: unknown; truncated: boolean }>>;
  pluginExportPreflight(
    pluginId: string,
    exporterId: string,
    args?: Record<string, unknown>,
  ): Promise<
    ControlResult<{
      warnings: { code: string; message: string; clipId?: string }[];
      estimatedBytes?: number;
      estimatedFiles?: number;
    }>
  >;
  pluginImport(input: {
    pluginId: string;
    importerId: string;
    filename: string;
    content: string;
    encoding?: 'utf8' | 'base64';
    args?: Record<string, unknown>;
  }): Promise<ControlResult<{ value: unknown; truncated: boolean }>>;
}

/* ------------------------------------------------------------- 实现 */

/** 非有限值钳到下限（宽度 / 段数这类「越界就报错不如夹住」的输入）。 */
function clampNumber(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

/** 给 agent 的数字留 2 位：`2.7000000000000002` 只会浪费上下文。 */
function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function createControlPlane(ctx: ControlContext): AgentControlPlane {
  /** 进行中的导出读数。网关轮询 `exportState()` 把它转成 MCP 的进度通知。 */
  let exportRun: ExportState | null = null;
  let exportAbort: AbortController | null = null;
  /** 控制平面自己开的事务。`ProjectStore` 不暴露 `inTx`，只能在这里记账。 */
  let txOpen = false;
  let txOwner: TxOwner | null = null;
  /** 最近一次「看」拿到的像素，供 `readPixels()` 独立读取。见 `drawAndRead`。 */
  let lastFrame: { w: number; h: number; rgba: Uint8Array } | null = null;
  /** 插件草稿区（源码只活在本次会话的内存里，安装之后磁盘才是真源）。 */
  const pluginDrafts: DraftStore = new Map();

  /* ------------------------------------------------------- 范例沙盒限制 */

  /** 是否有范例沙盒正在运行（目标路由由 `DemoAwareContext` 负责，这里只管限制）。 */
  function sandboxActive(): boolean {
    return ctx.demos?.active() != null;
  }

  /** 只允许落在用户工程上的动作（写盘 / 导出 / 媒体池 / 插件安装 / 写 memo）。 */
  function assertHomeOnly(what: string): void {
    if (!sandboxActive()) return;
    throw new ControlFailure('unsupported', tr('agent.demo.homeOnly', { what }), {
      sandbox: ctx.demos?.active()?.id ?? null,
    });
  }

  /** 用户工程的 store（事务与撤销永远落在它上面）。 */
  function needHomeStore(): ProjectStore {
    const store = ctx.getHomeStore?.() ?? ctx.getStore();
    if (!store) throw new ControlFailure('no-project', tr('agent.ctx.noProject'));
    return store;
  }

  /* ---------------------------------------------------------- 取实例 */

  function needStore(): ProjectStore {
    const store = ctx.getStore();
    if (!store) throw new ControlFailure('no-project', tr('agent.ctx.noProject'));
    return store;
  }

  function needRenderer(): Renderer {
    const renderer = ctx.getRenderer();
    if (!renderer) throw new ControlFailure('not-ready', tr('agent.ctx.notReady'));
    return renderer;
  }

  function needClip(store: ProjectStore, clipId: string): { track: Track; clip: AnyClip } {
    const found = store.findClip(clipId);
    if (!found) {
      throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: clipId }), { clipId });
    }
    return found;
  }

  function needEffectClip(store: ProjectStore, clipId: string): EffectClip {
    const { clip } = needClip(store, clipId);
    if (clip.kind !== 'effect') {
      throw new ControlFailure(
        'unsupported',
        tr('agent.clip.notEffect', { id: clipId, kind: clip.kind }),
        { clipId },
      );
    }
    return clip;
  }

  function needSourceClip(store: ProjectStore, clipId: string): SourceClip {
    const { clip } = needClip(store, clipId);
    if (clip.kind !== 'source') {
      throw new ControlFailure(
        'unsupported',
        tr('agent.clip.notSource', { id: clipId, kind: clip.kind }),
        { clipId },
      );
    }
    return clip;
  }

  /** three 片段专用：类型不对直接说清「这不是 three 片段」，而不是让模型去改一个不存在的东西。 */
  function needThreeClip(store: ProjectStore, clipId: string): SourceClip & { source: ThreeSource } {
    const clip = needSourceClip(store, clipId);
    if (clip.source.type !== 'three') {
      throw new ControlFailure('unsupported', tr('agent.three.notThree', { id: clipId, type: clip.source.type }), {
        clipId,
        type: clip.source.type,
      });
    }
    return clip as SourceClip & { source: ThreeSource };
  }

  /** 出图会改导出尺寸与反馈历史，导出期间必须让路。 */
  function assertNoExport(): void {
    if (exportOwner() !== null) throw new ControlFailure('busy', tr('agent.export.busy'));
  }

  /** 写操作前让悬空的手势落地 —— 否则 `beginTx` 会把用户的事务快照顶掉（方案 §5.2）。 */
  function beforeWrite(): ProjectStore {
    // 先停行内文本编辑：打字是直接改 doc.runs，不经过手势事务，
    // 不停的话编辑器下一次提交会把 agent 的改动覆盖掉（两边都不报错）。
    ctx.stopTextEditing?.();
    ctx.cancelPendingGesture();
    return needStore();
  }

  /** 排版写方法的目标片段：省略时用编辑器当前打开的那一份。 */
  /**
   * 3D 草稿：把「一定有 clipId」与「一定是 layout 源」两件事收成一处。
   *
   * 与 `typoClipId` 的差别：**不吃「当前打开的那一份」** —— 排版页有「正在编辑」
   * 的概念（`getActiveTypoClipId`），3D 草稿没有：一个工程里可以有好几段草稿，
   * 猜错一段比报错更糟。
   */
  function layoutClip(
    store: ProjectStore,
    clipId: string | undefined,
  ): { clip: SourceClip; doc: Layout3DDoc; track: VisualTrack } {
    const id = (clipId ?? '').trim();
    if (!id) throw new ControlFailure('invalid-argument', tr('agent.layout.noClipId'));
    const found = store.findClip(id);
    if (!found) throw new ControlFailure('not-found', tr('agent.clip.notFound', { id }));
    if (found.clip.kind !== 'source' || found.clip.source.type !== 'layout') {
      throw new ControlFailure('invalid-argument', tr('agent.layout.notLayout', { id }));
    }
    // 草稿只可能落在视觉轨上（音频轨不接受 source 片段），这里只是把类型收窄。
    if (found.track.kind !== 'visual') {
      throw new ControlFailure('invalid-argument', tr('agent.layout.notLayout', { id }));
    }
    return { clip: found.clip, doc: found.clip.source.doc, track: found.track };
  }

  function typoClipId(clipId: string | undefined): string {
    const id = clipId || ctx.getActiveTypoClipId?.() || '';
    if (!id) {
      throw new ControlFailure('invalid-argument', tr('agent.typo.noDoc', { id: '(none)' }), {
        hint: 'pass clipId, or open the typography editor first',
      });
    }
    return id;
  }

  /**
   * 同上的「宽松版」：没有文档也返回 null。
   *
   * 工程级的配色操作（`scope:'project'`、删除方案）本来就不需要某一份文档 ——
   * 要求先打开排版页才能全工程换色是多余的门槛。
   */
  function optionalTypoClipId(clipId: string | undefined): string | null {
    return clipId || ctx.getActiveTypoClipId?.() || null;
  }

  function trackIdOf(store: ProjectStore, clipId: string): string {
    return needClip(store, clipId).track.id;
  }

  function paramsOf(generator: string): ParamDef[] {
    return getGenerator(generator)?.params ?? [];
  }

  /**
   * 动画关键帧允许写 `{ beat: n }`：读工程 BPM 换算成秒 / 进度。
   *
   * 两种时间口径都要管：
   *  - 旧式 `keys[].at`（0..1 进度）→ `timeAtBeat / duration`；
   *  - 结构化轨道 `keys[].t`（**相对片段起点的绝对秒**）→ `timeAtBeat − clip.start`。
   *
   * 换算只在这里发生（文档模型不认识拍号）—— 与 `core/curve.ts` 的 `beatAnchor`
   * 同一条纪律：不要在数据里物化拍号。
   */
  function resolveBeatKeys(store: ProjectStore, input: unknown, clipStart = 0): unknown {
    if (!isRecord(input) || !Array.isArray(input.keys)) return input;
    const duration = Number(input.duration) > 0 ? Number(input.duration) : 0.6;
    const grid = store.project.beatGrid;
    const keys = input.keys.map((k) => {
      if (!isRecord(k)) return k;
      if (isRecord(k.at)) {
        const beat = Number(k.at.beat);
        if (!Number.isFinite(beat)) return k;
        const sec = timeAtBeat(beat, grid);
        return { ...k, at: Math.max(0, Math.min(1, sec / duration)) };
      }
      if (isRecord(k.t)) {
        const beat = Number(k.t.beat);
        if (!Number.isFinite(beat)) return k;
        return { ...k, t: Math.max(0, timeAtBeat(beat, grid) - clipStart) };
      }
      return k;
    });
    return { ...input, keys };
  }

  /** 绑定片段的目标校验：必须是存在且是 source 的片段（特效片段不能当目标）。 */
  function checkBoundTarget(store: ProjectStore, clipId: string): void {
    const found = store.findClip(clipId);
    if (!found) {
      throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: clipId }), { clipId });
    }
    if (found.clip.kind !== 'source') {
      throw new ControlFailure('invalid-argument', tr('agent.clip.boundNotSource', { id: clipId }), {
        clipId,
        kind: found.clip.kind,
      });
    }
  }

  /* ------------------------------------------------------------ 包装 */

  function toFailure(e: unknown): ControlResult<never> {
    if (e instanceof ControlFailure) return fail(e.code, e.message, e.detail);
    if (e instanceof ExportCancelled) return fail('cancelled', tr('agent.export.cancelled'));
    if (e instanceof Error) return fail('internal', e.message);
    return fail('internal', String(e));
  }

  async function run<T>(fn: () => T | Promise<T>): Promise<ControlResult<T>> {
    try {
      return ok(await fn());
    } catch (e) {
      return toFailure(e);
    }
  }

  /* ------------------------------------------------------------ 读 */

  const read: Pick<
    AgentControlPlane,
    | 'describe'
    | 'getScene'
    | 'getCapabilities'
    | 'getTypographyCapabilities'
    | 'getTypographyDoc'
    | 'searchTypographyIcons'
    | 'getClip'
    | 'projectStats'
    | 'listProjects'
    | 'listMediaPool'
    | 'getAssetRanges'
    | 'undoState'
    | 'sceneVersion'
    | 'getUiContext'
    | 'help'
    | 'readSkill'
    | 'compileAll'
    | 'exportState'
    | 'renderMusicMap'
    | 'threeStatus'
    | 'threeView'
    | 'threeGrep'
  > = {
    async describe() {
      return run<DescribeInfo>(() => {
        const store = ctx.getStore();
        const project = store?.project ?? null;
        return {
          apiVersion: CONTROL_API_VERSION,
          appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
          schemaVersion: SCHEMA_VERSION,
          fps: project?.fps ?? 0,
          resolution: project ? { ...project.resolution } : { w: 0, h: 0 },
          duration: project?.duration ?? 0,
          ...(ctx.getLook ? { look: ctx.getLook() } : {}),
          ...(project
            ? {
                palette: paletteViewOf(project),
                designTokens: projectDesignTokens(project),
              }
            : {}),
        };
      });
    },

    /**
     * 核心读接口。**纯读**：不推 `playT`、不动 `version`、不改渲染尺寸。
     * 省略 `t` 时用当前播放头 —— 那是「用户正看着哪一帧」的诚实答案。
     */
    async getScene(opt) {
      return run(() => {
        const store = needStore();
        const t = opt?.t ?? ctx.getPlayT();
        return buildSceneSnapshot(store.project, t, opt?.detail ?? ('full' as const));
      });
    },

    async getCapabilities(opt, profile) {
      // 插件、范例索引与工程色板只有控制平面拿得到，模块级的 `getCapabilities` 拼不出来。
      return run<Capabilities>(async () => {
        const prof = profile ?? 'full';
        const project = ctx.getStore()?.project ?? null;
        const demos = ctx.demos ? await ctx.demos.index() : undefined;
        const merged: Capabilities = {
          ...getCapabilities(opt),
          ...(prof === 'minimal' ? { profile: 'minimal' as const } : {}),
          plugins: pluginUiList(),
          palette: getPaletteCapabilities(project?.customThemes ?? null, project?.typographyTheme ?? null),
          ...(demos ? { demos } : {}),
        };
        return applyProfileToCapabilities(merged, prof);
      });
    },

    async getTypographyCapabilities(opt) {
      return run<TypographyCapabilitiesView>(() => {
        const store = needStore();
        const os = ctx.getPlatformOs?.() ?? 'other';
        const fonts = buildFontInventory({
          os,
          renderable: familyRenders,
          local: ctx.getLocalFonts?.() ?? null,
        });
        const caps = getTypographyCapabilities(store.project.customThemes ?? null, fonts);
        const picked = selectTypographyCapabilities(caps, opt);
        if (!picked.ok) {
          throw new ControlFailure('invalid-argument', picked.message, {
            unknown: picked.unknown,
            validSections: picked.validSections,
          });
        }
        return picked.data;
      });
    },

    async getTypographyDoc(clipId, detail) {
      return run<TypographyDocView | TypographyDocIdView>(() => {
        // 纯读：不取消手势、不改播放头、不动渲染尺寸。
        const store = needStore();
        return typo.getDoc(store, typoClipId(clipId), detail ?? 'full');
      });
    },

    async searchTypographyIcons(query, limit) {
      // 纯读且不依赖工程（清单是构建期常量），没有 store 也能回答。
      return run(() => typo.searchIconNames(query, limit));
    },

    async help(topic) {
      return run(() => ({ topic: topic ?? 'index', text: helpText(topic) }));
    },

    async readSkill(name, file) {
      return run<SkillView>(async () => {
        const wanted = (name ?? '').trim();
        if (!wanted) {
          // 省略 name = 索引。空索引给一句明确的英文，而不是空字符串 ——
          // 模型拿到空回执会以为工具坏了，然后自己去猜技能名。
          return { name: '', description: '', files: [], text: skillIndexText() || 'No skills installed.' };
        }
        const r = await readSkillSource(wanted, file?.trim() || undefined);
        if (!r.ok) {
          if (r.reason === 'no-skill') {
            throw new ControlFailure('not-found', tr('agent.skill.notFound', { name: r.name }), {
              available: r.available,
            });
          }
          throw new ControlFailure('not-found', tr('agent.skill.noFile', { name: r.name, file: r.file ?? '' }), {
            files: r.files,
          });
        }
        return {
          name: r.name,
          description: r.description,
          files: r.files,
          text: r.text,
          ...(r.file ? { file: r.file } : {}),
        };
      });
    },

    async getClip(clipId) {
      return run(() => {
        const store = needStore();
        return buildClipView(store.project, clipId, ctx.getPlayT());
      });
    },

    async projectStats() {
      return run(() => {
        const store = needStore();
        // 素材字节只有宿主知道（`AssetStore` 在磁盘上）。拿不到就给 null，
        // 不拿 0 冒充「没有素材」。
        let assetBytes: number | null = null;
        try {
          const assets = ctx.getAssets();
          const total = assets ? assets.totalBytes() : null;
          if (typeof total === 'number' && Number.isFinite(total)) assetBytes = total;
        } catch {
          /* 素材库没接上：少一行统计，不该让整条工具失败 */
        }
        return { ...projectStats(store.project), assetBytes };
      });
    },

    async listProjects() {
      return run(() => ctx.listProjects());
    },

    async listMediaPool() {
      return run(async () => {
        needStore();
        if (!ctx.mediaPool) {
          throw new ControlFailure('unsupported', tr('agent.media.unsupported'));
        }
        return ctx.mediaPool.list();
      });
    },

    async getAssetRanges(assetId) {
      return run(() => rangesView(needStore(), assetId));
    },

    async undoState() {
      return run<UndoState>(() => {
        // 事务与撤销永远绑用户工程：沙盒里也报用户工程那一份。
        const store = ctx.getHomeStore?.() ?? ctx.getStore();
        return {
          canUndo: store?.canUndo() ?? false,
          canRedo: store?.canRedo() ?? false,
        };
      });
    },

    /**
     * 场景版本。**纯读**：不推播放头、不碰 store.version。
     *
     * 会话层把它拼进「工具 + 参数」的重复判据里：同一组 `render_frame` 参数
     * 在工程变化之后是新的问题，而不是第 3 次重复调用。
     */
    async sceneVersion() {
      return run<SceneVersion>(() => {
        const store = ctx.getStore();
        if (!store) return { version: 0, playT: 0 };
        const fps = store.project.fps;
        return { version: store.version, playT: timeOf(frameOf(ctx.getPlayT(), fps), fps) };
      });
    },

    getUiContext() {
      return ctx.getUiContext?.() ?? null;
    },

    async compileAll() {
      return run(() => {
        const renderer = needRenderer();
        const { results, okCount, total } = compileAll(renderer.kit);
        return { okCount, total, failures: results.filter((r) => !r.ok) };
      });
    },

    async exportState() {
      return run(() => exportRun);
    },

    /**
     * three 片段试跑。**纯读**：不改工程、不动播放头，只让渲染侧建一次场景。
     *
     * 与 `render_frame` 分工：那张图回答「画面是什么样」，这条回答「它到底跑没跑
     * 起来」。代码在 create / update 里抛异常时，画面就是一块空白，两者给出来
     * 的东西完全不同。
     */
    async threeStatus(clipId) {
      return run(async () => {
        const store = needStore();
        const clip = needThreeClip(store, clipId);
        return { clipId, ...(await probeThree(clip)) };
      });
    },

    async threeView(input) {
      return run(() => {
        const store = needStore();
        const { clipId, source } = inlineThreeSource(store, String(input?.clipId ?? ''));
        const view = viewSource(source, input?.offset, input?.limit);
        return { clipId, chars: source.length, ...view };
      });
    },

    async threeGrep(input) {
      return run(() => {
        const store = needStore();
        const { clipId, source } = inlineThreeSource(store, String(input?.clipId ?? ''));
        const raw = String(input?.pattern ?? '');
        if (!raw) {
          throw new ControlFailure('invalid-argument', tr('agent.three.badPattern', { detail: 'empty' }));
        }
        let pattern: RegExp;
        try {
          pattern = new RegExp(raw, input?.ignoreCase ? 'i' : '');
        } catch (e) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.three.badPattern', { detail: e instanceof Error ? e.message : String(e) }),
            { pattern: raw },
          );
        }
        return { clipId, chars: source.length, ...grepSource(source, pattern, { context: input?.context, max: input?.max }) };
      });
    },

    /**
     * 音乐地图 PNG。**纯算 + 纯画**：不碰 renderer、不改工程、不推播放头，
     * 所以不进 `serialView` 的取帧队列 —— 与 `render_frame` 抢锁只会让两边都变慢。
     */
    async renderMusicMap(opt) {
      return run(() => {
        assertNoExport();
        const store = needStore();
        const map = musicMapFor(store.project, (id) => ctx.getAudioBuffer(id), {
          ...(opt?.clipId !== undefined ? { clipId: opt.clipId } : {}),
        });
        if (!map || map.bars.length === 0) {
          throw new ControlFailure('unsupported', tr('agent.beat.noAudio'), {
            hint: 'import the song onto an audio track first; analysis needs a decoded buffer',
          });
        }
        const w = Math.round(clampNumber(opt?.width ?? 1600, 640, 2400));
        const h = Math.round(clampNumber(opt?.height ?? 520, 360, 1200));
        const t = typeof opt?.t === 'number' && Number.isFinite(opt.t) ? opt.t : ctx.getPlayT();
        const layout = layoutMusicMap(map, { w, h, t });

        const canvas = document.createElement('canvas');
        canvas.width = layout.w;
        canvas.height = layout.h;
        const c2d = canvas.getContext('2d');
        if (!c2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
        drawMusicMap(c2d, map, layout);

        return new Promise<{
          png: Uint8Array;
          w: number;
          h: number;
          sections: number;
          bars: number;
          windowStart: number;
          windowEnd: number;
        }>((resolve, reject) => {
          canvas.toBlob((blob) => {
            if (!blob) {
              reject(new ControlFailure('internal', tr('agent.view.pngFailed')));
              return;
            }
            void blob.arrayBuffer().then((bytes) => {
              resolve({
                png: new Uint8Array(bytes),
                w: layout.w,
                h: layout.h,
                sections: map.sections.length,
                bars: map.bars.length,
                windowStart: map.windowStart,
                windowEnd: map.windowEnd,
              });
            }, reject);
          }, 'image/png');
        });
      });
    },
  };

  /* ------------------------------------------------------ 片段输入校验 */

  /**
   * 源输入的公共校验：生成器 / 素材必须真实存在。
   *
   * 为什么放在这里而不是渲染路径上：「黑屏」与「一句明确报错」的调试成本差一个
   * 量级，而 agent 拿不到控制台 —— 一次 `not-found(generator)` 比一张纯黑 PNG
   * 有用得多。
   */
  function validateSourceInput(store: ProjectStore, input: SourceClipInput): SourceClipInput {
    if (!isRecord(input)) {
      throw new ControlFailure('invalid-argument', tr('agent.clip.inputNotObject'));
    }
    const kinds = ['algo', 'solid', 'image', 'video', 'text', 'subtitle', 'three', 'layout'];
    if (typeof input.kind !== 'string' || !kinds.includes(input.kind)) {
      throw new ControlFailure(
        'invalid-argument',
        tr('agent.clip.badKind', { kinds: kinds.join(' / ') }),
        { validIds: kinds },
      );
    }
    if (input.kind === 'subtitle') {
      /*
       * 字幕只校验**形状**：文本非空、样式只认参数表里的键。
       * 值的钳制交给 `clip-factory`（与打开工程时用的同一份 sanitize），
       * 这里只负责把「打错键名」变成明确报错 —— 不报的话它会被静默忽略，
       * 而模型会以为样式已经改了。
       */
      if (typeof input.text !== 'string' || !input.text.trim()) {
        throw new ControlFailure('invalid-argument', tr('agent.clip.needText'));
      }
      const allowed: string[] = [...SUBTITLE_STYLE_KEYS];
      if (input.subtitleStyle !== undefined) {
        if (!isRecord(input.subtitleStyle)) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.badStyleShape'), { got: input.subtitleStyle });
        }
        const bad = Object.keys(input.subtitleStyle).filter((k) => !allowed.includes(k));
        if (bad.length) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.clip.badStyleKeys', { keys: bad.join(', ') }),
            { validIds: allowed },
          );
        }
      }
      return input;
    }
    if (input.kind === 'algo') {
      // 别名先折回 id；落库的 `generator` 永远是 id（工程文件里不能出现中文）。
      input.generator = resolveDefId('generator', input.generator ?? '');
      const def = getGenerator(input.generator);
      if (!def) {
        throw new ControlFailure(
          'not-found',
          tr('agent.gen.notFound', { id: String(input.generator) }),
          { validIds: getCapabilities().generators.map((g) => g.id) },
        );
      }
      const given = checkScalars(input.params ?? {}, 'params');
      checkKnownKeys(given, paramKeys(def.params), tr('agent.what.generator', { id: def.id }));
      // 默认参数在这里补齐：让 agent 只给「想改的那几个」。
      return { ...input, generator: def.id, params: { ...defaultValues(def.params), ...given } };
    }
    if (input.kind === 'image' || input.kind === 'video') {
      const id = input.assetId ?? '';
      const inProject = Boolean(store.project.assets[id]);
      const inStore = ctx.getAssets()?.has(id) ?? false;
      if (!id || (!inProject && !inStore)) {
        throw new ControlFailure(
          'not-found',
          tr('agent.asset.notFound', { id: id || tr('agent.asset.none') }),
          { validIds: Object.keys(store.project.assets) },
        );
      }
    }
    if (input.kind === 'text' && !input.doc) {
      /*
       * 文本片段必须带文档（`clip-factory` 对空 doc 抛错）。让 agent 从零手写
       * 一份 `TypographyDocument` 是没必要的摩擦：先给一张空画布，再用
       * `typo_add_element` 往里加东西 —— 这也是排版页「新建」的同一形态。
       */
      return { ...input, doc: createTypographyDocument(store.project.resolution) };
    }
    if (input.kind === 'three') {
      /*
       * 两种来源：内联代码，或引用插件程序。引用在这里就解析一次 ——
       * **解析不到就别建这条片段**：建出来是一块永远空白的画面，而模型会以为
       * 是代码问题。
       */
      if (input.ref) {
        const ref = checkThreeRef(input.ref);
        const code = threeCodeOf({ type: 'three', ref });
        if (code === null) {
          throw new ControlFailure(
            'not-found',
            tr('agent.three.noProgram', { plugin: ref.plugin, name: ref.name }),
            { validIds: listThreePrograms() },
          );
        }
        const params = input.params === undefined ? undefined : checkThreeParams(code, input.params);
        return { ...input, code: undefined, ref, ...(params ? { params } : {}) };
      }
      const code = checkThreeCode(input.code);
      const params = input.params === undefined ? undefined : checkThreeParams(code, input.params);
      return { ...input, code, ...(params ? { params } : {}) };
    }
    return input;
  }

  /** `ref` 的形状校验：两段都得是合法标识符（挡住手写的路径 / 空串）。 */
  function checkThreeRef(ref: unknown): { plugin: string; name: string } {
    const r = (ref ?? {}) as { plugin?: unknown; name?: string | unknown };
    const plugin = typeof r.plugin === 'string' ? r.plugin : '';
    const name = typeof r.name === 'string' ? r.name : '';
    if (!plugin || !name) {
      throw new ControlFailure('invalid-argument', tr('agent.three.badRef'), { got: ref });
    }
    return { plugin, name };
  }

  /** 当前工程装着的插件提供了哪些 three 程序（`validIds` 用，格式 `plugin::name`）。 */
  function listThreePrograms(): string[] {
    const host = ctx.getPluginHost?.();
    if (!host) return [];
    return host
      .list()
      .filter((p) => p.enabled)
      .flatMap((p) => (p.three ?? []).map((t) => `${p.id}::${t.name}`));
  }

  /**
   * 这一条 three 片段此刻该用的代码。引用型走插件宿主；解析不到给 null。
   *
   * 控制平面**不缓存**：插件改了，下一次调用就该拿到新代码（引用语义的要点）。
   */
  function threeCodeOf(source: ThreeSource): string | null {
    return resolveThreeCode(source, (ref) => ctx.getPluginHost?.()?.threeCode?.(ref.plugin, ref.name) ?? null);
  }

  /**
   * 读取用的内联代码来源。引用型片段**没有自己的代码** —— 那条正文属于插件，
   * 给模型一个空串会让它以为片段是空的，所以直接拒并指路到 `plugin_view`。
   */
  function inlineThreeSource(store: ProjectStore, clipId: string): { clipId: string; source: string } {
    const clip = needThreeClip(store, clipId);
    const ref = threeRefOf(clip.source);
    if (ref) {
      throw new ControlFailure('unsupported', tr('agent.three.isRef', {
        plugin: ref.plugin,
        name: ref.name,
      }), { hint: 'use plugin_view / plugin_grep: the code belongs to the plugin' });
    }
    return { clipId: clip.id, source: clip.source.code ?? '' };
  }

  /**
   * three 代码的写入前检查：编译（只编译不执行）+ 体积上限。
   *
   * 语法错误必须在这里挡住，不能落到渲染侧：那边一帧一次 try/catch，
   * 表现是「这一层不出图」，而模型会去怀疑场景写错了。
   */
  function checkThreeCode(code: unknown): string {
    if (typeof code !== 'string' || !code.trim()) {
      throw new ControlFailure('invalid-argument', tr('agent.three.needCode'));
    }
    if (code.length > THREE_CODE_MAX_CHARS) {
      throw new ControlFailure('invalid-argument', tr('agent.three.tooLong', {
        chars: code.length,
        max: THREE_CODE_MAX_CHARS,
      }));
    }
    const compiled = compileThreeCode(code);
    if (!compiled.ok) {
      throw new ControlFailure('invalid-argument', tr('agent.three.badCode', { error: compiled.error }), {
        error: compiled.error,
      });
    }
    return code;
  }

  /**
   * three 参数：**键必须来自代码里的 `params()`**。
   *
   * 未知键直接拒 —— 静默忽略的形态是「模型以为改上了，画面没变」，而它会
   * 接着改别的、最后怀疑代码。值一律按定义夹取（区间 / 选项 / #rrggbb），
   * 回执里给的是**落库后的值**。
   */
  function checkThreeParams(code: string, given: Record<string, unknown>): Record<string, number | string> {
    const defs = readThreeParams(code);
    if (!defs.length) {
      throw new ControlFailure('invalid-argument', tr('agent.three.noParams'), {
        hint: "define params() in the code first; a clip without params() has nothing to set",
      });
    }
    const out: Record<string, number | string> = {};
    for (const [key, value] of Object.entries(given)) {
      const def = defs.find((d) => d.key === key);
      if (!def) {
        throw new ControlFailure('invalid-argument', tr('agent.three.unknownParam', { key }), {
          validIds: defs.map((d) => d.key),
        });
      }
      out[key] = coerceThreeValue(def, value);
    }
    return out;
  }

  /**
   * 写 three 参数值。**唯一实现**：`set_params`（`target:'source'`）与旧的
   * `setThreeParams` 都走这里 —— 插件与 Agent 看到的必须是同一条路径。
   *
   * 键来自代码里的 `params()`；引用型片段要先从插件宿主解析出代码
   * （解析不到 = `noProgram`，与试跑同一条口径）。值按定义夹取，回显落库值。
   */
  function writeThreeParams(
    store: ProjectStore,
    clipId: string,
    params: Record<string, number | string>,
  ): { changed: boolean; values: Record<string, number | string> } {
    const clip = needThreeClip(store, clipId);
    const code = threeCodeOf(clip.source);
    if (code === null) {
      const ref = clip.source.ref;
      throw new ControlFailure('not-found', tr('agent.three.noProgram', {
        plugin: ref?.plugin ?? '',
        name: ref?.name ?? '',
      }));
    }
    const given = checkThreeParams(code, params);
    const before = store.version;
    store.updateClip(clipId, label('set_params'), (c) => {
      if (c.kind !== 'source' || c.source.type !== 'three') return;
      c.source.params = { ...(c.source.params ?? {}), ...given };
    });
    // 回显**落库后**的值（未知键被拒，已知键可能被夹过）。
    const after = needThreeClip(store, clipId);
    const values: Record<string, number | string> = {};
    for (const key of Object.keys(given)) {
      const v = after.source.params?.[key];
      if (v !== undefined) values[key] = v;
    }
    return { changed: store.version !== before, values };
  }

  /**
   * 试跑一帧（有渲染器时）。**不改工程**，只让渲染侧把场景建起来渲一次。
   *
   * 尺寸取预览画布（还没渲染过时退到工程分辨率）：相机 aspect 与布局都吃它，
   * 而「比例写错」是这一层最容易写错、又最难从一张空白里看出来的一件事。
   */
  async function probeThree(clip: SourceClip): Promise<ThreeProbeView> {
    const runtime = ctx.getThreeRuntime?.() ?? null;
    /*
     * 没有渲染侧（headless / 预览还没挂）时只能确认「编译过了」。这里报
     * `ok:true` 而不是 false：代码本身没问题，报 false 会让模型去改一段
     * 本来正确的代码。`checked:'syntax'` 才是那句「没真跑过」。
     */
    if (!runtime) return { ok: true, error: null, checked: 'syntax', drawCalls: 0, filled: 0 };
    const kit = ctx.getRenderer()?.kit;
    const store = ctx.getStore();
    const w = kit && kit.w > 0 ? kit.w : (store?.project.resolution.w ?? 960);
    const h = kit && kit.h > 0 ? kit.h : (store?.project.resolution.h ?? 540);
    return runtime.probe(clip, w, h);
  }

  /* ------------------------------------------------------------ 写 */

  /** 3D 草稿（`layout3d` 工具集）。读写都在这一块，成对改的时候不必翻两处。 */
  const layout3d: Pick<AgentControlPlane, 'layout3dRead' | 'layout3dEdit' | 'layout3dConvert'> = {

    async layout3dRead(clipId, opt) {
      return run<
        | LayoutReadView
        | {
            shapes: ReturnType<typeof layoutShapeCatalog>;
            generators: ReturnType<typeof layoutGeneratorCatalog>;
            lights: ReturnType<typeof layoutLightCatalog>;
          }
      >(() => {
        const detail = opt?.detail ?? 'tree';
        if (detail === 'shapes') {
          return { shapes: layoutShapeCatalog(), generators: layoutGeneratorCatalog(), lights: layoutLightCatalog() };
        }
        const store = needStore();
        const found = layoutClip(store, clipId);
        return layoutReadView(found.clip.id, found.doc, detail === 'full');
      });
    },

    async layout3dEdit(clipId, input) {
      return run(async () => {
        const store = beforeWrite();
        const found = layoutClip(store, clipId);
        /*
         * 烘焙要读几何（`import('three')`），不能放进纯操作层 —— 与 convert 同一条
         * 理由：没有 3D 草稿的工程不该因为工具表里有一个 op 就下载 three。
         */
        if (input.op === 'bake') {
          const nodeId = String(input.nodeId ?? '');
          const { bakeNode } = await import('../layout3d/bake');
          let res: import('../layout3d/bake').BakeResult = { ok: false, reason: 'not-found' };
          store.updateClip(found.clip.id, tr('l3d.title'), (clip) => {
            if (clip.kind !== 'source' || clip.source.type !== 'layout') return;
            res = bakeNode(clip.source.doc, nodeId);
          });
          if (!res.ok) throw new ControlFailure('invalid-argument', `bake failed: ${res.reason ?? 'unknown'}`);
          const after = layoutClip(store, clipId);
          return {
            changed: ['bake'],
            nodeId: res.nodeId,
            counts: layoutReadView(after.clip.id, after.doc, false).counts,
          };
        }
        let parsed: LayoutEditInput;
        try {
          parsed = layoutEditFromArgs(input);
        } catch (err) {
          throw new ControlFailure('invalid-argument', err instanceof Error ? err.message : String(err));
        }
        let result: { changed: string[]; nodeId?: string; nodeIds?: string[] } = { changed: [] };
        store.updateClip(found.clip.id, tr('l3d.title'), (clip) => {
          if (clip.kind !== 'source' || clip.source.type !== 'layout') return;
          try {
            result = applyLayoutEdit(clip.source.doc, parsed);
          } catch (err) {
            // 抛出去让 `run` 包成 ControlFailure；事务由 store 自己回滚。
            throw new ControlFailure('invalid-argument', err instanceof Error ? err.message : String(err));
          }
        });
        const after = layoutClip(store, clipId);
        const view = layoutReadView(after.clip.id, after.doc, false);
        return { ...result, counts: view.counts };
      });
    },

    async layout3dConvert(clipId, opt) {
      return run(async () => {
        const store = beforeWrite();
        const found = layoutClip(store, clipId);
        /*
         * 几何构建要 three（`codegen.ts` 静态 import 它）。**动态 import**：
         * 控制平面在**没有 3D 草稿的工程里**也不该把 three 拖进主包，
         * 而这一段是按需触发的。
         */
        const { layoutToThreeCode } = await import('../layout3d/codegen');
        const res = layoutToThreeCode(found.doc);
        if (!res.ok) {
          throw new ControlFailure('invalid-argument', res.warnings.join('; '));
        }
        const check = compileThreeCode(res.code);
        if (!check.ok) throw new ControlFailure('internal', check.error ?? 'generated code failed to compile');
        const src = found.clip;
        const trackId = opt?.trackId ?? found.track.id;
        if (!store.track(trackId)) throw new ControlFailure('not-found', tr('agent.track.notFound', { id: trackId }));
        const next = makeSourceClip({
          kind: 'three',
          code: res.code,
          start: src.end,
          end: src.end + (src.end - src.start),
          label: `${src.label} · 3D`,
        });
        store.addClip(trackId, next);
        const placed = store.findClip(next.id);
        if (!placed) throw new ControlFailure('conflict', tr('agent.place.addFailed', { id: trackId }));
        return { clipId: next.id, warnings: res.warnings };
      });
    },

  };

  const write: Pick<
    AgentControlPlane,
    | 'addTrack'
    | 'removeTrack'
    | 'moveTrack'
    | 'setTrack'
    | 'addClip'
    | 'addEffectClip'
    | 'removeClip'
    | 'moveClip'
    | 'resizeClip'
    | 'splitClip'
    | 'syncClipKeyframes'
    | 'setClipProps'
    | 'setClipSourceParams'
    | 'randomizeSourceParams'
    | 'seedPatternFromAsset'
    | 'setGenerator'
    | 'setThreeCode'
    | 'setThreeParams'
    | 'setEffectParams'
    | 'setCurve'
    | 'listModulators'
    | 'setModulator'
    | 'removeModulator'
    | 'bindModulator'
    | 'unbindModulator'
    | 'addEffect'
    | 'removeEffect'
    | 'reorderEffect'
    | 'setTransition'
    | 'clearTransition'
    | 'setAssetRange'
    | 'removeAssetRange'
    | 'setActiveRange'
    | 'detachVideoAudio'
    | 'setAudioLock'
    | 'setClipAudio'
    | 'setProject'
    | 'setBeatMarks'
    | 'editSections'
    | 'editIssues'
    | 'estimateBeatGrid'
    | 'analyzeMusic'
    | 'mediaPoolOp'
    | 'importMedia'
    | 'renameAsset'
    | 'loadScene'
    | 'beginTx'
    | 'endTx'
    | 'cancelTx'
    | 'undo'
    | 'redo'
  > = {
    /* ---- 轨道 ---- */

    async addTrack(kind, name, at) {
      return run(() => {
        const store = beforeWrite();
        if (kind !== 'visual' && kind !== 'audio') {
          throw new ControlFailure('invalid-argument', tr('agent.track.badKind'));
        }
        return { trackId: store.addTrack(kind, name, at) };
      });
    },

    async removeTrack(trackId) {
      return run(() => {
        const store = beforeWrite();
        if (!store.track(trackId)) {
          throw new ControlFailure('not-found', tr('agent.track.notFound', { id: trackId }));
        }
        store.removeTrack(trackId);
        return { removed: trackId };
      });
    },

    async moveTrack(from, to) {
      return run(() => {
        const store = beforeWrite();
        const n = store.project.tracks.length;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= n || to >= n) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.track.badIndex', { max: n - 1 }),
            { from, to },
          );
        }
        const before = store.version;
        store.moveTrack(from, to);
        return { moved: store.version !== before };
      });
    },

    async setTrack(trackId, patch) {
      return run(() => {
        const store = beforeWrite();
        if (!store.track(trackId)) {
          throw new ControlFailure('not-found', tr('agent.track.notFound', { id: trackId }));
        }
        let changed = false;
        if (patch.enabled !== undefined) {
          const v0 = store.version;
          store.setTrackEnabled(trackId, Boolean(patch.enabled));
          changed = changed || store.version !== v0;
        }
        if (patch.name !== undefined) {
          const v0 = store.version;
          store.renameTrack(trackId, String(patch.name));
          changed = changed || store.version !== v0;
        }
        if (patch.muted !== undefined) {
          /*
           * 轨道静音只存在于视觉轨：音频轨的 `enabled` 本来就是「这条轨出不出声」，
           * 再开一个 muted 就会出现两个开关描述同一件事（而导出只看其中一个）。
           * 直接拒绝，别让模型以为它设上了。
           */
          if (store.track(trackId)?.kind !== 'visual') {
            throw new ControlFailure('invalid-argument', tr('agent.track.muteAudioTrack', { id: trackId }));
          }
          const v0 = store.version;
          store.setTrackMuted(trackId, Boolean(patch.muted));
          changed = changed || store.version !== v0;
        }
        // 回显落库后的值（空名字会被 store 拒掉，这里给的就是真值）。
        const after = store.track(trackId);
        return {
          changed,
          enabled: after?.enabled ?? false,
          name: after?.name ?? '',
          muted: after?.kind === 'visual' ? after.muted === true : null,
        };
      });
    },

    /* ---- 片段 ---- */

    async addClip(trackId, input, profile) {
      return run(async () => {
        const store = beforeWrite();
        const prof = profile ?? 'full';
        const track = store.track(trackId);
        if (!track) throw new ControlFailure('not-found', tr('agent.track.notFound', { id: trackId }));
        if ((input as { kind?: string }).kind === 'audio') {
          if (track.kind !== 'audio') {
            throw new ControlFailure('invalid-argument', tr('agent.track.cannotHost', { id: trackId, kind: 'audio' }));
          }
          const assetId = String(input.assetId ?? '');
          const asset = store.project.assets[assetId];
          if (!asset) {
            throw new ControlFailure('not-found', tr('agent.asset.notFound', { id: assetId }), { assetId });
          }
          if (asset.kind !== 'audio' && !(asset.kind === 'video' && asset.hasAudio !== false)) {
            throw new ControlFailure('invalid-argument', tr('agent.clip.needAsset', { kind: 'audio' }), { assetId });
          }
          const audioClip = makeAudioClip({
            start: input.start,
            end: input.end,
            assetId,
            ...(input.id !== undefined ? { id: input.id } : {}),
            ...(input.label !== undefined ? { label: input.label } : {}),
            ...(input.srcIn !== undefined ? { srcIn: input.srcIn } : {}),
            ...(input.fadeSec !== undefined ? { fadeSec: input.fadeSec } : {}),
            ...(input.curves !== undefined ? { curves: input.curves } : {}),
          });
          store.addClip(trackId, audioClip);
          const placed = store.findClip(audioClip.id);
          if (!placed) {
            throw new ControlFailure('conflict', tr('agent.place.addFailed', { id: trackId }), {
              start: audioClip.start,
              end: audioClip.end,
            });
          }
          return { clipId: audioClip.id, start: placed.clip.start, end: placed.clip.end };
        }
        if (track.kind === 'audio') {
          throw new ControlFailure('invalid-argument', tr('agent.track.audioOnlyAudio'));
        }
        /*
         * Profile 对 kind 的收窄必须在控制平面入口校验（不能只靠 schema 隐藏）：
         * MCP、子代理与直接调用都走这一条。
         */
        const kind = typeof input?.kind === 'string' ? input.kind : '';
        if (!addClipKindAllowed(kind, prof)) {
          const kinds = addClipKindsForProfile(prof);
          throw new ControlFailure(
            'not-available',
            tr('agent.profile.kindForbidden', { kind: kind || '?', kinds: kinds.join(' / ') }),
            { profile: prof, validIds: kinds },
          );
        }
        const spec = validateSourceInput(store, input as SourceClipInput);
        const clip = makeSourceClip(spec);
        store.addClip(trackId, clip);
        const placed = store.findClip(clip.id);
        if (!placed) {
          // `addClip` 在落点被占且找不到空档时会**静默不动** —— 这类「什么都没
          // 发生」必须变成明确的错误，否则 agent 会以为加上了。
          throw new ControlFailure('conflict', tr('agent.place.addFailed', { id: trackId }), {
            start: clip.start,
            end: clip.end,
          });
        }
        /*
         * three 片段带一次试跑：它的「参数」就是代码，而代码写歪的表现是
         * **一块空白**。没有这一趟，模型拿到的回执与「场景本来就是空的」完全一样。
         * 试跑不改工程，失败也不回滚（它要留着这段代码继续改）。
         */
        const three =
          placed.clip.kind === 'source' && placed.clip.source.type === 'three'
            ? await probeThree(placed.clip)
            : undefined;
        return {
          clipId: clip.id,
          start: placed.clip.start,
          end: placed.clip.end,
          ...(three ? { three } : {}),
        };
      });
    },

    async addEffectClip(trackId, input) {
      return run(() => {
        const store = beforeWrite();
        const track = store.track(trackId);
        if (!track) throw new ControlFailure('not-found', tr('agent.track.notFound', { id: trackId }));
        if (track.kind !== 'visual') {
          throw new ControlFailure('invalid-argument', tr('agent.track.cannotHost', { id: trackId, kind: 'effect' }));
        }
        for (const c of input.chain ?? []) {
          // 中文别名先折回 id（「辉光」→ `glow`），落库的永远是 id。
          c.defId = resolveDefId('effect', c.defId);
          if (!getEffect(c.defId)) {
            throw new ControlFailure('not-found', tr('agent.fx.notFound', { id: c.defId }), {
              validIds: getCapabilities().effects.map((e) => e.id),
            });
          }
        }
        // 绑定目标必须是**存在的 source 片段**：绑到一个不存在的 id 上，这条特效
        // 永远不会生效，而界面上它看起来完全正常（最容易浪费一整轮的现象）。
        if (input.boundClipId !== undefined) checkBoundTarget(store, input.boundClipId);
        const clip = makeEffectClip(input);
        store.addClip(trackId, clip);
        if (!store.findClip(clip.id)) {
          throw new ControlFailure('conflict', tr('agent.place.addEffectFailed', { id: trackId }));
        }
        return { clipId: clip.id };
      });
    },

    async removeClip(clipId) {
      return run(() => {
        const store = beforeWrite();
        needClip(store, clipId);
        store.removeClip(clipId);
        return { removed: clipId };
      });
    },

    /**
     * 移动片段 = `liveMoveClip` + `settlePlacement` 包在**一笔** `commit` 里。
     *
     * 为什么必须是这两步：`live*` 是实时直改（不入栈、不套用重叠策略），
     * `settle*` 才是按 `overlapBehavior` 结算的那一步 —— 只调前者会把片段压在
     * 邻居身上（方案 §3.3 明令 `live*` / `settle*` 不许单独暴露给 agent）。
     * 两者都不入栈，所以外面必须套 `commit`，否则用户的 Ctrl+Z 撤不掉。
     */
    async moveClip(clipId, targetTrackId, newStart) {
      return run(() => {
        const store = beforeWrite();
        const { clip } = needClip(store, clipId);
        const target = store.track(targetTrackId);
        if (!target) {
          throw new ControlFailure('not-found', tr('agent.track.notFound', { id: targetTrackId }));
        }
        if (!store.canHost(target, clip)) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.track.cannotHost', { id: targetTrackId, kind: clip.kind }),
          );
        }
        if (!Number.isFinite(newStart)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.seconds', { what: 'newStart' }));
        }
        // 先问一次落点合法性：reject 策略下非法落点要**整次不动**，而
        // live+settle 一旦跑过就已经改过几何了（见 core/clips.ts 的时序约定）。
        if (!store.placementAccepted(targetTrackId, clipId, newStart)) {
          throw new ControlFailure(
            'conflict',
            tr('agent.place.conflict', { behavior: store.project.overlapBehavior }),
            { newStart, to: targetTrackId },
          );
        }
        store.commit(label('move_clip'), () => {
          store.liveMoveClip(targetTrackId, clipId, newStart);
          store.settlePlacement(targetTrackId, clipId, newStart);
        });
        const after = store.findClip(clipId);
        return { start: after?.clip.start ?? newStart, end: after?.clip.end ?? newStart };
      });
    },

    async resizeClip(clipId, edge, time) {
      return run(() => {
        const store = beforeWrite();
        if (edge !== 'start' && edge !== 'end') {
          throw new ControlFailure('invalid-argument', tr('agent.args.edge'));
        }
        if (!Number.isFinite(time)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.seconds', { what: 'time' }));
        }
        const trackId = trackIdOf(store, clipId);
        store.commit(label('resize_clip'), () => {
          store.liveResizeClip(trackId, clipId, edge, time);
          store.settleResize(trackId, clipId, edge, time);
        });
        const after = store.findClip(clipId);
        return { start: after?.clip.start ?? 0, end: after?.clip.end ?? 0 };
      });
    },

    async splitClip(clipId, at) {
      return run(() => {
        const store = beforeWrite();
        const trackId = trackIdOf(store, clipId);
        if (!Number.isFinite(at)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.seconds', { what: 'at' }));
        }
        if (!store.splitClipAt(trackId, clipId, at)) {
          throw new ControlFailure('invalid-argument', tr('agent.place.splitOutside', { at }), {
            clipId,
            at,
          });
        }
        const track = store.track(trackId);
        // 右半段是新 id（`splitSpan` 生成的），只能按几何认回来。
        const right = track?.clips.find((c) => c.id !== clipId && Math.abs(c.start - at) < 1e-6);
        return { leftId: clipId, rightId: right?.id ?? null };
      });
    },

    async syncClipKeyframes(clipId) {
      return run(() => {
        const store = beforeWrite();
        const shifted = store.syncClipKeyframes(clipId);
        return { shifted };
      });
    },

    /** 白名单式改属性：`kind` / `id` / `source` 一律不可写（那些各有专属方法）。 */
    async setClipProps(clipId, patch) {
      return run(() => {
        const store = beforeWrite();
        const { clip } = needClip(store, clipId);
        if (!isRecord(patch) || Object.keys(patch).length === 0) {
          throw new ControlFailure('invalid-argument', tr('agent.args.emptyPatch', { what: 'patch' }));
        }
        const allowed = [
          'label', 'fadeSec', 'blend', 'opacity', 'transform', 'fit', 'affectDepth', 'boundClipId',
          // 音频淡变 / 源入点 / 视觉效果（v3 补齐）
          'fadeIn', 'fadeOut', 'srcIn', 'key', 'quad', 'crop',
          // 视频变速（v14）。常速，保持片段长度；倒放走 set_curve 的 `speed`。
          'speed',
          // 片段级开关：视觉片段不进画面、音频片段不出声；不动时间轴几何。
          'hidden',
          // 片段私有色板（null = 跟随工程色板；文本片段写到 doc.theme）。
          'palette',
        ];
        const bad = Object.keys(patch).filter((k) => !allowed.includes(k));
        if (bad.length > 0) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notWritable', { keys: bad.join(', ') }), {
            allowed,
          });
        }
        /* ---- 片段种类：先判「这个字段在这类片段上有没有意义」 ---- */
        const isAudio = clip.kind === 'audio';
        const isSource = clip.kind === 'source';
        const srcType = clip.kind === 'source' ? clip.source.type : null;
        if ((patch.fadeIn !== undefined || patch.fadeOut !== undefined) && !isAudio) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.fadeNotAudio'));
        }
        if (patch.srcIn !== undefined && !(isAudio || srcType === 'video')) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.srcInNotMedia'));
        }
        /*
         * 变速只对视频有意义。**负值在这里拒绝**：`source.speed` 是常速旋钮，
         * 倒放走关键帧曲线（`set_curve` 的 `speed`，可以取负）—— 两个入口都
         * 能倒放的话，「片段头一帧该显示哪一帧」会有两套解释。
         */
        if (patch.speed !== undefined) {
          const v = Number(patch.speed);
          if (srcType !== 'video') {
            throw new ControlFailure('invalid-argument', tr('agent.clip.speedNotVideo'));
          }
          if (!Number.isFinite(v) || v <= 0) {
            throw new ControlFailure('invalid-argument', tr('agent.clip.speedPositive'));
          }
        }
        if (patch.key !== undefined && !(srcType === 'image' || srcType === 'video')) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.mediaOnly', { field: 'key' }));
        }
        if (patch.quad !== undefined && !isSource) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.mediaOnly', { field: 'quad' }));
        }
        if (patch.crop !== undefined && !isSource) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.mediaOnly', { field: 'crop' }));
        }
        /*
         * 绑定片段：`null` = 解绑（回到 adjustment layer 语义）。字符串则必须是
         * 存在的 source 片段。与 `affectDepth` 互斥 —— 同一次 patch 里给两个
         * 直接拒绝，而不是悄悄留一个（语义矛盾不该被静默仲裁）。
         */
        if (patch.boundClipId !== undefined && patch.boundClipId !== null) {
          if (typeof patch.boundClipId !== 'string' || !patch.boundClipId) {
            throw new ControlFailure('invalid-argument', tr('agent.args.boundClip'));
          }
          checkBoundTarget(store, patch.boundClipId);
        }
        if (patch.boundClipId !== undefined && patch.affectDepth !== undefined) {
          throw new ControlFailure('invalid-argument', tr('agent.args.boundVsDepth'));
        }
        if (patch.blend !== undefined && !BLEND_MODES.some((b) => b.id === patch.blend)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.blend', { value: String(patch.blend) }), {
            validIds: BLEND_MODES.map((b) => b.id),
          });
        }
        if (patch.fit !== undefined && !['contain', 'cover', 'stretch'].includes(String(patch.fit))) {
          throw new ControlFailure('invalid-argument', tr('agent.args.fit', { value: String(patch.fit) }));
        }
        if (patch.opacity !== undefined && !Number.isFinite(Number(patch.opacity))) {
          throw new ControlFailure('invalid-argument', tr('agent.args.opacity'));
        }
        if (patch.fadeSec !== undefined && !(Number(patch.fadeSec) >= 0)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.fade'));
        }
        // 只认布尔：`"false"` / `0` 这类值写进去会让“隐藏”变成一次静默失败。
        if (patch.hidden !== undefined && typeof patch.hidden !== 'boolean') {
          throw new ControlFailure('invalid-argument', tr('agent.args.hidden'));
        }
        if (patch.palette !== undefined && patch.palette !== null) {
          if (isAudio) {
            throw new ControlFailure('invalid-argument', tr('agent.clip.mediaOnly', { field: 'palette' }));
          }
          if (
            typeof patch.palette !== 'string' ||
            !patch.palette ||
            !isKnownTheme(patch.palette, store.project.customThemes ?? [])
          ) {
            throw new ControlFailure(
              'not-found',
              tr('agent.typo.themeNotFound', { id: String(patch.palette) }),
              { validIds: themeIds(store.project.customThemes ?? null) },
            );
          }
        }
        if (patch.transform !== undefined && !isRecord(patch.transform)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.transform'));
        }
        if (
          patch.affectDepth !== undefined &&
          (!Number.isInteger(Number(patch.affectDepth)) || Number(patch.affectDepth) < 0)
        ) {
          throw new ControlFailure('invalid-argument', tr('agent.args.affectDepth'));
        }
        if (patch.fadeIn !== undefined && !(Number(patch.fadeIn) >= 0)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.fade'));
        }
        if (patch.fadeOut !== undefined && !(Number(patch.fadeOut) >= 0)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.fade'));
        }
        if (patch.srcIn !== undefined && !(Number(patch.srcIn) >= 0)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.seconds', { what: 'srcIn' }));
        }
        /*
         * 三个视觉字段先算出**落库值**再写：形状不对就在改动之前报错。
         * `null` 是明确的「关掉这个效果」，与「没给」是两件事 —— 后者要沿用现有值。
         */
        const keyNext =
          patch.key === undefined
            ? undefined
            : patch.key === null
              ? null
              : coerceKeySettings(patch.key, isSource ? clip.key : undefined);
        if (keyNext === null && patch.key !== null) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.badKey'), { key: patch.key });
        }
        const quadNext =
          patch.quad === undefined ? undefined : patch.quad === null ? null : coerceQuadCorners(patch.quad);
        if (quadNext === null && patch.quad !== null) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.badQuad'), { quad: patch.quad });
        }
        const cropNext =
          patch.crop === undefined
            ? undefined
            : patch.crop === null
              ? null
              : coerceCropEdges(patch.crop, (isSource ? clip.crop : undefined) ?? identityCrop());
        if (cropNext === null && patch.crop !== null) {
          throw new ControlFailure('invalid-argument', tr('agent.clip.badCrop'), { crop: patch.crop });
        }

        const hasFade = patch.fadeIn !== undefined || patch.fadeOut !== undefined;
        const hasSpeed = patch.speed !== undefined;
        const hasOther = Object.keys(patch).some((k) => k !== 'fadeIn' && k !== 'fadeOut' && k !== 'speed');
        const before = store.version;
        /*
         * 淡变 / 变速走 store 的专属方法（前者钳制淡区、后者要拿素材时长决定
         * 片段是否缩短），其余字段走 updateClip。没有外层事务时多笔提交必须
         * 自己包一层：一次工具调用只该留一条撤销记录。
         * `beginTx` 会**覆盖**已有快照，所以只在没有事务时包（会话层通常在整轮
         * 动作外面已经开了一个）。
         */
        const wrap = (hasFade || hasSpeed) && hasOther && !store.inTx;
        if (wrap) store.beginTx();
        try {
          if (hasFade) {
            store.setFades(clipId, {
              ...(patch.fadeIn === undefined ? {} : { fadeIn: Number(patch.fadeIn) }),
              ...(patch.fadeOut === undefined ? {} : { fadeOut: Number(patch.fadeOut) }),
            });
          }
          if (hasSpeed) store.setClipSpeed(clipId, Number(patch.speed));
          if (hasOther) {
            store.updateClip(clipId, label('set_clip_props'), (c) => {
              if (patch.label !== undefined) c.label = String(patch.label);
              if (patch.fadeSec !== undefined) c.fadeSec = Math.max(0, Number(patch.fadeSec));
              // 影响深度 / 绑定片段只对特效片段有意义（都是 EffectClip 的字段）。
              if (c.kind === 'effect' && patch.affectDepth !== undefined) {
                c.affectDepth = Number(patch.affectDepth);
                delete c.boundClipId;
              }
              if (c.kind === 'effect' && patch.boundClipId !== undefined) {
                if (patch.boundClipId === null) delete c.boundClipId;
                else c.boundClipId = String(patch.boundClipId);
                delete c.affectDepth;
              }
              if (c.kind === 'audio' && patch.srcIn !== undefined) c.srcIn = Math.max(0, Number(patch.srcIn));
              // 片段级开关（三种 kind 通用）：**必须放在下面那条 source 早退之前**，
              // 否则音频 / 特效片段上的 hidden 写不进去，而且不会报错。
              if (patch.hidden !== undefined) {
                if (patch.hidden) c.hidden = true;
                else delete c.hidden;
              }
              if (patch.palette !== undefined) {
                if (c.kind === 'source' && c.source.type === 'text') {
                  if (patch.palette === null) delete c.source.doc.theme;
                  else c.source.doc.theme = String(patch.palette);
                } else if (patch.palette === null) {
                  delete c.palette;
                } else if (c.kind === 'source' || c.kind === 'effect') {
                  c.palette = String(patch.palette);
                }
              }
              if (c.kind !== 'source') return;
              if (patch.blend !== undefined) c.blend = patch.blend as BlendMode;
              if (patch.opacity !== undefined) c.opacity = Number(patch.opacity);
              if (patch.fit !== undefined) c.fit = patch.fit as SourceClip['fit'];
              if (patch.transform !== undefined) Object.assign(c.transform, patch.transform);
              if (patch.srcIn !== undefined && c.source.type === 'video') {
                c.source.srcIn = Math.max(0, Number(patch.srcIn));
              }
              if (keyNext !== undefined) {
                if (keyNext === null) delete c.key;
                else c.key = keyNext;
              }
              if (quadNext !== undefined) {
                if (quadNext === null) delete c.quad;
                else c.quad = quadNext;
              }
              // 全零裁剪删字段（与 UI 同纪律）：留着它会让渲染多开一条裁剪路径。
              if (cropNext !== undefined) {
                if (cropNext === null || isIdentityCrop(cropNext)) delete c.crop;
                else c.crop = cropNext;
              }
            });
          }
          if (wrap) store.endTx(label('set_clip_props'));
        } catch (e) {
          if (wrap) store.cancelTx();
          throw e;
        }

        // 回显**改后的值**（只回请求里那几个键）：`{changed:true}` 让 agent
        // 只能靠再读一次片段或出一张图来确认，往返成本远高于这句回执。
        const after = needClip(store, clipId).clip;
        const applied: Record<string, unknown> = {};
        for (const key of Object.keys(patch)) {
          switch (key) {
            case 'transform':
              applied.transform = after.kind === 'source' ? { ...after.transform } : null;
              break;
            case 'affectDepth':
              applied.affectDepth = after.kind === 'effect' ? (after.affectDepth ?? 0) : null;
              break;
            case 'hidden':
              // 缺省 = 参与，回执给布尔（`undefined` 会被 JSON 丢掉，模型会以为没生效）。
              applied.hidden = after.hidden === true;
              break;
            case 'palette': {
              const priv = privatePaletteIdOf(after);
              applied.palette = priv ?? null;
              break;
            }
            case 'boundClipId':
              // 解绑回显 null（`undefined` 会被 JSON.stringify 丢掉，模型会以为没生效）。
              applied.boundClipId = after.kind === 'effect' ? (after.boundClipId ?? null) : null;
              break;
            case 'fadeIn':
            case 'fadeOut':
              applied[key] = after.kind === 'audio' ? (key === 'fadeIn' ? (after.fadeIn ?? 0) : (after.fadeOut ?? 0)) : null;
              break;
            case 'srcIn':
              applied.srcIn =
                after.kind === 'audio'
                  ? after.srcIn
                  : after.kind === 'source' && after.source.type === 'video'
                    ? after.source.srcIn
                    : null;
              break;
            case 'key':
              applied.key = after.kind === 'source' ? (after.key ?? null) : null;
              break;
            case 'quad':
              applied.quad = after.kind === 'source' ? (after.quad ?? null) : null;
              break;
            case 'crop':
              applied.crop = after.kind === 'source' ? (after.crop ?? null) : null;
              break;
            case 'speed':
              applied.speed =
                after.kind === 'source' && after.source.type === 'video' ? after.source.speed : null;
              break;
            default:
              applied[key] = (after as unknown as Record<string, unknown>)[key];
          }
        }
        /*
         * 变速的**副作用**也要回显：素材不够时片段会被缩短（`setClipSpeed`
         * 的规则）。只回 `speed` 的话，agent 会以为长度没变，下一句就说错。
         */
        if (hasSpeed) applied.end = after.end;
        return { changed: store.version !== before, applied };
      });
    },

    /**
     * 「一键随机」：按参数表里声明的规则重抽一组值，**一笔撤销**写进工程。
     *
     * 规则住在 `ParamDef.random`（缺省按类型推断，见 `core/randomize.ts`）。
     * 这里只负责选池子与落库 —— 宿主写一张「哪些能随机」的白名单，每加一个
     * 参数就要同步一次，漏掉的表现是「按钮对这个滑杆无效」。
     *
     * `keys` 可限定只随机某几个键（「只换配色」）。不传 = 全部可随机的项。
     */
    async randomizeSourceParams(clipId: string, keys?: string[], profile?: AgentProfileId) {
      return run(() => {
        const store = beforeWrite();
        const clip = needSourceClip(store, clipId);
        const prof = profile ?? 'full';
        if (isFrozenSourceType(clip.source.type, prof)) {
          throw new ControlFailure(
            'not-available',
            tr('agent.profile.sourceFrozen', { type: clip.source.type }),
            { profile: prof, validIds: ['three'] },
          );
        }
        const defs: ParamDef[] =
          clip.source.type === 'algo'
            ? paramsOf(clip.source.generator)
            : clip.source.type === 'three'
              ? threeParamDefs(threeCodeOf(clip.source) ?? '')
              : [];
        if (clip.source.type !== 'algo' && clip.source.type !== 'three') {
          throw new ControlFailure(
            'unsupported',
            tr('agent.clip.noSourceParams', { type: clip.source.type }),
          );
        }
        if (!defs.length) {
          throw new ControlFailure('invalid-argument', tr('agent.params.nothingRandomizable'));
        }

        const wanted = Array.isArray(keys) && keys.length ? new Set(keys) : null;
        if (wanted) {
          const unknown = [...wanted].filter((k) => !defs.some((d) => d.key === k));
          if (unknown.length) {
            throw new ControlFailure('invalid-argument', tr('agent.three.unknownParam', { key: unknown[0]! }), {
              validIds: defs.map((d) => d.key),
            });
          }
        }
        const pool = wanted ? defs.filter((d) => wanted.has(d.key)) : defs;

        /* 种子取墙上时间：这是一次**编辑动作**，不是逐帧求值，所以不涉及
         * 「预览与导出一致」。用 `mulberry32` 而不是
         * `Math.random()` 是为了「同一个种子点两次得到同一组值」可复现。 */
        const picked = randomizeValues(pool, mulberry32(hashSeed(Date.now() % 2147483647)));
        if (!Object.keys(picked).length) {
          throw new ControlFailure('invalid-argument', tr('agent.params.nothingRandomizable'));
        }

        const before = store.version;
        store.updateClip(clipId, label('randomize_params'), (c) => {
          if (c.kind !== 'source') return;
          if (c.source.type === 'algo') Object.assign(c.source.params, picked);
          else if (c.source.type === 'three') c.source.params = { ...(c.source.params ?? {}), ...picked };
        });
        return { changed: store.version !== before, values: picked };
      });
    },

    async setClipSourceParams(clipId, params, profile) {
      return run(() => {
        const store = beforeWrite();
        const clip = needSourceClip(store, clipId);
        const prof = profile ?? 'full';
        if (isFrozenSourceType(clip.source.type, prof)) {
          throw new ControlFailure(
            'not-available',
            tr('agent.profile.sourceFrozen', { type: clip.source.type }),
            { profile: prof, validIds: ['three', 'solid'] },
          );
        }
        const given = checkScalars(params, 'params');
        if (clip.source.type === 'algo') {
          const defs = paramsOf(clip.source.generator);
          checkKnownKeys(
            given,
            paramKeys(defs),
            tr('agent.what.generator', { id: clip.source.generator }),
          );
          checkAssetParams(given, defs, store.project.assets);
        } else if (clip.source.type === 'solid') {
          checkKnownKeys(given, ['color'], tr('agent.what.solid'));
        } else if (clip.source.type === 'subtitle') {
          /*
           * 字幕：`text` + 字符样式键。值在写入前按参数表校验 ——
           * `applySubtitleParam` 对坏值是**静默忽略**的（界面入口的兜底），
           * 而 agent 拿到的回执必须反映「到底写进去了什么」，所以这里先拒。
           */
          const allowed = ['text', ...SUBTITLE_STYLE_KEYS];
          checkKnownKeys(given, allowed, tr('agent.what.subtitle'));
          for (const [key, value] of Object.entries(given)) {
            if (key === 'text') {
              if (typeof value !== 'string' || !value.trim()) {
                throw new ControlFailure('invalid-argument', tr('agent.clip.needText'));
              }
              continue;
            }
            const def = subtitleParamDef(key as SubtitleParamKey);
            if (!def) continue;
            if (def.type === 'color') {
              if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
                throw new ControlFailure('invalid-argument', tr('agent.clip.badStyleValue', { key }));
              }
            } else if (def.type === 'select') {
              const ok = (def.options ?? []).some((o) => o.value === String(value));
              if (!ok) {
                throw new ControlFailure('invalid-argument', tr('agent.clip.badStyleValue', { key }), {
                  validIds: (def.options ?? []).map((o) => o.value),
                });
              }
            } else if (def.type === 'range' && typeof value !== 'number') {
              throw new ControlFailure('invalid-argument', tr('agent.clip.badStyleValue', { key }));
            }
          }
        } else if (clip.source.type === 'three') {
          /*
           * three 的参数**不是硬编码表**，而是代码里 `params()` 声明的那几个键。
           * 与 algo / solid 走同一个入口（`set_params`）：插件的时间轴命令也走
           * 这里，独立一个 `set_three_params` 会让插件看不见 three 的参数面。
           */
          return writeThreeParams(store, clipId, given);
        } else {
          throw new ControlFailure(
            'unsupported',
            tr('agent.clip.noSourceParams', { type: clip.source.type }),
          );
        }
        const before = store.version;
        store.updateClip(clipId, label('set_params'), (c) => {
          if (c.kind !== 'source') return;
          if (c.source.type === 'algo') Object.assign(c.source.params, given);
          else if (c.source.type === 'solid' && typeof given.color === 'string') c.source.color = given.color;
          else if (c.source.type === 'subtitle') {
            for (const [key, value] of Object.entries(given)) {
              if (key === 'text') c.source.text = sanitizeSubtitleText(value);
              else applySubtitleParam(c.source.style, key as Exclude<SubtitleParamKey, 'text'>, value);
            }
          }
        });
        const after = needSourceClip(store, clipId);
        const values: Record<string, number | string> = {};
        for (const key of Object.keys(given)) {
          if (after.source.type === 'algo') values[key] = after.source.params[key] ?? given[key]!;
          else if (after.source.type === 'solid' && key === 'color') values.color = after.source.color;
          else if (after.source.type === 'subtitle') {
            values[key] = readSubtitleParam(after.source.text, after.source.style, key as SubtitleParamKey);
          }
        }
        return { changed: store.version !== before, values };
      });
    },

    async seedPatternFromAsset(clipId: string, param: string, assetId: string, profile?: AgentProfileId) {
      return run(async () => {
        const store = beforeWrite();
        const prof = profile ?? 'full';
        if (isFrozenSourceType('algo', prof)) {
          throw new ControlFailure('not-available', tr('agent.profile.sourceFrozen', { type: 'algo' }), {
            profile: prof,
          });
        }
        const clip = needSourceClip(store, clipId);
        if (clip.source.type !== 'algo') {
          throw new ControlFailure('unsupported', tr('agent.algo.notAlgo', { id: clipId, type: clip.source.type }));
        }
        const def = getGenerator(clip.source.generator);
        if (!def) {
          throw new ControlFailure('not-found', tr('agent.gen.notFound', { id: clip.source.generator }));
        }
        const target = def.params.find((p) => p.key === param);
        if (!target || target.type !== 'pattern') {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.pattern.notPattern', { id: def.id, param }),
            { validIds: def.params.filter((p) => p.type === 'pattern').map((p) => p.key) },
          );
        }

        const assets = ctx.getAssets();
        if (!assets) throw new ControlFailure('unsupported', tr('agent.pattern.unsupported'));
        const declared = store.project.assets[assetId];
        const kind = declared?.kind ?? assets.input(assetId)?.kind;
        if (!kind) {
          throw new ControlFailure('not-found', tr('agent.asset.notFound', { id: assetId }), {
            validIds: Object.keys(store.project.assets),
          });
        }
        if (kind !== 'image') {
          throw new ControlFailure('invalid-argument', tr('agent.pattern.notImage', { id: assetId }));
        }
        const bytes = await assets.readAll(assetId);
        if (!bytes || bytes.byteLength === 0) {
          throw new ControlFailure('not-found', tr('agent.pattern.noBytes', { id: assetId }));
        }

        /*
         * 采样分辨率 = 模拟网格。图案盖回网格时是恒等映射，图片就是初始状态；
         * 用编辑器那个 32² 的话，256 宽的网格上只会在中间出现一小块。
         */
        const grid = gridSizeFromDefs(clip.source.params, def.params) ?? { w: 32, h: 32 };
        const name = assets.input(assetId)?.originName ?? '';
        const type = name.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : 'image/png';
        // `Uint8Array<ArrayBufferLike>` 不满足 BlobPart（TS 5.9），切一份自己的 buffer。
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const bm = await bitmapFromImageBlob(new Blob([buf], { type }), grid.w, grid.h);
        if (!bm) {
          throw new ControlFailure('unsupported', tr('agent.pattern.decodeFailed', { id: assetId }));
        }
        const pattern = encodePattern(bm);

        // 图案与 `seedMode` 在同一笔撤销里：只写图案的话，生成器还在随机撒种，
        // 模型会以为工具没生效、再调一次。
        const seedParam = def.params.find((p) => p.key === 'seedMode');
        const canSeed =
          seedParam?.type === 'select' && seedParam.options.some((o) => o.value === 'pattern');
        store.updateClip(clipId, label('seed_pattern_from_asset'), (c) => {
          if (c.kind !== 'source' || c.source.type !== 'algo') return;
          c.source.params[param] = pattern;
          if (canSeed) c.source.params.seedMode = 'pattern';
        });
        return { param, pattern, w: bm.w, h: bm.h };
      });
    },

    async setGenerator(clipId, generator, params, profile) {
      return run(() => {
        const store = beforeWrite();
        const prof = profile ?? 'full';
        if (isFrozenSourceType('algo', prof)) {
          throw new ControlFailure('not-available', tr('agent.profile.sourceFrozen', { type: 'algo' }), {
            profile: prof,
          });
        }
        const clip = needSourceClip(store, clipId);
        if (clip.source.type !== 'algo') {
          throw new ControlFailure('unsupported', tr('agent.algo.notAlgo', { id: clipId, type: clip.source.type }));
        }
        generator = resolveDefId('generator', generator);
        const def = getGenerator(generator);
        if (!def) {
          throw new ControlFailure('not-found', tr('agent.algo.notFound', { id: generator }), {
            validIds: listGenerators().map((g) => g.id),
          });
        }
        const given = params === undefined ? {} : checkScalars(params, 'params');
        checkKnownKeys(given, paramKeys(def.params), tr('agent.what.generator', { id: generator }));
        const staleKeys = new Set(paramKeys(paramsOf(clip.source.generator)));
        /*
         * 参数默认值必须**一并写入**：只换 generator 名而沿用旧 params 的话，
         * 新生成器会拿到一堆它不认识的键（被静默忽略），画面停在上一次的形态上。
         */
        const next = { ...defaultParams(generator), ...given };
        // 名字同理（与 UI `changeAlgo` 同一份判定）：只在还是旧生成器的默认名时才换。
        const nextLabel = labelAfterGeneratorChange(clip.source.generator, clip.label, generator, tr);
        const before = store.version;
        store.updateClip(clipId, label('set_generator'), (c) => {
          if (c.kind !== 'source' || c.source.type !== 'algo') return;
          c.source.generator = generator;
          c.source.params = { ...next };
          c.label = nextLabel;
          /*
           * 旧生成器的参数曲线在新生成器上没有对应物：留着它们既不会生效，
           * 又会让 `set_curve` 的可读名解析多出一批死键（与 UI `changeAlgo` 同一处置）。
           */
          for (const key of staleKeys) delete c.curves[key];
        });
        const after = needSourceClip(store, clipId);
        const values: Record<string, number | string> = {};
        if (after.source.type === 'algo') {
          for (const key of Object.keys(next)) values[key] = after.source.params[key] ?? next[key]!;
        }
        return { generator, params: values };
      });
    },

    async setThreeParams(clipId, params) {
      // 旧方法保留给既有直接调用方（E2E / 宿主代码）；工具面已统一到 set_params。
      return run(() => {
        const store = beforeWrite();
        const { values } = writeThreeParams(store, clipId, params);
        return { clipId, changed: Object.keys(values).length, params: values };
      });
    },

    async setThreeCode(clipId, code) {
      return run(async () => {
        const store = beforeWrite();
        const target = needThreeClip(store, clipId);
        /*
         * 引用型片段**没有自己的代码**。改了它等于悄悄分叉 —— 之后改插件再也
         * 影响不到这一条，而使用者以为还是同一份。要改就走插件（plugin_edit），
         * 要分叉就先另建一条内联片段。
         */
        if (target.source.ref) {
          throw new ControlFailure('unsupported', tr('agent.three.isRef', {
            plugin: target.source.ref.plugin,
            name: target.source.ref.name,
          }), { hint: 'edit the plugin with plugin_edit; a referencing clip has no code of its own' });
        }
        const next = checkThreeCode(code);
        /*
         * 旧代码里有、新代码里没有的参数键：它们上的曲线在新参数表里没有对应物，
         * 留着既不生效、又会让 `set_curve` 的可读名解析多出一批死键。
         * **同名键保留** —— 改代码通常只是改实现，不该顺手删掉用户做的动画
         * （与 `set_generator` 的全删不同：那是换了一整个生成器）。
         */
        const staleKeys = new Set(readThreeParams(target.source.code ?? '').map((d) => d.key));
        for (const d of readThreeParams(next)) staleKeys.delete(d.key);
        store.updateClip(clipId, label('set_three_code'), (c) => {
          if (c.kind !== 'source' || c.source.type !== 'three') return;
          c.source.code = next;
          for (const key of staleKeys) delete c.curves[key];
        });
        /*
         * 试跑用**落库后**的对象：`updateClip` 里可能还有校验侧的清洗，
         * 而回执必须描述「现在工程里那一份」，不是「我打算写的那一份」。
         */
        const after = needThreeClip(store, clipId);
        const three = await probeThree(after);
        return { clipId, chars: next.length, lines: next.split('\n').length, three };
      });
    },

    async setEffectParams(clipId, chainIndex, values, enabled, mask) {
      return run(() => {
        const store = beforeWrite();
        const clip = needEffectClip(store, clipId);
        const inst = clip.chain[chainIndex];
        if (!inst) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.args.chainIndex', { index: chainIndex, max: clip.chain.length - 1 }),
          );
        }
        /*
         * 参数、开关、蒙版是可分开的：「关掉这条看差异」不该被迫带一个参数，
         * 反之亦然。三个都没给才是错误（那次调用什么都不会发生）。
         */
        if (values === undefined && enabled === undefined && mask === undefined) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.args.emptyPatch', { what: 'params / enabled / mask' }),
          );
        }
        const given = values === undefined ? {} : checkScalars(values, 'values');
        if (Object.keys(given).length > 0) {
          const defs = getEffect(inst.defId)?.params ?? [];
          checkKnownKeys(given, paramKeys(defs), tr('agent.what.effect', { id: inst.defId }));
          checkAssetParams(given, defs, store.project.assets);
        }
        /*
         * 蒙版引用：**所有校验都在写库之前**做完，这样「被拒」时工程一个字没动。
         * 环的判据与检查器共用 `core/mask.ts` —— 两处各写一份的话，
         * 「面板里能接、模型接不了」或者反过来，迟早出现。
         */
        let nextMask: MaskRef | null | undefined = undefined;
        if (mask !== undefined) {
          /*
           * 每个特效都接受蒙版（缺省的 `composite` 模式在链上混回），所以这里不判
           * 「这个 def 吃不吃蒙版」—— 判了就是把「只有声明过的才能用」重新引进来。
           */
          if (mask === null) {
            nextMask = null;
          } else {
            const clean = sanitizeMaskRef(mask);
            if (!clean) {
              throw new ControlFailure('invalid-argument', tr('agent.args.maskShape'));
            }
            if (clean.kind === 'clip') {
              const target = store.findClip(clean.clipId)?.clip;
              if (!target || target.kind !== 'source') {
                throw new ControlFailure(
                  'invalid-argument',
                  tr('agent.args.maskTarget', { id: clean.clipId }),
                );
              }
              if (maskRefCreatesCycle(store.project, clipId, clean.clipId)) {
                throw new ControlFailure('conflict', tr('agent.args.maskCycle'), {
                  hint: 'pick a clip that does not (transitively) reference this effect clip',
                });
              }
            } else if (clean.kind === 'asset') {
              if (store.project.assets[clean.assetId]?.kind !== 'image') {
                throw new ControlFailure(
                  'invalid-argument',
                  tr('agent.args.maskTarget', { id: clean.assetId }),
                );
              }
            }
            nextMask = clean;
          }
        }
        const before = store.version;
        if (values !== undefined || enabled !== undefined) {
          store.updateClip(clipId, label('set_params'), (c) => {
            if (c.kind !== 'effect') return;
            const target = c.chain[chainIndex];
            if (!target) return;
            if (enabled !== undefined) target.enabled = enabled;
            if (Object.keys(given).length > 0) Object.assign(target.values, given);
          });
        }
        if (nextMask !== undefined) {
          // store 那边会再判一次环（它是最后一道闸），这里失败说明两次判断之间被改过。
          if (!store.setEffectMaskRef(clipId, inst.instanceId, nextMask)) {
            throw new ControlFailure('conflict', tr('agent.args.maskCycle'));
          }
        }
        const after = needEffectClip(store, clipId).chain[chainIndex];
        const applied: Record<string, number | string> = {};
        for (const key of Object.keys(given)) applied[key] = after?.values[key] ?? given[key]!;
        return {
          changed: store.version !== before,
          values: applied,
          enabled: after?.enabled ?? true,
          mask: after ? (maskRefOf(after) ?? null) : null,
        };
      });
    },

    async setCurve(clipId, param, curve, profile) {
      return run(() => {
        const store = beforeWrite();
        const { clip } = needClip(store, clipId);
        // 可读名 → 规范键（`blur.amount` → `<uuid>.amount`）。歧义时报候选。
        const key = resolveCurveKey(clip, param);
        const prof = profile ?? 'full';
        if (
          clip.kind === 'source' &&
          isFrozenSourceType(clip.source.type, prof) &&
          !frozenClipCurveKeyAllowed(key)
        ) {
          throw new ControlFailure(
            'not-available',
            tr('agent.profile.sourceFrozen', { type: clip.source.type }),
            { profile: prof, validIds: ['opacity', 'transform.*'] },
          );
        }
        // 缺 `interp` 时按 smooth 落库（工具描述里写明了默认值）。
        const normalized = curve === null ? null : withDefaultInterp(curve);
        if (normalized !== null) validateCurve(key, normalized);
        const before = store.version;
        store.updateClip(clipId, label('set_curve'), (c) => {
          if (normalized === null) delete c.curves[key];
          else c.curves[key] = normalized;
        });
        return { changed: store.version !== before, param: key };
      });
    },

    async listModulators() {
      return run(() => {
        const store = needStore();
        const clips = store.allClips();
        const list = store.project.modulators ?? [];
        return {
          modulators: list.map<ModulatorView>((m) => ({
            id: m.id,
            name: m.name,
            expr: m.expr,
            unit: { ...m.unit },
            refs: modulatorRefs(list, clips, m.id).map((r) => ({
              clipId: r.clipId,
              clipLabel: r.clipLabel,
              param: r.key,
              slots: r.slots,
            })),
          })),
          functions: exprFunctions(),
        };
      });
    },

    async setModulator(req) {
      return run(() => {
        const store = beforeWrite();
        const expr = typeof req.expr === 'string' ? req.expr.trim() : undefined;
        if (expr !== undefined) {
          const parsed = parseCached(expr);
          if (!parsed.ok) {
            throw new ControlFailure(
              'invalid-argument',
              tr('agent.mod.badExpr', { code: parsed.error.code, at: parsed.error.at + 1 }),
              { code: parsed.error.code, at: parsed.error.at },
            );
          }
        }
        const list = store.project.modulators ?? [];
        const target = req.id ? list.find((m) => m.id === req.id) : undefined;
        if (req.id && !target) {
          throw new ControlFailure('not-found', tr('agent.mod.notFound', { id: req.id }), {
            validIds: list.map((m) => m.id),
          });
        }
        if (!target && list.length >= MAX_MODULATORS) {
          throw new ControlFailure('conflict', tr('agent.mod.tooMany', { max: MAX_MODULATORS }));
        }
        // 区间：只给一端时另一端取旧值（改上下限不该要求两边都写）。
        const lo = req.min ?? target?.unit.min ?? -1;
        const hi = req.max ?? target?.unit.max ?? 1;
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo === hi) {
          throw new ControlFailure('invalid-argument', tr('agent.mod.badRange', { min: lo, max: hi }));
        }
        const id = target?.id ?? newId();
        const created = !target;
        const nextExpr = expr ?? target?.expr ?? defaultModulatorExpr();
        const nextName = (req.name ?? target?.name ?? tr('mod.defaultName', { n: list.length + 1 }))
          .trim()
          .slice(0, 40);
        /*
         * 一笔 commit 做完三件事（建 / 改名 / 改表达式），不是三次 store 方法调用：
         * 那样一次工具调用会留下三条撤销记录，用户按一下 Ctrl+Z 只退回三分之一。
         */
        store.commit(label('set_modulator'), (p) => {
          const arr = p.modulators ?? [];
          const entry = {
            id,
            name: nextName || id.slice(0, 8),
            expr: nextExpr,
            unit: { min: Math.min(lo, hi), max: Math.max(lo, hi) },
          };
          p.modulators = target ? arr.map((m) => (m.id === id ? entry : m)) : [...arr, entry];
        });
        const after = store.project.modulators ?? [];
        const refs = modulatorRefs(after, store.allClips(), id).reduce((n, r) => n + r.slots, 0);
        return { id, created, expr: nextExpr, refs };
      });
    },

    async removeModulator(id) {
      return run(() => {
        const store = beforeWrite();
        const list = store.project.modulators ?? [];
        if (!list.some((m) => m.id === id)) {
          throw new ControlFailure('not-found', tr('agent.mod.notFound', { id }), {
            validIds: list.map((m) => m.id),
          });
        }
        const refs = store.removeModulator(id);
        return { removed: true, refs: refs.reduce((n, r) => n + r.slots, 0) };
      });
    },

    async bindModulator(req, profile) {
      return run(() => {
        const store = beforeWrite();
        const { clip } = needClip(store, req.clipId);
        const list = store.project.modulators ?? [];
        if (!list.some((m) => m.id === req.modulatorId)) {
          throw new ControlFailure('not-found', tr('agent.mod.notFound', { id: req.modulatorId }), {
            validIds: list.map((m) => m.id),
          });
        }
        // 与 set_curve 同一套可读名解析：`blur.amount` → `<uuid>.amount`，歧义即报错。
        const param = resolveCurveKey(clip, req.param);
        const prof = profile ?? 'full';
        if (
          clip.kind === 'source' &&
          isFrozenSourceType(clip.source.type, prof) &&
          !frozenClipCurveKeyAllowed(param)
        ) {
          throw new ControlFailure(
            'not-available',
            tr('agent.profile.sourceFrozen', { type: clip.source.type }),
            { profile: prof, validIds: ['opacity', 'transform.*'] },
          );
        }
        const gain = req.gain === undefined ? MOD_DEFAULT_GAIN : Number(req.gain);
        if (!Number.isFinite(gain)) {
          throw new ControlFailure('invalid-argument', tr('agent.mod.badGain', { gain: String(req.gain) }));
        }
        const mode = req.mode === 'mul' ? 'mul' : 'add';
        store.bindModulator(req.clipId, param, req.modulatorId, gain, mode);
        const after = needClip(store, req.clipId).clip;
        return { param, slots: (after.mods?.[param] ?? []).map((s) => ({ ...s })) };
      });
    },

    async unbindModulator(clipId, param, modulatorId, profile) {
      return run(() => {
        const store = beforeWrite();
        const { clip } = needClip(store, clipId);
        const key = resolveCurveKey(clip, param);
        const prof = profile ?? 'full';
        if (
          clip.kind === 'source' &&
          isFrozenSourceType(clip.source.type, prof) &&
          !frozenClipCurveKeyAllowed(key)
        ) {
          throw new ControlFailure(
            'not-available',
            tr('agent.profile.sourceFrozen', { type: clip.source.type }),
            { profile: prof, validIds: ['opacity', 'transform.*'] },
          );
        }
        const current = clip.mods?.[key] ?? [];
        const next = modulatorId ? current.filter((s) => s.ref !== modulatorId) : [];
        if (next.length === current.length) {
          throw new ControlFailure('not-found', tr('agent.mod.notBound', { param: key }), {
            bound: current.map((s) => s.ref),
          });
        }
        store.setClipMods(clipId, key, next.length > 0 ? next : null);
        return { param: key, slots: next.length };
      });
    },

    async addEffect(clipId, defId, values, index, enabled) {
      return run(() => {
        const store = beforeWrite();
        const clip = needEffectClip(store, clipId);
        defId = resolveDefId('effect', defId);
        const def = getEffect(defId);
        if (!def) {
          throw new ControlFailure('not-found', tr('agent.fx.notFound', { id: defId }), {
            validIds: getCapabilities().effects.map((e) => e.id),
          });
        }
        const given = checkScalars(values ?? {}, 'values');
        checkKnownKeys(given, paramKeys(def.params), tr('agent.what.effect', { id: defId }));
        // 默认值补齐：agent 只给「想改的那几个」。
        const merged = { ...defaultEffectValues(defId), ...given };
        /*
         * 实例 id 用**完整** `newId()`，不再截 8 位。
         *
         * 曲线键是 `${instanceId}.${param}`，截短之后有两种 id 形态同时存在于工程里
         * （`add_effect_clip` 的 chain 给的是完整 id），模型必须记住「哪个接口返回的是
         * 哪种」才能写对 `set_curve` —— 它做不到，实测就只能在报错里抄 allowed。
         * 统一成完整 id 之后，返回值本身就能直接用。
         */
        const instanceId = newId();
        const at = index === undefined ? clip.chain.length : Math.max(0, Math.min(index, clip.chain.length));
        const on = enabled ?? true;
        store.updateClip(clipId, label('add_effect'), (c) => {
          if (c.kind !== 'effect') return;
          c.chain.splice(at, 0, { instanceId, defId, enabled: on, values: merged });
        });
        return { instanceId, chainIndex: at, keyPrefix: `${instanceId}.`, enabled: on };
      });
    },

    async removeEffect(clipId, chainIndex) {
      return run(() => {
        const store = beforeWrite();
        const clip = needEffectClip(store, clipId);
        if (!clip.chain[chainIndex]) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.args.chainIndex', { index: chainIndex, max: clip.chain.length - 1 }),
          );
        }
        store.updateClip(clipId, label('remove_effect'), (c) => {
          if (c.kind === 'effect') c.chain.splice(chainIndex, 1);
        });
        return { changed: true };
      });
    },

    async reorderEffect(clipId, from, to) {
      return run(() => {
        const store = beforeWrite();
        const clip = needEffectClip(store, clipId);
        const n = clip.chain.length;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= n || to >= n) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.args.effectIndex', { max: n - 1 }),
            { from, to },
          );
        }
        if (from !== to) {
          store.updateClip(clipId, label('reorder_effect'), (c) => {
            if (c.kind !== 'effect') return;
            const [moved] = c.chain.splice(from, 1);
            if (moved) c.chain.splice(to, 0, moved);
          });
        }
        return { changed: from !== to };
      });
    },

    /* ---- 转场 ---- */

    async setTransition(clipId, defId, duration, values, side = 'out') {
      return run(() => {
        const store = beforeWrite();
        defId = resolveDefId('transition', defId);
        if (!getTransition(defId)) {
          throw new ControlFailure('not-found', tr('agent.tr.notFound', { id: defId }), {
            validIds: getCapabilities().transitions.map((t) => t.id),
          });
        }
        const host = transitionHostOf(store, clipId);
        if (!host) {
          throw new ControlFailure('unsupported', tr('agent.transition.host', { id: clipId }));
        }
        // 先用 core 的同一个函数问一次「这个剪切点能不能落」——store 那边对落不了
        // 地的情况是**静默不动**的，那种「什么都没发生」对 agent 不可接受。
        const cut = transitionCut(host.track, host.index, side as TransitionSide);
        if (!cut.ok) {
          throw new ControlFailure('unsupported', tr('agent.transition.cut', { reason: cut.reason }), {
            reason: cut.reason,
            side,
          });
        }
        const merged = { ...defaultTransitionValues(defId), ...(values ?? {}) };
        const before = store.version;
        store.setTransition(clipId, side as TransitionSide, defId, duration, merged);
        return { changed: store.version !== before, side };
      });
    },

    async clearTransition(clipId, side = 'out') {
      return run(() => {
        const store = beforeWrite();
        needClip(store, clipId);
        const before = store.version;
        store.setTransition(clipId, side as TransitionSide, '', 0, {});
        return { changed: store.version !== before };
      });
    },

    /* ---- 视频预剪辑（v13） ---- */

    async setAssetRange(assetId, input) {
      return run(() => {
        const store = beforeWrite();
        const view = rangesView(store, assetId);
        if (view.durationSec === null) {
          throw new ControlFailure('unsupported', tr('agent.args.unknownAsset', { id: assetId }));
        }
        const norm = normalizeRange(input, view.durationSec, view.fps);
        if (!norm) {
          throw new ControlFailure('invalid-argument', tr('agent.args.badRange'), { input });
        }
        const existing = input.id ? store.project.assets[assetId]?.ranges?.find((r) => r.id === input.id) : undefined;
        const range =
          existing !== undefined
            ? { ...existing, ...norm, ...(input.name ? { name: input.name } : {}) }
            : {
                ...newRange(
                  norm.inSec,
                  norm.outSec,
                  input.name ?? nextRangeName(view.ranges, (n) => tr('preclip.rangeDefault', { n })),
                ),
              };
        store.setAssetRange(assetId, range);
        return { ...rangesView(store, assetId), rangeId: range.id };
      });
    },

    async removeAssetRange(assetId, rangeId) {
      return run(() => {
        const store = beforeWrite();
        store.removeAssetRange(assetId, rangeId);
        return rangesView(store, assetId);
      });
    },

    async setActiveRange(assetId, rangeId) {
      return run(() => {
        const store = beforeWrite();
        store.setActiveRange(assetId, rangeId);
        return rangesView(store, assetId);
      });
    },

    /* ---- 视频音频（v13） ---- */

    async detachVideoAudio(clipId) {
      return run(() => {
        const store = beforeWrite();
        const audioClipId = store.detachVideoAudio(clipId);
        const audio = audioClipId ? store.findClip(audioClipId) : null;
        return { audioClipId, trackId: audio?.track.id ?? null };
      });
    },

    async setAudioLock(clipId, locked) {
      return run(() => {
        const store = beforeWrite();
        const before = store.version;
        store.setAudioLocked(clipId, locked);
        const clip = store.findClip(clipId)?.clip;
        return {
          changed: store.version !== before,
          lockedTo: clip?.kind === 'audio' ? (clip.lockedTo ?? null) : null,
        };
      });
    },

    async setClipAudio(clipId, patch) {
      return run(() => {
        const store = beforeWrite();
        needClip(store, clipId);
        const before = store.version;
        if (patch.gainDb !== undefined) store.setClipGainDb(clipId, patch.gainDb);
        if (patch.fadeIn !== undefined) store.setClipAudioFade(clipId, 'in', patch.fadeIn);
        if (patch.fadeOut !== undefined) store.setClipAudioFade(clipId, 'out', patch.fadeOut);
        if (patch.muted !== undefined) store.setVideoAudioMuted(clipId, patch.muted);
        return { changed: store.version !== before };
      });
    },

    /* ---- 工程 ---- */

    /**
     * 改工程级参数。**一个字段一笔 commit**（`ProjectStore` 的每个 setter 自带
     * 一个），所以一次给多字段会产生多条撤销记录 —— agent 想「一键撤销」应当
     * 先用 `beginTx` / `endTx` 把整段包起来。
     */
    async setProject(patch) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(patch) || Object.keys(patch).length === 0) {
          throw new ControlFailure('invalid-argument', tr('agent.args.emptyPatch', { what: 'patch' }));
        }
        const allowed = ['name', 'fps', 'resolution', 'duration', 'beatGrid', 'overlapBehavior'];
        const bad = Object.keys(patch).filter((k) => !allowed.includes(k));
        if (bad.length > 0) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notWritable', { keys: bad.join(', ') }), {
            allowed,
          });
        }
        const changed: string[] = [];
        const step = (name: string, fn: () => void) => {
          const v0 = store.version;
          fn();
          if (store.version !== v0) changed.push(name);
        };
        if (patch.name !== undefined) {
          if (typeof patch.name !== 'string' || !patch.name.trim()) {
            throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'name' }));
          }
          step('name', () => store.setProjectName(String(patch.name)));
        }
        if (patch.fps !== undefined) step('fps', () => store.setFps(Number(patch.fps)));
        if (patch.resolution !== undefined) {
          const res = patch.resolution;
          if (!isRecord(res)) {
            throw new ControlFailure('invalid-argument', tr('agent.args.resolution'));
          }
          const w = Number(res.w);
          const h = Number(res.h);
          step('resolution', () => store.setResolution(w, h));
        }
        if (patch.duration !== undefined) step('duration', () => store.setDuration(Number(patch.duration)));
        if (patch.beatGrid !== undefined) {
          const grid = patch.beatGrid;
          if (!isRecord(grid)) {
            throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'beatGrid' }));
          }
          step('beatGrid', () =>
            store.setBeatGrid(grid as { bpm?: number; offset?: number; beatsPerBar?: number }),
          );
        }
        if (patch.overlapBehavior !== undefined) {
          const v = patch.overlapBehavior;
          if (v !== 'push' && v !== 'reject' && v !== 'trim') {
            throw new ControlFailure('invalid-argument', tr('agent.args.overlap', { value: String(v) }));
          }
          step('overlapBehavior', () => store.setOverlapBehavior(v));
        }
        return { changed };
      });
    },

    async setBeatMarks(marks) {
      return run(() => {
        const store = beforeWrite();
        if (!Array.isArray(marks)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'beatMarks' }));
        }
        /*
         * 校验前置（AGENTS「参数不合法时在改动之前抛」）：NaN / 负数会在吸附与
         * 画布换算里变成「线画到屏幕外、拖拽永远吸不到」的静默故障。
         * 数组顺序 / 重复点不报错 —— 那是语义上的集合，清洗成升序去重即可。
         */
        for (let i = 0; i < marks.length; i += 1) {
          const m = marks[i];
          if (typeof m !== 'number' || !Number.isFinite(m) || m < 0) {
            throw new ControlFailure(
              'invalid-argument',
              tr('agent.args.seconds', { what: `beatMarks[${i}]` }),
            );
          }
        }
        const next = sanitizeBeatMarks(marks);
        const before = store.version;
        store.setBeatMarks(next);
        return { changed: store.version !== before, beatMarks: [...store.project.beatMarks] };
      });
    },

    async editSections(req) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(req) || typeof req.op !== 'string') {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'op' }));
        }
        const sectionsOf = (): SceneSectionView[] =>
          store.project.sections.map((s) => ({
            id: s.id,
            name: s.name,
            start: s.start,
            ...(s.color ? { color: s.color } : {}),
          }));
        const need = (id: string) => {
          const section = store.project.sections.find((s) => s.id === id);
          if (!section) {
            throw new ControlFailure('not-found', tr('agent.section.notFound', { id }), {
              validIds: store.project.sections.map((s) => s.id),
            });
          }
          return section;
        };
        const before = JSON.stringify(store.project.sections);
        // 先取成 `string`：switch 的 default 分支里 `req` 已经被收窄成 never。
        const rawOp = String((req as { op?: unknown }).op);
        const startOf = (v: unknown, what: string): number => {
          if (!Number.isFinite(Number(v))) {
            throw new ControlFailure('invalid-argument', tr('agent.args.seconds', { what }));
          }
          // 段落只存起点；越界会让段落带跑到工程外（时间轴上表现为「最后一段不见了」）。
          return Math.min(Math.max(0, Number(v)), store.project.duration);
        };

        switch (req.op) {
          case 'add':
            store.addSection(startOf(req.start, 'start'), typeof req.name === 'string' ? req.name : undefined);
            break;
          case 'split': {
            const section = need(String(req.sectionId ?? ''));
            const at = startOf(req.at, 'at');
            const created = store.splitSection(section.id, at);
            if (!created) {
              /*
               * `splitSection` 在两半太窄时返回 null（菜单据此置灰）。静默成功会让
               * 模型以为切开了，然后对着一份没变的 sections 继续往下做。
               */
              throw new ControlFailure('invalid-argument', tr('agent.section.tooNarrow', { at }));
            }
            break;
          }
          case 'rename': {
            const section = need(String(req.sectionId ?? ''));
            const name = String(req.name ?? '').trim();
            if (!name) throw new ControlFailure('invalid-argument', tr('agent.section.badName'));
            store.renameSection(section.id, name);
            break;
          }
          case 'remove':
            store.removeSection(need(String(req.sectionId ?? '')).id);
            break;
          case 'move': {
            const section = need(String(req.sectionId ?? ''));
            store.moveSection(section.id, startOf(req.start, 'start'));
            break;
          }
          default:
            throw new ControlFailure('invalid-argument', tr('agent.section.badOp', { op: rawOp }), {
              validIds: ['add', 'split', 'rename', 'remove', 'move'],
            });
        }
        return { changed: JSON.stringify(store.project.sections) !== before, sections: sectionsOf() };
      });
    },

    async editIssues(req) {
      return run<IssueEditView>(() => {
        const store = beforeWrite();
        if (!isRecord(req) || typeof req.op !== 'string') {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'op' }));
        }
        const before = JSON.stringify(store.project.issues ?? []);
        const rawOp = String((req as { op?: unknown }).op);

        /** 0..1 的坐标 / 尺寸：**钳制而不是报错** —— 标在边角上本来就会有一半在画面外。 */
        const unit = (v: unknown, what: string): number => {
          const n = Number(v);
          if (!Number.isFinite(n)) {
            throw new ControlFailure('invalid-argument', tr('agent.issue.badRect'), { what });
          }
          return Math.min(1, Math.max(0, n));
        };
        const timeArg = (v: unknown, what: string): number => {
          const n = Number(v);
          if (!Number.isFinite(n)) {
            throw new ControlFailure('invalid-argument', tr('agent.issue.badSpan'), { what });
          }
          return n;
        };
        /** 起点省略 = 当前播放头；结尾省略 = 起点 + 一帧（由 `normalizeIssueSpan` 保底）。 */
        const spanOf = (startV: unknown, endV: unknown): { start: number; end: number } => {
          const start = startV === undefined ? ctx.getPlayT() : timeArg(startV, 'start');
          const end = endV === undefined ? undefined : timeArg(endV, 'end');
          return normalizeIssueSpan({ start, end }, store.project.fps, store.project.duration);
        };
        const noteOf = (v: unknown): string => {
          const s = typeof v === 'string' ? v.trim() : '';
          if (!s) throw new ControlFailure('invalid-argument', tr('agent.issue.badNote'));
          return s;
        };
        const colorOf = (v: unknown): string => {
          if (!isIssueColor(v)) throw new ControlFailure('invalid-argument', tr('agent.issue.badColor'), { color: String(v) });
          return v;
        };
        const need = (id: string) => {
          const it = (store.project.issues ?? []).find((x) => x.id === id);
          if (!it) {
            throw new ControlFailure('not-found', tr('agent.issue.notFound', { id }), {
              validIds: (store.project.issues ?? []).map((x) => x.id),
            });
          }
          return it;
        };

        switch (req.op) {
          case 'add': {
            const span = spanOf(req.start, req.end);
            store.addIssue({
              ...span,
              x: unit(req.x, 'x'),
              y: unit(req.y, 'y'),
              ...(req.w === undefined ? {} : { w: unit(req.w, 'w') }),
              ...(req.h === undefined ? {} : { h: unit(req.h, 'h') }),
              ...(req.color === undefined ? {} : { color: colorOf(req.color) }),
              note: noteOf(req.note),
            });
            break;
          }
          case 'update': {
            const it = need(String(req.issueId ?? ''));
            const patch: IssuePatch = {};
            if (req.x !== undefined) patch.x = unit(req.x, 'x');
            if (req.y !== undefined) patch.y = unit(req.y, 'y');
            if (req.w !== undefined) patch.w = unit(req.w, 'w');
            if (req.h !== undefined) patch.h = unit(req.h, 'h');
            if (req.start !== undefined || req.end !== undefined) {
              const span = normalizeIssueSpan(
                {
                  start: req.start === undefined ? it.start : timeArg(req.start, 'start'),
                  end: req.end === undefined ? it.end : timeArg(req.end, 'end'),
                },
                store.project.fps,
                store.project.duration,
              );
              patch.start = span.start;
              patch.end = span.end;
            }
            if (req.color !== undefined) patch.color = colorOf(req.color);
            if (req.note !== undefined) patch.note = noteOf(req.note);
            if (Object.keys(patch).length === 0) {
              throw new ControlFailure('invalid-argument', tr('agent.args.emptyPatch', { what: 'issue' }));
            }
            store.updateIssue(it.id, patch);
            break;
          }
          case 'remove':
            store.removeIssue(need(String(req.issueId ?? '')).id);
            break;
          case 'clear':
            store.clearIssues();
            break;
          default:
            throw new ControlFailure('invalid-argument', tr('agent.issue.badOp', { op: rawOp }), {
              validIds: ['add', 'update', 'remove', 'clear'],
            });
        }
        return {
          changed: JSON.stringify(store.project.issues ?? []) !== before,
          issues: issueViews(store.project),
        };
      });
    },

    async estimateBeatGrid() {
      return run(async () => {
        const store = beforeWrite();
        /*
         * 与时间轴的「一键估计」同一条判据：找**最早开始**的、且拿得到解码缓冲的
         * 音频片段。混流（mixdown）估不出拍 —— 鼓点会被别的轨糊掉。
         */
        let best: { id: string; start: number; srcIn: number; buffer: AudioBuffer } | null = null;
        for (const track of store.project.tracks) {
          if (track.kind !== 'audio') continue;
          for (const clip of track.clips) {
            if (clip.kind !== 'audio') continue;
            const buffer = ctx.getAudioBuffer(clip.assetId);
            if (!buffer) continue;
            if (!best || clip.start < best.start) {
              best = { id: clip.id, start: clip.start, srcIn: clip.srcIn, buffer };
            }
          }
        }
        if (!best) {
          throw new ControlFailure('unsupported', tr('agent.beat.noAudio'), {
            hint: 'audio clips are imported by the user; this needs one that is decoded',
          });
        }
        const estimate = await estimateTempo(best.buffer);
        if (!estimate || estimate.silent || !(estimate.confidence > 0)) {
          throw new ControlFailure('unsupported', tr('agent.beat.failed'));
        }
        const bpm = Math.max(20, Math.min(300, Math.round(estimate.bpm * 100) / 100));
        if (!Number.isFinite(bpm) || bpm <= 0) {
          throw new ControlFailure('unsupported', tr('agent.beat.failed'));
        }
        // offset 是「第 0 拍的秒数」：估计给的是相对音频起点的相位，片段可能被挪过 / 裁过。
        const offset = Math.round((estimate.offset + best.start - best.srcIn) * 10000) / 10000;
        store.setBeatGrid({ bpm, offset });
        return { bpm, offset, confidence: estimate.confidence, sourceClipId: best.id };
      });
    },

    /**
     * 音乐地图：**agent 唯一的「耳朵」**。
     *
     * 顺序不能换 —— 网格必须先定性，否则小节线的位置整个错开，后面所有边界都白算。
     * 但估不出拍**不该**让整件事失败：无鼓的 ambient 曲按 120 BPM 切小节仍然能给出
     * 有用的结构（听感上的段落与等距小节的对齐不完美，但比「没有坐标」好得多）。
     */
    async analyzeMusic(opt) {
      return run<AnalyzeMusicView>(async () => {
        const store = beforeWrite();
        const projectRef = store.project;
        const win = pickAnalysisClip(projectRef, opt?.clipId);
        if (!win) {
          throw new ControlFailure('not-found', tr('agent.music.noClip'), {
            hint: 'pass an audio clipId, or place the song on an audio track first',
          });
        }
        const buffer = ctx.getAudioBuffer(win.clip.assetId);
        if (!buffer) {
          throw new ControlFailure('unsupported', tr('agent.beat.noAudio'), {
            hint: 'the clip exists but its audio has not been decoded yet',
          });
        }

        /* ---- 1. 网格：只在「完全没被碰过」时估 ---- */
        const g0 = projectRef.beatGrid;
        const untouched =
          g0.bpm === 120 &&
          g0.offset === 0 &&
          g0.beatsPerBar === 4 &&
          projectRef.sections.length === 0 &&
          projectRef.beatMarks.length === 0;

        const warnings: string[] = [];
        let gridSource: 'existing' | 'estimated' | 'default' = 'existing';
        let confidence: number | null = null;

        if (untouched) {
          const est = await estimateTempo(buffer);
          if (store.project !== projectRef) {
            throw new ControlFailure('busy', tr('agent.ctx.projectChanged'));
          }
          if (est && !est.silent && est.confidence > 0) {
            const raw = clampNumber(Math.round(est.bpm * 100) / 100, 20, 300);
            const offset =
              Math.round((est.offset + win.clip.start - win.clip.srcIn) * 10000) / 10000;
            confidence = est.confidence;
            gridSource = 'estimated';
            /*
             * 估值落在 120 附近（1.5% 以内）时**锁住 120、只采纳相位**。
             *
             * 两个理由：一是「120.01 BPM」这种数字会让用户以为测得很准，实际是噪声；
             * 二是 1.5% 的 BPM 误差在 3 分钟内只有 2.7 秒的漂移，而相位错了是每一拍都错。
             * 换句话：这一档里 offset 才是有效信息，bpm 不是。
             */
            const bpm = Math.abs(raw - 120) <= 1.8 ? 120 : raw;
            if (bpm !== 120 || Math.abs(offset) > 0.02) {
              store.setBeatGrid({ bpm, offset });
              // 网格变了，旧地图的小节坐标全部作废。
              clearMusicMaps();
            }
          } else {
            gridSource = 'default';
            warnings.push('gridUncertain');
          }
        }

        /* ---- 2. 分析与渲染共享同一趟 FFT ---- */
        await analyzeAsset(win.clip.assetId, buffer);
        if (store.project !== projectRef) {
          throw new ControlFailure('busy', tr('agent.ctx.projectChanged'));
        }

        /* ---- 3. 地图 ---- */
        const map = musicMapFor(store.project, (id) => ctx.getAudioBuffer(id), {
          clipId: win.clip.id,
          ...(opt?.minSectionBars !== undefined ? { minSectionBars: opt.minSectionBars } : {}),
        });
        if (!map || map.bars.length === 0) {
          throw new ControlFailure('unsupported', tr('agent.music.failed'));
        }
        if (map.sections.length <= 1) warnings.push('noStructure');

        /* ---- 4. 写段落（只替换上次自动写入的那些） ---- */
        const manualCount = store.project.sections.filter((s) => s.source !== 'auto').length;
        let written = { added: 0, replaced: 0, removed: 0, kept: manualCount };
        if (opt?.markSections !== false && map.sections.length > 0) {
          written = store.replaceAutoSections(
            map.sections.map((s) => ({
              id: s.id,
              name: s.letter,
              start: s.start,
              color: MAP_COLORS.sections[s.cluster % MAP_COLORS.sections.length]!,
              source: 'auto' as const,
            })),
          );
        }

        const g = store.project.beatGrid;
        const bars = map.bars;
        return {
          source: {
            clipId: win.clip.id,
            assetId: win.clip.assetId,
            assetName: store.project.assets[win.clip.assetId]?.name ?? win.clip.label,
            start: round3(win.clip.start),
            srcIn: round3(win.clip.srcIn),
            duration: round3(win.clip.end - win.clip.start),
          },
          grid: {
            bpm: g.bpm,
            offset: g.offset,
            beatsPerBar: g.beatsPerBar,
            barSec: round3(map.barDur),
            source: gridSource,
            confidence,
          },
          song: {
            durationSec: round3(map.windowEnd - map.windowStart),
            bars: bars.length,
            startBar: bars[0]?.bar ?? 1,
            endBar: bars[bars.length - 1]?.bar ?? 0,
          },
          sections: map.sections.map((s) => ({
            index: s.index,
            id: s.id,
            letter: s.letter,
            start: round3(s.start),
            end: round3(s.end),
            startBar: s.startBar,
            bars: s.bars,
            energy: round2(s.energy),
            dEnergy: round2(s.dEnergy),
            rms: round3(s.rms),
            onsetDensity: round2(s.onsetDensity),
            band: {
              sub: round3(s.band.sub),
              bass: round3(s.band.bass),
              mid: round3(s.band.mid),
              high: round3(s.band.high),
              air: round3(s.band.air),
            },
            brightness: round3(s.brightness),
            noisiness: round3(s.noisiness),
            novelty: round3(s.novelty),
            role: s.roleHint,
            roleConfidence: round2(s.roleConfidence),
            cluster: s.cluster,
          })),
          drops: map.drops.map((d) => ({
            sectionIndex: d.sectionIndex,
            letter: d.letter,
            start: round3(d.start),
            startBar: d.startBar,
            energy: round2(d.energy),
            peakBar: d.peakBar,
          })),
          ...(opt?.includeBars
            ? {
                bars: bars.map((b) => ({
                  bar: b.bar,
                  t: round3(b.start),
                  energy: round2(b.energy),
                  rms: round3(b.rms),
                  onsets: Math.round(b.onsetDensity * b.duration),
                  novelty: round3(b.novelty),
                })),
              }
            : {}),
          written,
          warnings,
        };
      });
    },

    async mediaPoolOp(req) {
      return run(async () => {
        assertHomeOnly('media_op');
        const store = beforeWrite();
        if (!ctx.mediaPool) {
          throw new ControlFailure('unsupported', tr('agent.media.unsupported'));
        }
        if (!isRecord(req)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'mediaPoolOp' }));
        }
        const op = String(req.op ?? '');
        if (!MEDIA_POOL_OPS.includes(op as MediaPoolOp)) {
          throw new ControlFailure('invalid-argument', tr('agent.media.badOp', { op }), {
            validIds: MEDIA_POOL_OPS,
          });
        }
        const one = op === 'collect' || op === 'relink' || op === 'restore' || op === 'trash' || op === 'delete';
        const assetId = typeof req.assetId === 'string' ? req.assetId : '';
        if (one && !assetId) {
          throw new ControlFailure('invalid-argument', tr('agent.media.needAsset', { op }));
        }
        /*
         * 「操作媒体池需用户确认」：默认开着。关掉它等于把「移动 / 删除磁盘文件」
         * 交给模型自行决定，所以这里是**偏好**而不是工具参数 —— 模型不能自己批准
         * （`confirm` 只由会话层在用户点过之后传）。
         */
        if (req.confirm !== true && (ctx.getMediaPoolConfirm?.() ?? true)) {
          const name = (assetId && store.project.assets[assetId]?.name) || assetId;
          throw new ControlFailure('needs-approval', tr('agent.media.needsApproval', { op, name }), {
            kind: 'media',
            op,
            ...(assetId ? { assetId, assetName: name } : {}),
          });
        }
        const result = await ctx.mediaPool.run(op as MediaPoolOp, assetId || undefined);
        return { op, ...result };
      });
    },

    /**
     * 导入一份素材（v7）。**音频分析的入口就在这一步**：没有音频片段，
     * `analyze_music` / `estimate_beat_grid` 全部落在 `not-found` 上。
     *
     * 不碰用户的源文件：`path` 只读、`url` 只下载，落地的只有工程自己的一份。
     */
    async importMedia(req) {
      return run(async () => {
        assertHomeOnly('import_media');
        const store = beforeWrite();
        if (!ctx.importMedia) {
          throw new ControlFailure('unsupported', tr('agent.media.importUnsupported'));
        }
        if (!isRecord(req)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'importMedia' }));
        }
        const path = typeof req.path === 'string' ? req.path.trim() : '';
        const url = typeof req.url === 'string' ? req.url.trim() : '';
        const bytes = req.bytes instanceof Uint8Array ? req.bytes : null;
        if (!path && !url && !bytes) {
          throw new ControlFailure('invalid-argument', tr('agent.media.needSource'));
        }
        if (url && !/^https?:\/\//i.test(url)) {
          throw new ControlFailure('invalid-argument', tr('agent.media.badUrl', { url }));
        }
        const outcome = await ctx.importMedia({
          ...(path ? { path } : {}),
          ...(url ? { url } : {}),
          ...(bytes ? { bytes } : {}),
          ...(typeof req.name === 'string' && req.name.trim() ? { name: req.name.trim() } : {}),
          ...(typeof req.trackId === 'string' && req.trackId ? { trackId: req.trackId } : {}),
          ...(typeof req.start === 'number' && Number.isFinite(req.start) ? { start: req.start } : {}),
        });
        if (!outcome.ok) throw new ControlFailure(outcome.code, outcome.message);
        return outcome.view;
      });
    },

    async renameAsset(assetId, name) {
      return run(() => {
        const store = beforeWrite();
        if (!store.project.assets[assetId]) {
          throw new ControlFailure('not-found', tr('agent.args.unknownAsset', { id: assetId }), { assetId });
        }
        const next = String(name ?? '').trim();
        if (!next) {
          throw new ControlFailure('invalid-argument', tr('agent.args.emptyName'), { assetId });
        }
        /*
         * 走装配点注入的那条路（它同时更新素材仓里的展示名镜像）；没有注入时
         * 退到工程表那一份 —— 只改名字，不碰任何字节。
         */
        if (ctx.mediaPool?.rename) ctx.mediaPool.rename(assetId, next);
        else store.renameAsset(assetId, next);
        return { assetId, name: next };
      });
    },

    /**
     * 整体改写（方案 §3.6 的路径 B）：传一份完整 `Project`。
     *
     * 走 `loadFrom` 而**不是** `replaceProject`：前者是「在当前工程里换内容」，
     * **可撤销**；后者清空撤销栈、只用于「打开 / 新建」。agent 的批量重排必须
     * 能被用户 Ctrl+Z 掉。
     */
    async loadScene(project) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(project)) {
          throw new ControlFailure('invalid-argument', tr('agent.scene.notObject'));
        }
        let migrated: Project;
        try {
          migrated = migrateProject(project);
        } catch (e) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.scene.invalid', { detail: e instanceof Error ? e.message : String(e) }),
          );
        }
        store.loadFrom(migrated);
        let clips = 0;
        for (const tk of migrated.tracks) clips += tk.clips.length;
        return { tracks: migrated.tracks.length, clips };
      });
    },

    /* ---- 事务与撤销 ---- */

    async beginTx(owner = 'model') {
      return run(() => {
        // 事务是用户工程的那一笔；沙盒里模型按事务/撤销属于不该发生的事。
        if (owner !== 'session') assertHomeOnly('transaction');
        // 与 beforeWrite 同一套手势收尾，但目标恒为 home store：沙盒激活时
        // 路由层把两个钩子变 no-op（不打断用户），事务仍落在用户工程上。
        ctx.stopTextEditing?.();
        ctx.cancelPendingGesture();
        const home = needHomeStore();
        if (txOpen) throw new ControlFailure('conflict', tr('agent.tx.open'));
        home.beginTx();
        txOpen = true;
        txOwner = owner;
        return { open: true };
      });
    },

    async endTx(text, owner = 'model') {
      return run(() => {
        if (owner !== 'session') assertHomeOnly('transaction');
        const store = needHomeStore();
        if (!txOpen) throw new ControlFailure('conflict', tr('agent.tx.none'));
        if (txOwner === 'session' && owner !== 'session') {
          throw new ControlFailure('conflict', tr('agent.tx.owned'));
        }
        txOpen = false;
        txOwner = null;
        return { changed: store.endTx(text || label('transaction')) };
      });
    },

    async cancelTx(owner = 'model') {
      return run(() => {
        if (owner !== 'session') assertHomeOnly('transaction');
        const store = needHomeStore();
        if (!txOpen) return { open: false };
        if (txOwner === 'session' && owner !== 'session') {
          throw new ControlFailure('conflict', tr('agent.tx.owned'));
        }
        txOpen = false;
        txOwner = null;
        store.cancelTx();
        return { open: false };
      });
    },

    async undo() {
      return run(() => {
        assertHomeOnly('undo');
        ctx.cancelPendingGesture();
        return { changed: needHomeStore().undo() };
      });
    },

    async redo() {
      return run(() => {
        assertHomeOnly('redo');
        ctx.cancelPendingGesture();
        return { changed: needHomeStore().redo() };
      });
    },
  };

  /** 片段上「能打关键帧」的参数键。 */
  function curveKeysOf(clip: AnyClip): string[] {
    const SOURCE_KEYS = [
      'opacity',
      'transform.x',
      'transform.y',
      'transform.sx',
      'transform.sy',
      'transform.rot',
    ];
    if (clip.kind === 'audio') return ['gain'];
    if (clip.kind === 'effect') {
      const out: string[] = [];
      for (const inst of clip.chain) {
        for (const p of getEffect(inst.defId)?.params ?? []) {
          // 只有 range 参数能打关键帧（`runtime.evalParams` 只对 range 走曲线）。
          if (p.type === 'range') out.push(`${inst.instanceId}.${p.key}`);
        }
      }
      return out;
    }
    if (clip.source.type === 'algo') {
      const algoKeys = paramsOf(clip.source.generator)
        .filter((p) => p.type === 'range')
        .map((p) => p.key);
      return [...SOURCE_KEYS, ...algoKeys];
    }
    /*
     * three 片段：参数表住在代码里。只收 `range` 且非 `rebuild` 的键（那两类
     * 每帧变就是每帧重建场景），并跳过片段级键 —— 同名时让位给 `opacity` /
     * `transform.*`（与曲线编辑器同一份判据，见 `curve-meta.ts::CLIP_KEYS`）。
     */
    if (clip.source.type === 'three') {
      const code = threeCodeOf(clip.source);
      if (!code) return SOURCE_KEYS;
      const threeKeys = readThreeParams(code)
        .filter((d) => d.type === 'range' && !d.rebuild)
        .map((d) => d.key)
        .filter((k) => !SOURCE_KEYS.includes(k));
      return [...SOURCE_KEYS, ...threeKeys];
    }
    // 视频变速：`speed` 与 opacity / transform.* 同构，**允许负值**（倒放）。
    if (clip.source.type === 'video') return [...SOURCE_KEYS, 'speed'];
    return SOURCE_KEYS;
  }

  interface CurveCandidate {
    key: string;
    chainIndex: number;
    instanceId: string;
    defId: string;
  }

  /**
   * 把 agent 写的参数名解析成**规范键**。接受四种写法（工具描述里写明）：
   *
   *  - `opacity` / `transform.x` / 生成器参数键（source 片段）—— 原样
   *  - `<instanceId>.<key>`，instanceId 可以是**唯一前缀**（`fx-38a8` 能用）
   *  - `<defId>.<key>`，仅当链里该 defId 只出现一次（`blur.amount` 这种可读写法）
   *  - `<key>` 单独写，仅当全链只有一个实例有这个参数
   *
   * 有歧义时**报错并列出候选**（chainIndex + 完整 instanceId），而不是随便挑一个 ——
   * 挑错的表现是「我设的曲线跑到了另一个特效上」，从画面上极难看出来。
   */
  function resolveCurveKey(clip: AnyClip, param: string): string {
    const allowed = curveKeysOf(clip);
    const raw = String(param ?? '').trim();
    if (allowed.includes(raw)) return raw;

    const dot = raw.lastIndexOf('.');
    const key = dot > 0 ? raw.slice(dot + 1) : raw;
    const prefix = dot > 0 ? raw.slice(0, dot) : '';

    const candidates: CurveCandidate[] = [];
    if (clip.kind === 'effect') {
      for (const [chainIndex, inst] of clip.chain.entries()) {
        for (const p of getEffect(inst.defId)?.params ?? []) {
          if (p.type !== 'range') continue;
          candidates.push({
            key: `${inst.instanceId}.${p.key}`,
            chainIndex,
            instanceId: inst.instanceId,
            defId: inst.defId,
          });
        }
      }
    }
    const byKey = candidates.filter((c) => c.key === `${c.instanceId}.${key}`);

    const ambiguous = (list: CurveCandidate[]): never => {
      throw new ControlFailure('invalid-argument', tr('agent.curve.ambiguous', { param: raw, n: list.length }), {
        param: raw,
        candidates: list.map((c) => ({
          chainIndex: c.chainIndex,
          instanceId: c.instanceId,
          defId: c.defId,
          param: c.key,
        })),
      });
    };

    if (prefix) {
      const byInstance = byKey.filter((c) => c.instanceId.startsWith(prefix));
      if (byInstance.length === 1) return byInstance[0]!.key;
      if (byInstance.length > 1) return ambiguous(byInstance);

      const byDef = byKey.filter((c) => {
        const local = c.defId.split('/').pop() ?? c.defId;
        return c.defId === prefix || local === prefix;
      });
      if (byDef.length === 1) return byDef[0]!.key;
      if (byDef.length > 1) return ambiguous(byDef);
    } else if (byKey.length === 1) {
      return byKey[0]!.key;
    } else if (byKey.length > 1) {
      return ambiguous(byKey);
    }

    throw new ControlFailure('invalid-argument', tr('agent.curve.notCurvable', { id: clip.id, param: raw }), {
      allowed,
    });
  }

  /** 缺 `interp` 的 key 按 smooth 落库（工具描述里的默认值就是它）。 */
  function withDefaultInterp(curve: Curve): Curve {
    if (!isRecord(curve) || !Array.isArray(curve.keys)) return curve;
    return {
      ...curve,
      keys: curve.keys.map((k) => ({ ...k, interp: (k as { interp?: string }).interp ?? 'smooth' })) as Curve['keys'],
    };
  }

  /** 曲线形状校验。**形状不对会一路穿透到渲染期**，在那里表现为「参数不动」。 */
  function validateCurve(param: string, curve: Curve): void {
    if (!isRecord(curve) || !Array.isArray(curve.keys)) {
      throw new ControlFailure('invalid-argument', tr('agent.curve.shape', { param }));
    }
    if (curve.mode && !['keyframe', 'impulse', 'follower'].includes(curve.mode)) {
      throw new ControlFailure('invalid-argument', tr('agent.curve.mode', { mode: String(curve.mode) }));
    }
    let prev = -Infinity;
    for (const [i, k] of curve.keys.entries()) {
      if (!isRecord(k) || !Number.isFinite(Number(k.t)) || !Number.isFinite(Number(k.v))) {
        throw new ControlFailure('invalid-argument', tr('agent.curve.key', { param, index: i }));
      }
      // `interp` 缺省 = smooth（`withDefaultInterp` 已经补过；这里再放一次是为了
      // 让「手写 JSON 里漏了 interp」不成为一个必须靠报错才能学会的知识点）。
      if (k.interp !== undefined && !['linear', 'step', 'smooth', 'bezier'].includes(String(k.interp))) {
        throw new ControlFailure('invalid-argument', tr('agent.curve.interp', { param, index: i }));
      }
      /*
       * 手柄是渲染侧直接参与求值的数：形状不对会在 `segmentHandles` 里变成
       * NaN，然后整条曲线在**画面上静默消失**（参数恒定 / 不透明度 0）。
       * 这里只校验「有限数 + 维度」，方向与越界交给求值时的 clamp。
       */
      if (k.handles !== undefined && !isNumberArray(k.handles, 4)) {
        throw new ControlFailure('invalid-argument', tr('agent.curve.handles', { param, index: i }));
      }
      if (k.hOut !== undefined && !isNumberArray(k.hOut, 2)) {
        throw new ControlFailure('invalid-argument', tr('agent.curve.handle', { param, index: i }));
      }
      if (k.hIn !== undefined && !isNumberArray(k.hIn, 2)) {
        throw new ControlFailure('invalid-argument', tr('agent.curve.handle', { param, index: i }));
      }
      if (Number(k.t) < prev) throw new ControlFailure('invalid-argument', tr('agent.curve.order'));
      prev = Number(k.t);
    }
  }

  function transitionHostOf(
    store: ProjectStore,
    clipId: string,
  ): { track: Extract<Track, { kind: 'visual' }>; index: number } | null {
    for (const track of store.project.tracks) {
      if (track.kind !== 'visual') continue;
      const index = track.clips.findIndex((c) => c.id === clipId);
      if (index < 0) continue;
      if (track.clips[index]!.kind !== 'source') return null;
      return { track, index };
    }
    return null;
  }

  /* ------------------------------------------------------------ 看 */

  /**
   * 取帧的串行队列。
   *
   * 渲染尺寸是**全局状态机**：`setExportSize` → `prepareFrame`（有 await）→
   * `clearExportSize` → `syncSize`。主代理自己是串行的，所以这条链过去零成本；
   * 但子代理并行取帧时会交错 —— 结果是**尺寸错误的图**，或者预览停在导出
   * 分辨率上，两种都不报错。
   */
  let viewChain: Promise<unknown> = Promise.resolve();
  function serialView<T>(fn: () => Promise<T>): Promise<T> {
    const next = viewChain.then(fn, fn);
    viewChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function drawAndRead(
    renderer: Renderer,
    project: Project,
    tRaw: number,
    size: Size,
  ): Promise<{ t: number; w: number; h: number; rgba: Uint8Array }> {
    return serialView(() => drawAndReadLocked(renderer, project, tRaw, size));
  }

  /**
   * 「临时钉尺寸 → 用完还原」的唯一入口。
   *
   * 为什么必须还原：`setExportSize` 之后 `syncSize` 会直接 return（它要尊重导出
   * 尺寸），于是预览会**停在导出分辨率**上，而这一步不报错（`main.ts:234-235`
   * 已经踩过）。`runExport` 自己只 `clearExportSize`，`syncSize` 得由调用方补
   * —— 这里把那两件事收在一处，调用方无从漏掉。
   */
  async function withPinnedSize<T>(
    renderer: Renderer,
    project: Project,
    size: Size,
    fn: () => T | Promise<T>,
  ): Promise<T> {
    renderer.setExportSize(size.w, size.h);
    try {
      return await fn();
    } finally {
      renderer.clearExportSize();
      renderer.syncSize(project.resolution);
    }
  }

  function clampRegion(r: Region): { x: number; y: number; w: number; h: number } {
    const x = Math.max(0, Math.min(1, Number(r.x) || 0));
    const y = Math.max(0, Math.min(1, Number(r.y) || 0));
    const w = Math.max(0.01, Math.min(1 - x, Number(r.w) || 1));
    const h = Math.max(0.01, Math.min(1 - y, Number(r.h) || 1));
    return { x, y, w, h };
  }

  /**
   * 局部放大：先按比例裁，再**最近邻整数倍放大**到至少 `REGION_ZOOM_MIN` 宽。
   *
   * 为什么放大而不是只裁：模型的视觉编码器在 200×120 的图上看不出 ASCII / 半调
   * 的细节，而「为看细节把整帧提到 1920」既慢又白付 90% 的 token。裁 + 放大
   * 把像素预算花在真正要判断的那一块上。
   *
   * 下限 544 不是随手取的：短边低于它，上游会把图**放大**再编码（见
   * `shot-size.ts` 的说明），所以再小就没有意义了。
   */
  const REGION_ZOOM_MIN = 544;

  function cropAndZoom(
    frame: { w: number; h: number; rgba: Uint8Array },
    region: Region,
  ): { w: number; h: number; rgba: Uint8Array } {
    const r = clampRegion(region);
    const x0 = Math.min(frame.w - 1, Math.max(0, Math.round(r.x * frame.w)));
    const y0 = Math.min(frame.h - 1, Math.max(0, Math.round(r.y * frame.h)));
    const cw = Math.max(1, Math.min(frame.w - x0, Math.round(r.w * frame.w)));
    const ch = Math.max(1, Math.min(frame.h - y0, Math.round(r.h * frame.h)));
    const cropped = new Uint8Array(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      const src = ((y0 + y) * frame.w + x0) * 4;
      cropped.set(frame.rgba.subarray(src, src + cw * 4), y * cw * 4);
    }
    const factor = Math.max(1, Math.min(8, Math.ceil(REGION_ZOOM_MIN / Math.max(1, cw))));
    if (factor === 1) return { w: cw, h: ch, rgba: cropped };
    const ow = cw * factor;
    const oh = ch * factor;
    const out = new Uint8Array(ow * oh * 4);
    for (let y = 0; y < oh; y++) {
      const sy = Math.floor(y / factor);
      for (let x = 0; x < ow; x++) {
        const sx = Math.floor(x / factor);
        const s = (sy * cw + sx) * 4;
        const d = (y * ow + x) * 4;
        out[d] = cropped[s]!;
        out[d + 1] = cropped[s + 1]!;
        out[d + 2] = cropped[s + 2]!;
        out[d + 3] = cropped[s + 3]!;
      }
    }
    return { w: ow, h: oh, rgba: out };
  }

  /** RGBA → PNG（走一张 2D canvas；`preserveDrawingBuffer` 那条路代价更高，见 snapshotPng）。 */
  async function encodePng(frame: { w: number; h: number; rgba: Uint8Array }): Promise<Uint8Array> {
    const canvas = document.createElement('canvas');
    canvas.width = frame.w;
    canvas.height = frame.h;
    const c2d = canvas.getContext('2d');
    if (!c2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
    c2d.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.w, frame.h), 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new ControlFailure('internal', tr('agent.view.pngFailed'));
    return new Uint8Array(await blob.arrayBuffer());
  }

  /** GL 的原点在**左下**，`ImageData` 的第 0 行在**顶部** —— 翻一次，否则图是倒的。 */
  function flipRows(data: Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(data.length);
    const stride = w * 4;
    for (let y = 0; y < h; y++) {
      const src = (h - 1 - y) * stride;
      out.set(data.subarray(src, src + stride), y * stride);
    }
    return out;
  }

  /**
   * 单帧求值（**回落到可见画布**那条路）：跳帧对齐 → 等文字层就绪 → 渲染 → 读回。
   *
   * 三件不能省的事：
   *  - `onSeek()`：反馈类（echo）/ sim 类特效的历史是**跨帧状态**，不清历史就等于
   *    在「泵历史」，拿到的图带着上一次查询的残留（方案 §5.3）。
   *  - `prepareFrame`：排版层的位图是**异步光栅化**的。不 await 的话，agent 加完
   *    文字片段后第一次取图会拿到一张没有字的图（导出循环里也是这么做的）。
   *  - 吸附 t：`round(t·fps)/fps`，否则反馈帧与导出帧不是同一帧。
   *
   * **调用方必须已经在 `withPinnedSize` 窗口里，并且已经持有 `serialView` 那把锁。**
   * 只有拿不到离屏面时才走这里（见 `drawAndReadLocked`）——这条路的代价是
   * **可见画布会被改成截图尺寸**，预览在取帧期间是一张放大的小图。
   */
  async function renderAndReadPinned(
    renderer: Renderer,
    project: Project,
    tRaw: number,
    warmupTimes: readonly number[] = [],
  ): Promise<{ t: number; w: number; h: number; rgba: Uint8Array }> {
    const t = timeOf(frameOf(tRaw, project.fps), project.fps);
    renderer.onSeek();
    for (const wt of warmupTimes) {
      renderer.renderFrame(project, timeOf(frameOf(wt, project.fps), project.fps));
    }
    await renderer.prepareFrame(project, t);
    renderer.renderFrame(project, t);
    const { data, w, h } = renderer.readPixels();
    const frame = { w, h, rgba: flipRows(data, w, h) };
    lastFrame = frame;
    return { t, ...frame };
  }

  /**
   * 单帧求值（**离屏**那条路）：一张按请求尺寸建的目标，可见画布一个像素不动。
   *
   * 与 `renderAndReadPinned` 的差别只有两条，都是刻意的：
   *  - `alignState()` 而不是 `onSeek()`：sim 要对齐，但用户正在看的拖尾不该被清；
   *  - 首帧补渲一次：`prepareFrame` 只等**已入队**的 program，某个 program 第一次
   *    出现时这一帧会缺那一层（`renderFrameBlocking` 就是为此存在）。
   */
  async function renderAndReadOffscreen(
    renderer: Renderer,
    project: Project,
    tRaw: number,
    size: Size,
    capture: CaptureSurface,
    warmupTimes: readonly number[] = [],
  ): Promise<{ t: number; w: number; h: number; rgba: Uint8Array }> {
    const t = timeOf(frameOf(tRaw, project.fps), project.fps);
    renderer.alignState();
    await renderer.prepareFrame(project, t);
    let frame: { w: number; h: number; rgba: Uint8Array } | null = null;
    let first = true;
    for (const wt of warmupTimes) {
      const tw = timeOf(frameOf(wt, project.fps), project.fps);
      frame = capture.renderAndRead(project, tw, size, { seek: first });
      first = false;
      if (capture.pendingCompiles() > 0) frame = capture.renderAndRead(project, tw, size);
    }
    frame = capture.renderAndRead(project, t, size, first ? { seek: true } : undefined);
    if (capture.pendingCompiles() > 0) {
      frame = capture.renderAndRead(project, t, size);
    }
    lastFrame = frame;
    return { t, ...frame };
  }

  /**
   * 单帧取图的**唯一对外入口**：先排队，再渲 + 读回。
   *
   * 有离屏面就走离屏（可见画布不动）；没有才回落到「钉尺寸 → 渲染 → 还原」。
   * 回落那条路必须**读在钉尺寸的内层**：`syncSize` 会改 canvas 尺寸，而改尺寸会
   * **清空帧缓冲** —— 先还原尺寸再 `readPixels` 拿到的是一张黑图（而且不报错）。
   */
  function drawAndReadLocked(
    renderer: Renderer,
    project: Project,
    tRaw: number,
    size: Size,
  ): Promise<{ t: number; w: number; h: number; rgba: Uint8Array }> {
    const capture = ctx.getCapture?.() ?? null;
    if (capture) return renderAndReadOffscreen(renderer, project, tRaw, size, capture);
    return withPinnedSize(renderer, project, size, () => renderAndReadPinned(renderer, project, tRaw));
  }

  function signatureSize(resolution: Size): Size {
    // 指纹默认小尺寸：性能类测量只能从小尺寸做，而且 agent 往返更快。
    const w = Math.min(320, Math.max(2, resolution.w));
    return normalizeSize({ w, h: (w * resolution.h) / Math.max(1, resolution.w) });
  }

  /**
   * 隔离渲染：给渲染器一份「只留指定层」的 project。
   *
   * **工程本身不动**（不 commit、不 bump version）：这是一次观察，不是编辑。
   * 浅拷贝轨道 / 片段，只把被隐藏的 `enabled` 与目标文档的 `visible` 换成新值
   * —— 其余引用原样共享（渲染只读）。
   */
  function asIdList(v: string | string[] | undefined): string[] {
    if (!v) return [];
    return (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x.length > 0);
  }

  function isolatedProject(project: Project, only: RenderOnly | undefined): Project {
    const trackIds = asIdList(only?.trackId);
    const elementIds = asIdList(only?.elementId);
    const clipIds = asIdList(only?.clipId);
    if (trackIds.length === 0 && elementIds.length === 0 && clipIds.length === 0) return project;
    let tracks: Project['tracks'] = project.tracks;

    if (clipIds.length > 0) {
      const keep = new Set<string>();
      for (const id of clipIds) {
        let found = false;
        for (const t of tracks) {
          if (t.kind !== 'visual') continue;
          if (t.clips.some((c) => c.id === id && c.kind === 'source')) {
            found = true;
            break;
          }
        }
        if (!found) throw new ControlFailure('not-found', tr('agent.clip.notFound', { id }), { clipId: id });
        keep.add(id);
      }
      tracks = tracks.map((t) => {
        if (t.kind !== 'visual') return t;
        let anyVisible = false;
        const clips = t.clips.map((c) => {
          if (c.kind === 'source') {
            if (keep.has(c.id)) {
              anyVisible = true;
              return c;
            }
            return { ...c, hidden: true };
          }
          if (c.boundClipId && keep.has(c.boundClipId)) {
            anyVisible = true;
            return c;
          }
          return { ...c, hidden: true };
        });
        return { ...t, clips, enabled: t.enabled && anyVisible };
      }) as Project['tracks'];
    }

    if (trackIds.length > 0) {
      const keep = new Set<string>();
      for (const id of trackIds) {
        const target = tracks.find((t) => t.id === id);
        if (!target) {
          throw new ControlFailure('not-found', tr('agent.track.notFound', { id }), { trackId: id });
        }
        if (target.kind !== 'visual') {
          throw new ControlFailure('invalid-argument', tr('agent.track.cannotHost', { id, kind: 'visual' }), {
            trackId: id,
          });
        }
        keep.add(id);
      }
      tracks = tracks.map((t) => (t.kind === 'visual' && !keep.has(t.id) ? { ...t, enabled: false } : t));
    }

    if (elementIds.length > 0) {
      const keep = new Set(elementIds);
      const found = new Set<string>();
      tracks = tracks.map((t) => ({
        ...t,
        clips: t.clips.map((c) => {
          if (c.kind !== 'source' || c.source.type !== 'text') return c;
          const hits = c.source.doc.elements.filter((e) => keep.has(e.id));
          if (hits.length === 0) return c;
          for (const e of hits) found.add(e.id);
          return {
            ...c,
            source: {
              ...c.source,
              doc: {
                ...c.source.doc,
                elements: c.source.doc.elements.map((e) => ({ ...e, visible: keep.has(e.id) })),
              },
            },
          };
        }),
      })) as Project['tracks'];
      for (const id of elementIds) {
        if (!found.has(id)) {
          throw new ControlFailure('not-found', tr('agent.typo.elementNotFound', { id }), { elementId: id });
        }
      }
    }
    return { ...project, tracks };
  }

  /**
   * 这一帧**真正参与合成**的图层。
   *
   * `render_frame` / `frame_signature` 的返回里要回显它：只有画面时，agent 分不清
   * 「隔离把特效轨也隐藏了」与「我改的参数没用」—— 这两种情况的截图一模一样。
   * 直接读 `buildStack` 的产物，保证与渲染器看到的是同一份 op。
   */
  function participatingLayers(
    project: Project,
    t: number,
  ): { trackId: string; name: string; clips: { id: string; kind: string }[] }[] {
    const ops = buildStack(project, t);
    const active = new Set<string>();
    walkOps(ops, (op) => {
      if (op.type === 'source') active.add(op.source.clip.id);
      else if (op.type === 'transition') {
        for (const side of transitionSources(op)) active.add(side.clip.id);
      } else active.add(op.clip.id);
    });
    const out: { trackId: string; name: string; clips: { id: string; kind: string }[] }[] = [];
    for (const track of project.tracks) {
      if (track.kind !== 'visual' || !track.enabled) continue;
      const clips = track.clips
        .filter((c) => active.has(c.id))
        .map((c) => ({ id: c.id, kind: c.kind === 'effect' ? (c.boundClipId ? 'effect(bound)' : 'effect') : 'source' }));
      if (clips.length > 0) out.push({ trackId: track.id, name: track.name, clips });
    }
    return out;
  }

  /* --------------------------------------------------------- 感知拼图 */

  interface SheetCandidate {
    id: string;
    name: string;
    desc: string;
    thumb: string | null;
  }

  interface SheetJob {
    project: Project;
    t: number;
    label: string;
    progress?: number;
    /** 有跨帧历史的特效需要先推演若干帧再取目标帧。 */
    warmup?: boolean;
  }

  function sheetCandidateList(
    kind: VariantSheetRequest['kind'],
    group: string | undefined,
    ids: string[] | undefined,
  ): { list: SheetCandidate[]; groups: string[] } {
    if (kind !== 'effect' && kind !== 'transition' && kind !== 'generator') {
      throw new ControlFailure('invalid-argument', tr('agent.sheet.badKind', { kind: String(kind) }));
    }
    let all: SheetCandidate[] = [];
    let groupOf: (id: string) => string = () => 'other';
    if (kind === 'effect') {
      all = listEffects()
        .filter((e) => !isEffectArchived(e.id))
        .map((e) => ({
          id: e.id,
          name: resolveLabel(e.nameKey, tr),
          desc: EFFECT_CATALOG[e.id]
            ? tr(EFFECT_CATALOG[e.id]!.agentDescKey)
            : getEffect(e.id)?.meta?.desc
              ? resolveLabel(getEffect(e.id)!.meta!.desc!, tr)
              : '',
          thumb: effectThumbUrl(e.id),
        }));
      groupOf = (id) => getEffect(id)?.meta?.intent ?? effectIntentOf(id);
    } else if (kind === 'transition') {
      all = listTransitions().map((t) => {
        const info = TRANSITION_CATALOG[t.id];
        return {
          id: t.id,
          name: info ? tr(info.nameKey) : t.id,
          desc: info ? tr(info.descKey) : '',
          thumb: transitionThumbUrl(t.id),
        };
      });
      groupOf = (id) => transitionIntentOf(id);
    } else {
      all = listGenerators()
        .filter((g) => !g.archived)
        .map((g) => ({
          id: g.id,
          name: resolveLabel(g.nameKey, tr),
          desc: ALGO_CATALOG[g.id]?.descKey
            ? tr(ALGO_CATALOG[g.id]!.descKey)
            : g.desc
              ? resolveLabel(g.desc, tr)
              : '',
          thumb: algoThumbUrl(g.id),
        }));
      groupOf = (id) => algoGroupOf(id);
    }
    const groups = [...new Set(all.map((c) => groupOf(c.id)))];
    if (ids && ids.length > 0) {
      const byId = new Map(all.map((c) => [c.id, c]));
      const picked: SheetCandidate[] = [];
      for (const id of ids) {
        const hit = byId.get(String(id));
        if (!hit) {
          throw new ControlFailure('invalid-argument', tr('agent.sheet.unknownId', { id: String(id) }), {
            id: String(id),
            validIds: all.map((c) => c.id),
          });
        }
        if (!picked.includes(hit)) picked.push(hit);
      }
      return { list: picked, groups };
    }
    if (!group) throw new ControlFailure('invalid-argument', tr('agent.sheet.needGroup'), { groups });
    if (!groups.includes(group)) {
      throw new ControlFailure('invalid-argument', tr('agent.sheet.badGroup', { group }), { group, groups });
    }
    const list = all.filter((c) => groupOf(c.id) === group);
    if (list.length === 0) throw new ControlFailure('not-found', tr('agent.sheet.empty'), { group });
    return { list, groups };
  }

  function sheetPage(total: number, pageRaw: number | undefined, pageSize: number): {
    page: number;
    pageCount: number;
    from: number;
    to: number;
  } {
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = pageRaw === undefined ? 1 : Math.trunc(Number(pageRaw));
    if (!Number.isFinite(page) || page < 1 || page > pageCount) {
      throw new ControlFailure('invalid-argument', tr('agent.sheet.badPage', { page: String(pageRaw), pageCount }), {
        page: pageRaw,
        pageCount,
        total,
      });
    }
    const from = (page - 1) * pageSize;
    return { page, pageCount, from, to: Math.min(total, from + pageSize) };
  }

  function sheetLabelText(c2d: CanvasRenderingContext2D, text: string, maxW: number): string {
    if (maxW <= 8) return '';
    if (c2d.measureText(text).width <= maxW) return text;
    let s = text;
    while (s.length > 1 && c2d.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
    return `${s}…`;
  }

  function locateVisualClip(project: Project, clipId: string): {
    trackIndex: number;
    clipIndex: number;
    track: VisualTrack;
    clip: SourceClip | EffectClip;
  } | null {
    for (let ti = 0; ti < project.tracks.length; ti += 1) {
      const track = project.tracks[ti]!;
      if (track.kind !== 'visual') continue;
      for (let ci = 0; ci < track.clips.length; ci += 1) {
        const clip = track.clips[ci]!;
        if (clip.id === clipId) return { trackIndex: ti, clipIndex: ci, track, clip };
      }
    }
    return null;
  }

  function sheetTargetOnly(target: SheetTarget): RenderOnly | undefined {
    if (target.scope === 'clip') {
      if (!target.clipId) throw new ControlFailure('invalid-argument', tr('agent.sheet.badTarget'));
      return { clipId: target.clipId };
    }
    if (target.scope === 'track') {
      if (!target.trackId) throw new ControlFailure('invalid-argument', tr('agent.sheet.badTarget'));
      return { trackId: target.trackId };
    }
    if (target.scope === 'cut') {
      if (!target.clipId) throw new ControlFailure('invalid-argument', tr('agent.sheet.transitionTarget'));
      return undefined;
    }
    if (target.scope !== 'frame') {
      throw new ControlFailure('invalid-argument', tr('agent.sheet.badTarget'));
    }
    return undefined;
  }

  function sheetTime(project: Project, raw: number | undefined): number {
    const r = raw ?? ctx.getPlayT();
    const max = Math.max(0, project.duration - 1 / project.fps);
    return Math.max(0, Math.min(max, timeOf(frameOf(Number(r), project.fps), project.fps)));
  }

  function effectVariantProject(
    isolated: Project,
    target: SheetTarget,
    defId: string,
  ): Project {
    const end = Math.max(isolated.duration, 1 / isolated.fps);
    const clip = makeEffectClip({
      start: 0,
      end,
      chain: [{ defId, values: defaultEffectValues(defId) }],
      ...(target.scope === 'clip'
        ? { boundClipId: target.clipId! }
        : target.scope === 'track'
          ? { affectDepth: 1 }
          : {}),
    });
    const track: VisualTrack = {
      id: newId(),
      name: '__sheet_variant',
      kind: 'visual',
      enabled: true,
      clips: [clip],
    };
    return { ...isolated, tracks: [track, ...isolated.tracks] };
  }

  function transitionVariantJobs(
    base: Project,
    target: SheetTarget,
    candidate: SheetCandidate,
  ): SheetJob[] {
    if (target.scope !== 'cut') {
      throw new ControlFailure('invalid-argument', tr('agent.sheet.transitionTarget'));
    }
    if (!target.clipId) throw new ControlFailure('invalid-argument', tr('agent.sheet.transitionTarget'));
    if (!getTransition(candidate.id)) {
      throw new ControlFailure('not-found', tr('agent.sheet.unknownId', { id: candidate.id }), { id: candidate.id });
    }
    const loc = locateVisualClip(base, target.clipId);
    if (!loc || loc.clip.kind !== 'source') {
      throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: target.clipId }), { clipId: target.clipId });
    }
    const side: TransitionSide = target.side === 'in' ? 'in' : 'out';
    const ref = {
      defId: candidate.id,
      duration: 0.5,
      values: defaultTransitionValues(candidate.id),
    };
    const nextClips = loc.track.clips.map((c) =>
      c.id === loc.clip.id ? { ...c, ...(side === 'out' ? { transitionOut: ref } : { transitionIn: ref }) } : c,
    ) as VisualTrack['clips'];
    const nextTrack: VisualTrack = { ...loc.track, clips: nextClips };
    const resolved = resolveTransition(nextTrack, loc.clipIndex, side);
    if (!resolved || !resolved.from || !resolved.to) {
      throw new ControlFailure('invalid-argument', tr('agent.sheet.cutNotHost', { id: candidate.id }), {
        id: candidate.id,
        clipId: target.clipId,
        side,
      });
    }
    const tracks = base.tracks.map((t, i) => (i === loc.trackIndex ? nextTrack : t));
    const project = { ...base, tracks };
    const max = Math.max(0, base.duration - 1 / base.fps);
    const warmup = projectNeedsWarmup(project);
    return [0.25, 0.5, 0.75].map((p) => ({
      project,
      t: Math.max(0, Math.min(max, resolved.cut + (p - 0.5) * resolved.duration)),
      label: `${candidate.name} ${Math.round(p * 100)}%`,
      progress: p,
      ...(warmup ? { warmup: true } : {}),
    }));
  }

  async function loadSheetImage(url: string): Promise<HTMLImageElement | null> {
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      if (typeof img.decode === 'function') await img.decode();
      else {
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('image'));
        });
      }
      return img.naturalWidth > 0 ? img : null;
    } catch {
      return null;
    }
  }

  async function staticSheet(
    candidates: readonly SheetCandidate[],
    colsRaw?: number,
  ): Promise<{
    png: Uint8Array;
    w: number;
    h: number;
    cols: number;
    rows: number;
    missing: boolean[];
  }> {
    const n = candidates.length;
    const wantCols = Number(colsRaw);
    const layout = sheetLayout(n, 16 / 9, {
      cols: Number.isFinite(wantCols) && wantCols > 0 ? wantCols : undefined,
    });
    const images = await Promise.all(candidates.map((c) => (c.thumb ? loadSheetImage(c.thumb) : Promise.resolve(null))));
    const canvas = document.createElement('canvas');
    canvas.width = layout.sheetW;
    canvas.height = layout.sheetH;
    const c2d = canvas.getContext('2d');
    if (!c2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
    c2d.fillStyle = '#000000';
    c2d.fillRect(0, 0, canvas.width, canvas.height);
    c2d.textBaseline = 'bottom';
    const missing: boolean[] = [];
    for (let i = 0; i < n; i += 1) {
      const x = (i % layout.cols) * (layout.cellW + SHEET_GAP);
      const y = Math.floor(i / layout.cols) * (layout.cellH + SHEET_GAP);
      const img = images[i];
      missing.push(!img);
      if (img) {
        c2d.imageSmoothingEnabled = true;
        c2d.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, x, y, layout.cellW, layout.cellH);
      } else {
        c2d.fillStyle = '#181818';
        c2d.fillRect(x, y, layout.cellW, layout.cellH);
        c2d.fillStyle = '#9a9a9a';
        c2d.font = `${Math.max(10, Math.round(layout.cellW / 18))}px sans-serif`;
        c2d.textBaseline = 'middle';
        c2d.fillText('no preview', x + 8, y + layout.cellH / 2 - 6);
        c2d.textBaseline = 'bottom';
      }
      c2d.fillStyle = 'rgba(0,0,0,0.72)';
      c2d.fillRect(x, y + layout.cellH - 16, layout.cellW, 16);
      c2d.fillStyle = '#ffffff';
      c2d.font = '11px monospace';
      const label = sheetLabelText(c2d, `#${i + 1} ${candidates[i]!.name}`, layout.cellW - 8);
      c2d.fillText(label, x + 4, y + layout.cellH - 3);
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new ControlFailure('internal', tr('agent.view.pngFailed'));
    return {
      png: new Uint8Array(await blob.arrayBuffer()),
      w: layout.sheetW,
      h: layout.sheetH,
      cols: layout.cols,
      rows: layout.rows,
      missing,
    };
  }

  /** 必须由调用方持有 serialView 锁；整批只钉一次尺寸、不在锁内二次进队。 */
  async function liveSheet(
    renderer: Renderer,
    jobs: readonly SheetJob[],
    opt: { cols?: number; signal?: AbortSignal },
  ): Promise<{ png: Uint8Array; w: number; h: number; cols: number; rows: number }> {
    if (jobs.length === 0) throw new ControlFailure('not-found', tr('agent.sheet.noLayers'));
    const signal = opt.signal;
    if (signal?.aborted) throw new ControlFailure('cancelled', tr('agent.view.cancelled'));
    const res = jobs[0]!.project.resolution;
    const aspect = res.w / Math.max(1, res.h);
    const wantCols = Number(opt.cols);
    const layout = sheetLayout(jobs.length, aspect, {
      gap: SHEET_GAP,
      ...(Number.isFinite(wantCols) && wantCols > 0 ? { cols: wantCols } : {}),
    });
    const cell = { w: layout.cellW, h: layout.cellH };
    const canvas = document.createElement('canvas');
    canvas.width = layout.sheetW;
    canvas.height = layout.sheetH;
    const c2d = canvas.getContext('2d');
    if (!c2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
    c2d.fillStyle = '#000000';
    c2d.fillRect(0, 0, canvas.width, canvas.height);
    c2d.textBaseline = 'bottom';
    const capture = ctx.getCapture?.() ?? null;
    const loop = async (): Promise<void> => {
      for (let i = 0; i < jobs.length; i += 1) {
        if (signal?.aborted) throw new ControlFailure('cancelled', tr('agent.view.cancelled'));
        const job = jobs[i]!;
        const warm = job.warmup
          ? warmupTimesFor(job.t, job.project.fps, sheetWarmupFrames(job.project.fps))
          : [];
        const frame = capture
          ? await renderAndReadOffscreen(renderer, job.project, job.t, cell, capture, warm)
          : await renderAndReadPinned(renderer, job.project, job.t, warm);
        const patch = document.createElement('canvas');
        patch.width = frame.w;
        patch.height = frame.h;
        const p2d = patch.getContext('2d');
        if (!p2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
        p2d.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.w, frame.h), 0, 0);
        const x = (i % layout.cols) * (cell.w + SHEET_GAP);
        const y = Math.floor(i / layout.cols) * (cell.h + SHEET_GAP);
        c2d.imageSmoothingEnabled = false;
        c2d.drawImage(patch, 0, 0, frame.w, frame.h, x, y, cell.w, cell.h);
        c2d.fillStyle = 'rgba(0,0,0,0.72)';
        c2d.fillRect(x, y + cell.h - 16, cell.w, 16);
        c2d.fillStyle = '#ffffff';
        c2d.font = '11px monospace';
        c2d.fillText(sheetLabelText(c2d, `#${i + 1} ${job.label}`, cell.w - 8), x + 4, y + cell.h - 3);
        if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
      }
    };
    if (capture) await loop();
    else await withPinnedSize(renderer, jobs[0]!.project, cell, loop);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new ControlFailure('internal', tr('agent.view.pngFailed'));
    return {
      png: new Uint8Array(await blob.arrayBuffer()),
      w: layout.sheetW,
      h: layout.sheetH,
      cols: layout.cols,
      rows: layout.rows,
    };
  }

  function effectNeedsWarmup(defId: string): boolean {
    const shader = getEffect(defId)?.shader;
    return shader ? shaderNeedsHistory(shader) : false;
  }

  function projectNeedsWarmup(project: Project): boolean {
    for (const track of project.tracks) {
      if (track.kind !== 'visual' || !track.enabled) continue;
      for (const clip of track.clips) {
        if (clip.kind !== 'effect' || clip.hidden) continue;
        if (clip.chain.some((c) => c.enabled && effectNeedsWarmup(c.defId))) return true;
      }
    }
    return false;
  }

  function hideEffects(project: Project): Project {
    return {
      ...project,
      tracks: project.tracks.map((t) =>
        t.kind === 'visual'
          ? { ...t, clips: t.clips.map((c) => (c.kind === 'effect' ? { ...c, hidden: true } : c)) }
          : t,
      ),
    };
  }

  function sweepValues(
    param: string,
    range: { min: number; max: number },
    opt: { values?: number[]; from?: number; to?: number; steps?: number },
  ): number[] {
    let list: number[] = [];
    if (Array.isArray(opt.values) && opt.values.length > 0) {
      list = opt.values.map((v) => Number(v));
    } else if (Number.isFinite(Number(opt.from)) && Number.isFinite(Number(opt.to))) {
      const steps = Math.max(2, Math.min(12, Math.trunc(Number(opt.steps ?? 5))));
      const a = Number(opt.from);
      const b = Number(opt.to);
      for (let i = 0; i < steps; i += 1) list.push(a + ((b - a) * i) / (steps - 1));
    }
    if (list.length < 2 || list.length > 12 || list.some((v) => !Number.isFinite(v))) {
      throw new ControlFailure('invalid-argument', tr('agent.sheet.paramValues', { param }), { param });
    }
    return list.map((v) => Math.max(range.min, Math.min(range.max, v)));
  }

  function systemFontDefsFor(os: FontOs): SystemFontDef[] {
    return sortFontDefs(systemFontDefs(os));
  }

  function SystemFontDefsAll(): SystemFontDef[] {
    return [...systemFontDefs('windows'), ...systemFontDefs('macos')];
  }

  const view: Pick<
    AgentControlPlane,
    | 'renderFrame'
    | 'readPixels'
    | 'frameSignature'
    | 'snapshotPng'
    | 'screenshotUi'
    | 'renderSequence'
    | 'frameLayers'
    | 'variantSheet'
    | 'paramSweep'
    | 'layerSheet'
    | 'fontSheet'
    | 'paletteSheet'
    | 'readAgentMemo'
    | 'writeAgentMemo'
  > = {
    async renderFrame(opt) {
      return run(async () => {
        assertNoExport();
        const store = needStore();
        const renderer = needRenderer();
        const project = isolatedProject(store.project, opt?.only);
        const size = clampShotSize(opt?.size ?? project.resolution, project.resolution);
        const frame = await drawAndRead(renderer, project, opt?.t ?? ctx.getPlayT(), size);
        return { t: frame.t, w: frame.w, h: frame.h };
      });
    },

    /**
     * 读回最近一次「看」的像素。
     *
     * 契约上是「读当前帧缓冲」，实现上是**把 `renderFrame` / `snapshotPng` /
     * `frameSignature` 刚刚读到的同一份像素交回来** —— 因为出图路径用完就把
     * canvas 尺寸还回去了，而改尺寸会清空帧缓冲，事后真的去读只能读到黑图。
     * 交回来的这份就是那一刻的帧缓冲，逐字节相同。
     */
    async readPixels() {
      return run(() => {
        needRenderer();
        if (!lastFrame) throw new ControlFailure('not-ready', tr('agent.view.noFrame'));
        return { ...lastFrame };
      });
    },

    /**
     * 数值指纹。**默认给这个，不要默认给 PNG**（方案 §5.1）：
     * 一张图像输入约合上千 token，而指纹只有几十个数字。
     */
    async frameSignature(opt) {
      return run<FrameSignature>(async () => {
        assertNoExport();
        const store = needStore();
        const renderer = needRenderer();
        const project = isolatedProject(store.project, opt?.only);
        const size = clampShotSize(opt?.size ?? signatureSize(project.resolution), project.resolution);
        const frame = await drawAndRead(renderer, project, opt?.t ?? ctx.getPlayT(), size);
        return frameSignatureOf({
          rgba: frame.rgba,
          w: frame.w,
          h: frame.h,
          grid: opt?.grid,
          t: frame.t,
        });
      });
    },

    /** PNG 截图。**只在需要「看」的时候用**（审美判断 / 最终验收 / 给人看）。 */
    async snapshotPng(opt) {
      return run<Uint8Array>(async () => {
        assertNoExport();
        const store = needStore();
        const renderer = needRenderer();
        const project = isolatedProject(store.project, opt?.only);
        const size = clampShotSize(opt?.size ?? project.resolution, project.resolution);
        const frame = await drawAndRead(renderer, project, opt?.t ?? ctx.getPlayT(), size);
        // 局部放大在**读回之后**做（裁 + 最近邻放大），不需要再渲一遍。
        const shown = opt?.region ? cropAndZoom(frame, opt.region) : frame;
        return encodePng(shown);
      });
    },

    /**
     * 整个界面的截图（`ui_screenshot`）。
     *
     * 走注入的 `ctx.captureUi`：DOM + snapDOM 只能住在 `ui/`。**不需要工程**
     * ——「没有工程时首页长什么样」也是模型该看得见的东西，所以不调
     * `needStore()`，也不碰渲染器。
     */
    async screenshotUi(opt) {
      return run(async () => {
        if (!ctx.captureUi) {
          throw new ControlFailure('not-ready', tr('agent.ui.noCapture'));
        }
        try {
          return await ctx.captureUi(Number(opt?.scale ?? 1));
        } catch (e) {
          throw new ControlFailure('internal', tr('agent.ui.captureFailed', {
            detail: e instanceof Error ? e.message : String(e),
          }));
        }
      });
    },

    /**
     * 节奏自检：把一段时间的若干帧拼成**一张**联系表（contact sheet）。
     *
     * 为什么不是「返回 N 张图」：一张 6 格的拼图 ≈ 1 张图的 token，而 N 张就是 N 倍；
     * 判断卡点 / 动势也正需要**并排**比较。时间戳烧在每格底下，否则模型分不清
     * 「第几格是第几秒」。
     *
     * **本函数持有 `serialView` 的锁，所以格子必须走 `renderAndReadPinned`。**
     * 换成 `drawAndRead` 就是二次进队：它要等的那个 promise 正是本函数的结果，
     * 于是永久挂起（不报错、不占 CPU、停止按钮也停不掉，且之后所有取帧调用都
     * 排在它后面）。尺寸同理 —— 整张表钉一次，不要每格 pin 一次再还原。
     */
    async renderSequence(opt) {
      return run<{ png: Uint8Array; times: number[]; cols: number; rows: number; w: number; h: number }>(
        () => serialView(async () => {
          assertNoExport();
          const signal = opt?.signal;
          // 排队期间就可能被停（前面还压着别的取帧）；先看一眼再开工。
          if (signal?.aborted) throw new ControlFailure('cancelled', tr('agent.view.cancelled'));
          const store = needStore();
          const renderer = needRenderer();
          const project = isolatedProject(store.project, opt?.only);
          const duration = store.project.duration;
          const from = Math.max(0, Math.min(duration, Number(opt?.from ?? 0)));
          const to = Math.max(from + 1 / project.fps, Math.min(duration, Number(opt?.to ?? duration)));

          // 默认 6 帧均匀铺开；给了 step 就按 step（秒）走。
          const rawStep = Number(opt?.step);
          const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : Math.max(1 / project.fps, (to - from) / 5);
          const times: number[] = [];
          for (let t = from; t < to - 1e-6 && times.length < MAX_SEQUENCE_FRAMES; t += step) times.push(t);
          if (times.length === 0) times.push(from);

          /*
           * 网格与格宽**一起算**，不是「列数固定、格子由它推出」：
           * 后者在帧数少时把整张表拉成一长条（3 帧 = 960×180），每格只剩 320 宽。
           * 见 `shot-size.ts`：同样的 token 预算，2×3 能让每格宽 60%。
           */
          const aspect = project.resolution.w / Math.max(1, project.resolution.h);
          const wantCols = Number(opt?.cols);
          const layout = sheetLayout(times.length, aspect, {
            gap: SHEET_GAP,
            ...(Number.isFinite(wantCols) && wantCols > 0 ? { cols: wantCols } : {}),
          });
          const cols = layout.cols;
          const cell = clampShotSize(
            opt?.size ?? { w: layout.cellW, h: layout.cellH },
            project.resolution,
          );
          const rows = Math.ceil(times.length / cols);
          const sheetW = cols * cell.w + (cols - 1) * SHEET_GAP;
          const sheetH = rows * cell.h + (rows - 1) * SHEET_GAP;
          const canvas = document.createElement('canvas');
          canvas.width = sheetW;
          canvas.height = sheetH;
          const c2d = canvas.getContext('2d');
          if (!c2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
          c2d.fillStyle = '#000000';
          c2d.fillRect(0, 0, sheetW, sheetH);
          c2d.font = '11px monospace';
          c2d.textBaseline = 'bottom';

          /*
           * 取一格的两种取法：有离屏面就走它（可见画布不动），没有才借画布。
           * 循环体只写一次 —— 两条路画出来的东西必须是同一份代码，否则
           * 「主应用里对、headless 里错」这种差异只会靠肉眼发现。
           */
          const capture = ctx.getCapture?.() ?? null;
          const drawCell = async (t: number): Promise<{ t: number; w: number; h: number; rgba: Uint8Array }> =>
            capture
              ? renderAndReadOffscreen(renderer, project, t, cell, capture)
              : renderAndReadPinned(renderer, project, t);

          const loop = async (): Promise<void> => {
            for (const [i, t] of times.entries()) {
              // 用户按「停止」只会 abort 信号：不在这里断，就得渲完 24 格才收工。
              if (signal?.aborted) throw new ControlFailure('cancelled', tr('agent.view.cancelled'));
              const frame = await drawCell(t);
              const shown = opt?.region ? cropAndZoom(frame, opt.region) : frame;
              const x = (i % cols) * (cell.w + SHEET_GAP);
              const y = Math.floor(i / cols) * (cell.h + SHEET_GAP);
              const patch = document.createElement('canvas');
              patch.width = shown.w;
              patch.height = shown.h;
              const p2d = patch.getContext('2d');
              if (!p2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
              p2d.putImageData(new ImageData(new Uint8ClampedArray(shown.rgba), shown.w, shown.h), 0, 0);
              c2d.imageSmoothingEnabled = false;
              c2d.drawImage(patch, 0, 0, shown.w, shown.h, x, y, cell.w, cell.h);
              // 时间戳条：底下 14px，只盖住画面最下沿（构图判断不受影响）。
              c2d.fillStyle = 'rgba(0,0,0,0.72)';
              c2d.fillRect(x, y + cell.h - 14, cell.w, 14);
              c2d.fillStyle = '#ffffff';
              c2d.fillText(`${t.toFixed(2)}s  #${i + 1}`, x + 4, y + cell.h - 3);
              // 让出一个宏任务：否则整条链都是微任务，点「停止」的事件根本发不进来。
              if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
            }
          };
          // 回落那条路要钉一次尺寸：整批钉一次，不要每格 pin 一次再还原。
          if (capture) await loop();
          else await withPinnedSize(renderer, project, cell, loop);

          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
          if (!blob) throw new ControlFailure('internal', tr('agent.view.pngFailed'));
          return {
            png: new Uint8Array(await blob.arrayBuffer()),
            times,
            cols,
            rows,
            w: sheetW,
            h: sheetH,
          };
        }),
      );
    },

    /**
     * 笔记 / 计划：**过程**，不是工程数据。
     *
     * 没有宿主（headless / MCP）时返回 `unsupported` 而不是空内容：
     * 「读到空」会让模型以为「这份工程还没写过笔记」，于是重写一份 —— 而真相是
     * 这条路根本没有存储。两者必须能分开。
     */
    async readAgentMemo(kind) {
      return run(() => {
        // 笔记 / 计划属于用户工程：沙盒里读不到（提示词说明了这一点）。
        if (sandboxActive()) return null;
        const readMemo = ctx.readAgentMemo;
        if (!readMemo) throw new ControlFailure('unsupported', tr('agent.memo.noHost'));
        return readMemo(kind);
      });
    },

    async writeAgentMemo(kind, text) {
      return run(async () => {
        assertHomeOnly('memo');
        const writeMemo = ctx.writeAgentMemo;
        if (!writeMemo) throw new ControlFailure('unsupported', tr('agent.memo.noHost'));
        const r = await writeMemo(kind, text);
        if (!r.ok) {
          throw new ControlFailure(
            'invalid-argument',
            tr('agent.memo.tooLong', { limit: r.limit ?? 0 }),
            { limit: r.limit },
          );
        }
        return { rev: r.rev };
      });
    },

    /** 这一帧参与的图层（`only` 之外的那些不会出现在里面）。 */
    async frameLayers(opt) {
      return run(() => {
        const store = needStore();
        const project = isolatedProject(store.project, opt?.only);
        const t = timeOf(frameOf(opt?.t ?? ctx.getPlayT(), project.fps), project.fps);
        return { t, layers: participatingLayers(project, t) };
      });
    },

    async variantSheet(opt) {
      return run<VariantSheetResult>(async () => {
        assertNoExport();
        const kind = opt?.kind;
        const { list } = sheetCandidateList(kind, opt?.group, opt?.ids);
        const target = opt?.target;
        const live = Boolean(target);
        if (kind === 'generator' && live) {
          throw new ControlFailure('invalid-argument', tr('agent.sheet.generatorLive'));
        }
        if (kind === 'effect' && live && (target!.scope === 'cut' || target!.scope === 'clip' && !target!.clipId)) {
          throw new ControlFailure('invalid-argument', tr('agent.sheet.badTarget'));
        }
        if (kind === 'transition' && live && target!.scope !== 'cut') {
          throw new ControlFailure('invalid-argument', tr('agent.sheet.transitionTarget'));
        }
        const pageSize = live && kind === 'transition' ? 4 : 12;
        const pg = sheetPage(list.length, opt?.page, pageSize);
        const picked = list.slice(pg.from, pg.to);

        if (!live) {
          const sheet = await staticSheet(picked, opt?.cols);
          const cells: SheetCellInfo[] = picked.map((c, i) => ({
            index: i + 1,
            id: c.id,
            name: c.name,
            desc: c.desc,
            ...(sheet.missing[i] ? { missing: true } : {}),
          }));
          return {
            png: sheet.png,
            w: sheet.w,
            h: sheet.h,
            cols: sheet.cols,
            rows: sheet.rows,
            mode: 'static',
            page: pg.page,
            pageCount: pg.pageCount,
            total: list.length,
            cells,
          };
        }

        const store = needStore();
        const renderer = needRenderer();
        const base = store.project;
        const result = await serialView(async () => {
          const jobs: SheetJob[] = [];
          const cells: SheetCellInfo[] = [];
          if (kind === 'effect') {
            const only = sheetTargetOnly(target!);
            const isolated = isolatedProject(base, only);
            const t = sheetTime(isolated, target!.t);
            if (target!.scope === 'clip') {
              const clipId = target!.clipId!;
              const loc = locateVisualClip(base, clipId);
              if (!loc) throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: clipId }), { clipId });
              if (t < loc.clip.start || t >= loc.clip.end) {
                throw new ControlFailure('invalid-argument', tr('agent.sheet.targetT', { id: clipId }), {
                  clipId,
                  t,
                  clip: { start: loc.clip.start, end: loc.clip.end },
                });
              }
            }
            for (const c of picked) {
              const variant = effectVariantProject(isolated, target!, c.id);
              jobs.push({
                project: variant,
                t,
                label: c.name,
                ...(effectNeedsWarmup(c.id) || projectNeedsWarmup(variant) ? { warmup: true } : {}),
              });
              cells.push({ index: cells.length + 1, id: c.id, name: c.name, desc: c.desc });
            }
          } else {
            for (const c of picked) {
              const group = transitionVariantJobs(base, target!, c);
              for (const j of group) {
                jobs.push(j);
                cells.push({
                  index: cells.length + 1,
                  id: c.id,
                  name: c.name,
                  desc: c.desc,
                  ...(j.progress !== undefined ? { progress: j.progress } : {}),
                });
              }
            }
          }
          const sheet = await liveSheet(renderer, jobs, {
            cols: opt.cols ?? (kind === 'transition' ? 3 : undefined),
            signal: opt.signal,
          });
          return { sheet, cells };
        });
        return {
          ...result.sheet,
          mode: 'live',
          page: pg.page,
          pageCount: pg.pageCount,
          total: list.length,
          cells: result.cells,
        };
      });
    },

    async paramSweep(opt) {
      return run<VariantSheetResult>(async () => {
        assertNoExport();
        const store = needStore();
        const renderer = needRenderer();
        const base = store.project;
        const loc = locateVisualClip(base, String(opt.clipId ?? ''));
        if (!loc) {
          throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: String(opt.clipId) }), { clipId: opt.clipId });
        }
        const clip = loc.clip;
        let range: { min: number; max: number } | null = null;
        let valueOf: (value: number) => Project = () => base;
        if (clip.kind === 'effect') {
          let idx = -1;
          if (opt.instanceId) idx = clip.chain.findIndex((c) => c.instanceId === opt.instanceId);
          else if (opt.defId) {
            const hits = clip.chain.map((c, i) => (c.defId === opt.defId ? i : -1)).filter((i) => i >= 0);
            if (hits.length === 1) idx = hits[0]!;
          } else if (clip.chain.length === 1) idx = 0;
          if (idx < 0) {
            throw new ControlFailure('invalid-argument', tr('agent.sheet.paramClip', { id: clip.id }), {
              clipId: clip.id,
              instances: clip.chain.map((c) => ({ instanceId: c.instanceId, defId: c.defId })),
            });
          }
          const inst = clip.chain[idx]!;
          const pdef = getEffect(inst.defId)?.params.find((p) => p.key === opt.param);
          if (!pdef || pdef.type !== 'range') {
            throw new ControlFailure('invalid-argument', tr('agent.sheet.paramType', { param: opt.param }), {
              param: opt.param,
              valid: (getEffect(inst.defId)?.params ?? []).filter((p) => p.type === 'range').map((p) => p.key),
            });
          }
          if (clip.curves?.[`${inst.instanceId}.${opt.param}`] || clip.curves?.[opt.param]) {
            throw new ControlFailure('invalid-argument', tr('agent.sheet.paramCurve', { param: opt.param }), {
              param: opt.param,
              key: `${inst.instanceId}.${opt.param}`,
            });
          }
          range = { min: pdef.min, max: pdef.max };
          valueOf = (value) => {
            const nextClip: EffectClip = {
              ...clip,
              chain: clip.chain.map((c, i) =>
                i === idx ? { ...c, values: { ...c.values, [opt.param]: value } } : c,
              ),
            };
            return {
              ...base,
              tracks: base.tracks.map((t, ti) =>
                ti !== loc.trackIndex || t.kind !== 'visual'
                  ? t
                  : { ...t, clips: t.clips.map((c, ci) => (ci === loc.clipIndex ? nextClip : c)) },
              ),
            };
          };
        } else if (clip.kind === 'source' && clip.source.type === 'algo') {
          const src = clip.source;
          const pdef = getGenerator(src.generator)?.params.find((p) => p.key === opt.param);
          if (!pdef || pdef.type !== 'range') {
            throw new ControlFailure('invalid-argument', tr('agent.sheet.paramType', { param: opt.param }), {
              param: opt.param,
              valid: (getGenerator(src.generator)?.params ?? []).filter((p) => p.type === 'range').map((p) => p.key),
            });
          }
          if (clip.curves?.[opt.param]) {
            throw new ControlFailure('invalid-argument', tr('agent.sheet.paramCurve', { param: opt.param }), {
              param: opt.param,
            });
          }
          range = { min: pdef.min, max: pdef.max };
          valueOf = (value) => {
            const nextClip: SourceClip = {
              ...clip,
              source: { ...src, params: { ...src.params, [opt.param]: value } },
            };
            return {
              ...base,
              tracks: base.tracks.map((t, ti) =>
                ti !== loc.trackIndex || t.kind !== 'visual'
                  ? t
                  : { ...t, clips: t.clips.map((c, ci) => (ci === loc.clipIndex ? nextClip : c)) },
              ),
            };
          };
        } else {
          throw new ControlFailure('invalid-argument', tr('agent.sheet.paramClip', { id: clip.id }), { clipId: clip.id });
        }
        const values = sweepValues(opt.param, range, opt);
        const t = sheetTime(base, opt.t);
        const jobs = values.map((value) => {
          const isolated = isolatedProject(valueOf(value), opt.only);
          return {
            project: isolated,
            t,
            label: `${opt.param}=${Number.isInteger(value) ? value : value.toFixed(3)}`,
            ...(clip.kind === 'effect' && clip.chain.some((c) => effectNeedsWarmup(c.defId)) ? { warmup: true } : {}),
          };
        });
        const cells: SheetCellInfo[] = jobs.map((job, i) => ({
          index: i + 1,
          id: clip.id,
          name: job.label,
          desc: `clip ${clip.id}`,
        }));
        const sheet = await serialView(async () => liveSheet(renderer, jobs, { signal: opt.signal }));
        return {
          ...sheet,
          mode: 'live',
          page: 1,
          pageCount: 1,
          total: jobs.length,
          cells,
        };
      });
    },

    async layerSheet(opt) {
      return run<VariantSheetResult>(async () => {
        assertNoExport();
        const store = needStore();
        const renderer = needRenderer();
        const base = store.project;
        const t = sheetTime(base, opt?.t);
        const layers = participatingLayers(base, t);
        interface LayerEntry {
          label: string;
          only: RenderOnly;
          hasEffects: boolean;
        }
        let entries: LayerEntry[] = [];
        const clipIds = opt?.clipIds ?? [];
        if (clipIds.length > 0) {
          for (const id of clipIds) {
            const loc = locateVisualClip(base, String(id));
            if (!loc) throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: String(id) }), { clipId: id });
            entries.push({
              label: `${loc.track.name} / ${loc.clip.label || loc.clip.id}`,
              only: { clipId: loc.clip.id },
              hasEffects: loc.clip.kind === 'effect',
            });
          }
        } else {
          const wanted = opt?.trackIds && opt.trackIds.length > 0 ? new Set(opt.trackIds) : null;
          if (wanted) {
            for (const id of wanted) {
              const tk = base.tracks.find((x) => x.id === id);
              if (!tk) throw new ControlFailure('not-found', tr('agent.track.notFound', { id }), { trackId: id });
              if (tk.kind !== 'visual') {
                throw new ControlFailure('invalid-argument', tr('agent.track.cannotHost', { id, kind: 'visual' }), { trackId: id });
              }
            }
          }
          entries = layers
            .filter((l) => !wanted || wanted.has(l.trackId))
            .map((l) => ({
              label: l.name || l.trackId,
              only: { trackId: l.trackId },
              hasEffects: l.clips.some((c) => c.kind.startsWith('effect')),
            }));
        }
        if (entries.length === 0) throw new ControlFailure('not-found', tr('agent.sheet.noLayers'));
        const compare = (opt?.effects ?? 'compare') === 'compare';
        const jobs: SheetJob[] = [];
        const cells: SheetCellInfo[] = [];
        for (const e of entries) {
          const iso = isolatedProject(base, e.only);
          const warm = projectNeedsWarmup(iso);
          jobs.push({ project: iso, t, label: e.label, ...(warm ? { warmup: true } : {}) });
          cells.push({ index: cells.length + 1, id: String(cells.length + 1), name: e.label });
          if (compare && e.hasEffects) {
            const noFx = hideEffects(iso);
            jobs.push({
              project: noFx,
              t,
              label: `${e.label} · no effects`,
              ...(projectNeedsWarmup(noFx) ? { warmup: true } : {}),
            });
            cells.push({ index: cells.length + 1, id: String(cells.length + 1), name: `${e.label} · no effects` });
          }
        }
        if (jobs.length > 12) {
          throw new ControlFailure('invalid-argument', tr('agent.sheet.layerLimit', { n: jobs.length }), { cells: jobs.length });
        }
        const sheet = await serialView(async () =>
          liveSheet(renderer, jobs, { signal: opt?.signal }),
        );
        return {
          ...sheet,
          mode: 'live',
          page: 1,
          pageCount: 1,
          total: entries.length,
          cells,
        };
      });
    },

    async fontSheet(opt) {
      return run<FontSheetResult>(async () => {
        const os = ctx.getPlatformOs?.() ?? detectFontOs(null);
        const builtinDefs: SystemFontDef[] = [...BUILTIN_FONT_DEFS];
        const scope = opt?.scope ?? 'system';
        let defs: SystemFontDef[] = [];
        let source: FontSheetResult['source'] = scope === 'builtin' ? 'builtin' : 'system';
        /** 显式 families 时逐族记录能否渲染（false = 声明了但没装）。 */
        let explicitResolved: Map<string, boolean> | null = null;
        let missing: string[] = [];

        if (opt?.families && opt.families.length > 0) {
          const cleaned = [...new Set(opt.families.map((s) => String(s).trim()).filter(Boolean))];
          if (cleaned.length === 0) throw new ControlFailure('invalid-argument', tr('agent.sheet.fontFamily'));
          const known = new Map<string, SystemFontDef>();
          for (const d of [...SystemFontDefsAll(), ...builtinDefs]) known.set(d.family.toLowerCase(), d);
          const builtinKeys = new Set(builtinDefs.map((d) => d.family.toLowerCase()));
          const resolvedMap = new Map<string, boolean>();
          defs = cleaned.map((f) => {
            const hit = known.get(f.toLowerCase());
            const def: SystemFontDef = hit ?? { family: f, ...inferFontTraits(f), description: '' };
            // 内置字体随包分发（可能尚未 load，不应误报缺失）；其余一律问渲染层。
            const resolved = builtinKeys.has(f.toLowerCase()) || familyRenders(def.family);
            resolvedMap.set(def.family, resolved);
            if (!resolved) missing.push(def.family);
            return def;
          });
          explicitResolved = resolvedMap;
          source = 'system';
        } else if (scope === 'user') {
          const local = ctx.getLocalFonts?.() ?? null;
          if (!local || !local.supported) {
            throw new ControlFailure('unsupported', tr('agent.sheet.localUnsupported'));
          }
          if (!local.enumerated) {
            throw new ControlFailure('not-ready', tr('agent.sheet.localNotLoaded'));
          }
          const cls = classifyLocalFamilies(local.families, os);
          const builtinKeys = new Set(builtinDefs.map((d) => d.family.toLowerCase()));
          defs = cls.userInstalled
            .filter((f) => !builtinKeys.has(f.toLowerCase()))
            .map((family) => ({ family, ...inferFontTraits(family), description: '' }));
          if (defs.length === 0) {
            throw new ControlFailure('not-found', tr('agent.sheet.localEmpty'), {
              preinstalled: cls.preinstalled.length,
            });
          }
          source = 'user';
        } else if (scope === 'builtin') {
          defs = builtinDefs;
          source = 'builtin';
        } else {
          const sys = systemFontDefsFor(os).filter((d) => familyRenders(d.family));
          if (scope === 'all') {
            defs = [...sys, ...builtinDefs.filter((b) => !sys.some((s) => s.family === b.family))];
            source = sys.length > 0 ? 'system' : 'builtin';
          } else if (sys.length > 0) {
            defs = sys;
            source = 'system';
          } else {
            defs = builtinDefs;
            source = 'builtin';
          }
        }

        const sorted = sortFontDefs(defs);
        const page = sliceFontPage(sorted, opt?.page);
        if (!page) {
          const pageCount = Math.max(1, Math.ceil(sorted.length / FONT_PAGE_SIZE));
          throw new ControlFailure('invalid-argument', tr('agent.sheet.badPage', { page: String(opt?.page), pageCount }), {
            page: opt?.page,
            pageCount,
            total: sorted.length,
          });
        }

        const cols = 4;
        const rows = Math.max(1, Math.ceil(page.items.length / cols));
        const cellW = 284;
        const cellH = 126;
        const gap = 8;
        const canvas = document.createElement('canvas');
        canvas.width = cols * cellW + (cols - 1) * gap;
        canvas.height = rows * cellH + (rows - 1) * gap;
        const c2d = canvas.getContext('2d');
        if (!c2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
        c2d.fillStyle = '#101010';
        c2d.fillRect(0, 0, canvas.width, canvas.height);
        const cells: FontSheetResult['cells'] = [];
        for (let i = 0; i < page.items.length; i += 1) {
          const def = page.items[i]!;
          const resolved = explicitResolved ? explicitResolved.get(def.family) === true : true;
          const x = (i % cols) * (cellW + gap);
          const y = Math.floor(i / cols) * (cellH + gap);
          c2d.fillStyle = resolved ? '#1b1b1b' : '#2a1b1b';
          c2d.fillRect(x, y, cellW, cellH);
          c2d.strokeStyle = resolved ? '#333333' : '#6b3a3a';
          c2d.lineWidth = 1;
          c2d.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
          c2d.fillStyle = '#dddddd';
          c2d.font = '12px system-ui, sans-serif';
          c2d.textBaseline = 'top';
          const meta = `${def.family} · ${def.role} · ${def.scripts.join('+')}${resolved ? '' : ' · MISSING'}`;
          c2d.fillText(meta, x + 10, y + 10, cellW - 20);
          const maxW = cellW - 20;
          if (!resolved) {
            c2d.fillStyle = '#c98b8b';
            c2d.font = '13px system-ui, sans-serif';
            c2d.textBaseline = 'middle';
            c2d.fillText('not installed (would fall back)', x + 10, y + cellH / 2 + 20, maxW);
          } else {
            const sample = fontSampleFor(def, opt?.sample);
            const familyCss = def.family.replace(/"/g, '\\"');
            let size = def.scripts.includes('cjk') ? 26 : 24;
            c2d.font = `${size}px "${familyCss}", sans-serif`;
            while (size > 12 && c2d.measureText(sample).width > maxW) {
              size -= 1;
              c2d.font = `${size}px "${familyCss}", sans-serif`;
            }
            c2d.fillStyle = '#ffffff';
            c2d.textBaseline = 'middle';
            c2d.fillText(sample, x + 10, y + cellH / 2 + 20, maxW);
          }
          cells.push({
            index: i + 1,
            family: def.family,
            role: def.role,
            scripts: [...def.scripts],
            resolved,
          });
        }
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new ControlFailure('internal', tr('agent.view.pngFailed'));
        return {
          png: new Uint8Array(await blob.arrayBuffer()),
          w: canvas.width,
          h: canvas.height,
          page: page.page,
          pageCount: page.pageCount,
          total: page.total,
          source,
          os,
          cells,
          missing,
        };
      });
    },
    async paletteSheet(opt) {
      return run<PaletteSheetResult>(async () => {
        const store = ctx.getStore();
        const project = store?.project ?? null;
        const custom = project?.customThemes ?? [];
        const all = [...BUILTIN_THEMES, ...custom];
        const currentId = project?.typographyTheme ?? null;
        interface Entry {
          id: string;
          name: string;
          description: string;
          builtin: boolean;
          colors: Record<string, string>;
        }
        const toEntry = (t: ReturnType<typeof themeById>, builtin: boolean): Entry => ({
          id: t.id,
          name: paletteDisplayName(t),
          description: paletteDescription(t),
          builtin,
          colors: { ...t.colors },
        });
        const entries: Entry[] = [];
        const asked = opt?.paletteIds;
        if (Array.isArray(asked) && asked.length > 0) {
          const seen = new Set<string>();
          for (const raw of asked) {
            const id = String(raw);
            if (seen.has(id)) continue;
            seen.add(id);
            if (!isKnownTheme(id, custom)) {
              throw new ControlFailure('not-found', tr('agent.typo.themeNotFound', { id }), {
                validIds: all.map((t) => t.id),
              });
            }
            const theme = themeById(id, custom);
            entries.push(toEntry(theme, BUILTIN_THEMES.some((b) => b.id === id)));
          }
        } else if (opt?.roles === undefined) {
          const theme = themeById(currentId, custom);
          entries.push(toEntry(theme, BUILTIN_THEMES.some((b) => b.id === theme.id)));
        }
        if (opt?.roles !== undefined) {
          const baseId = opt.base ?? currentId ?? 'office';
          if (!isKnownTheme(String(baseId), custom)) {
            throw new ControlFailure('not-found', tr('agent.typo.themeNotFound', { id: String(baseId) }), {
              validIds: all.map((t) => t.id),
            });
          }
          const base = themeById(String(baseId), custom);
          const colors = mergeThemeColors(base.colors, opt.roles);
          if (!colors) {
            throw new ControlFailure('invalid-argument', tr('agent.typo.badThemeColors'), {
              keys: [...PALETTE_ROLES, ...Object.keys(base.colors)],
            });
          }
          entries.push({
            id: 'preview',
            name: 'Custom preview',
            description: 'Ad-hoc role preview (not saved to the project).',
            builtin: false,
            colors,
          });
        }
        if (entries.length === 0) {
          const theme = themeById(currentId, custom);
          entries.push(toEntry(theme, BUILTIN_THEMES.some((b) => b.id === theme.id)));
        }
        const pageSize = 6;
        const pg = sheetPage(entries.length, opt?.page, pageSize);
        const picked = entries.slice(pg.from, pg.to);
        const cols = picked.length === 1 ? 1 : 2;
        const rows = Math.max(1, Math.ceil(picked.length / cols));
        const cellW = 360;
        const cellH = 190;
        const gap = 8;
        const canvas = document.createElement('canvas');
        canvas.width = cols * cellW + (cols - 1) * gap;
        canvas.height = rows * cellH + (rows - 1) * gap;
        const c2d = canvas.getContext('2d');
        if (!c2d) throw new ControlFailure('internal', tr('agent.view.no2d'));
        c2d.fillStyle = '#101010';
        c2d.fillRect(0, 0, canvas.width, canvas.height);
        const readableOn = (bg: string): string =>
          contrastRatio('#000000', bg) >= contrastRatio('#ffffff', bg) ? '#000000' : '#ffffff';
        const cells: PaletteSheetCell[] = [];
        for (let i = 0; i < picked.length; i += 1) {
          const e = picked[i]!;
          const theme = { id: e.id, name: e.name, colors: e.colors } as ReturnType<typeof themeById>;
          const roles = paletteRoleColors(theme);
          const x = (i % cols) * (cellW + gap);
          const y = Math.floor(i / cols) * (cellH + gap);
          const contrast = {
            textOnBg: contrastRatio(roles.text, roles.bg),
            mutedOnBg: contrastRatio(roles.muted, roles.bg),
            accentOnBg: contrastRatio(roles.accent, roles.bg),
            bgOnInk: contrastRatio(roles.bg, roles.ink),
            accentOnInk: contrastRatio(roles.accent, roles.ink),
            mutedOnInk: contrastRatio(roles.muted, roles.ink),
          };
          c2d.fillStyle = '#181818';
          c2d.fillRect(x, y, cellW, cellH);
          c2d.fillStyle = '#0d0d0d';
          c2d.fillRect(x, y, cellW, 20);
          c2d.fillStyle = '#e5e5e5';
          c2d.font = '11px monospace';
          c2d.textBaseline = 'middle';
          c2d.fillText(sheetLabelText(c2d, `#${pg.from + i + 1} ${e.name} (${e.id})`, cellW - 12), x + 6, y + 10);

          // 顶部色带：五个语义角色
          const sw = (cellW - 8) / PALETTE_ROLES.length;
          PALETTE_ROLES.forEach((role, ri) => {
            const color = roles[role];
            const sx = x + 4 + ri * sw;
            c2d.fillStyle = color;
            c2d.fillRect(sx, y + 24, sw - 2, 22);
            c2d.fillStyle = readableOn(color);
            c2d.font = '9px monospace';
            c2d.fillText(sheetLabelText(c2d, role, sw - 8), sx + 4, y + 36);
          });

          // 明底 / 暗底样张（各占一半）
          const sampleY = y + 50;
          const sampleH = cellH - 56;
          const half = cellW / 2;
          c2d.fillStyle = roles.bg;
          c2d.fillRect(x, sampleY, half, sampleH);
          c2d.fillStyle = roles.ink;
          c2d.fillRect(x + half, sampleY, half, sampleH);

          const inkOnBg = readableOn(roles.bg);
          c2d.fillStyle = roles.text;
          c2d.font = 'bold 26px sans-serif';
          c2d.textBaseline = 'top';
          c2d.fillText('Aa', x + 10, sampleY + 10);
          c2d.fillStyle = roles.muted;
          c2d.font = '11px sans-serif';
          c2d.fillText('The quick brown fox', x + 10, sampleY + 44, half - 18);
          c2d.fillStyle = roles.accent;
          c2d.fillRect(x + 10, sampleY + 64, 34, 8);
          c2d.fillStyle = inkOnBg;
          c2d.font = '9px monospace';
          c2d.fillText(
            `text ${contrast.textOnBg.toFixed(1)}  muted ${contrast.mutedOnBg.toFixed(1)}  accent ${contrast.accentOnBg.toFixed(1)}`,
            x + 6,
            sampleY + sampleH - 20,
            half - 8,
          );

          c2d.fillStyle = roles.bg;
          c2d.font = 'bold 26px sans-serif';
          c2d.fillText('Aa', x + half + 10, sampleY + 10);
          c2d.fillStyle = roles.accent;
          c2d.font = '11px sans-serif';
          c2d.fillText('The quick brown fox', x + half + 10, sampleY + 44, half - 18);
          c2d.fillStyle = roles.muted;
          c2d.fillRect(x + half + 10, sampleY + 64, 34, 8);
          c2d.fillStyle = readableOn(roles.ink);
          c2d.font = '9px monospace';
          c2d.fillText(
            `bg ${contrast.bgOnInk.toFixed(1)}  accent ${contrast.accentOnInk.toFixed(1)}  muted ${contrast.mutedOnInk.toFixed(1)}`,
            x + half + 6,
            sampleY + sampleH - 20,
            half - 8,
          );
          c2d.strokeStyle = '#333333';
          c2d.lineWidth = 1;
          c2d.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
          cells.push({
            index: pg.from + i + 1,
            id: e.id,
            name: e.name,
            description: e.description,
            builtin: e.builtin,
            roles,
            colors: { ...e.colors },
            contrast,
          });
        }
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new ControlFailure('internal', tr('agent.view.pngFailed'));
        return {
          png: new Uint8Array(await blob.arrayBuffer()),
          w: canvas.width,
          h: canvas.height,
          page: pg.page,
          pageCount: pg.pageCount,
          total: entries.length,
          cells,
        };
      });
    },
  };

  /* ------------------------------------------------------------ 导 */

  async function runOneExport(opt: ExportRequest): Promise<ExportArtifact> {
    assertHomeOnly('export');
    // 与 UI 共用；`exportRun` 在 MP4 的探测 / 音频预热之后才置上，挡不住连点。
    const release = tryAcquireExport('agent');
    if (!release) throw new ControlFailure('busy', tr('agent.export.busy'));
    try {
      return await runOneExportInner(opt);
    } finally {
      release();
    }
  }

  async function runOneExportInner(opt: ExportRequest): Promise<ExportArtifact> {
    const store = needStore();
    const renderer = needRenderer();
    const project = store.project;
    if (exportRun) throw new ControlFailure('busy', tr('agent.export.busy'));
    if (!['mp4', 'png', 'gif'].includes(opt.format)) {
      throw new ControlFailure('invalid-argument', tr('agent.export.badFormat', { format: String(opt.format) }));
    }

    let sink: ExportOptions['sink'];
    let codec: string | undefined;
    let size = opt.size ? normalizeSize(opt.size) : undefined;
    let frameStep = opt.frameStep;
    let frameRange = opt.frameRange;

    if (opt.format === 'mp4') {
      if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
        // 复用 UI 那条同义文案：agent 与面板给的是同一个下一步动作。
        throw new ControlFailure('unsupported', tr('err.export.noWebCodecs'));
      }
      // 与 UI 走同一条阶梯：无硬编的机器只有 Constrained Baseline。
      const exportSize = size ?? project.resolution;
      const choice = await probeMp4Codec({ w: exportSize.w, h: exportSize.h, fps: project.fps });
      if (!choice) throw new ControlFailure('unsupported', tr('err.export.noH264'));
      // 视频内嵌音轨是异步解码的；`mixdown` 同步取 buffer，所以先预热。
      await ctx.prepareAudio?.(project);
      const audio = mixdown(
        project,
        (id) => ctx.getAudioBuffer(id),
        ctx.getMusicSampler?.() ?? null,
      );
      sink = new Mp4Sink({ audio });
      codec = choice.codec;
    } else if (opt.format === 'png') {
      sink = new PngSequenceSink();
    } else {
      // GIF 的尺寸 / 抽帧由 `gif-plan` 算（秒 → 帧号只在那里发生一次）。
      // agent 给的是帧号，所以这里把区间换回秒再交出去 —— 往返是精确的。
      const plan = planGif({
        srcSize: project.resolution,
        srcFps: project.fps,
        duration: project.duration,
        range: frameRange
          ? { start: frameRange.from / project.fps, end: frameRange.to / project.fps }
          : undefined,
        width: size?.w ?? GIF_FALLBACK_WIDTH,
        fps: frameStep && frameStep > 0 ? project.fps / frameStep : GIF_FALLBACK_FPS,
      });
      size = plan.size;
      frameStep = plan.frameStep;
      frameRange = plan.frameRange;
      sink = new GifSink({
        width: plan.size.w,
        height: plan.size.h,
        maxColors: GIF_MAX_COLORS,
        delaysMs: plan.delaysMs,
        loop: 0,
      });
      codec = GIF_SINK_CODEC;
    }

    // 进度分母必须与 runExport 同口径（抽帧 / 区间都会改它），否则进度条永远
    // 到不了 100%。
    const total = Math.max(1, Math.ceil(project.duration * project.fps));
    const from = Math.min(Math.max(0, Math.floor(frameRange?.from ?? 0)), total - 1);
    const to = Math.min(Math.max(from + 1, Math.ceil(frameRange?.to ?? total)), total);
    const step = Math.max(1, Math.floor(frameStep ?? 1));
    const totalFrames = Math.max(1, Math.ceil((to - from) / step));

    const ctrl = new AbortController();
    exportAbort = ctrl;
    const forward = () => ctrl.abort();
    opt.signal?.addEventListener('abort', forward, { once: true });
    exportRun = { format: opt.format, frac: 0, frames: 0, totalFrames, startedAt: Date.now() };

    try {
      const out = await runExport(renderer, project, {
        sink,
        codec,
        size,
        frameStep,
        frameRange,
        // GIF 是纯 CPU 编码（每帧几十毫秒），默认 10 帧让渡一次会让取消按钮
        // 半秒才响应。理由见 ExportOptions.yieldEvery。
        yieldEvery: opt.format === 'gif' ? 1 : 10,
        onProgress: (frac) => {
          if (exportRun) exportRun.frac = frac;
          opt.onProgress?.(frac);
        },
        onFrame: (ms, index) => {
          if (exportRun) exportRun.frames += 1;
          opt.onFrame?.(ms, index);
        },
        signal: ctrl.signal,
      });
      const blob = out as Blob;
      return { format: opt.format, bytes: blob.size, mimeType: MIME[opt.format], blob };
    } finally {
      opt.signal?.removeEventListener('abort', forward);
      exportAbort = null;
      exportRun = null;
      // `runExport` 的 finally 只 clearExportSize，syncSize 得调用方补 ——
      // 不补的话预览停在导出分辨率上（而且不报错）。
      renderer.syncSize(store.project.resolution);
      ctx.refreshPreview();
    }
  }

  const io: Pick<AgentControlPlane, 'export' | 'exportBase64' | 'abortExport'> = {
    async export(opt) {
      return run(() => runOneExport(opt));
    },

    /** 跨传输层的导出：字节也一起给（base64）。 */
    async exportBase64(opt) {
      return run<ExportArtifactBase64>(async () => {
        const art = await runOneExport(opt);
        const base64 = await bytesToBase64(new Uint8Array(await art.blob.arrayBuffer()));
        return { format: art.format, bytes: art.bytes, mimeType: art.mimeType, base64 };
      });
    },

    async abortExport() {
      return run(() => {
        if (!exportAbort) return { aborted: false };
        exportAbort.abort();
        return { aborted: true };
      });
    },
  };

  /* ----------------------------------------------------- 工程级动作 */

  const projectActions: Pick<AgentControlPlane, 'saveProject' | 'openProject' | 'newProject'> = {
    async saveProject() {
      return run(async () => {
        assertHomeOnly('save_project');
        if (!(await ctx.saveProject())) {
          throw new ControlFailure('unsupported', tr('agent.export.saveFailed'));
        }
        return { saved: true as const };
      });
    },

    async openProject(name) {
      return run(async () => {
        assertHomeOnly('open_project');
        ctx.cancelPendingGesture();
        const opened = await ctx.openProject(name);
        return { opened };
      });
    },

    async newProject(spec) {
      return run(async () => {
        assertHomeOnly('new_project');
        ctx.cancelPendingGesture();
        const made = await ctx.newProject(spec ?? {});
        if (!made) throw new ControlFailure('busy', tr('agent.project.busy'));
        return made;
      });
    },
  };

  /* ------------------------------------------------------------ 排版 */

  const typography: Pick<
    AgentControlPlane,
    | 'addTypographyElement'
    | 'addTypographyElements'
    | 'addGeneratedShape'
    | 'addTypographyIcons'
    | 'updateTypographyElement'
    | 'updateTypographyElements'
    | 'setTypographyAnimation'
    | 'setTypographyScripts'
    | 'copyTypographyStyle'
    | 'setTypographyText'
    | 'removeTypographyElement'
    | 'reorderTypographyElement'
    | 'groupTypographyElements'
    | 'ungroupTypographyElements'
    | 'layoutTypography'
    | 'measureTypography'
    | 'setTypographyBackground'
    | 'setTypographyTheme'
    | 'saveTypographyTheme'
    | 'removeTypographyTheme'
    | 'setTypographyCanvasSize'
    | 'setTypographyCamera'
    | 'setTypographyCameraAnimation'
    | 'updateTypographyGroup'
    | 'booleanTypographyShapes'
    | 'divideTypographyShapes'
    | 'convertTypographyToPath'
    | 'handDrawnTypographyShapes'
    | 'imageTypographyOp'
    | 'replaceTypographyDoc'
  > = {
    /**
     * 设 / 清 / 追加一个元素动画。`input === null` = 清空。
     *
     * `at` 支持 `{ beat: n }` 的换算在这一层做（要读 `project.beatGrid`）：
     * 文档模型不认识 BPM，把「拍」的换算法留在工具面上，`typography/` 只收秒。
     */
    async setTypographyAnimation(clipId, elementId, input, mode) {
      return run(() => {
        const store = beforeWrite();
        const id = typoClipId(clipId);
        // `t` 是相对片段起点的秒，拍换算要用片段起点把工程绝对时间折回来。
        const clipStart = store.findClip(id)?.clip.start ?? 0;
        return typo.setElementAnimation(
          store,
          id,
          elementId,
          resolveBeatKeys(store, input, clipStart),
          mode ?? 'replace',
        );
      });
    },
    async setTypographyScripts(clipId, scripts) {
      return run(() => {
        const store = beforeWrite();
        return typo.setScripts(store, typoClipId(clipId), scripts);
      });
    },
    async copyTypographyStyle(clipId, sourceId, targetIds, what) {
      return run(() => {
        const store = beforeWrite();
        return typo.copyElementStyle(store, typoClipId(clipId), sourceId, targetIds, what ?? 'format');
      });
    },

    async addTypographyElement(clipId, input) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(input)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'element' }));
        }
        return typo.addElement(store, typoClipId(clipId), input as TypographyElementInput);
      });
    },

    async addTypographyElements(clipId, inputs) {
      return run(() => {
        const store = beforeWrite();
        if (!Array.isArray(inputs)) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.batchEmpty', { what: 'elements' }));
        }
        return typo.addElements(store, typoClipId(clipId), inputs as TypographyElementInput[]);
      });
    },

    async addGeneratedShape(clipId, input) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(input) || typeof input.genId !== 'string') {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badGen', { id: String(input?.genId) }));
        }
        return typo.addGenerated(store, typoClipId(clipId), input);
      });
    },

    async addTypographyIcons(clipId, input) {
      /*
       * 图标路径是异步加载的（`typo.addIcons` 内部 `await` 懒加载 `?raw`）。
       * `beforeWrite` 必须在第一个 await **之前**跑：加载那几十毫秒里用户在编辑器
       * 里打的字，否则会被随后的 commit 覆盖掉（与 `beforeWrite` 的同一条理由）。
       */
      return run(async () => {
        const store = beforeWrite();
        if (!isRecord(input) || !Array.isArray(input.names)) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.batchEmpty', { what: 'names' }));
        }
        const names = (input.names as unknown[]).map((n) => String(n));
        const frame = isRecord(input.frame) ? (input.frame as { x?: number }) : undefined;
        return typo.addIcons(store, typoClipId(clipId), {
          names,
          ...(frame ? { frame } : {}),
          ...(input.stroke !== undefined ? { stroke: input.stroke } : {}),
        });
      });
    },

    async updateTypographyElement(clipId, elementId, patch) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(patch) || Object.keys(patch).length === 0) {
          throw new ControlFailure('invalid-argument', tr('agent.args.emptyPatch', { what: 'patch' }));
        }
        return typo.updateElement(store, typoClipId(clipId), elementId, patch);
      });
    },

    async updateTypographyElements(clipId, updates) {
      return run(() => {
        const store = beforeWrite();
        if (!Array.isArray(updates)) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.batchEmpty', { what: 'updates' }));
        }
        return typo.updateElements(store, typoClipId(clipId), updates as TypographyElementUpdate[]);
      });
    },

    async setTypographyText(clipId, elementId, text) {
      return run(() => {
        const store = beforeWrite();
        return typo.setText(store, typoClipId(clipId), elementId, text);
      });
    },

    async removeTypographyElement(clipId, elementId) {
      return run(() => {
        const store = beforeWrite();
        return { changed: typo.removeElement(store, typoClipId(clipId), elementId) };
      });
    },

    async reorderTypographyElement(clipId, elementId, op, index) {
      return run(() => {
        const store = beforeWrite();
        if (!['front', 'back', 'forward', 'backward', 'index'].includes(op)) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badLayout', { detail: `op=${String(op)}` }), {
            validIds: ['front', 'back', 'forward', 'backward', 'index'],
          });
        }
        if (op === 'index' && !Number.isFinite(Number(index))) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notFinite', { what: 'index', key: 'index' }));
        }
        return typo.reorderElement(store, typoClipId(clipId), elementId, op, index);
      });
    },

    async groupTypographyElements(clipId, elementIds, name) {
      return run(() => {
        const store = beforeWrite();
        if (!Array.isArray(elementIds) || elementIds.length < 2) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badLayout', { detail: 'group needs >= 2 elementIds' }));
        }
        return typo.groupElements(store, typoClipId(clipId), elementIds, name ?? 'group');
      });
    },

    async ungroupTypographyElements(clipId, elementIds) {
      return run(() => {
        const store = beforeWrite();
        if (!Array.isArray(elementIds) || elementIds.length === 0) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badLayout', { detail: 'elementIds is empty' }));
        }
        return { changed: typo.ungroupElements(store, typoClipId(clipId), elementIds) };
      });
    },

    async layoutTypography(clipId, req) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(req) || typeof req.op !== 'string') {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badLayout', { detail: 'op is required' }));
        }
        return typo.layout(store, typoClipId(clipId), req);
      });
    },

    async measureTypography(clipId, elementIds) {
      return run<TypographyMeasure>(async () => {
        // 纯读：不停手势、不 commit。字体没加载完时量出来是回落字体的宽度 ——
        // 与导出那条「必须 await document.fonts.ready」同一条理由。
        if (typeof document !== 'undefined' && document.fonts?.ready) await document.fonts.ready;
        const store = needStore();
        return typo.measure(store, typoClipId(clipId), elementIds);
      });
    },

    async setTypographyBackground(clipId, paint) {
      return run(() => {
        const store = beforeWrite();
        return { changed: typo.setBackground(store, typoClipId(clipId), paint) };
      });
    },

    async setTypographyTheme(clipId, theme, scope) {
      return run(() => {
        const store = beforeWrite();
        const resolvedScope = typo.themeScopeOf(scope);
        // 只有 `clip` 档才需要「当前片段」：另外两档写的是工程级字段。
        const id = resolvedScope === 'clip' ? typoClipId(clipId) : optionalTypoClipId(clipId);
        return { changed: typo.setTheme(store, id, theme, resolvedScope), scope: resolvedScope };
      });
    },

    async saveTypographyTheme(clipId, input) {
      return run(() => {
        const store = beforeWrite();
        const scope = input?.scope === 'project' ? 'project' : 'clip';
        const id = scope === 'project' ? optionalTypoClipId(clipId) : typoClipId(clipId);
        return typo.saveTheme(store, id, {
          ...(typeof input.id === 'string' ? { id: input.id } : {}),
          ...(typeof input.base === 'string' ? { base: input.base } : {}),
          ...(typeof input.name === 'string' ? { name: input.name } : {}),
          ...(input.colors === undefined ? {} : { colors: input.colors }),
          scope,
        });
      });
    },

    async removeTypographyTheme(themeId) {
      return run(() => {
        const store = beforeWrite();
        return typo.removeTheme(store, String(themeId ?? ''));
      });
    },

    async setTypographyCanvasSize(clipId, size, scaleContent) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(size)) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badCanvas'), { size });
        }
        return typo.setCanvasSize(
          store,
          typoClipId(clipId),
          { w: Number(size.w), h: Number(size.h) },
          Boolean(scaleContent),
        );
      });
    },

    async setTypographyCamera(clipId, camera) {
      return run(() => {
        const store = beforeWrite();
        return typo.setCamera(store, typoClipId(clipId), camera === undefined ? null : camera);
      });
    },

    async setTypographyCameraAnimation(clipId, channel, keys) {
      return run(() => {
        const store = beforeWrite();
        /*
         * 通道名两种写法都收：`zoom` 与 `camera.zoom`。模型照着读回形状抄的时候
         * 很容易带上前缀，直接拒掉会让它在下一轮换个拼法再试。
         */
        const raw = String(channel ?? '').trim().replace(/^camera\./, '');
        const key = (['x', 'y', 'zoom', 'rot'] as const).find((k) => k === raw);
        if (!key) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badCameraChannel', { channel: raw }), {
            validChannels: ['x', 'y', 'zoom', 'rot'],
          });
        }
        // `null` / 空数组 = 删掉这条轨道；其余必须是数组，且每一帧都要能解析。
        let parsed: TrackKey[] | null = null;
        if (Array.isArray(keys) && keys.length > 0) {
          parsed = typo.coerceCameraKeyList(keys);
          if (!parsed) {
            throw new ControlFailure('invalid-argument', tr('agent.typo.badCameraKeys'), { keys });
          }
        } else if (keys !== null && keys !== undefined && !Array.isArray(keys)) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badCameraKeys'), { keys });
        }
        return typo.setCameraAnimation(store, typoClipId(clipId), key, parsed);
      });
    },

    async updateTypographyGroup(clipId, groupId, patch) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(patch)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'patch' }), { patch });
        }
        return typo.updateGroupBox(store, typoClipId(clipId), String(groupId ?? ''), patch);
      });
    },

    async booleanTypographyShapes(clipId, elementIds, op) {
      return run(() => {
        const store = beforeWrite();
        if (!['union', 'difference', 'intersection', 'xor'].includes(op)) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badLayout', { detail: `op=${String(op)}` }), {
            validIds: ['union', 'difference', 'intersection', 'xor'],
          });
        }
        return typo.booleanShapes(store, typoClipId(clipId), Array.isArray(elementIds) ? elementIds : [], op);
      });
    },

    async divideTypographyShapes(clipId, elementIds) {
      return run(() => {
        const store = beforeWrite();
        return typo.divideShapes(store, typoClipId(clipId), Array.isArray(elementIds) ? elementIds : []);
      });
    },

    async convertTypographyToPath(clipId, elementIds) {
      return run(async () => {
        const store = beforeWrite();
        return typo.convertToPath(
          store,
          typoClipId(clipId),
          Array.isArray(elementIds) ? elementIds : [],
          ctx.outlineText,
        );
      });
    },

    async handDrawnTypographyShapes(clipId, elementIds, opts) {
      return run(() => {
        const store = beforeWrite();
        return typo.handDrawnShapes(
          store,
          typoClipId(clipId),
          Array.isArray(elementIds) ? elementIds : [],
          {
            amplitude: opts?.amplitude,
            wavelength: opts?.wavelength,
            seed: opts?.seed,
          },
        );
      });
    },

    async imageTypographyOp(clipId, req) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(req) || typeof req.op !== 'string') {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badImageOp', { reason: 'op is required' }));
        }
        return typo.imageOp(store, typoClipId(clipId), req as never);
      });
    },

    async replaceTypographyDoc(clipId, doc) {
      return run(() => {
        const store = beforeWrite();
        return typo.replaceDoc(store, typoClipId(clipId), doc);
      });
    },
  };

  /* ------------------------------------------------------------ 插件 */

  const plugins: Pick<
    AgentControlPlane,
    | 'pluginTry'
    | 'pluginView'
    | 'pluginGrep'
    | 'pluginEdit'
    | 'pluginCheck'
    | 'pluginInstall'
    | 'pluginList'
    | 'pluginDiscard'
    | 'pluginRemove'
    | 'pluginSource'
    | 'listPluginUi'
    | 'openPluginPanel'
    | 'closePluginPanel'
    | 'invokePluginAction'
    | 'pluginExportPreflight'
    | 'pluginImport'
  > = {
    async pluginTry(input, profile) {
      return run(async () => {
        needStore();
        return tryPlugin({
          host: ctx.getPluginHost?.() ?? null,
          projectKey: ctx.getProjectKey?.() ?? null,
          drafts: pluginDrafts,
          readSource: ctx.readPluginSource ?? null,
          profile: profile ?? 'full',
          unload: ctx.unloadPlugin ?? null,
          input: {
            id: String(input?.id ?? ''),
            name: String(input?.name ?? ''),
            // 不传 = 用草稿。传空串与不传等价（模型习惯把可选参数填空）。
            ...(typeof input?.source === 'string' && input.source.trim() !== ''
              ? { source: input.source }
              : {}),
          },
          // 控制平面永远要求显式确认；「本次会话允许」是 UI 的会话状态。
          confirm: input?.confirm === true,
        });
      });
    },

    async pluginView(input) {
      return run(() =>
        viewPlugin({
          host: ctx.getPluginHost?.() ?? null,
          drafts: pluginDrafts,
          readSource: ctx.readPluginSource ?? null,
          pluginId: String(input?.pluginId ?? ''),
          ...(typeof input?.offset === 'number' ? { offset: input.offset } : {}),
          ...(typeof input?.limit === 'number' ? { limit: input.limit } : {}),
        }),
      );
    },

    async pluginGrep(input) {
      return run(() =>
        grepPlugin({
          host: ctx.getPluginHost?.() ?? null,
          drafts: pluginDrafts,
          readSource: ctx.readPluginSource ?? null,
          pluginId: String(input?.pluginId ?? ''),
          pattern: String(input?.pattern ?? ''),
          ...(typeof input?.ignoreCase === 'boolean' ? { ignoreCase: input.ignoreCase } : {}),
          ...(typeof input?.context === 'number' ? { context: input.context } : {}),
          ...(typeof input?.max === 'number' ? { max: input.max } : {}),
        }),
      );
    },

    async pluginEdit(input) {
      return run(() =>
        editPlugin({
          host: ctx.getPluginHost?.() ?? null,
          drafts: pluginDrafts,
          readSource: ctx.readPluginSource ?? null,
          pluginId: String(input?.pluginId ?? ''),
          oldString: String(input?.oldString ?? ''),
          newString: String(input?.newString ?? ''),
        }),
      );
    },

    async pluginCheck(pluginId) {
      return run(() =>
        checkPlugin({
          host: ctx.getPluginHost?.() ?? null,
          drafts: pluginDrafts,
          readSource: ctx.readPluginSource ?? null,
          pluginId,
        }),
      );
    },

    async pluginInstall(pluginId, confirm, profile, scope) {
      return run(() => {
        assertHomeOnly('plugin_install');
        return installPlugin({
          host: ctx.getPluginHost?.() ?? null,
          drafts: pluginDrafts,
          projectKey: ctx.getProjectKey?.() ?? null,
          persist: ctx.persistPlugin ?? null,
          persistGlobal: ctx.persistGlobalPlugin ?? null,
          pluginId,
          profile: profile ?? 'full',
          confirm: confirm === true,
          scope: scope === 'global' ? 'global' : 'project',
        });
      });
    },

    async pluginList(scope) {
      return run(() => ({
        plugins: listPlugins(
          ctx.getPluginHost?.() ?? null,
          pluginDrafts,
          scope === 'global' ? 'global' : 'project',
        ),
      }));
    },

    async pluginDiscard(pluginId) {
      return run(() =>
        discardPlugin({
          host: ctx.getPluginHost?.() ?? null,
          drafts: pluginDrafts,
          unload: ctx.unloadPlugin ?? null,
          pluginId,
        }),
      );
    },

    async pluginRemove(pluginId, scope) {
      return run(() => {
        assertHomeOnly('plugin_remove');
        return removePlugin({
          host: ctx.getPluginHost?.() ?? null,
          drafts: pluginDrafts,
          remove: ctx.removePlugin ?? null,
          removeGlobal: ctx.removeGlobalPlugin ?? null,
          pluginId,
          scope: scope === 'global' ? 'global' : 'project',
        });
      });
    },

    async pluginSource(pluginId) {
      return run(async () => {
        const draft = draftSource(pluginDrafts, pluginId);
        if (draft !== null) return { source: draft };
        // 没有草稿 = 这次要执行的是磁盘上那份（见接口注释）。
        const fromDisk = ctx.readPluginSource ? await ctx.readPluginSource(pluginId) : null;
        return { source: fromDisk };
      });
    },
    async listPluginUi() {
      return run(() => ({ plugins: pluginUiList() }));
    },
    async openPluginPanel(pluginId, panelId) {
      return run(() => {
        const target = pluginPanelOf(pluginId, panelId);
        const open = ctx.pluginUi?.openPanel(pluginId, panelId) ?? false;
        if (!open) {
          throw new ControlFailure('unsupported', tr('agent.plugin.panelUnavailable'), {
            panel: target,
          });
        }
        return { panel: target, open: true as const };
      });
    },
    async closePluginPanel(pluginId, panelId) {
      return run(() => {
        const target = pluginPanelOf(pluginId, panelId);
        const closed = ctx.pluginUi?.closePanel(pluginId, panelId) ?? false;
        return { panel: target, open: false as const, closed };
      });
    },
    async invokePluginAction(pluginId, actionId, rawArgs) {
      return run(async () => {
        const host = ctx.getPluginHost?.() ?? null;
        if (!host?.invokeAction) {
          throw new ControlFailure('unsupported', tr('agent.plugin.noHost'));
        }
        const projectKey = ctx.getProjectKey?.() ?? null;
        if (!projectKey) throw new ControlFailure('no-project', tr('agent.plugin.noProject'));
        const rec = host.get(pluginId);
        if (!rec) throw new ControlFailure('not-found', tr('agent.plugin.notFound', { id: pluginId }));
        const def = (rec.actions ?? []).find((a) => a.id === actionId);
        if (!def) {
          throw new ControlFailure('invalid-argument', tr('agent.plugin.noAction', { id: pluginId, actionId }), {
            validIds: (rec.actions ?? []).map((a) => a.id),
          });
        }
        const out = await host.invokeAction(pluginId, actionId, rawArgs ?? {}, projectKey);
        if (!out.ok) {
          throw new ControlFailure('unsupported', tr('agent.plugin.actionFailed', { action: actionId, detail: out.detail }));
        }
        return { value: out.value, truncated: out.truncated };
      });
    },
    async pluginExportPreflight(pluginId, exporterId, rawArgs) {
      return run(async () => {
        const host = ctx.getPluginHost?.() ?? null;
        if (!host?.runExporterPreflight) {
          throw new ControlFailure('unsupported', tr('agent.plugin.noHost'));
        }
        const projectKey = ctx.getProjectKey?.() ?? null;
        if (!projectKey) throw new ControlFailure('no-project', tr('agent.plugin.noProject'));
        const out = await host.runExporterPreflight(pluginId, exporterId, rawArgs ?? {}, projectKey);
        if (!out.ok) {
          throw new ControlFailure('unsupported', tr('agent.plugin.actionFailed', { action: exporterId, detail: out.detail }));
        }
        return out.preflight;
      });
    },
    async pluginImport(input) {
      return run(async () => {
        const host = ctx.getPluginHost?.() ?? null;
        if (!host?.runImporter) {
          throw new ControlFailure('unsupported', tr('agent.plugin.noHost'));
        }
        const projectKey = ctx.getProjectKey?.() ?? null;
        if (!projectKey) throw new ControlFailure('no-project', tr('agent.plugin.noProject'));
        let bytes: Uint8Array;
        if (input.encoding === 'base64') {
          const bin = atob(input.content);
          bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        } else {
          bytes = new TextEncoder().encode(input.content);
        }
        const ab = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(ab).set(bytes);
        const file = new File([ab], input.filename);
        const out = await host.runImporter(
          input.pluginId,
          input.importerId,
          file,
          input.args ?? {},
          projectKey,
        );
        if (!out.ok) {
          throw new ControlFailure('unsupported', tr('agent.plugin.actionFailed', { action: input.importerId, detail: out.detail }));
        }
        return { value: out.value, truncated: out.truncated };
      });
    },
  };

  /* ------------------------------------------------------- 插件（v3）辅助 */

  /**
   * 一个工程能用的面板 / 动作清单。
   *
   * `getCapabilities().plugins` 与 `plugin_ui` 的 list 分支读同一份 ——
   * 模型只在能力清单里看到这些 id 才会去用；两处各写一遍必然漂移。
   */
  function pluginUiList(): PluginUiCapability[] {
    const host = ctx.getPluginHost?.() ?? null;
    if (!host) return [];
    return host.list().map((p) => ({
      id: p.id,
      name: p.name ?? p.id,
      status: p.status,
      enabled: p.enabled,
      panels: p.panels ?? [],
      actions: p.actions ?? [],
      exporters: p.exporters ?? [],
      importers: p.importers ?? [],
    }));
  }

  /** 校验面板存在且属于这个插件，返回对外键；不存在时抛 `not-found`。 */
  function pluginPanelOf(pluginId: string, panelId: string): string {
    const host = ctx.getPluginHost?.() ?? null;
    if (!host) throw new ControlFailure('unsupported', tr('agent.plugin.noHost'));
    const rec = host.get(pluginId);
    if (!rec) throw new ControlFailure('not-found', tr('agent.plugin.notFound', { id: pluginId }));
    const panel = (rec.panels ?? []).find((p) => p.id === panelId);
    if (!panel) {
      throw new ControlFailure('invalid-argument', tr('agent.plugin.noPanel', { id: pluginId, panelId }), {
        validIds: (rec.panels ?? []).map((p) => p.id),
      });
    }
    return `${pluginId}/${panelId}`;
  }

  const paletteTools: Pick<AgentControlPlane, 'setPalette' | 'savePalette' | 'setDesignTokens'> = {
    async setPalette(paletteIdRaw, opt) {
      return run(() => {
        const store = beforeWrite();
        const custom = store.project.customThemes ?? [];
        const clipId = opt?.clipId ?? null;
        const scope: 'project' | 'clip' =
          opt?.scope === 'project' ? 'project' : opt?.scope === 'clip' ? 'clip' : clipId ? 'clip' : 'project';
        const paletteId =
          paletteIdRaw === null || paletteIdRaw === undefined || paletteIdRaw === ''
            ? null
            : String(paletteIdRaw);
        if (paletteId !== null && !isKnownTheme(paletteId, custom)) {
          throw new ControlFailure('not-found', tr('agent.typo.themeNotFound', { id: paletteId }), {
            validIds: themeIds(custom),
          });
        }
        if (scope === 'clip') {
          if (!clipId) {
            throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'clipId' }));
          }
          const found = store.findClip(clipId);
          if (!found) {
            throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: clipId }), { clipId });
          }
          const clip = found.clip;
          if (clip.kind === 'audio') {
            throw new ControlFailure('invalid-argument', tr('agent.clip.mediaOnly', { field: 'palette' }));
          }
          const changed = store.commit(label('set_palette'), (p) => {
            for (const track of p.tracks) {
              for (const c of track.clips) {
                if (c.id !== clipId) continue;
                if (c.kind === 'source' && c.source.type === 'text') {
                  if (paletteId) c.source.doc.theme = paletteId;
                  else delete c.source.doc.theme;
                } else if (c.kind === 'source' || c.kind === 'effect') {
                  if (paletteId) c.palette = paletteId;
                  else delete c.palette;
                }
                return;
              }
            }
          });
          const after = store.findClip(clipId)!.clip;
          return {
            changed,
            scope,
            paletteId: paletteId ?? null,
            clipId,
            palette: paletteViewOf(store.project, after),
          };
        }
        const changed = store.commit(label('set_palette'), (p) => {
          if (paletteId) p.typographyTheme = paletteId;
          else delete p.typographyTheme;
        });
        return {
          changed,
          scope,
          paletteId: paletteId ?? null,
          clipId: null,
          palette: paletteViewOf(store.project),
        };
      });
    },

    async savePalette(input) {
      return run(() => {
        const store = beforeWrite();
        if (!isRecord(input)) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'palette' }));
        }
        const inp = input as PaletteSaveInput;
        const custom = store.project.customThemes ?? [];
        const apply: 'project' | 'clip' | 'none' =
          inp.apply === 'none' ? 'none' : inp.apply === 'clip' ? 'clip' : inp.apply === 'project' ? 'project' : inp.clipId ? 'clip' : 'project';
        const clipId = typeof inp.clipId === 'string' && inp.clipId ? inp.clipId : null;
        if (apply === 'clip') {
          if (!clipId) throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'clipId' }));
        }
        const found = clipId ? store.findClip(clipId) : null;
        if (clipId && !found) {
          throw new ControlFailure('not-found', tr('agent.clip.notFound', { id: clipId }), { clipId });
        }
        if (found && found.clip.kind === 'audio' && apply === 'clip') {
          throw new ControlFailure('invalid-argument', tr('agent.clip.mediaOnly', { field: 'palette' }));
        }
        const existing = typeof inp.id === 'string' ? custom.find((t) => t.id === inp.id) : null;
        if (typeof inp.id === 'string' && !existing) {
          throw new ControlFailure('not-found', tr('agent.typo.themeNotFound', { id: inp.id }), {
            validIds: custom.map((t) => t.id),
          });
        }
        if (inp.base !== undefined && !isKnownTheme(String(inp.base), custom)) {
          throw new ControlFailure('not-found', tr('agent.typo.themeNotFound', { id: String(inp.base) }), {
            validIds: themeIds(custom),
          });
        }
        const base = existing
          ?? themeById(
            inp.base ?? (found ? privatePaletteIdOf(found.clip) : undefined) ?? store.project.typographyTheme,
            custom,
          );
        const colors = inp.colors === undefined ? { ...base.colors } : mergeThemeColors(base.colors, inp.colors);
        if (!colors) {
          throw new ControlFailure('invalid-argument', tr('agent.typo.badThemeColors'), {
            keys: [...PALETTE_ROLES, ...Object.keys(base.colors)],
          });
        }
        const name = (typeof inp.name === 'string' && inp.name.trim()) || existing?.name || paletteDisplayName(base);
        const description =
          inp.description !== undefined
            ? String(inp.description).trim().slice(0, 400) || undefined
            : existing?.description;
        const forked =
          existing != null &&
          apply === 'clip' &&
          clipId !== null &&
          textClipCountUsingTheme(store.project, existing.id, clipId) > 0;
        const theme = forked
          ? {
              id: newId(),
              name: `${name}${tr('rib.themeCopySuffix')}`,
              ...(description ? { description } : {}),
              colors,
            }
          : {
              id: existing?.id ?? newId(),
              name,
              ...(description ? { description } : {}),
              colors,
            };
        store.commit(label('save_palette'), (p) => {
          const list = Array.isArray(p.customThemes) ? [...p.customThemes] : [];
          const i = list.findIndex((t) => t.id === theme.id);
          if (i >= 0) list[i] = theme;
          else list.push(theme);
          p.customThemes = list;
          if (apply === 'project') {
            p.typographyTheme = theme.id;
          } else if (apply === 'clip' && clipId) {
            for (const track of p.tracks) {
              for (const c of track.clips) {
                if (c.id !== clipId) continue;
                if (c.kind === 'source' && c.source.type === 'text') c.source.doc.theme = theme.id;
                else if (c.kind === 'source' || c.kind === 'effect') c.palette = theme.id;
                return;
              }
            }
          }
        });
        return {
          theme: {
            id: theme.id,
            name: theme.name ?? theme.id,
            ...(theme.description ? { description: theme.description } : {}),
            colors: { ...theme.colors },
          },
          appliedTo: apply === 'none' ? null : apply === 'project' ? 'project' : clipId,
          forked,
        };
      });
    },

    async setDesignTokens(patch) {
      return run(() => {
        const store = beforeWrite();
        const current = projectDesignTokens(store.project);
        const next = mergeDesignTokens(current, patch);
        if (!next) {
          throw new ControlFailure('invalid-argument', tr('agent.args.notObject', { what: 'designTokens' }), {
            fields: ['typeScale{display,title,body,caption}', 'spacing{margin,gap}', 'motion{easing,accentDuration}', 'density'],
          });
        }
        if (designTokensEqual(current, next)) {
          return { changed: false, designTokens: current };
        }
        const changed = store.commit(label('set_design_tokens'), (p) => {
          p.designTokens = next;
        });
        return { changed, designTokens: next };
      });
    },
  };

  /* ------------------------------------------------------------ 范例库 */

  const demos: Pick<AgentControlPlane, 'demoSearch' | 'demoOpen' | 'demoClose'> = {
    async demoSearch(query) {
      return run(async () => {
        if (!ctx.demos) throw new ControlFailure('unsupported', tr('agent.demo.noHost'));
        return await ctx.demos.search(query ?? {});
      });
    },

    async demoOpen(id) {
      return run(async () => {
        if (!ctx.demos) throw new ControlFailure('unsupported', tr('agent.demo.noHost'));
        assertNoExport();
        return await ctx.demos.open(String(id ?? ''));
      });
    },

    async demoClose() {
      return run(async () => {
        if (!ctx.demos) throw new ControlFailure('unsupported', tr('agent.demo.noHost'));
        return await ctx.demos.close();
      });
    },
  };

  return {
    ...read,
    ...layout3d,
    ...write,
    ...view,
    ...io,
    ...projectActions,
    ...typography,
    ...plugins,
    ...paletteTools,
    ...demos,
    /*
     * 同步读闭包里的两个事务标志（没有 IO，所以不进 `read` 的 Promise 包装）。
     * 写栅栏用它判「父轮还在不在事务里」。
     */
    txState: () => ({ open: txOpen, owner: txOwner }),
  };
}
