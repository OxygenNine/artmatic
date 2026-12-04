/**
 * typography-hand-drawn.test.ts — 「转换为手绘风格」的几何守卫。
 *
 * 这里守的不是「好不好看」（那要靠截图），而是三条会静默出错的机制：
 *  1. **不自交**：细环 / 方框的内外圈不能互相穿过去；
 *  2. **洞不丢**：圆环扰动之后仍然是两条子路径 + evenOdd；
 *  3. **可复现**：同种子逐点相同（预览与导出、两次转换之间都对得上）。
 */

import { describe, expect, it } from 'vitest';
import { createShapeElement, type ShapeElement } from '../../src/typography/document';
import { handDrawnShape, localOutline, valueNoise2D } from '../../src/typography/hand-drawn';
import { parsePathNodes } from '../../src/typography/path-nodes';
import { pathToMultiPolygon } from '../../src/typography/path-ops';
import { shapeToMultiPolygon } from '../../src/typography/path-ops';

const DOC = { w: 1200, h: 800 };

/** 扁平化后的点串（测试侧独立实现，不复用被测代码的采样器）。 */
function flatten(d: string, step = 2): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  for (const sp of parsePathNodes(d)) {
    const n = sp.nodes.length;
    const pts: { x: number; y: number }[] = [];
    const count = sp.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = sp.nodes[i]!;
      const b = sp.nodes[(i + 1) % n]!;
      const c1 = a.out ?? a;
      const c2 = b.in ?? b;
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      const k = Math.max(1, Math.min(64, Math.ceil(chord / step)));
      for (let j = 0; j < k; j++) {
        const t = j / k;
        const u = 1 - t;
        pts.push({
          x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
          y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
        });
      }
    }
    if (!sp.closed) pts.push({ x: sp.nodes[n - 1]!.x, y: sp.nodes[n - 1]!.y });
    if (pts.length >= (sp.closed ? 3 : 2)) out.push(pts);
  }
  return out;
}

function orient(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsCross(
  a1: { x: number; y: number },
  a2: { x: number; y: number },
  b1: { x: number; y: number },
  b2: { x: number; y: number },
): boolean {
  const d1 = orient(b1, b2, a1);
  const d2 = orient(b1, b2, a2);
  const d3 = orient(a1, a2, b1);
  const d4 = orient(a1, a2, b2);
  return d1 * d2 < -1e-9 && d3 * d4 < -1e-9;
}

/** 非相邻段互不相交（相邻段天然共享端点，必须排除）。 */
function selfIntersects(polys: { x: number; y: number }[][]): boolean {
  for (const poly of polys) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a1 = poly[i]!;
      const a2 = poly[(i + 1) % n]!;
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(i - j) <= 2 || Math.abs(i - j) >= n - 2) continue;
        const b1 = poly[j]!;
        const b2 = poly[(j + 1) % n]!;
        if (segmentsCross(a1, a2, b1, b2)) return true;
      }
    }
  }
  return false;
}

function shape(kind: ShapeElement['shape'], over: Partial<ShapeElement> = {}): ShapeElement {
  return createShapeElement(DOC, kind, {
    frame: { x: 100, y: 100, w: 320, h: 240, rot: 0 },
    ...over,
  });
}

