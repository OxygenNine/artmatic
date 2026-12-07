/**
 * hand-drawn.ts — 「转换为手绘风格」：把图形的边缘改成平滑的随机崎岖。
 *
 * 做法是**扰动轮廓本身**，不是给路径套滤镜：
 *  1. 把路径扁平化成折线（直线 / 贝塞尔 / 弧都按弦长采样）；
 *  2. 按弧长等距重采样；
 *  3. 每个点沿法线位移，位移量 = 低频平滑噪声 × 幅度；
 *  4. 用 Catmull-Rom 重新拟合，得到平滑的波浪边。
 *
 * 三条不能省的约束：
 *
 *  - **不许自交**：每个点的幅度按「到最近的非相邻边的距离」夹（× 0.42）。
 *    没有这一步时，细环（圆环 / 方框 / 字形描边）的内外圈会在同一处互相穿过，
 *    填充规则当场把那一块翻成洞。
 *  - **必须逐子路径处理**：洞是独立子路径，孔的绕向与外环相反。把它们并成
 *    一个多边形再扰动，等于把洞填实（与 `path-ops` 的 evenodd 那一节同源）。
 *  - **噪声按空间采样**，不是按「第几个点」。按序号采样的高频噪点会让同一段
 *    边缘在两次转换间完全换样子，而且相邻子路径各抖各的 —— 视觉上像毛刺，
 *    不像手抖。
 *
 * 结果是烘焙进 `path` 的普通 `shape:'svg'`（`pathUnit:'px'`），之后顶点编辑、
 * 布尔、导出、动画全部照常可用。
 */

import type { ShapeElement } from './document';
import { shapeGeometry } from './shapes';
import { parsePathNodes, serializePathNodes, type PathNode, type SubPath } from './path-nodes';
import { smoothSubPath, type FreehandPoint } from './freehand';

export interface HandDrawnOptions {
  /** 位移幅度（文档 px）。省略 = 按图形短边推一个（1.2..7）。 */
  amplitude?: number;
  /** 噪声波长（文档 px）。省略 = 按图形短边推一个（24..120）。 */
  wavelength?: number;
  /** 随机种子。同一个图形 + 同一个种子 → 逐点相同的结果。 */
  seed?: number;
}

/** 重采样间距的下限/上限：太密是白烧 CPU，太疏会把小图形抖没。 */
const MIN_STEP = 2.5;
const MAX_STEP = 9;
/** 每条子路径的采样点上限（细长路径按弧长等比放宽间距）。 */
const MAX_SAMPLES_PER_SUB = 140;
/** 相邻采样点不参与「最近边」判定 —— 它们本来就是紧挨着自己的。 */
const SKIP_NEIGHBOURS = 2;

interface Polyline {
  pts: FreehandPoint[];
  closed: boolean;
}

function cubicAt(a: PathNode, b: PathNode, t: number): FreehandPoint {
  const c1 = a.out ?? a;
  const c2 = b.in ?? b;
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * a.x + w1 * c1.x + w2 * c2.x + w3 * b.x,
    y: w0 * a.y + w1 * c1.y + w2 * c2.y + w3 * b.y,
  };
}

/** 子路径 → 折线（按弦长采样，最少两段）。 */
function flattenSubPath(sp: SubPath, step: number): Polyline | null {
  const n = sp.nodes.length;
  if (n < 2) return null;
  const segments = sp.closed ? n : n - 1;
  const pts: FreehandPoint[] = [];
  for (let i = 0; i < segments; i++) {
    const a = sp.nodes[i]!;
    const b = sp.nodes[(i + 1) % n]!;
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.min(96, Math.ceil(chord / step)));
    for (let k = 0; k < steps; k++) pts.push(cubicAt(a, b, k / steps));
  }
  if (!sp.closed) pts.push({ x: sp.nodes[n - 1]!.x, y: sp.nodes[n - 1]!.y });
  if (pts.length < (sp.closed ? 3 : 2)) return null;
  return { pts, closed: sp.closed };
}

