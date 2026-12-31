import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../../src/core/demo-project';
import { createPluginEvalApi } from '../../src/plugins/eval-api';
import { createTypographyDocument, createTextElement } from '../../src/typography/document';

describe('createPluginEvalApi', () => {
  it('curveAt / clipAt 与核心求值一致且返回冻结对象', () => {
    const p = createBlankProject();
    const track = p.tracks[0]!;
    if (track.kind !== 'visual') throw new Error('expected visual track');
    track.clips.push({
      id: 'c1',
      kind: 'source',
      label: 'Clip',
      start: 2,
      end: 6,
      fadeSec: 1,
      blend: 'normal',
      opacity: 0.8,
      fit: 'contain',
      transform: { x: 10, y: 20, sx: 1, sy: 1, rot: 0 },
      curves: {
        'transform.x': {
          mode: 'keyframe',
          keys: [
            { t: 0, v: 0, interp: 'linear' },
            { t: 4, v: 100, interp: 'linear' },
          ],
        },
        zoom: {
          mode: 'keyframe',
          keys: [
            { t: 0, v: 1, interp: 'linear' },
            { t: 4, v: 5, interp: 'linear' },
          ],
        },
      },
      source: { type: 'algo', generator: 'demo', params: { zoom: 1 } },
    });

    const evalApi = createPluginEvalApi(() => p);
    expect(evalApi.curveAt('c1', 'transform.x', 4, 10)).toBeCloseTo(50, 5);
    expect(evalApi.curveAt('missing', 'transform.x', 4, 10)).toBeNull();

    const mid = evalApi.clipAt('c1', 4);
    expect(mid).not.toBeNull();
    expect(mid!.active).toBe(true);
    expect(mid!.localT).toBeCloseTo(2, 5);
    expect(mid!.transform.x).toBeCloseTo(50, 5);
    expect(mid!.sourceParams.zoom).toBeCloseTo(3, 5);
    expect(mid!.opacity).toBeCloseTo(0.8, 5);
    expect(Object.isFrozen(mid)).toBe(true);

    // 淡入期（start=2, fadeSec=1, t=2.5 → fade=0.5）
    const fadeIn = evalApi.clipAt('c1', 2.5);
    expect(fadeIn!.fade).toBeCloseTo(0.5, 5);
    expect(fadeIn!.opacity).toBeCloseTo(0.4, 5);
  });

  it('typographyAt 计算镜头视差后的元素框', () => {
    const p = createBlankProject();
    const track = p.tracks[0]!;
    if (track.kind !== 'visual') throw new Error('expected visual track');
    const doc = createTypographyDocument({ w: 1280, h: 720 });
    const el = createTextElement(doc.size, { text: 'Hello' });
    el.depth = 1;
    el.frame = { x: 100, y: 100, w: 200, h: 60, rot: 0 };
    doc.elements.push(el);
    doc.camera = { x: 50, y: 0, zoom: 1, rot: 0 };

    track.clips.push({
      id: 'txt',
      kind: 'source',
      label: 'Text',
      start: 0,
      end: 4,
      fadeSec: 0,
      blend: 'normal',
      opacity: 1,
      fit: 'contain',
      transform: { x: 0, y: 0, sx: 1, sy: 1, rot: 0 },
      curves: {},
      source: { type: 'text', doc },
    });

    const evalApi = createPluginEvalApi(() => p);
    const evaluated = evalApi.typographyAt('txt', 1);
    expect(evaluated).not.toBeNull();
    expect(evaluated!.size).toEqual({ w: 1280, h: 720 });
    expect(evaluated!.elements[0]!.frame.x).toBeCloseTo(50, 4);
  });
});
