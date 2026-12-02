/**
 * document.ts — 「3D 草稿」的文档模型（存进 `SourceClip.source.doc`）。
 *
 * ## 为什么是**树 + 参数**，而不是一份 three.js 场景的序列化
 *
 * three 的对象图里塞满了运行时状态（几何缓冲、材质编译标记、矩阵脏位）。
 * 序列化它 = 存一堆随时会变旧的东西，而且没有任何一处能回答「这个齿轮有多少齿」
 * —— 那恰恰是检查器和 Agent 唯一想读的。所以文档里只有**参数**，几何每次按参数
 * 重建（`build.ts`），中间那层几何缓存按签名复用。
 *
 * ## 组 / 布尔都是「子节点容器」
 *
 * 两者的差别只在渲染：组是 `THREE.Group`（只影响变换），布尔是把子节点几何
 * 交给 CSG 求值。**编辑上它们是同一件事** —— 都可折叠、都有整体变换。共用
 * `children` 让「展开 / 选中 / 删除 / 改色」只有一套实现。
 *
 * ## 坐标系
 *
 * 世界是 **Y 向上、右手系**（与 three 默认一致）。长度单位没有物理含义
 * （1 = 一个「场景单位」），片段上屏尺寸由 `SourceClip.transform` 决定。
 * 相机 `pos` / `target` 也是这套坐标。
 *
 * 本文件不 import three（它被 `core/schema.ts` 的清洗链用到，见根 AGENTS §3）。
 */

import { tr } from '../i18n/index.svelte';
import type { MessageKey } from '../i18n/locales';
import { mergeShapeParams, shapeDef, type ShapeType } from './primitives';
import {
  mat4Compose,
  mat4Decompose,
  mat4Mul,
  num,
  vec3Of,
  type Vec3,
} from './math';

/**
 * 节点 id。
 *
 * **刻意不复用 `core/schema.ts::newId`**：`schema.ts` 要 import 本文件做清洗，
 * 反过来 import 它就会成环（v1 迁移的注释里记过这个坑）。RNG 不是这个模块的
 * 职责，六行重复比一条脆的循环依赖便宜。
 */
function id(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx'.replace(/x/g, () => ((Math.random() * 16) | 0).toString(16)) +
    String(Date.now()).slice(-8);
}

export const LAYOUT_DOC_VERSION = 1;

/** 单份草稿的节点上限。它不是审美限制，是「一次重建别把主线程占住」的上限。 */
export const LAYOUT_MAX_NODES = 400;

export interface LayoutMaterial {
  /** `#rrggbb`（与工程里其它颜色同一口径）。 */
  color: string;
  opacity: number;
  metalness: number;
  roughness: number;
}

export interface LayoutTransform {
  pos: Vec3;
  /** 欧拉角（度，XYZ 序）—— 与检查器里的三个输入框逐字对应。 */
  rot: Vec3;
  scl: Vec3;
}

export interface LayoutNodeBase {
  id: string;
  name: string;
  /** `true` = 不渲染（仍在树里，仍可选中）。缺省字段，与 `ClipBase.hidden` 同一风格。 */
  hidden?: true;
  transform: LayoutTransform;
}

export interface LayoutGroup extends LayoutNodeBase {
  kind: 'group';
  children: LayoutNode[];
}

export interface LayoutShape extends LayoutNodeBase {
  kind: 'shape';
  /**
   * 挤出的轮廓（SVG path `d`，Y **向下**的 SVG 坐标）。
   * 只有 `extrude` / `text3d` 用；3D 文本在创建时就把字转成了轮廓存进来
   * （渲染侧不认字体，见 `codegen`/`geometry` 的注释）。
   */
  path?: string;
  shape: { type: ShapeType; params: Record<string, number | string> };
  material: LayoutMaterial;
}

export type LayoutBoolOp = 'union' | 'subtract' | 'intersect' | 'xor';

export interface LayoutBool extends LayoutNodeBase {
  kind: 'bool';
  op: LayoutBoolOp;
  /** ≥2 个子节点；`subtract` 是「第一个减其余」。 */
  children: LayoutNode[];
  material: LayoutMaterial;
}

export type LayoutNode = LayoutGroup | LayoutShape | LayoutBool;

export interface LayoutSceneSettings {
  /** 天空（= 渲染背景）颜色。 */
  sky: string;
  /**
   * 透明背景。`true` 时天空色只当作**编辑器里的底板**，片段出图带 alpha ——
   * 这样 3D 草图能叠在视频/图片上面。缺省字段（与 `hidden` 同一风格）。
   */
  transparent?: true;
  /** 太阳：方位角 / 高度角（度），强度（0 = 关灯）。 */
  sun: { az: number; elev: number; intensity: number };
  /** 环境光（0..3）。白模全靠这两盏灯出体积。 */
  ambient: number;
}

