/**
 * subtitle.ts — 字幕片段的数据模型 + 字幕/歌词文件解析（**纯函数，无 DOM**）。
 *
 * 字幕刻意**不是** TypographyDocument：它没有多元素、没有组合、没有脚本、
 * 没有动画轨道。存一份完整排版文档等于把一个检查器放不下的东西塞进每条
 * 歌词里，而它唯一需要的渲染出口是「一行文字 + 一套字符样式」。
 *
 * 尺寸口径：样式里的 px 一律按 **1080 高的参考画布**计
 * （`SUBTITLE_REF_HEIGHT`），渲染时按实际高度等比缩放。于是
 * 「字号 64」在 1080 与 720 上占的画面比例相同，改工程分辨率不会让字幕
 * 相对变大变小；而检查器里显示的数字始终是用户能直接理解的那个 px。
 */

import type { MessageKey } from '../i18n/locales';
import { parseThemeRef } from '../typography/theme';

/** 样式里所有 px 值的参考画布高度。 */
export const SUBTITLE_REF_HEIGHT = 1080;

/** 单条字幕文本上限（字符）。超过的按截断处理 —— 再多也就不是字幕了。 */
export const MAX_SUBTITLE_TEXT = 2000;

/** 一个文件最多接收多少条（防手改/畸形文件把工程撑爆）。 */
export const MAX_SUBTITLE_CUES = 2000;

export type SubtitleAlign = 'left' | 'center' | 'right';

/** 字幕在画面上的纵向位置（不是对齐 —— 对齐说的是文字在框内怎么排）。 */
export type SubtitleVertical = 'top' | 'middle' | 'bottom';

export interface SubtitleStyle {
  fontFamily: string;
  /** 字号（参考画布 px）。 */
  size: number;
  /** 100..900。 */
  weight: number;
  color: string;
  align: SubtitleAlign;
  /**
   * 纵向位置。缺省 `bottom`（与历史行为逐像素一致）。
   *
   * 以前只靠片段 `transform.y` 挪：那张位图整幅铺满画面、字在底部，把图层
   * 推到 y=0 也只能到画面中段 —— 贴顶永远做不到。位置是字幕自己的语义，
   * 放在样式里而不是片段变换里。
   */
  vertical: SubtitleVertical;
  /** 行高倍数。 */
  lineHeight: number;
  /** 字距（参考画布 px）。 */
  tracking: number;
  /** 描边宽度（参考画布 px，0 = 不描边）。 */
  strokeWidth: number;
  strokeColor: string;
  /** 书写方向：横排（缺省）/ 竖排（`vertical-rl`，与排版文档同一口径）。 */
  writingMode: 'horizontal-tb' | 'vertical-rl';
  /** 文字阴影（黑色硬阴影，增强在复杂画面上的可读性）。 */
  shadow: boolean;
  /** 阴影颜色。 */
  shadowColor: string;
  /** 阴影水平偏移（参考画布 px）。 */
  shadowOffsetX: number;
  /** 阴影垂直偏移（参考画布 px）。 */
  shadowOffsetY: number;
  /** 阴影模糊（参考画布 px，0 = 硬边）。 */
  shadowBlur: number;
  /** 是否画贴合文字的圆角背景框。 */
  background: boolean;
  /** 背景框填充色。 */
  backgroundColor: string;
  /** 背景框圆角（参考画布 px）。 */
  backgroundRadius: number;
  /** 背景框内边距（参考画布 px）。 */
  backgroundPadding: number;
  /** 背景框整体不透明度（0..1）。 */
  backgroundOpacity: number;
}

/**
 * 出厂样式。字号取 64（1080 上约占 6%），白色 + 阴影 —— 直接压在画面上
 * 也读得清；要别的观感在检查器里改，批量改由多选完成。
 */
const DEFAULT_SUBTITLE_SIZE = 64;

