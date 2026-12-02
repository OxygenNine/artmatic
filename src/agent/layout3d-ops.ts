/**
 * layout3d-ops.ts — 3D 草稿的**纯操作层**：读成视图、按 op 改文档。
 *
 * 为什么不写在控制平面里：那边每一行都要注入 store / renderer，测不动。
 * 这里只吃 `Layout3DDoc`，脏活（撤销、脏标记、越界校验）留在调用点。
 *
 * 读视图一律**去掉形状的 `path` 正文**（只给字符数）：一段挤出文字可以有 20 万
 * 字符，塞进工具结果会把上下文一次吃掉。要正文走 `layout3d_read` 的 `detail:'full'`。
 */

import {
  LAYOUT_MAX_NODES,
  attachNode,
  countNodes,
  detachNode,
  findNode,
  groupNodes,
  makeBoolean,
  makeShapeNode,
  sanitizeLayoutDoc,
  ungroupNode,
  walkNodes,
  type Layout3DDoc,
  type LayoutBoolOp,
  type LayoutCameraSettings,
  type LayoutMaterial,
  type LayoutNode,
  type LayoutSceneSettings,
  type LayoutTransform,
} from '../layout3d/document';
import { SHAPES, isShapeType, mergeShapeParams, shapeDef, type ShapeType } from '../layout3d/primitives';

/* ---------------------------------------------------------------- 读 */

export interface LayoutNodeView {
  id: string;
  name: string;
  kind: 'group' | 'shape' | 'bool';
  hidden?: true;
  transform: LayoutTransform;
  /** `shape` / `bool` 才有。 */
  material?: LayoutMaterial;
  /** `shape` 才有：类型 + 已夹紧的参数表。 */
  shape?: { type: string; params: Record<string, number | string> };
  /** `shape` 的轮廓字符数（正文不给，见文件头）。 */
  pathChars?: number;
  /** `bool` 才有。 */
  boolOp?: LayoutBoolOp;
  children?: LayoutNodeView[];
}

export interface LayoutReadView {
  clipId: string;
  seed: number;
  scene: LayoutSceneSettings;
  camera: LayoutCameraSettings;
  counts: { nodes: number; meshes: number };
  nodes: LayoutNodeView[];
}

const MAX_DEPTH = 6;

function view(node: LayoutNode, depth: number, full: boolean): LayoutNodeView {
  const base: LayoutNodeView = {
    id: node.id,
    name: node.name,
    kind: node.kind,
    transform: node.transform,
    ...(node.hidden ? { hidden: true as const } : {}),
  };
  if (node.kind === 'shape') {
    base.shape = { type: node.shape.type, params: mergeShapeParams(node.shape.type as ShapeType, node.shape.params) };
    base.material = node.material;
    if (node.path) {
      // `full` 时给正文（调用方已经知道它可能很大）；否则只给长度。
      if (full) (base as unknown as { path: string }).path = node.path;
      else base.pathChars = node.path.length;
    }
    return base;
  }
  if (node.kind === 'bool') {
    base.boolOp = node.op;
    base.material = node.material;
  }
  base.children = depth >= MAX_DEPTH ? [] : node.children.map((c) => view(c, depth + 1, full));
  return base;
}

export function layoutReadView(clipId: string, doc: Layout3DDoc, full = false): LayoutReadView {
  let meshes = 0;
  walkNodes(doc.nodes, (n) => {
    if (n.kind !== 'group') meshes += 1;
  });
  return {
    clipId,
    seed: doc.seed,
    scene: doc.scene,
    camera: doc.camera,
    counts: { nodes: countNodes(doc.nodes), meshes },
    nodes: doc.nodes.map((n) => view(n, 0, full)),
  };
}

/** 形状目录（参数键 + 取值域）。模型只信这张表，所以它必须从目录派生。 */
export function layoutShapeCatalog(): Record<string, { params: Record<string, { type: string; min?: number; max?: number; options?: string[]; default: number | string }> }> {
  const out: Record<string, { params: Record<string, { type: string; min?: number; max?: number; options?: string[]; default: number | string }> }> = {};
  for (const def of SHAPES) {
    const params: Record<string, { type: string; min?: number; max?: number; options?: string[]; default: number | string }> = {};
    for (const p of def.params) {
      params[p.key] = {
        type: p.kind,
        ...(p.min !== undefined ? { min: p.min } : {}),
        ...(p.max !== undefined ? { max: p.max } : {}),
        ...(p.options ? { options: p.options.map((o) => o.value) } : {}),
        default: p.default,
      };
    }
    out[def.type] = { params };
  }
  return out;
}

/* ---------------------------------------------------------------- 写 */

export interface LayoutAddInput {
  type: string;
  params?: Record<string, number | string>;
  path?: string;
  name?: string;
  parentId?: string | null;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  material?: Partial<LayoutMaterial>;
}

