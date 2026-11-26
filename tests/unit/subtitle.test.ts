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

  it('重叠条目压成相邻（同轨不装重叠片段）', () => {
    const raw = [
      '1', '00:00:01,000 --> 00:00:05,000', 'long', '',
      '2', '00:00:02,000 --> 00:00:06,000', 'other', '',
    ].join('\n');
    const r = parseSubtitle('a.srt', raw)!;
    expect(r.cues.map((c) => [c.start, c.end])).toEqual([
      [1, 2],
      [2, 6],
    ]);
  });

  it('被完全盖住的那条丢弃并计入 dropped', () => {
    const raw = [
      '1', '00:00:01,000 --> 00:00:05,000', 'a', '',
      '2', '00:00:02,000 --> 00:00:03,000', 'b', '',
      '3', '00:00:02,000 --> 00:00:04,000', 'c', '',
    ].join('\n');
    const r = parseSubtitle('a.srt', raw)!;
    // a 被压到 2s；b 与 c 同起点，b 被压成 2..2（长度 0）→ 丢弃，留更长的 c。
    expect(r.cues.map((c) => c.text)).toEqual(['a', 'c']);
    expect(r.dropped).toBe(1);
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

  it('同一时刻重复行只留第一条', () => {
    const r = parseSubtitle('a.lrc', ['[00:01.00]a', '[00:01.00]b'].join('\n'))!;
    expect(r.cues.map((c) => c.text)).toEqual(['a']);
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
