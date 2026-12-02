/**
 * bake.ts — 把参数化元素「烘焙」成可编辑网格（拓扑编辑的唯一入口）。
 *
 * 为什么要烘：改了顶点 / 删了面之后，几何就不再是某个参数的函数。烘焙是**不可逆**
 * 的一步（草稿的历史里还能撤销），所以界面上它是一次右键动作，不在参数滑杆里。
 *
 * 烘焙走的是 `geometryToSoup`（焊点 + 共面合并），于是盒子的 6 个面、柱体的侧面
 * 四边形都回来了 —— 编辑时看到的是「面」，不是 12 个三角形。
 *
 * 本文件 import three，**只能动态加载**（主 bundle 里没有它）。
 */

import {
  MESH_MAX_FACES,
  MESH_MAX_VERTS,
  attachNode,
  childrenOf,
  detachNode,
  findNode,
  findParent,
  makeMeshNode,
  type Layout3DDoc,
  type LayoutMaterial,
  type LayoutNode,
} from './document';
import { GeometryCache, buildNodeGeometry } from './build';
import { geometryToSoup } from './half-edge';

export interface BakeResult {
  ok: boolean;
  nodeId?: string;
  verts?: number;
  faces?: number;
  reason?: 'not-found' | 'not-solid' | 'empty' | 'too-big';
}

/** 可烘焙的节点（组 / 生成器没有自己的表面）。 */
export function canBake(node: LayoutNode | null | undefined): boolean {
  return !!node && (node.kind === 'shape' || node.kind === 'bool' || node.kind === 'mesh');
}

/**
 * 就地替换成网格节点。**保留名称、变换、材质与父容器里的位置** —— 烘焙是一次
 * 「换实现」，不是「换元素」，用户不该看到它跳位置或改名。
 */
export function bakeNode(doc: Layout3DDoc, nodeId: string): BakeResult {
  const node = findNode(doc.nodes, nodeId);
  if (!node) return { ok: false, reason: 'not-found' };
  if (!canBake(node)) return { ok: false, reason: 'not-solid' };

  const cache = new GeometryCache(8);
  try {
    const built = buildNodeGeometry(node, doc.seed, cache);
    if (!built) return { ok: false, reason: 'empty' };
    const soup = geometryToSoup(built.geo);
    if (!soup.faces.length) return { ok: false, reason: 'empty' };
    if (soup.pos.length / 3 > MESH_MAX_VERTS || soup.faces.length > MESH_MAX_FACES) {
      return { ok: false, reason: 'too-big' };
    }

    const parent = findParent(doc.nodes, nodeId);
    const parentId = parent ? parent.id : null;
    const list = childrenOf(doc.nodes, parentId);
    const index = Math.max(0, list.findIndex((n) => n.id === nodeId));
    const material: LayoutMaterial | undefined =
      node.kind === 'shape' || node.kind === 'bool' || node.kind === 'mesh' ? { ...node.material } : undefined;

    detachNode(doc.nodes, nodeId);
    const mesh = makeMeshNode(soup.pos, soup.faces, {
      name: node.name,
      ...(material ? { material } : {}),
    });
    mesh.transform = { ...node.transform };
    if (node.hidden) mesh.hidden = true;
    attachNode(doc.nodes, mesh, parentId, index);
    return { ok: true, nodeId: mesh.id, verts: soup.pos.length / 3, faces: soup.faces.length };
  } finally {
    cache.dispose();
  }
}
