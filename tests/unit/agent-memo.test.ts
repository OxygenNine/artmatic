import { describe, expect, it } from 'vitest';
import {
  MEMO_MAX_CHARS,
  PLAN_REMINDER_STEPS,
  PLAN_SHOT_FIELDS,
  activePlanShot,
  formatShotRange,
  memoContextText,
  memoRev,
  memoTag,
  planChecklist,
  planReminder,
  planShots,
  projectAssetsContextText,
  updatePlanShot,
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

  it('计划上限已抬高以容纳结构化分镜', () => {
    expect(MEMO_MAX_CHARS.plan).toBeGreaterThanOrEqual(16_000);
  });
});

/* ------------------------------------------------------------ 分镜 / ## Shots */

const SHOTS_PLAN = [
  '## Goal',
  '30 秒的片头',
  '',
  '## Shots',
  '### 0–4s · 开场',
  '- hero: mandelbrot 深蓝中心',
  '- support: scanlines 低强度',
  '- motion: 缓慢推进',
  '- text: 标题「ARTMATIC」',
  '- handoff: 拍点 3 硬切',
  '- intent: 故意单色',
  '',
  '### 4.5–8s · 高潮',
  '- hero: tunnel-3d',
  '- support: none',
  '- motion: 加速旋转',
  '- text: none',
  '- handoff: 叠化到下一段',
  '- intent: none',
  '',
  '## Checklist',
  '- [ ] 做开场',
].join('\n');

describe('planShots / activePlanShot', () => {
  it('解析 ## Shots 下每镜的时间段、标题与六个字段', () => {
    const shots = planShots(SHOTS_PLAN);
    expect(shots).toHaveLength(2);
    expect(shots[0]).toEqual({
      index: 1,
      start: 0,
      end: 4,
      title: '开场',
      fields: {
        hero: 'mandelbrot 深蓝中心',
        support: 'scanlines 低强度',
        motion: '缓慢推进',
        text: '标题「ARTMATIC」',
        handoff: '拍点 3 硬切',
        intent: '故意单色',
      },
    });
    expect(shots[1]).toMatchObject({ index: 2, start: 4.5, end: 8, title: '高潮' });
    expect(shots[1]!.fields.hero).toBe('tunnel-3d');
    expect(PLAN_SHOT_FIELDS).toEqual(['hero', 'support', 'motion', 'text', 'handoff', 'intent']);
  });

  it('容忍分:秒写法、中文键名、中文冒号与 - 时间 字段', () => {
    const shots = planShots(
      [
        '## 分镜',
        '### 00:02–00:06 雨夜',
        '- 主体: 圆环',
        '- 文字：无',
        '',
        '### 雨夜二',
        '- 时间: 10–12s',
        '- 主体: 噪点',
        '- 意图：刻意留白',
      ].join('\n'),
    );
    expect(shots).toHaveLength(2);
    expect(shots[0]).toMatchObject({ start: 2, end: 6, title: '雨夜' });
    expect(shots[0]!.fields.hero).toBe('圆环');
    expect(shots[0]!.fields.text).toBe('无');
    expect(shots[1]).toMatchObject({ start: 10, end: 12, fields: { intent: '刻意留白' } });
  });

  it('镜头块内更深的子标题不会拆成第二个镜头', () => {
    const shots = planShots('## Shots\n### 0–4s · A\n#### notes\n- hero: x\n### 4–8s · B\n- hero: y');
    expect(shots).toHaveLength(2);
    expect(shots[0]!.fields.hero).toBe('x');
  });

  it('文档标题 `# 分镜表 · …` 不会被误认成分镜章节而吞掉后面的 ## Shots', () => {
    const text = [
      '# 分镜表 · 轻松愉快的歌词 MV',
      '',
      '## Goal',
      '做一支 MV',
      '',
      '## 音乐地图（实测）',
      '| 1–22 | 0–28.7 |',
      '',
      '## Shots',
      '',
      '### 0–5.658s · 空白茶桌与第一句',
      '- hero: 纸面大字',
      '- intent: 刻意寡淡',
      '',
      '### 5.658–11.388s · 踏上旅途',
      '- hero: 词走进画面',
      '',
      '## Checklist',
      '- [ ] 干活',
    ].join('\n');
    const shots = planShots(text);
    expect(shots).toHaveLength(2);
    expect(shots[0]).toMatchObject({ start: 0, end: 5.658, title: '空白茶桌与第一句' });
    expect(activePlanShot(shots, 1)?.index).toBe(1);
    expect(activePlanShot(shots, 6)?.fields.hero).toBe('词走进画面');
  });

  it('`# Shots` 整张计划只有这一级时仍认得；`## 镜头表` 也认得', () => {
    expect(planShots('# Shots\n### 0–2s · A\n- hero: x')).toHaveLength(1);
    expect(planShots('## 镜头表\n### 0–2s · A\n- hero: x')).toHaveLength(1);
  });

  it('没有可解析时间段的镜头让 start/end 为 null，且不会被选中', () => {
    const shots = planShots('## Shots\n### 没有时间\n- hero: x');
    expect(shots[0]).toMatchObject({ start: null, end: null, title: '没有时间' });
    expect(activePlanShot(shots, 1)).toBeNull();
  });

  it('当前镜头按 [start, end) 命中', () => {
    const shots = planShots(SHOTS_PLAN);
    expect(activePlanShot(shots, 0)?.index).toBe(1);
    expect(activePlanShot(shots, 3.99)?.index).toBe(1);
    expect(activePlanShot(shots, 4)).toBeNull();
    expect(activePlanShot(shots, 4.5)?.index).toBe(2);
    expect(activePlanShot(shots, 8)).toBeNull();
  });

  it('formatShotRange 去掉多余的小数零', () => {
    expect(formatShotRange(0, 4)).toBe('0–4s');
    expect(formatShotRange(0.5, 3.25)).toBe('0.5–3.25s');
  });
});

