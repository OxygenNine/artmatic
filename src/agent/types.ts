/**
 * types.ts — 控制平面的契约类型（方案：`docs/agent-control-plane.md` §3）。
 *
 * 这一层是 **agent 的唯一操作面**：读场景 / 写工程 / 出图 / 导出 / 排版 / 插件。
 * 它不 import `ui/` —— 运行期实例（当前工程的 `ProjectStore`、`Renderer`、
 * 素材仓、播放头、插件宿主）全部走注入的 `ControlContext`（见本文件末尾），
 * 与 `platform/` 的解耦是同一手法（AGENTS 硬约束 1.5）。
 *
 * ## 关于 `t` 的单位：秒（吸附到帧栅格）
 *
 * 方案 §9.3 把控制平面的 `t` 称作「帧号」，但同一条方案 §5.3 给的吸附公式
 * `round(t·fps)/fps`、以及引擎全链路的 `t`（`engine/clock.ts` 的
 * `timeOf(frame, fps) = frame/fps`、`Renderer.renderFrame(project, t)`）都说明
 * `t` 是**秒**。这里跟引擎与 §5.3 对齐：说错单位的代价是「agent 算出的反馈帧
 * 与导出帧不是同一帧」，而且**不报错**。
 *
 * 判据：**凡是要帧号的地方，字段名一律带 `Frame`**（`frameRange.from` /
 * `frameRange.to` / `frameStep`）；**`t` 永远是秒**。
 *
 * ## 关于返回值：统一 `{ ok, data } | { ok, error }`，不抛异常
 *
 * 异常跨传输层会丢掉类型（CDP 传过来是一句字符串），agent 拿不到可判别的
 * `code`。所以控制平面的每个方法都返回 `ControlResult`，`code` 是稳定的
 * 机器可读枚举，`message` 给人看。
 */

import type { Curve } from '../core/curve';
import type { DesignTokens } from '../core/design-tokens';
import type { MaskRef } from '../core/mask';
import type { BlendMode } from '../core/schema';
import type { SubtitleStyle } from '../core/subtitle';
import type { AlignAxis } from '../typography/geometry';
import type { FontInventory } from '../typography/font-inventory';
import type { LocalFontsSnapshot } from '../typography/local-fonts';
import type { UiContextSnapshot } from './context';
import type { PluginCheckResult } from './plugin-check';

/* ------------------------------------------------------------------ 结果 */

/**
 * 控制平面 API 版本。网关握手时校验主版本，不匹配就拒绝。
 *
 * v2（2026-10-18）：文本片段的 `source.doc` 从「整份文档」改成摘要
 * （`ClipTextSummary`），详情走 `getTypographyDoc`。这是读形状变更，旧客户端
 * 拿到的字段会变成 undefined。
 *
 * v3（2026-10-19）：场景快照多了 `sections`（段落标记），audio 片段多了
 * `fadeIn` / `fadeOut`。只加字段，但工程结构里多了一类用户可编辑的实体。
 *
 * v4（2026-10-21）：排版写入的返回形状从 `{ changed }` 改为回显改后的元素
 * （`element` / `elements`）；新增批量写、`typo_measure`、`only` 隔离渲染与
 * `sceneVersion` 读接口。
 *
 * v5（2026-11-06）：场景快照多了 `beatMarks`（手动节奏点 / 打点计时），
 * 并新增 `set_beat_marks` 写接口。
 *
 * v6（2026-11-30）：新增 `newProject` 写接口。外部客户端（MCP / CLI）冷启动时
 * 手上没有任何工程，而此前**没有任何方法能建一份** —— 除 `newProject` 之外
 * 每个写方法都会落在 `no-project` 上。
 *
 * v7（2026-12-06）：新增 `importMedia` 写接口。此前**没有任何方法把素材带进来**，
 * 于是外部客户端永远拿不到音频片段，`analyze_music` / `estimate_beat_grid` 这类
 * 音频工具全部不可达（症状是 `not-found` / `unsupported`，看起来像工具坏了）。
 */
export const CONTROL_API_VERSION = 8;

/**
 * 新建工程的初始值。缺省 = `core/demo-project.ts::createBlankProject()`。
 *
 * `demo` 给的是开箱 demo（六条视觉轨 + 程序生成的音乐），不是「空白 + 一点示例」：
 * 外部客户端看不到用户的工程，一份能直接改的舞台比一张白纸有用。
 */
export interface NewProjectSpec {
  name?: string;
  width?: number;
  height?: number;
  fps?: number;
  demo?: boolean;
}

/** `newProject` 的回执：只报「建成了什么」，场景本身走 `getScene`。 */
export interface OpenedProjectBrief {
  name: string;
  fps: number;
  resolution: { w: number; h: number };
  duration: number;
  tracks: number;
}

/**
 * 给模型看的**过程性笔记**（不是工程数据）。
 *
 * `note` = `<工程>/agent/project.md`（进度 / 色板 / 视觉约定 / 坑）；
 * `plan` = `<工程>/agent/plan.md`（当前任务的计划）。
 * 详解见 `project/agent-memo.ts`。
 */
export type AgentMemoKind = 'note' | 'plan';

export type ControlErrorCode =
  /** 参数形状不对 / 越界 / 枚举里没有这个 id。 */
  | 'invalid-argument'
  /** 引用的东西不存在（clipId / trackId / defId / pluginId）。 */
  | 'not-found'
  /** 这个对象做不到这件事（如给 solid 源设 generator 参数）。 */
  | 'unsupported'
  /** 落点被重叠策略拒收（`overlapBehavior: 'reject'`）。 */
  | 'conflict'
  /** 一份工程都没打开（关闭全部工程之后就是这个状态）。 */
  | 'no-project'
  /** 渲染服务还没装配好（预览 canvas 还没挂载）。 */
  | 'not-ready'
  /** 已经有一个导出在跑。 */
  | 'busy'
  /** 导出被 AbortSignal 取消。 */
  | 'cancelled'
  /** 写盘 / 执行代码需要用户确认（插件安装）。 */
  | 'needs-approval'
  /** 当前会话 Profile 不提供这个工具 / 片段类型 / 写入（极简模式）。 */
  | 'not-available'
  /** 兜底：不该发生。 */
  | 'internal';

export interface ControlError {
  code: ControlErrorCode;
  /** 给人看的一句话。 */
  message: string;
  /** 可选的机器可读细节（校验失败时的字段名、越界时的上下界等）。 */
  detail?: unknown;
}

export type ControlResult<T> = { ok: true; data: T } | { ok: false; error: ControlError };

export function ok<T>(data: T): ControlResult<T> {
  return { ok: true, data };
}

export function fail(code: ControlErrorCode, message: string, detail?: unknown): ControlResult<never> {
  return { ok: false, error: detail === undefined ? { code, message } : { code, message, detail } };
}

/** 控制平面内部抛这个，装配层统一转成 `ControlResult`。 */
export class ControlFailure extends Error {
  constructor(
    readonly code: ControlErrorCode,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'ControlFailure';
  }
}

/* -------------------------------------------------------------------- 读 */

export interface PaletteRoleColors {
  bg: string;
  ink: string;
  text: string;
  accent: string;
  muted: string;
}

/** 工程色板的读回摘要（`describe` / `get_scene` / `set_palette` 共用）。 */
export interface ScenePaletteView {
  id: string;
  name: string;
  builtin: boolean;
  description: string;
  roles: PaletteRoleColors;
}

export interface DescribeInfo {
  apiVersion: number;
  appVersion: string;
  schemaVersion: number;
  /** 帧率。`t` 的吸附栅格就是它。 */
  fps: number;
  resolution: { w: number; h: number };
  /** 秒。 */
  duration: number;
  /**
   * 界面此刻的**真实色值**（CSS 变量的求值结果）。
   *
   * 给它的理由只有一条：模型在没有色板时会自己发明配色，而「灾难配色」是它最常见的
   * 产出。这些值不是「建议色板」，是「用户此刻正在看的界面」—— 从它们出发至少不会
   * 撞色。缺席 = 宿主没有 UI（headless）。
   */
  look?: Record<string, string>;
  /** 当前工程色板（角色色值 + 来源）。 */
  palette?: ScenePaletteView;
  /** 当前工程 Design Token。 */
  designTokens?: DesignTokens;
}

export type SceneDetail = 'ids' | 'full';

/**
 * `read_skill` 的回执。
 *
 * `text` 是正文原文（读 `file` 时是那个文件的全文），`files` 是这份技能还带了
 * 哪些引用文件。
 */
export interface SkillView {
  name: string;
  description: string;
  text: string;
  /** 读引用文件时出现。 */
  file?: string;
  files: readonly string[];
}

export type ClipKind = 'source' | 'effect' | 'audio';

export type SourceType = 'video' | 'image' | 'algo' | 'text' | 'subtitle' | 'three' | 'layout' | 'solid';

/**
 * 文本片段的摘要（v2 起 `ClipSourceView` 里给的就是它）。
 *
 * 快照只给「有几个元素、画布多大、用什么配色」，详情由
 * `getTypographyDoc(clipId, detail)` 按需拉。
 *
 * @remarks
 * 整份 `TypographyDocument` 有元素、富文本 runs、动画、组合表。
 */
export interface ClipTextSummary {
  size: { w: number; h: number };
  /** 元素个数。 */
  elements: number;
  /** 配色方案 id（缺省 = 默认方案）。 */
  theme: string | null;
  /** 有没有元素带入场动画（给「这一帧会不会动」一个提示）。 */
  animated: boolean;
}

export type ClipSourceView =
  | { type: 'video'; assetId: string; srcIn: number; speed: number }
  | { type: 'image'; assetId: string }
  | { type: 'algo'; generator: string; params: Record<string, number | string> }
  | { type: 'text'; doc: ClipTextSummary }
  /**
   * three 片段。两种来源二选一：
   *  - 内联：`code` 原样给（它就是这一段的内容）。超过
   *    `THREE_CODE_SCENE_INLINE_MAX` 的代码只给 `codeChars` / `codeLines`，
   *    正文走 `three_view` / `three_grep`。
   *  - 引用：`ref` 给插件与程序名，不给代码。那段内容不属于这条片段，
   *    改它要走 `plugin_edit`。
   * 参数表住在代码里（`params()`），所以这里只带值，不带定义。
   */
  | {
      type: 'three';
      /** 内联且不超过内联阈值时才有。 */
      code?: string;
      /** 内联代码的字符数（超过内联阈值时才给）。 */
      codeChars?: number;
      /** 内联代码的行数（超过内联阈值时才给）。 */
      codeLines?: number;
      ref?: { plugin: string; name: string };
      params?: Record<string, number | string>;
    }
  /**
   * 字幕片段：一行文字 + 字符样式。读回的形状与 `set_params` 的写入端同构
   * （`text` + 样式键）。
   */
  | { type: 'subtitle'; text: string; style: SubtitleStyle }
  /**
   * 3D 草稿：**只给摘要**（元素数 / 名字 / 三角面数）。整份文档走
   * `layout3d_get`，那是它在 `layout3d` 工具集里的读入口。
   */
  | { type: 'layout'; nodes: number; meshes: number; generators: number; shapes: string[] }
  | { type: 'solid'; color: string };

export interface EffectInstanceView {
  instanceId: string;
  defId: string;
  enabled: boolean;
  values: Record<string, number | string>;
  /**
   * 外部蒙版引用（v19）。缺省 = 没接。形状与 `set_params({ mask })` 的入参同构。
   */
  mask?: MaskRef;
}

/** `detail: 'ids'` 的片段：只够在长工程里定位。 */
export interface ClipIdView {
  id: string;
  kind: ClipKind;
  label: string;
  /** 秒。 */
  start: number;
  /** 秒。 */
  end: number;
}

