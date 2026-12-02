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
import type { Layout3DDoc, LayoutMaterial, LayoutNode, LayoutBool } from './document';
import { mergeShapeParams, shapeSignature, type ShapeType } from './primitives';
import { buildShapeGeometry, type BuiltGeometry } from './geometry';
import { booleanGeometry } from './csg';
import { shapeDef } from './primitives';
import { hashSeed } from '../core/prng';

export type LayoutStyle = 'default' | 'unlit' | 'wireframe';

export interface LayoutStats {
  meshes: number;
  triangles: number;
  /** 布尔运算有没有被面数上限降级（`false` = 全部算对了）。 */
  booleanOk: boolean;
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
}

/** 节点子树签名。布尔结果与几何缓存都用它。 */
export function nodeSignature(node: LayoutNode, docSeed: number): string {
  const sig = new Sig();
  const visit = (n: LayoutNode): void => {
    sig.add(n.kind).add(n.id);
    addTransform(sig, n);
    if (n.hidden) sig.add('h');
    if (n.kind === 'shape') {
      sig.add(n.shape.type);
      const def = shapeDef(n.shape.type);
      for (const p of def?.params ?? []) sig.add(String(n.shape.params[p.key] ?? ''));
      sig.add(n.path ? n.path.length : 0);
      if (n.path) sig.add(n.path);
      addMaterial(sig, n.material);
    } else if (n.kind === 'bool') {
      sig.add(n.op);
      addMaterial(sig, n.material);
      for (const c of n.children) visit(c);
    } else {
      for (const c of n.children) visit(c);
    }
  };
  visit(node);
  sig.add(docSeed);
  return sig.value;
}

/** 整份文档的签名：相机/天空也算（它们不重建几何，但要触发重渲）。 */
export function docSignature(doc: Layout3DDoc): string {
  const sig = new Sig();
  sig.add(doc.seed);
  sig.add(doc.scene.sky).add(doc.scene.sun.az).add(doc.scene.sun.elev).add(doc.scene.sun.intensity).add(doc.scene.ambient);
  const c = doc.camera;
  for (const v of [...c.pos, ...c.target, c.fov, c.roll, c.ortho ? 1 : 0, c.orthoHeight]) sig.add(v);
  for (const n of doc.nodes) sig.add(nodeSignature(n, doc.seed));
  return sig.value;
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
  const key = `${safeColor(m.color)}|${m.opacity}|${m.metalness}|${m.roughness}|${style}|${doubleSided ? 1 : 0}`;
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
      // 白模的「白」来自光照，不来自自发光；envMap 由调用方（编辑视口）可选设置。
    });
  });
}

/* ---------------------------------------------------------------- 几何 */

function shapeGeometry(
  cache: GeometryCache,
  node: Extract<LayoutNode, { kind: 'shape' }>,
  docSeed: number,
): BuiltGeometry {
  const type = node.shape.type as ShapeType;
  const params = mergeShapeParams(type, node.shape.params);
  const seed = nodeSeed(docSeed, node.id);
  const key = `${shapeSignature(type, params, seed)}|${node.path ? hashString(node.path) : ''}`;
  return cache.geometry(key, () => buildShapeGeometry(type, params, seed, node.path));
}

function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${s.length}:${h.toString(16)}`;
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
  const key = `bool:${nodeSignature(node, docSeed)}`;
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
  const stats: LayoutStats = { meshes: 0, triangles: 0, booleanOk: true };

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
    } else {
      const solved = solveBoolean(cache, node, doc.seed);
      if (!solved) return;
      geo = solved.geo;
      if (!solved.ok) stats.booleanOk = false;
      doubleSided = true;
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

/** 场景灯光：太阳（方位/高度）+ 环境光。片段渲染与视口共用。 */
export function applyLighting(root: THREE.Object3D, doc: Layout3DDoc): void {
  const s = doc.scene.sun;
  const az = (s.az * Math.PI) / 180;
  const el = (s.elev * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.cos(el) * Math.cos(az),
    Math.sin(el),
    Math.cos(el) * Math.sin(az),
  ).normalize();
  const sun = new THREE.DirectionalLight(0xfff3e0, s.intensity);
  sun.position.copy(dir.multiplyScalar(40));
  sun.name = 'sun';
  root.add(sun);
  // 第二盏反向补光：只有一盏方向光时，背光面全黑，白模会变成剪影。
  const fill = new THREE.DirectionalLight(0xbfd4ff, s.intensity * 0.25);
  fill.position.set(-dir.x, dir.y * 0.3 + 0.4, -dir.z).multiplyScalar(30);
  fill.name = 'fill';
  root.add(fill);
  root.add(new THREE.AmbientLight(0xffffff, doc.scene.ambient));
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