/** 旧的阴影是字号倍数（dy 4.5%、blur 12%）；缺新字段时按字号折回参考 px 保持老档不变。 */
function legacyShadowY(size: number): number {
  return Math.round(0.045 * size * 100) / 100;
}
function legacyShadowBlur(size: number): number {
  return Math.round(0.12 * size * 100) / 100;
}

export function defaultSubtitleStyle(): SubtitleStyle {
  return {
    // 与排版文档的默认字族一致。CJK 由浏览器回退，不在这里指定系统字体。
    fontFamily: 'Inter',
    size: DEFAULT_SUBTITLE_SIZE,
    weight: 700,
    color: '#ffffff',
    align: 'center',
    vertical: 'bottom',
    lineHeight: 1.25,
    tracking: 0,
    strokeWidth: 0,
    strokeColor: '#000000',
    writingMode: 'horizontal-tb',
    shadow: true,
    shadowColor: '#000000',
    shadowOffsetX: 0,
    shadowOffsetY: legacyShadowY(DEFAULT_SUBTITLE_SIZE),
    shadowBlur: legacyShadowBlur(DEFAULT_SUBTITLE_SIZE),
    background: false,
    backgroundColor: '#000000',
    backgroundRadius: 8,
    backgroundPadding: 10,
    backgroundOpacity: 0.6,
  };
}

/* --------------------------------------------------------------- 清洗 */

/** 样式的全部键（校验「打错的键名」时用；顺序无关）。 */
export const SUBTITLE_STYLE_KEYS = Object.keys(defaultSubtitleStyle()) as (keyof SubtitleStyle)[];

const HEX = /^#[0-9a-fA-F]{6}$/;

/** 字幕颜色既收裸 hex 也收色板引用（`@accent` / `@bg` / `@accent1.d25`）。 */
function isSubtitleColor(v: unknown): v is string {
  return typeof v === 'string' && (HEX.test(v) || parseThemeRef(v) !== null);
}

function num(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

function color(v: unknown, fallback: string): string {
  return isSubtitleColor(v) ? v : fallback;
}

/** 复选框：缺省用默认，`true` / 1 为开（`'yes'` 之类的脏输入归关）。 */
function flag(v: unknown, fallback: boolean): boolean {
  if (v === undefined) return fallback;
  return v === true || Number(v) === 1;
}

/**
 * 样式清洗：**坏值回落、绝不抛错**（与 `sections` / 配色方案同一条纪律）。
 * 一段字幕的样式坏掉不该让整份工程打不开 —— 它只是画得不好看。
 */
export function sanitizeSubtitleStyle(raw: unknown): SubtitleStyle {
  const d = defaultSubtitleStyle();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  const s = raw as Partial<Record<keyof SubtitleStyle, unknown>>;
  const align = s.align === 'left' || s.align === 'right' ? s.align : 'center';
  const vertical =
    s.vertical === 'top' || s.vertical === 'middle' ? s.vertical : 'bottom';
  const size = num(s.size, 8, 400, d.size);
  return {
    fontFamily:
      typeof s.fontFamily === 'string' && s.fontFamily.trim()
        ? s.fontFamily.slice(0, 128)
        : d.fontFamily,
    size,
    // 只收整百，避免手改出 437 这种无法在下拉里表示的权重。
    weight: Math.round(num(s.weight, 100, 900, d.weight) / 100) * 100,
    color: color(s.color, d.color),
    align,
    vertical,
    lineHeight: num(s.lineHeight, 0.6, 3, d.lineHeight),
    tracking: num(s.tracking, -50, 200, d.tracking),
    strokeWidth: num(s.strokeWidth, 0, 200, d.strokeWidth),
    strokeColor: color(s.strokeColor, d.strokeColor),
    writingMode: s.writingMode === 'vertical-rl' ? 'vertical-rl' : 'horizontal-tb',
    shadow: flag(s.shadow, d.shadow),
    shadowColor: color(s.shadowColor, d.shadowColor),
    shadowOffsetX: num(s.shadowOffsetX, -100, 100, d.shadowOffsetX),
    // 老工程只有 boolean shadow：缺偏移 / 模糊时按当时的字号倍数折回，
    // 保证打开旧工程时阴影观感不变。
    shadowOffsetY: num(s.shadowOffsetY, -100, 100, legacyShadowY(size)),
    shadowBlur: num(s.shadowBlur, 0, 100, legacyShadowBlur(size)),
    background: flag(s.background, d.background),
    backgroundColor: color(s.backgroundColor, d.backgroundColor),
    backgroundRadius: num(s.backgroundRadius, 0, 100, d.backgroundRadius),
    backgroundPadding: num(s.backgroundPadding, 0, 100, d.backgroundPadding),
    backgroundOpacity: num(s.backgroundOpacity, 0, 1, d.backgroundOpacity),
  };
}

/** 字幕文本清洗：去尾部空白、截断、非字符串归空串。 */
export function sanitizeSubtitleText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n?/g, '\n').slice(0, MAX_SUBTITLE_TEXT);
}