/** `detail: 'full'` 的片段。 */
export interface ClipView extends ClipIdView {
  fadeSec: number;
  /**
   * `t` 时刻是否命中这一段（含出画转场窗口）。
   *
   * 由控制平面算好给出。只反映几何与转场，不含轨道 `enabled`。轨道开关在
   * track 上给。转场窗口内两侧（出画片段与入画片段）都是 `true`：那一帧的
   * 画面确实由两张贴图共同决定。
   *
   * @remarks
   * 判断命中要处理转场窗口（`transitionAt` 必须在 span 过滤之前判，见
   * `engine/stack.ts`）。
   */
  active: boolean;
  /**
   * 片段级开关（`ClipBase.hidden`）。`true` = 这一段不产出任何东西（视觉片段
   * 不进画面、音频片段 / 视频内嵌音轨不出声），但仍在时间轴上：位置、时长、
   * 参数、关键帧全部保留。缺省 = 参与。
   *
   * 写回走 `set_clip_props({ hidden })`（读到的 true 能原样写回，硬约束 1.9 第 5 条）。
   * 与轨道 `enabled` 是 AND 关系。它管的是这一段，轨道管的是整层。
   */
  hidden?: boolean;
  /**
   * 片段私有色板 id（非排版画面片段）。文本片段的私有方案在 `source.doc.theme`，
   * 这里把两者统一成同一个可写按字段（文本片段读到的是 `doc.theme`）。
   * 缺省 = 继承工程色板。
   */
  palette?: string;
  source?: ClipSourceView;
  blend?: BlendMode;
  opacity?: number;
  transform?: { x: number; y: number; sx: number; sy: number; rot: number };
  fit?: 'contain' | 'cover' | 'stretch';
  /** 入场转场（v13）。无前片段时另一侧是全透明。 */
  transitionIn?: { defId: string; duration: number; values: Record<string, number> };
  transitionOut?: { defId: string; duration: number; values: Record<string, number> };
  /** 视频片段的内嵌音轨设置（v13）。缺省 = 有声、0 dB、不淡。 */
  audio?: { gainDb?: number; fadeIn?: number; fadeOut?: number; muted?: boolean };
  /** 视频片段分离出来的音频片段 id（v13）。 */
  linkedAudioId?: string;
  /** 音频片段的静态增益（dB，v13）。缺省 0。 */
  gainDb?: number;
  /** 音频片段的血缘：从哪个视频片段分离出来的（v13）。 */
  linkedVideoId?: string;
  /** 音频片段的锁定目标；非空 = 跟随该视频片段（v13）。 */
  lockedTo?: string;
  chain?: EffectInstanceView[];
  /**
   * 影响深度（只有特效片段有）：只作用于下方最近的 N 条**启用**视觉轨；
   * 0 / 缺省 = 下方全部。语义与边界规则见 `engine/stack.ts`。
   */
  affectDepth?: number;
  /** 绑定片段：链只作用在这个 source 片段的层上（与 `affectDepth` 互斥）。 */
  boundClipId?: string;
  /** 只给有键的曲线，不列出全部参数名。 */
  curves?: Record<string, Curve>;
  /** audio 片段独有的两个字段。 */
  assetId?: string;
  srcIn?: number;
  /** audio 片段的两段淡变（秒，v3）。缺省 = 0 = 不淡。 */
  fadeIn?: number;
  fadeOut?: number;
}

export interface TrackView {
  id: string;
  kind: 'visual' | 'audio';
  name: string;
  enabled: boolean;
  /**
   * 轨道静音（v15，仅视觉轨）：只关这条轨上视频片段的内嵌音轨，画面照常。
   * 视觉轨总是给这个键（缺省 false）；音频轨没有。
   */
  muted?: boolean;
  /**
   * z 序 = 视觉轨数 − 1 − 视觉轨下标。音频轨是 `null`。
   *
   * 由控制平面算好给出。
   */
  z: number | null;
  clips: ClipView[];
}

export interface TrackIdView {
  id: string;
  kind: 'visual' | 'audio';
  name: string;
  enabled: boolean;
  /** 见 `TrackView.muted`。 */
  muted?: boolean;
  z: number | null;
  clips: ClipIdView[];
}

/**
 * 段落标记（v3）。只给起点：这一段的结尾永远是下一段的起点
 * （最后一段到工程末尾）。与 `Section` 的存储一致，快照不另给 `end` 字段。
 */
export interface SceneSectionView {
  id: string;
  name: string;
  /** 秒。 */
  start: number;
  color?: string;
  /**
   * `'auto'` = 由 `analyze_music` 写入。缺省 = 用户手标。
   *
   * 重跑分析会换掉 auto 的段落，手标的一条都不会动。
   */
  source?: 'auto';
}

/**
 * 画面批注标记（v23，`Project.issues`）。
 *
 * `x` / `y` 是矩形中心、`w` / `h` 是尺寸，都归一化到画面（0..1，左上原点）。
 * 同时给 `rect` 的像素值；归一化坐标与像素矩形由同一矩形换算。
 */
export interface SceneIssueView {
  id: string;
  /** 秒。标记生效的第一帧。 */
  start: number;
  /** 秒。开区间的结尾（播放头落在 [start, end) 时预览才显示）。 */
  end: number;
  /** 秒。`end - start`，至少一帧。 */
  duration: number;
  /** `start` 所在帧号。 */
  frame: number;
  /** 覆盖的帧数（至少 1）。 */
  frames: number;
  /** 1 基序号，与界面上的「标记 N」、时间轴线一一对应。 */
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 像素矩形（左上角 + 宽高，相对工程分辨率）。 */
  rect: { x: number; y: number; w: number; h: number };
  color: string;
  note: string;
}

/**
 * 批注标记的写操作（`edit_issues`）。
 *
 * 一个工具带 `op`，返回值都是同一份列表。`start` 省略 = 当前播放头、
 * `end` 省略 = 起点 + 一帧；`x` / `y` / `w` / `h` 越界由写入端钳制。
 */
export type IssueOp =
  | {
      op: 'add';
      x: number;
      y: number;
      start?: number;
      end?: number;
      w?: number;
      h?: number;
      color?: string;
      note: string;
    }
  | {
      op: 'update';
      issueId: string;
      x?: number;
      y?: number;
      start?: number;
      end?: number;
      w?: number;
      h?: number;
      color?: string;
      note?: string;
    }
  | { op: 'remove'; issueId: string }
  | { op: 'clear' };

/** `edit_issues` 的读回：改后的完整列表（按时间升序）+ 是否真的改了。 */
export interface IssueEditView {
  changed: boolean;
  issues: SceneIssueView[];
}

/**
 * 段落的写操作（`edit_sections`）。
 *
 * 一个工具带 `op`，返回值都是同一份 sections 列表。
 *
 * @remarks
 * 一个工具带 `op` 而不是五个工具：参数几乎不重叠，返回值又都是同一份 sections
 * 列表。
 */
export type SectionOp =
  | { op: 'add'; start: number; name?: string }
  | { op: 'split'; sectionId: string; at: number }
  | { op: 'rename'; sectionId: string; name: string }
  | { op: 'remove'; sectionId: string }
  | { op: 'move'; sectionId: string; start: number };

/** `analyze_music` 的段落视图。时间与长度一律秒；能量 0..3 相对本曲。 */
export interface MusicSectionView {
  index: number;
  id: string;
  /** `'A'`..`'Z'`：重复结构。移调不算新段，换配器才算。 */
  letter: string;
  start: number;
  end: number;
  /** 1 基绝对小节号（与标尺读数一致）。 */
  startBar: number;
  bars: number;
  energy: number;
  /** 相对上一段的能量差（首段 0）。这是「该不该换视觉」的主要判据。 */
  dEnergy: number;
  rms: number;
  onsetDensity: number;
  band: { sub: number; bass: number; mid: number; high: number; air: number };
  brightness: number;
  noisiness: number;
  novelty: number;
  /**
   * 推断值。`'section'` = 没有更强的假设。对用户描述时表述为分析倾向。
   */
  role: import('../audio/structure').MusicRole;
  roleConfidence: number;
  cluster: number;
}

/** 逐小节的一行。`includeBars` 才给。 */
export interface MusicBarView {
  bar: number;
  /** 工程秒。 */
  t: number;
  energy: number;
  rms: number;
  /** 这一小节的 onset 个数。 */
  onsets: number;
  novelty: number;
}

/** `drop` 时刻（roleHint 判为 drop 的段落）。 */
export interface MusicDropView {
  sectionIndex: number;
  letter: string;
  start: number;
  startBar: number;
  energy: number;
  /** 该段能量最高的小节号。 */
  peakBar: number;
}

export interface AnalyzeMusicView {
  source: { clipId: string; assetId: string; assetName: string; start: number; srcIn: number; duration: number };
  grid: {
    bpm: number;
    offset: number;
    beatsPerBar: number;
    barSec: number;
    /** `default` = 估不出来，仍在用 120/0 的兜底网格（结构仍可用，卡点不可靠）。 */
    source: 'existing' | 'estimated' | 'default';
    confidence: number | null;
  };
  song: { durationSec: number; bars: number; startBar: number; endBar: number };
  sections: MusicSectionView[];
  drops: MusicDropView[];
  bars?: MusicBarView[];
  written: { added: number; replaced: number; removed: number; kept: number };
  /** 机器可读的降级说明（`gridUncertain` / `noStructure`）。 */
  warnings: string[];
}

export interface SceneSnapshot {
  /** 秒，已吸附到帧栅格。 */
  t: number;
  fps: number;
  resolution: { w: number; h: number };
  /** 秒。 */
  duration: number;
  beatGrid: { bpm: number; offset: number; beatsPerBar: number };
  seed: number;
  /** 当前工程色板（角色值 + 来源）。片段私有色板见 `ClipView.palette`。 */
  palette: ScenePaletteView;
  /** 工程 Design Token（字号阶梯 / 边距 / 缓动 / 强调时长 / 密度）。 */
  designTokens: DesignTokens;
  /** 按 `start` 排好序（与时间轴上的顺序一致）。 */
  sections: SceneSectionView[];
  /**
   * 手动节奏点（v5）：秒、升序、允许不等距。只用于时间轴吸附 / 显示。
   * `beatGrid` 仍是等距拍与音频特征的唯一来源。
   */
  beatMarks: number[];
  /**
   * 画面批注（v23）。两份快照都给；`ids` 视图也带完整注释。
   */
  issues: SceneIssueView[];
  tracks: TrackView[];
}

export interface SceneIdSnapshot {
  t: number;
  fps: number;
  resolution: { w: number; h: number };
  duration: number;
  beatGrid: { bpm: number; offset: number; beatsPerBar: number };
  seed: number;
  palette: ScenePaletteView;
  designTokens: DesignTokens;
  sections: SceneSectionView[];
  /** 见 `SceneSnapshot.beatMarks`。 */
  beatMarks: number[];
  /** 见 `SceneSnapshot.issues`。 */
  issues: SceneIssueView[];
  tracks: TrackIdView[];
}

/** 已打开的工程（等价 `window.__artmatic.projects()`）。 */
export interface OpenProjectView {
  name: string;
  dirty: boolean;
  active: boolean;
  view: string;
  saved: boolean;
  dir: string | null;
}

/* ------------------------------------------------------------ 范例库 */

/**
 * 范例条目索引（`get_capabilities().demos` 与 `demo_search` 的列）。
 *
 * 模型只信能力清单，所以目录里的每一条都必须出现在这里；`detail` 里的
 * description 是「内容说明 / 成立依据 / 可以参考什么 / 失效条件」。
 */
export interface DemoIndexEntry {
  id: string;
  title: string;
  description: string;
  when: string[];
  mood: string[];
  tags: string[];
  /** 配色口径（黑白控制变量 / 彩色）；缺省 = 未标注。 */
  palette?: 'mono' | 'color';
  kind: 'builtin' | 'user';
  /**
   * 解读范例的方法（单变量研究、Bad Case、黑白作为控制变量）。由范例库在
   * 索引与 `demo_open` 回执里统一附带，不依赖技能文件。
   */
  reading?: string[];
}

/** `demo_search` 的行：索引字段 + 封面取帧秒。 */
export interface DemoMetaView extends DemoIndexEntry {
  coverT: number;
}

export interface DemoSearchQuery {
  q?: string;
  when?: string;
  mood?: string;
  tags?: string[];
  palette?: string;
  page?: number;
}

/** 可用筛选值（规范词表）。模型先看它再填 when / mood / tags / palette。 */
export interface DemoFacetsView {
  when: string[];
  mood: string[];
  tags: string[];
  palette: string[];
}

