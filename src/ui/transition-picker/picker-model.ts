/**
 * picker-model.ts — 转场选择器的**纯逻辑**：建造条目、搜索、筛选、排序。
 *
 * 分组与特效共用同一套画面意图（`effects/taxonomy.ts`）：转场也按「画面怎么
 * 过去」分组，不再是一张平铺长表。全部是纯函数，翻译函数从外面传进来。
 */

import { transitionCatalogInfo } from '../../effects/transitions/catalog-info';
import { listTransitions } from '../../effects/transitions/registry';
import {
  TRANSITION_INTENTS,
  transitionIntentOf,
  type TransitionIntentId,
} from '../../effects/taxonomy';
import type { MessageKey } from '../../i18n/locales';

export type Translate = (key: MessageKey) => string;

export type TransitionView = 'grid' | 'list';
export type TransitionSort = 'name' | 'author' | 'id';

export const TRANSITION_SORTS: TransitionSort[] = ['name', 'author', 'id'];

export interface TransitionItem {
  /** 上游 id，也是工程里 `TransitionRef.defId` 与缩略图文件名。 */
  id: string;
  /** 已翻译的中文名。 */
  name: string;
  /** 已翻译的一句话说明。 */
  desc: string;
  author: string;
  license: string;
  /** 可编辑参数个数。 */
  paramCount: number;
  intent: TransitionIntentId;
  /** 已翻译的意图名。 */
  intentLabel: string;
  /** 搜索用的**预折叠**小写串：id + 中文名 + 说明 + 作者 + 意图名。 */
  haystack: string;
}

function intentLabelOf(id: TransitionIntentId, tr: Translate): string {
  const def = TRANSITION_INTENTS.find((x) => x.id === id) ?? TRANSITION_INTENTS[TRANSITION_INTENTS.length - 1]!;
  return tr(def.labelKey);
}

/** 建造全部条目。跟目录顺序（已按 id 排序）。 */
export function buildItems(tr: Translate): TransitionItem[] {
  return listTransitions().map((e) => {
    const info = transitionCatalogInfo(e.id);
    const name = info ? tr(info.nameKey) : e.id;
    const desc = info ? tr(info.descKey) : '';
    const intent = transitionIntentOf(e.id);
    const intentLabel = intentLabelOf(intent, tr);
    return {
      id: e.id,
      name,
      desc,
      author: e.author,
      license: e.license,
      paramCount: e.params.length,
      intent,
      intentLabel,
      haystack: [e.id, name, desc, e.author, intent, intentLabel].join(' ').toLowerCase(),
    };
  });
}

export interface TransitionFilterState {
  query: string;
  intents?: readonly TransitionIntentId[];
}

export const EMPTY_TRANSITION_FILTER: TransitionFilterState = { query: '', intents: [] };

/** 只按关键词与意图过滤。空查询且无意图返回原数组的浅拷。 */
export function filterItems(
  items: readonly TransitionItem[],
  f: TransitionFilterState,
): TransitionItem[] {
  const q = f.query.trim().toLowerCase();
  const intents = new Set(f.intents ?? []);
  if (!q && intents.size === 0) return items.slice();
  return items.filter((it) => {
    if (intents.size > 0 && !intents.has(it.intent)) return false;
    if (q && !it.haystack.includes(q)) return false;
    return true;
  });
}

/**
 * 排序。`name` 走本地化比较；`id` 是目录的原生顺序；`author` 按作者分组、
 * 组内按中文名。
 */
export function sortItems(items: readonly TransitionItem[], sort: TransitionSort): TransitionItem[] {
  const out = items.slice();
  const byName = (a: TransitionItem, b: TransitionItem): number =>
    a.name.localeCompare(b.name, 'zh-Hans-CN') || a.id.localeCompare(b.id);
  if (sort === 'author') {
    out.sort((a, b) => a.author.localeCompare(b.author) || byName(a, b));
  } else if (sort === 'name') {
    out.sort(byName);
  } else {
    out.sort((a, b) => a.id.localeCompare(b.id));
  }
  return out;
}

export interface TransitionGroup {
  id: TransitionIntentId;
  label: string;
  items: TransitionItem[];
}

/** 按画面意图分组。空组不出现；组序固定为 `TRANSITION_INTENTS` 的顺序。 */
export function groupItems(items: readonly TransitionItem[], tr: Translate): TransitionGroup[] {
  const byId = new Map<TransitionIntentId, TransitionItem[]>();
  for (const it of items) {
    const list = byId.get(it.intent);
    if (list) list.push(it);
    else byId.set(it.intent, [it]);
  }
  const groups: TransitionGroup[] = [];
  for (const def of TRANSITION_INTENTS) {
    const list = byId.get(def.id);
    if (list && list.length > 0) groups.push({ id: def.id, label: tr(def.labelKey), items: list });
  }
  return groups;
}

/** 逐项依次切换（筛选 chip 用）。 */
export function toggleIn<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** 筛选面板的意图 chip。 */
export function intentChips(tr: Translate): { id: TransitionIntentId; label: string }[] {
  return TRANSITION_INTENTS.map((d) => ({ id: d.id, label: tr(d.labelKey) }));
}

/** 供底部读数用：本次选中的显示名（`''` = 无转场，由调用方给文案）。 */
export function labelOf(items: readonly TransitionItem[], id: string): string | null {
  return items.find((it) => it.id === id)?.name ?? null;
}
