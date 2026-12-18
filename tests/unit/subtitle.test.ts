import { describe, expect, it } from 'vitest';
import {
  MAX_SUBTITLE_CUES,
  SUBTITLE_PARAMS,
  SUBTITLE_STYLE_KEYS,
  applySubtitleParam,
  defaultSubtitleStyle,
  decodeSubtitleBytes,
  parseSubtitle,
  parseSubtitleTime,
  planSubtitleTracks,
  readSubtitleParam,
  sanitizeSubtitleStyle,
  sanitizeSubtitleText,
  subtitleFormatOf,
  subtitleLabel,
} from '../../src/core/subtitle';

describe('subtitleFormatOf', () => {
  it('认三种扩展名（大小写不敏感）', () => {
    expect(subtitleFormatOf('a.srt')).toBe('srt');
    expect(subtitleFormatOf('A.VTT')).toBe('vtt');
    expect(subtitleFormatOf('song.LRC')).toBe('lrc');
  });

  it('别的一律 null（素材导入继续走原路）', () => {
    expect(subtitleFormatOf('a.mp4')).toBeNull();
    expect(subtitleFormatOf('noext')).toBeNull();
    expect(subtitleFormatOf('a.srt.bak')).toBeNull();
  });
});

describe('parseSubtitleTime', () => {
  it('SRT / VTT / LRC 的三种写法', () => {
    expect(parseSubtitleTime('00:00:01,500')).toBe(1.5);
    expect(parseSubtitleTime('00:01:02.250')).toBe(62.25);
    expect(parseSubtitleTime('02:03.4')).toBe(123.4);
    expect(parseSubtitleTime('01:02:03')).toBe(3723);
  });

  it('坏时间戳返回 null', () => {
    expect(parseSubtitleTime('')).toBeNull();
    expect(parseSubtitleTime('abc')).toBeNull();
    expect(parseSubtitleTime('00:99:00')).toBeNull();
  });
});

describe('parseSubtitle (srt)', () => {
  it('基本两段 + 排序 + 去标签', () => {
    const raw = [
      '2',
      '00:00:05,000 --> 00:00:07,000',
      '<i>second</i>',
      '',
      '1',
      '00:00:01,000 --> 00:00:03,500',
      'first',
      '',
    ].join('\r\n');
    const r = parseSubtitle('a.srt', raw)!;
    expect(r.format).toBe('srt');
    expect(r.cues.map((c) => c.text)).toEqual(['first', 'second']);
    expect(r.cues[0]).toMatchObject({ start: 1, end: 3.5 });
    expect(r.dropped).toBe(0);
  });

  it('BOM、缺序号、空行参差都能读', () => {
    const raw = '\uFEFF00:00:00.000 --> 00:00:02.000\nhello\n\n\n00:00:02.000 --> 00:00:04.000\n\nworld\n';
    const r = parseSubtitle('a.srt', raw)!;
    expect(r.cues).toHaveLength(1);
    expect(r.dropped).toBe(1);
    expect(r.cues[0]!.text).toBe('hello');
  });

  it('时间轴倒置 / 空文本逐块丢弃，不抛错', () => {
    const raw = '1\n00:00:05,000 --> 00:00:04,000\nx\n\n2\n00:00:06,000 --> 00:00:07,000\n\n';
    const r = parseSubtitle('a.srt', raw)!;
    expect(r.cues).toHaveLength(0);
    expect(r.dropped).toBe(2);
  });

  it('重叠条目保留各自区间（导入时再分轨，不再压成相邻）', () => {
    const raw = [
      '1', '00:00:01,000 --> 00:00:05,000', 'long', '',
      '2', '00:00:02,000 --> 00:00:06,000', 'other', '',
    ].join('\n');
    const r = parseSubtitle('a.srt', raw)!;
    expect(r.cues.map((c) => [c.start, c.end, c.text])).toEqual([
      [1, 5, 'long'],
      [2, 6, 'other'],
    ]);
    expect(r.dropped).toBe(0);
  });

  it('被完全盖住的条目也保留（双语字幕常见，由导入分轨）', () => {
    const raw = [
      '1', '00:00:01,000 --> 00:00:05,000', 'a', '',
      '2', '00:00:02,000 --> 00:00:03,000', 'b', '',
      '3', '00:00:02,000 --> 00:00:04,000', 'c', '',
    ].join('\n');
    const r = parseSubtitle('a.srt', raw)!;
    expect(r.cues.map((c) => c.text)).toEqual(['a', 'b', 'c']);
    expect(r.dropped).toBe(0);
  });
});

