/**
 * freehand.ts — 手绘笔迹 → 矢量路径（纯函数，不碰 DOM）。
 *
 * 画布上拖一笔，这里把采样点变成 `ShapeElement` 能直接渲染的几何：
 *  - 铅笔：一条平滑的三次贝塞尔中心线（描边，无填充）；
 *  - 荧光笔：沿中心线展开的**变宽色带**（横向粗、纵向细，半透明填充）；
 *  - 像素笔：吸附到方格后的矩形并集（填充）。
 *
 * 三条共同约定：
 *  1. 结果路径写在 `pathUnit:'px'` 的局部坐标系里（与文本转路径同一条理由：
 *     笔画常常是几百乘几十，0..100 authored 会把描边拉成一边粗一边细）；
 *  2. `frame` 由实际几何的外接框决定，**不是**起笔到落笔的包围盒 —— 笔宽、
 *     荧光带的斜接都会溢出，不扩框就会被 SVG 的 viewBox 裁掉；
 *  3. 采样点先过 Ramer–Douglas–Peucker 简化再拟合。不简化的话，一根 2000px
 *     的长笔画会有上千个节点，光栅化缓存与顶点编辑都会被拖垮。
 */

import type { FreehandMeta, Paint, ShapeElement, Stroke } from './document';
import { parsePathNodes, serializePathNodes, type SubPath } from './path-nodes';
import { shapeGeometry } from './shapes';

/** 可绘制的笔（橡皮擦不是笔，它只删元素）。 */
export type FreehandBrush = FreehandMeta['brush'];

/** 手绘页的工具：三支笔 + 橡皮擦。 */
export type DrawTool = FreehandBrush | 'eraser';

/** 每种笔的默认笔宽（文档 px；像素笔是**格子边长**）。 */
export const FREEHAND_DEFAULT_WIDTH: Record<FreehandBrush, number> = {
  pencil: 4,
  pixel: 10,
  highlighter: 20,
};

export interface FreehandPoint {
  x: number;
  y: number;
}

export interface FreehandGeometry {
  frame: { x: number; y: number; w: number; h: number };
  path: string;
  fill: Paint;
  stroke: Stroke | null;
}

/** 荧光笔的整体不透明度。太低看不见，太高会把底下的字盖住。 */
export const HIGHLIGHTER_OPACITY = 0.38;

/** 一次笔画的采样点上限。超出就按步长抽稀 —— 只影响手感，不影响确定性。 */
const MAX_POINTS = 4000;

function finite(p: FreehandPoint): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** 去掉重复点（手抖时会连发同一个坐标，RDP 对零长度段没有意义）。 */
export function dedupePoints(points: readonly FreehandPoint[], minDist = 1.2): FreehandPoint[] {
  const out: FreehandPoint[] = [];
  for (const p of points) {
    if (!finite(p)) continue;
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < minDist) continue;
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

/**
 * 输入平滑（**防抖**）：指数滑动平均。
 *
 * `factor` 越大越跟手（0.45 是鼠标下的手感平衡点）：0.2 会明显拖尾，
 * 0.9 基本等于没开。只在编辑器的采样阶段用，几何层不再二次平滑 ——
 * 预览与成品必须共用同一串点。
 */
export function stabilizePoints(points: readonly FreehandPoint[], factor = 0.45): FreehandPoint[] {
  if (points.length < 3) return points.map((p) => ({ x: p.x, y: p.y }));
  const k = Math.max(0.05, Math.min(0.95, factor));
  const out: FreehandPoint[] = [{ ...points[0]! }];
  let sx = points[0]!.x;
  let sy = points[0]!.y;
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    sx += (p.x - sx) * k;
    sy += (p.y - sy) * k;
    out.push({ x: sx, y: sy });
  }
  return out;
}

/**
 * 几何侧的一遍邻域平均（首尾保留）。
 *
 * 鼠标事件的抖动不只是「点密」，还有 ±1px 的横向毛刺 —— 只做 RDP 会把这些
 * 毛刺当成特征保留下来，描出来就是锯齿。平均之后再简化，锯齿才真的消失。
 */
export function smoothPolyline(points: readonly FreehandPoint[]): FreehandPoint[] {
  const n = points.length;
  if (n < 3) return points.map((p) => ({ x: p.x, y: p.y }));
  const out: FreehandPoint[] = [{ ...points[0]! }];
  for (let i = 1; i < n - 1; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const c = points[i + 1]!;
    out.push({ x: (a.x + 2 * b.x + c.x) / 4, y: (a.y + 2 * b.y + c.y) / 4 });
  }
  out.push({ ...points[n - 1]! });
  return out;
}

