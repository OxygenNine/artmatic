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
 * 本文件不 import three（`core/schema.ts` 的清洗链要用它）。
 */

import { tr } from '../i18n/index.svelte';
import type { MessageKey } from '../i18n/locales';
import { mergeShapeParams, shapeDef, type ShapeType } from './primitives';
import { parseThemeRef } from '../typography/theme';
import {
  GEN_MAX_PER_SHAPE,
  genDef,
  isGenType,
  mergeGenParams,
  type GenType,
} from './generators';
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

/**
 * 文档版本。3：可编辑网格（`kind:'mesh'`）与半边结构的生成器（倒角 / 线框）。
 * 4：元素式光源（`kind:'light'`，点 / 平行 / 聚光）。
 * 旧版打开新版工程时这些节点会**静默消失**（它的清洗不认），所以抬一版留个记号；
 * 清洗永远写当前版本，不读旧值做迁移。
 */
export const LAYOUT_DOC_VERSION = 4;

/** 单份草稿的节点上限（含生成器）。它不是审美限制，是「一次重建别把主线程占住」的上限。 */
export const LAYOUT_MAX_NODES = 400;

/** 可编辑网格的体积上限（存进 project.json，不是显存预算）。 */
export const MESH_MAX_VERTS = 20_000;
export const MESH_MAX_FACES = 30_000;

export interface LayoutMaterial {
  /** `#rrggbb`（与工程里其它颜色同一口径）。 */
  color: string;
  opacity: number;
  metalness: number;
  roughness: number;
  /** 自发光颜色；`#000000` = 不发光。 */
  emissive: string;
  /** 自发光强度（0..8，three 的 `emissiveIntensity`）。 */
  emissiveIntensity: number;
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
  /**
   * 挂在元素下面的**生成器**（只允许 `kind:'gen'`，清洗时其余全部丢弃）。
   * 顺序即作用顺序：后一个吃前一个的结果。
   */
  children?: LayoutNode[];
}

/**
 * 可编辑网格：参数化形状「烘焙」后的样子（顶点 + 面，参数不再存在）。
 *
 * 存在的理由是拓扑编辑：动顶点 / 删面 / 挤出面之后，几何就不再是某个参数的
 * 函数了。`pos` / `faces` 是**节点局部空间**，索引逆时针朝外。
 */
export interface LayoutMesh extends LayoutNodeBase {
  kind: 'mesh';
  /** 3n 个坐标。 */
  pos: number[];
  /** 每个面 ≥3 个顶点索引。 */
  faces: number[][];
  material: LayoutMaterial;
}

/**
 * 生成器节点：没有自己的变换，只有一组参数。它**只有作为元素的子节点**才有意义
 * （根 / 组 / 布尔下面的会被清洗掉），所以树里的位置就是它的作用对象。
 */
export interface LayoutGen extends LayoutNodeBase {
  kind: 'gen';
  gen: { type: GenType; params: Record<string, number | string> };
}

export type LayoutBoolOp = 'union' | 'subtract' | 'intersect' | 'xor';

export interface LayoutBool extends LayoutNodeBase {
  kind: 'bool';
  op: LayoutBoolOp;
  /** ≥2 个子节点；`subtract` 是「第一个减其余」。 */
  children: LayoutNode[];
  material: LayoutMaterial;
}

/* ---------------------------------------------------------------- 光源 */

export type LayoutLightType = 'point' | 'directional' | 'spot';

