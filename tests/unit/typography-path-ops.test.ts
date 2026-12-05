import { describe, expect, it } from 'vitest';
import {
  booleanOp,
  boundsOfMulti,
  dividePolygons,
  multiToPath,
  multiToShape,
  pathToMultiPolygon,
  shapeToMultiPolygon,
  signedArea,
  totalArea,
  type MultiPoly,
} from '../../src/typography/path-ops';
import { createShapeElement } from '../../src/typography/document';
import { shapeGeometry } from '../../src/typography/shapes';

const SIZE = { w: 1000, h: 1000 };

/** 轴对齐矩形 → MultiPolygon（测试的基准件）。 */
function rect(x: number, y: number, w: number, h: number): MultiPoly {
  return [
    [
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ],
    ],
  ];
}

/** 点是否被 MultiPolygon 覆盖（射线法；测试用的独立判据，不复用被测实现）。 */
function covered(mp: MultiPoly, x: number, y: number): boolean {
  let hit = false;
  for (const poly of mp) {
    let inside = false;
    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i]!;
        const b = ring[j]!;
        if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
          inside = !inside;
        }
      }
    }
    if (inside) hit = true;
  }
  return hit;
}

describe('pathToMultiPolygon', () => {
  it('基本的 M/H/V/Z 矩形：一个环、面积正确', () => {
    const mp = pathToMultiPolygon('M0,0 H100 V100 H0 Z');
    expect(mp).toHaveLength(1);
    expect(mp[0]).toHaveLength(1);
    expect(mp[0]![0]).toHaveLength(4);
    expect(totalArea(mp)).toBeCloseTo(10000, 6);
  });

  it('一个命令带多组参数（`L 1 2 3 4`）会展开成多个顶点', () => {
    const mp = pathToMultiPolygon('M0,0 L100,0 100,100 0,100 Z');
    expect(mp[0]![0]).toHaveLength(4);
    expect(totalArea(mp)).toBeCloseTo(10000, 6);
  });

  it('相对命令：小写 l / h / v 走相对坐标', () => {
    expect(totalArea(pathToMultiPolygon('M0,0 h100 v100 h-100 z'))).toBeCloseTo(10000, 6);
  });

  it('`Z` 之后新开的子路径是**另一个**多边形', () => {
    const mp = pathToMultiPolygon('M0,0 H10 V10 H0 Z M100,100 H110 V110 H100 Z');
    expect(mp).toHaveLength(2);
    expect(totalArea(mp)).toBeCloseTo(200, 6);
  });

  it('少于三个点的子路径不构成面（被丢掉，不产生退化环）', () => {
    expect(pathToMultiPolygon('M0,0 L10,10')).toHaveLength(0);
  });

  it('重复的闭合尾点被去掉（Z 前后同一点都不该多出一个顶点）', () => {
    const mp = pathToMultiPolygon('M0,0 H10 V10 H0 L0,0 Z');
    expect(mp[0]![0]).toHaveLength(4);
  });

  it('空路径 / 乱码不抛异常，返回空', () => {
    expect(pathToMultiPolygon('')).toEqual([]);
    expect(pathToMultiPolygon('这不是路径')).toEqual([]);
  });
});

