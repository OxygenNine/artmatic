/**
 * geometry.ts — 参数 → `BufferGeometry`。**唯一**的几何构建处。
 *
 * 两条纪律：
 *
 * 1. **朝向统一**：Y 轴向上的东西（柱 / 锥 / 管 / 胶囊 / 缆）一律 Y 向上；
 *    扁平截面的东西（齿轮 / 挤出文字 / 轮廓）一律沿 +Z 拉伸、正面朝 +Z。
 *    混着来的表现是「加了三个元素，两个躺着」，而它不报错。
 * 2. **必须能 dispose**：这里返回的每个几何体最终都会被 `build.ts` 的缓存持有，
 *    被淘汰时调用 `dispose()`。共享同一份几何给两个节点是常态（同参数的复制品），
 *    所以调用方**不许**在节点上再 dispose。
 *
 * 程序化形状（岩石 / 地形 / 晶簇）的随机全部来自 `seed`（节点 id 混出的），
 * 所以同一个文档渲两次是同一个形状 —— 硬约束 1.3 在几何这一层同样成立。
 */

import * as THREE from 'three';
import { mulberry32 } from '../core/prng';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import type { ShapeType } from './primitives';
import { GEN_MAX_INSTANCES, GEN_MAX_TRIS, isGenType, mergeGenParams } from './generators';
import { bevelGeometry, wireframeGeometry } from './half-edge';
import { num } from './math';

export interface BuiltGeometry {
  geo: THREE.BufferGeometry;
  /** 双面材质（莫比乌斯带 / 克莱因瓶这类单侧曲面）。 */
  doubleSided: boolean;
  /** 生成器因为面数上限被**减少份数**（形状本身没变）。 */
  genClipped?: boolean;
}

/** 一个生成器的规格：类型 + 参数（参数已由目录补齐 / 夹紧，或在这里补齐）。 */
export interface GenSpec {
  type: string;
  params: Record<string, number | string>;
}

/* ------------------------------------------------------------ 噪声（确定性） */

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647) + Math.imul(seed | 0, 69069);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

/** 三维值噪声，`[-1,1]`。不是 simplex（不需要）；要的是「同一 seed 同一形状」。 */
function valueNoise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = smooth(x - xi), yf = smooth(y - yi), zf = smooth(z - zi);
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number): number => hash3(xi + dx, yi + dy, zi + dz, seed);
  const x00 = lerp(c(0, 0, 0), c(1, 0, 0), xf);
  const x10 = lerp(c(0, 1, 0), c(1, 1, 0), xf);
  const x01 = lerp(c(0, 0, 1), c(1, 0, 1), xf);
  const x11 = lerp(c(0, 1, 1), c(1, 1, 1), xf);
  return lerp(lerp(x00, x10, yf), lerp(x01, x11, yf), zf) * 2 - 1;
}

