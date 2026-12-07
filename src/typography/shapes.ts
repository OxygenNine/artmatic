/**
 * shapes.ts — 内联 SVG 图形库（纯数据 + 纯函数）。
 *
 * **路径直接生成在元素的像素盒里**（viewBox = `0 0 w h`），不是先画在
 * 100×100 再拉伸。理由：
 *
 *  - 描边宽度可以直接用文档 px。用 `viewBox="0 0 100 100"` + `preserveAspectRatio="none"`
 *    拉伸时，非等比缩放会让边框**一边粗一边细**（水平边按 sy 缩放、垂直边按 sx），
 *    看起来就像「被 transform: scale 拉歪了」。
 *  - `non-scaling-stroke` 不能解决这个问题：它把线宽钉死在**设备像素**上，
 *    于是 0.25x 预览与 1.00x 导出渲染出来的相对粗细不同，直接破坏「预览 = 导出」。
 *
 * 代价是改一个尺寸就要重算路径字符串 —— 反正 `syncElement` 本来每帧就在写
 * 内联样式，多写一个 `d` 属性不构成负担。
 *
 * **圆角是顶点级操作**（`roundPolygonPath`），不是矩形专属：所有多边形类图形
 * （三角形 / 星形 / 正多边形 / 梯形 / 平行四边形 / 箭头）共用同一套倒角，
 * 于是「矩形能改圆角、别的不能」这种不一致从根上消失。
 */

import type { ShapeElement, ShapeKind } from './document';
import type { MessageKey } from '../i18n/locales';

export interface ShapeGeometry {
  /** 与元素盒一致，所以缩放是 1:1。 */
  viewBox: string;
  /** path 的 d。line 这类需要描边的图形也走 path，只是 fill 通常为 none。 */
  d: string;
  /**
   * 需要额外包一层 `<g transform="scale(sx,sy)">` 的图形（目前只有自定义 svg：
   * 它的路径数据按 0..100 authored，与像素盒不同坐标系）。
   */
  scaleFrom100?: boolean;
  /** 带洞的图形（圆环 / 方框）要 `fill-rule="evenodd"`。 */
  evenOdd?: boolean;
}

function n(v: number): string {
  // 两位小数：路径字符串要稳定，否则同一图形会因为浮点尾数不同而产出不同的
  // DOM 字符串，破坏光栅化缓存的稳定性。
  return String(Math.round(v * 100) / 100);
}

interface Pt {
  x: number;
  y: number;
}

/**
 * 通用圆角：把多边形每个顶点换成一段圆弧。
 *
 * 数学：内角 θ 处，切点到顶点的距离是 `r / tan(θ/2)`。
 * 当它超过相邻边的一半时（半径给得太大），把切点钳到边中点，同时把实际半径
 * 按 `t · tan(θ/2)` 缩回去 —— 直接用原半径会画出一段**不经过切点**的弧，
 * 图形边缘会「鼓出来」一截。
 *
 * 扫掠方向由两条边的叉积决定，所以顺时针与逆时针的顶点序都画得对。
 */
