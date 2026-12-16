import { describe, expect, it } from 'vitest';
import {
  getCapabilities,
  getTypographyCapabilities,
  selectTypographyCapabilities,
  serializeParam,
  TYPOGRAPHY_CAPABILITY_SECTIONS,
} from '../../src/agent/capabilities';
import { TOOL_TEXT_LIMIT } from '../../src/agent/llm/executor';
import { ALGO_CATALOG } from '../../src/algos/catalog';
import { EFFECT_CATALOG } from '../../src/effects/catalog';
import { LOCALES } from '../../src/i18n/locales';
import type { ParamDef } from '../../src/effects/types';

describe('参数表序列化', () => {
  it('剥离 visibleWhen（函数过不了 JSON）', () => {
    const param: ParamDef = {
      key: 'speed',
      labelKey: { text: 'Speed' },
      type: 'range',
      min: 0,
      max: 4,
      step: 0.01,
      defaultValue: 1,
      visibleWhen: (v) => v.sync !== 'beat',
    };
    const out = serializeParam(param);
    expect(out).toMatchObject({ key: 'speed', type: 'range', min: 0, max: 4, step: 0.01, defaultValue: 1 });
    expect('visibleWhen' in out).toBe(false);
    expect(out.curvable).toBe(true);
    // 必须能过 JSON 往返（这就是「能不能给模型」的判据）。
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
  });

  it('select 的选项带解析后的标签，且非 range 不可打关键帧', () => {
    const param: ParamDef = {
      key: 'sync',
      labelKey: 'fx.clock.sync',
      type: 'select',
      defaultValue: 'free',
      options: [
        { value: 'free', labelKey: 'fx.clock.syncFree' },
        { value: 'beat', labelKey: 'fx.clock.syncBeat' },
      ],
    };
    const out = serializeParam(param);
    expect(out.curvable).toBe(false);
    expect(out.options?.map((o) => o.value)).toEqual(['free', 'beat']);
    expect(out.options?.[0]?.label).not.toBe('fx.clock.syncFree');
  });

  it('bitmask / pattern / text 的形状被保留', () => {
    const bitmask: ParamDef = {
      key: 'rule',
      labelKey: { text: 'Rule' },
      type: 'bitmask',
      bits: 18,
      defaultValue: 6152,
      groups: [
        { labelKey: { text: 'Birth' }, bits: 9, style: 'count' },
        { labelKey: { text: 'Survive' }, bits: 9, style: 'count' },
      ],
    };
    const out = serializeParam(bitmask);
    expect(out.bits).toBe(18);
    expect(out.groups?.map((g) => g.bits)).toEqual([9, 9]);

    const pattern: ParamDef = {
      key: 'seedPattern',
      labelKey: { text: 'Seed' },
      type: 'pattern',
      defaultValue: '',
      mode: '1d',
      editorSize: 32,
    };
    expect(serializeParam(pattern)).toMatchObject({ mode: '1d', editorSize: 32 });

    const text: ParamDef = {
      key: 'words',
      labelKey: { text: 'Words' },
      type: 'text',
      defaultValue: 'A,B',
      multiline: true,
    };
    expect(serializeParam(text)).toMatchObject({ multiline: true });
  });
});

describe('getCapabilities', () => {
  it('ids 档只给 id（省上下文）', () => {
    const caps = getCapabilities();
    expect(caps.effects.length).toBeGreaterThan(50);
    expect(caps.effects.every((e) => !('params' in e))).toBe(true);
    expect(caps.generators.every((g) => typeof g.kind === 'string')).toBe(true);
  });

  it('params 档按 id 过滤并带参数表', () => {
    const caps = getCapabilities({ detail: 'params', ids: ['blur', 'scene-ripple'] });
    expect(caps.effects.map((e) => e.id)).toEqual(['blur']);
    expect(caps.generators.map((g) => g.id)).toEqual(['scene-ripple']);
    const blur = caps.effects[0]!;
    expect(blur.name).toBeTruthy();
    expect(blur.params?.length).toBeGreaterThan(0);
    expect(blur.flags?.prePasses).toBeGreaterThan(0);
    // 参数键必须是 JSON 安全的纯数据
    expect(JSON.parse(JSON.stringify(blur.params))).toEqual(blur.params);
  });

  it('未知 id 被忽略而不是报错', () => {
    const caps = getCapabilities({ detail: 'params', ids: ['definitely-not-a-def'] });
    expect(caps.effects).toEqual([]);
    expect(caps.generators).toEqual([]);
    expect(caps.transitions).toEqual([]);
  });

  it('特效读的是 Agent 详细说明；生成器与转场接目录 descKey', () => {
    const zh = LOCALES['zh-CN'] as Record<string, string>;
    const caps = getCapabilities({ detail: 'params', ids: ['blur', 'game-of-life', 'fade'] });
    const blur = caps.effects.find((e) => e.id === 'blur');
    expect(blur?.desc).toBe(zh[EFFECT_CATALOG.blur!.agentDescKey]);
    expect(blur?.desc).not.toBe(zh[EFFECT_CATALOG.blur!.descKey]);
    expect(caps.generators.find((g) => g.id === 'game-of-life')?.desc).toBe(
      zh[ALGO_CATALOG['game-of-life']!.descKey],
    );
    expect(caps.transitions.find((t) => t.id === 'fade')?.desc).toBeTruthy();
  });

  it('缓存会随 detail 切换（不会把 ids 档的结果当成 params 档）', () => {
    const a = getCapabilities();
    const b = getCapabilities({ detail: 'params' });
    expect(a.effects[0]).not.toBe(b.effects[0]);
  });

  it('两档都带别名表（模型第一次选 def 时就要能用中文名）', () => {
    for (const detail of ['ids', 'params'] as const) {
      const caps = getCapabilities({ detail });
      expect(caps.defAliases.effects['辉光']).toBe('glow');
      expect(caps.defAliases.generators['生命游戏']).toBe('game-of-life');
      // 转场的中文名来自 `catalog-info.ts`，与界面同源。
      expect(Object.values(caps.defAliases.transitions)).toContain('CrossZoom');
      expect(JSON.parse(JSON.stringify(caps.defAliases))).toEqual(caps.defAliases);
    }
  });
});