/** 按「最多这么多个锚点」再重采样一次（笔画再长也不让节点数爆掉）。 */
function capDensity(points: readonly FreehandPoint[], maxNodes: number): FreehandPoint[] {
  if (points.length <= maxNodes) return points.map((p) => ({ x: p.x, y: p.y }));
  let len = 0;
  for (let i = 1; i < points.length; i++) len += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  return resamplePolyline(points, Math.max(1, len / maxNodes));
}

/** 点到线段的距离。 */
function distToSegment(p: FreehandPoint, a: FreehandPoint, b: FreehandPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Ramer–Douglas–Peucker 简化（迭代实现，递归版在长笔画上会爆栈）。
 *
 * 保留下来的点**按原顺序**，首尾一定在。
 */
export function simplifyPoints(points: readonly FreehandPoint[], tol: number): FreehandPoint[] {
  const n = points.length;
  if (n <= 2 || tol <= 0) return points.map((p) => ({ x: p.x, y: p.y }));

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let worstD = tol;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(points[i]!, points[a]!, points[b]!);
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push([a, worst], [worst, b]);
  }

  const out: FreehandPoint[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push({ x: points[i]!.x, y: points[i]!.y });
  return out;
}

/** 按弧长等距重采样（首尾保留）。 */
export function resamplePolyline(points: readonly FreehandPoint[], spacing: number): FreehandPoint[] {
  if (points.length < 2 || !(spacing > 0)) return points.map((p) => ({ ...p }));
  const out: FreehandPoint[] = [{ ...points[0]! }];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg <= 1e-6) continue;
    let cursor = spacing - carry;
    while (cursor <= seg) {
      const t = cursor / seg;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      cursor += spacing;
    }
    carry = seg - (cursor - spacing);
  }
  const last = points[points.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > spacing * 0.25) out.push({ ...last });
  return out;
}

/**
 * 均匀 Catmull-Rom → 三次贝塞尔节点。
 *
 * 张力取 1/6 是均匀参数化的标准式：控制点 = 本点 ± (下一点 − 上一点)/6。
 * 对闭合子路径，首尾互为邻居，接缝处的切线才是连续的。
 */
export function smoothSubPath(points: readonly FreehandPoint[], closed: boolean): SubPath {
  const n = points.length;
  const nodes = points.map((p) => ({
    x: p.x,
    y: p.y,
    in: null as { x: number; y: number } | null,
    out: null as { x: number; y: number } | null,
  }));
  const at = (i: number): FreehandPoint => {
    if (closed) return points[(i + n) % n]!;
    return points[Math.max(0, Math.min(n - 1, i))]!;
  };
  for (let i = 0; i < n; i++) {
    const prev = at(i - 1);
    const cur = points[i]!;
    const next = at(i + 1);
    const dx = (next.x - prev.x) / 6;
    const dy = (next.y - prev.y) / 6;
    nodes[i]!.out = { x: cur.x + dx, y: cur.y + dy };
    nodes[i]!.in = { x: cur.x - dx, y: cur.y - dy };
  }
  return { closed, nodes };
}

/** 圆点（单击一笔）：12 边多边形足够 —— 屏幕上它只有几个像素。 */
function dotSubPath(p: FreehandPoint, radius: number): SubPath {
  const pts: FreehandPoint[] = [];
  const r = Math.max(0.5, radius);
  for (let i = 0; i < 12; i++) {
    const a = (Math.PI * 2 * i) / 12;
    pts.push({ x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r });
  }
  return {
    closed: true,
    nodes: pts.map((q) => ({ x: q.x, y: q.y, in: null, out: null })),
  };
}

/**
 * 荧光带：沿中心线两侧各偏移一个随方向变化的半宽。
 *
 * 「横向略粗、纵向略细」用切线方向的 |x| 分量实现：水平绘制时系数 1，
 * 垂直绘制时 0.6。半宽随方向连续变化，渐变处不会有台阶。
 */
