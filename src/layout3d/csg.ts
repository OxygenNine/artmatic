/**
 * csg.ts — 元素布尔（并 / 交 / 减 / 异或）的 BSP 实体几何。
 *
 * 移植自 **csg.js**（Evan Wallace, MIT）—— 已登记在 `CREDITS.md` §1。移植时只做了
 * 三件事：换成 TS、去掉 `shared` 属性（我们不带纹理）、在入口处加三角面数上限。
 *
 * ## 为什么不是 SDF + 多边形化
 *
 * 那个方案对布尔本身更稳，但**每一种形状都得再写一份 SDF**，而这里的形状来自
 * `geometry.ts` 的三角网格（齿轮 / 莫比乌斯 / 克莱因瓶 / 岩石都得自己推 SDF，
 * 推错就是「画面对，布尔不对」）。BSP 直接吃网格，只有一份几何真源。
 *
 * ## 已知取舍（都是这一类算法的固有代价，不是 bug）
 *
 * - 共面重叠的输入（两个完全相同的盒子求并）会留下内部面。视觉上看不出来
 *   （内部面被外面的面挡住），但它确实多了一层几何。
 * - 面数随切分增长：输入 3k 三角形的一对，输出可能是 9k。所以有 `MAX_TRIS`，
 *   超过就**不做布尔**、退回「子节点各自渲染」—— 草图阶段宁可结果不对，
 *   也不要一次点击卡住浏览器 2 秒。
 * - 不保留 uv（本项目没有贴图，元素是白模 + 纯色材质）。
 */

import * as THREE from 'three';

const EPS = 1e-5;

/** 单次布尔的三角面上限（输入两侧合计）。超过就退回「并排放」。 */
export const CSG_MAX_TRIS = 24000;

class CVertex {
  constructor(public pos: THREE.Vector3, public normal: THREE.Vector3) {}

  clone(): CVertex {
    return new CVertex(this.pos.clone(), this.normal.clone());
  }

  /** 沿 a→b 插值（法线同样插值，再归一化到调用方手里）。 */
  static lerp(a: CVertex, b: CVertex, t: number): CVertex {
    return new CVertex(
      a.pos.clone().lerp(b.pos, t),
      a.normal.clone().lerp(b.normal, t),
    );
  }

  flip(): void {
    this.normal.negate();
  }
}

class CPlane {
  constructor(public normal: THREE.Vector3, public w: number) {}

  static fromPoints(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): CPlane | null {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    const len = n.length();
    // 退化三角形（三点共线 / 重复点）：没有平面，这个面必须丢掉，否则下一步除零。
    if (len < 1e-12) return null;
    n.multiplyScalar(1 / len);
    return new CPlane(n, n.dot(a));
  }

  clone(): CPlane {
    return new CPlane(this.normal.clone(), this.w);
  }

  flip(): void {
    this.normal.negate();
    this.w = -this.w;
  }

  /**
   * 把一个多边形按这个平面切到四堆里。
   *
   * `COPLANAR / FRONT / BACK / SPANNING` 的判定沿用 csg.js：共面靠法线点积定
   * 「同向还是反向」，其余按顶点到平面的符号切。
   */
  splitPolygon(
    polygon: CPolygon,
    coplanarFront: CPolygon[],
    coplanarBack: CPolygon[],
    front: CPolygon[],
    back: CPolygon[],
  ): void {
    const COPLANAR = 0, FRONT = 1, BACK = 2, SPANNING = 3;
    let polyType = 0;
    const types: number[] = [];
    for (const v of polygon.vertices) {
      const t = this.normal.dot(v.pos) - this.w;
      const type = t < -EPS ? BACK : t > EPS ? FRONT : COPLANAR;
      polyType |= type;
      types.push(type);
    }
    switch (polyType) {
      case COPLANAR:
        (this.normal.dot(polygon.plane.normal) > 0 ? coplanarFront : coplanarBack).push(polygon);
        break;
      case FRONT:
        front.push(polygon);
        break;
      case BACK:
        back.push(polygon);
        break;
      default: {
        const f: CVertex[] = [];
        const b: CVertex[] = [];
        const n = polygon.vertices.length;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const ti = types[i]!, tj = types[j]!;
          const vi = polygon.vertices[i]!, vj = polygon.vertices[j]!;
          if (ti !== BACK) f.push(vi);
          if (ti !== FRONT) b.push(ti === BACK ? vi : vi.clone());
          if ((ti | tj) === SPANNING) {
            const t = (this.w - this.normal.dot(vi.pos)) / this.normal.dot(new THREE.Vector3().subVectors(vj.pos, vi.pos));
            const v = CVertex.lerp(vi, vj, t);
            f.push(v);
            b.push(v.clone());
          }
        }
        if (f.length >= 3) front.push(new CPolygon(f, polygon.plane.clone()));
        if (b.length >= 3) back.push(new CPolygon(b, polygon.plane.clone()));
      }
    }
  }
}