/**
 * 时间轴上显示的字幕名：**第一行非空文本**，截到 40 字。
 *
 * 不缓存也不单独存字段：改名与改文本是两件事，而字幕的「名字」几乎总是
 * 它的第一句。用户手动 F2 改过之后，检查器只在文本变化且标签仍等于旧文本
 * 时才跟着改（见 Inspector 的 `setSubtitleText`）。
 */
export function subtitleLabel(text: string): string {
  const first = text.split('\n').map((s) => s.trim()).find((s) => s.length > 0) ?? '';
  return first.slice(0, 40);
}

/* ----------------------------------------------------------- 参数表 */

export type SubtitleParamKey = 'text' | keyof SubtitleStyle;

export type SubtitleParamType = 'text' | 'font' | 'select' | 'range' | 'color' | 'checkbox';

export interface SubtitleParamDef {
  key: SubtitleParamKey;
  type: SubtitleParamType;
  labelKey: MessageKey;
  min?: number;
  max?: number;
  step?: number;
  /** 数字框后缀。 */
  unit?: 'px' | 'x';
  /** select / font 的候选项。font 的候选由界面在运行期补全（字体表是动态的）。 */
  options?: readonly { value: string; labelKey: MessageKey }[];
  /**
   * 参与多选批量编辑。`false` 只有「文本」一项 —— 把几百条字幕的台词
   * 一起改成同一句没有任何使用场景，而它混在批量面板里正是误操作的来源。
   */
  batch: boolean;
}

/**
 * 检查器里的参数表，**顺序就是显示顺序**。
 *
 * 多选批量编辑的判据是「所有片段的这张表在数量 / 类型 / 顺序上完全一致」
 * （`ui/clip-params.ts`）；字幕片段的表是常量，所以任意多条字幕天然可批量。
 */
