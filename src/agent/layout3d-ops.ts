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
  LIGHT_TYPES,
  attachNode,
  countNodes,
  defaultLightSettings,
  detachNode,
  findNode,
  groupNodes,
  isLightType,
  makeBoolean,
  makeGenNode,
  makeLightNode,
  makeShapeNode,
  nodeChildren,
  sanitizeLayoutDoc,
  ungroupNode,
  uniqueName,
  walkNodes,
  type Layout3DDoc,
  type LayoutBoolOp,
  type LayoutCameraSettings,
  type LayoutLightSettings,
  type LayoutLightType,
  type LayoutMaterial,
  type LayoutNode,
  type LayoutSceneSettings,
  type LayoutTransform,
} from '../layout3d/document';
import { SHAPES, isShapeType, mergeShapeParams, shapeDef, type ShapeType } from '../layout3d/primitives';
import { compactMesh, deleteFaces, extrudeFaces, meshDataOf } from '../layout3d/mesh-edit';
import {
  GENERATORS,
  GEN_MAX_PER_SHAPE,
  genDef,
  isGenType,
  mergeGenParams,
} from '../layout3d/generators';

/* ---------------------------------------------------------------- 读 */

export interface LayoutNodeView {
  id: string;
  name: string;
  kind: 'group' | 'shape' | 'bool' | 'gen' | 'mesh' | 'light';
  hidden?: true;
  transform: LayoutTransform;
  /** `shape` / `bool` 才有。 */
  material?: LayoutMaterial;
  /** `light` 才有：类型 + 已夹紧的参数。 */
  light?: LayoutLightSettings;
  /** `shape` 才有：类型 + 已夹紧的参数表。 */
  shape?: { type: string; params: Record<string, number | string> };
  /** `gen` 才有：生成器类型 + 已夹紧的参数表。 */
  gen?: { type: string; params: Record<string, number | string> };
  /** `mesh` 才有：顶点/面数；`full` 时带顶点坐标。 */
  mesh?: { verts: number; faces: number; pos?: number[] };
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
  counts: { nodes: number; meshes: number; generators: number; lights: number };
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
  if (node.kind === 'gen') {
    base.gen = { type: node.gen.type, params: mergeGenParams(node.gen.type, node.gen.params) };
    return base;
  }
  if (node.kind === 'light') {
    base.light = { ...node.light };
    return base;
  }
  if (node.kind === 'mesh') {
    const verts = Math.floor(node.pos.length / 3);
    base.mesh = {
      verts,
      faces: node.faces.length,
      // 顶点坐标只在 full 且网格不大时给：2 万顶点 = 6 万个数字，一次就能把上下文吃光
      ...(full && verts <= 512 ? { pos: [...node.pos] } : {}),
    };
    base.material = node.material;
    return base;
  }
  if (node.kind === 'shape') {
    base.shape = { type: node.shape.type, params: mergeShapeParams(node.shape.type as ShapeType, node.shape.params) };
    base.material = node.material;
    if (node.path) {
      // `full` 时给正文（调用方已经知道它可能很大）；否则只给长度。
      if (full) (base as unknown as { path: string }).path = node.path;
      else base.pathChars = node.path.length;
    }
    const gens = nodeChildren(node);
    if (gens?.length) {
      base.children = depth >= MAX_DEPTH ? [] : gens.map((c) => view(c, depth + 1, full));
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
  let generators = 0;
  let lights = 0;
  walkNodes(doc.nodes, (n) => {
    if (n.kind === 'shape' || n.kind === 'bool' || n.kind === 'mesh') meshes += 1;
    if (n.kind === 'gen') generators += 1;
    if (n.kind === 'light') lights += 1;
  });
  return {
    clipId,
    seed: doc.seed,
    scene: doc.scene,
    camera: doc.camera,
    counts: { nodes: countNodes(doc.nodes), meshes, generators, lights },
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

/** 生成器目录（参数键 + 取值域）。与形状目录同一条纪律：模型只信这张表。 */
export function layoutGeneratorCatalog(): Record<string, { params: Record<string, { type: string; min?: number; max?: number; options?: string[]; default: number | string }> }> {
  const out: Record<string, { params: Record<string, { type: string; min?: number; max?: number; options?: string[]; default: number | string }> }> = {};
  for (const def of GENERATORS) {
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

/**
 * 光源目录（类型 + 字段区间 + 默认值 + 单位）。
 *
 * 与形状 / 生成器目录同一条纪律：**模型只信这张表**。少写「点光强度不是百分比、
 * 按距离平方衰减」，模型会照平行光的量级给 2.4 —— 画面里几乎看不见光。
 */
export function layoutLightCatalog(): {
  types: string[];
  fields: Record<string, { type: string; min?: number; max?: number }>;
  /** 每种灯的全套默认值（**强度量级不同**：点光按距离平方衰减）。 */
  defaults: Record<string, Record<string, number | string>>;
  units: Record<string, string>;
} {
  const defaults: Record<string, Record<string, number | string>> = {};
  for (const t of LIGHT_TYPES) defaults[t] = { ...defaultLightSettings(t) };
  return {
    types: [...LIGHT_TYPES],
    fields: {
      color: { type: 'string' },
      intensity: { type: 'number', min: LIGHT_RANGES.intensity[0], max: LIGHT_RANGES.intensity[1] },
      distance: { type: 'number', min: LIGHT_RANGES.distance[0], max: LIGHT_RANGES.distance[1] },
      decay: { type: 'number', min: LIGHT_RANGES.decay[0], max: LIGHT_RANGES.decay[1] },
      angle: { type: 'number', min: LIGHT_RANGES.angle[0], max: LIGHT_RANGES.angle[1] },
      penumbra: { type: 'number', min: LIGHT_RANGES.penumbra[0], max: LIGHT_RANGES.penumbra[1] },
    },
    defaults,
    units: {
      intensity:
        'absolute light intensity, NOT a percentage. Point/spot fall off with 1/d^2 (decay 2), ' +
        'so they need values roughly an order of magnitude above a directional light; 8 is a ' +
        'normal point light 2-4 units away, 20+ for a large set.',
      distance: 'scene units the light reaches; 0 = no cutoff (point/spot only, ignored by directional).',
      decay: 'falloff exponent (2 = physically correct; 0 = no falloff).',
      angle: 'DEGREES, the half-angle of the spot cone (1..89).',
      penumbra: '0..1 softness of the spot cone edge.',
      direction:
        'point lights only have a position. directional and spot shine along the node LOCAL -Z axis, ' +
        'so `transform.rot` aims them (rotation [0,0,0] points straight down). Lights live at the ' +
        'root or inside groups; the sun/ambient in `scene` stay the global settings.',
    },
  };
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

/** 新增一个元素光源（点 / 平行 / 聚光）。`light` 是参数局部覆盖。 */
export interface LayoutAddLightInput {
  lightType: LayoutLightType;
  name?: string;
  parentId?: string | null;
  position?: [number, number, number];
  rotation?: [number, number, number];
  light?: Partial<LayoutLightSettings>;
}

export type LayoutEditInput =
  | { op: 'add'; add: LayoutAddInput }
  | { op: 'addLight'; addLight: LayoutAddLightInput }
  | {
      op: 'update';
      nodeId: string;
      name?: string;
      hidden?: boolean;
      transform?: Partial<LayoutTransform>;
      material?: Partial<LayoutMaterial>;
      /** `light` 节点才有：参数局部覆盖。 */
      light?: Partial<LayoutLightSettings>;
      params?: Record<string, number | string>;
      path?: string;
    }
  | { op: 'generator'; nodeId: string; genType: string; params?: Record<string, number | string>; name?: string }
  | { op: 'meshMove'; nodeId: string; indices: number[]; delta: [number, number, number] }
  | { op: 'meshExtrude'; nodeId: string; faces: number[]; distance: number }
  | { op: 'meshDelete'; nodeId: string; faces: number[] }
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

/** 光源参数的合法区间（与 `sanitizeLayoutDoc` 同一份，写入口先照它夹）。 */
const LIGHT_RANGES: Record<'intensity' | 'distance' | 'decay' | 'angle' | 'penumbra', [number, number]> = {
  intensity: [0, 200],
  distance: [0, 400],
  decay: [0, 4],
  angle: [1, 89],
  penumbra: [0, 1],
};

const LIGHT_KEYS = new Set(['type', 'color', 'intensity', 'distance', 'decay', 'angle', 'penumbra']);

/**
 * 把一次光源参数补丁写进节点。
 *
 * 拼错键**报错而不是静默忽略**：模型写 `brightness` 时若被丢掉，回执说改好了、
 * 画面没动，它下一轮会怀疑渲染而不怀疑键名（能力清单里那张表就是为此存在的）。
 */
function applyLightPatch(node: { light: LayoutLightSettings; id: string }, patch: Partial<LayoutLightSettings>): void {
  for (const key of Object.keys(patch)) {
    if (!LIGHT_KEYS.has(key)) {
      throw new Error(`light "${node.id}" has no field "${key}" (type | color | intensity | distance | decay | angle | penumbra)`);
    }
  }
  if (patch.type !== undefined) {
    if (!isLightType(patch.type)) throw new Error(`unknown light type "${patch.type}" (point | directional | spot)`);
    node.light.type = patch.type;
  }
  if (patch.color !== undefined) {
    assertHex(patch.color);
    node.light.color = patch.color;
  }
  for (const key of ['intensity', 'distance', 'decay', 'angle', 'penumbra'] as const) {
    const v = patch[key];
    if (v === undefined) continue;
    if (!Number.isFinite(v)) throw new Error(`light.${key} must be a number`);
    const [lo, hi] = LIGHT_RANGES[key];
    node.light[key] = Math.min(hi, Math.max(lo, v));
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
        assertHex(add.material.emissive);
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

    case 'addLight': {
      const add = input.addLight;
      if (!isLightType(add.lightType)) {
        throw new Error(`unknown light type "${add.lightType}" (point | directional | spot)`);
      }
      if (countNodes(doc.nodes) >= LAYOUT_MAX_NODES) throw new Error(`node budget exceeded (${LAYOUT_MAX_NODES})`);
      const node = makeLightNode(add.lightType, add.name);
      node.name = uniqueName(doc.nodes, node.name);
      if (add.position) node.transform.pos = [...add.position];
      if (add.rotation) node.transform.rot = [...add.rotation];
      if (add.light) applyLightPatch(node, add.light);
      const parentId = add.parentId ?? null;
      if (parentId) {
        const parent = findNode(doc.nodes, parentId);
        // 灯只住在根与组里：形状只收生成器，布尔是几何容器（塞进去的灯不会亮）
        if (!parent || parent.kind !== 'group') {
          throw new Error(`light parent "${parentId}" must be a group`);
        }
      }
      attachNode(doc.nodes, node, parentId);
      return { changed: [`addLight:${node.id}`], nodeId: node.id };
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
        if (node.kind === 'gen') throw new Error(`node "${node.id}" is a generator and has no transform`);
        node.transform = { ...node.transform, ...input.transform };
        changed.push('transform');
      }
      if (input.material !== undefined) {
        if (node.kind === 'group') throw new Error(`node "${node.id}" is a group and has no material`);
        if (node.kind === 'gen') throw new Error(`node "${node.id}" is a generator and has no material`);
        // 光源有自己的参数面（`light`），材质那一套对它没有意义。
        if (node.kind === 'light') throw new Error(`node "${node.id}" is a light: patch its light fields instead`);
        assertHex(input.material.color);
        assertHex(input.material.emissive);
        node.material = { ...node.material, ...input.material };
        changed.push('material');
      }
      if (input.light !== undefined) {
        if (node.kind !== 'light') throw new Error(`node "${node.id}" is a ${node.kind}, not a light`);
        applyLightPatch(node, input.light);
        changed.push('light');
      }
      if (input.params !== undefined) {
        if (node.kind === 'gen') {
          const known = new Set((genDef(node.gen.type)?.params ?? []).map((p) => p.key));
          for (const key of Object.keys(input.params)) {
            if (!known.has(key)) throw new Error(`generator "${node.gen.type}" has no param "${key}"`);
          }
          node.gen = {
            type: node.gen.type,
            params: mergeGenParams(node.gen.type, { ...node.gen.params, ...input.params }),
          };
          changed.push('params');
        } else if (node.kind !== 'shape') {
          throw new Error(`node "${node.id}" is not a shape`);
        } else {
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
      }
      if (input.path !== undefined) {
        if (node.kind !== 'shape') throw new Error(`node "${node.id}" is not a shape`);
        node.path = input.path.slice(0, 200_000);
        changed.push('path');
      }
      return { changed, nodeId: node.id };
    }

    case 'generator': {
      const host = findNode(doc.nodes, input.nodeId);
      if (!host) throw new Error(`no node "${input.nodeId}"`);
      if (host.kind !== 'shape') throw new Error(`generators attach to shapes; "${input.nodeId}" is a ${host.kind}`);
      if (!isGenType(input.genType)) {
        throw new Error(`unknown generator type "${input.genType}" (array | twist | frame)`);
      }
      if ((nodeChildren(host)?.length ?? 0) >= GEN_MAX_PER_SHAPE) {
        throw new Error(`shape "${host.id}" already has ${GEN_MAX_PER_SHAPE} generators`);
      }
      if (countNodes(doc.nodes) >= LAYOUT_MAX_NODES) throw new Error(`node budget exceeded (${LAYOUT_MAX_NODES})`);
      const node = makeGenNode(input.genType, { params: input.params, name: input.name });
      node.name = uniqueName(doc.nodes, node.name);
      attachNode(doc.nodes, node, host.id);
      return { changed: [`generator:${node.gen.type}`], nodeId: node.id };
    }

    case 'meshMove': {
      const node = findNode(doc.nodes, input.nodeId);
      if (!node || node.kind !== 'mesh') throw new Error(`node "${input.nodeId}" is not a mesh`);
      if (!input.indices.length) throw new Error('indices must not be empty');
      const d = input.delta;
      if (!d.every((v) => Number.isFinite(v))) throw new Error('delta must be [x,y,z]');
      for (const i of input.indices) {
        if (!Number.isInteger(i) || i < 0 || i * 3 + 2 >= node.pos.length) {
          throw new Error(`vertex index ${i} out of range (verts ${Math.floor(node.pos.length / 3)})`);
        }
        node.pos[i * 3] = (node.pos[i * 3] ?? 0) + d[0];
        node.pos[i * 3 + 1] = (node.pos[i * 3 + 1] ?? 0) + d[1];
        node.pos[i * 3 + 2] = (node.pos[i * 3 + 2] ?? 0) + d[2];
      }
      return { changed: [`meshMove:${input.indices.length}`], nodeId: node.id };
    }

    case 'meshExtrude': {
      const node = findNode(doc.nodes, input.nodeId);
      if (!node || node.kind !== 'mesh') throw new Error(`node "${input.nodeId}" is not a mesh`);
      const next = extrudeFaces(meshDataOf(node), input.faces, input.distance);
      if (!next) throw new Error('extrude failed: pick existing faces and a non-zero distance');
      node.pos = next.pos;
      node.faces = next.faces;
      return { changed: [`meshExtrude:${input.faces.length}`], nodeId: node.id };
    }

    case 'meshDelete': {
      const node = findNode(doc.nodes, input.nodeId);
      if (!node || node.kind !== 'mesh') throw new Error(`node "${input.nodeId}" is not a mesh`);
      const next = deleteFaces(meshDataOf(node), input.faces);
      if (!next) throw new Error('delete failed: at least one face must remain');
      const compact = compactMesh(next);
      node.pos = compact.pos;
      node.faces = compact.faces;
      return { changed: [`meshDelete:${input.faces.length}`], nodeId: node.id };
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
      if (input.nodeIds.some((id) => findNode(doc.nodes, id)?.kind === 'gen')) {
        throw new Error('generators cannot be grouped; select the shapes they belong to');
      }
      const id = groupNodes(doc.nodes, input.nodeIds, input.name);
      if (!id) throw new Error('group needs nodes on the same level');
      return { changed: ['group'], nodeId: id };
    }

    case 'ungroup': {
      const node = findNode(doc.nodes, input.nodeId);
      if (!node || node.kind === 'shape' || node.kind === 'gen') {
        throw new Error(`"${input.nodeId}" is not a group or boolean`);
      }
      const ids = ungroupNode(doc.nodes, input.nodeId);
      return { changed: ['ungroup'], nodeIds: ids };
    }

    case 'boolean': {
      if (input.nodeIds.length < 2) throw new Error('boolean needs at least 2 nodes');
      if (input.nodeIds.some((id) => findNode(doc.nodes, id)?.kind === 'gen')) {
        throw new Error('generators cannot be combined; select the shapes they belong to');
      }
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

function asNumbers(v: unknown): number[] {
  return Array.isArray(v)
    ? v.map((x) => (typeof x === 'number' ? x : Number(x))).filter((x) => Number.isInteger(x) && x >= 0)
    : [];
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
    case 'addLight': {
      const light = asRecord(args.light);
      return {
        op: 'addLight',
        addLight: {
          lightType: String(args.lightType ?? 'point') as LayoutLightType,
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          parentId: typeof args.parentId === 'string' ? args.parentId : null,
          ...(asVec(args.position) ? { position: asVec(args.position)! } : {}),
          ...(asVec(args.rotation) ? { rotation: asVec(args.rotation)! } : {}),
          ...(light ? { light: light as Partial<LayoutLightSettings> } : {}),
        },
      };
    }
    case 'update': {
      const transform = asRecord(args.transform);
      const material = asRecord(args.material);
      const light = asRecord(args.light);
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
        ...(light ? { light: light as Partial<LayoutLightSettings> } : {}),
        ...(params ? { params: params as Record<string, number | string> } : {}),
        ...(typeof args.path === 'string' ? { path: args.path } : {}),
      };
    }
    case 'generator': {
      const params = asRecord(args.params);
      return {
        op: 'generator',
        nodeId: String(args.nodeId ?? ''),
        genType: String(args.genType ?? ''),
        ...(params ? { params: params as Record<string, number | string> } : {}),
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
      };
    }
    case 'meshMove': {
      const indices = asNumbers(args.indices);
      const delta = asVec(args.delta);
      if (!indices.length || !delta) throw new Error('meshMove needs indices and delta [x,y,z]');
      return { op: 'meshMove', nodeId: String(args.nodeId ?? ''), indices, delta };
    }
    case 'meshExtrude': {
      const faces = asNumbers(args.faces);
      const distance = Number(args.distance);
      if (!faces.length || !Number.isFinite(distance)) throw new Error('meshExtrude needs faces and distance');
      return { op: 'meshExtrude', nodeId: String(args.nodeId ?? ''), faces, distance };
    }
    case 'meshDelete': {
      const faces = asNumbers(args.faces);
      if (!faces.length) throw new Error('meshDelete needs faces');
      return { op: 'meshDelete', nodeId: String(args.nodeId ?? ''), faces };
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