describe('圆弧与贝塞尔的离散化', () => {
  it('椭圆弧的面积逼近 πab（误差 < 1%）', () => {
    const d = shapeGeometry('ellipse', { w: 200, h: 100 }).d;
    const area = totalArea(pathToMultiPolygon(d));
    const exact = Math.PI * 100 * 50;
    expect(Math.abs(area - exact) / exact).toBeLessThan(0.01);
  });

  it('圆角矩形的面积 = 外框 − 四个角被削掉的部分', () => {
    const r = 30;
    const d = shapeGeometry('rect', { w: 200, h: 120, radius: r }).d;
    const area = totalArea(pathToMultiPolygon(d));
    const exact = 200 * 120 - (4 - Math.PI) * r * r;
    expect(Math.abs(area - exact) / exact).toBeLessThan(0.02);
  });

  it('圆弧半径过小时按规范放大（不产生 NaN 顶点）', () => {
    // 弦长 100，给的半径只有 10 —— 规范要求等比放大到 50。
    const mp = pathToMultiPolygon('M0,0 A10,10 0 0 1 100,0 L100,40 L0,40 Z');
    // flat(3) 才是「把所有坐标数字摊平」—— flat(2) 得到的是 [x,y] 对的数组，
    // Number.isFinite([0,0]) 恒为 false，那种断言等于没写。
    const all = mp.flat(3);
    expect(all.every((v) => Number.isFinite(v))).toBe(true);
    expect(totalArea(mp)).toBeGreaterThan(4000);
  });

  it('起终点重合的弧被忽略（否则会算出 NaN）', () => {
    const mp = pathToMultiPolygon('M0,0 A50,50 0 0 1 0,0 L100,0 L100,100 L0,100 Z');
    expect(mp.flat(3).every((v) => Number.isFinite(v))).toBe(true);
    expect(totalArea(mp)).toBeCloseTo(10000, 0);
  });

  it('二次贝塞尔（Q）能解析，最高点落在控制点之内（t=0.5 处为控制点的一半）', () => {
    const mp = pathToMultiPolygon('M0,0 Q50,100 100,0 L100,-30 L0,-30 Z');
    const b = boundsOfMulti(mp)!;
    // 二次贝塞尔在 t=0.5 的 y = 0.25·0 + 0.5·100 + 0.25·0 = 50 ⇒ 最高只到 50，
    // 而不是控制点的 100。这条判据同时钉住「控制点没有被当成曲线上的点」。
    expect(Math.max(b.y + b.h, -b.y)).toBeLessThan(100);
    expect(b.y + b.h).toBeCloseTo(50, 0);
    // 整体外接框：x 0..100，y -30..50
    expect(b.x).toBeCloseTo(0, 1);
    expect(b.y).toBeCloseTo(-30, 1);
  });
});