function polylineLength(pts: readonly FreehandPoint[], closed: boolean): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  if (closed && pts.length > 1) {
    const a = pts[pts.length - 1]!;
    const b = pts[0]!;
    len += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return len;
}

/** 等弧长重采样（闭合时不重复首点）。 */
function resample(pts: readonly FreehandPoint[], closed: boolean, spacing: number): FreehandPoint[] {
  const loop = closed ? [...pts, { ...pts[0]! }] : [...pts];
  if (loop.length < 2) return loop;
  const out: FreehandPoint[] = [{ ...loop[0]! }];
  let carry = 0;
  for (let i = 1; i < loop.length; i++) {
    const a = loop[i - 1]!;
    const b = loop[i]!;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg <= 1e-9) continue;
    let cursor = spacing - carry;
    while (cursor <= seg) {
      const t = cursor / seg;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      cursor += spacing;
    }
    carry = seg - (cursor - spacing);
  }
  if (!closed) {
    const last = loop[loop.length - 1]!;
    const tail = out[out.length - 1]!;
    if (Math.hypot(last.x - tail.x, last.y - tail.y) > spacing * 0.3) out.push({ ...last });
    else out[out.length - 1] = { ...last };
  }
  return out;
}

/* ------------------------------------------------------------ 噪声 */

function hash2(ix: number, iy: number, seed: number): number {
  let h = (seed ^ Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 二维值噪声（双线性 + smoothstep）。
 *
 * 不用 `sin` 家族：大参数下的低位不稳（见根 AGENTS §1.3 的第二只鬼）。
 * 值噪声的插值本身已经是 C1 连续，足够做「平滑手抖」。
 */
export function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  const top = a + (b - a) * sx;
  const bottom = c + (d - c) * sx;
  return (top + (bottom - top) * sy) * 2 - 1;
}

/* ------------------------------------------------------------ 自交防护 */

function segmentDistance(p: FreehandPoint, a: FreehandPoint, b: FreehandPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

interface Segment {
  a: FreehandPoint;
  b: FreehandPoint;
  line: number;
  index: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function segmentsOf(lines: readonly Polyline[]): Segment[] {
  const out: Segment[] = [];
  lines.forEach((line, li) => {
    const pts = line.pts;
    const count = line.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      out.push({
        a,
        b,
        line: li,
        index: i,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
      });
    }
  });
  return out;
}

/**
 * 线段的均匀网格。
 *
 * 逐点扫全部线段是 O(点数 × 段数) —— 一个文本轮廓转出来的图形有几十条子路径、
 * 上万段，那会变成上亿次距离计算（而这一步在点一次按钮时就同步跑完）。
 * 网格只让每个点看自己周围 3×3 个格子。
 */
class SegmentGrid {
  private readonly cell: number;
  private readonly map = new Map<string, Segment[]>();

  constructor(cell: number) {
    this.cell = Math.max(4, cell);
  }

  add(seg: Segment): void {
    const x0 = Math.floor(seg.minX / this.cell);
    const x1 = Math.floor(seg.maxX / this.cell);
    const y0 = Math.floor(seg.minY / this.cell);
    const y1 = Math.floor(seg.maxY / this.cell);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const key = `${gx},${gy}`;
        const list = this.map.get(key);
        if (list) list.push(seg);
        else this.map.set(key, [seg]);
      }
    }
  }

  near(x: number, y: number): Segment[] {
    const out: Segment[] = [];
    const gx = Math.floor(x / this.cell);
    const gy = Math.floor(y / this.cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iy = gy - 1; iy <= gy + 1; iy++) {
        const list = this.map.get(`${ix},${iy}`);
        if (list) out.push(...list);
      }
    }
    return out;
  }
}

/**
 * 某个采样点到「最近的非相邻边」的距离，只找 `cap` 以内。
 *
 * 返回 cap = 附近没有别的边（此时幅度不必再夹）。这个上限同时是网格查询
 * 的半径：既然超过 cap 的距离不会改变位移，就没必要继续找。
 */
