/**
 * three-source.test.ts — 生成器 → three 运行时那道缝合线。
 *
 * 它只做一件事：造一个「只换 `source`」的临时片段。值得单测的是**它剥掉了什么**：
 * 参数在 `AlgoRuntime.evalParams` 里已经求值过一轮，而 three 运行时对 `range`
 * 还会再走一次 `resolveParam` —— 留着曲线是看不出（覆盖 base），留着调制槽
 * 则是**静默翻倍**（在 base 上再叠一次）。
 */

import { describe, expect, it } from 'vitest';
import { threeGeneratorProvider } from '../../src/render/three-source';
import type { SourceClip } from '../../src/core/schema';

const clip = {
  id: 'clip-a',
  kind: 'source',
  start: 2,
  end: 6,
  label: 'a',
  fadeSec: 0,
  blend: 'normal',
  opacity: 1,
  transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
  fit: 'contain',
  curves: { k: { keys: [{ t: 0, v: 1, interp: 'linear' }] } },
  mods: { k: [{ ref: 'm1', gain: 1, mode: 'add' }] },
  source: { type: 'algo', generator: 'three-gen', params: {} },
} as unknown as SourceClip;

describe('threeGeneratorProvider', () => {
  it('只换 source：id / start 保留（实例缓存与时间换算的依据）', () => {
    let seen: SourceClip | null = null;
    const provider = threeGeneratorProvider((c) => {
      seen = c;
      return null;
    });
    provider(clip, 'code-here', { k: 0.5 }, 3, 9);
    expect(seen).not.toBeNull();
    expect(seen!.id).toBe('clip-a');
    expect(seen!.start).toBe(2);
    expect(seen!.source).toEqual({ type: 'three', code: 'code-here', params: { k: 0.5 } });
  });

  it('剥掉曲线与调制槽：参数已经求值过，再求一次就是叠加两次', () => {
    let seen: SourceClip | null = null;
    const provider = threeGeneratorProvider((c) => {
      seen = c;
      return null;
    });
    provider(clip, 'code', { k: 0.5 }, 3, 0);
    expect(seen!.curves).toEqual({});
    expect(seen!.mods).toBeUndefined();
  });

  it('没有 three 运行时（懒载入未完成）时恒返回 null', () => {
    const provider = threeGeneratorProvider(null);
    expect(provider(clip, 'code', {}, 0, 0)).toBeNull();
  });
});
