import { describe, expect, it } from 'vitest';
import {
  centeredImageFrame,
  createImageElement,
  defaultImageFrame,
  defaultShapeFrame,
} from '../../src/typography/document';

/**
 * 图片置入的默认框与默认 fit。
 *
 * 判据是用户报的那一条：「图片置入：默认情况下会被裁切」——
 * 一张 16:9 的图默认放进 1080×1080 的方块里、配上 `cover`，两侧必被裁掉。
 * 所以这里钉两件事：**框按原比例**、**fit 默认 contain**。
 */

const DOC = { w: 1920, h: 1080 };

describe('defaultImageFrame', () => {
  it('正方形图 = 原来的形状方块（不改变既有观感）', () => {
    expect(defaultImageFrame(DOC, 256, 256)).toEqual(defaultShapeFrame(DOC));
  });

  it('横图：长边仍是短边的 30%，另一边按比例收', () => {
    const f = defaultImageFrame(DOC, 1600, 900); // 16:9
    expect(f.w).toBe(324); // min(1920,1080) × 0.3
    expect(f.h).toBe(182); // 324 / (16/9) ≈ 182.25
    expect(f.w / f.h).toBeCloseTo(16 / 9, 1);
  });

  it('竖图：翻转过来（长边给高度）', () => {
    const f = defaultImageFrame(DOC, 900, 1600);
    expect(f.h).toBe(324);
    expect(f.w).toBe(182);
  });

  it('未知尺寸（未解码 / 0 / 负数）退回正方块，不猜比例', () => {
    const square = defaultShapeFrame(DOC);
    expect(defaultImageFrame(DOC, 0, 0)).toEqual(square);
    expect(defaultImageFrame(DOC, Number.NaN, 100)).toEqual(square);
    expect(defaultImageFrame(DOC, -10, 100)).toEqual(square);
  });

  it('居中', () => {
    const f = defaultImageFrame(DOC, 1600, 900);
    expect(f.x + f.w / 2).toBeCloseTo(DOC.w / 2, 0);
    expect(f.y + f.h / 2).toBeCloseTo(DOC.h / 2, 0);
  });

  it('带落点的版本以落点为中心（粘贴 / 拖放）', () => {
    const f = centeredImageFrame(DOC, 400, 300, 1600, 900);
    expect(Math.round(f.x + f.w / 2)).toBe(400);
    expect(Math.round(f.y + f.h / 2)).toBe(300);
  });
});

describe('createImageElement', () => {
  it('默认 fit 是 contain（不裁切），框按给出的原图比例', () => {
    const el = createImageElement(DOC, 'a1', { name: 'p.png', natural: { w: 1600, h: 900 } });
    expect(el.fit).toBe('contain');
    expect(el.frame.w).toBe(324);
    expect(el.frame.h).toBe(182);
  });

  it('没给 natural 时用正方块，但 fit 仍是 contain', () => {
    const el = createImageElement(DOC, 'a1', { name: 'p.png' });
    expect(el.fit).toBe('contain');
    expect(el.frame).toEqual(defaultShapeFrame(DOC));
  });

  it('显式给的 frame / fit 优先（用户自己拖过的不该被默认值盖掉）', () => {
    const frame = { x: 1, y: 2, w: 3, h: 4, rot: 0 };
    const el = createImageElement(DOC, 'a1', { frame, fit: 'cover' });
    expect(el.frame).toEqual(frame);
    expect(el.fit).toBe('cover');
  });
});