export type LayoutEditInput =
  | { op: 'add'; add: LayoutAddInput }
  | {
      op: 'update';
      nodeId: string;
      name?: string;
      hidden?: boolean;
      transform?: Partial<LayoutTransform>;
      material?: Partial<LayoutMaterial>;
      params?: Record<string, number | string>;
      path?: string;
    }
  | { op: 'remove'; nodeIds: string[] }
  | { op: 'group'; nodeIds: string[]; name?: string }
  | { op: 'ungroup'; nodeId: string }
  | { op: 'boolean'; nodeIds: string[]; boolOp: LayoutBoolOp }
  | { op: 'camera'; patch: Partial<LayoutCameraSettings> }
  | { op: 'scene'; patch: Partial<LayoutSceneSettings> }
  | { op: 'replace'; doc: unknown };

/**
 * 颜色必须是 `#rrggbb`（或 3 位）。
 *
 * 主题引用（`@accent1`）在这里是**错**的：3D 材质不是配色方案的一部分，
 * 存进去之后渲染侧只会得到一个白色（three 的 `Color` 解析失败不抛错）。
 */
function assertHex(color: string | undefined): void {
  if (color === undefined) return;
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) {
    throw new Error(`material.color must be #rrggbb, got "${color}"`);
  }
}

export interface LayoutEditResult {
  /** 这一笔实际改了什么（回执里给人看）。 */
  changed: string[];
  /** 新建的节点 id / 分组结果。 */
  nodeId?: string;
  nodeIds?: string[];
}

/**
 * 在**已经拿到的那份文档**上应用一次编辑（调用方负责把它放进 store 的事务里）。
 *
 * 失败一律抛 `Error`（调用方包成 `ControlFailure('invalid-argument')`）：
 * 静默忽略是这里最坏的形态 —— 模型会以为场景已经改好了。
 */
export function applyLayoutEdit(doc: Layout3DDoc, input: LayoutEditInput): LayoutEditResult {
  switch (input.op) {
    case 'add': {
      const add = input.add;
      if (!isShapeType(add.type)) throw new Error(`unknown shape type "${add.type}"`);
      if (countNodes(doc.nodes) >= LAYOUT_MAX_NODES) throw new Error(`node budget exceeded (${LAYOUT_MAX_NODES})`);
      const node = makeShapeNode(add.type, { params: add.params, path: add.path, name: add.name });
      if (add.position) node.transform.pos = [...add.position];
      if (add.rotation) node.transform.rot = [...add.rotation];
      if (add.scale) node.transform.scl = [...add.scale];
      if (add.material) {
        assertHex(add.material.color);
        node.material = { ...node.material, ...add.material };
      }
      const parentId = add.parentId ?? null;
      if (parentId) {
        const parent = findNode(doc.nodes, parentId);
        if (!parent || parent.kind === 'shape') throw new Error(`parent "${parentId}" is not a container`);
      }
      attachNode(doc.nodes, node, parentId);
      return { changed: [`add:${node.id}`], nodeId: node.id };
    }

    case 'update': {
      const node = findNode(doc.nodes, input.nodeId);
      if (!node) throw new Error(`no node "${input.nodeId}"`);
      const changed: string[] = [];
      if (input.name !== undefined) {
        const next = input.name.trim().slice(0, 64);
        if (!next) throw new Error('name must not be empty');
        node.name = next;
        changed.push('name');
      }
      if (input.hidden !== undefined) {
        if (input.hidden) node.hidden = true;
        else delete node.hidden;
        changed.push('hidden');
      }
      if (input.transform) {
        node.transform = { ...node.transform, ...input.transform };
        changed.push('transform');
      }
      if (input.material !== undefined) {
        if (node.kind === 'group') throw new Error(`node "${node.id}" is a group and has no material`);
        assertHex(input.material.color);
        node.material = { ...node.material, ...input.material };
        changed.push('material');
      }
      if (input.params !== undefined) {
        if (node.kind !== 'shape') throw new Error(`node "${node.id}" is not a shape`);
        const def = shapeDef(node.shape.type);
        const known = new Set((def?.params ?? []).map((p) => p.key));
        for (const key of Object.keys(input.params)) {
          if (!known.has(key)) throw new Error(`shape "${node.shape.type}" has no param "${key}"`);
        }
        node.shape = {
          type: node.shape.type,
          params: mergeShapeParams(node.shape.type as ShapeType, { ...node.shape.params, ...input.params }),
        };
        changed.push('params');
      }
      if (input.path !== undefined) {
        if (node.kind !== 'shape') throw new Error(`node "${node.id}" is not a shape`);
        node.path = input.path.slice(0, 200_000);
        changed.push('path');
      }
      return { changed, nodeId: node.id };
    }

    case 'remove': {
      if (!Array.isArray(input.nodeIds) || input.nodeIds.length === 0) throw new Error('nodeIds must not be empty');
      for (const id of input.nodeIds) {
        if (!findNode(doc.nodes, id)) throw new Error(`no node "${id}"`);
      }
      for (const id of input.nodeIds) detachNode(doc.nodes, id);
      return { changed: ['remove'], nodeIds: [...input.nodeIds] };
    }

    case 'group': {
      if (input.nodeIds.length < 2) throw new Error('group needs at least 2 nodes');
      const id = groupNodes(doc.nodes, input.nodeIds, input.name);
      if (!id) throw new Error('group needs nodes on the same level');
      return { changed: ['group'], nodeId: id };
    }

    case 'ungroup': {
      const node = findNode(doc.nodes, input.nodeId);
      if (!node || node.kind === 'shape') throw new Error(`"${input.nodeId}" is not a group or boolean`);
      const ids = ungroupNode(doc.nodes, input.nodeId);
      return { changed: ['ungroup'], nodeIds: ids };
    }

    case 'boolean': {
      if (input.nodeIds.length < 2) throw new Error('boolean needs at least 2 nodes');
      const id = makeBoolean(doc.nodes, input.nodeIds, input.boolOp);
      if (!id) throw new Error('boolean needs nodes on the same level');
      return { changed: [`boolean:${input.boolOp}`], nodeId: id };
    }

    case 'camera':
      doc.camera = { ...doc.camera, ...input.patch };
      return { changed: ['camera'] };

    case 'scene':
      doc.scene = { ...doc.scene, ...input.patch };
      return { changed: ['scene'] };

    case 'replace': {
      const next = sanitizeLayoutDoc(input.doc, doc.seed);
      doc.nodes = next.nodes;
      doc.scene = next.scene;
      doc.camera = next.camera;
      doc.seed = next.seed;
      return { changed: ['replace'] };
    }

    default:
      throw new Error(`unknown op "${String((input as { op?: unknown }).op)}"`);
  }
}