export function roundPolygonPath(pts: Pt[], radius: number): string {
  const count = pts.length;
  if (count < 3) return '';
  if (!(radius > 0)) return `M${pts.map((p) => `${n(p.x)},${n(p.y)}`).join(' L')} Z`;

  let d = '';
  for (let i = 0; i < count; i++) {
    const prev = pts[(i - 1 + count) % count]!;
    const cur = pts[i]!;
    const next = pts[(i + 1) % count]!;
    const v1 = { x: prev.x - cur.x, y: prev.y - cur.y };
    const v2 = { x: next.x - cur.x, y: next.y - cur.y };
    const l1 = Math.hypot(v1.x, v1.y);
    const l2 = Math.hypot(v2.x, v2.y);
    if (l1 < 1e-6 || l2 < 1e-6) {
      d += `${d ? ' L' : 'M'}${n(cur.x)},${n(cur.y)}`;
      continue;
    }
    const u1 = { x: v1.x / l1, y: v1.y / l1 };
    const u2 = { x: v2.x / l2, y: v2.y / l2 };
    const cos = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
    const theta = Math.acos(cos);
    // 近共线（内角 ≈180°）没有角可倒 —— 留着也只会变成一段不动的弧。
    if (theta < 1e-3 || Math.PI - theta < 1e-3) {
      d += `${d ? ' L' : 'M'}${n(cur.x)},${n(cur.y)}`;
      continue;
    }
    const tanHalf = Math.tan(theta / 2);
    const tMax = Math.min(l1, l2) / 2;
    const wanted = radius / tanHalf;
    const rEff = wanted > tMax ? tMax * tanHalf : radius;
    const t = Math.min(wanted, tMax);

    const a = { x: cur.x + u1.x * t, y: cur.y + u1.y * t };
    const b = { x: cur.x + u2.x * t, y: cur.y + u2.y * t };
    // 叉积 < 0 ⇒ 需要顺时针（SVG 里 sweep=1）才能贴着顶点外接的那一侧转过去。
    // 用矩形右上角验算过：a=(w-r,0) → b=(w,r)，圆心在 (w-r,r)，角度从 -90° 增到 0°。
    const cross = u1.x * u2.y - u1.y * u2.x;
    const sweep = cross < 0 ? 1 : 0;
    d += `${d ? ' L' : 'M'}${n(a.x)},${n(a.y)} A${n(rEff)},${n(rEff)} 0 0 ${sweep} ${n(b.x)},${n(b.y)}`;
  }
  return `${d} Z`;
}

/** 外接矩形的顶点环（rect 与 frame 共用一份定义）。 */
function rectRing(w: number, h: number): Pt[] {
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
}

const clampNum = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * 四角各自独立的圆角矩形（`corner-rect`）。
 *
 * 与 `roundPolygonPath` 的通用倒角不同：那套是「四个顶点共用一个半径」，
 * 这里要**每个角各调各的**，所以直接按 4 段直边 + 4 段圆弧写。
 *
 * 半径先按短边一半与相邻两边之和归一：两个相邻半径加起来超过边长时
 * 同时按比例缩（只缩其中一个会让另一角的弧心跑到图形外面）。
 */
function cornerRectPath(w: number, h: number, raw: readonly number[]): string {
  const maxR = Math.min(w, h) / 2;
  const r = [0, 1, 2, 3].map((i) => clampNum(Number(raw[i] ?? 0), 0, maxR));
  let k = 1;
  const fit = (a: number, b: number, span: number): void => {
    const sum = a + b;
    if (sum > 1e-6) k = Math.min(k, span / sum);
  };
  fit(r[0]!, r[1]!, w); // 上边
  fit(r[3]!, r[2]!, w); // 下边
  fit(r[0]!, r[3]!, h); // 左边
  fit(r[1]!, r[2]!, h); // 右边
  const [tl, tr, br, bl] = r.map((v) => v * k) as [number, number, number, number];
  // 全 0 = 普通矩形（走同一条折线实现，路径字符串与 `rect` 逐字相同）。
  if (!(tl > 1e-3) && !(tr > 1e-3) && !(br > 1e-3) && !(bl > 1e-3)) {
    return roundPolygonPath(rectRing(w, h), 0);
  }

  let d = `M${n(tl)},0 L${n(w - tr)},0`;
  if (tr > 0) d += ` A${n(tr)},${n(tr)} 0 0 1 ${n(w)},${n(tr)}`;
  d += ` L${n(w)},${n(h - br)}`;
  if (br > 0) d += ` A${n(br)},${n(br)} 0 0 1 ${n(w - br)},${n(h)}`;
  d += ` L${n(bl)},${n(h)}`;
  if (bl > 0) d += ` A${n(bl)},${n(bl)} 0 0 1 ${n(0)},${n(h - bl)}`;
  d += ` L0,${n(tl)}`;
  if (tl > 0) d += ` A${n(tl)},${n(tl)} 0 0 1 ${n(tl)},0`;
  return `${d} Z`;
}