export const SUBTITLE_PARAMS: readonly SubtitleParamDef[] = [
  { key: 'text', type: 'text', labelKey: 'sub.text', batch: false },
  { key: 'fontFamily', type: 'font', labelKey: 'sub.font', batch: true },
  { key: 'size', type: 'range', labelKey: 'sub.size', min: 16, max: 200, step: 1, unit: 'px', batch: true },
  {
    key: 'weight',
    type: 'select',
    labelKey: 'sub.weight',
    batch: true,
    options: [
      { value: '300', labelKey: 'sub.weightLight' },
      { value: '400', labelKey: 'sub.weightRegular' },
      { value: '500', labelKey: 'sub.weightMedium' },
      { value: '600', labelKey: 'sub.weightSemibold' },
      { value: '700', labelKey: 'sub.weightBold' },
      { value: '800', labelKey: 'sub.weightHeavy' },
      { value: '900', labelKey: 'sub.weightBlack' },
    ],
  },
  { key: 'color', type: 'color', labelKey: 'sub.color', batch: true },
  {
    key: 'align',
    type: 'select',
    labelKey: 'sub.align',
    batch: true,
    options: [
      { value: 'left', labelKey: 'sub.alignLeft' },
      { value: 'center', labelKey: 'sub.alignCenter' },
      { value: 'right', labelKey: 'sub.alignRight' },
    ],
  },
  {
    key: 'vertical',
    type: 'select',
    labelKey: 'sub.vertical',
    batch: true,
    options: [
      { value: 'top', labelKey: 'sub.verticalTop' },
      { value: 'middle', labelKey: 'sub.verticalMiddle' },
      { value: 'bottom', labelKey: 'sub.verticalBottom' },
    ],
  },
  {
    key: 'writingMode',
    type: 'select',
    labelKey: 'sub.writingMode',
    batch: true,
    options: [
      { value: 'horizontal-tb', labelKey: 'sub.writingHorizontal' },
      { value: 'vertical-rl', labelKey: 'sub.writingVertical' },
    ],
  },
  { key: 'lineHeight', type: 'range', labelKey: 'sub.lineHeight', min: 0.8, max: 2.5, step: 0.05, unit: 'x', batch: true },
  { key: 'tracking', type: 'range', labelKey: 'sub.tracking', min: -8, max: 40, step: 0.5, unit: 'px', batch: true },
  { key: 'strokeWidth', type: 'range', labelKey: 'sub.strokeWidth', min: 0, max: 30, step: 0.5, unit: 'px', batch: true },
  { key: 'strokeColor', type: 'color', labelKey: 'sub.strokeColor', batch: true },
  { key: 'shadow', type: 'checkbox', labelKey: 'sub.shadow', batch: true },
  { key: 'shadowColor', type: 'color', labelKey: 'sub.shadowColor', batch: true },
  { key: 'shadowOffsetX', type: 'range', labelKey: 'sub.shadowOffsetX', min: -100, max: 100, step: 0.5, unit: 'px', batch: true },
  { key: 'shadowOffsetY', type: 'range', labelKey: 'sub.shadowOffsetY', min: -100, max: 100, step: 0.5, unit: 'px', batch: true },
  { key: 'shadowBlur', type: 'range', labelKey: 'sub.shadowBlur', min: 0, max: 100, step: 0.5, unit: 'px', batch: true },
  { key: 'background', type: 'checkbox', labelKey: 'sub.background', batch: true },
  { key: 'backgroundColor', type: 'color', labelKey: 'sub.backgroundColor', batch: true },
  { key: 'backgroundRadius', type: 'range', labelKey: 'sub.backgroundRadius', min: 0, max: 100, step: 1, unit: 'px', batch: true },
  { key: 'backgroundPadding', type: 'range', labelKey: 'sub.backgroundPadding', min: 0, max: 100, step: 1, unit: 'px', batch: true },
  { key: 'backgroundOpacity', type: 'range', labelKey: 'sub.backgroundOpacity', min: 0, max: 1, step: 0.05, batch: true },
];

/** 参数键 → 定义。 */
export function subtitleParamDef(key: SubtitleParamKey): SubtitleParamDef | undefined {
  return SUBTITLE_PARAMS.find((p) => p.key === key);
}

/** 读一个参数值（文本或样式）。 */
export function readSubtitleParam(text: string, style: SubtitleStyle, key: SubtitleParamKey): number | string {
  if (key === 'text') return text;
  const v = style[key];
  return typeof v === 'boolean' ? (v ? 1 : 0) : v;
}

/**
 * 写一个参数值（就地改 style；`text` 由调用方自己处理）。
 *
 * 值一律过 `sanitizeSubtitleStyle` 的同一套钳制，所以界面写不进
 * 越界数字 / 非法颜色 —— 与打开工程时的清洗是同一份规则，不存在
 * 「界面能写、重开被改」这种往返不一致。
 */