/**
 * 元素式光源的参数。
 *
 * 与场景级的太阳 / 环境光（`LayoutSceneSettings`）分工：
 * 太阳与环境光回答「整体氛围」，元素光源回答「这一盏打在哪」——
 * 补光、轮廓光、台灯这类**有位置**的灯只能靠它，太阳的方位角做不到
 * 「从左边这盏灯打过来」（那是方向，不是位置，近处的衰减也就没有了）。
 *
 * 单位与 three 一致（它们会原样变成构造参数）：
 * - `intensity` **不是百分比**：点光 / 聚光在物理衰减下按距离平方掉，同一盏灯
 *   在两倍距离上只剩四分之一。所以点光的常用区间比平行光高一个量级。
 * - `distance` 是**世界单位**（0 = 不截断）；`decay` 是 three 的衰减指数
 *   （2 = 物理正确）。
 * - `angle` 是**度**（聚光锥的半角，内部转弧度）；`penumbra` 是 0..1 的边缘软化。
 *
 * 方向：点光只有位置；平行光与聚光照**本地 -Z**（与相机的「看哪儿」同一约定），
 * 由 `transform.rot` 决定 —— 检查器里转一下元素就能把灯甩向别处。
 */
export interface LayoutLightSettings {
  type: LayoutLightType;
  /** `#rrggbb`。 */
  color: string;
  intensity: number;
  distance: number;
  decay: number;
  /** 聚光半角（度，1..89）。 */
  angle: number;
  /** 聚光边缘软化（0..1）。 */
  penumbra: number;
}

export interface LayoutLight extends LayoutNodeBase {
  kind: 'light';
  light: LayoutLightSettings;
}

export type LayoutNode = LayoutGroup | LayoutShape | LayoutBool | LayoutGen | LayoutMesh | LayoutLight;

export interface LayoutSceneSettings {
  /** 天空（= 渲染背景）颜色。 */
  sky: string;
  /**
   * 透明背景。`true` 时天空色只当作**编辑器里的底板**，片段出图带 alpha ——
   * 这样 3D 草图能叠在视频/图片上面。缺省字段（与 `hidden` 同一风格）。
   */
  transparent?: true;
  /** 太阳：方位角 / 高度角（度），强度（0 = 关灯），颜色。 */
  sun: { az: number; elev: number; intensity: number; color: string };
  /** 环境光强度（0..3）。白模全靠这两盏灯出体积。 */
  ambient: number;
  /** 环境光颜色。天光偏冷、室内偏暖这类整体色调靠它。 */
  ambientColor: string;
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
  return { color, opacity: 1, metalness: 0.05, roughness: 0.55, emissive: '#000000', emissiveIntensity: 1 };
}

/** 元素光源的默认参数。三种灯共用一套字段，用不上的留着不影响（与生成器同风格）。 */
export function defaultLightSettings(type: LayoutLightType = 'point'): LayoutLightSettings {
  return {
    type,
    color: '#ffffff',
    /*
     * 点光在物理衰减（decay 2）下按距离平方掉，所以常用值比平行光高一个量级：
     * 8 在 3 个单位外只剩不到 1。默认值按「照清 2~4 单位外的一个盒子」取。
     */
    intensity: type === 'directional' ? 2.4 : 8,
    distance: type === 'directional' ? 0 : 20,
    decay: 2,
    angle: 30,
    penumbra: 0.35,
  };
}

export const LIGHT_TYPES: readonly LayoutLightType[] = ['point', 'directional', 'spot'];

export function isLightType(v: unknown): v is LayoutLightType {
  return v === 'point' || v === 'directional' || v === 'spot';
}

/** 新建一个元素光源（名字按类型给，调用方负责去重）。 */
export function makeLightNode(type: LayoutLightType, name?: string): LayoutLight {
  return {
    kind: 'light',
    id: id(),
    name: name?.trim() ? name.trim().slice(0, 64) : tr(LIGHT_LABEL_KEYS[type]),
    transform: defaultTransform(),
    light: defaultLightSettings(type),
  };
}

export const LIGHT_LABEL_KEYS: Record<LayoutLightType, MessageKey> = {
  point: 'l3d.light.point',
  directional: 'l3d.light.directional',
  spot: 'l3d.light.spot',
};

