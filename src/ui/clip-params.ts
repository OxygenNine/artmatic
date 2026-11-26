/**
 * clip-params.ts — 「多选批量改参数」的**判据与参数表**（纯逻辑，无 DOM）。
 *
 * 规则（需求原话）：只有当所有选中片段提供的可修改参数在**数量、类型、顺序**
 * 上都相同时，才允许一起改。这条判据落成一张 `BatchParamDef[]`：
 *
 *   `shapeOf(clip)` 给出这条片段的参数表（或 `null` = 它没有可批量的参数）；
 *   把所有片段的表逐项比对（键 + 类型 + 枚举域），全等才返回第一张表。
 *
 * 为什么不是「按参数名求交集」：交集会让「字幕 + 算法片段」也能同时改
 * 恰好同名的 `size`，而两者的 `size` 一个是字号、一个是网格边长。需求里
 * 「数量 / 类型 / 顺序都要一致」正是为了排除这种看起来能改、实际改错的情况。
 *
 * 参数表是**数据**：`read` / `write` 都按片段种类分派，所以同一张表可以
 * 作用在任意多条片段上，不需要为「字幕 × 12」写一份特殊实现。
 */

import { getGenerator } from '../algos/registry';
import {
  SUBTITLE_PARAMS,
  applySubtitleParam,
  defaultSubtitleStyle,
  type SubtitleParamKey,
} from '../core/subtitle';
import type { AnyClip, SourceClip } from '../core/schema';
import { resolveLabel, type Label, type Translate } from '../i18n/label';

export type BatchParamType = 'range' | 'select' | 'color' | 'checkbox' | 'font';

export interface BatchParamDef {
  /** 形状签名的一部分：`<域>.<键>:<类型>[:<枚举域>]`。 */
  id: string;
  labelKey: Label;
  type: BatchParamType;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly { value: string; labelKey: Label }[];
  read: (clip: AnyClip) => number | string;
  write: (clip: AnyClip, value: number | string) => void;
}

/** 值相等判据：数字与字符串都走 `Object.is`（NaN 不该被当成相等）。 */
export function sameValue(a: number | string, b: number | string): boolean {
  return Object.is(a, b);
}

/* ------------------------------------------------------------- 字幕 */

function subtitleDefs(): BatchParamDef[] {
  return SUBTITLE_PARAMS.filter((p) => p.batch).map((p) => {
    const key = p.key as Exclude<SubtitleParamKey, 'text'>;
    const type: BatchParamType =
      p.type === 'font' ? 'font' : p.type === 'range' ? 'range' : p.type === 'checkbox' ? 'checkbox' : p.type === 'color' ? 'color' : 'select';
    const enumDomain = p.options ? p.options.map((o) => o.value).join(',') : '';
    return {
      id: `sub.${key}:${type}${enumDomain ? `:${enumDomain}` : ''}`,
      labelKey: p.labelKey,
      type,
      min: p.min,
      max: p.max,
      step: p.step,
      options: p.options,
      read: (clip) => {
        if (clip.kind !== 'source' || clip.source.type !== 'subtitle') return 0;
        const v = clip.source.style[key];
        return typeof v === 'boolean' ? (v ? 1 : 0) : v;
      },
      write: (clip, value) => {
        if (clip.kind !== 'source' || clip.source.type !== 'subtitle') return;
        applySubtitleParam(clip.source.style, key, value);
      },
    };
  });
}

/* ------------------------------------------------------------- 算法 */

const ALGO_BATCH_TYPES = new Set(['range', 'checkbox', 'select', 'color']);

function algoDefs(clip: SourceClip & { source: { type: 'algo' } }): BatchParamDef[] | null {
  const def = getGenerator(clip.source.generator);
  if (!def) return null;
  return def.params
    .filter((p) => ALGO_BATCH_TYPES.has(p.type))
    .map((p) => {
      const type = p.type as 'range' | 'checkbox' | 'select' | 'color';
      const enumDomain = p.type === 'select' ? p.options.map((o) => o.value).join(',') : '';
      return {
        // 生成器 id 不进签名：不同生成器只要**键 / 类型 / 枚举域**全同，
        // 就满足需求里的「数量类型顺序都相同」，写入也确实是同一个键。
        id: `algo.${p.key}:${type}${enumDomain ? `:${enumDomain}` : ''}`,
        labelKey: p.labelKey,
        type,
        min: p.type === 'range' ? p.min : undefined,
        max: p.type === 'range' ? p.max : undefined,
        step: p.type === 'range' ? p.step : undefined,
        options: p.type === 'select' ? p.options : undefined,
        read: (c) => {
          if (c.kind !== 'source' || c.source.type !== 'algo') return 0;
          const raw = c.source.params[p.key] ?? p.defaultValue;
          return p.type === 'range' || p.type === 'checkbox' ? Number(raw) : String(raw);
        },
        write: (c, value) => {
          if (c.kind !== 'source' || c.source.type !== 'algo') return;
          c.source.params[p.key] =
            p.type === 'range' || p.type === 'checkbox' ? Number(value) : String(value);
        },
      } satisfies BatchParamDef;
    });
}

