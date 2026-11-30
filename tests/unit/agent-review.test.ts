import { describe, expect, it } from 'vitest';
import {
  MAX_REVIEWS_PER_CHAIN,
  parseVerdict,
  reviewFollowUp,
  reviewTask,
  shouldReview,
  type ReviewGates,
} from '../../src/agent/review';
import type { SubagentResult } from '../../src/agent/llm/subagents';

const gates: ReviewGates = {
  enabled: true,
  hadError: false,
  writes: 3,
  imagesOk: true,
  screenshots: true,
  exporting: false,
  chain: 0,
};

describe('shouldReview', () => {
  it('默认情形该审', () => {
    expect(shouldReview(gates)).toBe(true);
  });

  it('每一条闸单独关掉都拦住（少一条就是白烧一次子会话）', () => {
    const off: Partial<ReviewGates>[] = [
      { enabled: false },
      { hadError: true },
      { writes: 0 },
      { imagesOk: false },
      { screenshots: false },
      { exporting: true },
      { chain: MAX_REVIEWS_PER_CHAIN },
    ];
    for (const patch of off) expect(shouldReview({ ...gates, ...patch })).toBe(false);
  });
});

const result = (patch: Partial<SubagentResult>): SubagentResult => ({
  summary: 'ok',
  evidence: [],
  gaps: [],
  needsDecision: null,
  unstructured: false,
  ...patch,
});

describe('parseVerdict', () => {
  it('done 且没有缺陷才算通过', () => {
    expect(parseVerdict(result({ verdict: 'done' })).pass).toBe(true);
  });

  it('done 但列了缺陷 —— 不算通过（模型自己就说了有问题）', () => {
    const v = parseVerdict(result({ verdict: 'done', gaps: ['结尾是空的'] }));
    expect(v.pass).toBe(false);
    expect(v.defects).toEqual(['结尾是空的']);
  });

  it('verdict 缺席时按未完成处理（保守）', () => {
    expect(parseVerdict(result({})).pass).toBe(false);
    expect(parseVerdict(result({})).verdict).toBe('partial');
  });

  it('needsDecision 也是一条缺陷（得用户定，不能自动修）', () => {
    const v = parseVerdict(result({ verdict: 'partial', needsDecision: '要不要保留字幕？' }));
    expect(v.defects).toContain('要不要保留字幕？');
  });

  it('没有结果（超时 / 出错）时说清楚，而不是假装通过', () => {
    const v = parseVerdict(null);
    expect(v.pass).toBe(false);
    expect(v.verdict).toBe('broken');
    expect(v.defects.length).toBeGreaterThan(0);
  });
});

describe('reviewTask', () => {
  it('带着用户原话、计划目标、输出契约', () => {
    const t = reviewTask({ prompt: '做一个片头', goal: '8 秒暗调', notes: '主色 #ff0044' });
    expect(t).toContain('做一个片头');
    expect(t).toContain('8 秒暗调');
    expect(t).toContain('#ff0044');
    // 契约键必须写死：解析器只认已知键，漏一个就静默丢掉。
    expect(t).toContain('"verdict"');
    expect(t).toContain('"gaps"');
  });

  it('没有原话 / 计划时也不产生空段落', () => {
    const t = reviewTask({ prompt: '', goal: '', notes: '' });
    expect(t).not.toContain('The plan said the goal was:\n\n');
    expect(t).toContain('(no prompt recorded)');
  });
});

describe('reviewFollowUp', () => {
  it('逐条列缺陷，并明确「只修这些」', () => {
    const t = reviewFollowUp({ prompt: '做一个片头', defects: ['结尾是空的', '文字出画'] });
    expect(t).toContain('1. 结尾是空的');
    expect(t).toContain('2. 文字出画');
    expect(t).toContain('Fix exactly these');
    expect(t).toContain('not typed by the user');
  });
});
