import { describe, expect, it } from 'vitest';
import { measureDocument } from '../../src/agent/typo-measure';
import { createTypographyDocument, createTextElement } from '../../src/typography/document';

function docWith(families: string[]) {
  const doc = createTypographyDocument({ w: 800, h: 600 });
  const el = createTextElement({ w: 800, h: 600 }, { text: 'Hello' });
  el.style.fontFamily = families[0]!;
  if (families.length > 1) {
    el.runs = [
      { text: 'Hel', style: { fontFamily: families[1] } },
      { text: 'lo' },
    ];
  }
  doc.elements.push(el);
  return { doc, id: el.id };
}

describe('typo_measure 的字体存在性判据', () => {
  it('族能渲染时 fontResolved:true，列不出未知族', () => {
    const { doc } = docWith(['Inter']);
    const r = measureDocument(doc, 'c1', {
      measureText: () => ({ chars: 5, lines: 1, contentHeight: 20, contentWidth: 40, overflowY: 0, overflowX: 0, estimated: false }),
      fontResolves: (f) => f === 'Inter',
    });
    expect(r.elements[0]!.fontResolved).toBe(true);
    expect(r.elements[0]!.fontFamily).toBe('Inter');
    expect(r.summary.unresolvedFonts).toEqual([]);
  });

  it('元素级字体没装：fontResolved:false 且进 summary.unresolvedFonts', () => {
    const { doc } = docWith(['Not Installed Font']);
    const r = measureDocument(doc, 'c1', {
      measureText: () => ({ chars: 5, lines: 1, contentHeight: 20, contentWidth: 40, overflowY: 0, overflowX: 0, estimated: false }),
      fontResolves: () => false,
    });
    expect(r.elements[0]!.fontResolved).toBe(false);
    expect(r.summary.unresolvedFonts).toEqual(['Not Installed Font']);
  });

  it('行内覆盖的字体没装也要报出来', () => {
    const { doc } = docWith(['Inter', 'Missing Run Face']);
    const r = measureDocument(doc, 'c1', {
      measureText: () => ({ chars: 5, lines: 1, contentHeight: 20, contentWidth: 40, overflowY: 0, overflowX: 0, estimated: false }),
      fontResolves: (f) => f === 'Inter',
    });
    expect(r.elements[0]!.fontResolved).toBe(false);
    expect(r.summary.unresolvedFonts).toEqual(['Missing Run Face']);
  });
});

describe('typo_measure 的 autoHeight', () => {
  const tall = () => ({
    chars: 500,
    lines: 4,
    contentHeight: 240,
    contentWidth: 300,
    overflowY: 200,
    overflowX: 0,
    estimated: false,
  });

  it('autoHeight 文本高随内容：overflowY 归零，不相交/出画按实际内容高度算', () => {
    const doc = createTypographyDocument({ w: 800, h: 600 });
    const auto = createTextElement({ w: 800, h: 600 }, { text: 'a\nb\nc\nd' });
    auto.frame = { x: 40, y: 400, w: 300, h: 80, rot: 0 };
    auto.autoHeight = true;
    const below = createTextElement({ w: 800, h: 600 }, { text: 'x' });
    below.frame = { x: 40, y: 520, w: 300, h: 40, rot: 0 };
    below.autoHeight = false;
    doc.elements.push(auto, below);

    const r = measureDocument(doc, 'c1', {
      measureText: tall,
      fontResolves: () => true,
    });
    const m = r.elements.find((e) => e.id === auto.id)!;
    expect(m.text!.overflowY).toBe(0);
    expect(r.summary.textOverflow).not.toContain(auto.id);
    // 内容高 240px：auto 文本盖到 y=520 之后，与 y=520 的框相交
    expect(r.overlaps.some((p) => p.a === auto.id && p.b === below.id)).toBe(true);
    // 40 + 240 = 640 > 600，按实际内容高度出画
    expect(r.summary.outside).toContain(auto.id);
  });

  it('autoHeight:false 时仍报垂直溢出', () => {
    const doc = createTypographyDocument({ w: 800, h: 600 });
    const fixed = createTextElement({ w: 800, h: 600 }, { text: 'a\nb\nc\nd' });
    fixed.frame = { x: 40, y: 40, w: 300, h: 80, rot: 0 };
    fixed.autoHeight = false;
    doc.elements.push(fixed);
    const r = measureDocument(doc, 'c1', { measureText: tall, fontResolves: () => true });
    expect(r.elements[0]!.text!.overflowY).toBe(200);
    expect(r.summary.textOverflow).toContain(fixed.id);
  });
});
