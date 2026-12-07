import { describe, expect, it } from 'vitest';
import { defaultTransform, newId, type SourceClip } from '../../src/core/schema';
import { createBlankProject } from '../../src/core/demo-project';
import { createTypographyDocument, createTextElement } from '../../src/typography/document';
import { ProjectStore } from '../../src/core/project-store';

/**
 * 切分文本片段：两半必须是**两份独立的文档**。
 *
 * 回归：`splitSpan` 的浅拷贝（`{...clip}`）会让右半段与左半段共用同一个
 * `source.doc` 对象 —— 在任意一半的编辑器里改配色（`doc.theme`）或改文字，
 * 另一半跟着变。用户报的症状是「改了 A 的配色，B 也变了，而我并没按
 * 『应用到整个项目』」。
 */

function textClip(start: number, end: number): SourceClip {
  const doc = createTypographyDocument({ w: 640, h: 360 });
  doc.elements = [createTextElement(doc.size)];
  return {
    kind: 'source',
    id: newId(),
    start,
    end,
    label: 'text',
    fadeSec: 0,
    curves: {},
    source: { type: 'text', doc },
    blend: 'normal',
    opacity: 1,
    transform: defaultTransform(),
    fit: 'contain',
  };
}

function splitOnce(): { store: ProjectStore; left: SourceClip; right: SourceClip } {
  const project = createBlankProject('split-doc');
  const store = new ProjectStore(project);
  const trackId = project.tracks.find((t) => t.kind === 'visual')!.id;
  const clip = textClip(0, 4);
  store.addClip(trackId, clip);
  expect(store.splitClipAt(trackId, clip.id, 2)).toBe(true);
  const clips = (store.track(trackId)!.clips as SourceClip[]).slice().sort((a, b) => a.start - b.start);
  expect(clips).toHaveLength(2);
  return { store, left: clips[0]!, right: clips[1]! };
}

function docOf(clip: SourceClip) {
  if (clip.source.type !== 'text') throw new Error('not a text clip');
  return clip.source.doc;
}

describe('切分排版片段：右半段拿一份独立文档', () => {
  it('两半的 doc 不是同一个对象', () => {
    const { left, right } = splitOnce();
    expect(docOf(left)).not.toBe(docOf(right));
    expect(docOf(right)).toEqual(docOf(left));
  });

  it('改一半的配色方案，另一半不受影响', () => {
    const { store, left, right } = splitOnce();
    store.commit('test: 只改左半的配色', () => {
      docOf(left).theme = 'office-2007';
    });
    expect(docOf(left).theme).toBe('office-2007');
    expect(docOf(right).theme).toBeUndefined();
  });

  it('改一半的文字内容，另一半不受影响', () => {
    const { store, left, right } = splitOnce();
    const before = docOf(right).elements.length;
    store.commit('test: 只给左半加元素', () => {
      docOf(left).elements = [...docOf(left).elements, createTextElement(docOf(left).size)];
    });
    expect(docOf(left).elements.length).toBe(before + 1);
    expect(docOf(right).elements.length).toBe(before);
  });
});
