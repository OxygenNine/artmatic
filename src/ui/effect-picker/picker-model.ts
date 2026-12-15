/**
 * picker-model.ts — 特效选择器的**纯逻辑**：建造条目、搜索、筛选、排序。
 *
 * 全部是纯函数（翻译函数从外面传进来），所以可以脱离 DOM 单测。UI 组件只负责
 * 把状态喂进来、把结果画出来。
 *
 * 分组只有一套：`effects/taxonomy.ts` 的画面意图。搜索索引里带意图名与说明，
 * 旧分类 / 标签筛选不再存在。
 */

import {
  ARCHIVE_EFFECT_GROUP,
  EFFECT_CATALOG,
  type EffectGroupId,
} from '../../effects/catalog';
import {
  EFFECT_INTENTS,
  effectIntentOf,
  type EffectIntentId,
} from '../../effects/taxonomy';
import { getEffect, listEffects } from '../../effects/registry';
import { resolveLabel } from '../../i18n/label';
import { pinyinHaystack } from '../../i18n/pinyin';
import type { MessageKey } from '../../i18n/locales';

export type Translate = (key: MessageKey) => string;

export interface EffectItem {
  id: string;
  /** 已翻译的显示名。 */
  name: string;
  /** 已翻译的一句话说明。插件没写说明时是空串（卡片据此不画那一行）。 */
  desc: string;
  intent: EffectIntentId;
  /** 已翻译的意图名（排序与筛选标签要用）。 */
  intentLabel: string;
  /** 搜索用的**预折叠**小写串：id + 名称 + 说明 + 意图名。 */
  haystack: string;
  /** 提供者：`null` = 内置，否则是插件 id。卡片据此打「插件」标。 */
  pluginId: string | null;
  /** 已归档：选择器里只出现在折叠的归档组。 */
  archived: boolean;
}

export type PickerView = 'grid' | 'list';
export type PickerSort = 'default' | 'name';

export const PICKER_SORTS: PickerSort[] = ['default', 'name'];

function intentLabelOf(id: EffectIntentId, tr: Translate): string {
  const def = EFFECT_INTENTS.find((x) => x.id === id) ?? EFFECT_INTENTS[EFFECT_INTENTS.length - 1]!;
  return tr(def.labelKey);
}

function intentDescOf(id: EffectIntentId, tr: Translate): string {
  const def = EFFECT_INTENTS.find((x) => x.id === id) ?? EFFECT_INTENTS[EFFECT_INTENTS.length - 1]!;
  return tr(def.descKey);
}

/** 建造全部条目。 */
export function buildItems(tr: Translate): EffectItem[] {
  const out: EffectItem[] = [];
  for (const { id, pluginId } of listEffects()) {
    const entry = getEffect(id);
    if (!entry) continue;
    const meta = EFFECT_CATALOG[id] ?? null;
    const intent = meta ? effectIntentOf(id) : (entry.meta?.intent ?? 'other');
    const descLabel = meta ? null : (entry.meta?.desc ?? null);
    const name = resolveLabel(entry.nameKey, tr);
    const desc = meta ? tr(meta.descKey) : descLabel ? resolveLabel(descLabel, tr) : '';
    const intentLabel = intentLabelOf(intent, tr);
    const intentDesc = intentDescOf(intent, tr);
    out.push({
      id,
      name,
      desc,
      intent,
      intentLabel,
      haystack: [
        id,
        name,
        desc,
        intent,
        intentLabel,
        intentDesc,
        pinyinHaystack(name),
        pinyinHaystack(intentLabel),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase(),
      pluginId,
      archived: meta?.archived === true,
    });
  }
  return out;
}

export interface FilterState {
  query: string;
  intents: readonly EffectIntentId[];
}

export const EMPTY_FILTER: FilterState = { query: '', intents: [] };

/** 筛选：意图内部取 OR，意图与搜索之间取 AND。 */
export function filterItems(items: readonly EffectItem[], f: FilterState): EffectItem[] {
  const q = f.query.trim().toLowerCase();
  const intents = new Set(f.intents);
  return items.filter((it) => {
    if (intents.size > 0 && !intents.has(it.intent)) return false;
    if (q && !it.haystack.includes(q)) return false;
    return true;
  });
}

/** 排序。`name` 走本地化比较；`default` 保持目录顺序。 */
export function sortItems(items: readonly EffectItem[], sort: PickerSort): EffectItem[] {
  const out = items.slice();
  if (sort === 'name') {
    out.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }
  return out;
}

/** 一组卡片 + 它的小标题。`id` 可能是归档组。 */
export interface EffectGroup {
  id: EffectGroupId;
  label: string;
  items: EffectItem[];
}

/**
 * 按意图切成小标题分组。空组不出现；归档条目统一落到最后那个归档组。
 */
export function groupItems(items: readonly EffectItem[], tr: Translate): EffectGroup[] {
  const byId = new Map<EffectIntentId, EffectItem[]>();
  for (const it of items) {
    if (it.archived) continue;
    const list = byId.get(it.intent);
    if (list) list.push(it);
    else byId.set(it.intent, [it]);
  }
  const groups: EffectGroup[] = [];
  for (const def of EFFECT_INTENTS) {
    const list = byId.get(def.id);
    if (!list || list.length === 0) continue;
    groups.push({ id: def.id, label: tr(def.labelKey), items: list });
  }
  const archived = items.filter((it) => it.archived);
  if (archived.length > 0) {
    groups.push({ id: ARCHIVE_EFFECT_GROUP, label: tr('fx.groupArchive'), items: archived });
  }
  return groups;
}

/** 当前筛选条件里有几项是「非默认」的。 */
export function activeFilterCount(f: FilterState): number {
  return f.intents.length + (f.query.trim() ? 1 : 0);
}

/** 逐项依次切换。 */
export function toggleIn<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** 筛选面板的意图 chip（含名称）。 */
export function intentChips(tr: Translate): { id: EffectIntentId; label: string }[] {
  return EFFECT_INTENTS.map((d) => ({ id: d.id, label: tr(d.labelKey) }));
}