export interface LayoutCameraSettings {
  pos: Vec3;
  target: Vec3;
  /** 垂直视场角（度，1..160）。 */
  fov: number;
  /** 滚转角（度，绕视线）。0 = 世界上方向在画面里朝上。 */
  roll: number;
  ortho: boolean;
  /** 正交时画面高度（世界单位）；宽度按 aspect 推。 */
  orthoHeight: number;
}

export interface Layout3DDoc {
  version: number;
  /** 程序化几何的种子（岩石 / 地形 / 晶簇）。缺省取工程种子。 */
  seed: number;
  scene: LayoutSceneSettings;
  camera: LayoutCameraSettings;
  nodes: LayoutNode[];
}

/* ------------------------------------------------------------------ 默认值 */

export function defaultTransform(): LayoutTransform {
  return { pos: [0, 0, 0], rot: [0, 0, 0], scl: [1, 1, 1] };
}

export function defaultMaterial(color = '#ced3dc'): LayoutMaterial {
  return { color, opacity: 1, metalness: 0.05, roughness: 0.55 };
}

export function createLayoutDoc(seed = 0): Layout3DDoc {
  return {
    version: LAYOUT_DOC_VERSION,
    seed: seed >>> 0,
    scene: { sky: '#12141a', sun: { az: 42, elev: 52, intensity: 2.4 }, ambient: 0.7 },
    camera: {
      pos: [6.4, 4.6, 7.6],
      target: [0, 0.9, 0],
      fov: 45,
      roll: 0,
      ortho: false,
      orthoHeight: 9,
    },
    nodes: [],
  };
}

/* -------------------------------------------------------------- 树操作 */

/** 深度优先遍历（父在子前）。`fn` 返回 `false` 时不再进入该节点的子树。 */
export function walkNodes(
  nodes: readonly LayoutNode[],
  fn: (node: LayoutNode, parent: LayoutNode | null) => boolean | void,
  parent: LayoutNode | null = null,
): void {
  for (const n of nodes) {
    if (fn(n, parent) === false) continue;
    if (n.kind !== 'shape') walkNodes(n.children, fn, n);
  }
}

export function collectIds(nodes: readonly LayoutNode[]): string[] {
  const out: string[] = [];
  walkNodes(nodes, (n) => {
    out.push(n.id);
  });
  return out;
}

export function findNode(nodes: readonly LayoutNode[], id: string): LayoutNode | null {
  let hit: LayoutNode | null = null;
  walkNodes(nodes, (n) => {
    if (hit) return false;
    if (n.id === id) {
      hit = n;
      return false;
    }
    return true;
  });
  return hit;
}

export function findParent(nodes: readonly LayoutNode[], id: string): LayoutNode | null {
  let hit: LayoutNode | null = null;
  walkNodes(nodes, (n, parent) => {
    if (hit) return false;
    if (n.id === id) {
      hit = parent;
      return false;
    }
    return true;
  });
  return hit;
}

/** 从根到该节点的祖先链（不含自己）。用于「选中时自动展开路径」。 */
export function ancestorIds(nodes: readonly LayoutNode[], id: string): string[] {
  const out: string[] = [];
  const visit = (list: readonly LayoutNode[], trail: string[]): boolean => {
    for (const n of list) {
      if (n.id === id) {
        out.push(...trail);
        return true;
      }
      if (n.kind !== 'shape' && visit(n.children, [...trail, n.id])) return true;
    }
    return false;
  };
  visit(nodes, []);
  return out;
}

/** 容器节点的子列表（根也是一「容器」）。 */
export function childrenOf(nodes: LayoutNode[], parentId: string | null): LayoutNode[] {
  if (parentId === null) return nodes;
  const p = findNode(nodes, parentId);
  return p && p.kind !== 'shape' ? p.children : nodes;
}

/** 把节点从树里摘下来（返回被摘掉的那个）。 */
export function detachNode(nodes: LayoutNode[], id: string): LayoutNode | null {
  const visit = (list: LayoutNode[]): LayoutNode | null => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      if (n.id === id) {
        list.splice(i, 1);
        return n;
      }
      if (n.kind !== 'shape') {
        const hit = visit(n.children);
        if (hit) return hit;
      }
    }
    return null;
  };
  return visit(nodes);
}