function highlighterSubPath(points: readonly FreehandPoint[], width: number): SubPath | null {
  const n = points.length;
  if (n < 2) return null;
  const halfAt = (i: number): number => {
    const a = points[Math.max(0, i - 1)]!;
    const b = points[Math.min(n - 1, i + 1)]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const ax = len > 1e-6 ? Math.abs(b.x - a.x) / len : 0;
    const base = (width / 2) * (0.6 + 0.4 * ax);
    if (i === 0 || i === n - 1) return base;

    /*
     * 斜接：转角越大，外侧偏移点离得越远，不放大就会在拐角处豁一个口。
     * 但**直段不能夹** —— 用「看得见的转角」判，而不是段长：密集重采样后
     * 每段只有几像素，按段长夹会把整条带子掐成虚线。
     */
    const p0 = points[i - 1]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const v1x = p1.x - p0.x;
    const v1y = p1.y - p0.y;
    const v2x = p2.x - p1.x;
    const v2y = p2.y - p1.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) return base;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
    const turn = Math.acos(cos);
    const miter = 1 / Math.max(0.3, Math.cos(turn / 2));
    const wanted = base * Math.min(miter, 2.2);
    // 只在真转角上按相邻段长的一半夹：发卡弯两侧的偏移点会交叉。
    if (turn < 0.6) return wanted;
    return Math.min(wanted, (Math.min(l1, l2) / 2) * 1.6);
  };
  const left: FreehandPoint[] = [];
  const right: FreehandPoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[Math.max(0, i - 1)]!;
    const b = points[Math.min(n - 1, i + 1)]!;
    let tx = b.x - a.x;
    let ty = b.y - a.y;
    const len = Math.hypot(tx, ty);
    if (len < 1e-6) {
      tx = 1;
      ty = 0;
    } else {
      tx /= len;
      ty /= len;
    }
    const h = halfAt(i);
    left.push({ x: points[i]!.x - ty * h, y: points[i]!.y + tx * h });
    right.push({ x: points[i]!.x + ty * h, y: points[i]!.y - tx * h });
  }
  const ring = [...left, ...right.reverse()];
  return {
    closed: true,
    nodes: ring.map((q) => ({ x: q.x, y: q.y, in: null, out: null })),
  };
}

/**
 * 像素笔：把采样点吸附到方格，按行合并成横条。
 *
 * 合并是必须的 —— 逐格出一个矩形时，一条 2000px 的笔画会产出三万多条命令，
 * 远超任何光栅化缓存该承受的量。合并后同一行的连续格子是一条矩形。
 */
export function pixelCells(points: readonly FreehandPoint[], cell: number): Map<number, { x0: number; x1: number }[]> {
  const rows = new Map<number, { x0: number; x1: number }[]>();
  const c = Math.max(2, cell);
  const step = Math.max(1, c * 0.4);
  const add = (gx: number, gy: number): void => {
    const list = rows.get(gy);
    if (!list) {
      rows.set(gy, [{ x0: gx, x1: gx }]);
      return;
    }
    const last = list[list.length - 1];
    if (last && gx <= last.x1 + 1 && gx >= last.x0 - 1) {
      last.x0 = Math.min(last.x0, gx);
      last.x1 = Math.max(last.x1, gx);
      return;
    }
    list.push({ x0: gx, x1: gx });
  };

  let prev: FreehandPoint | null = null;
  for (const p of points) {
    if (prev) {
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      const len = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.ceil(len / step));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        add(Math.floor((prev.x + dx * t) / c), Math.floor((prev.y + dy * t) / c));
      }
    } else {
      add(Math.floor(p.x / c), Math.floor(p.y / c));
    }
    prev = p;
  }
  return rows;
}

function pixelSubPaths(rows: Map<number, { x0: number; x1: number }[]>, cell: number): SubPath[] {
  const out: SubPath[] = [];
  for (const [gy, runs] of rows) {
    for (const r of runs) {
      const x = r.x0 * cell;
      const y = gy * cell;
      const w = (r.x1 - r.x0 + 1) * cell;
      out.push({
        closed: true,
        nodes: [
          { x, y, in: null, out: null },
          { x: x + w, y, in: null, out: null },
          { x: x + w, y: y + cell, in: null, out: null },
          { x, y: y + cell, in: null, out: null },
        ],
      });
    }
  }
  return out;
}

interface Built {
  subPaths: SubPath[];
  fill: Paint;
  stroke: Stroke | null;
  /** 几何在笔宽之外还要留的余量（描边半宽 / 荧光带外扩）。 */
  margin: number;
}