function clearanceAt(
  p: FreehandPoint,
  tangent: FreehandPoint,
  lineIndex: number,
  pointIndex: number,
  lineCount: number,
  closed: boolean,
  grid: SegmentGrid,
  cap: number,
): number {
  let best = cap;
  for (const seg of grid.near(p.x, p.y)) {
    if (seg.line === lineIndex) {
      let d = seg.index - pointIndex;
      if (closed) {
        const n = lineCount;
        if (d > n / 2) d -= n;
        if (d < -n / 2) d += n;
      }
      if (Math.abs(d) <= SKIP_NEIGHBOURS) continue;
      /*
       * 同一条子路径上**与自己近乎平行**的段一律跳过。
       *
       * 不跳的话，直边的中段会「看见自己这条边」：同一条线上的点到它的距离
       * 恒为 0 ⇒ 幅度被压到 0.15px，整条边完全不抖（看起来像没生效）。
       * 平行段的位移都沿同一个法线，它们只会一起起伏、不会互相穿过，
       * 所以跳过是安全的；反向平行的近邻（发卡弯、螺旋）照旧计入。
       */
      const sx = seg.b.x - seg.a.x;
      const sy = seg.b.y - seg.a.y;
      const sl = Math.hypot(sx, sy);
      if (sl > 1e-9 && Math.abs((sx * tangent.x + sy * tangent.y) / sl) > 0.92) continue;
    }
    // bbox 早退：距离一定不小于分轴距离。
    const dx = Math.max(seg.minX - p.x, 0, p.x - seg.maxX);
    const dy = Math.max(seg.minY - p.y, 0, p.y - seg.maxY);
    if (dx >= best || dy >= best) continue;
    const d = segmentDistance(p, seg.a, seg.b);
    if (d < best) best = d;
  }
  return best;
}

/* ------------------------------------------------------------ 主流程 */

function flattenPath(d: string, step: number): Polyline[] {
  const out: Polyline[] = [];
  for (const sp of parsePathNodes(d)) {
    const line = flattenSubPath(sp, step);
    if (line) out.push(line);
  }
  return out;
}

/**
 * 图形的未扰动轮廓（元素局部 px）+ 是否需要按 0..100 缩放。
 *
 * 只认 `shapeGeometry`：它是「图形长什么样」的唯一真源。单独拿 `el.path` 拼
 * 的话，参数化图形（rect / star / ring）根本没有 path 可读。
 */
export function localOutline(el: ShapeElement): { d: string; scale: { x: number; y: number }; evenOdd: boolean } {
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
  return {
    d: geo.d,
    scale: geo.scaleFrom100 ? { x: el.frame.w / 100, y: el.frame.h / 100 } : { x: 1, y: 1 },
    evenOdd: Boolean(geo.evenOdd ?? el.evenOdd),
  };
}

/**
 * 就地把元素改成手绘风格。
 *
 * 返回 false = 没有可扰动的几何（空白路径 / 已经退化成一个点）。
 */
