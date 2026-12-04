/**
 * typography-freehand.test.ts — 手绘笔迹的几何守卫。
 *
 * 这一层的三条承诺：
 *  1. 路径落在 `pathUnit:'px'` 的元素框里（0..w / 0..h），否则会被 viewBox 裁掉；
 *  2. 三种笔的形态不同：铅笔是描边、荧光笔是带透明度的填充带、像素笔是方格并集；
 *  3. 橡皮擦只认带 `freehand` 的元素，而且命中判定跟着 frame.rot 走。
 */

import { describe, expect, it } from 'vitest';
import { createShapeElement } from '../../src/typography/document';
import {
  HIGHLIGHTER_OPACITY,
  buildFreehandGeometry,
  dedupePoints,
  freehandHit,
  freehandShapeFields,
  pixelCells,
  simplifyPoints,
} from '../../src/typography/freehand';
import { parsePathNodes } from '../../src/typography/path-nodes';
import { pathToMultiPolygon, boundsOfMulti } from '../../src/typography/path-ops';

const DOC = { w: 1920, h: 1080 };

function line(n: number, dx: number, dy: number, x0 = 100, y0 = 100) {
  return Array.from({ length: n }, (_, i) => ({ x: x0 + dx * i, y: y0 + dy * i }));
}

describe('freehand geometry', () => {
  it('铅笔：描边、无填充、路径落在自己的框里', () => {
    const geo = buildFreehandGeometry('pencil', line(60, 6, 2), 4, '#112233');
    expect(geo).not.toBeNull();
    expect(geo!.stroke).toEqual({ color: '#112233', width: 4, style: 'solid' });
    expect(geo!.fill).toEqual({ kind: 'none' });

    const mp = pathToMultiPolygon(geo!.path);
    expect(mp.length).toBeGreaterThan(0);
    const b = boundsOfMulti(mp)!;
    expect(b.x).toBeGreaterThanOrEqual(-0.01);
    expect(b.y).toBeGreaterThanOrEqual(-0.01);
    expect(b.x + b.w).toBeLessThanOrEqual(geo!.frame.w + 0.01);
    expect(b.y + b.h).toBeLessThanOrEqual(geo!.frame.h + 0.01);
    // 笔画在文档里真的动了：框的宽高不为 2px 的退化值。
    expect(geo!.frame.w).toBeGreaterThan(300);
  });

  it('长笔画的锚点有上限（不是几百上千个控点）', () => {
    // 2000px 的笔画：降低精度之后最多 160 个锚点。
    const geo = buildFreehandGeometry('pencil', line(400, 5, 0), 4, '#112233')!;
    const subs = parsePathNodes(geo.path);
    expect(subs).toHaveLength(1);
    expect(subs[0]!.nodes.length).toBeLessThanOrEqual(161);
    expect(subs[0]!.nodes.length).toBeGreaterThan(30);
  });

  it('单击也产出一个点（不是空白）', () => {
    const geo = buildFreehandGeometry('pencil', [{ x: 50, y: 60 }], 6, '#000000');
    expect(geo).not.toBeNull();
    expect(geo!.frame.w).toBeLessThan(20);
    expect(geo!.frame.h).toBeLessThan(20);
    // 圆点走填充（描边端点没有长度，round cap 在零长度路径上不可靠）。
    expect(geo!.fill.kind).toBe('solid');
  });

  it('荧光笔：横向比纵向粗（同一个笔宽）', () => {
    const flat = buildFreehandGeometry('highlighter', line(40, 8, 0), 20, '#ffee00')!;
    const up = buildFreehandGeometry('highlighter', line(40, 0, 8), 20, '#ffee00')!;
    // 横向：带子的厚度（h）≈ 笔宽；纵向：带子的宽度（w）≈ 0.6 × 笔宽。
    // 两者各自外扩了同样的 margin，所以差值就是一个笔宽的方向差（20 × 0.4 = 8）。
    expect(flat.frame.h).toBeGreaterThan(up.frame.w);
    expect(flat.frame.h - up.frame.w).toBeGreaterThan(5);
    expect(flat.frame.h - up.frame.w).toBeLessThan(12);
    expect(up.frame.w).toBeGreaterThan(20 * 0.5);
    expect(flat.fill).toMatchObject({ kind: 'solid', color: '#ffee00', opacity: HIGHLIGHTER_OPACITY });
    expect(flat.stroke).toBeNull();
  });

  it('像素笔：吸附成方格并按下标行合并（不是逐格一个矩形）', () => {
    const rows = pixelCells(line(20, 5, 0), 10);
    expect(rows.size).toBe(1);
    const runs = [...rows.values()][0]!;
    expect(runs.length).toBe(1);
    const geo = buildFreehandGeometry('pixel', line(20, 5, 0), 10, '#00ff00')!;
    const subs = parsePathNodes(geo.path);
    expect(subs.length).toBe(1);
    // 所有顶点落在同一套格点上（frame 的平移量不是格子的整数倍，判相对差）。
    const base = subs[0]!.nodes[0]!;
    for (const n of subs[0]!.nodes) {
      expect(Math.abs((n.x - base.x) % 10)).toBeLessThan(1e-6);
      expect(Math.abs((n.y - base.y) % 10)).toBeLessThan(1e-6);
    }
    expect(geo.fill).toEqual({ kind: 'solid', color: '#00ff00' });
  });

  it('简化：共线点只剩首尾；去重吃掉重叠采样', () => {
    expect(simplifyPoints(line(50, 4, 0), 0.8).length).toBe(2);
    expect(dedupePoints([{ x: 0, y: 0 }, { x: 0.2, y: 0.1 }, { x: 5, y: 0 }]).length).toBe(2);
  });

  it('元素字段：pathUnit 恒为 px，并记下笔的种类', () => {
    const geo = buildFreehandGeometry('pencil', line(10, 8, 0), 4, '#123456')!;
    const el = createShapeElement(DOC, 'svg', freehandShapeFields(geo, 'pencil'));
    expect(el.shape).toBe('svg');
    expect(el.pathUnit).toBe('px');
    expect(el.freehand).toEqual({ brush: 'pencil' });
    expect(el.frame).toEqual({ ...geo.frame, rot: 0 });
  });
});

