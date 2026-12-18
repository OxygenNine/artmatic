import { describe, expect, it } from 'vitest';
import { defaultSubtitleStyle, sanitizeSubtitleStyle } from '../../src/core/subtitle';
import { subtitleDocument } from '../../src/typography/subtitle-doc';
import type { SubtitleSource } from '../../src/core/schema';

function src(patch: Partial<ReturnType<typeof defaultSubtitleStyle>> = {}): SubtitleSource {
  return {
    type: 'subtitle',
    text: '竖排字幕',
    style: sanitizeSubtitleStyle({ ...defaultSubtitleStyle(), ...patch }),
  };
}

describe('subtitleDocument：新增样式参数真的进排版文档', () => {
  it('默认：横排、旧默认阴影尺寸（字号倍数）、无底板', () => {
    const doc = subtitleDocument(src(), { w: 1920, h: 1080 });
    const el = doc.elements[0]!;
    expect(el.kind).toBe('text');
    if (el.kind !== 'text') return;
    expect(el.style.writingMode).toBe('horizontal-tb');
    expect(el.style.shadow).toEqual([
      { color: '#000000', dx: 0, dy: 0.045, blur: 0.12 },
    ]);
    expect(el.textBackdrop).toBeUndefined();
  });

  it('竖排 + 自定义阴影：writingMode 透传，阴影 px 按参考画布折回字号倍数', () => {
    const doc = subtitleDocument(
      src({
        writingMode: 'vertical-rl',
        shadow: true,
        shadowColor: '#123456',
        shadowOffsetX: 8,
        shadowOffsetY: -4,
        shadowBlur: 16,
        size: 64,
      }),
      { w: 1920, h: 1080 },
    );
    const el = doc.elements[0]!;
    if (el.kind !== 'text') throw new Error('expected text');
    expect(el.style.writingMode).toBe('vertical-rl');
    expect(el.style.shadow).toEqual([
      { color: '#123456', dx: 0.125, dy: -0.0625, blur: 0.25 },
    ]);
  });

  it('背景底板：按 k 缩放圆角 / padding，颜色与不透明度进 Paint', () => {
    const style = {
      background: true,
      backgroundColor: '#ff0000',
      backgroundRadius: 12,
      backgroundPadding: 10,
      backgroundOpacity: 0.4,
    };
    const at480 = subtitleDocument(src(style), { w: 960, h: 540 });
    const el = at480.elements[0]!;
    if (el.kind !== 'text') throw new Error('expected text');
    expect(el.textBackdrop).toEqual({
      fill: { kind: 'solid', color: '#ff0000', opacity: 0.4 },
      radius: 6,
      padding: 5,
    });
    // 缓存按内容签名：只改不透明度必须重建（否则画面不动）。
    const opaque = src({ ...style, backgroundOpacity: 1 });
    const next = subtitleDocument(opaque, { w: 960, h: 540 });
    expect(next).not.toBe(at480);
    expect(subtitleDocument(opaque, { w: 960, h: 540 })).toBe(next);
  });
});
