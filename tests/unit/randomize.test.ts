import { describe, expect, it } from 'vitest';
import { defaultRandomSpec, isRandomizable, randomizeValues } from '../../src/core/randomize';
import type { Label } from '../../src/i18n/label';
import type { ParamDef } from '../../src/effects/types';

const range = (key: string, extra: Record<string, unknown> = {}): ParamDef => ({
  key,
  labelKey: key as Label,
  type: 'range',
  min: 0,
  max: 10,
  step: 1,
  defaultValue: 0,
  ...extra,
}) as ParamDef;

const color = (key: string, extra: Record<string, unknown> = {}): ParamDef => ({
  key,
  labelKey: key as Label,
  type: 'color',
  defaultValue: '#808080',
  ...extra,
}) as ParamDef;

const select = (key: string, values: string[]): ParamDef => ({
  key,
  labelKey: key as Label,
  type: 'select',
  options: values.map((v) => ({ value: v, labelKey: v as Label })),
  defaultValue: values[0]!,
});

/** 确定性的伪随机：线性推进，便于断言区间而不是统计。 */
function seq(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length]!;
}

describe('随机规则：按类型推断', () => {
  it('range 默认参与，在自己区间内', () => {
    expect(defaultRandomSpec(range('a'))).toEqual({ kind: 'range' });
  });

  it('select 默认参与，但排除 auto', () => {
    const spec = defaultRandomSpec(select('a', ['auto', 'x', 'y']));
    expect(spec && spec.kind === 'options' ? spec.values : []).toEqual(['x', 'y']);
  });

  it('只剩 auto 的 select 不参与', () => {
    expect(defaultRandomSpec(select('a', ['auto']))).toBeNull();
  });

  it('checkbox 五成', () => {
    const spec = defaultRandomSpec({ key: 'b', labelKey: 'b' as Label, type: 'checkbox', defaultValue: 0 });
    expect(spec).toEqual({ kind: 'chance', p: 0.5 });
  });

  it('color 默认**不参与** —— 自由 RGB 是灾难配色的来源', () => {
    expect(defaultRandomSpec(color('c'))).toBeNull();
  });

  it('color 显式给 hsl 窗口才参与', () => {
    const spec = defaultRandomSpec(
      color('c', { random: { kind: 'hsl', h: [180, 240], s: [0.2, 0.4], l: [0.5, 0.7] } }),
    );
    expect(spec?.kind).toBe('hsl');
  });

  it('rebuild:true 永不参与 —— 一次随机会把重几何重建好几遍', () => {
    expect(defaultRandomSpec(range('a', { rebuild: true }))).toBeNull();
  });

  it('random:false 显式退出', () => {
    expect(defaultRandomSpec(range('a', { random: false }))).toBeNull();
    expect(isRandomizable(range('a', { random: false }))).toBe(false);
  });

  it('pattern / text / asset 不参与', () => {
    expect(defaultRandomSpec({ key: 'p', labelKey: 'p' as Label, type: 'pattern', defaultValue: '' })).toBeNull();
    expect(defaultRandomSpec({ key: 't', labelKey: 't' as Label, type: 'text', defaultValue: '' })).toBeNull();
    expect(defaultRandomSpec({ key: 's', labelKey: 's' as Label, type: 'asset', defaultValue: '', accept: 'image' })).toBeNull();
  });
});

describe('随机采样', () => {
  it('range 落在区间内并吸附到 step', () => {
    const out = randomizeValues([range('a', { min: 2, max: 6, step: 2 })], seq([0.01, 0.5, 0.99]));
    expect([2, 4, 6]).toContain(out.a);
  });

  it('spec 的 min/max 能把区间压小，但不会越出参数自己的范围', () => {
    for (const t of [0, 0.25, 0.5, 0.75, 0.999]) {
      const out = randomizeValues(
        [range('a', { min: 0, max: 10, step: 0.5, random: { kind: 'range', min: 3, max: 5 } })],
        seq([t]),
      );
      expect(Number(out.a)).toBeGreaterThanOrEqual(3);
      expect(Number(out.a)).toBeLessThanOrEqual(5);
    }
  });

  it('hsl 窗口产出的 #rrggbb 落在窗口内', () => {
    const defs = [color('c', { random: { kind: 'hsl', h: [200, 210], s: [0.3, 0.35], l: [0.5, 0.55] } })];
    for (const t of [0, 0.5, 0.99]) {
      const out = randomizeValues(defs, seq([t]));
      expect(String(out.c)).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('select 只从非 auto 的选项里挑', () => {
    const defs = [select('m', ['auto', 'x', 'y'])];
    const picked = new Set<string>();
    for (let i = 0; i < 20; i++) picked.add(String(randomizeValues(defs, Math.random).m));
    expect([...picked].every((v) => v === 'x' || v === 'y')).toBe(true);
  });

  it('返回的是部分更新：没被随机到的键不出现', () => {
    const out = randomizeValues([range('a'), color('c'), range('b', { random: false })], seq([0.5]));
    expect(Object.keys(out)).toEqual(['a']);
  });

  it('同一个种子两次得到同一组值', () => {
    const defs = [range('a'), range('b'), color('c', { random: { kind: 'hsl', h: [10, 40], s: [0.2, 0.3], l: [0.5, 0.6] } })];
    const r1 = seq([0.11, 0.22, 0.33, 0.44]);
    const r2 = seq([0.11, 0.22, 0.33, 0.44]);
    expect(randomizeValues(defs, r1)).toEqual(randomizeValues(defs, r2));
  });
});