export function createLayoutDoc(seed = 0): Layout3DDoc {
  return {
    version: LAYOUT_DOC_VERSION,
    seed: seed >>> 0,
    scene: {
      sky: '#12141a',
      sun: { az: 42, elev: 52, intensity: 2.4, color: '#fff3e0' },
      ambient: 0.7,
      ambientColor: '#ffffff',
    },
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

/**
 * 子列表。组 / 布尔装任意节点；形状**只装生成器**；其余是叶子。
 *
 * 树操作的每一处都必须走它 —— 各处自己写 `kind !== 'shape'` 的形态是
 * 「加了生成器之后，删除 / 选中路径 / 计数三处行为不一致」。
 */
export function nodeChildren(n: LayoutNode): LayoutNode[] | undefined {
  return 'children' in n ? n.children : undefined;
}

/** 深度优先遍历（父在子前）。`fn` 返回 `false` 时不再进入该节点的子树。 */
export function walkNodes(
  nodes: readonly LayoutNode[],
  fn: (node: LayoutNode, parent: LayoutNode | null) => boolean | void,
  parent: LayoutNode | null = null,
): void {
  for (const n of nodes) {
    if (fn(n, parent) === false) continue;
    const kids = nodeChildren(n);
    if (kids?.length) walkNodes(kids, fn, n);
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
      const kids = nodeChildren(n);
      if (kids?.length && visit(kids, [...trail, n.id])) return true;
    }
    return false;
  };
  visit(nodes, []);
  return out;
}

/** 容器节点的子列表（根也是一「容器」）。形状的子列表用来装生成器。 */
export function childrenOf(nodes: LayoutNode[], parentId: string | null): LayoutNode[] {
  if (parentId === null) return nodes;
  const p = findNode(nodes, parentId);
  if (!p) return nodes;
  if (p.kind === 'shape') {
    // 没有任何生成器时也要能接第一个（`undefined` 不是「没有容器」）
    p.children ??= [];
    return p.children;
  }
  // 生成器 / 网格 / 光源不是容器；调用方本不该往它下面塞东西（写错了按根处理，别抛）
  if (p.kind === 'gen' || p.kind === 'mesh' || p.kind === 'light') return nodes;
  return p.children;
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
      const kids = nodeChildren(n);
      if (!kids?.length) continue;
      const hit = visit(kids);
      if (hit) return hit;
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
 * 生成器节点。挂到哪个元素上不在这里决定（`attachNode` 负责），
 * 名称取目录里的默认名。
 */
export function makeGenNode(
  type: GenType,
  opts: { name?: string; params?: Record<string, number | string> } = {},
): LayoutGen {
  const label = opts.name ?? tr(genDef(type)?.labelKey ?? 'l3d.gen.array');
  return {
    kind: 'gen',
    id: id(),
    name: label,
    transform: defaultTransform(),
    gen: { type, params: mergeGenParams(type, opts.params) },
  };
}

/** 可编辑网格节点（烘焙产物 / 面上挤出产物）。 */
export function makeMeshNode(
  pos: readonly number[],
  faces: readonly (readonly number[])[],
  opts: { name?: string; material?: LayoutMaterial } = {},
): LayoutMesh {
  return {
    kind: 'mesh',
    id: id(),
    name: opts.name ?? tr('l3d.node.mesh'),
    transform: defaultTransform(),
    pos: [...pos],
    faces: faces.map((f) => [...f]),
    material: { ...defaultMaterial(), ...opts.material },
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
  // 生成器没有自己的几何，进组之后既画不出东西也没法单独删除
  if (ids.some((id) => findNode(nodes, id)?.kind === 'gen')) return null;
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
  if (!group || group.kind === 'shape' || group.kind === 'gen' || group.kind === 'mesh' || group.kind === 'light') {
    return [];
  }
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
  // 生成器的「并集」没有意义，而且它没有材质可以继承；光源根本不是几何
  if (ids.some((id) => {
    const k = findNode(nodes, id)?.kind;
    return k === 'gen' || k === 'light';
  })) {
    return null;
  }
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
    material:
      first.kind === 'group' || first.kind === 'gen' || first.kind === 'light'
        ? defaultMaterial()
        : { ...first.material },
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
      for (const c of nodeChildren(node) ?? []) reid(c);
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
    if (n.kind === 'gen') {
      return { ...base, kind: 'gen', gen: { type: n.gen.type, params: { ...n.gen.params } } } as LayoutNode;
    }
    if (n.kind === 'mesh') {
      // 顶点/面数组可能上万个数：界面只读 id / 名称，共享引用（不做深拷）
      return { ...base, kind: 'mesh', pos: n.pos, faces: n.faces, material: { ...n.material } } as LayoutNode;
    }
    if (n.kind === 'light') {
      return { ...base, kind: 'light', light: { ...n.light } } as LayoutNode;
    }
    return {
      ...base,
      kind: 'shape',
      shape: { type: n.shape.type, params: { ...n.shape.params } },
      material: { ...n.material },
      ...(n.path ? { path: n.path } : {}),
      ...(n.children?.length ? { children: cloneNodesForView(n.children) } : {}),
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

/** 3D 草稿的颜色既收裸 hex 也收色板引用（渲染栈在 buildStack 里解析引用）。 */
function isLayoutColor(v: unknown): v is string {
  return typeof v === 'string' && (HEX.test(v) || parseThemeRef(v) !== null);
}

function sanitizeMaterial(raw: unknown, fallbackColor = '#ced3dc'): LayoutMaterial {
  const m = (raw ?? {}) as Partial<LayoutMaterial>;
  return {
    color: isLayoutColor(m.color) ? m.color : fallbackColor,
    opacity: num(m.opacity, 1, 0, 1),
    metalness: num(m.metalness, 0.05, 0, 1),
    roughness: num(m.roughness, 0.55, 0, 1),
    emissive: isLayoutColor(m.emissive) ? m.emissive : '#000000',
    emissiveIntensity: num(m.emissiveIntensity, 1, 0, 8),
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
 * 可编辑网格的清洗：坏面逐条丢弃、体积按上限截断。几何数据的容错必须比别的
 * 节点更狠 —— 手改过一半的 JSON 不该让整个工程打不开。
 */
function sanitizeMesh(raw: Partial<LayoutMesh>): { pos: number[]; faces: number[][] } | null {
  const rawPos = Array.isArray(raw.pos) ? raw.pos : [];
  const verts = Math.min(MESH_MAX_VERTS, Math.floor(rawPos.length / 3));
  if (verts < 1) return null;
  const pos: number[] = new Array(verts * 3);
  for (let i = 0; i < verts * 3; i++) {
    const v = rawPos[i];
    pos[i] = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  }
  const faces: number[][] = [];
  const seenFaces = new Set<string>();
  for (const rawFace of Array.isArray(raw.faces) ? raw.faces : []) {
    if (faces.length >= MESH_MAX_FACES) break;
    if (!Array.isArray(rawFace)) continue;
    const loop: number[] = [];
    for (const idx of rawFace) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= verts) {
        loop.length = 0;
        break;
      }
      if (loop.length && loop[loop.length - 1] === idx) continue;
      loop.push(idx);
      if (loop.length > 128) {
        loop.length = 0;
        break;
      }
    }
    if (loop.length > 2 && loop[0] === loop[loop.length - 1]) loop.pop();
    if (loop.length < 3 || new Set(loop).size !== loop.length) continue;
    // 同一个面出现两次 = 一层重合的表面（会闪、也会让法线互相抵消）
    const key = [...loop].sort((a, b) => a - b).join(',');
    if (seenFaces.has(key)) continue;
    seenFaces.add(key);
    faces.push(loop);
  }
  return faces.length ? { pos, faces } : null;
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

  /** 形状下面的生成器。**只收 `kind:'gen'` 且类型认得**，其余静默丢弃。 */
  const takeGens = (list: unknown, depth: number): LayoutNode[] => {
    if (!Array.isArray(list) || depth > 8) return [];
    const out: LayoutNode[] = [];
    for (const item of list) {
      if (out.length >= GEN_MAX_PER_SHAPE) break;
      const g = item as Partial<LayoutGen> & { kind?: string };
      if (!g || typeof g !== 'object' || g.kind !== 'gen') continue;
      const type = typeof g.gen?.type === 'string' ? g.gen.type : '';
      if (!isGenType(type)) continue;
      const gid = typeof g.id === 'string' && g.id && !seen.has(g.id) ? g.id : id();
      if (seen.has(gid)) continue;
      seen.add(gid);
      const name = typeof g.name === 'string' && g.name ? g.name.slice(0, 64) : tr(genDef(type)!.labelKey);
      out.push({
        kind: 'gen',
        id: gid,
        name,
        transform: sanitizeTransform(g.transform),
        gen: { type, params: mergeGenParams(type, g.gen?.params) },
        ...(g.hidden === true ? { hidden: true as const } : {}),
      });
    }
    return out;
  };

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
      } else if (n.kind === 'mesh') {
        const clean = sanitizeMesh(n as Partial<LayoutMesh>);
        if (!clean) continue;
        out.push({
          kind: 'mesh',
          id: nid,
          name,
          transform,
          pos: clean.pos,
          faces: clean.faces,
          material: sanitizeMaterial((n as LayoutMesh).material),
          ...(n.hidden === true ? { hidden: true as const } : {}),
        });
      } else if (n.kind === 'light') {
        const raw = (n as Partial<LayoutLight>).light as Partial<LayoutLightSettings> | undefined;
        const type = isLightType(raw?.type) ? raw!.type : 'point';
        const fallback = defaultLightSettings(type);
        out.push({
          kind: 'light',
          id: nid,
          name,
          transform,
          light: {
            type,
            color: isLayoutColor(raw?.color) ? raw.color : fallback.color,
            intensity: num(raw?.intensity, fallback.intensity, 0, 200),
            distance: num(raw?.distance, fallback.distance, 0, 400),
            decay: num(raw?.decay, fallback.decay, 0, 4),
            angle: num(raw?.angle, fallback.angle, 1, 89),
            penumbra: num(raw?.penumbra, fallback.penumbra, 0, 1),
          },
          ...(n.hidden === true ? { hidden: true as const } : {}),
        });
      } else if (n.kind === 'shape') {
        const shape = (n as LayoutShape).shape;
        const type = typeof shape?.type === 'string' && shapeDef(shape.type) ? (shape.type as ShapeType) : 'box';
        const path = typeof (n as LayoutShape).path === 'string' ? (n as LayoutShape).path!.slice(0, 200_000) : undefined;
        const gens = takeGens((n as LayoutShape).children, depth + 1);
        out.push({
          kind: 'shape',
          id: nid,
          name,
          transform,
          shape: { type, params: mergeShapeParams(type, shape?.params) },
          material: sanitizeMaterial((n as LayoutShape).material),
          ...(path ? { path } : {}),
          ...(gens.length ? { children: gens } : {}),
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
      sky: isLayoutColor(scene.sky) ? scene.sky : base.scene.sky,
      ...(scene.transparent === true ? { transparent: true as const } : {}),
      sun: {
        az: num(sun.az, base.scene.sun.az, -180, 180),
        elev: num(sun.elev, base.scene.sun.elev, -90, 90),
        intensity: num(sun.intensity, base.scene.sun.intensity, 0, 10),
        color: isLayoutColor(sun.color) ? sun.color : base.scene.sun.color,
      },
      ambient: num(scene.ambient, base.scene.ambient, 0, 3),
      ambientColor: isLayoutColor(scene.ambientColor)
        ? scene.ambientColor
        : base.scene.ambientColor,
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
