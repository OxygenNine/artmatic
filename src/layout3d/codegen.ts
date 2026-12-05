/**
 * codegen.ts — 3D 草稿 → **three.js 片段的代码**（「交给 Agent 改」的那一步）。
 *
 * ## 为什么不是「把文档 JSON 塞进代码里再读一遍」
 *
 * 那样得到的代码里没有任何可以被改的东西：Agent 看到的是一坨数据与一个它不认识的
 * 构建器。生成的代码必须**结构可读** —— 一个元素就是一个 `new THREE.Mesh(...)`，
 * 位置/材质/几何都是字面量，改哪个都能改对。
 *
 * 所以：
 * - 能用 three 原生构造器表达的形状（盒 / 球 / 柱 / 锥 / 环 / 环结 / 胶囊 / 圆管）
 *   一律生成构造器调用，读起来就是「一个球，半径 1」。
 * - 生成式几何（齿轮 / 弹簧 / 莫比乌斯 / 克莱因瓶 / 岩石 / 地形 / 晶簇 / 挤出）
 *   在转换那一刻**烘焙成顶点数据**（base64 的 Float32），代码里是一个
 *   `baked(...)` 调用。它们改参数没有意义了（参数已经变成顶点），要改形状
 *   回草稿改完再转一次。
 *
 * ## 体积
 *
 * 烘焙一个 1000 面的形状约 50 KB（base64）。`THREE_CODE_MAX_CHARS` 是 1 Mi，
 * 所以超限只可能发生在「几十个生成式形状」的草稿上 —— 那时**拒绝转换并说明原因**，
 * 不要生成一份被截断的代码（截断 = 一段语法错误的程序，而报错点离真正的原因很远）。
 */

import * as THREE from 'three';
import type { Layout3DDoc, LayoutLight, LayoutNode, LayoutMaterial } from './document';
import { nodeChildren } from './document';
import type { ShapeType } from './primitives';
import { mergeShapeParams } from './primitives';
import { buildShapeGeometry, type GenSpec } from './geometry';
import { soupToGeometry } from './half-edge';
import { booleanGeometry } from './csg';
import { nodeSeed, GeometryCache, lightAim } from './build';
import { THREE_CODE_MAX_CHARS } from '../three/code';

export interface CodegenResult {
  ok: boolean;
  code: string;
  /** 不可转换的部分（超体积 / 布尔降级）。空 = 全部转好了。 */
  warnings: string[];
}

const f = (n: number): string => {
  const v = Math.round(n * 1e4) / 1e4;
  return Object.is(v, -0) ? '0' : String(v);
};

function hexColor(hex: string): string {
  const h = hex.replace('#', '');
  // `0xfff` 是 4095（偏蓝），不是白色：三位写法必须先展开成六位
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return `0x${full}`;
}

/** 生成代码里的颜色必须是**能解析**的：坏色值让 `new THREE.Color` 静默变白，不报错。 */
function hexOrDefault(color: string, fallback: string): string {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : fallback;
}

function materialExpr(m: LayoutMaterial, doubleSided: boolean): string {
  const parts = [
    `color: ${hexColor(m.color)}`,
    `metalness: ${f(m.metalness)}`,
    `roughness: ${f(m.roughness)}`,
  ];
  if (m.opacity < 1) parts.push(`transparent: true`, `opacity: ${f(m.opacity)}`);
  if (m.emissive !== '#000000' && m.emissiveIntensity > 0) {
    parts.push(`emissive: ${hexColor(m.emissive)}`, `emissiveIntensity: ${f(m.emissiveIntensity)}`);
  }
  if (doubleSided) parts.push('side: THREE.DoubleSide');
  return `new THREE.MeshStandardMaterial({ ${parts.join(', ')} })`;
}

/** 元素下面可见的生成器（顺序即作用顺序）。 */
function genSpecs(node: LayoutNode): GenSpec[] {
  const out: GenSpec[] = [];
  for (const c of nodeChildren(node) ?? []) {
    if (c.kind !== 'gen' || c.hidden) continue;
    out.push({ type: c.gen.type, params: c.gen.params });
  }
  return out;
}

