import { describe, expect, it } from 'vitest';
import { tunnelThreeDef } from '../../src/algos/tunnel-three';
import type { GeneratorDef } from '../../src/algos/types';
import { compileThreeCode, readThreeParams } from '../../src/three/code';
import { tunnelSource } from './_tunnel-src';

/** `GeneratorDef` 是联合类型，`code` 只在 three 那一支上。 */
const def = tunnelThreeDef as Extract<GeneratorDef, { kind: 'three' }>;
const CODE = def.code;

describe('隧道生成器：代码与参数表', () => {
  it('整段拼接后的代码能编译', () => {
    const r = compileThreeCode(CODE);
    if (!r.ok) throw new Error(`compile failed: ${r.error}`);
    expect(r.ok).toBe(true);
  });

  it('params() 读得出参数表', () => {
    const defs = readThreeParams(CODE);
    expect(defs.length).toBeGreaterThanOrEqual(30);
    expect(defs.map((d) => d.key)).toContain('seed');
    expect(defs.map((d) => d.key)).toContain('openEvery');
    expect(defs.map((d) => d.key)).toContain('decorCount');
  });

  it('每个参数键在代码里都被读到 —— 否则就是「拖了没反应」', () => {
    const code = CODE;
    const dims = tunnelSource<{ DIM_KEYS: string[] }>(['DIM_KEYS']).DIM_KEYS;
    const unread: string[] = [];
    for (const d of readThreeParams(CODE)) {
      /* 七组维度由 `resolveDna` 通过 `params[key]` 动态读，键在 DIM_KEYS 里。 */
      if (dims.includes(d.key)) continue;
      const read =
        code.includes(`P.${d.key}`) ||
        code.includes(`params.${d.key}`) ||
        code.includes(`'${d.key}'`) ||
        code.includes(`"${d.key}"`);
      if (!read) unread.push(d.key);
    }
    expect(unread, `这些参数声明了但没被读：${unread.join(', ')}`).toEqual([]);
  });

  it('没有 Math.random / Date.now —— 确定性靠 t 与 seed', () => {
    expect(CODE).not.toMatch(/Math\.random\s*\(/);
    expect(CODE).not.toMatch(/Date\.now\s*\(/);
    expect(CODE).not.toMatch(/performance\.now\s*\(/);
  });

  it('颜色声明了色相窗口 —— 没声明的颜色永远不会被一键随机动到', () => {
    const defs = readThreeParams(CODE);
    for (const key of ['tint', 'glow']) {
      const d = defs.find((x) => x.key === key);
      expect(d, `${key} 不存在`).toBeTruthy();
      expect(d!.random && d!.random.kind === 'hsl', `${key} 缺少 random hsl 窗口`).toBe(true);
    }
  });

  it('种子 / 质量档 / 底色显式退出随机', () => {
    const defs = readThreeParams(CODE);
    for (const key of ['seed', 'aa', 'bg']) {
      const d = defs.find((x) => x.key === key);
      expect(d?.random, `${key} 应当 random:false`).toBe(false);
    }
  });

  it('至少一半的参数参与随机（否则「一键」名不副实）', () => {
    const defs = readThreeParams(CODE);
    const on = defs.filter((d) => d.random !== false).length;
    expect(on).toBeGreaterThanOrEqual(Math.floor(defs.length / 2));
  });

  it('参数默认值都落在各自区间内', () => {
    for (const d of readThreeParams(CODE)) {
      if (d.type === 'range') {
        const v = Number(d.defaultValue);
        expect(v, `${d.key} 的默认值 ${v} 不在 [${d.min}, ${d.max}]`).toBeGreaterThanOrEqual(d.min!);
        expect(v).toBeLessThanOrEqual(d.max!);
      }
      if (d.type === 'select') {
        const values = (d.options ?? []).map((o) => o.value);
        expect(values, `${d.key} 的默认值不在选项里`).toContain(String(d.defaultValue));
      }
    }
  });
});