/**
 * 缺角矩形：四角各挖掉一个以角点为圆心的四分之一圆。
 *
 * 边界是**凹进去**的四段圆弧（弧心在角点上、朝图内鼓），所以扫掠方向
 * 与普通圆角相反 —— 全部是 `sweep=0`。
 */
function notchedRectPath(w: number, h: number, radius: number): string {
  const r = clampNum(radius, 0, Math.min(w, h) / 2 - 0.01);
  if (!(r > 0.01)) return roundPolygonPath(rectRing(w, h), 0);
  return (
    `M${n(r)},0 L${n(w - r)},0 A${n(r)},${n(r)} 0 0 0 ${n(w)},${n(r)} ` +
    `L${n(w)},${n(h - r)} A${n(r)},${n(r)} 0 0 0 ${n(w - r)},${n(h)} ` +
    `L${n(r)},${n(h)} A${n(r)},${n(r)} 0 0 0 ${n(0)},${n(h - r)} ` +
    `L0,${n(r)} A${n(r)},${n(r)} 0 0 0 ${n(r)},0 Z`
  );
}

/** 圆弧：从左端点顺时针（经上方）扫 `angle` 度的**开放**弧线。 */
function arcPath(w: number, h: number, angleDeg: number): string {
  const a = clampNum(angleDeg, 1, 359);
  const rx = w / 2;
  const ry = h / 2;
  const cx = w / 2;
  const cy = h / 2;
  const end = Math.PI + (a * Math.PI) / 180;
  const sx = cx + rx * Math.cos(Math.PI);
  const sy = cy + ry * Math.sin(Math.PI);
  const ex = cx + rx * Math.cos(end);
  const ey = cy + ry * Math.sin(end);
  const large = a > 180 ? 1 : 0;
  return `M${n(sx)},${n(sy)} A${n(rx)},${n(ry)} 0 ${large} 1 ${n(ex)},${n(ey)}`;
}

/**
 * 弦形：椭圆被一条水平弦切下的一块（上部）。
 *
 * `angle` 是**含在内的弧角**：90° 是一条浅月牙帽，180° 是半个椭圆，
 * 359° 接近整圆。整条路径 = 顶部的弧 + 弦（直线）。
 */
function chordPath(w: number, h: number, angleDeg: number): string {
  const a = clampNum(angleDeg, 1, 359);
  const rx = w / 2;
  const ry = h / 2;
  const cx = w / 2;
  const cy = h / 2;
  const half = (a * Math.PI) / 360;
  const t0 = -Math.PI / 2 - half;
  const t1 = -Math.PI / 2 + half;
  const sx = cx + rx * Math.cos(t0);
  const sy = cy + ry * Math.sin(t0);
  const ex = cx + rx * Math.cos(t1);
  const ey = cy + ry * Math.sin(t1);
  const large = a > 180 ? 1 : 0;
  return `M${n(sx)},${n(sy)} A${n(rx)},${n(ry)} 0 ${large} 1 ${n(ex)},${n(ey)} Z`;
}

/**
 * 新月形：两条都过上下两个端点的**左半椭圆弧**，外弧宽、内弧窄。
 *
 * `inner` 是月牙在中线处的**体宽**（文档 px）—— 内弧的横向半径就是 `rx − t`。
 *
 * 为什么不用「两个圆的差」：圆的一段弧要同时过两个端点时，半径至少是
 * 半高；宽而扁的盒子上最小体宽被卡在 `rx − ry`，想描一条细月牙做不到
 * （拖参数前一半没有反应）。改成缩窄的椭圆弧之后，体宽就是参数本身、
 * 任何长宽比都对得上，两端自然收成尖。
 */
