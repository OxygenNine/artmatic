/**
 * half-edge.ts — 从任意三角化几何恢复**面 / 边 / 顶点**的拓扑（半边结构）。
 *
 * ## 为什么需要它
 *
 * 参数化图元给我们的是三角形汤（BoxGeometry 每个面也是两个三角），而
 * 「沿棱生成线条」「沿棱倒角」「选中一条棱」这些操作要的是**多边形的棱**：
 * 一个盒子的棱是 12 条，不是 18 条（那 6 条是对角线）。
 *
 * 所以入口先做两件事：
 *  1. **按位置焊点**：索引几何里同一个角点常因法线不同被拆成多份（UV 球接缝、
 *     盒子每个面各 4 个），不焊就永远找不到相邻面。
 *  2. **合并共面三角形**：两个三角形共边、法线一致、平面重合 ⇒ 合并成一个多边形。
 *     盒子的 6 个面、柱体的侧面四边形、锥体底面都是这样回来的。
 *
 * 合并不了的区域（带洞的封盖：pipe / gear 的端面）保持三角形 —— 面里没有洞的
 * 表示，硬合会把洞填死。
 *
 * ## 约定
 *
 * 面按**逆时针**（外法线方向看）给点；`normal` 用 Newell 法算（对非平面多边形
 * 也稳定）。边界边（只有一个相邻面）的 `twin = -1`，二面角视为 180°。
 *
 * 本文件只依赖 three 的数学与三角化，不碰文档模型。
 */

import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { GEN_MAX_TRIS } from './generators';

/** 位置 + 面（顶点索引）。倒角、线框与可编辑网格都用它当交换格式。 */
export interface MeshSoup {
  /** 3n 个坐标。 */
  pos: number[];
  /** 每个面 ≥3 个顶点索引（逆时针 = 外法线）。 */
  faces: number[][];
}

export interface HeVertex {
  pos: THREE.Vector3;
  /** 以该顶点为起点的半边（每个相邻面恰好一条）。 */
  out: number[];
}

export interface HeHalfEdge {
  origin: number;
  /** -1 = 边界。 */
  twin: number;
  next: number;
  prev: number;
  edge: number;
  face: number;
}

export interface HeFace {
  /** 组成这个面的半边（顺序即绕向）。 */
  loop: number[];
  normal: THREE.Vector3;
  center: THREE.Vector3;
}

export interface HalfEdgeMesh {
  vertices: HeVertex[];
  halfEdges: HeHalfEdge[];
  /** 无向边 → 其中一条半边。 */
  edges: number[];
  faces: HeFace[];
  /** 一条边出现三次以上 / 同向重复 ⇒ 拓扑不干净，倒角要放弃。 */
  nonManifold: boolean;
}

const clamp01 = (v: number): number => Math.max(-1, Math.min(1, v));

function newellNormal(pts: readonly THREE.Vector3[]): THREE.Vector3 {
  const n = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  const len = n.length();
  return len > 1e-12 ? n.multiplyScalar(1 / len) : new THREE.Vector3(0, 1, 0);
}