describe('带洞路径（子路径 → 外环 + 洞）', () => {
  /** 圆环：外圈 r=100、内圈 r=60（`inner: 40`），净面积 π(100²−60²)。 */
  const RING_AREA = Math.PI * (100 * 100 - 60 * 60);
  const ringPath = () => shapeGeometry('ring', { w: 200, h: 200, inner: 40 }).d;

  it('evenodd：同向的内外圈组装成**一个**带洞的 Poly', () => {
    const mp = pathToMultiPolygon(ringPath(), 'evenodd');
    expect(mp).toHaveLength(1);
    expect(mp[0]).toHaveLength(2);
    // 洞必须反向绕：totalArea 靠有向面积相加，同向会加成「两个实心盘」。
    expect(signedArea(mp[0]![0]!)).toBeGreaterThan(0);
    expect(signedArea(mp[0]![1]!)).toBeLessThan(0);
    expect(totalArea(mp)).toBeCloseTo(RING_AREA, -2);
    // 孔洞中心不被覆盖 —— 这才是「空心」。
    expect(covered(mp, 100, 100)).toBe(false);
    expect(covered(mp, 20, 100)).toBe(true);
  });

  it('nonzero：同向的内圈**不**挖洞（这是 nonzero 的语义，不是漏判）', () => {
    const mp = pathToMultiPolygon(ringPath());
    expect(mp[0]).toHaveLength(1);
    expect(totalArea(mp)).toBeCloseTo(Math.PI * 100 * 100, -2);
  });

  it('nonzero：反向的内圈才是洞', () => {
    // 内圈顺时针（与 evenodd 环等价）。
    const d = 'M0,0 H100 V100 H0 Z M20,20 L20,80 L80,80 L80,20 Z';
    const mp = pathToMultiPolygon(d);
    expect(mp).toHaveLength(1);
    expect(mp[0]).toHaveLength(2);
    expect(totalArea(mp)).toBeCloseTo(10000 - 3600, 6);
  });

  it('三层嵌套（外实 / 中洞 / 内岛）拆成两个 Poly', () => {
    const d =
      'M0,0 H100 V100 H0 Z ' +
      'M20,20 H80 V80 H20 Z ' +
      'M40,40 H60 V60 H40 Z';
    const mp = pathToMultiPolygon(d, 'evenodd');
    expect(mp).toHaveLength(2);
    // 外环带洞一块 + 内岛一块。
    expect(mp.map((p) => p.length).sort()).toEqual([1, 2]);
    expect(totalArea(mp)).toBeCloseTo(10000 - 3600 + 400, 6);
    expect(covered(mp, 30, 30)).toBe(false); // 中圈是洞
    expect(covered(mp, 50, 50)).toBe(true); // 内岛又是实心
  });

  it('不相交的子路径仍是各自独立的 Poly（不会被误判成洞）', () => {
    const mp = pathToMultiPolygon('M0,0 H10 V10 H0 Z M100,100 H110 V110 H100 Z', 'evenodd');
    expect(mp).toHaveLength(2);
    expect(totalArea(mp)).toBeCloseTo(200, 6);
  });

  it('外接框相同的环也能判出父子（菱形内接在正方形里）', () => {
    // 内环与外的 bbox 完全一样：包含判定不能只看包围盒。
    const d = 'M0,0 H100 V100 H0 Z M50,0 L100,50 L50,100 L0,50 Z';
    const mp = pathToMultiPolygon(d, 'evenodd');
    expect(mp).toHaveLength(1);
    expect(mp[0]).toHaveLength(2);
    expect(totalArea(mp)).toBeCloseTo(10000 - 5000, 6);
    expect(covered(mp, 50, 50)).toBe(false);
    expect(covered(mp, 10, 10)).toBe(true);
  });

  it('参数化的圆环 / 方框本身就是空心的（元素上没有 evenOdd）', () => {
    const ring = createShapeElement(SIZE, 'ring', {
      frame: { x: 0, y: 0, w: 200, h: 200, rot: 0 },
      inner: 40,
    });
    expect(ring.evenOdd).toBeUndefined();
    const mp = shapeToMultiPolygon(ring);
    expect(mp[0]).toHaveLength(2);
    expect(totalArea(mp)).toBeCloseTo(RING_AREA, -2);

    const frameEl = createShapeElement(SIZE, 'frame', {
      frame: { x: 0, y: 0, w: 100, h: 100, rot: 0 },
      inner: 20,
    });
    expect(totalArea(shapeToMultiPolygon(frameEl))).toBeCloseTo(10000 - 3600, 3);
  });
});