/** 插入到某个容器的指定位置（`parentId=null` = 根）。 */
export function attachNode(
  nodes: LayoutNode[],
  node: LayoutNode,
  parentId: string | null,
  index?: number,
): void {
  const list = childrenOf(nodes, parentId);
  const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, index));
  list.splice(at, 0, node);
}

/**
 * 一个可用的名字（"立方体" → "立方体 2" → "立方体 3"）。
 *
 * 追加序号之前先**剥掉已有的尾号**：否则复制副本会得到「立方体 2 2 2 2」，
 * 连着复制六七次就成了段子（用户实测报过）。
 */
export function uniqueName(nodes: readonly LayoutNode[], base: string): string {
  const taken = new Set<string>();
  walkNodes(nodes, (n) => {
    taken.add(n.name);
  });
  const stem = base.replace(/\s+\d+$/, '') || base;
  if (!taken.has(stem)) return stem;
  for (let i = 2; i < 999; i++) {
    const candidate = `${stem} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${stem} ${Date.now() % 1000}`;
}

/* ------------------------------------------------------- 创建 / 分组 / 布尔 */

export function makeShapeNode(
  type: ShapeType,
  opts: { name?: string; path?: string; params?: Record<string, number | string> } = {},
): LayoutShape {
  const label = opts.name ?? tr(shapeDef(type)?.labelKey ?? 'l3d.shape.box');
  return {
    kind: 'shape',
    id: id(),
    name: label,
    transform: defaultTransform(),
    shape: { type, params: mergeShapeParams(type, opts.params) },
    material: defaultMaterial(),
    ...(opts.path ? { path: opts.path } : {}),
  };
}

/**
 * 把选中的节点包进一个组。
 *
 * **要求同层级**：跨层分组要么改世界变换（孩子会跳），要么把父链一起搬
 * （用户没选的东西跟着动）。SketchUp 的做法是只允许在当前上下文里编组，
 * 这里照抄 —— 判据在 `commonParent`，不满足时返回 `null`，界面把菜单项置灰。
 */
export function groupNodes(nodes: LayoutNode[], ids: readonly string[], name?: string): string | null {
  const parent = commonParent(nodes, ids);
  if (parent === undefined) return null;
  const list = childrenOf(nodes, parent);
  const picked: LayoutNode[] = [];
  for (const id of ids) {
    const n = detachNode(nodes, id);
    if (n) picked.push(n);
  }
  if (picked.length === 0) return null;
  // 顺序按原列表还原：先摘后插会打乱 z 序，而树里的顺序是用户唯一能看见的次序。
  const ordered = list.filter((n) => picked.includes(n));
  const rest = picked.filter((n) => !ordered.includes(n));
  const group: LayoutGroup = {
    kind: 'group',
    id: id(),
    name: uniqueName(nodes, name ?? tr('l3d.node.group')),
    transform: defaultTransform(),
    children: [...ordered, ...rest],
  };
  attachNode(nodes, group, parent);
  return group.id;
}

/**
 * 解除组合：把孩子折回父空间（容器的变换乘进每个孩子）。
 *
 * **布尔也算容器**：它的结果是一个「组合」，用户对它的期待与组一样 ——
 * 解除之后拿回原来的元素。差别只在渲染（布尔是 CSG 求值），不在编辑。
 */
export function ungroupNode(nodes: LayoutNode[], id: string): string[] {
  const group = findNode(nodes, id);
  if (!group || group.kind === 'shape') return [];
  const parent = findParent(nodes, id);
  const parentId = parent ? parent.id : null;
  const gm = mat4Compose(group.transform.pos, group.transform.rot, group.transform.scl);
  detachNode(nodes, id);
  const ids: string[] = [];
  for (const child of group.children) {
    const cm = mat4Compose(child.transform.pos, child.transform.rot, child.transform.scl);
    const d = mat4Decompose(mat4Mul(gm, cm));
    child.transform = { pos: d.pos, rot: d.rot, scl: d.scl };
    if (group.hidden) child.hidden = true;
    attachNode(nodes, child, parentId);
    ids.push(child.id);
  }
  return ids;
}

/**
 * 把选中的节点合成一个布尔。
 *
 * 与分组同样要求同层级，理由相同；额外一条：**节点数 ≥2**（一个元素的「并集」
 * 没有意义，而它会让检查器里出现一个永远只有一项的布尔）。
 */
export function makeBoolean(
  nodes: LayoutNode[],
  ids: readonly string[],
  op: LayoutBoolOp,
): string | null {
  if (ids.length < 2) return null;
  const parent = commonParent(nodes, ids);
  if (parent === undefined) return null;
  const list = childrenOf(nodes, parent);
  const picked: LayoutNode[] = [];
  for (const id of ids) {
    const n = detachNode(nodes, id);
    if (n) picked.push(n);
  }
  if (picked.length < 2) return null;
  const ordered = list.filter((n) => picked.includes(n));
  const rest = picked.filter((n) => !ordered.includes(n));
  const first = ordered[0] ?? rest[0]!;
  const node: LayoutBool = {
    kind: 'bool',
    id: id(),
    name: uniqueName(nodes, tr(`l3d.bool.${op}` as MessageKey)),
    transform: defaultTransform(),
    op,
    children: [...ordered, ...rest],
    // 材质取第一个孩子的：布尔结果的表面看起来就像「从第一个形状上切下来的」，
    // 这也是用户对「先选的那个」的预期。
    material: first.kind === 'group' ? defaultMaterial() : { ...first.material },
  };
  attachNode(nodes, node, parent);
  return node.id;
}

/** 选中的节点是否同层级（`undefined` = 混层）。 */
export function commonParent(
  nodes: readonly LayoutNode[],
  ids: readonly string[],
): string | null | undefined {
  if (ids.length === 0) return undefined;
  let parent: string | null | undefined;
  for (const id of ids) {
    const p = findParent(nodes, id);
    const pid = p ? p.id : null;
    if (parent === undefined) parent = pid;
    else if (parent !== pid) return undefined;
  }
  return parent;
}

/** 深拷贝一批节点并换新 id（复制 / 粘贴）。 */
export function cloneNodes(nodes: readonly LayoutNode[]): LayoutNode[] {
  return nodes.map((n) => {
    const copy = structuredClone(n) as LayoutNode;
    const reid = (node: LayoutNode): void => {
      node.id = id();
      if (node.kind !== 'shape') node.children.forEach(reid);
    };
    reid(copy);
    return copy;
  });
}

/**
 * 给**界面**用的节点副本（浅层逐对象拷一份，不碰 `path` 字符串）。
 *
 * 存在的理由只有一条：`ProjectStore` 是**原地改**的，`doc.nodes` 的引用在一次
 * 提交前后完全相同，而 Svelte 的 `$derived` 靠 `===` 判等决定要不要向模板传播
 * —— 于是「加了三个元素，树里还是空的」。`Inspector.svelte` 那边的注释记着
 * 同一件事（它拷的是整条片段）。
 *
 * 不 deep clone：`path` 可能有几十万字符，而它在界面里只作为整体存在。
 */
export function cloneNodesForView(nodes: readonly LayoutNode[]): LayoutNode[] {
  return nodes.map((n) => {
    const base = {
      id: n.id,
      name: n.name,
      transform: { pos: [...n.transform.pos] as Vec3, rot: [...n.transform.rot] as Vec3, scl: [...n.transform.scl] as Vec3 },
      ...(n.hidden ? { hidden: true as const } : {}),
    };
    if (n.kind === 'group') {
      return { ...base, kind: 'group', children: cloneNodesForView(n.children) } as LayoutNode;
    }
    if (n.kind === 'bool') {
      return {
        ...base,
        kind: 'bool',
        op: n.op,
        children: cloneNodesForView(n.children),
        material: { ...n.material },
      } as LayoutNode;
    }
    return {
      ...base,
      kind: 'shape',
      shape: { type: n.shape.type, params: { ...n.shape.params } },
      material: { ...n.material },
      ...(n.path ? { path: n.path } : {}),
    } as LayoutNode;
  });
}

/** 节点总数（含组内）。 */
export function countNodes(nodes: readonly LayoutNode[]): number {
  let n = 0;
  walkNodes(nodes, () => {
    n += 1;
  });
  return n;
}

/* ------------------------------------------------------------------ 清洗 */

const HEX = /^#[0-9a-fA-F]{6}$/;

function sanitizeMaterial(raw: unknown, fallbackColor = '#ced3dc'): LayoutMaterial {
  const m = (raw ?? {}) as Partial<LayoutMaterial>;
  return {
    color: typeof m.color === 'string' && HEX.test(m.color) ? m.color : fallbackColor,
    opacity: num(m.opacity, 1, 0, 1),
    metalness: num(m.metalness, 0.05, 0, 1),
    roughness: num(m.roughness, 0.55, 0, 1),
  };
}

function sanitizeTransform(raw: unknown): LayoutTransform {
  const t = (raw ?? {}) as Partial<LayoutTransform>;
  return {
    pos: vec3Of(t.pos, [0, 0, 0]),
    rot: vec3Of(t.rot, [0, 0, 0], -3600, 3600),
    // 0 缩放会让几何退化成一个点、法线也全 0（画面里看不出是「缩没了」还是坏了）
    scl: vec3Of(t.scl, [1, 1, 1], 1e-3, 1e3),
  };
}

/**
 * 清洗一份草稿。**坏节点逐条丢弃，文档必须能打开** —— 与段落 / 批注同一条纪律。
 * 被丢弃的情况只有三种：不是对象、kind 不认识、id 重复。
 */
export function sanitizeLayoutDoc(raw: unknown, seedFallback = 0): Layout3DDoc {
  const src = (raw ?? {}) as Record<string, unknown>;
  const base = createLayoutDoc(seedFallback);
  const scene = (src.scene ?? {}) as Partial<LayoutSceneSettings>;
  const sun = (scene.sun ?? {}) as Partial<LayoutSceneSettings['sun']>;
  const cam = (src.camera ?? {}) as Partial<LayoutCameraSettings>;
  const seen = new Set<string>();

  const takeNodes = (list: unknown, depth: number): LayoutNode[] => {
    if (!Array.isArray(list) || depth > 8) return [];
    const out: LayoutNode[] = [];
    for (const item of list) {
      if (out.length >= LAYOUT_MAX_NODES) break;
      const n = item as Partial<LayoutNode> & { kind?: string };
      if (!n || typeof n !== 'object') continue;
      const nid = typeof n.id === 'string' && n.id && !seen.has(n.id) ? n.id : id();
      if (seen.has(nid)) continue;
      seen.add(nid);
      const name = typeof n.name === 'string' && n.name ? n.name.slice(0, 64) : tr('l3d.node.element');
      const transform = sanitizeTransform(n.transform);
      if (n.kind === 'group') {
        out.push({ kind: 'group', id: nid, name, transform, children: takeNodes((n as LayoutGroup).children, depth + 1), ...(n.hidden === true ? { hidden: true as const } : {}) });
      } else if (n.kind === 'bool') {
        const kids = takeNodes((n as LayoutBool).children, depth + 1);
        if (kids.length < 2) {
          // 布尔退化成它的孩子（一项的布尔没有意义，丢掉整棵子树等于删用户的画面）
          out.push(...kids);
          continue;
        }
        const op = n.op === 'subtract' || n.op === 'intersect' || n.op === 'xor' ? n.op : 'union';
        out.push({
          kind: 'bool',
          id: nid,
          name,
          transform,
          op,
          children: kids,
          material: sanitizeMaterial((n as LayoutBool).material),
          ...(n.hidden === true ? { hidden: true as const } : {}),
        });
      } else if (n.kind === 'shape') {
        const shape = (n as LayoutShape).shape;
        const type = typeof shape?.type === 'string' && shapeDef(shape.type) ? (shape.type as ShapeType) : 'box';
        const path = typeof (n as LayoutShape).path === 'string' ? (n as LayoutShape).path!.slice(0, 200_000) : undefined;
        out.push({
          kind: 'shape',
          id: nid,
          name,
          transform,
          shape: { type, params: mergeShapeParams(type, shape?.params) },
          material: sanitizeMaterial((n as LayoutShape).material),
          ...(path ? { path } : {}),
          ...(n.hidden === true ? { hidden: true as const } : {}),
        });
      }
    }
    return out;
  };

  return {
    version: LAYOUT_DOC_VERSION,
    seed: num(src.seed, seedFallback, 0, 0xffffffff),
    scene: {
      sky: typeof scene.sky === 'string' && HEX.test(scene.sky) ? scene.sky : base.scene.sky,
      ...(scene.transparent === true ? { transparent: true as const } : {}),
      sun: {
        az: num(sun.az, base.scene.sun.az, -180, 180),
        elev: num(sun.elev, base.scene.sun.elev, -90, 90),
        intensity: num(sun.intensity, base.scene.sun.intensity, 0, 10),
      },
      ambient: num(scene.ambient, base.scene.ambient, 0, 3),
    },
    camera: {
      pos: vec3Of(cam.pos, base.camera.pos, -1e3, 1e3),
      target: vec3Of(cam.target, base.camera.target, -1e3, 1e3),
      fov: num(cam.fov, base.camera.fov, 1, 160),
      roll: num(cam.roll, 0, -180, 180),
      ortho: cam.ortho === true,
      orthoHeight: num(cam.orthoHeight, base.camera.orthoHeight, 0.05, 400),
    },
    nodes: takeNodes(src.nodes, 0),
  };
}