describe('parseSubtitle (vtt)', () => {
  it('跳过 WEBVTT / NOTE，且忽略 cue 设置', () => {
    const raw = [
      'WEBVTT',
      '',
      'NOTE this is a comment',
      '',
      '00:00:01.000 --> 00:00:03.000 align:center position:50%',
      'one',
      '',
      'id-2',
      '00:00:04.000 --> 00:00:05.500',
      'two',
      '',
    ].join('\n');
    const r = parseSubtitle('a.vtt', raw)!;
    expect(r.cues.map((c) => c.text)).toEqual(['one', 'two']);
    expect(r.cues[1]).toMatchObject({ start: 4, end: 5.5 });
  });
});

describe('parseSubtitle (lrc)', () => {
  it('一行多时间戳 = 多条；最后一条按尾巴补结束', () => {
    const raw = ['[ti:x]', '[offset:0]', '[00:10.00][00:20.00]chorus', '[00:15.50]verse'].join('\n');
    const r = parseSubtitle('a.lrc', raw)!;
    expect(r.format).toBe('lrc');
    expect(r.cues.map((c) => [c.start, c.text])).toEqual([
      [10, 'chorus'],
      [15.5, 'verse'],
      [20, 'chorus'],
    ]);
    expect(r.cues[1]!.end).toBe(20);
    expect(r.cues[2]!.end).toBe(26);
  });

  it('offset 平移全部时间（正 = 更晚）', () => {
    const r = parseSubtitle('a.lrc', ['[offset:500]', '[00:01.00]x', '[00:02.00]y'].join('\n'))!;
    expect(r.cues[0]!.start).toBeCloseTo(1.5, 6);
    expect(r.cues[0]!.end).toBeCloseTo(2.5, 6);
  });

  it('同一时刻的多行保留（双语歌词原文 + 译文）并共享到下一不同时刻', () => {
    const r = parseSubtitle('a.lrc', ['[00:01.00]a', '[00:01.00]b', '[00:03.00]c'].join('\n'))!;
    expect(r.cues.map((c) => [c.start, c.end, c.text])).toEqual([
      [1, 3, 'a'],
      [1, 3, 'b'],
      [3, 9, 'c'],
    ]);
  });

  it('增强 LRC 的行内时间戳不留在文本里', () => {
    const r = parseSubtitle('a.lrc', '[00:01.00]<00:01.00>He<00:01.50>llo')!;
    expect(r.cues[0]!.text).toBe('Hello');
  });

  it('负时间（offset 过大）逐条丢弃', () => {
    const r = parseSubtitle('a.lrc', ['[offset:-5000]', '[00:01.00]x'].join('\n'))!;
    expect(r.cues).toHaveLength(0);
    expect(r.dropped).toBe(1);
  });
});

describe('planSubtitleTracks', () => {
  it('不重叠条目只有一轨，默认底部', () => {
    const plans = planSubtitleTracks([
      { start: 0, end: 1, text: 'a' },
      { start: 1, end: 2, text: 'b' },
    ]);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.vertical).toBe('bottom');
    expect(plans[0]!.cues.map((c) => c.text)).toEqual(['a', 'b']);
  });

  it('双语 LRC（同一时刻两行）分成两轨：默认位置不同、同轨不重叠、一条不丢', () => {
    const raw = [
      '[00:00:00] 何も無いけど寂しくなった',
      '[00:03:00] 尽管一无所有还是感到寂寞',
      '[00:03:00] 僕の心はアンティークの色',
      '[00:05:00] 我的心已就此开始泛黄褪色',
      '[00:05:00] だから旅に出る遠く旅に出る',
      '[00:08:00] 所以我踏上旅程奔赴遥远之处',
      '[00:08:00] オマジナイの衣装ひとつ抱いて',
      '[00:11:00] 怀中只揣着那件魔法女仆的衣服',
      '[00:11:00] ぽっかり空いた空白だけが',
    ].join('\n');
    const parsed = parseSubtitle('song.lrc', raw)!;
    expect(parsed.cues).toHaveLength(9);

    const plans = planSubtitleTracks(parsed.cues);
    expect(plans).toHaveLength(2);
    expect(plans.map((p) => p.vertical)).toEqual(['bottom', 'top']);
    expect(plans.map((p) => p.cues.length)).toEqual([5, 4]);
    for (const plan of plans) {
      for (let i = 1; i < plan.cues.length; i++) {
        expect(plan.cues[i]!.start).toBeGreaterThanOrEqual(plan.cues[i - 1]!.end);
      }
    }
    // 同一时刻的两句必须落在不同轨道（否则画面叠成一行）。
    for (let i = 1; i < parsed.cues.length; i++) {
      if (Math.abs(parsed.cues[i]!.start - parsed.cues[i - 1]!.start) < 1e-6) {
        const trackOf = (text: string) =>
          plans.findIndex((p) => p.cues.some((c) => c.text === text));
        expect(trackOf(parsed.cues[i]!.text)).not.toBe(trackOf(parsed.cues[i - 1]!.text));
      }
    }
  });

  it('SRT 部分重叠分轨，空出的旧轨会被复用', () => {
    const plans = planSubtitleTracks([
      { start: 1, end: 5, text: 'a' },
      { start: 2, end: 6, text: 'b' },
      { start: 5, end: 7, text: 'c' },
    ]);
    expect(plans.map((p) => p.cues.map((c) => c.text))).toEqual([['a', 'c'], ['b']]);
    expect(plans.map((p) => p.vertical)).toEqual(['bottom', 'top']);
  });

  it('三路同时重叠：三条轨，位置依次为底 / 顶 / 中', () => {
    const plans = planSubtitleTracks([
      { start: 0, end: 2, text: 'a' },
      { start: 0, end: 2, text: 'b' },
      { start: 0, end: 2, text: 'c' },
    ]);
    expect(plans.map((p) => p.vertical)).toEqual(['bottom', 'top', 'middle']);
    expect(plans.map((p) => p.cues[0]!.text)).toEqual(['a', 'b', 'c']);
  });

  it('空输入返回空列表', () => {
    expect(planSubtitleTracks([])).toEqual([]);
  });
});