describe('带洞图形的布尔运算', () => {
  const RING_AREA = Math.PI * (100 * 100 - 60 * 60);
  /** 环带被右半矩形吃掉的那一半。 */
  const HALF = RING_AREA / 2;
  const ring = (): MultiPoly => {
    const el = createShapeElement(SIZE, 'ring', {
      frame: { x: 0, y: 0, w: 200, h: 200, rot: 0 },
      inner: 40,
    });
    return shapeToMultiPolygon(el);
  };
  // 圆环 0..200 的右半；环心在 (100,100)。
  const bar = rect(100, 0, 100, 200);

  it('并集：环带 ∪ 矩形，孔洞不会被填实', () => {
    const result = booleanOp('union', [ring(), bar]);
    expect(totalArea(result)).toBeCloseTo(RING_AREA + 20000 - HALF, -2);
    // 孔洞左半（矩形之外）必须还是空的 —— 旧实现把它填成了实心盘。
    expect(covered(result, 60, 100)).toBe(false);
    // 环带左缘、矩形右上角都在。
    expect(covered(result, 20, 100)).toBe(true);
    expect(covered(result, 180, 20)).toBe(true);
  });

  it('异或：孔洞与矩形重叠的部分算「矩形独有」，填上；环带与矩形重叠的部分挖空', () => {
    const result = booleanOp('xor', [ring(), bar]);
    expect(totalArea(result)).toBeCloseTo(RING_AREA + 20000 - 2 * HALF, -2);
    // 左半孔洞在矩形外 ⇒ 不属于任何一方 ⇒ 空。
    expect(covered(result, 60, 100)).toBe(false);
    // 右半孔洞在矩形内 ⇒ 属于矩形独有 ⇒ 实心。
    expect(covered(result, 140, 100)).toBe(true);
    // 环带与矩形重叠的右半 ⇒ 被挖掉。
    expect(covered(result, 190, 100)).toBe(false);
    // 环带左半在矩形外 ⇒ 保留。
    expect(covered(result, 20, 100)).toBe(true);
  });

  it('交集 / 差集都只算环带那一半', () => {
    expect(totalArea(booleanOp('intersection', [ring(), bar]))).toBeCloseTo(HALF, -2);
    expect(totalArea(booleanOp('difference', [ring(), bar]))).toBeCloseTo(HALF, -2);
  });

  it('洞里的岛是独立的一块（不会被当成第二层洞挖掉）', () => {
    const disc = createShapeElement(SIZE, 'ellipse', {
      frame: { x: 70, y: 70, w: 60, h: 60, rot: 0 },
    });
    const result = booleanOp('union', [ring(), shapeToMultiPolygon(disc)]);
    expect(result).toHaveLength(2);
    expect(covered(result, 100, 100)).toBe(true); // 岛心
    expect(covered(result, 55, 100)).toBe(false); // 环与岛之间的空档

    // 序列化后重新解析：岛仍是**实心**的一块（结果不再带 evenOdd，靠绕向）。
    const shaped = multiToShape(result)!;
    const back = pathToMultiPolygon(shaped.path);
    const scale = (shaped.frame.w * shaped.frame.h) / 10_000;
    expect(back.reduce((n, p) => n + p.length, 0)).toBe(3); // 外环 + 洞 + 岛
    expect(totalArea(back) * scale).toBeCloseTo(totalArea(result), -2);
    // 归一化后 200×200 的框压到 100×100：岛心 (50,50)、空档 (27.5,50)。
    expect(covered(back, 50, 50)).toBe(true);
    expect(covered(back, 27.5, 50)).toBe(false);
  });

  it('结果归一化后重新解析仍是空心的（洞的绕向正确）', () => {
    for (const op of ['union', 'xor', 'difference'] as const) {
      const result = booleanOp(op, [ring(), bar]);
      const shaped = multiToShape(result)!;
      const back = pathToMultiPolygon(shaped.path);
      // 归一化把外接框压到 100×100，面积按 (w/100)·(h/100) 缩。
      const scale = (shaped.frame.w * shaped.frame.h) / 10_000;
      expect(totalArea(back) * scale).toBeCloseTo(totalArea(result), -2);
    }
    // 并集把孔洞左半整块围住了 ⇒ 结果必须是一个带洞的 Poly；洞丢了面积也会变大。
    const union = multiToShape(booleanOp('union', [ring(), bar]))!;
    expect(pathToMultiPolygon(union.path).some((p) => p.length > 1)).toBe(true);
  });

  it('拆分：带洞图形与矩形切出的各片面积和 = 并集面积', () => {
    const regions = dividePolygons([ring(), bar]);
    const sum = regions.reduce((s, r) => s + totalArea(r.mp), 0);
    expect(sum).toBeCloseTo(RING_AREA + 20000 - HALF, -2);
    // 环带被切出的两片分别来自两个操作数。
    expect(regions.some((r) => r.top === 0)).toBe(true);
    expect(regions.some((r) => r.top === 1)).toBe(true);
  });
});

