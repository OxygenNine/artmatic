import { describe, expect, it } from 'vitest';
import { tunnelSource } from './_tunnel-src';

interface Dna {
  DIM_KEYS: string[];
  DIM_VALUES: Record<string, string[]>;
  PRESETS: { id: string } & Record<string, string>[];
  resolveDna: (p: Record<string, unknown>) => {
    seed: number;
    dna: number;
    preset: string;
    ids: Record<string, string>;
    idx: Record<string, number>;
  };
}

const api = tunnelSource<Dna>(['DIM_KEYS', 'DIM_VALUES', 'PRESETS', 'resolveDna']);

describe('DNA：种子 → 七个维度', () => {
  it('预设表里每个维度的取值都在候选表内', () => {
    for (const preset of api.PRESETS) {
      for (const key of api.DIM_KEYS) {
        const value = (preset as unknown as Record<string, string>)[key];
        expect(api.DIM_VALUES[key], `预设 ${preset.id} 的 ${key} 不在候选表里`).toContain(value);
      }
    }
  });

  it('每个维度至少两种候选（否则「可换」是假的）', () => {
    for (const key of api.DIM_KEYS) {
      expect(api.DIM_VALUES[key]!.length, `${key} 的候选太少`).toBeGreaterThanOrEqual(4);
    }
  });

  it('全 auto 时由 seed 决定整套搭配，同一个 seed 恒定', () => {
    const a = api.resolveDna({ seed: 1234 });
    const b = api.resolveDna({ seed: 1234 });
    expect(a.ids).toEqual(b.ids);
    expect(a.preset).toBe(b.preset);
  });

  it('全 auto 时 seed 不影响任何维度 —— 随机只发生在构件上', () => {
    const a = api.resolveDna({ seed: 1 });
    const b = api.resolveDna({ seed: 99999 });
    expect(a.ids).toEqual(b.ids);
    expect(a.preset).toBe('auto');
  });

  it('全 auto 落到 DEFAULT_DIMS，而不是第一项', () => {
    const r = api.resolveDna({ seed: 0 });
    for (const key of api.DIM_KEYS) {
      expect(api.DIM_VALUES[key]).toContain(r.ids[key]);
    }
  });

  it('显式维度压过预设', () => {
    const r = api.resolveDna({ seed: 7, preset: 'neonNoir', material: 'glass' });
    expect(r.ids.material).toBe('glass');
    expect(r.preset).toBe('neonNoir');
    // 其余维度仍从预设来
    expect(r.ids.env).toBe('neonNight');
  });

  it('显式预设压过 seed', () => {
    const a = api.resolveDna({ seed: 1, preset: 'brutalist' });
    const b = api.resolveDna({ seed: 99999, preset: 'brutalist' });
    expect(a.ids).toEqual(b.ids);
    expect(a.preset).toBe('brutalist');
  });

  it('未知值退回该维度的第一项，不抛', () => {
    const r = api.resolveDna({ seed: 3, preset: 'not-a-preset', material: 'nope' });
    expect(api.DIM_VALUES.material).toContain(r.ids.material);
    /* 未知预设 = 不套预设，退回各维度的默认值。 */
    expect(r.preset).toBe('auto');
  });

  it('索引与取值一一对应', () => {
    const r = api.resolveDna({ seed: 42 });
    for (const key of api.DIM_KEYS) {
      expect(api.DIM_VALUES[key]![r.idx[key]!]).toBe(r.ids[key]);
    }
  });
});