describe('decodeSubtitleBytes（编码嗅探）', () => {
  it('UTF-8 + BOM', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('你好')]);
    expect(decodeSubtitleBytes(bytes)).toBe('你好');
  });

  it('GBK / GB18030：UTF-8 解出来是替换字符时改用 GB18030', () => {
    // 「字幕」的 GBK 编码
    const bytes = new Uint8Array([0xd7, 0xd6, 0xc4, 0xbb]);
    expect(decodeSubtitleBytes(bytes)).toBe('字幕');
  });

  it('UTF-16LE，带 BOM', () => {
    expect(decodeSubtitleBytes(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]))).toBe('hi');
  });
});

describe('parseSubtitle 上限', () => {
  it('条数上限：多出来的计入 dropped', () => {
    const blocks: string[] = [];
    for (let i = 0; i < MAX_SUBTITLE_CUES + 5; i++) {
      const stamp = (n: number) => {
        const mm = String(Math.floor(n / 60)).padStart(2, '0');
        const ss = String(n % 60).padStart(2, '0');
        return `00:${mm}:${ss},000`;
      };
      blocks.push(`${i + 1}\n${stamp(i)} --> ${stamp(i + 1)}\nline ${i}`);
    }
    const r = parseSubtitle('big.srt', blocks.join('\n\n'))!;
    expect(r.cues).toHaveLength(MAX_SUBTITLE_CUES);
    expect(r.dropped).toBe(5);
  });

  it('不认识扩展名返回 null', () => {
    expect(parseSubtitle('a.txt', 'x')).toBeNull();
  });
});