function crescentPath(w: number, h: number, thickness: number): string {
  const rx = w / 2;
  const ry = h / 2;
  const t = clampNum(thickness, 0.5, rx * 0.98);
  const irx = Math.max(0.01, rx - t);
  return (
    `M${n(rx)},0 A${n(rx)},${n(ry)} 0 0 0 ${n(rx)},${n(h)} ` +
    `A${n(irx)},${n(ry)} 0 0 1 ${n(rx)},0 Z`
  );
}

function ellipse(w: number, h: number): string {
  const rx = w / 2;
  const ry = h / 2;
  return `M0,${n(ry)} A${n(rx)},${n(ry)} 0 1 0 ${n(w)},${n(ry)} A${n(rx)},${n(ry)} 0 1 0 0,${n(ry)} Z`;
}

/**
 * 圆环：外圈 + 内圈。
 *
 * 内圈按**各轴比例**缩（不是各减一个 thickness）：直接减会在非正方形盒子里
 * 得到一个偏心的环。
 */
function ring(w: number, h: number, thickness: number): string {
  const rx = w / 2;
  const ry = h / 2;
  const k = Math.max(0.02, 1 - thickness / Math.min(rx, ry));
  const irx = rx * k;
  const iry = ry * k;
  const inner =
    `M${n(rx - irx)},${n(ry)} A${n(irx)},${n(iry)} 0 1 0 ${n(rx + irx)},${n(ry)} ` +
    `A${n(irx)},${n(iry)} 0 1 0 ${n(rx - irx)},${n(ry)} Z`;
  return `${ellipse(w, h)} ${inner}`;
}

/** 方框：矩形挖空。外框圆角时内框的圆角跟着缩，壁厚才均匀。 */
function frame(w: number, h: number, thickness: number, radius: number): string {
  const t = Math.max(1, Math.min(thickness, Math.min(w, h) / 2 - 1));
  const iw = w - t * 2;
  const ih = h - t * 2;
  const ir = Math.max(0, Math.min(radius - t, Math.min(iw, ih) / 2));
  const inner =
    `M${n(t + ir)},${n(t)} H${n(t + iw - ir)} A${n(ir)},${n(ir)} 0 0 1 ${n(t + iw)},${n(t + ir)} ` +
    `V${n(t + ih - ir)} A${n(ir)},${n(ir)} 0 0 1 ${n(t + iw - ir)},${n(t + ih)} ` +
    `H${n(t + ir)} A${n(ir)},${n(ir)} 0 0 1 ${n(t)},${n(t + ih - ir)} ` +
    `V${n(t + ir)} A${n(ir)},${n(ir)} 0 0 1 ${n(t + ir)},${n(t)} Z`;
  return `${roundPolygonPath(rectRing(w, h), radius)} ${inner}`;
}