export interface DemoSearchView {
  items: DemoMetaView[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  /** 全库可用筛选值（不随当前查询收窄）。 */
  facets: DemoFacetsView;
  /** 当前激活的沙盒 id（没有 = null）。 */
  active: string | null;
}

/** `demo_open` 的回执：条目 + 沙盒工程摘要。 */
export interface DemoOpenView extends DemoMetaView {
  active: string;
  sandbox: true;
  durationSec: number;
  fps: number;
  resolution: { w: number; h: number };
  tracks: number;
  clips: number;
}

/**
 * 范例库接缝（`src/demo/context.ts` 实现）。
 *
 * `open` 成功后，路由层把 `ControlContext` 的解析结果全部指向沙盒；
 * `close` 拆掉它并释放离屏渲染器。`src/agent/` 不直接 import `src/demo/`。
 */
export interface DemoControlSeam {
  /** 全部条目的索引（`get_capabilities().demos`）。 */
  index(): Promise<DemoMetaView[]>;
  search(query?: DemoSearchQuery): Promise<DemoSearchView>;
  open(id: string): Promise<DemoOpenView>;
  close(): Promise<{ closed: boolean; was: string | null }>;
  /** 当前激活的沙盒（没有 = null）。控制平面用它拒绝 home-only 工具。 */
  active(): { id: string; title: string } | null;
}

/* ------------------------------------------------------- 能力（参数化） */

/** `ids` 只给 id；`params` 额外给展示名与完整参数表。 */
export type CapabilityDetail = 'ids' | 'params';

export interface ParamOption {
  value: string;
  label: string;
}

/**
 * 一项参数的机器可读描述（从 `ParamDef` 序列化而来）。
 *
 * `visibleWhen` 这样的函数字段不序列化。
 *
 * @remarks
 * 函数字段过不了 JSON；参数描述只给「有哪些键、什么类型、取值范围」，不在客户端
 * 执行谓词。
 */
export interface ParamSchema {
  key: string;
  label: string;
  type: 'range' | 'select' | 'checkbox' | 'color' | 'bitmask' | 'pattern' | 'text' | 'asset';
  defaultValue: number | string;
  /** 只有 range 能打关键帧（`runtime.evalParams` 只对 range 走曲线）。 */
  curvable: boolean;
  /** 是否会被 `randomize_params` 改动。 */
  randomizable: boolean;
  min?: number;
  max?: number;
  step?: number;
  curve?: number;
  options?: ParamOption[];
  bits?: number;
  groups?: { label: string; bits: number; style: 'eca' | 'count' }[];
  presets?: { label: string; value: number }[];
  /** 分组键（展示元数据）。`asset` 型参数的值是 assetId，空串 = 未绑定。 */
  group?: string;
  accept?: 'image';
  editorSize?: number;
  mode?: '2d' | '1d';
  maxLength?: number;
  multiline?: boolean;
  placeholder?: string;
}

export interface GeneratorCapability {
  id: string;
  kind: string;
  name?: string;
  desc?: string;
  /** 浏览分组：分形 / 几何 / 物理 / 特殊（归档项不进全量清单）。 */
  group?: string;
  pluginId?: string | null;
  params?: ParamSchema[];
}

export interface EffectCapability {
  id: string;
  name?: string;
  desc?: string;
  /** 画面意图；`other` = 未声明意图的插件特效。 */
  intent?: string;
  pluginId?: string | null;
  params?: ParamSchema[];
  /** 结构标记：特效的历史 / pre-pass 数 / 蒙版支持。 */
  flags?: {
    feedback: boolean;
    prePasses: number;
    stateful: boolean;
    hdrFeedback: boolean;
    opaqueOutput: boolean;
    /**
     * 外部蒙版的用法：`'composite'`（缺省，链上 `mix(输入, 输出, mask)`）或
     * `'input'`（特效自己把 `u_mask` 当输入）。**所有特效都接受 `set_params({ mask })`**。
     */
    mask: 'composite' | 'input';
  };
}

export interface TransitionParamSchema {
  key: string;
  label: string;
  type: 'range' | 'checkbox';
  min?: number;
  max?: number;
  step?: number;
  defaultValue: number;
}

export interface IntentCapability {
  id: string;
  label: string;
  desc?: string;
  count: number;
}

export interface TransitionCapability {
  id: string;
  name?: string;
  desc?: string;
  /** 画面意图；`other` = 未归类。 */
  intent?: string;
  author?: string;
  license?: string;
  params?: TransitionParamSchema[];
}

export interface UndoState {
  canUndo: boolean;
  canRedo: boolean;
}

/**
 * 联网检索的**出处**：一条 = 一次 `web_search` / `web_fetch` 真的碰到的页面。
 *
 * 它不进模型的上下文（模型看到的是工具结果里的 JSON），只走 UI 与历史 ——
 * 用途只有一个：让用户看出「这一句话是查来的，查的是这几篇」。所以：
 * - `kind` 区分「在搜索结果里出现过」与「这一页被真正读过」；
 * - 只留标题 + URL，不留正文（正文已经在 `text` 里，再存一份就是双份体积）。
 */
export interface ToolSource {
  title: string;
  url: string;
  kind: 'search' | 'fetch';
}

export interface Capabilities {
  /** 当前会话的 Agent Profile（`minimal` 时清单已按 Profile 裁剪）。 */
  profile?: 'full' | 'minimal';
  generators: GeneratorCapability[];
  effects: EffectCapability[];
  transitions: TransitionCapability[];
  /** 分组表：模型按画面意图选组，再用拼图工具取组内候选。 */
  intents: {
    effects: IntentCapability[];
    transitions: IntentCapability[];
    generators: IntentCapability[];
  };
  blendModes: BlendMode[];
  fits: ('contain' | 'cover' | 'stretch')[];
  curveModes: ('keyframe' | 'impulse' | 'follower')[];
  sourceTypes: SourceType[];
  /**
   * 别名 → 合法 id（`def-aliases.ts`）。三张表都是「写哪一个都能被认」：
   * 显示名（中文）与常见同义词都收，id 本身仍然合法且优先。
   *
   * 少了它，模型拿着「辉光」「老电视」这类词只能自己猜英文 id，而猜错的
   * 代价是 `not-found`（写入侧）或一层静默不出的画面（工程里已存的错 id）。
   */
  defAliases: {
    effects: Record<string, string>;
    generators: Record<string, string>;
    transitions: Record<string, string>;
  };
  /**
   * 已安装插件声明的面板与动作（manifest v3）。
   *
   * 由控制平面在返回前合并（模块级的 `getCapabilities` 拿不到插件宿主）。
   */
  plugins?: PluginUiCapability[];
  /**
   * 范例库索引（`src/demo/`）。由控制平面合并（目录来自 import.meta.glob，
   * 模块级能力表不认识它）。模型用 id 走 `demo_open` 前先在这里确认存在。
   */
  demos?: DemoMetaView[];
  /**
   * 工程色板库（v0.4.1）：角色表 + 当前工程色板 + 内置/自定义方案与 Agent 描述。
   * 由控制平面合并（自定义方案住在工程里，模块级缓存取不到）。
   */
  palette?: PaletteCapabilities;
  /**
   * 3D 草稿（`layout3d` 工具集）。**只列形状 id 与参数键**，取值域与默认值走
   * `layout3d_read({ detail:'shapes' })` —— 清单是「有什么」，那一份是「怎么填」。
   * 默认不公布那三个工具（见 `mcp/toolsets.mjs`），但这里的目录一直在。
   */
  layout3d?: {
    shapes: Record<string, string[]>;
    /** 生成器 id → 参数键（挂在形状下面，`op:'generator'`）。 */
    generators: Record<string, string[]>;
    /**
     * 元素式光源（`op:'addLight'`，改参数走 `update.light`）。
     *
     * 与 `scene.sun` / `scene.ambient` 是两层：那两盏是全局氛围，这里的光源有
     * **位置**（点光按距离平方衰减、聚光成锥、平行光按元素朝向打）。
     */
    lights: {
      types: string[];
      fields: Record<string, { type: string; min?: number; max?: number }>;
      defaults: Record<string, Record<string, number | string>>;
      units: Record<string, string>;
    };
    ops: string[];
    boolOps: string[];
    units: { transform: string; camera: string; material: string; lighting: string; generators: string; mesh: string };
  };
  /**
   * 跨子系统能力的形状说明（v13）：转场有入场与出场、视频自带声音、增益的
   * 单位是 dB。
   */
  features: {
    transitions: { sides: ('in' | 'out')[]; transparentSide: boolean; shadowedBy: 'out' };
    videoPreclip: { ranges: true; frameAccurate: true; activeRange: true };
    videoAudio: {
      embeddedByDefault: true;
      detachToTrack: true;
      linkLock: true;
      gainDb: [number, number];
      fades: true;
      /** v15：片段级静音（`set_clip_audio.muted`）。 */
      muted: true;
      /** v15：轨道级静音（`set_track.muted`），只对视觉轨有意义。 */
      trackMute: 'visual tracks only';
    };
    /**
     * 片段级开关（`ClipBase.hidden`）。它**不删片段、不动几何**：位置 / 时长 /
     * 参数 / 关键帧都留着，只是这一帧不产出画面与声音。与轨道 `enabled` 是 AND。
     */
    clipVisibility: {
      field: 'hidden';
      appliesTo: readonly ClipKind[];
      keepsSpan: true;
      trackFlagIsAnd: true;
    };
    /**
     * 视频变速（v14）。`set_clip_props({ speed })` 改常速、保持片段长度；
     * 曲线（`set_curve` 的 `speed`）可以取负 = 倒放。
     */
    videoSpeed: {
      staticField: 'source.speed';
      curveKey: 'speed';
      range: [number, number];
      negativeSpeed: 'curve-only';
      keepsClipLength: true;
      shrinksWhenSourceShort: true;
    };
    /**
     * 字幕（v24）：一行文字 + 字符样式，与排版文档不同，没有 doc，也没有子界面。
     * 全部参数走 `set_params({ target: 'source' })`。`refHeight` 是样式里 px 的
     * 参考画布高度（渲染时按实际高度等比缩放）。
     */
    subtitle: {
      sourceType: 'subtitle';
      refHeight: number;
      textMax: number;
      /** 键 / 类型 / 范围 / 枚举域；`text` 也在表里。 */
      style: {
        key: string;
        type: 'text' | 'font' | 'select' | 'range' | 'color' | 'checkbox';
        min?: number;
        max?: number;
        step?: number;
        options?: string[];
      }[];
      noSubEditor: true;
    };
    /**
     * 外部蒙版（v19）。`set_params({ mask })` 绑到**特效实例**上，每个特效都接受；
     * `kind: 'clip'` 读另一个片段这一帧的整帧层（含它的绑定特效链，不含混合 /
     * 不透明度），`kind: 'asset'` 读图片素材。
     */
    /**
     * 手动节奏点（v5，打点计时）：逐个秒数，只供吸附与显示；BPM / offset /
     * 拍号仍只由 `set_project.beatGrid` 管，`set_beat_marks` 不会改变任何音频特征。
     */
    beatMarks: {
      entity: 'Project.beatMarks';
      unit: 'seconds';
      sorted: true;
      uniform: false;
      snappedByTimeline: true;
      changesBeatGrid: false;
    };
    /**
     * 画面批注（v23，Issues）。`edit_issues` 写、`get_scene.issues` 读。
     * 不进渲染：它不改变任何一帧的像素，只是「用户觉得哪里有问题」的坐标系。
     */
    issues: {
      entity: 'Project.issues';
      readVia: 'get_scene.issues';
      writeVia: 'edit_issues';
      /** 写回形状：中心 + 尺寸归一化，`start` / `end` 秒、`color` #rrggbb。 */
      shape: string;
      /** `get_scene.issues[].rect` 是同一矩形的像素值。 */
      pixelRect: string;
      /** 预览只在这个区间里显示标记。 */
      visibility: string;
      defaultSize: number;
      minSize: number;
      /** 时间段下限（一帧），写成人类可读的一句话。 */
      minDuration: string;
      maxNoteChars: number;
      palette: string[];
      renders: false;
      timeline: string;
    };
    /**
     * 笔记 / 计划（过程，不是工程数据）。改它不动工程、不进撤销、不进 `.artmatic` 包。
     * 模型最容易猜错的两条：①它们不是工程字段；②`plan.md` 的 `- [ ]` / `- [x]`
     * 清单是定时提醒与用户面板唯一认得的形状。
     */
    memos: {
      note: {
        path: 'agent/project.md';
        readVia: 'note_read';
        writeVia: 'note_write';
        maxChars: number;
        sections: string[];
        injected: string;
      };
      plan: {
        path: 'agent/plan.md';
        readVia: 'plan_read';
        writeVia: 'plan_write';
        maxChars: number;
        checklist: string;
        /** `## Shots` 的结构化分镜：标题时间范围 + 六个字段行。 */
        shots: string;
        /** 预览上的当前镜头卡（可编辑、可在预览工具条开关）。 */
        preview: string;
        editableByUser: true;
      };
      affectsProject: false;
    };
    mask: {
      inputKey: 'mask';
      kinds: ['clip', 'asset', 'none'];
      /** 通道顺序就是 `MaskChannel` 的规范顺序（也是 shader 的 `u_channel`）。 */
      channels: ('luma' | 'alpha' | 'r' | 'g' | 'b')[];
      /** 可选 `invert:true` 的语义（取反所选通道）。 */
      invert: string;
      maxDepth: number;
      cycleRejected: true;
      /** `composite` = 链上混回（缺省，所有特效）；`input` = 特效自己解释。 */
      modes: ('composite' | 'input')[];
      defaultMode: 'composite';
      /** 写回形状：`{ kind, clipId | assetId, channel, invert? }`，或 `null` = 没有。 */
      shape: string;
    };
    /**
     * 调制（v20）。`bind_modulator` 在参数层叠加一条表达式，与关键帧曲线共存
     * （曲线先给值，再逐个槽作用）。
     *   ① 调制器是工程级的（一份定义驱动多条片段），不是片段字段；
     *   ② `add` 的增益是参数自己的单位，`mul` 的增益是 0..1 的混合系数；
     *   ③ 表达式是闭式的（只依赖 t / beat / 种子），没有跨帧递推。
     */
    modulation: {
      entity: 'Project.modulators';
      scope: 'project';
      /** 表达式词汇表（名字 + 参数个数）。 */
      funcs: { name: string; arity: number }[];
      modes: ('add' | 'mul')[];
      /** 槽的写回形状。 */
      shape: string;
      /** 槽的默认增益（`bind_modulator` 省略 gain 时）。 */
      defaultGain: number;
      maxModulators: number;
      /** 成环时的求值结果（不是报错：写入口挡环，求值路径只兜底）。 */
      cycleValue: 0;
    };
    /**
     * 粒子（v21，`gpu-sim`）。
     *   ① `asset` 型参数的值是 assetId 字符串，空串 = 解绑，不收视频；
     *   ② `rate` 是模拟步/秒，不是发射速率；`life` 是秒；
     *   ③ 预设名只能从 `presets` 取。
     */
    particles: {
      generator: 'particles';
      kinds: string[];
      presets: string[];
      assetParams: string[];
      assetAccept: 'image';
      assetEmptyValue: '';
      channels: ('luma' | 'alpha')[];
      groups: string[];
      units: Record<string, string>;
      /** 预设不整表替换，只改它声明过的键。 */
      presetMerge: 'overlay';
      /** 粒子数上限由 `core/capacity.ts` 按机器派生，超出会被夹取。 */
      maxParticlesFrom: 'capacity';
    };
    /**
     * 流体（`gpu-sim` 的第二个使用者）。
     *   ① `rate` 是模拟步/秒，不是注入速度；`force` 的单位是「域高度/秒」；
     *   ② `simRes` 是 16:9 域的高度，不是输出分辨率；
     *   ③ `stateParams` 里的键改了会从第 0 步重放模拟（它们写进 dye / velocity），
     *      `volatileParams` 只在渲染侧读取；
     *   ④ `maskAsset` 是 assetId 字符串，空串 = 解绑，只收静态图片。
     */
    fluid: {
      generator: 'fluid';
      kinds: string[];
      assetParams: string[];
      assetAccept: 'image';
      assetEmptyValue: '';
      channels: ('luma' | 'alpha')[];
      motions: string[];
      simResOptions: string[];
      units: Record<string, string>;
      /** 改这些键会重放（构造哈希的一部分）。 */
      stateParams: string[];
      /** 改这些键不重放（只在出图那一侧读）。 */
      volatileParams: string[];
    };
    /**
     * three 片段（实验）：唯一一种内容即代码的源，没有参数（改画面只能改代码）；
     * 不承诺逐帧一致（导出与预览可能不同，代码里用 `Math.random()` 就会）；
     * 不能 import、没有素材与 addon（只有 `THREE` 本体）。
     */
    three: {
      entity: 'SourceClip.source = { type: "three", code }';
      writeVia: string;
      readVia: string;
      /** 完整契约（含一段能直接跑的例子）。 */
      contract: string;
      limits: { maxChars: number; noImports: true; noAssets: true; noAddons: true };
      determinism: string;
      /** 参数表住在代码里（`params()`），值走 `set_params`（`target:'source'`）。 */
      params: {
        declaredBy: 'params()';
        shape: string;
        types: string[];
        writeVia: string;
        readVia: string;
        /**
         * 哪些参数能打关键帧（曲线键 = 参数键，与算法参数同一个 `clip.curves`
         * 空间）。`rebuild:true` 的除外：它们每帧变就等于每帧重建场景。
         */
        keyframable: string;
        /** 参数面板由 `params()` 驱动。代码里没声明就没有对应控件。 */
        uiEditable: boolean;
        /** `controls(params)` 的画面控件协议说明。 */
        controls?: string;
      };
    };
    /**
     * 媒体导入（v7）。把一份素材带进工程，**顺带建一条片段** —— 之后才有得分析：
     * `analyze_music` / `estimate_beat_grid` 要的是音频片段，不是素材。
     *
     * 来源两种：`url`（http/https）与 `path`（本机绝对路径）。`path` 只在能读盘的
     * 那一侧成立：桌面壳（渲染进程有 `platform.readFileAt`，仍受主进程允许集合
     * 约束）与 MCP 网关（node 直接读，再把字节带进页面）。
     */
    mediaImport: {
      kinds: ('audio' | 'image' | 'video')[];
      sources: ('url' | 'path')[];
      /** 落成素材之后是否默认建片段。 */
      createsClip: true;
      /** 单份上限（字节）；超过按 `invalid-argument` 拒绝，不悄悄截断。 */
      maxBytes: number;
      /** 同内容（指纹相同）再次导入复用已有素材，不会多出一份。 */
      dedupes: true;
    };
  };
}

/* ------------------------------------------------------------ 排版能力 */

export interface TypographyGeneratorCapability {
  id: string;
  group: string;
  name: string;
  defaultSeed: number;
  aspect?: number;
  params: ParamSchema[];
  /**
   * 这个生成器无法从参数表得出的语义（单位 / 夹取 / 覆盖关系）。
   * 只给非显然的那几条。
   */
  notes?: string;
}

export interface TypographyCapabilities {
  /** 全部 `ShapeKind`。 */
  shapeKinds: string[];
  /** 每种图形支持哪些专属参数（圆角 / 边数 / 谷半径 / 壁厚 / 角度 / 四角半径）。 */
  shapeParams: Record<
    string,
    {
      radius: boolean;
      sides: boolean;
      waist: boolean;
      inner: boolean;
      angle: boolean;
      corners: boolean;
    }
  >;
  /**
   * 单位与语义。参数表只给键 / 区间 / 默认值，不给「这个 0.1 是比例还是
   * 100px 里的百分比」。
   */
  units: {
    frame: string;
    /** 画幅（`doc.size`）与 `typo_set_canvas_size` 的 `scaleContent` 语义。 */
    canvas: string;
    /** 分组底板：`padding` / `radius` 是 px，填充与边框是 Paint / Stroke。 */
    groupBox: string;
    shapeRadius: string;
    /** `corner-rect` 的四角半径（4 个 px 值，顺序 = 左上 / 右上 / 右下 / 左下）。 */
    shapeCorners: string;
    shapeInner: string;
    shapeSides: string;
    shapeWaist: string;
    shapeAngle: string;
    generator: string;
    /** 文字的排印参数单位（letterSpacing / lineHeight / stroke 宽度 …）。 */
    text: string;
    /** 颜料的坐标单位（渐变的 angle、纹理的 scale / thickness）。 */
    paint: string;
    /** 手写路径的坐标系（`path` / `pathUnit`：0..100 authored 还是元素像素盒）。 */
    shapePath: string;
    /** 镜头（`typo_set_camera`）：单位、影响范围、以及它不改变图层矩形。 */
    camera: string;
    /** 镜头关键帧（`typo_set_camera_animation`）：通道、关键帧形状、覆盖语义。 */
    cameraTracks: string;
    /** 元素景深 `depth`（0..1）：谁会被镜头影响、0 与 1 分别是什么。 */
    depth: string;
    /** 元素级 3D 的单位与变换顺序（`transform3d`）。 */
    transform3d: string;
    /** agent 造元素时的默认值（透明填充 / 无描边 / 无动画）。 */
    defaults: string;
    /** `typo_layout`：margin 单位、哪些 op 接受它、缺省值公式。 */
    layout: string;
  };
  /**
   * 图片元素的效果与图形的图片填充。
   *
   * 滤镜 / 曲线的形状必须写在这里；形状不符会被 `coerceImageFilter` 整条丢掉。
   */
  images: {
    /** 色彩校正各键的区间（`adjust`）。 */
    adjust: Record<string, string>;
    /** 重新着色的形状（两色 + 强度；颜色 #rrggbb）。 */
    recolor: string;
    /** 图片边框（画在图内，不改元素框）。 */
    border: string;
    /** 滤镜：形状 + 全部可用 id。 */
    filter: { form: string; ids: string[] };
    /** 抠像（色键）：形状、颜色格式与 null 清除语义。 */
    key: string;
    /** 四角透视：坐标空间、null 清除与退化四边形拒绝。 */
    quad: string;
    /** 裁剪窗的定义与设置比例时同时改 `fit` 的副作用。 */
    crop: string;
    /** 图形的图片填充（「裁剪为形状」）。 */
    imageFill: string;
    /** 图片几何工具（`typo_image_op`）：裁剪比例 / 恢复整图 / 拖拽裁剪框 / 裁剪为形状 / 对齐画布。 */
    geometry: string;
  };
  /**
   * Lucide 图标（`typo_search_icons` / `typo_add_icons`）。
   *
   * 名字是 kebab-case 的英文；模型必须靠 `search` 先查再用 —— 图标名不会出现在
   * 任何别的清单里。
   */
  icons: {
    /** 插入工具名。 */
    tool: string;
    /** 搜索工具与它的查询语义（多词 AND / 空查询列全量 / 中文查询返回空）。 */
    search: string;
    /** 「元素名 = 图标名」这条约定，以及它是读回图标身份的唯一方式。 */
    naming: string;
    /** 默认外观（无填充 + 等比描边）与「不要给实心填充」的理由。 */
    defaults: string;
    /** 单图标 / 多图标的落点与 `frame` 的生效条件。 */
    layout: string;
  };
  /**
   * 元素动画（CSS 动画系统，预览与导出同一条求值路径）。
   */
  animations: {
    presets: { id: string; duration: number; easing: string; params?: Record<string, number> }[];
    /**
     * 结构化轨道：一条动画一个属性、关键帧存相对片段起点的绝对秒。`t` 不是 0..1。
     */
    tracks: {
      form: string;
      prop: string;
      /** 作用层：`content`（缺省，只动内容）/ `box`（整个元素框，含文本框底板与边框）。 */
      target: string;
      channels: { id: string; unit: string; identity: number }[];
      keys: { t: string; v: string; ease: string; color: string };
      derived: string;
      valueGate: string;
    };
    easings: string[];
    directions: string[];
    fills: string[];
    /** 关键帧输入支持的属性（`keys[].*`）。 */
    keyProps: string[];
    /** 一次动画最多几条关键帧。 */
    maxKeys: number;
    /**
     * 自定义 CSS（`animation.css`）：编辑器「自定义动画」弹窗的同一套语法。
     * `keys[]` 表达不了的动作（三维旋转 / clip-path / 背景位移 …）走这条。
     */
    customCss: {
      /** 字段名（`typo_set_animation({ animation: { css } })`）。 */
      field: string;
      /** 合法的写法。 */
      forms: string[];
      /** 会被拒绝的东西（以及为什么）。 */
      rejects: string;
      /** 任何可动的 CSS 属性都能写。 */
      anyProperty: string;
    };
    /** `typo_set_animation` 的 `at` / `keys[].at` 单位说明。 */
    note: string;
  };
  /**
   * 格式刷 / 动画刷（`typo_copy_style`）。跨元素的操作。
   */
  styleCopy: {
    /** 工具签名。 */
    tool: string;
    /** 两种模式各刷什么。 */
    what: string[];
    /** 跨种类怎么落（图形的 fill ↔ 文本框的 boxFill）。 */
    mapping: string;
    /** 目标没有的字段怎么办。 */
    skips: string;
    /** 有意不搬的东西。 */
    notCopied: string;
  };
  /**
   * 手绘风格（`typo_hand_drawn`）：把图形轮廓改成平滑的随机崎岖。
   *
   * 一次性几何改写，不是可回退的参数 —— 产物是烘焙后的 `shape:"svg"`。
   */
  handDrawn: {
    /** 工具签名与参数。 */
    tool: string;
    /** 改写了什么、哪些字段被保留 / 清掉。 */
    what: string;
    /** amplitude / wavelength / seed 的单位与默认值。 */
    units: string;
    /** 洞（圆环 / 方框 / 字形）为什么不会被抖穿。 */
    holes: string;
    /** 重复调用的语义，以及哪些元素会被跳过。 */
    repeat: string;
  };
  /**
   * 文档级脚本（每帧求值）。`ctx` 的形状在此给出。
   */
  scripts: {
    /** 写入字段（`typo_set_scripts({ scripts })` 里每条脚本的字段）。 */
    fields: string[];
    /** 代码形式（函数体 / 同步）。 */
    form: string;
    /** `ctx` 上的只读字段与单位。 */
    context: Record<string, string>;
    /** `ctx.el(id)` 返回的句柄方法。 */
    element: Record<string, string>;
    /** `ctx.chars(elId)` 返回的逐字句柄。 */
    chars: Record<string, string>;
    /** 纯函数助手。 */
    helpers: Record<string, string>;
    /** 结构预处理声明与它带来的副作用。 */
    needs: Record<string, string>;
    limits: {
      maxScripts: number;
      maxCodeChars: number;
      maxTotalCodeChars: number;
      maxWritesPerFrame: number;
      softMs: number;
      hardMs: number;
    };
    /** 内置模板（id + 展示名 + 需要的结构）。 */
    templates: { id: string; name: string; needs: string[] }[];
    /** 总开关默认关。 */
    running: string;
    /** 确定性 / 无状态 / 禁止项。 */
    rules: string;
  };
  /** 程序化 SVG 生成器（22 个）。 */
  generators: TypographyGeneratorCapability[];
  themes: {
    id: string;
    name: string;
    builtin: boolean;
    description: string;
    roles: PaletteRoleColors;
    colors: Record<string, string>;
  }[];
  /**
   * 配色方案的槽位键（`lt1` / `dk1` / `lt2` / `dk2` / `accent1..6`，顺序即
   * 取色卡列序）。`typo_save_theme({ colors })` 只认这些键。
   */
  themeSlots: string[];
  /** 色板语义角色与它们对应的槽位（`bg → lt1` 等）。 */
  paletteRoles: string[];
  paletteRoleSlots: Record<string, string>;
  defaultFontFamily: string;
  /**
   * 字体三档清单（内置 / 平台预装校验后 / 本机用户自装）+ 角色推荐 + 可移植性说明。
   * 模型从这里主动挑字体，不靠猜族名；检查某个族是否真的存在走 `typo_measure`
   * 的 `fontResolved` 与 `font_sheet`。
   */
  fonts: FontInventory;
  paintKinds: ('none' | 'solid' | 'linear' | 'radial' | 'texture')[];
  texturePatterns: string[];
  mixBlends: string[];
  imageFits: ('fill' | 'contain' | 'cover' | 'none')[];
  textAligns: ('left' | 'center' | 'right' | 'justify')[];
  textVAligns: ('top' | 'middle' | 'bottom')[];
  strokeStyles: ('solid' | 'dashed' | 'dotted')[];
  layoutOps: string[];
  alignAxes: AlignAxis[];
}

/**
 * `get_typography_capabilities` 的分段读取参数。
 *
 * 完整清单 58k+ 字符，超过工具结果 20k 的截断线（会从某个 generator 参数
 * 中间剪断，留下非法 JSON）。所以缺省返回 `TypographyCapabilitiesIndex`
 * （各段的键与字数），模型按需用 `sections` 取段；`generatorIds` 再过滤
 * 最大的 generators 段。
 */
export interface TypographyCapabilitiesQuery {
  /** 顶层段键（省略 = 返回索引）。 */
  sections?: string[];
  /** 只保留这些 SVG generator id（仅作用于 generators 段）。 */
  generatorIds?: string[];
}

/** 无 `sections` 时的索引：让模型先知道有哪些段、各有多大。 */
export interface TypographyCapabilitiesIndex {
  index: true;
  totalChars: number;
  sections: { key: string; chars: number }[];
  note: string;
}

export type TypographyCapabilitiesView =
  | TypographyCapabilities
  | Partial<TypographyCapabilities>
  | TypographyCapabilitiesIndex;

/* --------------------------------------------------------------- 排版视图 */

export interface TypographyElementView {
  id: string;
  kind: 'text' | 'shape' | 'image';
  name: string;
  frame: { x: number; y: number; w: number; h: number; rot: number };
  blend: string;
  opacity: number;
  visible: boolean;
  locked: boolean;
  groupId?: string;
  /** 镜头景深（0..1）。缺省 = 不吃镜头。只在 `doc.camera` 存在时有意义。 */
  depth?: number;
  /** 元素级 3D（缺省 = 没有）。与 `frame.rot` 复合，见 typography/document.ts。 */
  transform3d?: unknown;
  /** text */
  text?: string;
  /** 行内富文本：`[{ text, style? }]`，style 的键见 `SPAN_STYLE_KEYS`。只在有覆盖时回显。 */
  runs?: unknown;
  style?: Record<string, unknown>;
  /** true = 宽固定、高随内容（文本框的默认行为）。 */
  autoHeight?: boolean;
  fill?: unknown;
  boxFill?: unknown;
  boxStroke?: unknown;
  /** 字形描边（-webkit-text-stroke）：{ color, width }。 */
  glyphStroke?: unknown;
  /** shape */
  shape?: string;
  /** 手写路径（只在没有 `gen` 时回显：生成器的 path 可由参数复现）。 */
  path?: string;
  /** `'px'` = 路径写在元素自己的像素盒里（文本转路径的产物）。缺省 = 0..100。 */
  pathUnit?: 'px';
  clipFrame?: boolean;
  stroke?: unknown;
  radius?: number;
  sides?: number;
  waist?: number;
  inner?: number;
  angle?: number;
  evenOdd?: boolean;
  gen?: { id: string; seed: number; params: Record<string, number | string> };
  /** image */
  assetId?: string;
  fit?: string;
  crop?: unknown;
  /** 抠像（`{ color, tolerance, softness, spill }`）与四角（`{ tl,tr,br,bl }`）。 */
  key?: unknown;
  quad?: unknown;
  /** 入场动画的完整描述（预设 / 关键帧 / 自定义 CSS + 时序）。 */
  animations?: Record<string, unknown>[];
}

export interface TypographyGroupView {
  id: string;
  name: string;
  fill: unknown;
  stroke: unknown;
  radius: number;
  padding: number;
}

export interface TypographyDocView {
  clipId: string;
  size: { w: number; h: number };
  background: unknown;
  theme: string | null;
  /** 文档镜头。**恒等时省略**（与读回形状一致：省略 = 复位到没有镜头）。 */
  camera?: { x: number; y: number; zoom: number; rot: number };
  elements: TypographyElementView[];
  groups: TypographyGroupView[];
  fonts: { family: string; format: string }[];
}

/** `detail: 'ids'` 的排版文档：只够定位元素。 */
export interface TypographyDocIdView {
  clipId: string;
  size: { w: number; h: number };
  theme: string | null;
  /** 文档镜头（恒等时省略）。`ids` 视图也给。 */
  camera?: { x: number; y: number; zoom: number; rot: number };
  elements: {
    id: string;
    kind: 'text' | 'shape' | 'image';
    name: string;
    frame: TypographyFrame;
    /** 镜头景深（0..1，只在非 0 时给）。 */
    depth?: number;
  }[];
}

/** 一次批量更新的条目。 */
export interface TypographyElementUpdate {
  elementId: string;
  patch: TypographyElementPatch;
}

/**
 * `typo_measure` 的读数。没有 DOM 时 `estimated` 为 true，此时只用于发现
 * 「明显溢出」，不用于像素级对齐。
 */
export interface TypographyMeasure {
  clipId: string;
  size: { w: number; h: number };
  elements: {
    id: string;
    kind: 'text' | 'shape' | 'image';
    name: string;
    frame: TypographyFrame;
    visible: boolean;
    locked: boolean;
    text?: {
      chars: number;
      lines: number;
      contentHeight: number;
      contentWidth: number;
      overflowY: number;
      overflowX: number;
      estimated: boolean;
    };
    /** 超出画布的像素数（正值 = 越界多少）。 */
    outside?: { left: number; top: number; right: number; bottom: number };
  }[];
  /** 相交元素对，按面积从大到小（最多 50 对；按**未旋转**框算）。 */
  overlaps: {
    a: string;
    b: string;
    area: number;
    rect: { x: number; y: number; w: number; h: number };
    textOverlap: boolean;
  }[];
  summary: {
    elements: number;
    texts: number;
    textOverflow: string[];
    outside: string[];
    overlapPairs: number;
    rotated: number;
  };
}

/**
 * 隔离渲染：只让这几层可见（工程本身不改）。
 *
 * 数组表示同时看这几层。隔离把所有未列出的视觉轨关掉，包括特效轨；用于看某一层
 * 自己的画面，不用于试特效。
 */
export interface RenderOnly {
  /** 只保留这些视觉轨（其余视觉轨临时当作关闭）。 */
  trackId?: string | string[];
  /** 只保留这些排版元素（同一文档里的其它元素临时设为 visible:false）。 */
  elementId?: string | string[];
  /** 只保留这些画面片段（同轨其它片段临时隐藏；它们的绑定特效仍跟随）。 */
  clipId?: string | string[];
}

/** 场景版本：判断「两个只读调用之间工程有没有变」。 */
export interface SceneVersion {
  /** `ProjectStore.version`（内容变化才递增；改名字 / 参数都算）。 */
  version: number;
  /** 当前播放头（秒，已吸附到帧栅格）。 */
  playT: number;
}

/* --------------------------------------------------------------- 插件 */

/**
 * 控制平面对插件宿主的最小视图。
 *
 * 只声明它用到的那几个方法（结构类型，不需要 import `plugins/host.ts`）。
 * `src/agent/` 的依赖方向里没有 `plugins/`，装配点（`main.ts`）负责把
 * `appState.plugins` 交进来。
 */
export interface AgentPluginHost {
  importBytes(
    fileName: string,
    bytes: Uint8Array,
    projectKey: string | null,
  ): Promise<{ pluginId: string; ok: boolean; issues: PluginIssueView[] }>;
  get(pluginId: string): AgentLoadedPlugin | null;
  list(): AgentLoadedPlugin[];
  listGlobal?(): AgentLoadedPlugin[];
  importGlobalBytes?(
    fileName: string,
    bytes: Uint8Array,
  ): Promise<{ pluginId: string; ok: boolean; issues: PluginIssueView[] }>;
  /**
   * 插件提供的 three 代码（引用型片段的解析口）。
   * null = 没这个插件 / 被停用 / 没这个程序。
   */
  threeCode?(pluginId: string, name: string): string | null;
  markPersisted(pluginId: string, fileName: string, scope?: 'global' | 'project'): void;
  installedIds?(): Set<string>;
  /**
   * 等着色器校验跑完（可选：没有预览时永远不会跑）。
   *
   * Agent 的试挂 / 安装必须调它：着色器校验是后台队列（见
   * `plugins/host.ts`），`importBytes` 返回时 `status` 还可能是「正常」。
   */
  verifyNow?(pluginId: string): Promise<void>;
  /** 确保 (plugin, project) 的运行期实例已激活（`invokeAction` 内部也会调）。 */
  ensureActive?(pluginId: string, projectKey: string): Promise<boolean>;
  /**
   * 执行一个动作。参数在这里补齐 / 拒绝未知键（`plugins/action-args.ts`），
   * **不抛**：失败以 `{ ok:false, detail }` 回来。
   */
  invokeAction?(
    pluginId: string,
    actionId: string,
    args: unknown,
    projectKey: string,
  ): Promise<AgentPluginActionResult>;
  runExporterPreflight?(
    pluginId: string,
    exporterId: string,
    args: unknown,
    projectKey: string,
  ): Promise<
    | { ok: true; preflight: { warnings: { code: string; message: string; clipId?: string }[]; estimatedBytes?: number; estimatedFiles?: number } }
    | { ok: false; detail: string }
  >;
  runImporter?(
    pluginId: string,
    importerId: string,
    file: File,
    args: unknown,
    projectKey: string,
  ): Promise<AgentPluginActionResult>;
}

export interface AgentPluginPanelView {
  id: string;
  name: string;
  icon: string | null;
  kind: 'float' | 'modal' | 'dock';
  /**
   * 停靠侧（只有 `dock` 有意义）。
   */
  side: 'left' | 'right';
}

export interface AgentPluginActionParamView {
  key: string;
  label: string;
  type: 'range' | 'select' | 'checkbox' | 'color' | 'text' | 'asset' | 'clip' | 'track';
  defaultValue: string | number | boolean;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
  kind?: string;
  sourceType?: string;
  required?: boolean;
}

export interface AgentPluginActionView {
  id: string;
  name: string;
  desc: string | null;
  params: AgentPluginActionParamView[];
}

export interface AgentPluginExporterView {
  id: string;
  name: string;
  desc: string | null;
  extensions: string[];
  outputModes: ('file' | 'zip' | 'directory')[];
  hasPreflight: boolean;
  params: AgentPluginActionParamView[];
}

export interface AgentPluginImporterView {
  id: string;
  name: string;
  desc: string | null;
  extensions: string[];
  params: AgentPluginActionParamView[];
  targetProject?: boolean;
}

export type AgentPluginActionResult =
  | { ok: true; value: unknown; truncated: boolean }
  | { ok: false; detail: string };

/** `getCapabilities().palette` 的一条：一套可选配色方案。 */
export interface PaletteCapability {
  id: string;
  name: string;
  builtin: boolean;
  description: string;
  roles: PaletteRoleColors;
}

export interface PaletteCapabilities {
  roles: string[];
  roleSlots: Record<string, string>;
  current: string;
  themes: PaletteCapability[];
}

/** `getCapabilities().plugins` 的一条：一个插件对外能做什么。 */
export interface PluginUiCapability {
  id: string;
  name: string;
  status: AgentLoadedPlugin['status'];
  enabled: boolean;
  panels: AgentPluginPanelView[];
  actions: AgentPluginActionView[];
  exporters?: AgentPluginExporterView[];
  importers?: AgentPluginImporterView[];
}

export interface PluginIssueView {
  code: string;
  path?: string;
  detail?: string;
}

export interface AgentLoadedPlugin {
  id: string;
  scope?: 'global' | 'project';
  apiVersion?: number;
  permissions?: string[];
  name: string | null;
  author?: string | null;
  version?: string | null;
  license?: string | null;
  fileName: string | null;
  enabled: boolean;
  status: 'ok' | 'partial' | 'failed' | 'disabled';
  effectCount: number;
  generatorCount: number;
  /** 排版文档钩子数（apiVersion 2）。 */
  hookCount?: number;
  /** 面板与动作（apiVersion 3）。 */
  panels?: AgentPluginPanelView[];
  actions?: AgentPluginActionView[];
  /** 导出器与导入器（apiVersion 5）。 */
  exporters?: AgentPluginExporterView[];
  importers?: AgentPluginImporterView[];
  /** three 代码池（apiVersion 4）。只给名字，代码走 `plugin_view`。 */
  three?: { name: string; label: string; desc: string | null }[];
  /** 有没有至少一个实例激活成功（v3）。 */
  activated?: boolean;
  issues: PluginIssueView[];
  verified: boolean;
  failure?: { code: string; detail: string } | null;
}

export interface PluginTryResult {
  pluginId: string;
  ok: boolean;
  status: AgentLoadedPlugin['status'];
  /** 已进注册表的**限定 id**（`${pluginId}/${localId}`）。 */
  effects: string[];
  generators: string[];
  /** 已进注册表的文档钩子限定 id（`${pluginId}/${localId}`）。 */
  hooks: string[];
  /**
   * three 代码池的引用（`${pluginId}/${name}`）。片段用
   * `ref: { plugin, name }` 指向其中一个。
   *
   * 必须回传：代码池不进注册表，所以 `effects` / `generators` / `hooks`
   * 对只带代码池的插件全是空数组 —— 不说这三个名字，模型就只能去猜。
   */
  three: string[];
  issues: PluginIssueView[];
  /**
   * 连清单都没读到时的原因（`import-failed` / `timeout` / `not-a-plugin` /
   * `invalid-manifest` / `read-failed`）。
   *
   * 必须回传：这几类的 `issues` 是**空数组**（问题出在模块本身，进不了清单
   * 校验），不回传的话模型只会收到 `ok:false` + 空原因，然后开始瞎改源码。
   */
  failure: { code: string; detail: string } | null;
  /** 有没有跑过真 GL 编译校验。false = 预览还没装配，稍后重试。 */
  verified: boolean;
  /** 归档在草稿区（可安装 / 可丢弃）。 */
  draft: boolean;
}

export interface PluginInfoView {
  id: string;
  scope?: 'global' | 'project';
  apiVersion?: number;
  permissions?: string[];
  name: string | null;
  enabled: boolean;
  status: AgentLoadedPlugin['status'];
  effectCount: number;
  generatorCount: number;
  /** 排版文档钩子数（apiVersion 2 才有）。 */
  hookCount: number;
  /**
   * three 代码池（apiVersion 4）。只给名字与展示名，不给代码。要看代码走
   * `plugin_view`，它带行号、支持分页。
   */
  three: { name: string; label: string; desc: string | null }[];
  issues: PluginIssueView[];
  /** 连清单都没读到时的原因（见 `PluginTryResult.failure`）。 */
  failure: { code: string; detail: string } | null;
  /** 磁盘上的文件名。null = 只在内存里（还没安装 / 工程没目录）。 */
  fileName: string | null;
  /** 控制平面的草稿区里有没有这份源码。 */
  draft: boolean;
}

/** 插件源码来自哪里：这次会话改过的草稿，还是磁盘上的已安装文件。 */
export type PluginSourceOrigin = 'draft' | 'file';

/**
 * `plugin_view`：一页带行号的源码。
 *
 * `text` 已经拼好翻页提示（`[42 more lines; continue with offset=21]` /
 * `[end of file (120 lines)]`）。
 */
export interface PluginViewResult {
  pluginId: string;
  origin: PluginSourceOrigin;
  /** 1-based，含。空页时 `to < from`。 */
  from: number;
  to: number;
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
  text: string;
}

export interface PluginGrepMatchView {
  /** 1-based。 */
  line: number;
  text: string;
  before?: string[];
  after?: string[];
}

/** `plugin_grep`：命中行。`total` 是截断前的总数。 */
export interface PluginGrepResult {
  pluginId: string;
  origin: PluginSourceOrigin;
  total: number;
  truncated: boolean;
  matches: PluginGrepMatchView[];
}

/**
 * `three_view`：一页带行号的内联 three 代码。
 *
 * 形状与 `PluginViewResult` 同构（`clipId` 代替 `pluginId` / `origin`，另给
 * 整份代码的字符数）。两处都用 `viewSource`，翻页提示的写法保持一致。
 */
export interface ThreeViewResult {
  clipId: string;
  /** 整份代码的字符数（不是这一页）。 */
  chars: number;
  from: number;
  to: number;
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
  text: string;
}

/** `three_grep`：内联 three 代码里的命中行。 */
export interface ThreeGrepResult {
  clipId: string;
  /** 整份代码的字符数。 */
  chars: number;
  total: number;
  truncated: boolean;
  matches: PluginGrepMatchView[];
}

/** `plugin_edit`：唯一替换成功的回执。 */
export interface PluginEditResult {
  pluginId: string;
  origin: PluginSourceOrigin;
  /** 替换处的 1-based 行号。 */
  line: number;
  /** 改完之后的总行数 / 字节数。 */
  lines: number;
  bytes: number;
}

/** `plugin_check`：静态检查（真解析、不执行）+ 源码来源。 */
export interface PluginCheckView extends PluginCheckResult {
  pluginId: string;
  origin: PluginSourceOrigin;
}

/* -------------------------------------------------------------------- 看 */

/**
 * 一帧的数值指纹（方案 §5.2）。默认给数值指纹，不默认给 PNG。
 *
 * @remarks
 * 一张图像输入约合上千 token，数值指纹只有几十个数字。
 * 判据（`tests/e2e/_stage.ts::gridStats`）：
 *  1. 把颜色压成一个标量之后有些调色板会退化成常量（余弦调色板三通道恒差
 *     2π/3 ⇒ 均值恒 127.5），所以 `mean` 逐通道。
 *  2. 分块均值对「铺满整幅的彩色渐变」不敏感。要判「有没有结构」用 `spread`，
 *     `mean` 不适用。
 */
export interface FrameSignature {
  /** 秒，已吸附到帧栅格。 */
  t: number;
  w: number;
  h: number;
  /** 逐通道均值（0–255）。 */
  mean: [number, number, number];
  /** 采样点里单通道的最大跨度（0–255）。0 = 这一帧没有结构。 */
  spread: number;
  /** `grid×grid` 分块均值（单通道等价量，与 `_stage.ts` 一致），行优先。 */
  grid: number[];
  /** `grid×grid` 个点采样，每点 RGB 三通道（长度 = `grid*grid*3`）。 */
  samples: number[];
  /** 非零像素数。纯黑背景下「非零即几何」。 */
  lit: number;
  total: number;
}

/* -------------------------------------------------------------------- 导 */

export type ExportFormat = 'mp4' | 'png' | 'gif';

export interface ExportRequest {
  format: ExportFormat;
  /** **帧号**，左闭右开（`ExportOptions.frameRange`）。 */
  frameRange?: { from: number; to: number };
  size?: { w: number; h: number };
  /** 抽帧步进（GIF 用得上），默认 1。 */
  frameStep?: number;
  /** 传进来就是秒。同一条求值路径，差别只在分辨率。 */
  signal?: AbortSignal;
  onProgress?: (frac: number) => void;
  onFrame?: (ms: number, index: number) => void;
}

/** 导出跑起来时的进度读数（网关轮询它转成 MCP 的 progress notification）。 */
export interface ExportState {
  format: ExportFormat;
  /** 0–1。 */
  frac: number;
  /** 已经渲完的帧数。 */
  frames: number;
  /** 这一轮导出会渲多少帧（含抽帧）。 */
  totalFrames: number;
  startedAt: number;
}

/**
 * 导出产物。
 *
 * `blob` 只在页面内可用（E2E 直接读字节）。跨传输层时用 `exportBase64`。它把
 * 字节也编码进来，字符串体积约 1.37 倍。大导出用「导出到工程目录」（当前工具面
 * 未暴露，见 `docs/agent-control-plane.md` §3.5）。
 */
export interface ExportArtifact {
  format: ExportFormat;
  bytes: number;
  mimeType: string;
  blob: Blob;
}

export interface ExportArtifactBase64 extends Omit<ExportArtifact, 'blob'> {
  base64: string;
}

/* ------------------------------------------------------------------ 上下文 */

/**
 * 控制平面与宿主之间的唯一接缝。
 *
 * `getStore()` 每次调用都重新取，不缓存成 `const store = ...` 跨工程切换用。
 *
 * @remarks
 * 注入而非直接 import `ui/app-state.svelte`：`appState` 是 `ui/` 层的 `$state`
 * 类，`src/agent/` 直接 import 它就被 `ui/` 反向绑住，将来 `/lab/` 或独立入口
 * 想复用控制平面时会成环。注入点只有一处（`main.ts`）。
 * `appState.store` 是 getter，多工程下它永远指向当前前台那份。
 */
/**
 * three 片段试跑的结果（`three/runtime.ts::probe`）。
 *
 * `checked:'syntax'` = 只过了编译（没有渲染器，或 three 还没载入）。与
 * `'render'` 分开：「编译过了」和「这一帧真出图了」是两件事。
 */
export interface ThreeProbeView {
  ok: boolean;
  error: string | null;
  checked: 'syntax' | 'render';
  /**
   * 试跑那一帧的 draw call 数。0 = 场景里没有可画的东西 / 全被视锥裁掉了。
   * `checked:'syntax'` 时恒为 0，**没有意义**（没渲过）。
   */
  drawCalls: number;
  /**
   * 非透明且非纯黑的像素占比（0..1）。0 = 画了但画面全空。相机在近平面里、
   * 顶点着色器写错、材质 alpha 为 0 都是这个表现。
   */
  filled: number;
}

export interface ControlContext {
  /** 当前激活工程的 store。无工程时返回 null。 */
  getStore(): import('../core/project-store').ProjectStore | null;
  /**
   * 用户工程的 store（沙盒激活时仍指向用户工程）。
   *
   * 事务与撤销永远绑在它上面：会话层每轮 `beginTx` / `endTx` 必须打在用户
   * 工程上，否则沙盒换掉 `getStore()` 会让事务悬空。缺省 = 与 `getStore()` 同源
   * （headless / 单测宿主没有沙盒）。
   */
  getHomeStore?(): import('../core/project-store').ProjectStore | null;
  /** 范例库接缝（`src/demo/` 实现）。缺省 = 这个宿主没有范例库。 */
  demos?: DemoControlSeam;
  /** 渲染门面。预览 canvas 还没挂载时为 null。 */
  getRenderer(): import('../engine/renderer').Renderer | null;
  /**
   * Agent 取帧的离屏面（`render/capture-surface.ts`）。
   *
   * 没有它时取帧回落到 `setExportSize`（改可见画布尺寸）—— 那条路能用，但
   * 会让预览在取帧期间变成一张放大的小图。headless / MCP 那几条路没有 GL 装配，
   * 所以它是可选的。
   */
  getCapture?(): import('../render/capture-surface').CaptureSurface | null;
  /**
   * 给模型看的笔记 / 计划（`<工程>/agent/*.md`）。缺席 = 这条路没有存储，
   * 工具会返回 `unsupported` 而不是空内容（见 `readAgentMemo` 的实现注释）。
   */
  readAgentMemo?(kind: AgentMemoKind): Promise<{ text: string; rev: string } | null>;
  writeAgentMemo?(
    kind: AgentMemoKind,
    text: string,
  ): Promise<{ ok: true; rev: string } | { ok: false; reason: string; limit?: number }>;
  /** 界面此刻的真实色值（读 CSS 变量）。headless 时没有。 */
  getLook?(): Record<string, string>;
  /** 宿主系统（用于字体目录筛选）。缺省 = 未知，字体样张退回内置字体。 */
  getPlatformOs?(): 'windows' | 'macos' | 'other';
  /**
   * 本机字体枚举快照（Local Font Access 在 UI 里由用户手势触发之后的状态）。
   * 控制平面据此把枚举到的族分成预装 / 用户自装并暴露进能力清单。
   * 缺省 = 这个宿主没有本机字体入口（headless / CLI）。
   */
  getLocalFonts?(): LocalFontsSnapshot | null;
  /**
   * three 片段运行时（`three/runtime.ts`）。没有预览 canvas 时为 null。
   *
   * 只暴露 `probe`：控制平面只读不写它。渲染由合成路径自己发起。
   * 写代码的入口是工程数据（`clip.source.code`）。
   */
  getThreeRuntime?: () => { probe: (clip: import('../core/schema').SourceClip, w: number, h: number) => Promise<ThreeProbeView> } | null;
  /** 当前工程的素材仓（校验 assetId 用）。 */
  getAssets(): import('../project/asset-store').AssetStore | null;
  getPlayT(): number;
  setPlayT(t: number): void;
  /** 音频字节（导出 mp4 混流用）。没有就返回 null。 */
  getAudioBuffer(assetId: string): AudioBuffer | null;
  /**
   * 音频 / 段落采样（导出混流时 `gain` 调制用）。
   *
   * 缺省 = 混流里那些量恒为 0。导出与预览必须读同一个采样器。
   */
  getMusicSampler?(): import('../core/modulation').MusicSampler | null;
  /**
   * 导出前预热音频：把视频片段的内嵌音轨解成 `AudioBuffer` 并注册进播放器
   * （`engine/video-audio.ts`）。缺省 = 这个宿主不支持视频音频。
   */
  prepareAudio?: (project: import('../core/schema').Project) => Promise<void>;
  listProjects(): OpenProjectView[];
  /** 写盘。返回 false = 没写成（未绑定目录 / 目录选择器不可用）。 */
  saveProject(): Promise<boolean>;
  /** 打开一份工程：给 name 走 OPFS（headless 可用），不给就弹系统对话框（需手势）。 */
  openProject(name?: string): Promise<boolean>;
  /**
   * 新建一份工程并激活它（无目录，所以第一次保存仍要用户选位置）。
   *
   * 返回 null = 宿主正忙（另一次打开 / 保存还在跑）；抛出 = 建不出来。
   */
  newProject(spec: NewProjectSpec): Promise<OpenedProjectBrief | null>;
  /** 编辑器的「取消当前手势」钩子。agent 承接事务前必须调用它。 */
  cancelPendingGesture(): void;
  /** 让界面重新同步（导出 / 出图改过渲染尺寸之后调）。 */
  refreshPreview(): void;
  /**
   * 用户此刻的界面状态：播放头 / 在哪一页 / 选中了什么。
   *
   * 每轮对话开工前被读一次，拼进系统提示（`agent/context.ts::renderUiContext`）。
   *
   * 缺省 = 这个宿主没有界面（headless / CLI），提示里就不带那段。
   */
  getUiContext?: () => UiContextSnapshot | null;

