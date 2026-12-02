/**
 * mesh-edit.ts — 可编辑网格的**纯数组操作**（不 import three）。
 *
 * 这些操作改的是文档里的 `pos` / `faces`，所以边界检查、体积上限都在这里做一次；
 * 界面、Agent、导入导出三条路共用。几何构建在 `half-edge.ts`（那边的三角化还要
 * 处理法线与折角）。
 */

import { MESH_MAX_FACES, MESH_MAX_VERTS, type LayoutMesh } from './document';

export interface MeshData {
  pos: number[];
  faces: number[][];
}

/** 面的法线（Newell，任意多边形）。退化面返回 +Y。 */
export function faceNormal(pos: readonly number[], face: readonly number[]): [number, number, number] {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < face.length; i++) {
    const a = face[i]! * 3;
    const b = face[(i + 1) % face.length]! * 3;
    const ax = pos[a]!, ay = pos[a + 1]!, az = pos[a + 2]!;
    const bx = pos[b]!, by = pos[b + 1]!, bz = pos[b + 2]!;
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  const len = Math.hypot(nx, ny, nz);
  return len > 1e-12 ? [nx / len, ny / len, nz / len] : [0, 1, 0];
}

/** 删除面。全部删光会返回 null —— 一个没有面的网格节点没有意义。 */
export function deleteFaces(mesh: MeshData, faceIds: readonly number[]): MeshData | null {
  const drop = new Set(faceIds.filter((f) => Number.isInteger(f) && f >= 0 && f < mesh.faces.length));
  if (!drop.size) return null;
  const faces = mesh.faces.filter((_, i) => !drop.has(i));
  if (!faces.length) return null;
  return { pos: mesh.pos, faces };
}

/** 有向边的无向键。 */
function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

/**
 * 挤出选中面：面沿自身法线抬起、边界长出侧壁，原面被替换成新面。
 *
 * 相邻选中面共享的边不长侧壁（它们是新区域的内部）；共享顶点沿**平均法线**
 * 抬起，保持区域连续。返回 null = 参数退化 / 超出体积上限。
 */
export function extrudeFaces(
  mesh: MeshData,
  faceIds: readonly number[],
  distance: number,
): MeshData | null {
  const selected = [...new Set(faceIds)].filter((f) => Number.isInteger(f) && f >= 0 && f < mesh.faces.length);
  if (!selected.length || !Number.isFinite(distance) || Math.abs(distance) < 1e-6) return null;

  // 每个顶点的平均法线
  const normals = new Map<number, [number, number, number]>();
  for (const f of selected) {
    const n = faceNormal(mesh.pos, mesh.faces[f]!);
    for (const i of mesh.faces[f]!) {
      const acc = normals.get(i);
      if (acc) {
        acc[0] += n[0];
        acc[1] += n[1];
        acc[2] += n[2];
      } else {
        normals.set(i, [n[0], n[1], n[2]]);
      }
    }
  }

  const pos = [...mesh.pos];
  const dup = new Map<number, number>();
  for (const [oldIndex, n] of normals) {
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    dup.set(oldIndex, pos.length / 3);
    pos.push(
      mesh.pos[oldIndex * 3]! + (n[0] / len) * distance,
      mesh.pos[oldIndex * 3 + 1]! + (n[1] / len) * distance,
      mesh.pos[oldIndex * 3 + 2]! + (n[2] / len) * distance,
    );
  }
  if (pos.length / 3 > MESH_MAX_VERTS) return null;

  const drop = new Set(selected);
  const faces = mesh.faces.filter((_, i) => !drop.has(i));

  // 侧壁：选中区域边界上的每条有向边，各长一个四边形
  const dirCount = new Map<string, number>();
  const dirs: { a: number; b: number }[] = [];
  for (const f of selected) {
    const loop = mesh.faces[f]!;
    for (let k = 0; k < loop.length; k++) {
      const a = loop[k]!;
      const b = loop[(k + 1) % loop.length]!;
      dirCount.set(edgeKey(a, b), (dirCount.get(edgeKey(a, b)) ?? 0) + 1);
      dirs.push({ a, b });
    }
  }
  for (const { a, b } of dirs) {
    if ((dirCount.get(edgeKey(a, b)) ?? 0) !== 1) continue;
    const a2 = dup.get(a);
    const b2 = dup.get(b);
    if (a2 === undefined || b2 === undefined) continue;
    faces.push([a, b, b2, a2]);
  }

  // 新面（抬起来的那一层）
  for (const f of selected) {
    faces.push(mesh.faces[f]!.map((i) => dup.get(i)!));
  }

  if (faces.length > MESH_MAX_FACES) return null;
  return { pos, faces };
}

/** 删除选中面涉及但已无人使用的顶点（删面之后清理，避免体积越攒越大）。 */
export function compactMesh(mesh: MeshData): MeshData {
  const used = new Set<number>();
  for (const f of mesh.faces) for (const i of f) used.add(i);
  if (used.size === mesh.pos.length / 3) return mesh;
  const remap = new Int32Array(mesh.pos.length / 3).fill(-1);
  const pos: number[] = [];
  for (let i = 0; i < mesh.pos.length / 3; i++) {
    if (!used.has(i)) continue;
    remap[i] = pos.length / 3;
    pos.push(mesh.pos[i * 3]!, mesh.pos[i * 3 + 1]!, mesh.pos[i * 3 + 2]!);
  }
  const faces = mesh.faces.map((f) => f.map((i) => remap[i]!));
  return { pos, faces };
}

/** 节点 → 纯数据（避免编辑函数碰到文档对象）。 */
export function meshDataOf(node: LayoutMesh): MeshData {
  return { pos: node.pos, faces: node.faces };
}