function vectorAt(positions: readonly number[], i: number): THREE.Vector3 {
  return new THREE.Vector3(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
}

function centroidOf(pts: readonly THREE.Vector3[]): THREE.Vector3 {
  const c = new THREE.Vector3();
  for (const p of pts) c.add(p);
  return c.multiplyScalar(1 / Math.max(1, pts.length));
}

/** 两点在某轴附近的垂直基底（线框与条带共用）。 */
function basisFor(dir: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
  const ref = Math.abs(dir.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(ref, dir).normalize();
  const v = new THREE.Vector3().crossVectors(dir, u).normalize();
  return [u, v];
}

/* ---------------------------------------------------------------- 拓扑构建 */

/**
 * 从「位置 + 面」建立半边结构。索引按原样信任（不做焊接）：用于已经由本模块
 * 产出、或用户手工编辑过的网格。
 */
export function halfEdgeFromSoup(soup: MeshSoup): HalfEdgeMesh {
  const vertices: HeVertex[] = [];
  for (let i = 0; i < Math.floor(soup.pos.length / 3); i++) {
    vertices.push({ pos: vectorAt(soup.pos, i), out: [] });
  }
  const halfEdges: HeHalfEdge[] = [];
  const edges: number[] = [];
  const faces: HeFace[] = [];
  let nonManifold = false;
  const directed = new Map<string, number>();

  const cleanFace = (raw: readonly number[]): number[] => {
    const out: number[] = [];
    for (const idx of raw) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= vertices.length) return [];
      if (out.length && out[out.length - 1] === idx) continue;
      out.push(idx);
    }
    if (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
    return out.length >= 3 && new Set(out).size === out.length ? out : [];
  };

  for (const raw of soup.faces) {
    const loop = cleanFace(raw);
    if (!loop.length) continue;
    const faceId = faces.length;
    const start = halfEdges.length;
    for (let k = 0; k < loop.length; k++) {
      const a = loop[k]!;
      const b = loop[(k + 1) % loop.length]!;
      const key = `${a},${b}`;
      // 同向重复 = 两个面用同一个绕向共享这条边（或三个面挤在同一条边上）
      if (directed.has(key)) nonManifold = true;
      const id = halfEdges.length;
      halfEdges.push({ origin: a, twin: -1, next: id + 1, prev: id - 1, edge: -1, face: faceId });
      directed.set(key, id);
      vertices[a]!.out.push(id);
    }
    const last = halfEdges.length - 1;
    halfEdges[start]!.prev = last;
    halfEdges[last]!.next = start;
    const ids: number[] = [];
    for (let k = 0; k < loop.length; k++) ids.push(start + k);
    const pts = loop.map((i) => vertices[i]!.pos);
    faces.push({ loop: ids, normal: newellNormal(pts), center: centroidOf(pts) });
  }

  // 配对：同一条无向边上的两条有向半边互为 twin
  for (let h = 0; h < halfEdges.length; h++) {
    const he = halfEdges[h]!;
    if (he.twin >= 0) continue;
    const a = he.origin;
    const b = halfEdges[he.next]!.origin;
    const twin = directed.get(`${b},${a}`);
    if (twin !== undefined && twin !== h && halfEdges[twin]!.twin < 0) {
      const edgeId = edges.length;
      edges.push(h);
      he.twin = twin;
      he.edge = edgeId;
      halfEdges[twin]!.twin = h;
      halfEdges[twin]!.edge = edgeId;
    } else {
      he.edge = edges.length;
      edges.push(h);
      if (twin !== undefined) nonManifold = true;
    }
  }

  return { vertices, halfEdges, edges, faces, nonManifold };
}

/** 边的两个端点。 */
export function edgeVertices(mesh: HalfEdgeMesh, edgeId: number): [number, number] {
  const h = mesh.halfEdges[mesh.edges[edgeId]!]!;
  return [h.origin, mesh.halfEdges[h.next]!.origin];
}

/** 边的二面角（度）；边界边 = 180。 */
export function edgeAngleDeg(mesh: HalfEdgeMesh, edgeId: number): number {
  const h = mesh.edges[edgeId];
  if (h === undefined) return 0;
  const he = mesh.halfEdges[h]!;
  if (he.twin < 0) return 180;
  const n1 = mesh.faces[he.face]!.normal;
  const n2 = mesh.faces[mesh.halfEdges[he.twin]!.face]!.normal;
  return (Math.acos(clamp01(n1.dot(n2))) * 180) / Math.PI;
}

/* ---------------------------------------------------------------- 三角化输出 */

/**
 * 面集合 → 非索引几何（带按折角平滑的法线）。
 *
 * 折角默认 35°：倒角带与相邻大面之间的 45° 会保留硬边，球面细分之间
 * （UV 球 7.5°）仍然平滑。纯 `computeVertexNormals` 会把盒子倒角抹成塑料。
 */
export function soupToGeometry(soup: MeshSoup, creaseDeg = 35): THREE.BufferGeometry {
  const out: number[] = [];
  const p = soup.pos;
  const xAxis = new THREE.Vector3(1, 0, 0);
  const yAxis = new THREE.Vector3(0, 1, 0);

  for (const face of soup.faces) {
    if (face.length < 3) continue;
    const pts = face.map((i) => vectorAt(p, i));
    const normal = newellNormal(pts);
    if (face.length === 3) {
      emitTri(out, pts[0]!, pts[1]!, pts[2]!, normal);
      continue;
    }
    // 面内基底：u 取与法线最不平行的轴叉出来，v = n × u（2D 投影仍逆时针）
    const ref = Math.abs(normal.x) < 0.9 ? xAxis : yAxis;
    const u = new THREE.Vector3().crossVectors(ref, normal).normalize();
    const v = new THREE.Vector3().crossVectors(normal, u).normalize();
    const flat = pts.map((pt) => new THREE.Vector2(pt.dot(u), pt.dot(v)));
    let tris: number[][] = [];
    try {
      tris = THREE.ShapeUtils.triangulateShape(flat, []) as unknown as number[][];
    } catch {
      tris = [];
    }
    if (!tris.length) {
      for (let i = 1; i < pts.length - 1; i++) emitTri(out, pts[0]!, pts[i]!, pts[i + 1]!, normal);
      continue;
    }
    for (const t of tris) {
      const [i, j, k] = t;
      if (i === undefined || j === undefined || k === undefined) continue;
      emitTri(out, pts[i]!, pts[j]!, pts[k]!, normal);
    }
  }

  const geo = new THREE.BufferGeometry();
  if (out.length) {
    geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    return toCreasedNormals(geo, (creaseDeg * Math.PI) / 180);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
  return geo;
}

function emitTri(out: number[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, normal: THREE.Vector3): void {
  // 3D 绕向必须与外法线一致；2D 三角化的输出方向取决于基底，统一在这里兜底
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (n.dot(normal) < 0) [b, c] = [c, b];
  out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
}

/* ------------------------------------------------- 几何 → 焊接 + 共面合并 */

/**
 * 三角化几何 → 焊接、共面合并后的面集合。
 *
 * 合并判据：共边、法线夹角 < 0.08°、两平面距离 < 包围盒对角线 × 1e-5。
 * 合并后若边界不是**单个简单环**（带洞、夹点），整组退回成三角形 —— 面里没有洞。
 */
export function geometryToSoup(geo: THREE.BufferGeometry): MeshSoup {
  const attr = geo.getAttribute('position');
  if (!attr) return { pos: [], faces: [] };
  const index = geo.getIndex();
  const triCount = Math.floor((index ? index.count : attr.count) / 3);
  if (!triCount) return { pos: [], faces: [] };

  geo.computeBoundingBox();
  const bb = geo.boundingBox ?? new THREE.Box3();
  const diag = bb.getSize(new THREE.Vector3()).length() || 1;
  const eps = Math.max(1e-7, diag * 1e-6);
  const planeTol = diag * 1e-5;
  const dotTol = 1 - 1e-6;

  // 1. 焊点（量化坐标当键）
  const map = new Map<string, number>();
  const positions: number[] = [];
  const weld = (i: number): number => {
    const x = attr.getX(i);
    const y = attr.getY(i);
    const z = attr.getZ(i);
    const key = `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`;
    const hit = map.get(key);
    if (hit !== undefined) return hit;
    const id = positions.length / 3;
    positions.push(x, y, z);
    map.set(key, id);
    return id;
  };

  const tris: [number, number, number][] = [];
  for (let t = 0; t < triCount; t++) {
    const a = weld(index ? index.getX(t * 3) : t * 3);
    const b = weld(index ? index.getX(t * 3 + 1) : t * 3 + 1);
    const c = weld(index ? index.getX(t * 3 + 2) : t * 3 + 2);
    if (a === b || b === c || a === c) continue;
    tris.push([a, b, c]);
  }
  if (!tris.length) return { pos: [], faces: [] };

  // 2. 三角形法线 / 重心
  const normals: THREE.Vector3[] = [];
  const centers: THREE.Vector3[] = [];
  for (const [a, b, c] of tris) {
    const pa = vectorAt(positions, a);
    const pb = vectorAt(positions, b);
    const pc = vectorAt(positions, c);
    const n = new THREE.Vector3().subVectors(pb, pa).cross(new THREE.Vector3().subVectors(pc, pa));
    const len = n.length();
    if (len < 1e-14) {
      normals.push(new THREE.Vector3(0, 1, 0));
      centers.push(pa);
      continue;
    }
    normals.push(n.multiplyScalar(1 / len));
    centers.push(pa.clone().add(pb).add(pc).multiplyScalar(1 / 3));
  }

  // 3. 共边三角形之间的共面并查集
  const parent = new Int32Array(tris.length);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r]!;
    while (parent[i] !== r) {
      const next = parent[i]!;
      parent[i] = r;
      i = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const byEdge = new Map<string, number[]>();
  for (let t = 0; t < tris.length; t++) {
    const tri = tris[t]!;
    for (let k = 0; k < 3; k++) {
      const a = tri[k]!;
      const b = tri[(k + 1) % 3]!;
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const list = byEdge.get(key);
      if (list) list.push(t);
      else byEdge.set(key, [t]);
    }
  }
  for (const list of byEdge.values()) {
    if (list.length !== 2) continue;
    const [t1, t2] = list as [number, number];
    if (normals[t1]!.dot(normals[t2]!) < dotTol) continue;
    const offset = new THREE.Vector3().subVectors(centers[t2]!, centers[t1]!).dot(normals[t1]!);
    if (Math.abs(offset) > planeTol) continue;
    union(t1, t2);
  }

  // 4. 每组：取边界环；单环 → 多边形，否则保留三角形
  const groups = new Map<number, number[]>();
  for (let t = 0; t < tris.length; t++) {
    const r = find(t);
    const g = groups.get(r);
    if (g) g.push(t);
    else groups.set(r, [t]);
  }

  const faces: number[][] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      faces.push([...tris[group[0]!]!]);
      continue;
    }
    const count = new Map<string, number>();
    const dirByKey = new Map<string, { a: number; b: number }>();
    for (const t of group) {
      const tri = tris[t]!;
      for (let k = 0; k < 3; k++) {
        const a = tri[k]!;
        const b = tri[(k + 1) % 3]!;
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        count.set(key, (count.get(key) ?? 0) + 1);
        dirByKey.set(`${a},${b}`, { a, b });
      }
    }
    const boundary: { a: number; b: number }[] = [];
    for (const edge of dirByKey.values()) {
      const uk = edge.a < edge.b ? `${edge.a}_${edge.b}` : `${edge.b}_${edge.a}`;
      if (count.get(uk) === 1) boundary.push(edge);
    }
    const loop = walkBoundary(boundary);
    if (loop && loop.length >= 3) faces.push(loop);
    else for (const t of group) faces.push([...tris[t]!]);
  }

  return { pos: positions, faces };
}

/** 边界有向边是否恰好构成一个简单环；是则返回顶点顺序。 */
function walkBoundary(boundary: readonly { a: number; b: number }[]): number[] | null {
  if (boundary.length < 3) return null;
  const next = new Map<number, number>();
  for (const e of boundary) {
    if (next.has(e.a)) return null; // 一个顶点两条出边 ⇒ 夹点 / 多个环
    next.set(e.a, e.b);
  }
  const start = boundary[0]!.a;
  const out: number[] = [start];
  let cur = next.get(start);
  for (let guard = 0; guard < boundary.length; guard++) {
    if (cur === undefined) return null;
    if (cur === start) return out.length === boundary.length ? out : null;
    if (out.includes(cur)) return null;
    out.push(cur);
    cur = next.get(cur);
  }
  return null;
}

/* ---------------------------------------------------------------- 线框 */

export interface WireframeOptions {
  /** 线管半径（场景单位）。 */
  thickness: number;
  /** `all` = 全部边；`sharp` = 二面角大于 angleDeg 的边（外加边界边）。 */
  mode: 'all' | 'sharp';
  angleDeg: number;
  /** 保留原表面（玻璃壳 + 线框）。 */
  keepSurface: boolean;
}

/** 每条边一个四棱柱（含端盖）：三角面数 = 边数 × 16。 */
export function wireframeGeometry(
  geo: THREE.BufferGeometry,
  opts: WireframeOptions,
): { geo: THREE.BufferGeometry; ok: boolean } {
  const mesh = halfEdgeFromSoup(geometryToSoup(geo));
  let edges: number[] = [];
  for (let e = 0; e < mesh.edges.length; e++) {
    if (opts.mode === 'all' || edgeAngleDeg(mesh, e) >= opts.angleDeg) edges.push(e);
  }
  // 没有任何锐边时退回全部边：一个空元素不是用户选「锐边」的意思（球面就是这种）
  if (!edges.length && opts.mode === 'sharp') {
    for (let e = 0; e < mesh.edges.length; e++) edges.push(e);
  }
  if (!edges.length) return { geo, ok: true };

  const surfaceTris = opts.keepSurface ? Math.floor((geo.getIndex()?.count ?? geo.getAttribute('position').count) / 3) : 0;
  if (edges.length * 16 + surfaceTris > GEN_MAX_TRIS) return { geo, ok: false };

  const out: number[] = [];
  const r = Math.max(1e-4, opts.thickness);
  for (const e of edges) {
    const [a, b] = edgeVertices(mesh, e);
    tube(out, mesh.vertices[a]!.pos, mesh.vertices[b]!.pos, r);
  }
  const tubeGeo = new THREE.BufferGeometry();
  tubeGeo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  tubeGeo.computeVertexNormals();
  if (!opts.keepSurface) return { geo: tubeGeo, ok: true };

  // 保留表面：把原几何摊成 position + normal 后拼进来
  const base = geo.index ? geo.toNonIndexed() : geo;
  if (!base.getAttribute('normal')) base.computeVertexNormals();
  const basePos = (base.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
  const baseNrm = (base.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
  const tubePos = (tubeGeo.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
  const tubeNrm = (tubeGeo.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
  const pos = new Float32Array(basePos.length + tubePos.length);
  const nrm = new Float32Array(baseNrm.length + tubeNrm.length);
  pos.set(basePos, 0);
  pos.set(tubePos, basePos.length);
  nrm.set(baseNrm, 0);
  nrm.set(tubeNrm, baseNrm.length);
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  tubeGeo.dispose();
  if (base !== geo) base.dispose();
  return { geo: merged, ok: true };
}

/**
 * 一根四棱柱。两端各外扩半个半径，让相邻的管在顶点处**互相咬住** ——
 * 不扩的话，锐角顶点上会露出一圈背景（线框最扎眼的破绽）。
 */
function tube(out: number[], a: THREE.Vector3, b: THREE.Vector3, r: number): void {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  if (len < 1e-9) return;
  dir.multiplyScalar(1 / len);
  const ext = Math.min(r * 0.6, len * 0.45);
  const s = a.clone().addScaledVector(dir, -ext);
  const e = b.clone().addScaledVector(dir, ext);
  const [u, v] = basisFor(dir);
  const sCorner: THREE.Vector3[] = [];
  const eCorner: THREE.Vector3[] = [];
  const radial: THREE.Vector3[] = [];
  for (let k = 0; k < 4; k++) {
    const ang = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const off = u.clone().multiplyScalar(Math.cos(ang) * r).addScaledVector(v, Math.sin(ang) * r);
    // 注意：`normalize()` 是原地改的 —— 先留一份单位向量当外法线，再加偏移
    radial.push(off.clone().normalize());
    sCorner.push(s.clone().add(off));
    eCorner.push(e.clone().add(off));
  }
  for (let k = 0; k < 4; k++) {
    const k2 = (k + 1) % 4;
    // 侧面：两段三角，外法线取两侧径向的平均
    const outward = radial[k]!.clone().add(radial[k2]!).normalize();
    tri(out, sCorner[k]!, sCorner[k2]!, eCorner[k2]!, outward);
    tri(out, sCorner[k]!, eCorner[k2]!, eCorner[k]!, outward);
    // 端盖
    tri(out, s, sCorner[k2]!, sCorner[k]!, dir.clone().negate());
    tri(out, e, eCorner[k]!, eCorner[k2]!, dir);
  }
}

function tri(out: number[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, outward: THREE.Vector3): void {
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (n.dot(outward) < 0) [b, c] = [c, b];
  out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
}

/* ---------------------------------------------------------------- 倒角 */

export interface BevelOptions {
  /** 倒角宽度（沿面内垂直棱的方向）。 */
  width: number;
  /** 只倒二面角大于它的边；0 = 全部内边。 */
  angleDeg: number;
  creaseDeg?: number;
}

/**
 * 单段倒角（chamfer）：每个面沿棱内缩，棱上补一条带，顶点补一块多边形。
 *
 * 不做多段圆角 —— 那需要为每条棱铺弧面并在顶点补球面片，代价与「chamfer 一眼
 * 看出是倒角」的收益不成比例。
 *
 * 放弃条件（返回原几何 + ok:false，调用方按截断提示）：非流形拓扑；面数超预算。
 * 边界边（开放网格的边）不倒 —— 那一侧没有面可以对接。
 */
export function bevelGeometry(
  geo: THREE.BufferGeometry,
  opts: BevelOptions,
): { geo: THREE.BufferGeometry; ok: boolean } {
  const mesh = halfEdgeFromSoup(geometryToSoup(geo));
  if (mesh.nonManifold) return { geo, ok: false };

  let minEdge = Infinity;
  for (let e = 0; e < mesh.edges.length; e++) {
    const [a, b] = edgeVertices(mesh, e);
    minEdge = Math.min(minEdge, mesh.vertices[a]!.pos.distanceTo(mesh.vertices[b]!.pos));
  }
  const beveled = new Uint8Array(mesh.edges.length);
  let count = 0;
  for (let e = 0; e < mesh.edges.length; e++) {
    if (mesh.halfEdges[mesh.edges[e]!]!.twin < 0) continue;
    if (edgeAngleDeg(mesh, e) < opts.angleDeg) continue;
    beveled[e] = 1;
    count += 1;
  }
  if (!count) return { geo, ok: true };

  const w = Math.min(opts.width, 0.45 * (Number.isFinite(minEdge) ? minEdge : opts.width));
  if (w < 1e-6) return { geo, ok: true };

  // 每个面角（半边）的内缩点：两条相邻棱各自内移 w（没倒的边不移），求交点
  const corner = new Array<THREE.Vector3>(mesh.halfEdges.length);
  for (const face of mesh.faces) {
    const n = face.normal;
    for (const h of face.loop) {
      const he = mesh.halfEdges[h]!;
      const prev = mesh.halfEdges[he.prev]!;
      const v = mesh.vertices[he.origin]!.pos;
      const pa = mesh.vertices[prev.origin]!.pos;
      const pb = mesh.vertices[mesh.halfEdges[he.next]!.origin]!.pos;
      const dPrev = new THREE.Vector3().subVectors(v, pa);
      const dNext = new THREE.Vector3().subVectors(pb, v);
      const wPrev = beveled[prev.edge] ? w : 0;
      const wNext = beveled[he.edge] ? w : 0;
      const p1 = pa.clone().addScaledVector(new THREE.Vector3().crossVectors(n, dPrev).normalize(), wPrev);
      const p2 = v.clone().addScaledVector(new THREE.Vector3().crossVectors(n, dNext).normalize(), wNext);
      const denom = new THREE.Vector3().crossVectors(dPrev, dNext).dot(n);
      if (Math.abs(denom) < 1e-9) {
        corner[h] = p1;
        continue;
      }
      const t = new THREE.Vector3().subVectors(p2, p1).cross(dNext).dot(n) / denom;
      const hit = p1.clone().addScaledVector(dPrev, t);
      // 尖角处交点会飞到面外：退回只做一侧的偏移，避免自交
      const reach = 2 * (dPrev.length() + dNext.length());
      corner[h] = hit.distanceTo(v) > reach ? p2 : hit;
    }
  }

  const soup: MeshSoup = { pos: [], faces: [] };
  const indexOf = new Map<string, number>();
  const addPoint = (p: THREE.Vector3): number => {
    const key = `${Math.round(p.x * 1e5)},${Math.round(p.y * 1e5)},${Math.round(p.z * 1e5)}`;
    const hit = indexOf.get(key);
    if (hit !== undefined) return hit;
    const id = soup.pos.length / 3;
    soup.pos.push(p.x, p.y, p.z);
    indexOf.set(key, id);
    return id;
  };

  // 1. 收缩后的面
  for (const face of mesh.faces) {
    const loop = face.loop.map((h) => addPoint(corner[h]!));
    if (new Set(loop).size >= 3) soup.faces.push(loop);
  }

  // 2. 棱上的带
  for (let e = 0; e < mesh.edges.length; e++) {
    if (!beveled[e]) continue;
    const h = mesh.edges[e]!;
    const he = mesh.halfEdges[h]!;
    const twin = mesh.halfEdges[he.twin]!;
    const q = [corner[h]!, corner[he.next]!, corner[he.twin]!, corner[twin.next]!].map(addPoint);
    const out = new THREE.Vector3().addVectors(mesh.faces[he.face]!.normal, mesh.faces[twin.face]!.normal).normalize();
    const a = vectorAt(soup.pos, q[0]!);
    const b = vectorAt(soup.pos, q[1]!);
    const c = vectorAt(soup.pos, q[2]!);
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.dot(out) < 0) q.reverse();
    if (new Set(q).size >= 3) soup.faces.push(q);
  }

  // 3. 顶点上的补片（碰到开放边界的顶点跳过：那里没有闭合的环）
  for (const vertex of mesh.vertices) {
    const incident = vertex.out;
    if (!incident.some((h) => beveled[mesh.halfEdges[h]!.edge])) continue;
    if (incident.some((h) => mesh.halfEdges[h]!.twin < 0)) continue;
    const normal = new THREE.Vector3();
    for (const h of incident) normal.add(mesh.faces[mesh.halfEdges[h]!.face]!.normal);
    if (normal.lengthSq() < 1e-12) continue;
    normal.normalize();
    const [u, wAxis] = basisFor(normal);
    const pts = incident
      .map((h) => ({ p: corner[h]!, a: Math.atan2(corner[h]!.dot(wAxis), corner[h]!.dot(u)) }))
      .sort((p, q) => p.a - q.a)
      .map((x) => x.p)
      .filter((p, i, list) => i === 0 || p.distanceToSquared(list[i - 1]!) > 1e-12);
    if (pts.length < 3) continue;
    const shape = pts.map(addPoint);
    const a = vectorAt(soup.pos, shape[0]!);
    const b = vectorAt(soup.pos, shape[1]!);
    const c = vectorAt(soup.pos, shape[2]!);
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.dot(normal) < 0) shape.reverse();
    soup.faces.push(shape);
  }

  if (soup.faces.length > GEN_MAX_TRIS) return { geo, ok: false };
  return { geo: soupToGeometry(soup, opts.creaseDeg ?? 35), ok: true };
}