/* ---------------------------------------------------------------- 工具入参 */

type Json = Record<string, unknown>;

function asRecord(v: unknown): Json | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined;
}

function asVec(v: unknown): [number, number, number] | undefined {
  if (!Array.isArray(v) || v.length !== 3) return undefined;
  const out = v.map((x) => (typeof x === 'number' ? x : Number(x)));
  return out.every((x) => Number.isFinite(x)) ? [out[0]!, out[1]!, out[2]!] : undefined;
}

function asStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
}

/**
 * 工具入参 → `LayoutEditInput`。
 *
 * 刻意**逐字段挑**而不是把 args 整个摊进去：那样 `op` 拼错时会静默落进
 * 某个分支的默认值，而模型会以为场景改了。这里挑出来的东西交给
 * `applyLayoutEdit` 再做一次真校验（形状类型 / 参数键 / 层级）。
 */
export function layoutEditFromArgs(args: Json): LayoutEditInput {
  const op = String(args.op ?? '');
  switch (op) {
    case 'add': {
      const material = asRecord(args.material);
      return {
        op: 'add',
        add: {
          type: String(args.type ?? ''),
          ...(asRecord(args.params) ? { params: asRecord(args.params) as Record<string, number | string> } : {}),
          ...(typeof args.path === 'string' ? { path: args.path } : {}),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          parentId: typeof args.parentId === 'string' ? args.parentId : null,
          ...(asVec(args.position) ? { position: asVec(args.position)! } : {}),
          ...(asVec(args.rotation) ? { rotation: asVec(args.rotation)! } : {}),
          ...(asVec(args.scale) ? { scale: asVec(args.scale)! } : {}),
          ...(material ? { material: material as Partial<LayoutMaterial> } : {}),
        },
      };
    }
    case 'update': {
      const transform = asRecord(args.transform);
      const material = asRecord(args.material);
      const params = asRecord(args.params);
      return {
        op: 'update',
        nodeId: String(args.nodeId ?? ''),
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
        ...(typeof args.hidden === 'boolean' ? { hidden: args.hidden } : {}),
        ...(transform
          ? {
              transform: {
                ...(asVec(transform.pos) ? { pos: asVec(transform.pos)! } : {}),
                ...(asVec(transform.rot) ? { rot: asVec(transform.rot)! } : {}),
                ...(asVec(transform.scl) ? { scl: asVec(transform.scl)! } : {}),
              },
            }
          : {}),
        ...(material ? { material: material as Partial<LayoutMaterial> } : {}),
        ...(params ? { params: params as Record<string, number | string> } : {}),
        ...(typeof args.path === 'string' ? { path: args.path } : {}),
      };
    }
    case 'remove':
      return { op: 'remove', nodeIds: asStrings(args.nodeIds) };
    case 'group':
      return {
        op: 'group',
        nodeIds: asStrings(args.nodeIds),
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
      };
    case 'ungroup':
      return { op: 'ungroup', nodeId: String(args.nodeId ?? '') };
    case 'boolean':
      return {
        op: 'boolean',
        nodeIds: asStrings(args.nodeIds),
        boolOp: (['union', 'subtract', 'intersect', 'xor'] as const).find((x) => x === args.boolOp) ?? 'union',
      };
    case 'camera':
      return { op: 'camera', patch: (asRecord(args.patch) ?? {}) as Partial<LayoutCameraSettings> };
    case 'scene':
      return { op: 'scene', patch: (asRecord(args.patch) ?? {}) as Partial<LayoutSceneSettings> };
    case 'replace':
      return { op: 'replace', doc: args.doc };
    default:
      throw new Error(`unknown op "${op}"`);
  }
}
