import { describe, expect, it } from 'vitest';
import { ASK_MAX_QUESTIONS, parseAskQuestions } from '../../src/agent/ask-user';
import { AGENT_TOOLS } from '../../src/agent/tools';
import { toolIcon, toolKeepsCard } from '../../src/ui/agent/tool-icons';

describe('parseAskQuestions', () => {
  it('解析多问题、推荐项与 allowFreeText', () => {
    const qs = parseAskQuestions({
      questions: [
        {
          question: ' 先做哪一步？ ',
          options: ['写分镜', '先剪节奏'],
          recommended: '先剪节奏',
        },
        { question: '要字幕吗？', options: ['要', '不要'], recommended: '（不存在）', allowFreeText: false },
      ],
    });
    expect(qs).toHaveLength(2);
    expect(qs[0]).toEqual({
      question: '先做哪一步？',
      options: ['写分镜', '先剪节奏'],
      recommended: '先剪节奏',
      allowFreeText: true,
    });
    expect(qs[1]?.recommended).toBeUndefined();
    expect(qs[1]?.allowFreeText).toBe(false);
  });

  it('旧单问写法（question/options）继续可用', () => {
    const qs = parseAskQuestions({
      question: '用哪个颜色？',
      options: ['红色', '蓝色'],
      recommended: '红色',
      allowFreeText: true,
    });
    expect(qs).toHaveLength(1);
    expect(qs[0]?.question).toBe('用哪个颜色？');
    expect(qs[0]?.recommended).toBe('红色');
  });

  it('最多保留 5 个问题，空问题与空选项被丢弃', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ question: `Q${i + 1}`, options: ['', 'A', 'A'] }));
    const qs = parseAskQuestions({ questions: [{ question: '   ' }, ...many] });
    expect(qs).toHaveLength(ASK_MAX_QUESTIONS);
    expect(qs[0]?.question).toBe('Q1');
    expect(qs[0]?.options).toEqual(['A']);
  });

  it('没有有效问题时返回空数组', () => {
    expect(parseAskQuestions({})).toEqual([]);
    expect(parseAskQuestions({ questions: [] })).toEqual([]);
    expect(parseAskQuestions({ question: '   ' })).toEqual([]);
  });
});

describe('tool-icons 覆盖', () => {
  it('每个工具都有专属图标（不落到通用扳手）', () => {
    const missing = AGENT_TOOLS.filter((t) => toolIcon(t.name) === 'wrench').map((t) => t.name);
    expect(missing).toEqual([]);
  });

  it('只有截图 / 拼图 / 派生子代理类保留卡片', () => {
    expect(toolKeepsCard('render_frame')).toBe(true);
    expect(toolKeepsCard('ui_screenshot')).toBe(true);
    expect(toolKeepsCard('spawn_agent')).toBe(true);
    expect(toolKeepsCard('get_scene')).toBe(false);
    expect(toolKeepsCard('set_params')).toBe(false);
    expect(toolKeepsCard('add_track')).toBe(false);
  });
});
