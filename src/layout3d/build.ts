/**
 * build.ts — 文档 → three 对象树。**编辑视口与片段渲染共用这一份**。
 *
 * ## 为什么两边必须共用
 *
 * 「编辑器里好看、导出的片段不一样」是这个功能最容易出现的失败形态，而且
 * 它只在导出之后才被发现。共用一份构建的代价只是把 `style`（默认/无光照/线框）
 * 做成参数 —— 那是**显示开关**，不是场景内容。
 *
 * ## 缓存
 *
 * 几何按「形状参数签名」缓存、材质按「颜色+材质签名」缓存。这两样是重建里
 * 唯一贵的部分：一个 96 段的莫比乌斯带有 1.7k 三角形，每次拖滑杆重建一次
 * 就够让拖动掉帧。缓存的所有权在这里（`dispose()` 才真正释放），**节点不拥有
 * 几何** —— 两个同参数的立方体共用一份。
 *
 * ## 布尔的代价
 *
 * 布尔节点的结果也进缓存，键是整棵子树（op + 每个孩子的形状签名 + 变换）。
 * 拖一个参与布尔的节点 = 一次新的 CSG。面数上限见 `csg.ts::CSG_MAX_TRIS`。
 */

import * as THREE from 'three';
import type {
  Layout3DDoc,
  LayoutLight,
  LayoutLightSettings,
  LayoutMaterial,
  LayoutNode,
  LayoutBool,
  LayoutMesh,
  LayoutShape,
} from './document';
import { nodeChildren } from './document';
import { mergeShapeParams, shapeSignature, type ShapeType } from './primitives';
import { genSignature } from './generators';
import { buildShapeGeometry, type BuiltGeometry, type GenSpec } from './geometry';
import { soupToGeometry } from './half-edge';
import { booleanGeometry } from './csg';
import { shapeDef } from './primitives';
import { hashSeed } from '../core/prng';

export type LayoutStyle = 'default' | 'unlit' | 'wireframe';

export interface LayoutStats {
  meshes: number;
  triangles: number;
  /** 布尔运算有没有被面数上限降级（`false` = 全部算对了）。 */
  booleanOk: boolean;
  /** 有多少个元素因为面数上限被减少生成器份数。 */
  generatorsClipped: number;
}

/** 几何缓存：LRU。**唯一的所有者**，`dispose()` 时统一释放。 */
export class GeometryCache {
  private geo = new Map<string, BuiltGeometry>();
  private mats = new Map<string, THREE.Material>();

  constructor(private readonly limit = 160) {}

  geometry(key: string, make: () => BuiltGeometry): BuiltGeometry {
    const hit = this.geo.get(key);
    if (hit) {
      // 刷新 LRU 次序（Map 保插入序）
      this.geo.delete(key);
      this.geo.set(key, hit);
      return hit;
    }
    const made = make();
    this.geo.set(key, made);
    while (this.geo.size > this.limit) {
      const [oldKey, old] = this.geo.entries().next().value as [string, BuiltGeometry];
      this.geo.delete(oldKey);
      old.geo.dispose();
    }
    return made;
  }

  material(key: string, make: () => THREE.Material): THREE.Material {
    const hit = this.mats.get(key);
    if (hit) return hit;
    const made = make();
    this.mats.set(key, made);
    while (this.mats.size > 64) {
      const [oldKey, old] = this.mats.entries().next().value as [string, THREE.Material];
      this.mats.delete(oldKey);
      old.dispose();
    }
    return made;
  }

  dispose(): void {
    for (const g of this.geo.values()) g.geo.dispose();
    this.geo.clear();
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
  }
}

export interface BuiltLayout {
  root: THREE.Group;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  /** nodeId → 节点自己的对象（组是 Group，形状/布尔是 Mesh）。 */
  objects: Map<string, THREE.Object3D>;
  stats: LayoutStats;
  /** 只丢对象树；几何/材质属于缓存。 */
  dispose(): void;
}

/** 节点级种子：同一个节点在同一个工程里永远是同一种程序化形状。 */
export function nodeSeed(docSeed: number, nodeId: string): number {
  return hashSeed(docSeed, nodeId) >>> 0;
}

/* ---------------------------------------------------------------- 签名 */

/** 滚动哈希（FNV-1a 变体），比 `stableStringify` 便宜一个数量级。 */
class Sig {
  private h = 0x811c9dc5;