describe('getTypographyCapabilities', () => {
  it('给出图形种类、生成器与主题', () => {
    const caps = getTypographyCapabilities(null);
    expect(caps.shapeKinds).toContain('rect');
    expect(caps.shapeKinds).toContain('svg');
    expect(caps.generators.length).toBeGreaterThan(10);
    expect(caps.generators.every((g) => g.params.length >= 0 && g.id.length > 0)).toBe(true);
    expect(caps.themes.length).toBeGreaterThan(0);
    expect(caps.layoutOps).toEqual(['align', 'distribute', 'grid', 'row', 'column']);
    expect(JSON.parse(JSON.stringify(caps))).toEqual(caps);
  });

  it('单位与生成器语义是能力清单的一部分（不是靠渲染图反推）', () => {
    const caps = getTypographyCapabilities(null);
    expect(caps.units.frame).toContain('RADIANS');
    expect(caps.units.shapeInner).toContain('px');
    expect(caps.units.shapeWaist).toContain('ratio');
    expect(caps.units.generator).toContain('0..100');
    // 两套阴影单位在能力清单里分开写清楚（元素 px / 文字字号倍数）
    expect(caps.units.text).toContain('DOCUMENT PX');
    expect(caps.units.text).toContain('MULTIPLES OF fontSize');
    // 布局 margin 与默认边距可查
    expect(caps.units.layout).toContain('margin');
    expect(caps.units.layout).toContain('0.06');
    // 主题带完整槽位色值、字体三档清单存在
    expect(Object.keys(caps.themes[0]!.colors).length).toBeGreaterThan(0);
    expect(caps.fonts.builtin.length).toBeGreaterThan(0);

    const rings = caps.generators.find((g) => g.id === 'rings');
    expect(rings?.notes).toBeTruthy();
    expect(rings?.notes).toContain('clamped');
    // 参数表本身仍是纯数据（能过 JSON）。
    expect(JSON.parse(JSON.stringify(rings?.params))).toEqual(rings?.params);
  });

  it('图标在能力清单里出现（否则模型连试都不会试）', () => {
    const caps = getTypographyCapabilities(null);
    expect(caps.icons.tool).toBe('typo_add_icons');
    // 名字是英文 kebab-case：搜索工具与「先翻译再用」这条必须写明。
    expect(caps.icons.search).toContain('typo_search_icons');
    expect(caps.icons.naming).toContain('NAME');
    expect(caps.icons.defaults).toContain('none');
  });
});

describe('selectTypographyCapabilities 分段读取', () => {
  const caps = getTypographyCapabilities(null);

  it('不传 sections 只返回索引（段键 + 字数 + totalChars），不返回正文', () => {
    const r = selectTypographyCapabilities(caps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const idx = r.data as { index: true; totalChars: number; sections: { key: string; chars: number }[] };
    expect(idx.index).toBe(true);
    expect(idx.totalChars).toBeGreaterThan(40_000);
    expect(idx.sections.map((s) => s.key)).toEqual([...TYPOGRAPHY_CAPABILITY_SECTIONS]);
    expect(idx.sections.every((s) => s.chars > 0)).toBe(true);
    expect(JSON.stringify(idx).length).toBeLessThan(2_000);
  });

  it('sections 只返回请求的顶层段', () => {
    const r = selectTypographyCapabilities(caps, { sections: ['units', 'fonts'] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const data = r.data as Partial<typeof caps>;
    expect(Object.keys(data).sort()).toEqual(['fonts', 'units']);
    expect(data.units).toEqual(caps.units);
    expect(data.fonts).toEqual(caps.fonts);
  });

  it('generatorIds 可单独使用（等价于只要 generators）并做过滤', () => {
    const r = selectTypographyCapabilities(caps, { generatorIds: ['rings'] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const data = r.data as Partial<typeof caps>;
    expect(Object.keys(data)).toEqual(['generators']);
    expect(data.generators?.map((g) => g.id)).toEqual(['rings']);
  });

  it('未知段名报错并带回合法段名（不静默返回空对象）', () => {
    const r = selectTypographyCapabilities(caps, { sections: ['nope', 'units'] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.unknown).toEqual(['nope']);
    expect(r.validSections).toContain('units');
    expect(r.validSections).toContain('generators');
  });

  it('每一段单独取都落在 20k 工具结果上限内（含 generators 全量）', () => {
    for (const section of TYPOGRAPHY_CAPABILITY_SECTIONS) {
      const r = selectTypographyCapabilities(caps, { sections: [section] });
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      // executor 还会包一层 {"ok":true,"data":...}；留出 100 字节余量。
      expect(JSON.stringify({ ok: true, data: r.data }).length, section).toBeLessThan(TOOL_TEXT_LIMIT - 100);
    }
  });
});