/* ------------------------------------------------------------- 纯色 */

function solidDefs(): BatchParamDef[] {
  return [
    {
      id: 'solid.color:color',
      labelKey: 'insp.color',
      type: 'color',
      read: (clip) => (clip.kind === 'source' && clip.source.type === 'solid' ? clip.source.color : '#000000'),
      write: (clip, value) => {
        if (clip.kind === 'source' && clip.source.type === 'solid' && typeof value === 'string') {
          clip.source.color = value;
        }
      },
    },
  ];
}

/* ------------------------------------------------------------- 分派 */

/** 这条片段自己提供的可批量参数表；`null` = 它没有（或种类不支持批量）。 */
export function paramShapeOf(clip: AnyClip): BatchParamDef[] | null {
  if (clip.kind !== 'source') return null;
  if (clip.source.type === 'subtitle') return subtitleDefs();
  if (clip.source.type === 'algo') return algoDefs(clip as SourceClip & { source: { type: 'algo' } });
  if (clip.source.type === 'solid') return solidDefs();
  return null;
}

/**
 * 多选的共享参数表。**全等才返回**（数量 / 类型 / 顺序 / 枚举域）。
 * 任意一条没有参数表也算不一致 —— 否则「字幕 + 图片」会显示一张只作用于
 * 字幕的表，而用户以为参数对两条都生效了。
 */
export function batchParamsOf(clips: readonly AnyClip[]): BatchParamDef[] | null {
  if (clips.length < 2) return null;
  const first = paramShapeOf(clips[0]!);
  if (!first || first.length === 0) return null;
  const sig = first.map((d) => d.id).join('|');
  for (let i = 1; i < clips.length; i++) {
    const other = paramShapeOf(clips[i]!);
    if (!other || other.length !== first.length) return null;
    if (other.map((d) => d.id).join('|') !== sig) return null;
  }
  return first;
}

/** 选中的这些片段里，至少有一条**本来就有**可批量参数（用于区分「不一致」与「都没有」）。 */
export function anyParamBearing(clips: readonly AnyClip[]): boolean {
  return clips.some((c) => (paramShapeOf(c)?.length ?? 0) > 0);
}

/** 参数标签。字幕 / 纯色用 i18n 键，算法参数走生成器自己的 Label 契约。 */
export function batchParamLabel(def: BatchParamDef, tr: Translate): string {
  return resolveLabel(def.labelKey, tr);
}

/* ---------------------------------------------------- 基础属性的共同性 */

export function allSource(clips: readonly AnyClip[]): clips is readonly (SourceClip)[] {
  return clips.length > 0 && clips.every((c) => c.kind === 'source');
}

export function allAudio(clips: readonly AnyClip[]): boolean {
  return clips.length > 0 && clips.every((c) => c.kind === 'audio');
}

/** 一组片段的某个数值是否全部相同（不同 ⇒ 显示 mixed）。 */
export function sharedNumber(clips: readonly AnyClip[], read: (c: AnyClip) => number): number | null {
  if (!clips.length) return null;
  const first = read(clips[0]!);
  for (let i = 1; i < clips.length; i++) if (!sameValue(first, read(clips[i]!))) return null;
  return first;
}

export function sharedString(clips: readonly AnyClip[], read: (c: AnyClip) => string): string | null {
  if (!clips.length) return null;
  const first = read(clips[0]!);
  for (let i = 1; i < clips.length; i++) if (read(clips[i]!) !== first) return null;
  return first;
}

/** 字幕默认样式（给导入 / 新建共用）。 */
export function subtitleDefaultStyle() {
  return defaultSubtitleStyle();
}