export function applySubtitleParam(style: SubtitleStyle, key: Exclude<SubtitleParamKey, 'text'>, value: number | string): void {
  const def = subtitleParamDef(key);
  if (!def) return;
  /* 逐键赋值的联合类型收窄成本很高，这里走一张可写视图；键仍然受
     `Exclude<SubtitleParamKey, 'text'>` 约束，所以不会写到表外。 */
  const rec = style as unknown as Record<string, unknown>;
  if (def.type === 'range') {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    rec[key] = Math.min(def.max!, Math.max(def.min!, n));
    return;
  }
  if (def.type === 'checkbox') {
    rec[key] = Number(value) !== 0;
    return;
  }
  if (def.type === 'select') {
    if (key === 'align') {
      if (value === 'left' || value === 'center' || value === 'right') style.align = value;
      return;
    }
    if (key === 'vertical') {
      if (value === 'top' || value === 'middle' || value === 'bottom') style.vertical = value;
      return;
    }
    if (key === 'writingMode') {
      if (value === 'horizontal-tb' || value === 'vertical-rl') style.writingMode = value;
      return;
    }
    if (key === 'weight') {
      const n = Number(value);
      if (Number.isFinite(n)) style.weight = Math.round(Math.min(900, Math.max(100, n)) / 100) * 100;
      return;
    }
    return;
  }
  if (def.type === 'color') {
    if (isSubtitleColor(value)) rec[key] = value;
    return;
  }
  if (def.type === 'font') {
    if (typeof value === 'string' && value.trim()) style.fontFamily = value.slice(0, 128);
  }
}

/* ----------------------------------------------------------- 文件解析 */

export type SubtitleFormat = 'srt' | 'vtt' | 'lrc';

export interface SubtitleCue {
  /** 秒。 */
  start: number;
  /** 秒，> start。 */
  end: number;
  text: string;
}

export interface SubtitleParseResult {
  format: SubtitleFormat;
  /**
   * 条目之间**可以重叠**（双语字幕的同一时刻两句 / SRT 的重叠块）—— 导入时由
   * `planSubtitleTracks` 分到互不重叠的多条轨道，解析层不负责压短或丢弃。
   */
  cues: SubtitleCue[];
  /** 被丢掉的时间块数（时间轴无效 / 空文本 / 时长过短 / 超过上限）。 */
  dropped: number;
}

/** 分轨结果：同轨不重叠，每条轨带一个默认纵向位置。 */
export interface SubtitleTrackPlan {
  cues: SubtitleCue[];
  /** 该轨默认纵向位置（底部 / 顶部 / 居中），防止同帧多轨字幕叠在画面上同一处。 */
  vertical: SubtitleVertical;
}

const SUBTITLE_LANE_VERTICALS: readonly SubtitleVertical[] = ['bottom', 'top', 'middle'];

/**
 * 把可能重叠的字幕条目分到若干条互不重叠的轨道（区间图着色）。
 *
 * 双语 LRC / SRT 常在**同一时刻**（或互相重叠的时间段）给原文与译文各一条：
 * 解析层保留它们，这里按起始时间排序后放进第一条已经空出的轨道，否则新开一条。
 * 轨道数 = 最大同时出现的条数，且保持「同轨不重叠」的不变量；每轨同时获得
 * 不同的默认纵向位置（底部 / 顶部 / 居中），否则分轨后画面仍会叠在一起。
 */
export function planSubtitleTracks(cues: readonly SubtitleCue[]): SubtitleTrackPlan[] {
  const sorted = [...cues].sort((a, b) => a.start - b.start || a.end - b.end);
  const lanes: SubtitleTrackPlan[] = [];
  const laneEnds: number[] = [];
  for (const cue of sorted) {
    let lane = laneEnds.findIndex((end) => end <= cue.start);
    if (lane < 0) {
      lane = lanes.length;
      lanes.push({
        cues: [],
        vertical: SUBTITLE_LANE_VERTICALS[lane % SUBTITLE_LANE_VERTICALS.length] ?? 'bottom',
      });
      laneEnds.push(cue.end);
    }
    lanes[lane]!.cues.push(cue);
    laneEnds[lane] = cue.end;
  }
  return lanes;
}

