import { describe, expect, it } from 'vitest';
import {
  MEMO_MAX_CHARS,
  PLAN_REMINDER_STEPS,
  memoContextText,
  memoRev,
  memoTag,
  planChecklist,
  planReminder,
  projectAssetsContextText,
} from '../../src/agent/memo';

const NOTE = { text: '# Progress\n- 12 bars done', rev: 'n1' };
const PLAN = {
  text: [
    '## Goal',
    '90 秒的片头，暗调 + 单色强调',
    '',
    '## Shots',
    '- [x] 开场：静帧 0-2s',
    '- [ ] 中段：卡点切 8 次',
    '- [ ] 收尾：标题卡',
  ].join('\n'),
  rev: 'p1',
};

describe('memoRev', () => {
  it('同字节同值，改一个字符就变', () => {
    expect(memoRev('abc')).toBe(memoRev('abc'));
    expect(memoRev('abc')).not.toBe(memoRev('abd'));
  });

  it('空串也有稳定值', () => {
    expect(memoRev('')).toBe(memoRev(''));
  });
});

describe('memoContextText', () => {
  it('两份都空时什么都不加（连标题都不加）', () => {
    expect(memoContextText(null, null)).toBe('');
    expect(memoContextText({ text: '   ', rev: 'x' }, null)).toBe('');
  });

  it('注入的标记行能被扫描命中（去重靠它）', () => {
    const text = memoContextText(NOTE, PLAN);
    // 「还在上下文里吗」就是查这一行 —— 标记格式变了，去重会静默失效。
    expect(text).toContain(memoTag('note', NOTE.rev));
    expect(text).toContain(memoTag('plan', PLAN.rev));
    expect(text).toContain('12 bars done');
    expect(text).toContain('卡点切 8 次');
  });

  it('只有一份时不带另一份的标记', () => {
    const text = memoContextText(null, PLAN);
    expect(text).not.toContain(memoTag('note', NOTE.rev));
    expect(text).toContain(memoTag('plan', PLAN.rev));
  });
});

describe('planChecklist', () => {
  it('数清单、取目标一行', () => {
    const c = planChecklist(PLAN.text);
    expect(c.total).toBe(3);
    expect(c.done).toBe(1);
    expect(c.open).toEqual(['中段：卡点切 8 次', '收尾：标题卡']);
    expect(c.goal).toBe('90 秒的片头，暗调 + 单色强调');
  });

  it('没有 Goal 段时退回第一个正文行', () => {
    const c = planChecklist('# 计划\n随便写一句\n- [ ] 做点什么');
    expect(c.goal).toBe('随便写一句');
    expect(c.open).toEqual(['做点什么']);
  });

  it('没有清单时 total 为 0（不把正文当条目）', () => {
    const c = planChecklist('## Goal\n只有目标\n\n一些说明');
    expect(c.total).toBe(0);
    expect(c.open).toEqual([]);
  });

  it('`- [x]` 与 `- [X]` 都算完成', () => {
    expect(planChecklist('- [x] a\n- [X] b').done).toBe(2);
  });
});

describe('planReminder', () => {
  it('没有未完成项就不提醒', () => {
    expect(planReminder('- [x] a\n- [x] b')).toBeNull();
    expect(planReminder('## Goal\n只有目标')).toBeNull();
  });

  it('只带前三条未完成项，并写明进度', () => {
    const text = ['## Goal', '目标', ...Array.from({ length: 6 }, (_, i) => `- [ ] 第 ${i + 1} 件事`)].join('\n');
    const remind = planReminder(text)!;
    expect(remind).toContain('goal: 目标');
    expect(remind).toContain('done: 0/6');
    expect(remind).toContain('第 1 件事');
    expect(remind).toContain('第 3 件事');
    expect(remind).not.toContain('第 4 件事');
    expect(remind).toContain('… 3 more');
  });

  it('短到不会自己把上下文撑起来', () => {
    const text = ['## Goal', 'x'.repeat(4000), '- [ ] a'].join('\n');
    expect(planReminder(text)!.length).toBeLessThan(600);
  });
});

describe('限额', () => {
  it('笔记比计划更严（笔记每轮都注入）', () => {
    expect(MEMO_MAX_CHARS.note).toBeLessThan(MEMO_MAX_CHARS.plan);
    expect(PLAN_REMINDER_STEPS).toBeGreaterThan(1);
  });
});


describe('projectAssetsContextText', () => {
  it('色板 + Design Token 拼成一段带 rev 标记的轮首注入，内容变化 rev 跟着变', () => {
    const palette = {
      id: 'office',
      name: 'Office',
      builtin: true,
      description: 'Balanced default',
      roles: { bg: '#ffffff', ink: '#000000', text: '#0e2841', accent: '#156082', muted: '#e8e8e8' },
    };
    const designTokens = {
      typeScale: { display: 64, title: 44, body: 24, caption: 16 },
      spacing: { margin: 64, gap: 16 },
      motion: { easing: 'ease-out', accentDuration: 0.25 },
      density: 'normal' as const,
    };
    const text = projectAssetsContextText({ palette, designTokens });
    expect(text).toContain('[project assets — rev ');
    expect(text).toContain('@accent #156082');
    expect(text).toContain('title 44px');
    expect(text.split('\n')[0]).toContain('rev ');
    const changed = projectAssetsContextText({
      palette: { ...palette, roles: { ...palette.roles, accent: '#ff8a00' } },
      designTokens,
    });
    expect(changed.split('\n')[0]).not.toBe(text.split('\n')[0]);
    expect(projectAssetsContextText({})).toBe('');
  });
});