describe('updatePlanShot', () => {
  it('改一镜的时间 / 标题 / 字段，其它镜头与章节原样保留', () => {
    const next = updatePlanShot(SHOTS_PLAN, 1, {
      start: 0.5,
      end: 3.5,
      title: '新开场',
      fields: { hero: 'menger', text: '' },
    });
    const shots = planShots(next);
    expect(shots[0]).toMatchObject({ start: 0.5, end: 3.5, title: '新开场' });
    expect(shots[0]!.fields.hero).toBe('menger');
    expect(shots[0]!.fields.text).toBe('');
    expect(shots[0]!.fields.support).toBe('scanlines 低强度');
    expect(next).not.toContain('- text: 标题「ARTMATIC」');
    expect(next).toContain('- hero: tunnel-3d');
    expect(next).toContain('## Checklist');
  });

  it('没有的字段补一行，插在已有字段之后', () => {
    const sparse = '## Shots\n### 0–2s · A\n- hero: x\n';
    const added = updatePlanShot(sparse, 1, { fields: { intent: '故意留白' } });
    expect(added).toBe('## Shots\n### 0–2s · A\n- hero: x\n- intent: 故意留白\n');
    expect(planShots(added)[0]!.fields.intent).toBe('故意留白');
  });

  it('- time 字段被归一化进标题，不再留重复的时间行', () => {
    const withTime = '## Shots\n### 开场\n- time: 0–4s\n- hero: x\n';
    const updated = updatePlanShot(withTime, 1, { end: 6 });
    expect(updated).not.toContain('- time:');
    expect(updated).toContain('### 0–6s · 开场');
    expect(planShots(updated)[0]).toMatchObject({ start: 0, end: 6, title: '开场' });
    expect(planShots(updated)[0]!.fields.hero).toBe('x');
  });

  it('非法时间与越界下标原样返回（不写坏计划）', () => {
    expect(updatePlanShot(SHOTS_PLAN, 1, { end: 0 })).toBe(SHOTS_PLAN);
    expect(updatePlanShot(SHOTS_PLAN, 1, { start: -1 })).toBe(SHOTS_PLAN);
    expect(updatePlanShot(SHOTS_PLAN, 99, { fields: { hero: 'x' } })).toBe(SHOTS_PLAN);
  });

  it('保留 CRLF 换行', () => {
    const crlf = '## Shots\r\n### 0–4s · A\r\n- hero: x\r\n';
    const updated = updatePlanShot(crlf, 1, { fields: { hero: 'y' } });
    expect(updated).toContain('\r\n');
    expect(updated).not.toMatch(/[^\r]\n/);
    expect(planShots(updated)[0]!.fields.hero).toBe('y');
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