function fbm3(x: number, y: number, z: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise3(x * f, y * f, z * f, seed + i * 131) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

/* -------------------------------------------------------------- 小工具 */

/** 面法线化：低模球 / 齿轮 / 钻石要的是分面外观，不是「看起来像塑料」。 */
function flat(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = geo.index ? geo.toNonIndexed() : geo;
  if (out !== geo) geo.dispose();
  out.computeVertexNormals();
  return out;
}

/** 非索引几何的合并（晶簇 / 星形多面体）。只搬 position + normal。 */
function mergeNonIndexed(list: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  let total = 0;
  const parts = list.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of parts) total += g.getAttribute('position').count;
  const pos = new Float32Array(total * 3);
  const nrm = new Float32Array(total * 3);
  let o = 0;
  for (const g of parts) {
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    const n = g.getAttribute('normal') as THREE.BufferAttribute | undefined;
    pos.set(p.array as Float32Array, o * 3);
    if (n) nrm.set(n.array as Float32Array, o * 3);
    o += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  out.computeVertexNormals();
  for (const g of parts) g.dispose();
  return out;
}

function centered(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  if (bb) {
    const cx = (bb.min.x + bb.max.x) / 2;
    const cy = (bb.min.y + bb.max.y) / 2;
    const cz = (bb.min.z + bb.max.z) / 2;
    geo.translate(-cx, -cy, -cz);
  }
  return geo;
}

/* ---------------------------------------------------------- 轮廓（SVG path） */

/**
 * SVG path → `Shape[]`（含洞）+ 归一化参数（**不重采样**）。
 *
 * 归一化是**必须**的：路径单位可能是 24（图标）、100（viewBox）或 2048（字体），
 * 不归一化的话「同样的 `size=1`」在两个图标之间差 80 倍。
 *
 * ## 为什么返回参数而不是就地改点
 *
 * 早期版本把每条曲线按 24 段重采样成折线再缩放 —— 一个 8 字标题就这样变成
 * 7000 多个三角面（每条二次曲线 24 段 × 上下两个盖）。曲线交给
 * `ExtrudeGeometry` 的 `curveSegments` 处理，缩放交给 `geo.scale`：
 * 面数由**一处**参数控制，而且曲线还是曲线。
 */
/** 鞋带公式的面积（只用来挑「最小的那个容器」）。 */
function polygonArea(pts: readonly THREE.Vector2[]): number {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % n]!;
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** 射线法点在多边形内（用于「这个轮廓被谁包住」）。 */
function pointInPolygon(pt: THREE.Vector2, poly: readonly THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * SVG path → `Shape[]`（含洞）+ 归一化参数。
 *
 * ## 为什么不直接 `path.toShapes()`
 *
 * 那条路靠**绕向**判「实心 / 洞」，而字形轮廓的绕向来自字体（TrueType 与 CFF
 * 方向还不一样），实测 HarfBuzz 转出来的轮廓在 `toShapes()` 眼里全是实心 ——
 * A / R / O 的内腔被填死，面数还翻倍。这里改用**包含关系**（奇偶层数）判：
 * 被包住奇数层的是洞，偶数层的是实心。对 SVG 图标里的环形同理，不依赖绕向。
 *
 * 曲线**不重采样**：子路径的 `curves` 直接搬进 `Shape`，段数由
 * `ExtrudeGeometry` 的 `curveSegments` 统一控制。
 */
export function shapesFromPath(d: string): { shapes: THREE.Shape[]; k: number; cx: number; cy: number } {
  const text = `<svg xmlns="http://www.w3.org/2000/svg"><path d="${d.replace(/"/g, '&quot;')}"/></svg>`;
  const parsed = (() => {
    try {
      return new SVGLoader().parse(text);
    } catch {
      return null;
    }
  })();
  if (!parsed) return { shapes: [], k: 1, cx: 0, cy: 0 };

  interface Sub {
    curves: THREE.CurvePath<THREE.Vector2>['curves'];
    pts: THREE.Vector2[];
    area: number;
  }
  const subs: Sub[] = [];
  for (const p of parsed.paths) {
    for (const sub of p.subPaths) {
      // 只用来判包含关系，6 段够
      const pts = sub.getPoints(6);
      if (pts.length < 3) continue;
      subs.push({ curves: sub.curves, pts, area: polygonArea(pts) });
    }
  }
  if (subs.length === 0) return { shapes: [], k: 1, cx: 0, cy: 0 };

  /*
   * 判「被谁包住」用**轮廓上的若干顶点**，不用重心也不用单个首点：
   *  - 重心：环形（外框 + 内孔）的重心正好落在孔里 ⇒ 外框被算成「被内孔包住」，
   *    整条路径一个实心都没有（实测矩形带方孔直接返回 0 个形状）。
   *  - 单个首点：可能正好压在外轮廓的边上，射线法在边界上结论不稳。
   * 取三个等分顶点，**任一**落在对方内部就算被包住。
   */
  const probes = subs.map((s) => {
    const n = s.pts.length;
    return [s.pts[0]!, s.pts[Math.floor(n / 3)]!, s.pts[Math.floor((2 * n) / 3)]!];
  });
  const containsAny = (idx: number, poly: readonly THREE.Vector2[]): boolean =>
    probes[idx]!.some((pt) => pointInPolygon(pt, poly));
  const depth = subs.map((_, i) =>
    subs.reduce((n, o, j) => (i !== j && containsAny(i, o.pts) ? n + 1 : n), 0),
  );
  const outerIdx = subs.map((_, i) => i).filter((i) => depth[i]! % 2 === 0);
  const shapes = outerIdx.map((i) => {
    const shape = new THREE.Shape();
    shape.curves = subs[i]!.curves as typeof shape.curves;
    return shape;
  });
  subs.forEach((sub, i) => {
    if (depth[i]! % 2 === 0) return;
    let parent = -1;
    let best = Infinity;
    for (const oi of outerIdx) {
      if (subs[oi]!.area < best && containsAny(i, subs[oi]!.pts)) {
        best = subs[oi]!.area;
        parent = oi;
      }
    }
    if (parent < 0) return; // 找不到容器：丢掉这个洞，别留一块实心
    const hole = new THREE.Path();
    hole.curves = sub.curves as typeof hole.curves;
    shapes[outerIdx.indexOf(parent)]!.holes.push(hole);
  });

  // 归一化：整体包围盒缩到长边 1、中心落在原点（参数交给调用方做 geo 变换）
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of subs) {
    for (const pt of s.pts) {
      minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y); maxY = Math.max(maxY, pt.y);
    }
  }
  const size = Math.max(maxX - minX, maxY - minY);
  if (!Number.isFinite(size) || size < 1e-9) return { shapes: [], k: 1, cx: 0, cy: 0 };
  return { shapes, k: 1 / size, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

function extrudeShapes(
  shapes: readonly THREE.Shape[],
  depth: number,
  curveSegments = 10,
  bevel = 0,
): THREE.BufferGeometry | null {
  if (shapes.length === 0) return null;
  // 倒角厚于一半厚度时会把两层盖翻过来（几何自交），所以按厚度夹一刀。
  const b = Math.max(0, Math.min(bevel, depth * 0.45));
  const geo = new THREE.ExtrudeGeometry(shapes as THREE.Shape[], {
    depth,
    bevelEnabled: b > 1e-4,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 2,
    curveSegments,
    steps: 1,
  });
  // Extrude 从 z=0 长到 z=depth（带倒角时两侧各多出 b）：居中到原点，正面朝 +Z。
  geo.translate(0, 0, -depth / 2);
  return geo;
}

/* ---------------------------------------------------------------- 主入口 */

const AXIS_INDEX: Record<string, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };

function axisVector(axis: 0 | 1 | 2): THREE.Vector3 {
  return new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0);
}