  add(v: string | number | boolean): this {
    const s = typeof v === 'number' ? (Number.isFinite(v) ? v.toFixed(4) : 'nan') : String(v);
    for (let i = 0; i < s.length; i++) {
      this.h ^= s.charCodeAt(i);
      this.h = Math.imul(this.h, 0x01000193) >>> 0;
    }
    this.h ^= 0x2c;
    this.h = Math.imul(this.h, 0x01000193) >>> 0;
    return this;
  }

  get value(): string {
    return this.h.toString(16).padStart(8, '0');
  }
}

function addTransform(sig: Sig, n: LayoutNode): void {
  sig.add(n.transform.pos[0]).add(n.transform.pos[1]).add(n.transform.pos[2]);
  sig.add(n.transform.rot[0]).add(n.transform.rot[1]).add(n.transform.rot[2]);
  sig.add(n.transform.scl[0]).add(n.transform.scl[1]).add(n.transform.scl[2]);
}

function addMaterial(sig: Sig, m: LayoutMaterial): void {
  sig.add(m.color).add(m.opacity).add(m.metalness).add(m.roughness);
  sig.add(m.emissive).add(m.emissiveIntensity);
}

/**
 * 网格内容哈希：几何缓存的键。
 *
 * 坐标量化到 1e-4 再混合 —— 比它更小的差别在画面里看不出来，而真按位哈希
 * 一个 2 万顶点的网格每帧要多花几十微秒（拖动时每帧都算）。
 */