describe('cropImageToBox（拖拽裁剪后缩到裁剪区域）', () => {
  it('方图 contain 铺满方框：拖一半 → frame 缩到一半、crop 对应那一半', async () => {
    const { cropImageToBox } = await import('../../src/typography/image-geometry');
    const res = cropImageToBox(
      { x: 100, y: 100, w: 400, h: 400, rot: 0 },
      { w: 800, h: 800 },
      null,
      'contain',
      { x0: 0, y0: 0, x1: 200, y1: 200 },
    )!;
    expect(res.frame).toEqual({ x: 100, y: 100, w: 200, h: 200, rot: 0 });
    expect(res.crop.x).toBeCloseTo(0, 4);
    expect(res.crop.y).toBeCloseTo(0, 4);
    expect(res.crop.w).toBeCloseTo(0.5, 4);
    expect(res.crop.h).toBeCloseTo(0.5, 4);
    expect(res.fit).toBe('contain');
  });

  it('cover 横图裁进方框：只裁可见区域，结果仍铺满且不二次裁切', async () => {
    const { cropImageToBox } = await import('../../src/typography/image-geometry');
    // 1600×800 横图 cover 进 400×400 方框：只显示中间 800×800（u∈[0.25,0.75]）
    const res = cropImageToBox(
      { x: 0, y: 0, w: 400, h: 400, rot: 0 },
      { w: 1600, h: 800 },
      null,
      'cover',
      { x0: 100, y0: 100, x1: 300, y1: 300 },
    )!;
    expect(res.frame.w).toBeCloseTo(200, 2);
    expect(res.frame.h).toBeCloseTo(200, 2);
    expect(res.crop.x).toBeCloseTo(0.375, 4);
    expect(res.crop.w).toBeCloseTo(0.25, 4);
    expect(res.crop.y).toBeCloseTo(0.25, 4);
    expect(res.crop.h).toBeCloseTo(0.5, 4);
  });

  it('拖出图片外（contain 留边）自动夹到可见图像范围；太小返回 null', async () => {
    const { cropImageToBox } = await import('../../src/typography/image-geometry');
    // 方图 contain 进 400×200 横框：上下各留 100px，可见区 y∈[100,300]
    const res = cropImageToBox(
      { x: 0, y: 0, w: 400, h: 200, rot: 0 },
      { w: 100, h: 100 },
      null,
      'contain',
      { x0: 0, y0: 0, x1: 400, y1: 200 },
    )!;
    expect(res.crop.y).toBeCloseTo(0, 4);
    expect(res.crop.h).toBeCloseTo(1, 4);
    expect(res.frame.h).toBeCloseTo(200, 2);
    expect(
      cropImageToBox(
        { x: 0, y: 0, w: 400, h: 200, rot: 0 },
        { w: 100, h: 100 },
        null,
        'contain',
        { x0: 10, y0: 10, x1: 12, y1: 12 },
      ),
    ).toBeNull();
  });

  it('带 crop 再裁：相对当前源窗口换算；fit none 提成 cover', async () => {
    const { cropImageToBox } = await import('../../src/typography/image-geometry');
    // 已有 crop: 源右半 (x=0.5,w=0.5)，方图方框 + cover：
    // B = 400×200，cover 把方图铺成 400×400 居中（上下各溢 100px）。
    // 拖左半满高 → 源 u∈[0.5,0.75]、v∈[0.25,0.75]
    const res = cropImageToBox(
      { x: 0, y: 0, w: 200, h: 200, rot: 0 },
      { w: 100, h: 100 },
      { x: 0.5, y: 0, w: 0.5, h: 1 },
      'cover',
      { x0: 0, y0: 0, x1: 100, y1: 200 },
    )!;
    expect(res.crop.x).toBeCloseTo(0.5, 4);
    expect(res.crop.w).toBeCloseTo(0.25, 4);
    expect(res.crop.y).toBeCloseTo(0.25, 4);
    expect(res.crop.h).toBeCloseTo(0.5, 4);
    expect(res.frame.w).toBeCloseTo(100, 2);
    expect(res.frame.h).toBeCloseTo(200, 2);
    // fit none 不能铺满缩小的新框 → 提成 cover
    const noneRes = cropImageToBox(
      { x: 0, y: 0, w: 400, h: 400, rot: 0 },
      { w: 400, h: 400 },
      null,
      'none',
      { x0: 0, y0: 0, x1: 200, y1: 400 },
    )!;
    expect(noneRes.fit).toBe('cover');
  });
});