/** 扩展名 → 格式。不是字幕文件返回 null（调用方据此走普通素材导入）。 */
export function subtitleFormatOf(name: string): SubtitleFormat | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'srt') return 'srt';
  if (ext === 'vtt') return 'vtt';
  if (ext === 'lrc') return 'lrc';
  return null;
}

/**
 * 解析一个时间戳。支持三种写法（字幕文件里都真实存在）：
 *   `HH:MM:SS,mmm` / `HH:MM:SS.mmm`（SRT / VTT）
 *   `MM:SS.mmm`（VTT / LRC）
 * 解析不了返回 `null` —— 由调用方决定丢掉整块。
 */
export function parseSubtitleTime(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const m = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(s);
  if (!m) return null;
  const h = m[1] === undefined ? 0 : Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const frac = m[4] === undefined ? 0 : Number(m[4]) / 10 ** m[4].length;
  if (!(min < 60) || !(sec < 60)) return null;
  return h * 3600 + min * 60 + sec + frac;
}

/** 去掉 HTML 类标记（`<i>` / `{\an8}` 之外的 ASS 覆写不处理）并解码常见实体。 */
function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\\N/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** 时间块（SRT / VTT）解析。 */
function parseTimedBlocks(body: string, format: 'srt' | 'vtt'): SubtitleParseResult {
  const blocks = body.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  let dropped = 0;
  for (const block of blocks) {
    const lines = block.split('\n');
    const timingAt = lines.findIndex((l) => l.includes('-->'));
    if (timingAt < 0) {
      // `WEBVTT` 头 / `NOTE` 注释 / 序号行单独成块 —— 都不算丢弃。
      continue;
    }
    const timing = lines[timingAt]!;
    const [left, right] = timing.split('-->');
    // 右侧可能带 VTT 的 cue 设置（`align:start position:10%`），只取第一个词。
    const endRaw = (right ?? '').trim().split(/\s+/)[0] ?? '';
    const start = parseSubtitleTime(left ?? '');
    const end = parseSubtitleTime(endRaw);
    const text = cleanCueText(lines.slice(timingAt + 1).join('\n'));
    if (start === null || end === null || !(end > start) || !text) {
      dropped += 1;
      continue;
    }
    cues.push({ start, end, text });
  }
  return finishCues(format, cues, dropped);
}

/**
 * LRC 解析（歌词）。
 *
 * 三种真实存在的写法：一行一个时间戳、一行多个时间戳（副歌复用同一句）、
 * 以及 `[offset:±ms]` 全局位移（正数 = 整体更晚）。结束时间取**下一条不同时刻**
 * 的开始（歌词的语义就是一直唱到下一句）；同一时刻的多行（双语歌词的原文 /
 * 译文）共享同一段，不在这里丢 —— 交给 `planSubtitleTracks` 分轨。最后一条
 * 没有下一条，给 `LRC_TAIL_SEC`。
 */
const LRC_TAIL_SEC = 6;

/** `[mm:ss.xx]` 的分钟/秒是**独立字段**（分钟可以超过 59），不能拼回时间串再解析。 */
function lrcStampTime(minRaw: string, secRaw: string, fracRaw?: string): number | null {
  const min = Number(minRaw);
  const sec = Number(secRaw);
  if (!Number.isFinite(min) || !Number.isFinite(sec) || !(sec < 60)) return null;
  const frac = fracRaw === undefined ? 0 : Number(fracRaw) / 10 ** fracRaw.length;
  return min * 60 + sec + frac;
}