/** 顶点数据 → base64 的 Float32（比十进制字面量小 5 倍，且不会被行宽折断）。 */
function bakeArray(geo: THREE.BufferGeometry, name: string, counter: number): string {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const pos = (g.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
  const nrm = (g.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array;
  const all = new Float32Array(pos.length + nrm.length);
  all.set(pos, 0);
  all.set(nrm, pos.length);
  const bytes = new Uint8Array(all.buffer);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const b64 = btoa(bin);
  const count = (pos.length / 3) | 0;
  return `const g${counter} = baked(${b64.length}, "${b64}", ${count}, ${nrm.length / 3}); // ${name}`;
}

/** 原生构造器能表达的形状 → 一行表达式。返回 null = 走烘焙。 */
function nativeGeometry(type: ShapeType, p: Record<string, number | string>): string | null {
  const n = (k: string, d: number): number => Math.max(1, Math.round(Number(p[k] ?? d)));
  const v = (k: string, d: number): string => f(Number(p[k] ?? d));
  switch (type) {
    case 'box':
      return `new THREE.BoxGeometry(${v('width', 1.6)}, ${v('height', 1.6)}, ${v('depth', 1.6)})`;
    case 'sphere': {
      const s = n('segments', 48);
      return `new THREE.SphereGeometry(${v('radius', 1)}, ${s}, ${Math.max(3, Math.round(s / 2))})`;
    }
    case 'icosphere':
      return `new THREE.IcosahedronGeometry(${v('radius', 1)}, ${n('detail', 1) - 1})`;
    case 'cylinder':
      return `new THREE.CylinderGeometry(${v('radius', 0.7)}, ${v('radius', 0.7)}, ${v('height', 1.6)}, ${n('segments', 40)})`;
    case 'cone':
      return `new THREE.CylinderGeometry(0, ${v('radius', 0.8)}, ${v('height', 1.6)}, ${n('segments', 40)})`;
    case 'frustum':
      return `new THREE.CylinderGeometry(${v('radiusTop', 0.4)}, ${v('radiusBottom', 0.9)}, ${v('height', 1.6)}, ${n('segments', 40)})`;
    case 'prism':
      return `new THREE.CylinderGeometry(${v('radius', 0.9)}, ${v('radius', 0.9)}, ${v('height', 1.6)}, ${n('sides', 6)})`;
    case 'pyramid':
      return `new THREE.CylinderGeometry(0, ${v('radius', 1)}, ${v('height', 1.6)}, ${n('sides', 4)})`;
    case 'torus':
      return `new THREE.TorusGeometry(${v('radius', 1)}, ${v('tube', 0.3)}, ${n('radial', 20)}, ${n('segments', 48)})`;
    case 'torusKnot':
      return `new THREE.TorusKnotGeometry(${v('radius', 1)}, ${v('tube', 0.28)}, 160, 16, ${n('p', 2)}, ${n('q', 3)})`;
    case 'capsule':
      return `new THREE.CapsuleGeometry(${v('radius', 0.5)}, ${v('height', 1.2)}, ${Math.max(2, Math.round(n('segments', 24) / 2))}, ${n('segments', 24)})`;
    default:
      return null;
  }
}

export function layoutToThreeCode(doc: Layout3DDoc): CodegenResult {
  const warnings: string[] = [];
  const cache = new GeometryCache(64);
  const lines: string[] = [];
  let counter = 0;
  let bakedTotal = 0;

  const pushMesh = (node: Extract<LayoutNode, { kind: 'shape' | 'bool' | 'mesh' }>, geoExpr: string | null, geo: THREE.BufferGeometry, doubleSided: boolean, parentVar: string | null): void => {
    const varName = `o${counter++}`;
    if (geoExpr) {
      lines.push(`  const ${varName} = new THREE.Mesh(${geoExpr}, ${materialExpr(node.material, doubleSided)});`);
    } else {
      if (bakedTotal > 0) lines.push('');
      lines.push(`  ${bakeArray(geo, node.name, counter)}`);
      lines.push(`  const ${varName} = new THREE.Mesh(g${counter}, ${materialExpr(node.material, doubleSided)});`);
      bakedTotal += 1;
    }
    lines.push(`  ${varName}.name = ${JSON.stringify(node.name)};`);
    lines.push(`  ${varName}.position.set(${node.transform.pos.map(f).join(', ')});`);
    lines.push(`  ${varName}.rotation.set(${node.transform.rot.map((d) => f((d * Math.PI) / 180)).join(', ')});`);
    lines.push(`  ${varName}.scale.set(${node.transform.scl.map(f).join(', ')});`);
    if (node.hidden) lines.push(`  ${varName}.visible = false;`);
    lines.push(`  ${parentVar ?? 'scene'}.add(${varName});`);
  };

  /**
   * 元素光源：一行构造器 + 目标点。数值来自 `build.ts::lightAim`（与视口同一组
   * 数字），所以转出来的片段里灯打的方向与编辑器里看到的一模一样。
   */
  const emitLight = (node: LayoutLight, parentVar: string | null): void => {
    const varName = `o${counter++}`;
    const l = node.light;
    const color = hexColor(hexOrDefault(l.color, '#ffffff'));
    const aim = lightAim(node);
    const ctor =
      l.type === 'directional'
        ? `new THREE.DirectionalLight(${color}, ${f(l.intensity)})`
        : l.type === 'spot'
          ? `new THREE.SpotLight(${color}, ${f(l.intensity)}, ${f(l.distance)}, ${f((l.angle * Math.PI) / 180)}, ${f(l.penumbra)}, ${f(l.decay)})`
          : `new THREE.PointLight(${color}, ${f(l.intensity)}, ${f(l.distance)}, ${f(l.decay)})`;
    const host = parentVar ?? 'scene';
    lines.push(`  const ${varName} = ${ctor};`);
    lines.push(`  ${varName}.name = ${JSON.stringify(node.name)};`);
    lines.push(`  ${varName}.position.set(${aim.pos.map(f).join(', ')});`);
    // 点光没有方向；方向光 / 聚光靠 target 定方向，target 必须进场景图。
    if (l.type !== 'point') {
      lines.push(`  ${varName}.target.position.set(${aim.target.map(f).join(', ')});`);
      lines.push(`  ${host}.add(${varName}.target);`);
    }
    if (node.hidden) lines.push(`  ${varName}.visible = false;`);
    lines.push(`  ${host}.add(${varName});`);
  };

  const emit = (node: LayoutNode, parentVar: string | null): void => {
    if (node.kind === 'group') {
      const varName = `o${counter++}`;
      lines.push(`  const ${varName} = new THREE.Group();`);
      lines.push(`  ${varName}.name = ${JSON.stringify(node.name)};`);
      lines.push(`  ${varName}.position.set(${node.transform.pos.map(f).join(', ')});`);
      lines.push(`  ${varName}.rotation.set(${node.transform.rot.map((d) => f((d * Math.PI) / 180)).join(', ')});`);
      lines.push(`  ${varName}.scale.set(${node.transform.scl.map(f).join(', ')});`);
      if (node.hidden) lines.push(`  ${varName}.visible = false;`);
      lines.push(`  ${parentVar ?? 'scene'}.add(${varName});`);
      for (const child of node.children) emit(child, varName);
      return;
    }
    if (node.kind === 'shape') {
      const type = node.shape.type;
      const params = mergeShapeParams(type, node.shape.params);
      const gens = genSpecs(node);
      // 生成器会改顶点：原生构造器表达不了，必须烘焙（与布尔同一档）
      const native = gens.length ? null : nativeGeometry(type, params);
      const built = buildShapeGeometry(type, params, nodeSeed(doc.seed, node.id), node.path, gens);
      pushMesh(node, native, built.geo, built.doubleSided, parentVar);
      return;
    }
    // 生成器没有独立对象（产物在所属形状的顶点里）
    if (node.kind === 'gen') return;
    if (node.kind === 'light') {
      emitLight(node, parentVar);
      return;
    }
    // 可编辑网格：没有参数，只能烘成顶点
    if (node.kind === 'mesh') {
      pushMesh(node, null, soupToGeometry({ pos: node.pos, faces: node.faces }), true, parentVar);
      return;
    }
    // 布尔：直接把结果烘成顶点（片段里没有 CSG）。
    const parts: { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }[] = [];
    const collected = collectParts(node, new THREE.Matrix4(), doc, parts);
    const res = booleanGeometry(node.op, parts);
    if (!collected || !res.ok) warnings.push(node.name);
    pushMesh(node, null, res.geo, true, parentVar);
  };

  for (const node of doc.nodes) emit(node, null);

  const c = doc.camera;
  const ortho = c.ortho
    ? `  const camera = new THREE.OrthographicCamera(-${f(c.orthoHeight)} * ctx.width / ctx.height / 2, ${f(c.orthoHeight)} * ctx.width / ctx.height / 2, ${f(c.orthoHeight)} / 2, -${f(c.orthoHeight)} / 2, 0.02, 2000);`
    : `  const camera = new THREE.PerspectiveCamera(${f(c.fov)}, ctx.width / ctx.height, 0.02, 2000);`;

  const sun = doc.scene.sun;
  const az = (sun.az * Math.PI) / 180;
  const el = (sun.elev * Math.PI) / 180;
  const dx = Math.cos(el) * Math.cos(az);
  const dy = Math.sin(el);
  const dz = Math.cos(el) * Math.sin(az);
  /*
   * 补光色必须和 `build.ts::applyLighting` 算出同一个值 —— 两边差一点点，
   * 「编辑器里偏暖、导出的片段偏冷」就会成为一种只在转换之后才出现的现象。
   */
  const sunColor = new THREE.Color(hexOrDefault(sun.color, '#fff3e0'));
  const fillHex = `0x${sunColor.clone().lerp(new THREE.Color(0xbfd4ff), 0.65).getHexString()}`;
  const ambientHex = hexColor(hexOrDefault(doc.scene.ambientColor, '#ffffff'));

  const code = `// 由「3D 草稿」转换而来。改结构 / 材质 / 变换都可以；烘焙出来的顶点（baked）改不了形状。
// 契约见 three/code.ts：create(THREE, ctx) 返回 { scene, camera }。
function create(THREE, ctx) {
  function baked(len, b64, vertCount, normalCount) {
    const bin = atob(b64);
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    const all = new Float32Array(bytes.buffer);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(all.slice(0, vertCount * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(all.slice(vertCount * 3, vertCount * 3 + normalCount * 3), 3));
    return geo;
  }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(${hexColor(hexOrDefault(doc.scene.sky, '#12141a'))});
  scene.add(new THREE.AmbientLight(${ambientHex}, ${f(doc.scene.ambient)}));
  const sun = new THREE.DirectionalLight(${hexColor(hexOrDefault(sun.color, '#fff3e0'))}, ${f(sun.intensity)});
  sun.position.set(${f(dx * 40)}, ${f(dy * 40)}, ${f(dz * 40)});
  scene.add(sun);
  const fill = new THREE.DirectionalLight(${fillHex}, ${f(sun.intensity * 0.25)});
  fill.position.set(${f(-dx * 30)}, ${f(dy * 12 + 12)}, ${f(-dz * 30)});
  scene.add(fill);

${ortho}
  camera.position.set(${c.pos.map(f).join(', ')});
  camera.up.set(0, 1, 0);
  camera.lookAt(new THREE.Vector3(${c.target.map(f).join(', ')}));
${c.roll ? `  camera.rotateZ(${f((c.roll * Math.PI) / 180)});` : ''}

${lines.join('\n')}

  return { scene, camera };
}
`;

  cache.dispose();
  const ok = code.length <= THREE_CODE_MAX_CHARS;
  return {
    ok,
    code,
    warnings: ok
      ? warnings.map((w) => `布尔降级：${w}`)
      : [`代码 ${(code.length / 1024) | 0} KB 超过上限 ${THREE_CODE_MAX_CHARS / 1024} KB`],
  };
}

/** 摊平一棵子树（相对它的父空间）。与 `build.ts::flattenParts` 同一语义。 */
function collectParts(
  node: LayoutNode,
  parent: THREE.Matrix4,
  doc: Layout3DDoc,
  out: { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }[],
): boolean {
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
  const world = new THREE.Matrix4().multiplyMatrices(parent, local);
  if (node.kind === 'shape') {
    const params = mergeShapeParams(node.shape.type, node.shape.params);
    const built = buildShapeGeometry(
      node.shape.type,
      params,
      nodeSeed(doc.seed, node.id),
      node.path,
      genSpecs(node),
    );
    out.push({ geo: built.geo, matrix: world });
    return true;
  }
  if (node.kind === 'mesh') {
    out.push({ geo: soupToGeometry({ pos: node.pos, faces: node.faces }), matrix: world });
    return true;
  }
  if (node.kind === 'bool') {
    const parts: { geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }[] = [];
    let ok = true;
    for (const child of node.children) ok = collectParts(child, new THREE.Matrix4(), doc, parts) && ok;
    const res = booleanGeometry(node.op, parts);
    out.push({ geo: res.geo, matrix: world });
    return ok && res.ok;
  }
  // 生成器已吃进所属形状；光源不是几何（CSG 的输入里不能有它）
  if (node.kind === 'gen' || node.kind === 'light') return true;
  let ok = true;
  for (const child of node.children) ok = collectParts(child, world, doc, out) && ok;
  return ok;
}
