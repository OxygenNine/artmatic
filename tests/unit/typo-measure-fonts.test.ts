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