describe('eraser hit test', () => {
  const geo = buildFreehandGeometry('pencil', line(30, 6, 0, 100, 200), 4, '#000000')!;
  const el = createShapeElement(DOC, 'svg', freehandShapeFields(geo, 'pencil'));

  it('压在线上命中、离远了不命中', () => {
    expect(freehandHit(el, 160, 200, 2)).toBe(true);
    expect(freehandHit(el, 160, 260, 2)).toBe(false);
  });

  it('只认手绘笔迹：普通图形的几何即使被压住也不该被橡皮擦删掉', () => {
    const plain = createShapeElement(DOC, 'rect');
    expect(freehandHit(plain, plain.frame.x + 1, plain.frame.y + 1, 8)).toBe(false);
  });

  it('跟着 frame.rot 转（旋转后原位置的判定要跟着走）', () => {
    const rotated = createShapeElement(DOC, 'svg', {
      ...freehandShapeFields(geo, 'pencil'),
      frame: { ...geo.frame, rot: Math.PI / 2 },
    });
    // 绕中心转 90° 后，原来水平的线变成竖直：中心点仍然命中。
    const cx = rotated.frame.x + rotated.frame.w / 2;
    const cy = rotated.frame.y + rotated.frame.h / 2;
    expect(freehandHit(rotated, cx, cy, 3)).toBe(true);
    // 原来线端点右移 60px 的探针（水平方向偏出）现在应落到线外。
    expect(freehandHit(rotated, cx + rotated.frame.w / 2 - 4, cy, 1.5)).toBe(false);
  });
});