function build(brush: FreehandBrush, raw: readonly FreehandPoint[], width: number, color: string): Built | null {
  let pts = dedupePoints(raw);
  if (pts.length > MAX_POINTS) {
    const stride = Math.ceil(pts.length / MAX_POINTS);
    pts = pts.filter((_, i) => i % stride === 0 || i === pts.length - 1);
  }
  if (!pts.length) return null;

  const w = Math.max(0.5, width);

  if (brush === 'pixel') {
    const cell = Math.max(3, Math.round(w));
    // 像素笔的格子按笔宽走：先抽稀到半格，再吸附 —— 太密只会重复点亮同一格。
    const simplified = simplifyPoints(pts, cell * 0.35);
    const subPaths = pixelSubPaths(pixelCells(simplified, cell), cell);
    if (!subPaths.length) return null;
    return {
      subPaths,
      fill: { kind: 'solid', color },
      stroke: null,
      margin: cell * 0.75,
    };
  }

  if (brush === 'highlighter') {
    const simplified = simplifyPoints(smoothPolyline(pts), 1.6);
    if (simplified.length < 2) {
      return {
        subPaths: [dotSubPath(simplified[0]!, w / 2)],
        fill: solidAlpha(color),
        stroke: null,
        margin: w / 2 + 2,
      };
    }
    const dense = capDensity(resamplePolyline(simplified, Math.max(3, w * 0.4)), 220);
    const sp = highlighterSubPath(dense, w);
    if (!sp) return null;
    return { subPaths: [sp], fill: solidAlpha(color), stroke: null, margin: w / 2 + 2 };
  }

  // 铅笔：阻尼稍大一点，手抖不该被原样保留。
  const simplified = simplifyPoints(smoothPolyline(pts), Math.max(1.2, w * 0.3));
  if (simplified.length < 2) {
    return {
      subPaths: [dotSubPath(simplified[0]!, w / 2)],
      fill: { kind: 'solid', color },
      stroke: null,
      margin: w / 2 + 2,
    };
  }
  const dense = capDensity(resamplePolyline(simplified, Math.max(4, w * 1.2)), 160);
  return {
    subPaths: [smoothSubPath(dense, false)],
    fill: { kind: 'none' },
    stroke: { color, width: w, style: 'solid' },
    margin: w / 2 + 2,
  };
}

function solidAlpha(color: string): Paint {
  return { kind: 'solid', color, opacity: HIGHLIGHTER_OPACITY };
}