export function handDrawnShape(el: ShapeElement, opts: HandDrawnOptions = {}): boolean {
  const outline = localOutline(el);
  if (!outline.d.trim()) return false;

  const shortSide = Math.max(1, Math.min(el.frame.w, el.frame.h));
  const amp = Math.max(0.6, Math.min(24, opts.amplitude ?? Math.max(1.4, Math.min(8, shortSide * 0.026))));
  const wavelength = Math.max(12, opts.wavelength ?? Math.max(24, Math.min(120, shortSide * 0.5)));
  const seed = (opts.seed ?? 1) >>> 0;

  const step = Math.max(MIN_STEP, Math.min(MAX_STEP, shortSide / 26));
  const lines0 = flattenPath(outline.d, step).map((line) => ({
    closed: line.closed,
    pts: line.pts.map((p) => ({ x: p.x * outline.scale.x, y: p.y * outline.scale.y })),
  }));
  if (!lines0.length) return false;

  // 按弧长重采样：间距同时受「总点数上限」与图形尺寸约束。
  const lines: Polyline[] = lines0
    .map((line) => {
      const len = polylineLength(line.pts, line.closed);
      const count = Math.max(line.closed ? 8 : 2, Math.min(MAX_SAMPLES_PER_SUB, Math.round(len / 12)));
      const spacing = Math.max(1, len / count);
      return { closed: line.closed, pts: resample(line.pts, line.closed, spacing) };
    })
    .filter((line) => line.pts.length >= (line.closed ? 3 : 2));
  if (!lines.length) return false;

  const segments = segmentsOf(lines);
  // clearance 只需在「可能限制幅度」的范围内找；这也正是网格的查询半径。
  const cap = Math.min(400, amp / 0.42);
  const grid = new SegmentGrid(cap);
  for (const seg of segments) grid.add(seg);

  // 位移：法线方向 × 平滑噪声 × 被 clearance 夹过的幅度。
  const freq = 1 / wavelength;
  const moved: Polyline[] = lines.map((line, li) => {
    const n = line.pts.length;
    const pts = line.pts.map((p, i) => {
      const prev = line.pts[line.closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!;
      const next = line.pts[line.closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      const len = Math.hypot(tx, ty);
      if (len < 1e-9) return { x: p.x, y: p.y };
      tx /= len;
      ty /= len;
      const clearance = clearanceAt(p, { x: tx, y: ty }, li, i, n, line.closed, grid, cap);
      const limit = Math.max(0.15, clearance * 0.42);
      // 开放路径的两端淡出：端点乱抖看起来像没画完。
      const endFade = line.closed ? 1 : Math.min(1, Math.min(i, n - 1 - i) / 2 + 0.25);
      const amount = Math.min(amp, limit) * endFade * valueNoise2D(p.x * freq, p.y * freq, seed);
      return { x: p.x - ty * amount, y: p.y + tx * amount };
    });
    return { closed: line.closed, pts };
  });

  const bounds = (() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const line of moved) {
      for (const p of line.pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  })();
  if (!bounds) return false;

  // 外扩：幅度 + 描边半宽。**四边等量**，这样旋转中心不变（旋转是绕框中心的）。
  // 取「幅度」与「实际越出量」的较大者：Catmull-Rom 的过冲能超出幅度一点，
  // 按幅度硬算会有一两个像素被 viewBox 裁掉。
  const overshoot = Math.max(
    -bounds.minX,
    -bounds.minY,
    bounds.maxX - el.frame.w,
    bounds.maxY - el.frame.h,
    0,
  );
  const strokeHalf = el.stroke ? Math.max(0, el.stroke.width) / 2 : 0;
  const pad = Math.ceil(Math.max(amp, overshoot) + strokeHalf + 1);
  const shift = (p: FreehandPoint): FreehandPoint => ({ x: p.x + pad, y: p.y + pad });
  const subPaths: SubPath[] = moved.map((line) => {
    const sp = smoothSubPath(line.pts.map(shift), line.closed);
    return sp;
  });

  el.shape = 'svg';
  el.path = serializePathNodes(subPaths);
  el.pathUnit = 'px';
  el.frame = {
    x: el.frame.x - pad,
    y: el.frame.y - pad,
    w: Math.max(2, el.frame.w + pad * 2),
    h: Math.max(2, el.frame.h + pad * 2),
    rot: el.frame.rot,
  };
  // 几何身份全部重置：形状参数 / 生成器绑定只对原几何有意义。
  el.radius = undefined;
  el.sides = undefined;
  el.waist = undefined;
  el.inner = undefined;
  el.angle = undefined;
  el.gen = undefined;
  // 洞的填充规则必须跟着来源走：圆环 / 方框是 evenodd 挖出来的。
  el.evenOdd = outline.evenOdd ? true : undefined;
  return true;
}