export function meshHash(node: LayoutMesh): string {
  let h = 0x811c9dc5;
  for (const v of node.pos) {
    h ^= Math.round(v * 1e4);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  for (const face of node.faces) {
    h ^= face.length;
    h = Math.imul(h, 0x01000193) >>> 0;
    for (const i of face) {
      h ^= i;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return `${node.pos.length}:${node.faces.length}:${h.toString(16)}`;
}

/**
 * 节点子树签名。布尔结果与几何缓存都用它。
 *
 * `material: false` 是给几何缓存用的：改颜色不该触发一次 CSG 重算
 * （布尔是最贵的重建路径，而它和表面颜色无关）。
 */
export function nodeSignature(
  node: LayoutNode,
  docSeed: number,
  opts: { material?: boolean; lightParams?: boolean } = {},
): string {
  const withMaterial = opts.material !== false;
  const sig = new Sig();
  const visit = (n: LayoutNode): void => {
    sig.add(n.kind).add(n.id);
    /*
     * 视口的「内容」签名把光源整个跳过（参数 / 变换 / 隐藏全归 `lightingSignature`）。
     * 拖动光源滑杆时若算内容变化，每帧都要重建整棵树（含布尔 CSG），拖动会卡死 ——
     * 与场景太阳同一条理由。片段渲染用默认值（含全部参数），因为那边要重渲。
     */
    if (n.kind === 'light' && opts.lightParams === false) return;
    addTransform(sig, n);
    if (n.hidden) sig.add('h');
    if (n.kind === 'gen') {
      sig.add(genSignature(n.gen.type, n.gen.params));
      return;
    }
    if (n.kind === 'mesh') {
      sig.add(meshHash(n));
      if (withMaterial) addMaterial(sig, n.material);
      return;
    }
    if (n.kind === 'shape') {
      sig.add(n.shape.type);
      const def = shapeDef(n.shape.type);
      for (const p of def?.params ?? []) sig.add(String(n.shape.params[p.key] ?? ''));
      sig.add(n.path ? n.path.length : 0);
      if (n.path) sig.add(n.path);
      if (withMaterial) addMaterial(sig, n.material);
      // 生成器改变几何，必须进签名（否则加了生成器画面不动）
      for (const c of nodeChildren(n) ?? []) visit(c);
      return;
    }
    if (n.kind === 'bool') {
      sig.add(n.op);
      if (withMaterial) addMaterial(sig, n.material);
      for (const c of n.children) visit(c);
      return;
    }
    if (n.kind === 'light') {
      addLightSignature(sig, n.light);
      return;
    }
    for (const c of n.children) visit(c);
  };
  visit(node);
  sig.add(docSeed);
  return sig.value;
}

/**
 * 整份文档的签名：相机 / 天空 / 光源也算（它们不重建几何，但要触发重渲）。
 *
 * `lightParams: false` 给编辑视口用：它把光源参数从「内容」里剔出去，改走
 * `lightingSignature`（换灯不重建对象树）。默认是 `true` —— 片段渲染与
 * 离屏烘焙必须因为改灯而重建，否则出图用的是上一版的光。
 */
export function docSignature(doc: Layout3DDoc, opts: { lightParams?: boolean } = {}): string {
  const sig = new Sig();
  sig.add(doc.seed);
  sig.add(doc.scene.sky);
  sig.add(doc.scene.sun.az).add(doc.scene.sun.elev).add(doc.scene.sun.intensity).add(doc.scene.sun.color);
  sig.add(doc.scene.ambient).add(doc.scene.ambientColor);
  const c = doc.camera;
  for (const v of [...c.pos, ...c.target, c.fov, c.roll, c.ortho ? 1 : 0, c.orthoHeight]) sig.add(v);
  for (const n of doc.nodes) sig.add(nodeSignature(n, doc.seed, opts));
  return sig.value;
}

/** 元素光源的参数签名（`lightingSignature` 用；不含 id —— 那部分在内容签名里）。 */
export function elementLightSignature(doc: Layout3DDoc): string {
  const sig = new Sig();
  walkLights(doc.nodes, (n) => {
    sig.add(n.id);
    addTransform(sig, n);
    addLightSignature(sig, n.light);
  });
  return sig.value;
}

function addLightSignature(sig: Sig, l: LayoutLightSettings): void {
  sig.add(l.type).add(l.color).add(l.intensity).add(l.distance).add(l.decay).add(l.angle).add(l.penumbra);
}

/** 深度优先收集光源节点（父子顺序天然确定，签名/重建都不会抖）。 */
export function walkLights(nodes: readonly LayoutNode[], fn: (n: LayoutLight, parent: LayoutNode | null) => void, parent: LayoutNode | null = null): void {
  for (const n of nodes) {
    if (n.kind === 'light') {
      fn(n, parent);
      continue;
    }
    const kids = 'children' in n ? n.children : undefined;
    if (kids?.length) walkLights(kids, fn, n);
  }
}

/**
 * 元素光源的**朝向**：本体位置 + 目标位置。
 *
 * 平行光与聚光照本地 **-Z**（与相机「看哪儿」同一约定），由 `transform.rot`
 * 决定。codegen 与这里必须算出同一组数字，否则「编辑器里打在墙上、导出后
 * 打在地上」。点光只有位置，target 仍给出来（无害且省一次分支）。
 */
export function lightAim(node: LayoutLight): { pos: [number, number, number]; target: [number, number, number] } {
  const pos = node.transform.pos;
  const quat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      (node.transform.rot[0] * Math.PI) / 180,
      (node.transform.rot[1] * Math.PI) / 180,
      (node.transform.rot[2] * Math.PI) / 180,
      'XYZ',
    ),
  );
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
  return {
    pos: [pos[0], pos[1], pos[2]],
    target: [pos[0] + fwd.x, pos[1] + fwd.y, pos[2] + fwd.z],
  };
}

/** 一个光源节点 → `THREE.Light`（点 / 平行 / 聚光）。 */
function makeElementLight(node: LayoutLight): THREE.Light {
  const l = node.light;
  const color = new THREE.Color(safeColor(l.color));
  const aim = lightAim(node);
  let light: THREE.Light;
  if (l.type === 'directional') {
    const dir = new THREE.DirectionalLight(color, l.intensity);
    dir.position.set(...aim.pos);
    dir.target.position.set(...aim.target);
    light = dir;
  } else if (l.type === 'spot') {
    const spot = new THREE.SpotLight(
      color,
      l.intensity,
      l.distance,
      (l.angle * Math.PI) / 180,
      l.penumbra,
      l.decay,
    );
    spot.position.set(...aim.pos);
    spot.target.position.set(...aim.target);
    light = spot;
  } else {
    const point = new THREE.PointLight(color, l.intensity, l.distance, l.decay);
    point.position.set(...aim.pos);
    light = point;
  }
  light.name = node.name;
  // `isLight` 让 `syncLighting` 能把场景灯与元素灯一起摘干净；`isElementLight`
  // 多标一位，是为了让视口知道「这盏是文档里的元素」（重建时按节点重造）。
  light.userData.isLight = true;
  light.userData.isElementLight = true;
  light.userData.nodeId = node.id;
  light.visible = !node.hidden;
  return light;
}

/* ---------------------------------------------------------------- 材质 */

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * 兜底：坏色值 → 白模的默认灰，而不是白色。
 *
 * `new THREE.Color('@accent1')` 解析失败时**不抛错**，它留一个白色 —— 于是
 * 「颜色改了但画面是白的」看起来像取色卡坏了。真正的解析在写入端
 * （`ui/layout3d/layout-state.svelte.ts::setMaterial`），这里只保证渲染侧
 * 永远不会因为一个坏字符串变成白色。
 */
function safeColor(color: string): string {
  return HEX_COLOR.test(color) ? color : '#ced3dc';
}

function materialFor(
  cache: GeometryCache,
  m: LayoutMaterial,
  style: LayoutStyle,
  doubleSided: boolean,
): THREE.Material {
  const key = `${safeColor(m.color)}|${m.opacity}|${m.metalness}|${m.roughness}|${safeColor(m.emissive)}|${m.emissiveIntensity}|${style}|${doubleSided ? 1 : 0}`;
  return cache.material(key, () => {
    const common = {
      color: new THREE.Color(safeColor(m.color)),
      transparent: m.opacity < 1,
      opacity: m.opacity,
      side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      // 半透明叠层不写深度，否则「两层玻璃」会互相啃掉一半
      depthWrite: m.opacity >= 1 || style === 'wireframe',
    };
    if (style === 'unlit') return new THREE.MeshBasicMaterial(common);
    if (style === 'wireframe') return new THREE.MeshBasicMaterial({ ...common, wireframe: true });
    return new THREE.MeshStandardMaterial({
      ...common,
      metalness: Math.min(1, Math.max(0, m.metalness)),
      roughness: Math.min(1, Math.max(0, m.roughness)),
      // 自发光不吃光照（和「白模的亮度来自灯光」是两件事），所以单独给。
      emissive: new THREE.Color(safeColor(m.emissive)),
      emissiveIntensity: Math.max(0, m.emissiveIntensity),
      // envMap 由调用方（编辑视口）可选设置。
    });
  });
}

/* ---------------------------------------------------------------- 几何 */

/** 元素下面**可见**的生成器（隐藏的跳过；顺序即作用顺序）。 */
function genSpecs(node: LayoutShape): GenSpec[] {
  const out: GenSpec[] = [];
  for (const c of nodeChildren(node) ?? []) {
    if (c.kind !== 'gen' || c.hidden) continue;
    out.push({ type: c.gen.type, params: c.gen.params });
  }
  return out;
}

function shapeGeometry(
  cache: GeometryCache,
  node: LayoutShape,
  docSeed: number,
): BuiltGeometry {
  const type = node.shape.type as ShapeType;
  const params = mergeShapeParams(type, node.shape.params);
  const seed = nodeSeed(docSeed, node.id);
  const gens = genSpecs(node);
  const genKey = gens.map((g) => genSignature(g.type, g.params)).join(',');
  const key = `${shapeSignature(type, params, seed)}|${node.path ? hashString(node.path) : ''}|${genKey}`;
  return cache.geometry(key, () => buildShapeGeometry(type, params, seed, node.path, gens));
}

function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${s.length}:${h.toString(16)}`;
}

/** 可编辑网格：面可能被删出洞，所以一律双面（背面不该凭空消失）。 */
function meshGeometry(cache: GeometryCache, node: LayoutMesh): BuiltGeometry {
  return cache.geometry(`mesh:${meshHash(node)}`, () => ({
    geo: soupToGeometry({ pos: node.pos, faces: node.faces }),
    doubleSided: true,
  }));
}

/**
 * 单个节点的几何（不含变换）。烘焙成可编辑网格、以及别处需要「这层现在长什么样」
 * 时用；生成器已经吃进形状的顶点里。
 */
export function buildNodeGeometry(
  node: LayoutNode,
  docSeed: number,
  cache: GeometryCache,
): BuiltGeometry | null {
  if (node.kind === 'shape') return shapeGeometry(cache, node, docSeed);
  if (node.kind === 'mesh') return meshGeometry(cache, node);
  if (node.kind === 'bool') {
    const solved = solveBoolean(cache, node, docSeed);
    return solved ? { geo: solved.geo, doubleSided: true } : null;
  }
  return null;
}

/** 把一棵子树摊平成「几何 + 相对变换」（布尔的输入）。 */
function flattenParts(
  cache: GeometryCache,
  node: LayoutNode,
  parentMatrix: THREE.Matrix4,
  docSeed: number,
  out: { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }[],
): { ok: boolean } {
  const local = new THREE.Matrix4().compose(
    new THREE.Vector3(...node.transform.pos),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(
      (node.transform.rot[0] * Math.PI) / 180,
      (node.transform.rot[1] * Math.PI) / 180,
      (node.transform.rot[2] * Math.PI) / 180,
      'XYZ',
    )),
    new THREE.Vector3(...node.transform.scl),
  );
  const world = new THREE.Matrix4().multiplyMatrices(parentMatrix, local);
  if (node.kind === 'shape') {
    const built = shapeGeometry(cache, node, docSeed);
    out.push({ geo: built.geo, matrix: world });
    return { ok: true };
  }
  if (node.kind === 'bool') {
    const solved = solveBoolean(cache, node, docSeed);
    if (!solved) return { ok: false };
    out.push({ geo: solved.geo, matrix: world });
    return { ok: solved.ok };
  }
  if (node.kind === 'mesh') {
    const built = meshGeometry(cache, node);
    out.push({ geo: built.geo, matrix: world });
    return { ok: true };
  }
  // 生成器不进布尔的输入：它已经被它所属的形状吃进几何里了；光源没有几何
  if (node.kind === 'gen' || node.kind === 'light') return { ok: true };
  let ok = true;
  for (const child of node.children) {
    const r = flattenParts(cache, child, world, docSeed, out);
    if (!r.ok) ok = false;
  }
  return { ok };
}

/** 布尔节点的几何（在它自己的局部空间里）。结果按整棵子树的签名缓存。 */
function solveBoolean(
  cache: GeometryCache,
  node: LayoutBool,
  docSeed: number,
): { geo: THREE.BufferGeometry; ok: boolean } | null {
  // 几何键：材质不参与（改颜色 / 发光不该重算一次 CSG）
  const key = `bool:${nodeSignature(node, docSeed, { material: false })}`;
  const hit = cache.geometry(key, () => {
    const parts: { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }[] = [];
    let ok = true;
    for (const child of node.children) {
      const r = flattenParts(cache, child, new THREE.Matrix4(), docSeed, parts);
      if (!r.ok) ok = false;
    }
    const res = booleanGeometry(node.op, parts);
    return { geo: res.geo, doubleSided: false, ok: res.ok && ok } as BuiltGeometry & { ok: boolean };
  }) as BuiltGeometry & { ok?: boolean };
  if (!hit) return null;
  return { geo: hit.geo, ok: hit.ok !== false };
}

/* ---------------------------------------------------------------- 入口 */

export interface BuildOpts {
  cache: GeometryCache;
  style?: LayoutStyle;
}

export function buildLayoutScene(doc: Layout3DDoc, opts: BuildOpts): BuiltLayout {
  const cache = opts.cache;
  const style = opts.style ?? 'default';
  const root = new THREE.Group();
  root.name = 'layout3d';
  const objects = new Map<string, THREE.Object3D>();
  const stats: LayoutStats = { meshes: 0, triangles: 0, booleanOk: true, generatorsClipped: 0 };

  const buildNode = (node: LayoutNode, parent: THREE.Object3D): void => {
    const pos = new THREE.Vector3(...node.transform.pos);
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      (node.transform.rot[0] * Math.PI) / 180,
      (node.transform.rot[1] * Math.PI) / 180,
      (node.transform.rot[2] * Math.PI) / 180,
      'XYZ',
    ));
    const scl = new THREE.Vector3(...node.transform.scl);

    if (node.kind === 'group') {
      const g = new THREE.Group();
      g.name = node.name;
      g.position.copy(pos);
      g.quaternion.copy(quat);
      g.scale.copy(scl);
      g.visible = !node.hidden;
      g.userData.nodeId = node.id;
      g.userData.isGroup = true;
      parent.add(g);
      objects.set(node.id, g);
      for (const child of node.children) buildNode(child, g);
      return;
    }

    let geo: THREE.BufferGeometry;
    let doubleSided = false;
    if (node.kind === 'shape') {
      const built = shapeGeometry(cache, node, doc.seed);
      geo = built.geo;
      doubleSided = built.doubleSided;
      if (built.genClipped) stats.generatorsClipped += 1;
    } else if (node.kind === 'mesh') {
      const built = meshGeometry(cache, node);
      geo = built.geo;
      doubleSided = true;
    } else if (node.kind === 'bool') {
      const solved = solveBoolean(cache, node, doc.seed);
      if (!solved) return;
      geo = solved.geo;
      if (!solved.ok) stats.booleanOk = false;
      doubleSided = true;
    } else {
      // 生成器没有自己的对象（它的产物在所属形状的几何里）
      return;
    }
    const mat = materialFor(cache, node.material, style, doubleSided);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = node.name;
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    mesh.scale.copy(scl);
    mesh.visible = !node.hidden;
    mesh.userData.nodeId = node.id;
    // 布尔结果的包围盒只用于框选与框选中线，算一次就够。
    parent.add(mesh);
    objects.set(node.id, mesh);
    stats.meshes += 1;
    // 索引几何的三角面数按 index 数；按 position 数会少算成 1/3（盒子报「8 面」）。
    const idx = geo.getIndex();
    const posAttr = geo.getAttribute('position');
    if (idx) stats.triangles += Math.round(idx.count / 3);
    else if (posAttr) stats.triangles += Math.round(posAttr.count / 3);
  };

  for (const node of doc.nodes) buildNode(node, root);
  applyLighting(root, doc);
  applyElementLights(root, doc, objects);

  return {
    root,
    camera: makeCamera(doc),
    objects,
    stats,
    dispose() {
      root.clear();
      objects.clear();
    },
  };
}

/** 相机（编辑视口与片段渲染共用）。 */
export function makeCamera(
  doc: Layout3DDoc,
  aspect = 16 / 9,
): THREE.PerspectiveCamera | THREE.OrthographicCamera {
  const c = doc.camera;
  const pos = new THREE.Vector3(...c.pos);
  const target = new THREE.Vector3(...c.target);
  let cam: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  if (c.ortho) {
    const h = Math.max(0.05, c.orthoHeight);
    const w = h * aspect;
    cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.02, 2000);
  } else {
    cam = new THREE.PerspectiveCamera(c.fov, aspect, 0.02, 2000);
  }
  cam.position.copy(pos);
  cam.up.set(0, 1, 0);
  cam.lookAt(target);
  if (c.roll) cam.rotateZ((c.roll * Math.PI) / 180);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
  return cam;
}

/** 场景灯光：太阳（方位/高度/颜色）+ 环境光（强度/颜色）。片段渲染与视口共用。 */
export function applyLighting(root: THREE.Object3D, doc: Layout3DDoc): void {
  const s = doc.scene.sun;
  const az = (s.az * Math.PI) / 180;
  const el = (s.elev * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.cos(el) * Math.cos(az),
    Math.sin(el),
    Math.cos(el) * Math.sin(az),
  ).normalize();
  const sunColor = new THREE.Color(safeColor(s.color));
  const sun = new THREE.DirectionalLight(sunColor, s.intensity);
  sun.position.copy(dir).multiplyScalar(40);
  sun.name = 'sun';
  sun.userData.isLight = true;
  root.add(sun);
  /*
   * 第二盏反向补光：只有一盏方向光时，背光面全黑，白模会变成剪影。
   * 它的颜色是太阳色**向冷色插值**：偏红的日落光不该配一盏纯蓝补光
   * （那会把暗部染成紫色），完全同色又会让两种光分不开。
   *
   * 位置算式与 `codegen.ts` 逐项一致（`-dir*30`，y 加 12）：方向光只认方向，
   * 两边差一点就是「编辑器里补光偏上、导出后偏下」。
   */
  const fillColor = sunColor.clone().lerp(new THREE.Color(0xbfd4ff), 0.65);
  const fill = new THREE.DirectionalLight(fillColor, s.intensity * 0.25);
  fill.position.set(-dir.x * 30, dir.y * 12 + 12, -dir.z * 30);
  fill.name = 'fill';
  fill.userData.isLight = true;
  root.add(fill);
  const ambient = new THREE.AmbientLight(new THREE.Color(safeColor(doc.scene.ambientColor)), doc.scene.ambient);
  ambient.name = 'ambient';
  ambient.userData.isLight = true;
  root.add(ambient);
}

/** 把文档里的光源参数写进已有的 three 灯（**原地更新**，不换对象）。 */
function patchElementLight(light: THREE.Light, node: LayoutLight): void {
  const l = node.light;
  const aim = lightAim(node);
  light.color.set(safeColor(l.color));
  light.intensity = l.intensity;
  light.name = node.name;
  light.visible = !node.hidden;
  light.position.set(...aim.pos);
  if (light instanceof THREE.PointLight) {
    light.distance = l.distance;
    light.decay = l.decay;
  }
  if (light instanceof THREE.SpotLight) {
    light.distance = l.distance;
    light.decay = l.decay;
    light.angle = (l.angle * Math.PI) / 180;
    light.penumbra = l.penumbra;
    light.target.position.set(...aim.target);
  }
  if (light instanceof THREE.DirectionalLight) light.target.position.set(...aim.target);
}

/** 这盏 three 灯对应的文档类型（复用前必须先对得上，否则 `angle` 之类会丢）。 */
function lightKindOf(light: THREE.Object3D): LayoutLightSettings['type'] | null {
  if ((light as THREE.SpotLight).isSpotLight) return 'spot';
  if ((light as THREE.DirectionalLight).isDirectionalLight) return 'directional';
  if ((light as THREE.PointLight).isPointLight) return 'point';
  return null;
}

function dropLight(objects: Map<string, THREE.Object3D>, id: string, light: THREE.Object3D): void {
  const target = (light as { target?: THREE.Object3D }).target;
  if (target?.parent) target.parent.remove(target);
  light.parent?.remove(light);
  objects.delete(id);
}

/**
 * 元素光源：把文档里的 `kind:'light'` 节点同步进对象树（挂在它所属的组下面）。
 *
 * **原地更新**而不是「全摘掉再造」：视口拖光源滑杆 / 拖灯的 gizmo 走的就是这条路
 * （`syncLighting`），每次换对象会让 TransformControls 牵着的那只手柄中途脱手
 * （见 `src/ui/layout3d/AGENTS` 的「不能重挂 gizmo」）。只有新增、类型变了、
 * 换父节点这三种情况才新建对象。
 *
 * 光源的 `target` 也要进同一个父节点：three 的方向光 / 聚光靠「位置 → target」
 * 定方向，target 不在场景图里时它的世界矩阵永远停在原点。
 */
export function applyElementLights(
  root: THREE.Object3D,
  doc: Layout3DDoc,
  objects: Map<string, THREE.Object3D>,
): void {
  /** 上一轮留下的元素灯：能原地更新的从这个表里取走，剩下的收尾时摘掉。 */
  const stale = new Map<string, THREE.Object3D>();
  for (const [id, obj] of objects) {
    if (obj.userData?.isElementLight) stale.set(id, obj);
  }

  const place = (nodes: readonly LayoutNode[], parent: THREE.Object3D): void => {
    for (const n of nodes) {
      if (n.kind === 'light') {
        const existing = stale.get(n.id);
        if (existing && lightKindOf(existing) === n.light.type && existing.parent === parent) {
          patchElementLight(existing as THREE.Light, n);
          stale.delete(n.id);
          continue;
        }
        if (existing) {
          dropLight(objects, n.id, existing);
          // 从 stale 里删掉：否则收尾那一轮会把**新建的这盏**从 objects 里删掉。
          stale.delete(n.id);
        }
        const light = makeElementLight(n);
        const target = (light as { target?: THREE.Object3D }).target;
        parent.add(light);
        if (target) parent.add(target);
        objects.set(n.id, light);
        continue;
      }
      // 灯只住在根与组里：布尔是几何容器（灯不是几何），形状只收生成器。
      if (n.kind !== 'group') continue;
      const group = objects.get(n.id);
      if (group) place(n.children, group);
    }
  };
  place(doc.nodes, root);
  // 文档里已经删掉的灯（含换了父节点的那份残留）现在摘干净。
  for (const [id, obj] of stale) dropLight(objects, id, obj);
}

/**
 * 世界包围盒（框选 / 「聚焦选中」）。
 *
 * 组和布尔都要能框住整棵子树，所以这里直接量**每个节点的世界盒**再并起来 ——
 * 用 `Box3.setFromObject` 量整棵树更省事，但它会算上被隐藏的孩子。
 */
export function boundsOf(objects: Map<string, THREE.Object3D>, ids: readonly string[]): THREE.Box3 {
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  for (const id of ids) {
    const obj = objects.get(id);
    if (!obj) continue;
    tmp.setFromObject(obj, true);
    if (tmp.isEmpty()) continue;
    box.union(tmp);
  }
  return box;
}