function parseLrc(body: string): SubtitleParseResult {
  const lines = body.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const stamp = /^\s*\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/;
  let shift = 0;
  const raw: { start: number; text: string }[] = [];
  for (const line of lines) {
    const off = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(line);
    if (off) {
      const ms = Number(off[1]);
      if (Number.isFinite(ms)) shift = ms / 1000;
      continue;
    }
    let rest = line;
    const times: number[] = [];
    for (;;) {
      const m = stamp.exec(rest);
      if (!m) break;
      const start = lrcStampTime(m[1]!, m[2]!, m[3]);
      if (start !== null) times.push(start);
      rest = rest.slice(m[0].length);
    }
    if (times.length === 0) continue;
    const text = cleanCueText(rest);
    if (!text) continue;
    for (const start of times) raw.push({ start: start + shift, text });
  }
  raw.sort((a, b) => a.start - b.start);
  const cues: SubtitleCue[] = [];
  let dropped = 0;
  for (let i = 0; i < raw.length; ) {
    const start = raw[i]!.start;
    // 同一时刻的一组（双语歌词的原文 + 译文）共享同一个结束时刻。
    let j = i + 1;
    while (j < raw.length && Math.abs(raw[j]!.start - start) < 1e-6) j++;
    if (start < 0) {
      dropped += j - i;
      i = j;
      continue;
    }
    const next = raw[j];
    const end = next && next.start > start ? next.start : start + LRC_TAIL_SEC;
    for (let k = i; k < j; k++) cues.push({ start, end, text: raw[k]!.text });
    i = j;
  }
  return finishCues('lrc', cues, dropped);
}

/** 统一收尾：排序、去重、时长检查、上限、丢弃计数。重叠条目原样保留（由导入层分轨）。 */
function finishCues(format: SubtitleFormat, input: SubtitleCue[], dropped: number): SubtitleParseResult {
  const cues = [...input].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: SubtitleCue[] = [];
  let lost = dropped;
  const seen = new Set<string>();
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    if (out.length >= MAX_SUBTITLE_CUES) {
      lost += 1;
      continue;
    }
    const key = `${cue.start.toFixed(3)}|${cue.end.toFixed(3)}|${cue.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    /*
     * **不压掉重叠**：同一条视觉轨不装重叠片段（`VisualTrack` 的不变量）在导入时
     * 靠 `planSubtitleTracks` 分轨满足。双语字幕（同一时刻两句）与 SRT 的重叠块
     * 都要保留下来；这里只挡真正零长 / 过短、剪不出片段的条目。
     */
    if (!(cue.end - cue.start >= 0.02)) {
      lost += 1;
      continue;
    }
    out.push({ start: cue.start, end: cue.end, text: cue.text.slice(0, MAX_SUBTITLE_TEXT) });
  }
  return { format, cues: out, dropped: lost };
}

/**
 * 字节 → 文本。**不能直接 `File.text()`**：它按 UTF-8 解，而中文 SRT / LRC
 * 里有相当一部分是 GBK / GB18030 存的 —— 直接读会得到一整片替换字符，
 * 而用户看到的是「导入成功、字幕全是问号」。
 *
 * 判据是「UTF-8 解码出现 U+FFFD」：合法 UTF-8 里不会出现它。有 BOM 时按 BOM
 * 走（UTF-16 的字节在 UTF-8 看来同样全是坏序列，会误判成 GBK）。
 */
export function decodeSubtitleBytes(raw: ArrayBuffer | Uint8Array): string {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
  } catch {
    // 既不是 UTF-8 也不是 GB18030：交回 UTF-8 的结果（至少能看见部分内容）。
    return utf8;
  }
}

/**
 * 解析一个字幕/歌词文件。扩展名不认识时返回 `null`（调用方继续当普通素材处理）。
 * 认识但一条都解不出来时返回 `cues: []` —— 那种情况要明确报错，而不是静默当成空文件。
 */
export function parseSubtitle(name: string, raw: string): SubtitleParseResult | null {
  const format = subtitleFormatOf(name);
  if (!format) return null;
  const body = raw.replace(/^\uFEFF/, '');
  if (format === 'lrc') return parseLrc(body);
  return parseTimedBlocks(body, format);
}