class CPolygon {
  constructor(public vertices: CVertex[], public plane: CPlane) {}

  static fromTriangle(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, na: THREE.Vector3, nb: THREE.Vector3, nc: THREE.Vector3): CPolygon | null {
    const plane = CPlane.fromPoints(a, b, c);
    if (!plane) return null;
    return new CPolygon([
      new CVertex(a.clone(), na.clone()),
      new CVertex(b.clone(), nb.clone()),
      new CVertex(c.clone(), nc.clone()),
    ], plane);
  }

  clone(): CPolygon {
    return new CPolygon(this.vertices.map((v) => v.clone()), this.plane.clone());
  }

  flip(): void {
    this.vertices.reverse();
    for (const v of this.vertices) v.flip();
    this.plane.flip();
  }
}

class CNode {
  plane: CPlane | null = null;
  front: CNode | null = null;
  back: CNode | null = null;
  polygons: CPolygon[] = [];

  constructor(polygons?: readonly CPolygon[]) {
    if (polygons && polygons.length) this.build(polygons.map((p) => p.clone()));
  }

  invert(): void {
    for (const p of this.polygons) p.flip();
    if (this.plane) this.plane.flip();
    if (this.front) this.front.invert();
    if (this.back) this.back.invert();
    const tmp = this.front;
    this.front = this.back;
    this.back = tmp;
  }

  clipPolygons(polygons: readonly CPolygon[]): CPolygon[] {
    if (!this.plane) return polygons.map((p) => p.clone());
    let front: CPolygon[] = [];
    let back: CPolygon[] = [];
    for (const p of polygons) this.plane.splitPolygon(p, front, back, front, back);
    if (this.front) front = this.front.clipPolygons(front);
    back = this.back ? this.back.clipPolygons(back) : [];
    return front.concat(back);
  }

  clipTo(bsp: CNode): void {
    this.polygons = bsp.clipPolygons(this.polygons);
    if (this.front) this.front.clipTo(bsp);
    if (this.back) this.back.clipTo(bsp);
  }

  allPolygons(): CPolygon[] {
    let out = this.polygons.slice();
    if (this.front) out = out.concat(this.front.allPolygons());
    if (this.back) out = out.concat(this.back.allPolygons());
    return out;
  }

  build(polygons: CPolygon[]): void {
    if (!polygons.length) return;
    if (!this.plane) this.plane = polygons[0]!.plane.clone();
    const front: CPolygon[] = [];
    const back: CPolygon[] = [];
    for (const p of polygons) this.plane.splitPolygon(p, this.polygons, this.polygons, front, back);
    if (front.length) {
      this.front ??= new CNode();
      this.front.build(front);
    }
    if (back.length) {
      this.back ??= new CNode();
      this.back.build(back);
    }
  }
}

/* ------------------------------------------------------------ 几何 ↔ 多边形 */