/** 一串子路径的外接框（不管手柄 —— 手柄不会超出相邻锚点的凸包太多）。 */
function boundsOfSubPaths(subPaths: readonly SubPath[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const sp of subPaths) {
    for (const n of sp.nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    // 控制点可能甩到锚点外（Catmull-Rom 的过冲），一并计入。
    for (const n of sp.nodes) {
      for (const h of [n.in, n.out]) {
        if (!h) continue;
        if (h.x < minX) minX = h.x;
        if (h.x > maxX) maxX = h.x;
        if (h.y < minY) minY = h.y;
        if (h.y > maxY) maxY = h.y;
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

/**
 * 采样点 → 元素几何。
 *
 * 返回 null = 没有可画的点（例如指针没移动且坐标非法）。
 */
export function buildFreehandGeometry(
  brush: FreehandBrush,
  points: readonly FreehandPoint[],
  width: number,
  color: string,
): FreehandGeometry | null {
  const built = build(brush, points, width, color);
  if (!built || !built.subPaths.length) return null;
  const b = boundsOfSubPaths(built.subPaths);
  if (!b) return null;

  const pad = built.margin;
  const frame = {
    x: Math.floor(b.minX - pad),
    y: Math.floor(b.minY - pad),
    w: Math.max(2, Math.ceil(b.maxX - b.minX + pad * 2)),
    h: Math.max(2, Math.ceil(b.maxY - b.minY + pad * 2)),
  };

  // 路径坐标平移到元素框里（左上角 = frame 原点）。
  const shift = (p: { x: number; y: number }) => ({ x: p.x - frame.x, y: p.y - frame.y });
  const shifted: SubPath[] = built.subPaths.map((sp) => ({
    closed: sp.closed,
    nodes: sp.nodes.map((n) => ({
      x: n.x - frame.x,
      y: n.y - frame.y,
      in: n.in ? shift(n.in) : null,
      out: n.out ? shift(n.out) : null,
    })),
  }));

  return {
    frame,
    path: serializeSubPaths(shifted),
    fill: built.fill,
    stroke: built.stroke,
  };
}

/**
 * 子路径序列化。
 *
 * 数字精度 / 手柄缺省这些口径全在 `serializePathNodes` 里（两位小数），
 * 这里不重复实现 —— 两处各写一份的话，同一份几何会在两个入口产出不同的
 * `d` 字符串，光栅化缓存当场被击穿。
 */
function serializeSubPaths(subPaths: readonly SubPath[]): string {
  return serializePathNodes(subPaths);
}

/**
 * 手绘笔迹元素的公共外观。
 *
 * 只负责「怎么把几何装进一个 ShapeElement 的字段里」，元素本身的创建
 * （id / frame 偏移 / 选中）由调用方决定 —— 动作层与 agent 都走这里。
 */
export function freehandShapeFields(geo: FreehandGeometry, brush: FreehandBrush): Pick<
  ShapeElement,
  'shape' | 'path' | 'pathUnit' | 'fill' | 'stroke' | 'frame' | 'freehand'
> {
  return {
    shape: 'svg',
    path: geo.path,
    pathUnit: 'px',
    fill: geo.fill,
    stroke: geo.stroke,
    frame: { ...geo.frame, rot: 0 },
    freehand: { brush },
  };
}

/* ------------------------------------------------------------ 橡皮擦 */

interface FlatLine {
  pts: FreehandPoint[];
  closed: boolean;
}

function flattenForHit(d: string): FlatLine[] {
  const out: FlatLine[] = [];
  for (const sp of parsePathNodes(d)) {
    const n = sp.nodes.length;
    if (n < 2) continue;
    const pts: FreehandPoint[] = [];
    const count = sp.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = sp.nodes[i]!;
      const b = sp.nodes[(i + 1) % n]!;
      const c1 = a.out ?? a;
      const c2 = b.in ?? b;
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.min(24, Math.ceil(chord / 4)));
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        pts.push({
          x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
          y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
        });
      }
    }
    if (!sp.closed) pts.push({ x: sp.nodes[n - 1]!.x, y: sp.nodes[n - 1]!.y });
    if (pts.length >= (sp.closed ? 3 : 2)) out.push({ pts, closed: sp.closed });
  }
  return out;
}

function pointInRing(p: FreehandPoint, ring: readonly FreehandPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * 橡皮擦命中判定：指针是否落在**这条手绘笔迹**上。
 *
 * - 有填充的笔（荧光笔 / 像素笔）：落在填充区里，或离轮廓 `tolerance` 以内；
 * - 铅笔：离中心线 `tolerance + 线宽/2` 以内。
 *
 * 只认带 `freehand` 的元素。橡皮擦去删用户排好的图形，是比「擦不掉」更坏的
 * 意外 —— 那类图形有删除键和右键菜单。
 */
export function freehandHit(el: ShapeElement, x: number, y: number, tolerance = 0): boolean {
  if (!el.freehand) return false;
  const geo = shapeGeometry(el.shape, {
    w: el.frame.w,
    h: el.frame.h,
    radius: el.radius,
    sides: el.sides,
    waist: el.waist,
    inner: el.inner,
    angle: el.angle,
    corners: el.corners,
    path: el.path,
    pathUnit: el.pathUnit,
    evenOdd: el.evenOdd,
  });
  if (!geo.d) return false;

  // 文档坐标 → 元素局部坐标（先绕中心反转 frame.rot，再按 pathUnit 缩放）。
  const cx = el.frame.x + el.frame.w / 2;
  const cy = el.frame.y + el.frame.h / 2;
  const rot = -el.frame.rot;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const dx = x - cx;
  const dy = y - cy;
  const kx = geo.scaleFrom100 ? el.frame.w / 100 : 1;
  const ky = geo.scaleFrom100 ? el.frame.h / 100 : 1;
  const local = {
    x: (cx + dx * cos - dy * sin - el.frame.x) / kx,
    y: (cy + dx * sin + dy * cos - el.frame.y) / ky,
  };

  const lines = flattenForHit(geo.d);
  if (!lines.length) return false;

  const strokeSlack = el.stroke ? Math.max(0, el.stroke.width) / 2 : 0;
  const reach = tolerance + strokeSlack;
  const filled = el.fill.kind !== 'none';

  for (const line of lines) {
    // 轮廓在几何自己的坐标系里（0..100 authored 或元素 px），换算到元素局部 px。
    const pts = line.pts.map((q) => ({ x: q.x * kx, y: q.y * ky }));
    if (filled && line.closed && pointInRing(local, pts)) return true;
    for (let i = 1; i < pts.length; i++) {
      if (distToSegment(local, pts[i - 1]!, pts[i]!) <= reach) return true;
    }
    if (line.closed && pts.length > 1) {
      const a = pts[pts.length - 1]!;
      const b = pts[0]!;
      if (distToSegment(local, a, b) <= reach) return true;
    }
  }
  return false;
}
