import { describe, expect, it } from 'vitest';
import {
  allAudio,
  allSource,
  anyParamBearing,
  batchParamsOf,
  paramShapeOf,
  sameValue,
  sharedNumber,
  sharedString,
} from '../../src/ui/clip-params';
import { defaultSubtitleStyle } from '../../src/core/subtitle';
import { createTypographyDocument } from '../../src/typography/document';
import type { AnyClip, SourceClip } from '../../src/core/schema';

function source(source: SourceClip['source'], over: Partial<SourceClip> = {}): SourceClip {
  return {
    kind: 'source',
    id: over.id ?? 'c1',
    start: 0,
    end: 1,
    label: 'x',
    fadeSec: 0,
    curves: {},
    source,
    blend: 'normal',
    opacity: 1,
    transform: { x: 0.5, y: 0.5, sx: 1, sy: 1, rot: 0 },
    fit: 'contain',
    ...over,
  };
}

function subtitle(id: string, text = 'hello', size = 64): SourceClip {
  return source(
    { type: 'subtitle', text, style: { ...defaultSubtitleStyle(), size } },
    { id },
  );
}

describe('paramShapeOf', () => {
  it('字幕有参数表，文本不在批量项里', () => {
    const defs = paramShapeOf(subtitle('a'))!;
    expect(defs.length).toBeGreaterThan(5);
    expect(defs.some((d) => d.id.startsWith('sub.text'))).toBe(false);
    expect(defs.some((d) => d.id.startsWith('sub.size'))).toBe(true);
  });

  it('图片 / 视频 / 排版没有可批量参数（内容不是参数）', () => {
    expect(paramShapeOf(source({ type: 'image', assetId: 'a' }))).toBeNull();
    expect(paramShapeOf(source({ type: 'text', doc: createTypographyDocument() }))).toBeNull();
  });

  it('纯色只有一个颜色参数', () => {
    const defs = paramShapeOf(source({ type: 'solid', color: '#112233' }))!;
    expect(defs.map((d) => d.id)).toEqual(['solid.color:color']);
  });

  it('音频片段没有参数表（批量改音量走基础属性那一栏）', () => {
    const audio: AnyClip = {
      kind: 'audio', id: 'a', start: 0, end: 1, label: 'a', fadeSec: 0, curves: {},
      assetId: 'x', srcIn: 0,
    };
    expect(paramShapeOf(audio)).toBeNull();
  });
});

describe('batchParamsOf', () => {
  it('两条字幕：同一张表，可批量', () => {
    const defs = batchParamsOf([subtitle('a'), subtitle('b', 'other', 20)])!;
    expect(defs.length).toBeGreaterThan(5);
    expect(defs.every((d) => d.id.startsWith('sub.'))).toBe(true);
  });

  it('字幕 + 纯色：参数表不一致 ⇒ null', () => {
    expect(batchParamsOf([subtitle('a'), source({ type: 'solid', color: '#000000' })])).toBeNull();
  });

  it('字幕 + 图片：一条没有参数表 ⇒ null（不能只改字幕那条）', () => {
    expect(batchParamsOf([subtitle('a'), source({ type: 'image', assetId: 'x' })])).toBeNull();
  });

  it('单选不进入批量模式', () => {
    expect(batchParamsOf([subtitle('a')])).toBeNull();
  });

  it('多条纯色：可批量', () => {
    const defs = batchParamsOf([
      source({ type: 'solid', color: '#000000' }, { id: 'a' }),
      source({ type: 'solid', color: '#ffffff' }, { id: 'b' }),
    ])!;
    expect(defs.map((d) => d.id)).toEqual(['solid.color:color']);
    const clips = [
      source({ type: 'solid', color: '#000000' }, { id: 'a' }),
      source({ type: 'solid', color: '#ffffff' }, { id: 'b' }),
    ];
    defs[0]!.write(clips[0]!, '#123456');
    defs[0]!.write(clips[1]!, '#123456');
    expect(clips.map((c) => (c.source.type === 'solid' ? c.source.color : ''))).toEqual(['#123456', '#123456']);
  });
});

describe('批量参数的读写', () => {
  it('读的是各片段自己的值（不同 ⇒ 由调用方判 mixed）', () => {
    const a = subtitle('a', 'x', 40);
    const b = subtitle('b', 'y', 80);
    const defs = batchParamsOf([a, b])!;
    const size = defs.find((d) => d.id.startsWith('sub.size'))!;
    expect(size.read(a)).toBe(40);
    expect(size.read(b)).toBe(80);
    expect(sameValue(size.read(a), size.read(b))).toBe(false);
  });

  it('写入按参数表的钳制规则（越界不落库）', () => {
    const a = subtitle('a');
    const defs = paramShapeOf(a)!;
    const size = defs.find((d) => d.id.startsWith('sub.size'))!;
    size.write(a, 1e9);
    expect(a.source.type === 'subtitle' ? a.source.style.size : 0).toBe(200);
  });

  it('布尔参数读成 0/1（与界面控件同一口径）', () => {
    const a = subtitle('a');
    const shadow = paramShapeOf(a)!.find((d) => d.id.startsWith('sub.shadow'))!;
    expect(shadow.read(a)).toBe(1);
    shadow.write(a, 0);
    expect(a.source.type === 'subtitle' ? a.source.style.shadow : true).toBe(false);
  });
});

describe('基础属性的共同值', () => {
  it('sharedNumber 全同给值，有差异给 null', () => {
    const a = subtitle('a');
    const b = subtitle('b');
    expect(sharedNumber([a, b], (c) => (c.kind === 'source' ? c.opacity : 0))).toBe(1);
    (b as SourceClip).opacity = 0.5;
    expect(sharedNumber([a, b], (c) => (c.kind === 'source' ? c.opacity : 0))).toBeNull();
  });

  it('sharedString 同理', () => {
    const a = subtitle('a');
    const b = subtitle('b');
    expect(sharedString([a, b], (c) => (c.kind === 'source' ? c.blend : ''))).toBe('normal');
    (b as SourceClip).blend = 'screen';
    expect(sharedString([a, b], (c) => (c.kind === 'source' ? c.blend : ''))).toBeNull();
  });

  it('全 source / 全 audio 的判据', () => {
    expect(allSource([subtitle('a')])).toBe(true);
    expect(allAudio([subtitle('a')])).toBe(false);
  });

  it('anyParamBearing 区分「表不一致」与「都没有」', () => {
    expect(anyParamBearing([subtitle('a'), source({ type: 'image', assetId: 'x' })])).toBe(true);
    expect(anyParamBearing([source({ type: 'image', assetId: 'x' })])).toBe(false);
  });
});

describe('默认样式', () => {
  it('两次调用是不同对象（改一条不会串到另一条）', () => {
    const a = defaultSubtitleStyle();
    const b = defaultSubtitleStyle();
    a.color = '#000000';
    expect(b.color).toBe('#ffffff');
  });
});