function triCountOf(geo: THREE.BufferGeometry): number {
  const idx = geo.getIndex();
  const n = idx ? idx.count : (geo.getAttribute('position')?.count ?? 0);
  return Math.max(1, Math.ceil(n / 3));
}

/**
 * 合并一批**已经摆好位置**的几何。
 *
 * 与 `mergeNonIndexed` 的差别：这里**不重算法线**。阵列复制一个球体时重算会把
 * 平滑法线变成逐面法线（球看起来像低模），而原来的法线本来就在顶点里。
 */
function concatNonIndexed(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  // 先把索引几何展开成非索引（并在这里释放原件 —— 所有权转交给合并结果）
  const expanded: THREE.BufferGeometry[] = [];
  for (const g of parts) {
    if (g.index) {
      expanded.push(g.toNonIndexed());
      g.dispose();
    } else {
      expanded.push(g);
    }
  }
  let total = 0;
  for (const g of expanded) total += g.getAttribute('position').count;
  const pos = new Float32Array(total * 3);
  const nrm = new Float32Array(total * 3);
  let o = 0;
  for (const g of expanded) {
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const n = g.getAttribute('normal') as THREE.BufferAttribute;
    pos.set(p.array as Float32Array, o * 3);
    nrm.set(n.array as Float32Array, o * 3);
    o += p.count;
  }
  // 这些几何的所有权已经交给合并结果
  for (const g of expanded) g.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  return out;
}