describe('布尔运算', () => {
  const a = rect(0, 0, 100, 100);
  const b = rect(50, 50, 100, 100);

  it('并集：两块面积相加再减掉重叠部分', () => {
    expect(totalArea(booleanOp('union', [a, b]))).toBeCloseTo(17500, 4);
  });

  it('交集：只留重叠的那 50×50', () => {
    expect(totalArea(booleanOp('intersection', [a, b]))).toBeCloseTo(2500, 4);
  });

  it('差集：第一个减掉其余', () => {
    expect(totalArea(booleanOp('difference', [a, b]))).toBeCloseTo(7500, 4);
    // 顺序反过来的结果是另一块 —— 这条钉住「差集不是对称的」。
    expect(totalArea(booleanOp('difference', [b, a]))).toBeCloseTo(7500, 4);
    const other = booleanOp('difference', [rect(0, 0, 200, 50), rect(0, 0, 50, 200)]);
    expect(boundsOfMulti(other)).toEqual({ x: 50, y: 0, w: 150, h: 50 });
  });

  it('异或：两块面积相加减掉两倍重叠', () => {
    expect(totalArea(booleanOp('xor', [a, b]))).toBeCloseTo(15000, 4);
  });

  it('挖洞：大方块减小方块得到**带洞**的多边形（两个环）', () => {
    const result = booleanOp('difference', [rect(0, 0, 100, 100), rect(30, 30, 40, 40)]);
    expect(result).toHaveLength(1);
    expect(result[0]).toHaveLength(2);
    expect(totalArea(result)).toBeCloseTo(10000 - 1600, 4);
  });

  it('不相交的两块做并集 → 两个独立多边形', () => {
    const result = booleanOp('union', [rect(0, 0, 10, 10), rect(100, 100, 10, 10)]);
    expect(result).toHaveLength(2);
    expect(totalArea(result)).toBeCloseTo(200, 4);
  });

  it('只有一个操作数时原样返回', () => {
    expect(booleanOp('union', [a])).toEqual(a);
  });

  it('没有操作数时返回空', () => {
    expect(booleanOp('union', [])).toEqual([]);
  });
});

describe('dividePolygons（拆分）', () => {
  const bounds = (mp: MultiPoly) => boundsOfMulti(mp)!;

  it('两个相交矩形 ⇒ 三块：只在 A、重叠、只在 B', () => {
    const a = rect(0, 0, 100, 100);
    const b = rect(50, 0, 100, 100);
    const regions = dividePolygons([a, b]);
    expect(regions).toHaveLength(3);

    // 以左边界区分：A−B 从 0 开始、重叠从 50、B−A 从 100。
    const aOnly = regions.find((r) => bounds(r.mp).x === 0)!;
    const overlap = regions.find((r) => bounds(r.mp).x === 50)!;
    const bOnly = regions.find((r) => bounds(r.mp).x === 100)!;
    expect(totalArea(aOnly.mp)).toBeCloseTo(5000, 4);
    expect(totalArea(overlap.mp)).toBeCloseTo(5000, 4);
    expect(totalArea(bOnly.mp)).toBeCloseTo(5000, 4);
    // 样式来源：A−B 在最底层图形；重叠与 B−A 都被 B（后画的）盖住。
    expect(aOnly.top).toBe(0);
    expect(overlap.top).toBe(1);
    expect(bOnly.top).toBe(1);
  });

  it('不相交 ⇒ 两个面，各归各的来源', () => {
    const regions = dividePolygons([rect(0, 0, 10, 10), rect(100, 100, 10, 10)]);
    expect(regions).toHaveLength(2);
    expect(regions.map((r) => r.top).sort()).toEqual([0, 1]);
    expect(totalArea(regions[0]!.mp)).toBeCloseTo(100, 4);
  });

  it('完全包含 ⇒ 内层一块 + 外层带洞一块', () => {
    const regions = dividePolygons([rect(0, 0, 100, 100), rect(25, 25, 50, 50)]);
    expect(regions).toHaveLength(2);
    const inner = regions.find((r) => bounds(r.mp).w === 50)!;
    const outer = regions.find((r) => bounds(r.mp).w === 100)!;
    expect(inner.top).toBe(1);
    expect(outer.top).toBe(0);
    expect(totalArea(inner.mp)).toBeCloseTo(2500, 4);
    expect(totalArea(outer.mp)).toBeCloseTo(7500, 4);
    // 外层是一个带洞的多边形（外环 + 内环）。
    expect(outer.mp).toHaveLength(1);
    expect(outer.mp[0]).toHaveLength(2);
  });

  it('三块图形：每个面只算一次，总面积 = 并集面积', () => {
    const polys = [rect(0, 0, 100, 100), rect(50, 0, 100, 100), rect(25, 50, 100, 100)];
    const regions = dividePolygons(polys);
    const sum = regions.reduce((s, r) => s + totalArea(r.mp), 0);
    const unionArea = totalArea(booleanOp('union', polys));
    expect(sum).toBeCloseTo(unionArea, 4);
    // 每个面至少有一个来源，且来源下标合法。
    for (const r of regions) expect(r.top).toBeGreaterThanOrEqual(0);
    for (const r of regions) expect(r.top).toBeLessThan(polys.length);
  });

  it('完全重合 ⇒ 只有一个面（不会拆出重复的块）', () => {
    const a = rect(0, 0, 100, 100);
    expect(dividePolygons([a, a])).toHaveLength(1);
  });

  it('空输入 / 空图形 ⇒ 没有面', () => {
    expect(dividePolygons([])).toEqual([]);
    expect(dividePolygons([[], rect(0, 0, 10, 10)])).toHaveLength(1);
  });
});

