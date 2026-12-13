import { describe, expect, it } from 'vitest';
import { parseProject, stringifyProject } from '../../src/core/project-json';

const tracks = (iterations: unknown): Record<string, unknown> => ({
  id: 'a1',
  kind: 'tracks',
  prop: 'opacity',
  keys: [{ t: 0, v: 0 }, { t: 1, v: 1 }],
  duration: 1,
  delay: 0,
  iterations,
  easing: 'linear',
  direction: 'normal',
  fill: 'both',
});

describe('工程 JSON 的 iterations 往返', () => {
  it('Infinity 写成 "infinite"（不是 null）', () => {
    const text = stringifyProject({ elements: [{ animations: [tracks(Infinity)] }] });
    expect(text).toContain('"iterations":"infinite"');
    expect(text).not.toContain('"iterations":null');
  });

  it('读回 "infinite" 还原成 Infinity', () => {
    const text = '{"elements":[{"animations":[{"id":"a1","kind":"tracks","iterations":"infinite"}]}]}';
    const back = parseProject(text) as { elements: { animations: { iterations: unknown }[] }[] };
    expect(back.elements[0]!.animations[0]!.iterations).toBe(Infinity);
  });

  it('旧工程里的 null 也修回 Infinity', () => {
    const text = '{"elements":[{"animations":[{"id":"a1","kind":"tracks","iterations":null}]}]}';
    const back = parseProject(text) as { elements: { animations: { iterations: unknown }[] }[] };
    expect(back.elements[0]!.animations[0]!.iterations).toBe(Infinity);
  });

  it('有限次数原样保留', () => {
    const text = stringifyProject({ elements: [{ animations: [tracks(3)] }] });
    expect(text).toContain('"iterations":3');
    const back = parseProject(text) as { elements: { animations: { iterations: unknown }[] }[] };
    expect(back.elements[0]!.animations[0]!.iterations).toBe(3);
  });

  /*
   * 算法生成器也有名为 iterations 的参数（newton / mandelbrot 等）。它不是循环
   * 次数，不该被动画的修复规则碰到 —— 所以修复按 `kind` 找动画条目，而不是按键名。
   */
  it('算法参数里的同名 iterations 不受影响', () => {
    const text =
      '{"source":{"type":"algo","generator":"newton","params":{"iterations":null}},' +
      '"elements":[{"animations":[{"id":"a1","kind":"tracks","iterations":null}]}]}';
    const back = parseProject(text) as {
      source: { params: { iterations: unknown } };
      elements: { animations: { iterations: unknown }[] }[];
    };
    expect(back.source.params.iterations).toBeNull();
    expect(back.elements[0]!.animations[0]!.iterations).toBe(Infinity);
  });
});