/** 绕某个轴扭转，并按 `taper` 收/放远端截面。中截面不动。 */
function twistGeometry(geo: THREE.BufferGeometry, p: Record<string, number | string>): THREE.BufferGeometry {
  const axis = AXIS_INDEX[String(p.axis ?? 'y')] ?? 1;
  const angle = (num(p.angle, 360) * Math.PI) / 180;
  const taper = Math.max(0.02, num(p.taper, 1));
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  if (!bb) return geo;
  const lo = [bb.min.x, bb.min.y, bb.min.z][axis]!;
  const span = Math.max(1e-6, [bb.max.x, bb.max.y, bb.max.z][axis]! - lo);
  const [u, w] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const t = (v.getComponent(axis) - lo) / span; // 0..1
    const a = angle * (t - 0.5);
    const k = 1 + (taper - 1) * t;
    const cu = v.getComponent(u) * k;
    const cw = v.getComponent(w) * k;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    v.setComponent(u, cu * ca - cw * sa);
    v.setComponent(w, cu * sa + cw * ca);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** 阵列：`n` 份（含原件）。线性沿 `axis` 等距；环形绕 `axis` 排布。 */
function arrayGeometry(
  geo: THREE.BufferGeometry,
  p: Record<string, number | string>,
  n: number,
): THREE.BufferGeometry {
  const axis = AXIS_INDEX[String(p.axis ?? 'x')] ?? 0;
  const radial = String(p.mode) === 'radial';
  const spacing = num(p.spacing, 1.8);
  const radius = Math.max(0.01, num(p.radius, 2.4));
  const sweep = (num(p.sweep, 360) * Math.PI) / 180;
  const spin = (num(p.spin, 0) * Math.PI) / 180;
  const stepScale = Math.max(0.05, num(p.stepScale, 1));
  const parts: THREE.BufferGeometry[] = [];
  const up = axisVector(axis);
  for (let i = 0; i < n; i++) {
    let pos = new THREE.Vector3();
    let rot = spin * i;
    if (radial) {
      const a = (sweep * i) / Math.max(1, n);
      const cu = Math.cos(a) * radius;
      const cw = Math.sin(a) * radius;
      pos = axis === 0 ? new THREE.Vector3(0, cu, cw)
        : axis === 1 ? new THREE.Vector3(cu, 0, cw)
          : new THREE.Vector3(cu, cw, 0);
      rot += a;
    } else {
      const d = spacing * i;
      pos = axis === 0 ? new THREE.Vector3(d, 0, 0)
        : axis === 1 ? new THREE.Vector3(0, d, 0)
          : new THREE.Vector3(0, 0, d);
    }
    const s = Math.pow(stepScale, i);
    const m = new THREE.Matrix4().compose(
      pos,
      new THREE.Quaternion().setFromAxisAngle(up, rot),
      new THREE.Vector3(s, s, s),
    );
    const copy = geo.clone();
    copy.applyMatrix4(m);
    parts.push(copy);
  }
  const out = concatNonIndexed(parts);
  geo.dispose();
  return out;
}

/**
 * 依次应用生成器。上限统一在这里把：单次阵列 48 份、生成后总三角面 24 万 ——
 * 超了**减份数 / 放弃这一档并标记**（`genClipped`），而不是让一次拖动按住浏览器两秒。
 */
function applyGenerators(base: BuiltGeometry, gens: readonly GenSpec[]): BuiltGeometry {
  let geo = base.geo;
  let clipped = false;
  for (const g of gens) {
    if (!isGenType(g.type)) continue;
    const p = mergeGenParams(g.type, g.params);
    if (g.type === 'twist') {
      geo = twistGeometry(geo, p);
      continue;
    }
    if (g.type === 'bevel') {
      const res = bevelGeometry(geo, { width: num(p.width, 0.06), angleDeg: num(p.angle, 30) });
      if (!res.ok) clipped = true;
      if (res.geo !== geo) {
        geo.dispose();
        geo = res.geo;
      }
      continue;
    }
    if (g.type === 'wireframe') {
      const res = wireframeGeometry(geo, {
        thickness: num(p.thickness, 0.035),
        mode: String(p.mode) === 'sharp' ? 'sharp' : 'all',
        angleDeg: num(p.angle, 30),
        keepSurface: String(p.surface) === 'both',
      });
      if (!res.ok) clipped = true;
      if (res.geo !== geo) {
        geo.dispose();
        geo = res.geo;
      }
      continue;
    }
    // array：count 含原件
    const want = Math.max(1, Math.round(num(p.count, 6)));
    const per = triCountOf(geo);
    const budgetCopies = Math.floor(GEN_MAX_TRIS / per);
    const n = Math.max(1, Math.min(want, GEN_MAX_INSTANCES, budgetCopies));
    if (n < want) clipped = true;
    geo = arrayGeometry(geo, p, n);
  }
  return { geo, doubleSided: base.doubleSided, ...(clipped ? { genClipped: true } : {}) };
}

/**
 * 参数 → 几何。**生成器在这一层应用**：缓冲区、缓存与 CSG 都只认最终结果 ——
 * 阵列 / 边框产出的是一份合并后的顶点，而不是多个网格。
 *
 * @param seed 程序化形状的种子（节点级，见 `build.ts::nodeSeed`）。
 * @param path `extrude` / `text3d` 的轮廓（SVG path `d`）。
 * @param generators 有序的生成器（隐藏的由调用方过滤掉）。
 */
export function buildShapeGeometry(
  type: ShapeType,
  p: Record<string, number | string>,
  seed: number,
  path?: string,
  generators?: readonly GenSpec[],
): BuiltGeometry {
  const base = buildBaseGeometry(type, p, seed, path);
  return generators?.length ? applyGenerators(base, generators) : base;
}

function buildBaseGeometry(
  type: ShapeType,
  p: Record<string, number | string>,
  seed: number,
  path?: string,
): BuiltGeometry {
  const f = (k: string, d = 0): number => num(p[k], d);
  const n = (k: string, d: number): number => Math.max(1, Math.round(num(p[k], d)));
  const pick = (k: string, d: string): string => (typeof p[k] === 'string' ? (p[k] as string) : d);

  switch (type) {
    /* ------------------------------------------------------------ 简单几何 */
    case 'platonic': {
      const r = f('radius', 1);
      const detail = n('detail', 0) - 1;
      const form = pick('form', 'icosa');
      const geo =
        form === 'tetra' ? new THREE.TetrahedronGeometry(r, detail)
          : form === 'cube' ? new THREE.BoxGeometry(r * 1.15, r * 1.15, r * 1.15)
            : form === 'octa' ? new THREE.OctahedronGeometry(r, detail)
              : form === 'dodeca' ? new THREE.DodecahedronGeometry(r, detail)
                : new THREE.IcosahedronGeometry(r, detail);
      return { geo: flat(geo), doubleSided: false };
    }
    case 'box': {
      const w = f('width', 1.6), h = f('height', 1.6), d = f('depth', 1.6);
      return { geo: new THREE.BoxGeometry(w, h, d), doubleSided: false };
    }
    case 'sphere': {
      const s = n('segments', 48);
      return { geo: new THREE.SphereGeometry(f('radius', 1), s, Math.max(3, Math.round(s / 2))), doubleSided: false };
    }
    case 'icosphere':
      return { geo: flat(new THREE.IcosahedronGeometry(f('radius', 1), n('detail', 1) - 1)), doubleSided: false };
    case 'uvsphere': {
      const geo = new THREE.SphereGeometry(f('radius', 1), n('lon', 16), n('lat', 10));
      return { geo: flat(geo), doubleSided: false };
    }
    case 'dome': {
      const theta = Math.min(Math.PI, Math.max(0.05, (f('latitude', 90) * Math.PI) / 180));
      const geo = new THREE.SphereGeometry(f('radius', 1.2), n('segments', 40), Math.max(3, Math.round(n('segments', 40) / 2)), 0, Math.PI * 2, 0, theta);
      // 开口的壳：底面朝向相机时是空的，所以做成双面。
      return { geo: geo, doubleSided: true };
    }
    case 'capsule':
      return { geo: new THREE.CapsuleGeometry(f('radius', 0.5), f('height', 1.2), Math.max(2, Math.round(n('segments', 24) / 2)), n('segments', 24)), doubleSided: false };
    case 'cylinder':
      return { geo: new THREE.CylinderGeometry(f('radius', 0.7), f('radius', 0.7), f('height', 1.6), n('segments', 40)), doubleSided: false };
    case 'cone':
      return { geo: new THREE.CylinderGeometry(0, f('radius', 0.8), f('height', 1.6), n('segments', 40)), doubleSided: false };
    case 'frustum':
      return { geo: new THREE.CylinderGeometry(f('radiusTop', 0.4), f('radiusBottom', 0.9), f('height', 1.6), n('segments', 40)), doubleSided: false };
    case 'torus':
      return { geo: new THREE.TorusGeometry(f('radius', 1), f('tube', 0.3), n('radial', 20), n('segments', 48)), doubleSided: false };
    case 'pipe': {
      const ro = f('radius', 0.8);
      const ri = Math.max(0.005, ro - f('thickness', 0.2));
      const h = f('height', 1.6);
      const shape = new THREE.Shape();
      shape.absarc(0, 0, ro, 0, Math.PI * 2, false);
      const hole = new THREE.Path();
      hole.absarc(0, 0, ri, 0, Math.PI * 2, true);
      shape.holes.push(hole);
      const geo = extrudeShapes([shape], h, n('segments', 32));
      if (!geo) return { geo: new THREE.BoxGeometry(1, 1, 1), doubleSided: false };
      geo.rotateX(-Math.PI / 2);
      geo.computeVertexNormals();
      return { geo, doubleSided: false };
    }
    case 'prism':
      return { geo: flat(new THREE.CylinderGeometry(f('radius', 0.9), f('radius', 0.9), f('height', 1.6), n('sides', 6))), doubleSided: false };
    case 'prismFrustum':
      return { geo: flat(new THREE.CylinderGeometry(f('radiusTop', 0.4), f('radiusBottom', 0.9), f('height', 1.6), n('sides', 6))), doubleSided: false };
    case 'pyramid':
      return { geo: flat(new THREE.CylinderGeometry(0, f('radius', 1), f('height', 1.6), n('sides', 4))), doubleSided: false };
    case 'prismPipe': {
      const sides = n('sides', 6);
      const ro = f('radius', 0.9);
      const ri = Math.max(0.005, ro - f('thickness', 0.2));
      const h = f('height', 1.6);
      const poly = (radius: number): THREE.Shape | THREE.Path => {
        const s = new THREE.Shape();
        for (let i = 0; i < sides; i++) {
          const a = (i / sides) * Math.PI * 2;
          const x = Math.cos(a) * radius;
          const y = Math.sin(a) * radius;
          if (i === 0) s.moveTo(x, y);
          else s.lineTo(x, y);
        }
        s.closePath();
        return s;
      };
      const shape = poly(ro) as THREE.Shape;
      shape.holes.push(poly(ri) as THREE.Path);
      const geo = extrudeShapes([shape], h, 1);
      if (!geo) return { geo: new THREE.BoxGeometry(1, 1, 1), doubleSided: false };
      geo.rotateX(-Math.PI / 2);
      geo.computeVertexNormals();
      return { geo: flat(geo), doubleSided: false };
    }

    /* ------------------------------------------------------------ 复杂几何 */
    case 'gear': {
      const teeth = Math.max(3, Math.round(f('teeth', 14)));
      const r = f('radius', 1);
      const tooth = f('toothDepth', 0.18);
      const hole = f('hole', 0.3);
      const shape = new THREE.Shape();
      const step = (Math.PI * 2) / teeth;
      for (let i = 0; i < teeth; i++) {
        const a = i * step;
        // 每个齿 = 四个点：根部-齿顶-齿顶-根部。方齿比渐开线更像「齿轮」的剪影。
        const pts: [number, number][] = [
          [r - tooth * 0.5, a],
          [r + tooth * 0.5, a + step * 0.16],
          [r + tooth * 0.5, a + step * 0.34],
          [r - tooth * 0.5, a + step * 0.5],
        ];
        for (const [rad, ang] of pts) {
          const x = Math.cos(ang) * rad;
          const y = Math.sin(ang) * rad;
          if (i === 0 && rad === r - tooth * 0.5 && ang === a) shape.moveTo(x, y);
          else shape.lineTo(x, y);
        }
      }
      shape.closePath();
      if (hole > 0.001) {
        const h = new THREE.Path();
        h.absarc(0, 0, Math.min(hole, r - tooth), 0, Math.PI * 2, true);
        shape.holes.push(h);
      }
      const geo = extrudeShapes([shape], f('thickness', 0.35), 8);
      if (!geo) return { geo: new THREE.BoxGeometry(1, 1, 1), doubleSided: false };
      geo.computeVertexNormals();
      return { geo: flat(geo), doubleSided: false };
    }
    case 'spring': {
      const coils = Math.max(0.5, f('coils', 6));
      const radius = f('radius', 0.6);
      const height = f('height', 2.2);
      // 每圈 14 段：6 圈的弹簧 84 段 × 6 径向 ≈ 1k 面（旧的 24 段/圈 × 8 径向是 4.6k）。
      const turns = Math.max(12, Math.round(coils * 14));
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= turns; i++) {
        const t = i / turns;
        const a = t * coils * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * radius, (t - 0.5) * height, Math.sin(a) * radius));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      return { geo: new THREE.TubeGeometry(curve, turns, f('wire', 0.09), 6, false), doubleSided: false };
    }
    case 'torusKnot':
      return {
        // 段数跟 p/q 走：纽结越长需要越多段，但上限压在 96×8 ≈ 1.5k 面
        // （旧的 160×16 是 5.1k 面，一个元素就吃掉一张显卡的耐心）。
        geo: new THREE.TorusKnotGeometry(
          f('radius', 1),
          f('tube', 0.28),
          Math.min(96, Math.max(48, 16 * n('p', 2) * n('q', 3))),
          8,
          n('p', 2),
          n('q', 3),
        ),
        doubleSided: false,
      };
    case 'starPoly': {
      const form = pick('form', 'icosa');
      const r = f('radius', 1);
      const spike = f('spike', 0.7);
      const base =
        form === 'dodeca' ? new THREE.DodecahedronGeometry(r, 0)
          : form === 'octa' ? new THREE.OctahedronGeometry(r, 0)
            : new THREE.IcosahedronGeometry(r, 0);
      const flatBase = base.index ? base.toNonIndexed() : base;
      const pos = flatBase.getAttribute('position') as THREE.BufferAttribute;
      const out: number[] = [];
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      const mid = new THREE.Vector3(), apex = new THREE.Vector3();
      for (let i = 0; i < pos.count; i += 3) {
        a.fromBufferAttribute(pos, i);
        b.fromBufferAttribute(pos, i + 1);
        c.fromBufferAttribute(pos, i + 2);
        mid.copy(a).add(b).add(c).multiplyScalar(1 / 3);
        apex.copy(mid).normalize().multiplyScalar(r * (1 + spike));
        for (const [p, q] of [[a, b], [b, c], [c, a]] as [THREE.Vector3, THREE.Vector3][]) {
          out.push(p.x, p.y, p.z, q.x, q.y, q.z, apex.x, apex.y, apex.z);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
      geo.computeVertexNormals();
      flatBase.dispose();
      base.dispose();
      return { geo, doubleSided: false };
    }
    case 'diamond': {
      const r = f('radius', 0.6);
      const h = f('height', 1.1);
      const table = Math.max(0.02, Math.min(0.95, f('table', 0.55))) * r;
      const pts = [
        new THREE.Vector2(0, -h / 2),
        new THREE.Vector2(r * 0.62, -h * 0.16),
        new THREE.Vector2(r, h * 0.04),
        new THREE.Vector2(table, h / 2),
        new THREE.Vector2(0, h / 2),
      ];
      return { geo: flat(new THREE.LatheGeometry(pts, n('segments', 16))), doubleSided: false };
    }
    case 'spaceCurve': {
      const form = pick('form', 'trefoil');
      const size = f('size', 1);
      const turns = Math.max(0.5, f('turns', 3));
      const pts: THREE.Vector3[] = [];
      const N = 120;
      for (let i = 0; i <= N; i++) {
        const t = (i / N) * Math.PI * 2 * (form === 'helix' ? turns : 1);
        if (form === 'helix') {
          pts.push(new THREE.Vector3(Math.cos(t) * size * 0.6, (i / N - 0.5) * size * 2, Math.sin(t) * size * 0.6));
        } else if (form === 'lissajous') {
          const u = (i / N) * Math.PI * 2;
          pts.push(new THREE.Vector3(
            Math.sin(u * 3 + Math.PI / 2) * size,
            Math.sin(u * 2) * size,
            Math.sin(u * 5 + Math.PI / 2) * size,
          ));
        } else {
          const u = (i / N) * Math.PI * 2;
          pts.push(new THREE.Vector3(
            (Math.sin(u) + 2 * Math.sin(2 * u)) * size * 0.42,
            (Math.cos(u) - 2 * Math.cos(2 * u)) * size * 0.42,
            -Math.sin(3 * u) * size * 0.42,
          ));
        }
      }
      const curve = new THREE.CatmullRomCurve3(pts, form === 'helix');
      return { geo: new THREE.TubeGeometry(curve, N, f('tube', 0.12), 6, form === 'helix'), doubleSided: false };
    }
    case 'catenary': {
      const span = f('span', 2.4);
      const sag = f('sag', 0.8);
      const N = 48;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const x = (t - 0.5) * span;
        // 归一化悬链：端点 0、中点 -sag
        const y = -sag * (Math.cosh(x * 2) - 1) / (Math.cosh(span) - 1);
        pts.push(new THREE.Vector3(x, y, 0));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      return { geo: new THREE.TubeGeometry(curve, N, f('tube', 0.08), 6, false), doubleSided: false };
    }
    case 'mobius': {
      const R = f('radius', 1);
      const W = f('width', 0.45);
      const seg = Math.min(120, Math.max(24, n('segments', 96)));
      const vseg = 6;
      const positions: number[] = [];
      const indices: number[] = [];
      for (let i = 0; i <= seg; i++) {
        const u = (i / seg) * Math.PI * 2;
        for (let j = 0; j <= vseg; j++) {
          const v = (j / vseg - 0.5) * 2 * W;
          const r = R + v * Math.cos(u / 2);
          positions.push(r * Math.cos(u), r * Math.sin(u), v * Math.sin(u / 2));
        }
      }
      for (let i = 0; i < seg; i++) {
        for (let j = 0; j < vseg; j++) {
          const a = i * (vseg + 1) + j;
          const b = a + vseg + 1;
          indices.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return { geo, doubleSided: true };
    }
    case 'klein': {
      const S = f('size', 1);
      const seg = Math.min(96, Math.max(16, n('segments', 72)));
      const positions: number[] = [];
      const indices: number[] = [];
      for (let i = 0; i <= seg; i++) {
        const u = (i / seg) * Math.PI * 2;
        for (let j = 0; j <= seg; j++) {
          const v = (j / seg) * Math.PI * 2;
          const cu = Math.cos(u / 2), su = Math.sin(u / 2);
          const r = 2 + cu * Math.sin(v) - su * Math.sin(2 * v);
          positions.push(
            r * Math.cos(u) * S * 0.35,
            r * Math.sin(u) * S * 0.35,
            (su * Math.sin(v) + cu * Math.sin(2 * v)) * S * 0.35,
          );
        }
      }
      for (let i = 0; i < seg; i++) {
        for (let j = 0; j < seg; j++) {
          const a = i * (seg + 1) + j;
          const b = a + seg + 1;
          indices.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return { geo, doubleSided: true };
    }

    /* ------------------------------------------------------------ 参数建模 */
    case 'rock': {
      const r = f('radius', 1);
      const rough = f('roughness', 0.35);
      const geo = new THREE.IcosahedronGeometry(r, n('detail', 3) - 1);
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        const len = Math.max(1e-6, v.length());
        const k = 1 + fbm3(v.x / len * 1.6, v.y / len * 1.6, v.z / len * 1.6, seed, 4) * rough;
        v.multiplyScalar(k);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      geo.computeVertexNormals();
      return { geo, doubleSided: false };
    }
    case 'terrain': {
      const size = f('size', 8);
      const height = f('height', 1.2);
      const seg = Math.min(96, Math.max(8, n('segments', 56)));
      const geo = new THREE.PlaneGeometry(size, size, seg, seg);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const k = Math.max(0.05, f('roughness', 0.5));
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const y = fbm3(x * k * 0.5, 0, z * k * 0.5, seed, 5) * height;
        pos.setY(i, y);
      }
      geo.computeVertexNormals();
      return { geo: flat(geo), doubleSided: false };
    }
    case 'crystal': {
      const count = n('count', 6);
      const radius = f('radius', 0.22);
      const height = f('height', 1.1);
      const spread = f('spread', 0.6);
      const rng = mulberry32(seed || 1);
      const parts: THREE.BufferGeometry[] = [];
      for (let i = 0; i < count; i++) {
        const h = height * (0.45 + rng() * 0.8);
        const g = new THREE.CylinderGeometry(radius * (0.5 + rng() * 0.5), radius, h, 6, 1);
        const a = rng() * Math.PI * 2;
        const d = Math.sqrt(rng()) * spread;
        g.rotateX((rng() - 0.5) * 0.9);
        g.rotateZ((rng() - 0.5) * 0.9);
        g.translate(Math.cos(a) * d, h / 2 - height * 0.35, Math.sin(a) * d);
        parts.push(flat(g));
      }
      return { geo: mergeNonIndexed(parts), doubleSided: false };
    }

    /* ------------------------------------------------------------ 轮廓挤出 */
    case 'extrude':
    case 'text3d': {
      const depth = f('depth', 0.25);
      const scale = f('scale', 1);
      const rot = (f('rotation', 0) * Math.PI) / 180;
      const parsed = path ? shapesFromPath(path) : { shapes: [], k: 1, cx: 0, cy: 0 };
      if (parsed.shapes.length === 0) {
        // 没有轮廓（刚建出来的空挤出 / 字体还没转好）：给一块薄板，至少能选中。
        return { geo: new THREE.BoxGeometry(1, 0.02, Math.max(0.02, depth)), doubleSided: false };
      }
      // 文字比图形更吃面数（每个字形都有上下两个盖 + 内孔），段数再压一档
      const geo = extrudeShapes(parsed.shapes, depth, type === 'text3d' ? 6 : 9, f('bevel', 0));
      if (!geo) return { geo: new THREE.BoxGeometry(1, 0.02, depth), doubleSided: false };
      // 归一化（居中 + 长边缩到 1）再乘用户尺寸 —— 顺序不能反，否则中心会漂。
      geo.translate(-parsed.cx, -parsed.cy, 0);
      geo.scale(parsed.k * scale, parsed.k * scale, 1);
      if (rot) geo.rotateZ(rot);
      geo.computeVertexNormals();
      return { geo, doubleSided: false };
    }

    default:
      return { geo: new THREE.BoxGeometry(1, 1, 1), doubleSided: false };
  }
}