describe('multiToShape（归一化到 0..100 authored）', () => {
  it('外接框成为新 frame，路径被归一化进 100×100', () => {
    const mp = booleanOp('union', [rect(200, 300, 100, 50), rect(250, 320, 100, 50)]);
    const shaped = multiToShape(mp)!;
    expect(shaped.frame).toEqual({ x: 200, y: 300, w: 150, h: 70 });
    const coords = shaped.path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    expect(Math.min(...coords)).toBeGreaterThanOrEqual(-0.01);
    expect(Math.max(...coords)).toBeLessThanOrEqual(100.01);
  });

  it('路径能被重新解析，且面积比例保持不变', () => {
    const mp = booleanOp('difference', [rect(0, 0, 100, 100), rect(30, 30, 40, 40)]);
    const shaped = multiToShape(mp)!;
    const back = pathToMultiPolygon(shaped.path);
    // 原框正好是 100×100 ⇒ 归一化的比例因子是 1，面积原样保留。
    expect(totalArea(back)).toBeCloseTo(8400, 1);
  });

  it('空输入返回 null（调用方据此「不改文档」）', () => {
    expect(multiToShape([])).toBeNull();
  });
});

describe('shapeToMultiPolygon（元素 → 文档坐标）', () => {
  it('把元素的 frame 偏移算进去', () => {
    const el = createShapeElement(SIZE, 'rect', {
      frame: { x: 200, y: 300, w: 100, h: 50, rot: 0 },
    });
    const mp = shapeToMultiPolygon(el);
    expect(boundsOfMulti(mp)).toEqual({ x: 200, y: 300, w: 100, h: 50 });
  });

  it('round-rect 的面积小于整块（圆角真的被削掉了）', () => {
    const el = createShapeElement(SIZE, 'rect', {
      frame: { x: 0, y: 0, w: 200, h: 100, rot: 0 },
      radius: 30,
    });
    expect(totalArea(shapeToMultiPolygon(el))).toBeLessThan(20000);
    expect(totalArea(shapeToMultiPolygon(el))).toBeGreaterThan(18000);
  });

  it('星形的面积小于外接框', () => {
    const el = createShapeElement(SIZE, 'star', {
      frame: { x: 0, y: 0, w: 200, h: 200, rot: 0 },
      sides: 5,
    });
    expect(totalArea(shapeToMultiPolygon(el))).toBeLessThan(200 * 200);
  });

  it('自定义 svg 图形按 0..100 缩放回元素尺寸', () => {
    const el = createShapeElement(SIZE, 'svg', {
      frame: { x: 100, y: 100, w: 300, h: 150, rot: 0 },
      path: 'M0,0 H100 V100 H0 Z',
    });
    expect(boundsOfMulti(shapeToMultiPolygon(el))).toEqual({ x: 100, y: 100, w: 300, h: 150 });
  });

  it("pathUnit: 'px' 的路径不再乘 100 的比例（文本转路径的坐标系）", () => {
    const el = createShapeElement(SIZE, 'svg', {
      frame: { x: 10, y: 20, w: 300, h: 100, rot: 0 },
      // 像素空间：正好铺满 frame。
      path: 'M0,0 H300 V100 H0 Z',
      pathUnit: 'px',
    });
    expect(boundsOfMulti(shapeToMultiPolygon(el))).toEqual({ x: 10, y: 20, w: 300, h: 100 });
  });

  it('px 路径与 0..100 路径做布尔时能对上（不会把 px 当成 authored）', () => {
    const px = createShapeElement(SIZE, 'svg', {
      frame: { x: 0, y: 0, w: 100, h: 100, rot: 0 },
      path: 'M0,0 H50 V50 H0 Z',
      pathUnit: 'px',
    });
    const authored = createShapeElement(SIZE, 'svg', {
      frame: { x: 0, y: 0, w: 100, h: 100, rot: 0 },
      path: 'M0,0 H50 V50 H0 Z',
    });
    // 100×100 的框里两者恰好重合：并集面积 = 2500。
    expect(totalArea(booleanOp('union', [shapeToMultiPolygon(px), shapeToMultiPolygon(authored)]))).toBeCloseTo(
      2500,
      3,
    );
  });

  it('frame.rot 绕框心转进多边形（布尔不再按没转的框算）', () => {
    const el = createShapeElement(SIZE, 'rect', {
      frame: { x: 200, y: 300, w: 100, h: 50, rot: Math.PI / 2 },
    });
    // 100×50 转 90° ⇒ 外接框 50×100，中心不动（250, 325）。
    const b = boundsOfMulti(shapeToMultiPolygon(el))!;
    expect(b.x).toBeCloseTo(225, 6);
    expect(b.y).toBeCloseTo(275, 6);
    expect(b.w).toBeCloseTo(50, 6);
    expect(b.h).toBeCloseTo(100, 6);
    expect(totalArea(shapeToMultiPolygon(el))).toBeCloseTo(5000, 3);
  });

  it('转 45° 的方块外接框按对角线放大', () => {
    const el = createShapeElement(SIZE, 'rect', {
      frame: { x: 0, y: 0, w: 100, h: 100, rot: Math.PI / 4 },
    });
    const b = boundsOfMulti(shapeToMultiPolygon(el))!;
    // 顶点落在 (50±50√2/2, 50±50√2/2) ⇒ 边长 100/√2 × 2 ≈ 141.42。
    expect(b.w).toBeCloseTo(100 * Math.SQRT2, 4);
    expect(b.h).toBeCloseTo(100 * Math.SQRT2, 4);
    expect(b.x).toBeCloseTo(50 - 50 * Math.SQRT2, 4);
  });

  it('flipX / flipY 也烘焙进去（镜像后的覆盖区换了角）', () => {
    // 不对称三角形：未翻转时右半边多、翻转后左半边多。
    const base = {
      frame: { x: 0, y: 0, w: 100, h: 100, rot: 0 },
      path: 'M0,0 H100 L80,100 Z',
    };
    const plain = createShapeElement(SIZE, 'svg', { ...base });
    const flipped = createShapeElement(SIZE, 'svg', { ...base });
    flipped.flipX = true;
    expect(covered(shapeToMultiPolygon(plain), 90, 20)).toBe(true);
    expect(covered(shapeToMultiPolygon(plain), 10, 20)).toBe(false);
    expect(covered(shapeToMultiPolygon(flipped), 90, 20)).toBe(false);
    expect(covered(shapeToMultiPolygon(flipped), 10, 20)).toBe(true);
  });
});

describe('multiToPath', () => {
  it('每个环独立成一段 M…Z', () => {
    const d = multiToPath(booleanOp('difference', [rect(0, 0, 100, 100), rect(30, 30, 40, 40)]));
    expect(d.match(/M/g)!.length).toBe(2);
    expect(d.match(/Z/g)!.length).toBe(2);
  });


});
