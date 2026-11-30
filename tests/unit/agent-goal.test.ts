import { describe, expect, it } from 'vitest';
import { goalContinuationText, goalVerdict, type GoalInput } from '../../src/agent/goal';

const base: GoalInput = {
  done: 1,
  max: 4,
  mark: { writes: 3, version: 10, tools: ['get_scene'] },
  writes: 3,
  version: 10,
  streak: 1,
  repeatLimit: 6,
  tools: ['get_scene'],
};

describe('goalVerdict', () => {
  it('第一次续跑不需要证明自己在动', () => {
    expect(goalVerdict({ ...base, done: 0, writes: 0, mark: { writes: 99, version: 99, tools: [] } })).toBe(
      'continue',
    );
  });

  it('写过东西就继续', () => {
    expect(goalVerdict({ ...base, writes: 4 })).toBe('continue');
  });

  it('场景版本变了也算进展（改的是同一处也算）', () => {
    expect(goalVerdict({ ...base, version: 11 })).toBe('continue');
  });

  it('换了新工具算进展（换打法本身就是进展）', () => {
    expect(goalVerdict({ ...base, tools: ['get_scene', 'render_frame'] })).toBe('continue');
  });

  it('什么都没动就是原地打转', () => {
    expect(goalVerdict(base)).toBe('stuck');
  });

  it('次数到顶先停（比「原地打转」优先，因为那是预算问题）', () => {
    expect(goalVerdict({ ...base, done: 4 })).toBe('limit');
    expect(goalVerdict({ ...base, done: 4, writes: 99 })).toBe('limit');
  });

  it('连续重复调用到阈值就不再加燃料', () => {
    expect(goalVerdict({ ...base, streak: 6 })).toBe('repeat');
  });

  it('拿不到场景版本（-1）时那条判据不参与', () => {
    expect(goalVerdict({ ...base, version: -1, mark: { ...base.mark, version: -1 } })).toBe('stuck');
    expect(goalVerdict({ ...base, version: -1, mark: { ...base.mark, version: -1 }, writes: 4 })).toBe(
      'continue',
    );
  });
});

describe('goalContinuationText', () => {
  it('写明第几次、并且明确是自动生成的', () => {
    const text = goalContinuationText(0, 4);
    expect(text).toContain('1/4');
    expect(text).toContain('not from the user');
    expect(text).toContain('goal_done');
  });

  it('短（它每续一次就进一次历史）', () => {
    expect(goalContinuationText(2, 4).length).toBeLessThan(600);
  });
});