/** 扇形：从 12 点方向顺时针扫 `angleDeg`。 */
function pie(w: number, h: number, angleDeg: number): string {
  const a = Math.max(1, Math.min(360, angleDeg));
  if (a >= 359.9) return ellipse(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const rad = (a * Math.PI) / 180;
  const x1 = cx;
  const y1 = 0;
  const x2 = cx + cx * Math.cos(-Math.PI / 2 + rad);
  const y2 = cy + cy * Math.sin(-Math.PI / 2 + rad);
  const large = a > 180 ? 1 : 0;
  return `M${n(cx)},${n(cy)} L${n(x1)},${n(y1)} A${n(cx)},${n(cy)} 0 ${large} 1 ${n(x2)},${n(y2)} Z`;
}

/** 正多边形顶点。从正上方起画。 */
function polygonPoints(w: number, h: number, sides: number): Pt[] {
  const count = Math.max(3, Math.round(sides));
  const cx = w / 2;
  const cy = h / 2;
  const out: Pt[] = [];
  for (let i = 0; i < count; i++) {
    const a = (Math.PI * 2 * i) / count - Math.PI / 2;
    out.push({ x: cx + Math.cos(a) * cx, y: cy + Math.sin(a) * cy });
  }
  return out;
}

/** 星形顶点：外/内半径交替。`waist` 是**谷半径比例**（0..1）。 */
function starPoints(w: number, h: number, sides: number, waist: number): Pt[] {
  const count = Math.max(3, Math.round(sides));
  const k = Math.max(0.05, Math.min(0.98, waist));
  const cx = w / 2;
  const cy = h / 2;
  const out: Pt[] = [];
  for (let i = 0; i < count * 2; i++) {
    const r = i % 2 === 0 ? 1 : k;
    const a = (Math.PI * i) / count - Math.PI / 2;
    out.push({ x: cx + Math.cos(a) * cx * r, y: cy + Math.sin(a) * cy * r });
  }
  return out;
}

export interface ShapeBox {
  w: number;
  h: number;
  /** 像素。对多边形类图形是**顶点圆角**半径。 */
  radius?: number;
  sides?: number;
  /** shape === 'svg' 时的自定义路径（默认按 0..100 坐标系 authored）。 */
  path?: string;
  /** 自定义路径的坐标系，见 `ShapeElement.pathUnit`。缺省 = 0..100 authored。 */
  pathUnit?: 'percent' | 'px';
  /**
   * `shape === 'svg'` 时的填充规则。带洞的路径（环 / 刻度盘 / 嵌套框）必须为
   * true，否则内圈被 nonzero 填实 —— 生成器素材里近一半靠它。
   */
  evenOdd?: boolean;
  /** 圆环 / 方框的壁厚（文档 px）。缺省按短边取一个比例。 */
  inner?: number;
  /** 星形的谷半径比例（0..1，缺省 0.4）。 */
  waist?: number;
  /** 扇形 / 圆弧 / 弦形的角度（度）。 */
  angle?: number;
  /**
   * `corner-rect` 的四角半径（px，顺序 = 左上 / 右上 / 右下 / 左下）。
   * 其它图形忽略它。
   */
  corners?: readonly number[];
}

/**
 * 图形的**未倒角顶点环**（局部像素坐标）。
 *
 * 这是「多边形类图形长什么样」的唯一定义 —— 圆角（`roundPolygonPath`）与
 * 控制点（`shape-handles.ts`）都从这里取点。分开写的话，改了梯形上底比例
 * 之后控制点会留在旧位置，「拖圆角手柄却动了别的地方」。
 *
 * 不返回顶点环的图形（椭圆 / 圆环 / 直线 / 扇形）返回空数组：它们要么没有
 * 直线边，要么形状不由顶点环描述。
 */
export function shapeVertexRing(shape: ShapeKind, box: ShapeBox): Pt[] {
  const w = Math.max(1, Math.round(box.w));
  const h = Math.max(1, Math.round(box.h));
  switch (shape) {
    case 'rect':
    case 'frame':
    case 'notched-rect':
    case 'corner-rect':
      // 方框的圆角是**外框**的圆角，所以顶点环就是外接矩形。
      return rectRing(w, h);
    case 'triangle':
      return [
        { x: w / 2, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'trapezoid':
      // 上底 50%、下底 100%。
      return [
        { x: w * 0.25, y: 0 },
        { x: w * 0.75, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'parallelogram':
      return [
        { x: w * 0.25, y: 0 },
        { x: w, y: 0 },
        { x: w * 0.75, y: h },
        { x: 0, y: h },
      ];
    case 'arrow':
      return [
        { x: 0, y: h * 0.3 },
        { x: w * 0.6, y: h * 0.3 },
        { x: w * 0.6, y: 0 },
        { x: w, y: h * 0.5 },
        { x: w * 0.6, y: h },
        { x: w * 0.6, y: h * 0.7 },
        { x: 0, y: h * 0.7 },
      ];
    case 'star':
      return starPoints(w, h, box.sides ?? 5, box.waist ?? 0.4);
    case 'polygon':
      return polygonPoints(w, h, box.sides ?? 6);
    default:
      return [];
  }
}

/**
 * 路径坐标 → 元素局部像素的比例（`pathUnit` 的**唯一换算处**）。
 *
 * 顶点编辑、手势写回、布尔运算都要用它：`'percent'` 是 0..100 authored，
 * 各轴分别按 frame 缩放（见 `shapeGeometry('svg')`）；`'px'` 原样就是像素。
 */
export function pathUnitScale(el: Pick<ShapeElement, 'pathUnit' | 'frame'>): { x: number; y: number } {
  if (el.pathUnit === 'px') return { x: 1, y: 1 };
  return { x: el.frame.w / 100, y: el.frame.h / 100 };
}

export function shapeGeometry(shape: ShapeKind, box: ShapeBox): ShapeGeometry {
  const w = Math.max(1, Math.round(box.w));
  const h = Math.max(1, Math.round(box.h));
  const viewBox = `0 0 ${w} ${h}`;
  const short = Math.min(w, h);
  const r = box.radius ?? 0;

  /** 顶点环类图形统一走这一条：**圆角只有一份实现**。 */
  const poly = (): ShapeGeometry => ({
    viewBox,
    d: roundPolygonPath(shapeVertexRing(shape, box), r),
  });

  switch (shape) {
    case 'rect':
      return poly();
    case 'ellipse':
      return { viewBox, d: ellipse(w, h) };
    case 'line':
      return { viewBox, d: `M0,${n(h / 2)} L${n(w)},${n(h / 2)}` };
    case 'triangle':
    case 'star':
    case 'polygon':
    case 'trapezoid':
    case 'parallelogram':
    case 'arrow':
      return poly();
    case 'ring':
      return { viewBox, d: ring(w, h, box.inner ?? short * 0.18), evenOdd: true };
    case 'frame':
      return { viewBox, d: frame(w, h, box.inner ?? short * 0.1, r), evenOdd: true };
    case 'pie':
      return { viewBox, d: pie(w, h, box.angle ?? 270) };
    case 'notched-rect':
      return { viewBox, d: notchedRectPath(w, h, box.radius ?? short * 0.2) };
    case 'corner-rect':
      return {
        viewBox,
        d: cornerRectPath(
          w,
          h,
          box.corners ?? [r, r, r, r],
        ),
      };
    case 'arc':
      return { viewBox, d: arcPath(w, h, box.angle ?? 180) };
    case 'chord':
      return { viewBox, d: chordPath(w, h, box.angle ?? 180) };
    case 'crescent':
      return { viewBox, d: crescentPath(w, h, box.inner ?? (w / 2) * 0.35) };
    case 'svg':
      // 自定义路径默认按 0..100 authored，交给调用方包一层 scale 组。
      // `pathUnit === 'px'` 的（文本转路径）就写在元素像素盒里，不缩放。
      // `evenOdd` 必须透出去：带洞路径走 nonzero 会被填成实心（形状参数「没生效」）。
      return {
        viewBox,
        d: box.path?.trim() || `M0,0 H${w} V${h} H0 Z`,
        scaleFrom100: box.pathUnit !== 'px',
        evenOdd: box.evenOdd,
      };
    default:
      return { viewBox, d: `M0,0 H${w} V${h} H0 Z` };
  }
}

/**
 * Ribbon「插入 → 形状」面板的内容。顺序即展示顺序。
 *
 * `labelKey` 而不是 `label`：这是一张模块级常量表，直接存字符串等于把语言
 * 冻结在导入那一刻（见 effects/types.ts 的注释）。
 */
export interface ShapePreset {
  key: string;
  labelKey: MessageKey;
  id: ShapeKind;
  sides?: number;
  radius?: number;
  waist?: number;
  angle?: number;
  inner?: number;
  corners?: [number, number, number, number];
}

export const SHAPE_PRESETS: ShapePreset[] = [
  { key: 'rect', labelKey: 'shape.rect', id: 'rect' },
  { key: 'round-rect', labelKey: 'shape.roundRect', id: 'rect', radius: 24 },
  {
    key: 'corner-rect',
    labelKey: 'shape.cornerRect',
    id: 'corner-rect',
    corners: [24, 0, 24, 0],
  },
  { key: 'notched-rect', labelKey: 'shape.notchedRect', id: 'notched-rect', radius: 24 },
  { key: 'ellipse', labelKey: 'shape.ellipse', id: 'ellipse' },
  { key: 'triangle', labelKey: 'shape.triangle', id: 'triangle' },
  { key: 'pentagon', labelKey: 'shape.pentagon', id: 'polygon', sides: 5 },
  { key: 'hexagon', labelKey: 'shape.hexagon', id: 'polygon', sides: 6 },
  { key: 'octagon', labelKey: 'shape.octagon', id: 'polygon', sides: 8 },
  { key: 'star5', labelKey: 'shape.star', id: 'star', sides: 5 },
  { key: 'star6', labelKey: 'shape.star6', id: 'star', sides: 6, waist: 0.55 },
  { key: 'trapezoid', labelKey: 'shape.trapezoid', id: 'trapezoid' },
  { key: 'parallelogram', labelKey: 'shape.parallelogram', id: 'parallelogram' },
  { key: 'diamond', labelKey: 'shape.diamond', id: 'polygon', sides: 4 },
  { key: 'pie', labelKey: 'shape.pie', id: 'pie' },
  { key: 'arc', labelKey: 'shape.arc', id: 'arc', angle: 180 },
  { key: 'chord', labelKey: 'shape.chord', id: 'chord', angle: 180 },
  { key: 'crescent', labelKey: 'shape.crescent', id: 'crescent', inner: 18 },
  { key: 'ring', labelKey: 'shape.ring', id: 'ring' },
  { key: 'frame', labelKey: 'shape.frame', id: 'frame', radius: 8 },
  { key: 'arrow', labelKey: 'shape.arrow', id: 'arrow' },
  { key: 'line', labelKey: 'shape.line', id: 'line' },
];

/**
 * 判断某个图形默认只该描边（填充为 none）。
 *
 * 圆弧是**开放**路径：填色会把弦边一起涂上，看起来像个半圆饼而不是一条弧线。
 */
export function shapeDefaultsToStrokeOnly(shape: ShapeKind): boolean {
  return shape === 'line' || shape === 'arc';
}

/**
 * 某个图形有哪些可调参数。Ribbon 的「图形格式」按它决定显示哪些控件 ——
 * 写死成 if 链的话，「加一个图形」就得回到 Ribbon 里再补一条分支。
 */
export interface ShapeParamSupport {
  /** 顶点圆角。 */
  radius: boolean;
  /** 边数（正多边形 / 星形）。 */
  sides: boolean;
  /** 星形的谷半径比例。 */
  waist: boolean;
  /** 壁厚 / 月牙体宽（圆环 / 方框 / 新月）。 */
  inner: boolean;
  /** 角度（扇形张角 / 圆弧弧长 / 弦形的弧角）。 */
  angle: boolean;
  /** 四角独立半径（corner-rect）。 */
  corners: boolean;
}

export function shapeParamSupport(shape: ShapeKind): ShapeParamSupport {
  const poly = shape === 'polygon' || shape === 'star';
  return {
    radius:
      shape === 'rect' ||
      shape === 'frame' ||
      shape === 'triangle' ||
      shape === 'star' ||
      shape === 'polygon' ||
      shape === 'trapezoid' ||
      shape === 'parallelogram' ||
      shape === 'arrow' ||
      shape === 'notched-rect',
    sides: poly,
    waist: shape === 'star',
    inner: shape === 'ring' || shape === 'frame' || shape === 'crescent',
    angle: shape === 'pie' || shape === 'arc' || shape === 'chord',
    corners: shape === 'corner-rect',
  };
}