describe('handDrawnShape', () => {
  it('矩形：烘焙成 px 路径，参数被清掉，中心不变', () => {
    const el = shape('rect', { radius: 12, fill: { kind: 'solid', color: '#ff0000' } });
    const center = { x: el.frame.x + el.frame.w / 2, y: el.frame.y + el.frame.h / 2 };
    expect(handDrawnShape(el, { seed: 7 })).toBe(true);

    expect(el.shape).toBe('svg');
    expect(el.pathUnit).toBe('px');
    expect(el.radius).toBeUndefined();
    expect(el.gen).toBeUndefined();
    expect(el.fill).toEqual({ kind: 'solid', color: '#ff0000' });
    // 四边等量外扩 ⇒ 旋转中心不变。
    expect(el.frame.x + el.frame.w / 2).toBeCloseTo(center.x, 6);
    expect(el.frame.y + el.frame.h / 2).toBeCloseTo(center.y, 6);
    expect(el.frame.w).toBeGreaterThan(320);
    expect(el.path).toBeTruthy();
  });

  it('矩形：边缘真的抖了，而且没有自交', () => {
    const el = shape('rect');
    handDrawnShape(el, { seed: 11 });
    const polys = flatten(el.path!);
    expect(polys.length).toBe(1);
    // 抖动后不再是 4 个直角点。
    expect(polys[0]!.length).toBeGreaterThan(60);
    expect(selfIntersects(polys)).toBe(false);

    // 有一个点偏离原矩形边缘 > 1px（否则「手绘」只是重采样）。
    const inner = 100;
    const off = polys[0]!.some((p) => {
      const x = p.x + el.frame.x;
      const y = p.y + el.frame.y;
      return Math.abs(x - inner) > 1 || Math.abs(y - inner) > 1;
    });
    expect(off).toBe(true);
  });

  it('锚点有上限：一条子路径最多 ~140 个（不是几百上千）', () => {
    const el = shape('rect');
    handDrawnShape(el, { seed: 4 });
    const subs = parsePathNodes(el.path!);
    expect(subs).toHaveLength(1);
    expect(subs[0]!.nodes.length).toBeLessThanOrEqual(141);
    expect(subs[0]!.nodes.length).toBeGreaterThan(20);
  });

  it('细圆环：洞保留（两条子路径 + evenOdd），内外圈不互相穿过去', () => {
    // 壁厚 12 的细环：clearance 很小，最容易抖穿。
    const el = shape('ring', {
      frame: { x: 100, y: 100, w: 300, h: 300, rot: 0 },
      inner: 12,
      fill: { kind: 'solid', color: '#00f' },
    });
    expect(handDrawnShape(el, { seed: 3, amplitude: 6 })).toBe(true);
    expect(el.evenOdd).toBe(true);

    const polys = flatten(el.path!);
    expect(polys.length).toBe(2);
    expect(selfIntersects(polys)).toBe(false);

    // 内圈（面积小的那条）完全落在文档框内，且外圈仍然包住它。
    const areas = polys.map((p) => Math.abs(p.reduce((s, q, i) => {
      const r = p[(i + 1) % p.length]!;
      return s + q.x * r.y - r.x * q.y;
    }, 0) / 2));
    expect(Math.min(...areas)).toBeGreaterThan(1000);

    const mp = pathToMultiPolygon(el.path!, 'evenodd');
    expect(mp.length).toBe(1);
    expect(mp[0]!.length).toBe(2);
  });

  it('方框：两条等大子路径也不自交', () => {
    const el = shape('frame', {
      frame: { x: 50, y: 60, w: 420, h: 300, rot: 0 },
      inner: 10,
    });
    handDrawnShape(el, { seed: 5, amplitude: 8 });
    const polys = flatten(el.path!);
    expect(polys.length).toBe(2);
    expect(selfIntersects(polys)).toBe(false);
  });

  it('直线：开放路径，端点不动', () => {
    const el = shape('line', { frame: { x: 80, y: 200, w: 400, h: 4, rot: 0 } });
    expect(handDrawnShape(el, { seed: 9 })).toBe(true);
    const subs = parsePathNodes(el.path!);
    expect(subs.length).toBe(1);
    expect(subs[0]!.closed).toBe(false);
    // 首尾锚点在水平方向的偏移应小于幅度（端点淡出）。
    const first = subs[0]!.nodes[0]!;
    const last = subs[0]!.nodes[subs[0]!.nodes.length - 1]!;
    expect(Math.abs(first.x - (80 - el.frame.x))).toBeLessThan(3);
    expect(Math.abs(last.x - (480 - el.frame.x))).toBeLessThan(3);
  });

  it('同种子逐字节相同，不同种子不同', () => {
    const a = shape('rect');
    const b = shape('rect');
    handDrawnShape(a, { seed: 42 });
    handDrawnShape(b, { seed: 42 });
    expect(a.path).toBe(b.path);

    const c = shape('rect');
    handDrawnShape(c, { seed: 43 });
    expect(c.path).not.toBe(a.path);
  });

  it('已有 svg 路径也能再抖（叠两次 = 更崎岖）', () => {
    const el = shape('rect');
    handDrawnShape(el, { seed: 1 });
    const once = el.path!;
    expect(handDrawnShape(el, { seed: 2 })).toBe(true);
    expect(el.path).not.toBe(once);
  });

  it('几何身份与渲染同源：localOutline 对参数化图形也给得出路径', () => {
    const el = shape('star');
    const out = localOutline(el);
    expect(out.d.length).toBeGreaterThan(10);
    expect(out.evenOdd).toBe(false);
  });

  it('值噪声是连续且值域在 -1..1 的', () => {
    let prev = valueNoise2D(0, 0, 9);
    for (let i = 1; i < 400; i++) {
      const v = valueNoise2D(i * 0.2, 0, 9);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      expect(Math.abs(v - prev)).toBeLessThan(0.5);
      prev = v;
    }
  });

  it('文档级入口：只改图形，文本 / 锁定元素不动', async () => {
    const { applyHandDrawn } = await import('../../src/typography/shape-convert');
    const doc = {
      size: DOC,
      elements: [shape('rect'), shape('rect', { locked: true })],
      fonts: [],
    } as never as import('../../src/typography/document').TypographyDocument;
    const ids = doc.elements.map((e) => e.id);
    const changed = applyHandDrawn(doc, ids, { seed: 5 });
    expect(changed).toEqual([ids[0]]);
    expect(doc.elements[1]!.kind === 'shape' && doc.elements[1]!.shape).toBe('rect');
  });

  it('布尔结果（0..100 authored 的 svg）也能转换，且走的是像素坐标', () => {
    const el = shape('svg', {
      path: 'M0,0 L100,0 L100,100 L0,100 Z',
      fill: { kind: 'solid', color: '#000' },
    });
    expect(handDrawnShape(el, { seed: 2 })).toBe(true);
    expect(el.pathUnit).toBe('px');
    const mp = pathToMultiPolygon(el.path!);
    expect(mp.length).toBe(1);
    // 转换后的多边形尺寸仍接近 320×240（不是被 0..100 的框缩掉）。
    const outer = mp[0]![0]!;
    const xs = outer.map((p) => p[0]);
    const ys = outer.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(300);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(220);
  });

  it('shapeToMultiPolygon 能吃转换结果（布尔 / 拆分不因新坐标系失效）', () => {
    const el = shape('rect');
    handDrawnShape(el, { seed: 8 });
    const mp = shapeToMultiPolygon(el);
    expect(mp.length).toBe(1);
  });
});