describe('sanitizeSubtitleStyle', () => {
  it('垃圾输入 → 全默认（不抛）', () => {
    expect(sanitizeSubtitleStyle(null)).toEqual(defaultSubtitleStyle());
    expect(sanitizeSubtitleStyle('nope')).toEqual(defaultSubtitleStyle());
  });

  it('钳制数值、只收整百字重、坏颜色回落', () => {
    const s = sanitizeSubtitleStyle({
      size: 9999,
      weight: 437,
      lineHeight: 0.01,
      tracking: -999,
      strokeWidth: 1e6,
      color: 'red',
      align: 'justify',
      shadow: 'yes',
    });
    expect(s.size).toBe(400);
    expect(s.weight).toBe(400);
    expect(s.lineHeight).toBe(0.6);
    expect(s.tracking).toBe(-50);
    expect(s.strokeWidth).toBe(200);
    expect(s.color).toBe('#ffffff');
    expect(s.align).toBe('center');
    expect(s.shadow).toBe(false);
  });

  it('样式键与默认值一一对应', () => {
    expect(SUBTITLE_STYLE_KEYS.sort()).toEqual(Object.keys(defaultSubtitleStyle()).sort());
  });

  it('新增字段：竖排、阴影参数、背景框都有合法默认与钳制', () => {
    const d = defaultSubtitleStyle();
    expect(d.writingMode).toBe('horizontal-tb');
    expect(d.background).toBe(false);
    expect(d.shadowColor).toBe('#000000');
    expect(d.backgroundOpacity).toBeGreaterThan(0);
    expect(Number.isFinite(d.shadowOffsetY)).toBe(true);
    expect(Number.isFinite(d.shadowBlur)).toBe(true);

    const s = sanitizeSubtitleStyle({
      writingMode: 'vertical-rl',
      shadowColor: 'not-a-color',
      shadowOffsetX: 999,
      shadowOffsetY: -999,
      shadowBlur: -5,
      background: 1,
      backgroundColor: '#112233',
      backgroundRadius: 999,
      backgroundPadding: -10,
      backgroundOpacity: 9,
    });
    expect(s.writingMode).toBe('vertical-rl');
    expect(s.shadowColor).toBe('#000000');
    expect(s.shadowOffsetX).toBe(100);
    expect(s.shadowOffsetY).toBe(-100);
    expect(s.shadowBlur).toBe(0);
    expect(s.background).toBe(true);
    expect(s.backgroundColor).toBe('#112233');
    expect(s.backgroundRadius).toBe(100);
    expect(s.backgroundPadding).toBe(0);
    expect(s.backgroundOpacity).toBe(1);
    expect(sanitizeSubtitleStyle({ writingMode: 'sideways-lr' }).writingMode).toBe('horizontal-tb');
  });

  it('老档只有 boolean shadow 时按字号折回原阴影尺寸（不改变老工程观感）', () => {
    const s = sanitizeSubtitleStyle({ size: 100, shadow: true });
    expect(s.shadowOffsetX).toBe(0);
    expect(s.shadowOffsetY).toBe(4.5);
    expect(s.shadowBlur).toBe(12);
    expect(s.background).toBe(false);
  });

  it('applySubtitleParam 也写新键（writingMode / background / 数值钳制）', () => {
    const style = defaultSubtitleStyle();
    applySubtitleParam(style, 'writingMode', 'vertical-rl');
    expect(style.writingMode).toBe('vertical-rl');
    applySubtitleParam(style, 'writingMode', 'bogus');
    expect(style.writingMode).toBe('vertical-rl');
    applySubtitleParam(style, 'background', 1);
    expect(style.background).toBe(true);
    applySubtitleParam(style, 'backgroundRadius', 999);
    expect(style.backgroundRadius).toBe(100);
    applySubtitleParam(style, 'backgroundOpacity', 2);
    expect(style.backgroundOpacity).toBe(1);
    applySubtitleParam(style, 'shadowColor', '#abcdef');
    expect(style.shadowColor).toBe('#abcdef');
  });
});

describe('sanitizeSubtitleText / subtitleLabel', () => {
  it('非字符串归空串，CRLF 归一，超长截断', () => {
    expect(sanitizeSubtitleText(42)).toBe('');
    expect(sanitizeSubtitleText('a\r\nb')).toBe('a\nb');
    expect(sanitizeSubtitleText('x'.repeat(5000))).toHaveLength(2000);
  });

  it('标签取第一行非空文本，截 40 字', () => {
    expect(subtitleLabel('\n\n  hello  \nworld')).toBe('hello');
    expect(subtitleLabel('   ')).toBe('');
    expect(subtitleLabel('y'.repeat(100))).toHaveLength(40);
  });
});

describe('字幕参数表', () => {
  it('键唯一，且每个键都能读', () => {
    const keys = SUBTITLE_PARAMS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    const style = defaultSubtitleStyle();
    for (const p of SUBTITLE_PARAMS) {
      const v = readSubtitleParam('hello', style, p.key);
      expect(v === undefined || v === null).toBe(false);
    }
  });

  it('文本不参与批量（改一条会把所有台词变成同一句）', () => {
    expect(SUBTITLE_PARAMS.find((p) => p.key === 'text')!.batch).toBe(false);
    expect(SUBTITLE_PARAMS.filter((p) => p.batch).length).toBeGreaterThan(5);
  });

  it('写入走同一套钳制：越界值不会落库', () => {
    const style = defaultSubtitleStyle();
    applySubtitleParam(style, 'size', 1e6);
    expect(style.size).toBe(200);
    applySubtitleParam(style, 'color', '#ABCDEF');
    expect(style.color).toBe('#ABCDEF');
    applySubtitleParam(style, 'color', 'red');
    expect(style.color).toBe('#ABCDEF');
    applySubtitleParam(style, 'shadow', 0);
    expect(style.shadow).toBe(false);
    applySubtitleParam(style, 'align', 'left');
    expect(style.align).toBe('left');
  });
});