  /* -------------------------------------------------- 排版 / 插件的接缝 */

  /**
   * 排版编辑器当前正在编辑的文本片段 id。没有打开排版页时返回 null。
   *
   * 排版工具允许省略 `clipId`，此时用它。
   */
  getActiveTypoClipId?: () => string | null;
  /**
   * 停掉正在进行的行内文本编辑（contenteditable）。
   *
   * 只调 `cancelPendingGesture()` 不够：它提交的是手势事务，而打字直接在文档对象上
   * 改 runs。不停止时，写入会被编辑器下一次提交覆盖。
   */
  stopTextEditing?: () => void;
  /**
   * 文本轮廓（「文字转路径」的算力）。
   *
   * 跑在页面里：需要 DOM 排版（`Range.getClientRects`）+ HarfBuzz，而
   * `typography/text-outline.ts` 会拉 `render-dom`。控制平面不能 import 它。
   * 这里只计算，不落库：快照 / 核对 / 提交都在控制平面（撤销纪律）。
   */
  outlineText?: (
    el: import('../typography/document').TextElement,
    theme: string | undefined,
    customThemes: import('../typography/theme').TypographyTheme[] | undefined,
  ) => Promise<TextOutlineResult>;

  /**
   * 媒体池（列 + 动作）。实现住在 `ui/project-actions.ts`（需要工程目录句柄、
   * 素材仓与播放器），控制平面不 import `ui/`。
   */
  mediaPool?: {
    list(): Promise<MediaPoolSnapshot>;
    /** `assetId` 只对单条动作有意义（`trash_all` / `clear_trash` 等忽略它）。 */
    run(op: MediaPoolOp, assetId?: string): Promise<{ changed: number; bytes?: number }>;
    /**
     * 改展示名（只动工程里的名字与素材仓的镜像）。返回 false = 没有这条素材。
     * 不属于 `run` 的那些磁盘动作，所以**不经过确认**。
     */
    rename?(assetId: string, name: string): boolean;
  };
  /**
   * 把一份素材带进工程（`ui/media-import.ts`：要素材仓、播放器、片段落点）。
   *
   * 失败**返回**而不是抛：`code` 直接翻成 `ControlFailure`，于是模型看到的
   * 是「这份文件认不出来 / 太大了 / 路径读不到」这类可行动的话，而不是一句
   * 「内部错误」。
   */
  importMedia?: (req: ImportMediaRequest) => Promise<ImportMediaOutcome>;
  /**
   * 「操作媒体池需用户确认」偏好（默认 true）。
   *
   * 这些动作会移动 / 删除用户磁盘上的文件。
   */
  getMediaPoolConfirm?: () => boolean;

