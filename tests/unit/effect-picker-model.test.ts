import { describe, expect, it } from 'vitest';
import {
  EMPTY_FILTER,
  activeFilterCount,
  buildItems,
  filterItems,
  groupItems,
  intentChips,
  sortItems,
  toggleIn,
  type EffectItem,
} from '../../src/ui/effect-picker/picker-model';
import { ARCHIVE_EFFECT_GROUP } from '../../src/effects/catalog';
import { EFFECT_INTENTS, type EffectIntentId } from '../../src/effects/taxonomy';
import { LOCALES } from '../../src/i18n/locales';
import type { MessageKey } from '../../src/i18n/locales';

const tr = (key: MessageKey): string => LOCALES['zh-CN'][key];

const ITEMS = buildItems(tr);
const byId = (id: string): EffectItem => {
  const hit = ITEMS.find((i) => i.id === id);
  if (!hit) throw new Error(`没有 ${id}`);
  return hit;
};

describe('选择器模型：建造条目', () => {
  it('条目数与注册表一致，名称 / 说明 / 意图名都翻译过', () => {
    expect(ITEMS.length).toBeGreaterThan(50);
    expect(new Set(ITEMS.map((i) => i.id)).size).toBe(ITEMS.length);
    for (const item of ITEMS) {
      expect(item.name.startsWith('fx.'), `${item.id} 的名称没翻译`).toBe(false);
      expect(item.desc.startsWith('fx.'), `${item.id} 的说明没翻译`).toBe(false);
      expect(item.intentLabel.startsWith('fx.'), `${item.id} 的意图没翻译`).toBe(false);
    }
    expect(byId('bleach').intentLabel).toBe('调色');
  });
});

describe('选择器模型：搜索', () => {
  it('按名称 / id / 说明 / 意图搜', () => {
    expect(filterItems(ITEMS, { ...EMPTY_FILTER, query: '霓虹' }).map((i) => i.id)).toContain('neon-edges');
    expect(filterItems(ITEMS, { ...EMPTY_FILTER, query: 'kino' }).map((i) => i.id).sort()).toEqual([
      'kino-datamosh',
      'kino-feedback',
    ]);
    expect(filterItems(ITEMS, { ...EMPTY_FILTER, query: '颜色' }).map((i) => i.id)).toContain('bleach');
    expect(filterItems(ITEMS, { ...EMPTY_FILTER, query: '扭曲' }).map((i) => i.id)).toContain('melt');
  });

  it('按拼音搜：全拼 / 连写 / 首字母都能命中', () => {
    const hit = (q: string): string[] => filterItems(ITEMS, { ...EMPTY_FILTER, query: q }).map((i) => i.id);
    expect(hit('xiang su hua')).toContain('pixelate');
    expect(hit('xiangsuhua')).toContain('pixelate');
    expect(hit('xsh')).toContain('pixelate');
  });

  it('大小写与首尾空格不影响，搜不到就是空', () => {
    expect(filterItems(ITEMS, { ...EMPTY_FILTER, query: 'VHS' }).map((i) => i.id)).toEqual(
      filterItems(ITEMS, { ...EMPTY_FILTER, query: '  vhs ' }).map((i) => i.id),
    );
    expect(filterItems(ITEMS, { ...EMPTY_FILTER, query: 'zzzz-not-a-thing' })).toEqual([]);
  });
});

describe('选择器模型：筛选与排序', () => {
  it('意图维度内部取 OR，与搜索之间取 AND', () => {
    const hit = filterItems(ITEMS, { ...EMPTY_FILTER, intents: ['distort', 'degrade'] });
    expect(hit.length).toBeGreaterThan(0);
    for (const i of hit) expect<EffectIntentId[]>(['distort', 'degrade']).toContain(i.intent);
    const both = filterItems(ITEMS, { query: '像素', intents: ['degrade'] });
    for (const i of both) {
      expect(i.intent).toBe('degrade');
      expect(i.haystack).toContain('像素');
    }
  });

  it('筛选 chip 覆盖全部意图且都有文案', () => {
    expect(intentChips(tr).map((c) => c.id)).toEqual(EFFECT_INTENTS.map((d) => d.id));
    for (const c of intentChips(tr)) expect(c.label.startsWith('fx.')).toBe(false);
  });

  it('名称排序按本地化比较，默认排序不动入参', () => {
    const sorted = sortItems(ITEMS, 'name');
    expect(sorted.length).toBe(ITEMS.length);
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i - 1]!.name.localeCompare(sorted[i]!.name, 'zh-Hans-CN')).toBeLessThanOrEqual(0);
    }
    const input = ITEMS.slice(0, 10);
    const snapshot = input.map((i) => i.id);
    sortItems(input, 'name');
    expect(input.map((i) => i.id)).toEqual(snapshot);
  });
});

describe('选择器模型：分组', () => {
  it('组序恒为意图表顺序，归档组最后，全部条目恰好分完', () => {
    const groups = groupItems(ITEMS, tr);
    const nonArchive = groups.filter((g) => g.id !== ARCHIVE_EFFECT_GROUP);
    const ids = nonArchive.map((g) => g.id);
    const expected = EFFECT_INTENTS.map((d) => d.id).filter((id) => ITEMS.some((it) => !it.archived && it.intent === id));
    expect(ids).toEqual(expected);
    expect(groups[groups.length - 1]!.id).toBe(ARCHIVE_EFFECT_GROUP);
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(ITEMS.length);
    for (const g of groups) {
      for (const it of g.items) {
        if (g.id === ARCHIVE_EFFECT_GROUP) expect(it.archived).toBe(true);
        else {
          expect(it.archived).toBe(false);
          expect(it.intent).toBe(g.id);
        }
      }
    }
  });

  it('空组不出现，组内保持传入顺序，归档不混进意图组', () => {
    const only = ITEMS.filter((i) => i.intent === 'tear' && !i.archived);
    const groups = groupItems(only, tr);
    expect(groups.map((g) => g.id)).toEqual(['tear']);
    expect(groups[0]!.items.map((i) => i.id)).toEqual(only.map((i) => i.id));
    const archived = new Set(ITEMS.filter((i) => i.archived).map((i) => i.id));
    for (const g of groupItems(ITEMS, tr)) {
      if (g.id === ARCHIVE_EFFECT_GROUP) continue;
      for (const it of g.items) expect(archived.has(it.id)).toBe(false);
    }
  });
});

describe('选择器模型：工具', () => {
  it('toggleIn 逐项切换', () => {
    let list: string[] = [];
    list = toggleIn(list, 'a');
    list = toggleIn(list, 'b');
    expect(list).toEqual(['a', 'b']);
    list = toggleIn(list, 'a');
    expect(list).toEqual(['b']);
  });

  it('activeFilterCount 把搜索也算一项', () => {
    expect(activeFilterCount(EMPTY_FILTER)).toBe(0);
    expect(activeFilterCount({ ...EMPTY_FILTER, query: 'a' })).toBe(1);
    expect(activeFilterCount({ ...EMPTY_FILTER, query: '   ' })).toBe(0);
    expect(activeFilterCount({ ...EMPTY_FILTER, intents: ['distort'] })).toBe(1);
  });
});