function toPolygons(geo: THREE.BufferGeometry, matrix: THREE.Matrix4): CPolygon[] {
  const g = (geo.index ? geo.toNonIndexed() : geo.clone()) as THREE.BufferGeometry;
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  g.applyMatrix4(matrix);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
  const out: CPolygon[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const na = new THREE.Vector3(), nb = new THREE.Vector3(), nc = new THREE.Vector3();
  for (let i = 0; i + 2 < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    na.fromBufferAttribute(nrm, i);
    nb.fromBufferAttribute(nrm, i + 1);
    nc.fromBufferAttribute(nrm, i + 2);
    const poly = CPolygon.fromTriangle(a, b, c, na, nb, nc);
    if (poly) out.push(poly);
  }
  if (g !== geo) g.dispose();
  return out;
}

function fromPolygons(polys: readonly CPolygon[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  for (const poly of polys) {
    const vs = poly.vertices;
    for (let i = 2; i < vs.length; i++) {
      for (const v of [vs[0]!, vs[i - 1]!, vs[i]!]) {
        positions.push(v.pos.x, v.pos.y, v.pos.z);
        normals.push(v.normal.x, v.normal.y, v.normal.z);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

/* ------------------------------------------------------------------ 入口 */

export type CsgOp = 'union' | 'subtract' | 'intersect' | 'xor';

/** 两侧输入合计的三角形数（粗算：position.count / 3）。 */
export function triangleCount(...geos: readonly THREE.BufferGeometry[]): number {
  let n = 0;
  for (const g of geos) {
    const pos = g.getAttribute('position');
    if (pos) n += pos.count / 3;
  }
  return Math.round(n);
}

function opUnion(ap: readonly CPolygon[], bp: readonly CPolygon[]): CPolygon[] {
  const a = new CNode(ap);
  const b = new CNode(bp);
  a.clipTo(b);
  b.clipTo(a);
  b.invert();
  b.clipTo(a);
  b.invert();
  a.build(b.allPolygons());
  return a.allPolygons();
}

function opSubtract(ap: readonly CPolygon[], bp: readonly CPolygon[]): CPolygon[] {
  const a = new CNode(ap);
  const b = new CNode(bp);
  a.invert();
  a.clipTo(b);
  b.clipTo(a);
  b.invert();
  b.clipTo(a);
  b.invert();
  a.build(b.allPolygons());
  a.invert();
  return a.allPolygons();
}

function opIntersect(ap: readonly CPolygon[], bp: readonly CPolygon[]): CPolygon[] {
  const a = new CNode(ap);
  const b = new CNode(bp);
  a.invert();
  b.clipTo(a);
  b.invert();
  a.clipTo(b);
  b.clipTo(a);
  a.build(b.allPolygons());
  a.invert();
  return a.allPolygons();
}

/**
 * 布尔求值。`parts` 按顺序参与：
 * - `union` / `xor` / `intersect`：全体
 * - `subtract`：`parts[0]` 减其余
 *
 * `parts[i].matrix` 是**相对布尔节点**的变换（`build.ts` 已经乘好父链）。
 *
 * 面子数超 `CSG_MAX_TRIS` 时**退化成并集**并返回 `ok:false`：草图阶段宁可
 * 「该挖的洞没挖」，也不要一次点击把浏览器按住两秒（用户会以为崩了）。
 */
export function booleanGeometry(
  op: CsgOp,
  parts: readonly { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }[],
): { geo: THREE.BufferGeometry; ok: boolean } {
  if (parts.length === 0) return { geo: new THREE.BufferGeometry(), ok: false };
  if (parts.length === 1) {
    const one = (parts[0]!.geo.index ? parts[0]!.geo.toNonIndexed() : parts[0]!.geo.clone()) as THREE.BufferGeometry;
    one.applyMatrix4(parts[0]!.matrix);
    return { geo: one, ok: true };
  }
  let overBudget = false;
  let current = toPolygons(parts[0]!.geo, parts[0]!.matrix);
  for (let i = 1; i < parts.length; i++) {
    const next = toPolygons(parts[i]!.geo, parts[i]!.matrix);
    const pair = current.length + next.length;
    if (pair > CSG_MAX_TRIS) overBudget = true;
    const step: CsgOp = overBudget ? 'union' : op;
    current =
      step === 'subtract' ? opSubtract(current, next)
        : step === 'intersect' ? opIntersect(current, next)
          : step === 'xor' ? opSubtract(opUnion(current, next), opIntersect(current, next))
            : opUnion(current, next);
  }
  /*
   * **不再 computeVertexNormals**：CSG 在切分时把两侧的顶点法线插值下来了，
   * 重算会按绕向重推一遍 —— 而「减去」产生的凹面绕向与法线同向，
   * 重算之后那一块朝里，表现是「挖出来的洞是黑的」。
   */
  const geo = fromPolygons(current);
  return { geo, ok: !overBudget };
}