  /** 插件宿主（`appState.plugins`）。没有工程 / 未初始化时为 null。 */
  getPluginHost?: () => AgentPluginHost | null;
  /** 当前工程的引用计数键（`OpenProject.id`）。 */
  getProjectKey?: () => string | null;
  /**
   * 把插件源码写进 `<工程目录>/plugins/<id>.js`。
   * 返回 false = 没有工程目录（只能本次会话内存可用）。
   */
  persistPlugin?: (pluginId: string, source: string) => Promise<boolean>;
  persistGlobalPlugin?: (pluginId: string, source: string) => Promise<boolean>;
  /** 从注册表卸载（不删磁盘文件）。 */
  unloadPlugin?: (pluginId: string) => Promise<void>;
  /** 彻底移除：注册表 + 记录 + 磁盘文件。 */
  removePlugin?: (pluginId: string) => Promise<void>;
  removeGlobalPlugin?: (pluginId: string) => Promise<void>;
  /**
   * 读一个**已安装**插件的源码（`plugin_view` / `plugin_edit` / `plugin_check`
   * 的只读来源）。返回 null = 没有这条记录 / 只在内存里 / 文件读不到。
   *
   * **不执行**插件代码：与 `persistPlugin` 相反的方向，只是把字节读回来。
   * 控制平面不 import `project/plugins`，所以这条接缝与另外三条一样由装配点给。
   */
  readPluginSource?: (pluginId: string) => Promise<string | null>;
  /**
   * 插件面板的开关（manifest v3）。
   *
   * 面板状态在 `ui/`（`OpenProject.pluginPanels` + `session.json`），
   * 控制平面不 import 它，只能经这条接缝开。
   * 返回 false = 这个面板不存在 / 属于别的插件。
   */
  pluginUi?: {
    openPanel(pluginId: string, panelId: string): boolean;
    closePanel(pluginId: string, panelId: string): boolean;
  };
  /**
   * 截一张整个界面的 PNG（`ui_screenshot`）。
   *
   * 实现要 DOM + snapDOM，只能住在 `ui/`；控制平面只声明「有这么个能力」。
   * 抛错 = 截不出来（没挂载 / 尺寸为 0），由控制平面翻译成 `ControlFailure`。
   */
  captureUi?: (scale: number) => Promise<{
    bytes: Uint8Array;
    w: number;
    h: number;
    warnings: string[];
    /**
     * 预览缓冲此刻的真实尺寸。截图里的预览区是这张缓冲放大/缩小后的样子，
     * 「图糊」既可能是内容问题也可能是降质档 —— 模型得能区分这两种。
     */
    preview?: { bufferW: number; bufferH: number; previewScale: number };
  }>;
}

/**
 * 文本轮廓的结果（`ControlContext.outlineText` 的返回）。
 *
 * `items` / `shadows` 的精确类型住在 `typography/text-outline.ts`（它拉 DOM），
 * 这里只过一道不透明的形状，控件平面投给 `buildTextOutlineShapes` 时再收窄。
 */
export type TextOutlineResult =
  | { ok: true; items: unknown[]; shadows: unknown[] }
  /** `code` 与 `TextOutlineFailure['code']` 对齐（empty / no-font / synthetic …）。 */
  | { ok: false; code: string; detail?: Record<string, unknown> };

/* ------------------------------------------------------------ 媒体池 */

/**
 * 媒体池动作。
 *
 * 这些动作会改磁盘上的文件（移进回收站 / 彻底删除 / 收集进工程目录），
 * 默认要用户确认一次（偏好 `mediaPoolConfirm`，见 `ControlContext`）。
 */
export type MediaPoolOp =
  | 'collect'
  | 'relink'
  | 'restore'
  | 'trash'
  | 'delete'
  | 'trash_all'
  | 'delete_all'
  | 'clear_trash'
  | 'cleanup_orphans';

/** 媒体池里的一条素材（`media_list` 的返回行）。 */
export interface MediaPoolAssetView {
  id: string;
  name: string;
  kind: 'audio' | 'image' | 'video';
  /** 工程素材表里有它。新片段能引用。 */
  inProject: boolean;
  /** 已从工程移除，但字节还在仓里（可恢复 / 可进回收站）。 */
  retained: boolean;
  /** 引用式素材：字节指向本机原文件。 */
  linked: boolean;
  /** linked 的源文件在本次会话里变过（只提示，不自动换内容）。 */
  stale: boolean;
  /** 工程登记了它、但仓里没有字节（打开工程时读不出来）。 */
  missing: boolean;
  bytes: number | null;
  /** 被片段引用的次数（0 = 未使用）。 */
  uses: number;
}

/* ------------------------------------------------------ 视频预剪辑（v13） */

export interface AssetRangeView {
  id: string;
  name: string;
  /** 源内入点（秒）。 */
  inSec: number;
  /** 源内出点（秒）。 */
  outSec: number;
  /** 帧数（按工程 fps 换算，插片段时落下的长度就是它）。 */
  frames: number;
}

/**
 * 一个调制器（v20）的读回形状。
 *
 * `refs` 用于删除前告诉用户「这会摘掉哪几处参数」，也用于看出「这条表达式到底
 * 影响多大范围」。
 */
export interface ModulatorView {
  id: string;
  name: string;
  expr: string;
  unit: { min: number; max: number };
  refs: { clipId: string; clipLabel: string; param: string; slots: number }[];
}

/** 表达式词汇表的一条（`get_capabilities` / `list_modulators` 都会带）。 */
export interface ExprFnView {
  name: string;
  arity: number;
}

export interface AssetRangesView {
  assetId: string;
  /** 素材总时长（秒）；未知 = null。 */
  durationSec: number | null;
  fps: number;
  ranges: AssetRangeView[];
  /** 当前激活范围；没有 = null（插入整段素材）。 */
  activeRangeId: string | null;
}

export interface MediaPoolSnapshot {
  assets: MediaPoolAssetView[];
  /** 磁盘占用；没有工程目录时为 null。 */
  usage: {
    projectBytes: number;
    unusedBytes: number;
    trashCount: number;
    trashBytes: number;
    orphanCount: number;
    orphanBytes: number;
  } | null;
}

/* ------------------------------------------------------ 媒体导入（v7） */

/**
 * 单份素材的上限（字节）。与 `scripts/llm-proxy.mjs` 的 48 MiB 请求体上限同一个
 * 数量级：再大的一份音频/视频过一遍 wire 就不划算了，让用户在应用里导入。
 *
 * 不截断、不降质：超过就是 `invalid-argument` + 实际大小，模型据此换一条路。
 */
export const MAX_AGENT_IMPORT_BYTES = 64 * 1024 * 1024;

export interface ImportMediaRequest {
  /** 本机绝对路径（桌面壳的 `platform.readFileAt`，或 MCP 网关的 node fs）。 */
  path?: string;
  /** http/https 地址。 */
  url?: string;
  /** 显示名。缺省取文件名 / URL 最后一段。 */
  name?: string;
  /** 落到哪条轨；省略 = 让 `insertAssetClip` 自己挑（音频没有音轨时会补一条）。 */
  trackId?: string;
  /** 片段起点（秒）。省略 = 0。 */
  start?: number;
  /**
   * 已经读出来的字节。**不是给模型用的**，也过不了 JSON-RPC：MCP 网关在自己的
   * 进程里读盘，然后用 `page.evaluate` 把 `Uint8Array` 直接交给控制平面（二进制
   * 不进协议流，也就不存在 base64 的 1.37 倍膨胀与长度上限）。
   */
  bytes?: Uint8Array;
}

export interface ImportMediaView {
  assetId: string;
  /** 落下来的片段（`createClip:false` 或落点被拒时为 null）。 */
  clipId: string | null;
  kind: 'audio' | 'image' | 'video';
  name: string;
  /** 素材字节数（复用已有素材时是那一份的大小）。 */
  bytes: number;
  /** 片段末尾（秒）；没有片段时为 null。 */
  end: number | null;
  /** 时长（秒）：音频 / 视频才有。 */
  durationSec: number | null;
  /** true = 同内容已存在，复用了已有素材（没有新增字节）。 */
  reused: boolean;
}

/**
 * 媒体导入的**结果**（不是异常）：失败要能被翻成一句给模型看的话，
 * 所以 `code` 用与 `ControlFailure` 同一套词表，`message` 已经是人话 + 本地化。
 */
export type ImportMediaOutcome =
  | { ok: true; view: ImportMediaView }
  | { ok: false; code: 'invalid-argument' | 'unsupported' | 'not-found'; message: string };

/* ------------------------------------------------------ 排版写入的请求形状 */

/**
 * 新增元素。三种 `kind` 各有自己的字段，公共字段（位置 / 样式）在顶层。
 *
 * @remarks
 * 不用「一个通用 patch 对象」：文字要 runs + style、图形要 shape + fill。
 */
/** 新建元素时附带的动画（与 `typo_set_animation` 的 `animation` 同构）。 */
interface ElementAnimationInput {
  /** 一条（等价于 `animations: [x]`）。 */
  animation?: unknown;
  /** 多条；数组顺序 = 嵌套顺序（后面的在里层，见 animation.ts）。 */
  animations?: unknown[];
}

/** 三种元素共用的可选字段（与 `typo_update_element` 的 patch 同构）。 */
interface ElementExtraInput {
  /** 元素级 3D：`{ perspective, translate, rotate, scale, skew, origin, backface, style }`。 */
  transform3d?: unknown;
}

export type TypographyElementInput = (
  | {
      kind: 'text';
      text: string;
      /** 文档坐标（左上原点，px）。省略 = 水平居中、纵向居中偏上。 */
      frame?: Partial<TypographyFrame>;
      /** 行内富文本（整份）：`[{ text, style? }]`。给了就不再需要 text。 */
      runs?: unknown;
      style?: Partial<TypographyTextStyleInput>;
      fill?: unknown;
      boxFill?: unknown;
      boxStroke?: unknown;
      glyphStroke?: unknown;
      /** true = 宽固定、高随内容（与编辑器文本框的默认行为一致）。 */
      autoHeight?: boolean;
      name?: string;
      opacity?: number;
      blend?: string;
    }
  | {
      kind: 'shape';
      shape: string;
      frame?: Partial<TypographyFrame>;
      fill?: unknown;
      /** 图片填充（用路径裁剪图片；设置后 fill 被忽略）。 */
      imageFill?: unknown;
      stroke?: unknown;
      radius?: number;
      sides?: number;
      waist?: number;
      inner?: number;
      angle?: number;
      /** 只有 `shape:'svg'` 有意义；与 `gen` 互斥。 */
      path?: string;
      /** `'px'` = 路径写在元素自己的像素盒里（文本转路径）。缺省 0..100。 */
      pathUnit?: 'px' | 'percent';
      clipFrame?: boolean;
      evenOdd?: boolean;
      name?: string;
      opacity?: number;
      blend?: string;
    }
  | {
      kind: 'image';
      assetId: string;
      frame?: Partial<TypographyFrame>;
      fit?: 'fill' | 'contain' | 'cover' | 'none';
      radius?: number;
      crop?: { x: number; y: number; w: number; h: number };
      /** 抠像（局部对象可）与四角（`{ tl, tr, br, bl }`）。 */
      key?: unknown;
      quad?: unknown;
      /** 图片效果：色彩校正 / 重新着色 / 边框 / 滤镜（与 patch 同一形状）。 */
      adjust?: unknown;
      recolor?: unknown;
      border?: unknown;
      filter?: unknown;
      name?: string;
      opacity?: number;
      blend?: string;
    }
) &
  ElementAnimationInput &
  ElementExtraInput;

export interface TypographyFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

export interface TypographyTextStyleInput {
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  letterSpacing: number;
  lineHeight: number;
  align: 'left' | 'center' | 'right' | 'justify';
  vAlign: 'top' | 'middle' | 'bottom';
  color: string;
  textDecoration: 'none' | 'underline' | 'line-through';
  textTransform: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
  highlight?: string;
  /** 文字阴影：数组 = 多层（单个对象是旧格式，写入时归一化成数组）。 */
  shadow?: { color: string; dx: number; dy: number; blur: number }[];
  writingMode: 'horizontal-tb' | 'vertical-rl';
}

/** 元素属性的白名单补丁（`kind` / `id` / `source` 一类不可写）。 */
export interface TypographyElementPatch {
  name?: string;
  frame?: Partial<TypographyFrame>;
  blend?: string;
  opacity?: number;
  visible?: boolean;
  locked?: boolean;
  /** 镜头景深 0..1；`null` = 删字段（回到无穷远）。 */
  depth?: number | null;
  /**
   * 元素级 3D：对象 = **逐层合并**（只给 `{rotate:{y:35}}` 不会清掉已有透视），
   * `null` = 关闭（删字段）。
   */
  transform3d?: unknown;
  /** 元素阴影（多层，文档 px）。空数组 = 去掉阴影。 */
  shadows?: { color: string; dx: number; dy: number; blur: number }[];
  /** 元素虚化半径（文档 px）。0 = 不虚化。 */
  blur?: number;
  /** text */
  /** 行内富文本（整份替换）：`[{ text, style? }]`；与 `text` 同时给时以它为准。 */
  runs?: unknown;
  style?: Partial<TypographyTextStyleInput>;
  fill?: unknown;
  boxFill?: unknown;
  boxStroke?: unknown;
  /** 字形描边（-webkit-text-stroke）：{ color, width }，宽度 px。`null` = 去掉。 */
  glyphStroke?: unknown;
  /** true = 宽固定、高随内容。 */
  autoHeight?: boolean;
  /** shape */
  stroke?: unknown;
  /** 手写路径（只对 `shape:'svg'` 生效；写入时清掉 `gen`）。 */
  path?: string;
  /** `'px'` = 路径写在元素自己的像素盒里；`'percent'` = 回到 0..100（删字段）。 */
  pathUnit?: 'px' | 'percent';
  clipFrame?: boolean;
  radius?: number;
  sides?: number;
  waist?: number;
  inner?: number;
  angle?: number;
  evenOdd?: boolean;
  /** image */
  fit?: 'fill' | 'contain' | 'cover' | 'none';
  /** 裁剪窗（源图 0..1）；`null` = 恢复整图（删字段）。 */
  crop?: { x: number; y: number; w: number; h: number } | null;
  /** 抠像参数（局部对象 = 只改给的键）；`null` = 关闭。只用于图片元素。 */
  key?: unknown;
  /** 四角透视（`{ tl,tr,br,bl }`，每个 `[x,y]`）；`null` = 关闭。退化四边形会被拒绝。 */
  quad?: unknown;
  /** 动画：`animations` / `animation` 替换，`addAnimation` 追加，`removeAnimations` 清空。 */
  animations?: unknown[];
  animation?: unknown;
  addAnimation?: unknown;
  removeAnimations?: boolean;
}

export type TypographyLayoutRequest =
  | {
      op: 'align';
      axis: AlignAxis;
      target?: 'canvas' | 'selection';
      margin?: number;
      elementIds?: string[];
    }
  | { op: 'distribute'; axis: 'h' | 'v'; elementIds?: string[] }
  | { op: 'grid'; cols: number; rows?: number; gap?: number; margin?: number; elementIds?: string[] }
  | { op: 'row' | 'column'; gap?: number; margin?: number; elementIds?: string[] };
