import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  attachNode,
  cloneNodesForView,
  type LayoutMesh,
  createLayoutDoc,
  detachNode,
  findNode,
  findParent,
  groupNodes,
  makeBoolean,
  makeGenNode,
  makeLightNode,
  makeShapeNode,
  sanitizeLayoutDoc,
  ungroupNode,
  walkNodes,
  type LayoutGroup,
  type LayoutLight,
  type LayoutShape,
} from '../../src/layout3d/document';
import { defaultShapeParams, mergeShapeParams, shapeDef, SHAPES } from '../../src/layout3d/primitives';
import {
  GENERATORS,
  GEN_MAX_TRIS,
  defaultGenParams,
  mergeGenParams,
} from '../../src/layout3d/generators';
import { buildShapeGeometry } from '../../src/layout3d/geometry';
import { booleanGeometry } from '../../src/layout3d/csg';
import {
  applyElementLights,
  buildLayoutScene,
  docSignature,
  elementLightSignature,
  GeometryCache,
} from '../../src/layout3d/build';
import {
  bevelGeometry,
  edgeAngleDeg,
  geometryToSoup,
  halfEdgeFromSoup,
  wireframeGeometry,
} from '../../src/layout3d/half-edge';
import { compactMesh, deleteFaces, extrudeFaces } from '../../src/layout3d/mesh-edit';
import { bakeNode } from '../../src/layout3d/bake';
import { layoutToThreeCode } from '../../src/layout3d/codegen';
import { compileThreeCode } from '../../src/three/code';
import { applyLayoutEdit, layoutEditFromArgs, layoutReadView } from '../../src/agent/layout3d-ops';
import { mat4Compose, mat4Decompose } from '../../src/layout3d/math';

/* ------------------------------------------------------------- 文档 / 清洗 */

describe('sanitizeLayoutDoc', () => {
  it('坏节点逐条丢弃，工程必须打得开', () => {
    const doc = sanitizeLayoutDoc({
      seed: 7,
      nodes: [
        null,
        42,
        { kind: 'shape', id: 'a', shape: { type: 'box' } },
        { kind: 'wat', id: 'b' },
        { kind: 'shape', id: 'a', shape: { type: 'box' } }, // id 重复
        { kind: 'shape', id: 'c', shape: { type: 'nope' } }, // 未知类型 → box
      ],
    });
    // id 重复的那条被重发 id 而不是被丢（丢节点 = 丢用户的画面）
    expect(doc.nodes.map((n) => n.id)).toHaveLength(3);
    expect(new Set(doc.nodes.map((n) => n.id)).size).toBe(3);
    expect(doc.nodes[2]!.kind).toBe('shape');
    expect((doc.nodes[2] as LayoutShape).shape.type).toBe('box');
    expect(doc.seed).toBe(7);
  });

  it('参数按目录夹紧，未知键丢掉', () => {
    const doc = sanitizeLayoutDoc({
      nodes: [{ kind: 'shape', id: 's', shape: { type: 'box', params: { width: 9999, junk: 1 } } }],
    });
    const shape = doc.nodes[0] as LayoutShape;
    expect(shape.shape.params.width).toBe(20); // max
    expect(shape.shape.params.junk).toBeUndefined();
    expect(shape.shape.params.height).toBe(1.6); // default
  });

  it('布尔少于两项时退化成它的孩子，而不是整块消失', () => {
    const doc = sanitizeLayoutDoc({
      nodes: [
        {
          kind: 'bool',
          id: 'b',
          op: 'union',
          children: [{ kind: 'shape', id: 's', shape: { type: 'box' } }],
        },
      ],
    });
    expect(doc.nodes).toHaveLength(1);
    expect(doc.nodes[0]!.kind).toBe('shape');
  });

  it('相机与场景坏值回落，不抛', () => {
    const doc = sanitizeLayoutDoc({ camera: { fov: 1e9, pos: 'x' }, scene: { sky: 'red' } });
    expect(doc.camera.fov).toBe(160);
    expect(doc.camera.pos).toEqual([6.4, 4.6, 7.6]);
    expect(doc.scene.sky).toBe('#12141a');
  });

  it('元素光源：未知类型回落点光、数值夹紧、坏色值回落默认', () => {
    const doc = sanitizeLayoutDoc({
      nodes: [
        { kind: 'light', id: 'l1', light: { type: 'laser', intensity: 1e9, angle: -5, color: 'red' } },
        { kind: 'light', id: 'l2', light: { type: 'spot', intensity: 4, angle: 200, penumbra: 2 } },
      ],
    });
    const a = doc.nodes[0] as LayoutLight;
    expect(a.kind).toBe('light');
    expect(a.light.type).toBe('point');
    expect(a.light.intensity).toBe(200);
    expect(a.light.angle).toBe(1);
    expect(a.light.color).toBe('#ffffff');
    const b = doc.nodes[1] as LayoutLight;
    expect(b.light.type).toBe('spot');
    expect(b.light.intensity).toBe(4);
    expect(b.light.angle).toBe(89);
    expect(b.light.penumbra).toBe(1);
  });

  it('光源不是形状的子节点：挂在形状下面时静默丢弃（形状只收生成器）', () => {
    const doc = sanitizeLayoutDoc({
      nodes: [
        {
          kind: 'shape',
          id: 's',
          shape: { type: 'box' },
          children: [{ kind: 'light', id: 'l', light: { type: 'point' } }],
        },
      ],
    });
    expect(doc.nodes).toHaveLength(1);
    expect((doc.nodes[0] as LayoutShape).children ?? []).toHaveLength(0);
  });
});

/* --------------------------------------------------------------- 树操作 */

describe('树操作', () => {
  it('分组 / 解除组合不影响世界变换', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    a.transform.pos = [2, 0, 0];
    attachNode(doc.nodes, a, null);
    const gid = groupNodes(doc.nodes, [a.id])!;
    // 一项也能成组（判据在调用方）；这里用它验证变换折算
    expect(gid).toBeTruthy();
    const group = findNode(doc.nodes, gid) as LayoutGroup;
    group.transform.pos = [0, 3, 0];
    group.transform.rot = [0, 90, 0];

    const ids = ungroupNode(doc.nodes, gid);
    expect(ids).toEqual([a.id]);
    const back = findNode(doc.nodes, a.id) as LayoutShape;
    // 局部 (2,0,0) 绕 Y 转 90° + 平移 (0,3,0) ⇒ 世界 (0,3,-2)
    expect(back.transform.pos[0]).toBeCloseTo(0, 5);
    expect(back.transform.pos[1]).toBeCloseTo(3, 5);
    expect(back.transform.pos[2]).toBeCloseTo(-2, 5);
    expect(back.transform.rot[1]).toBeCloseTo(90, 5);
  });

  it('跨层级不能成组 / 布尔（返回 null，而不是把孩子挪飞）', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    const b = makeShapeNode('box');
    attachNode(doc.nodes, a, null);
    attachNode(doc.nodes, b, null);
    const gid = groupNodes(doc.nodes, [b.id]);
    expect(gid).toBeTruthy();
    // a 在根、b 在组里：两者不同层级
    expect(groupNodes(doc.nodes, [a.id, b.id])).toBeNull();
    expect(makeBoolean(doc.nodes, [a.id, b.id], 'union')).toBeNull();
    // 同一层（都在组里）才行
    expect(makeBoolean(doc.nodes, [b.id, b.id], 'union')).toBeNull(); // 同一个 id 也是两项
  });

  it('detach / attach 保序', () => {
    const doc = createLayoutDoc();
    const ids = ['a', 'b', 'c'].map((n) => {
      const node = makeShapeNode('box', { name: n });
      node.id = n;
      attachNode(doc.nodes, node, null);
      return n;
    });
    detachNode(doc.nodes, 'b');
    attachNode(doc.nodes, makeShapeNode('box'), 'b'.length ? null : null);
    expect(doc.nodes.map((n) => n.id).filter((id) => ids.includes(id))).toEqual(['a', 'c']);
  });

  it('布尔也能解除（拿回原来的元素）', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    const b = makeShapeNode('sphere');
    a.transform.pos = [3, 0, 0];
    attachNode(doc.nodes, a, null);
    attachNode(doc.nodes, b, null);
    const id = makeBoolean(doc.nodes, [a.id, b.id], 'union')!;
    const bool = findNode(doc.nodes, id)!;
    bool.transform.pos = [0, 5, 0];
    const back = ungroupNode(doc.nodes, id);
    expect(back).toHaveLength(2);
    expect(doc.nodes).toHaveLength(2);
    expect(doc.nodes.every((n) => n.kind === 'shape')).toBe(true);
    // 布尔的变换折进了孩子
    expect(findNode(doc.nodes, a.id)!.transform.pos[1]).toBeCloseTo(5, 5);
  });

  it('cloneNodesForView 产出新引用（界面响应式的唯一保证）', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    a.shape.params.width = 3;
    attachNode(doc.nodes, a, null);
    const copy = cloneNodesForView(doc.nodes);
    expect(copy[0]).not.toBe(doc.nodes[0]);
    expect(copy[0]!.transform.pos).not.toBe(doc.nodes[0]!.transform.pos);
    copy[0]!.name = 'changed';
    expect(doc.nodes[0]!.name).not.toBe('changed');
    expect((copy[0] as LayoutShape).shape.params.width).toBe(3);
  });
});

/* --------------------------------------------------------------- 几何 */

describe('几何目录', () => {
  it('每一种形状都能构出非空几何', () => {
    const failures: string[] = [];
    for (const def of SHAPES) {
      if (def.type === 'extrude' || def.type === 'text3d') continue; // 需要轮廓，单独测
      const params = defaultShapeParams(def.type);
      const built = buildShapeGeometry(def.type, params, 12345);
      const pos = built.geo.getAttribute('position');
      if (!pos || pos.count < 3) failures.push(def.type);
      built.geo.dispose();
    }
    expect(failures).toEqual([]);
  });

  it('没有轮廓的挤出给一块薄板（可选中），而不是空几何', () => {
    const built = buildShapeGeometry('extrude', defaultShapeParams('extrude'), 1, undefined);
    expect(built.geo.getAttribute('position')!.count).toBeGreaterThan(0);
    built.geo.dispose();
  });

  it('同一参数 + 同一种子 → 同一份顶点（确定性）', () => {
    const p = mergeShapeParams('rock', { radius: 1, roughness: 0.5, detail: 3 });
    const a = buildShapeGeometry('rock', p, 99);
    const b = buildShapeGeometry('rock', p, 99);
    const c = buildShapeGeometry('rock', p, 100);
    const arr = (g: THREE.BufferGeometry): number[] =>
      Array.from((g.getAttribute('position') as THREE.BufferAttribute).array as Float32Array).slice(0, 30);
    expect(arr(a.geo)).toEqual(arr(b.geo));
    expect(arr(a.geo)).not.toEqual(arr(c.geo));
    a.geo.dispose();
    b.geo.dispose();
    c.geo.dispose();
  });

  it('形状目录的每个参数键都出现在默认值里', () => {
    const bad: string[] = [];
    for (const def of SHAPES) {
      const params = defaultShapeParams(def.type);
      for (const p of def.params) if (params[p.key] === undefined) bad.push(`${def.type}.${p.key}`);
    }
    expect(bad).toEqual([]);
    expect(shapeDef('box')!.params.map((p) => p.key)).toEqual(['width', 'height', 'depth']);
  });
});

/* --------------------------------------------------------------- 布尔 */

describe('CSG 布尔', () => {
  const box = (size: number): THREE.BufferGeometry => new THREE.BoxGeometry(size, size, size);
  const identity = new THREE.Matrix4();

  const triCount = (g: THREE.BufferGeometry): number => {
    const pos = g.getAttribute('position');
    return pos ? pos.count / 3 : 0;
  };

  it('减去一个完全包住它的盒子 ≈ 空', () => {
    const out = booleanGeometry('subtract', [
      { geo: box(1), matrix: identity },
      { geo: box(4), matrix: identity },
    ]);
    expect(out.ok).toBe(true);
    expect(triCount(out.geo)).toBeLessThan(48);
    out.geo.dispose();
  });

  it('两个错开的盒子求并：包围盒变大、面数增加', () => {
    const shifted = new THREE.Matrix4().makeTranslation(0.5, 0, 0);
    const out = booleanGeometry('union', [
      { geo: box(1), matrix: identity },
      { geo: box(1), matrix: shifted },
    ]);
    out.geo.computeBoundingBox();
    const bb = out.geo.boundingBox!;
    expect(bb.max.x).toBeCloseTo(1, 4);
    expect(bb.min.x).toBeCloseTo(-0.5, 4);
    expect(triCount(out.geo)).toBeGreaterThan(12);
    out.geo.dispose();
  });

  it('交集只留重叠部分', () => {
    const shifted = new THREE.Matrix4().makeTranslation(0.5, 0, 0);
    const out = booleanGeometry('intersect', [
      { geo: box(1), matrix: identity },
      { geo: box(1), matrix: shifted },
    ]);
    out.geo.computeBoundingBox();
    const bb = out.geo.boundingBox!;
    expect(bb.max.x).toBeCloseTo(0.5, 4);
    expect(bb.min.x).toBeCloseTo(0, 4);
    out.geo.dispose();
  });
});

/* --------------------------------------------------------------- 构建 */

describe('buildLayoutScene', () => {
  it('组里的形状挂到组下，隐藏节点 visible=false', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    attachNode(doc.nodes, a, null);
    const gid = groupNodes(doc.nodes, [a.id])!;
    const c = makeShapeNode('sphere');
    c.hidden = true;
    attachNode(doc.nodes, c, null);
    const cache = new GeometryCache();
    const built = buildLayoutScene(doc, { cache });
    expect(built.stats.meshes).toBe(2);
    const group = built.objects.get(gid);
    expect(group?.parent).toBe(built.root);
    const mesh = built.objects.get(a.id);
    expect(mesh?.parent).toBe(group);
    expect(built.objects.get(c.id)?.visible).toBe(false);
    built.dispose();
    cache.dispose();
  });

  it('元素光源：造出对应的 three 灯，藏在组里也跟着组的变换', () => {
    const doc = createLayoutDoc();
    const box = makeShapeNode('box');
    attachNode(doc.nodes, box, null);
    const gid = groupNodes(doc.nodes, [box.id])!;
    const point = makeLightNode('point');
    point.transform.pos = [1, 2, 3];
    const spot = makeLightNode('spot');
    // 本地 -Z 经 rot 之后应当朝下（绕 X 轴 -90° 把 -Z 甩到 -Y... 这里只断言方向可被
    // transform 改，具体角度交给 `lightAim` 单测）。
    spot.transform.rot = [0, 0, 0];
    attachNode(doc.nodes, point, gid);
    attachNode(doc.nodes, spot, null);
    const cache = new GeometryCache();
    const built = buildLayoutScene(doc, { cache });
    const group = built.objects.get(gid)!;
    const p = built.objects.get(point.id) as THREE.PointLight;
    expect(p.isPointLight).toBe(true);
    expect(p.parent).toBe(group);
    expect([p.position.x, p.position.y, p.position.z]).toEqual([1, 2, 3]);
    const s = built.objects.get(spot.id) as THREE.SpotLight;
    expect(s.isSpotLight).toBe(true);
    // 聚光锥的半角是度存、弧度算。
    expect(s.angle).toBeCloseTo((30 * Math.PI) / 180, 6);
    expect(s.target.parent).toBe(built.root);
    // 光源不进几何统计（它不是网格）。
    expect(built.stats.meshes).toBe(1);
    built.dispose();
    cache.dispose();
  });

  it('同步光源是原地更新（同一个对象），改类型才换实例', () => {
    const doc = createLayoutDoc();
    const light = makeLightNode('point');
    attachNode(doc.nodes, light, null);
    const cache = new GeometryCache();
    const built = buildLayoutScene(doc, { cache });
    const first = built.objects.get(light.id)!;
    expect(first.userData.isElementLight).toBe(true);

    light.transform.pos = [1, 1, 1];
    light.light.intensity = 5;
    applyElementLights(built.root, doc, built.objects);
    const again = built.objects.get(light.id)!;
    // 换对象 = 拖 gizmo 时手柄脱手（见 `applyElementLights` 的注释）。
    expect(again).toBe(first);
    expect((again as THREE.PointLight).intensity).toBe(5);
    expect(again.position.toArray()).toEqual([1, 1, 1]);

    // 类型变了必须换实例：PointLight 没有张角，硬复用会丢掉它。
    light.light.type = 'spot';
    applyElementLights(built.root, doc, built.objects);
    const spot = built.objects.get(light.id) as THREE.SpotLight;
    expect(spot).not.toBe(first);
    expect(spot.isSpotLight).toBe(true);
    expect(first.parent).toBeNull();

    // 文档里删掉 → 灯也从树与表里消失（含它的 target）。
    detachNode(doc.nodes, light.id);
    applyElementLights(built.root, doc, built.objects);
    expect(built.objects.get(light.id)).toBeUndefined();
    expect(spot.parent).toBeNull();
    built.dispose();
    cache.dispose();
  });

  it('元素光源参数不进视口的「内容」签名，但进光照签名', () => {
    const doc = createLayoutDoc();
    const light = makeLightNode('point');
    attachNode(doc.nodes, light, null);
    const contentA = docSignature(doc, { lightParams: false });
    const litA = elementLightSignature(doc);
    light.light.intensity = 33;
    light.transform.pos = [3, 0, 0];
    expect(docSignature(doc, { lightParams: false })).toBe(contentA);
    expect(elementLightSignature(doc)).not.toBe(litA);
    // 片段渲染（默认参数）必须因为改灯而重建，否则出图用的是上一版的光。
    expect(docSignature(doc)).not.toBe(docSignature(doc, { lightParams: false }));
  });

  it('文档签名对相机/节点都敏感', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    attachNode(doc.nodes, a, null);
    const s1 = docSignature(doc);
    doc.camera.pos = [0, 1, 2];
    const s2 = docSignature(doc);
    a.transform.pos = [1, 0, 0];
    const s3 = docSignature(doc);
    expect(s1).not.toBe(s2);
    expect(s2).not.toBe(s3);
  });
});

/* --------------------------------------------------------------- 转换 */

describe('草稿 → three 片段', () => {
  it('生成的代码能过编译守卫，且带 create / 相机 / 灯光', () => {
    const doc = createLayoutDoc();
    const box = makeShapeNode('box');
    box.transform.pos = [-1, 0.5, 0];
    const ball = makeShapeNode('sphere');
    attachNode(doc.nodes, box, null);
    attachNode(doc.nodes, ball, null);
    const res = layoutToThreeCode(doc);
    expect(res.ok).toBe(true);
    expect(res.code).toContain('function create(THREE, ctx)');
    expect(res.code).toContain('new THREE.BoxGeometry(');
    expect(res.code).toContain('new THREE.SphereGeometry(');
    expect(res.code).toContain('scene.add(');
    const compiled = compileThreeCode(res.code);
    expect(compiled.ok, compiled.ok ? '' : compiled.error).toBe(true);
  });

  it('布尔节点烘成顶点（片段里没有 CSG）', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    const b = makeShapeNode('sphere');
    attachNode(doc.nodes, a, null);
    attachNode(doc.nodes, b, null);
    const id = makeBoolean(doc.nodes, [a.id, b.id], 'subtract');
    expect(id).toBeTruthy();
    const res = layoutToThreeCode(doc);
    expect(res.ok).toBe(true);
    expect(res.code).toContain('baked(');
    expect(compileThreeCode(res.code).ok).toBe(true);
  });

  it('元素光源转成 three 灯（含 target），代码能过编译守卫', () => {
    const doc = createLayoutDoc();
    const box = makeShapeNode('box');
    attachNode(doc.nodes, box, null);
    const point = makeLightNode('point');
    point.transform.pos = [1, 2, 3];
    const spot = makeLightNode('spot');
    attachNode(doc.nodes, point, null);
    attachNode(doc.nodes, spot, null);
    const res = layoutToThreeCode(doc);
    expect(res.ok).toBe(true);
    expect(res.code).toContain('new THREE.PointLight(');
    expect(res.code).toContain('new THREE.SpotLight(');
    // 聚光靠 target 定方向，target 必须进场景图（否则方向恒指向原点）。
    expect(res.code).toContain('.target.position.set(');
    const compiled = compileThreeCode(res.code);
    expect(compiled.ok, compiled.ok ? '' : compiled.error).toBe(true);
  });
});

/* --------------------------------------------------------------- Agent 操作层 */

describe('applyLayoutEdit', () => {
  it('add / update / remove 都改到文档上', () => {
    const doc = createLayoutDoc();
    const r1 = applyLayoutEdit(doc, { op: 'add', add: { type: 'torus', params: { radius: 2 } } });
    expect(r1.nodeId).toBeTruthy();
    const node = findNode(doc.nodes, r1.nodeId!) as LayoutShape;
    expect(node.shape.params.radius).toBe(2);

    applyLayoutEdit(doc, {
      op: 'update',
      nodeId: r1.nodeId!,
      name: '环',
      transform: { pos: [1, 2, 3] },
      material: { color: '#112233' },
    });
    expect(node.name).toBe('环');
    expect(node.transform.pos).toEqual([1, 2, 3]);
    expect(node.material.color).toBe('#112233');

    applyLayoutEdit(doc, { op: 'remove', nodeIds: [r1.nodeId!] });
    expect(doc.nodes).toHaveLength(0);
  });

  it('addLight 建灯、update.light 改参并夹紧、拼错字段报错', () => {
    const doc = createLayoutDoc();
    const boxA = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    const boxB = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    const gid = applyLayoutEdit(doc, { op: 'group', nodeIds: [boxA, boxB] }).nodeId!;
    const r = applyLayoutEdit(doc, {
      op: 'addLight',
      addLight: { lightType: 'spot', parentId: gid, position: [2, 3, 4], light: { intensity: 12, angle: 500 } },
    });
    const light = findNode(doc.nodes, r.nodeId!) as LayoutLight;
    expect(light.kind).toBe('light');
    expect(light.light.type).toBe('spot');
    expect(light.light.angle).toBe(89); // 夹到上限
    expect(light.transform.pos).toEqual([2, 3, 4]);

    const boxId = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    // 灯只能挂在组下面：挂到形状 / 布尔上等于「存了但不亮」。
    expect(() => applyLayoutEdit(doc, { op: 'addLight', addLight: { lightType: 'point', parentId: boxId } })).toThrow();

    applyLayoutEdit(doc, { op: 'update', nodeId: light.id, light: { intensity: 999, color: '#ff0000' } });
    expect(light.light.intensity).toBe(200);
    expect(light.light.color).toBe('#ff0000');
    expect(() => applyLayoutEdit(doc, { op: 'update', nodeId: light.id, light: { brightness: 2 } as never })).toThrow();
    // 材质面在灯上是明确拒绝，而不是静默忽略。
    expect(() => applyLayoutEdit(doc, { op: 'update', nodeId: light.id, material: { color: '#ffffff' } })).toThrow();
  });

  it('未知参数键 / 未知形状 / 坏父级都抛（不静默）', () => {
    const doc = createLayoutDoc();
    const id = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    expect(() => applyLayoutEdit(doc, { op: 'add', add: { type: 'nope' } })).toThrow();
    expect(() => applyLayoutEdit(doc, { op: 'update', nodeId: id, params: { junk: 1 } })).toThrow();
    expect(() => applyLayoutEdit(doc, { op: 'add', add: { type: 'box', parentId: id } })).toThrow();
  });

  it('group / boolean 要求同层级', () => {
    const doc = createLayoutDoc();
    const a = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    const b = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    const gid = applyLayoutEdit(doc, { op: 'group', nodeIds: [a, b] }).nodeId!;
    expect(findNode(doc.nodes, gid)?.kind).toBe('group');
    const c = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    expect(() => applyLayoutEdit(doc, { op: 'boolean', nodeIds: [a, c], boolOp: 'union' })).toThrow();
    expect(() => applyLayoutEdit(doc, { op: 'ungroup', nodeId: c })).toThrow();
  });

  it('读视图不给轮廓正文（只给长度）', () => {
    const doc = createLayoutDoc();
    const path = 'M0 0 L10 0 L10 10 Z';
    const n = makeShapeNode('extrude', { path });
    attachNode(doc.nodes, n, null);
    const view = layoutReadView('c', doc, false);
    const node = view.nodes[0]!;
    expect(node.pathChars).toBe(path.length);
    expect((node as unknown as { path?: string }).path).toBeUndefined();
  });

  it('a 扁平参数 → LayoutEditInput（三条入口共用）', () => {
    const input = layoutEditFromArgs({ op: 'add', type: 'box', position: [1, 2, 3], params: { width: 2 } });
    expect(input.op).toBe('add');
    if (input.op === 'add') {
      expect(input.add.type).toBe('box');
      expect(input.add.position).toEqual([1, 2, 3]);
      expect(input.add.params).toEqual({ width: 2 });
    }
    expect(() => layoutEditFromArgs({ op: 'nope' })).toThrow();
  });
});

/* --------------------------------------------------------------- 生成器 / 材质 / 光照 */

describe('生成器目录', () => {
  it('每个参数键都有默认值，合并时夹紧并丢掉未知键', () => {
    for (const def of GENERATORS) {
      const params = defaultGenParams(def.type);
      for (const p of def.params) expect(params[p.key]).toBe(p.default);
    }
    const merged = mergeGenParams('array', { count: 999, mode: 'nope', axis: 'z', junk: 1 } as never);
    expect(merged.count).toBe(48);
    expect(merged.mode).toBe('linear');
    expect(merged.axis).toBe('z');
    expect(merged.junk).toBeUndefined();
  });

  it('清洗：生成器只留在形状下面，类型不认的丢掉', () => {
    const doc = sanitizeLayoutDoc({
      nodes: [
        { kind: 'gen', id: 'root-gen', gen: { type: 'array' } },
        {
          kind: 'shape',
          id: 's',
          shape: { type: 'box' },
          children: [
            { kind: 'gen', id: 'g1', gen: { type: 'array', params: { count: 999 } } },
            { kind: 'gen', id: 'g2', gen: { type: 'nope' } },
            { kind: 'shape', id: 'sneak', shape: { type: 'box' } },
          ],
        },
      ],
    });
    expect(doc.nodes).toHaveLength(1);
    const shape = doc.nodes[0] as LayoutShape;
    expect(shape.children?.map((c) => c.id)).toEqual(['g1']);
    const gen = shape.children![0] as unknown as { gen: { params: Record<string, number> } };
    expect(gen.gen.params.count).toBe(48);
  });

  it('材质清洗补上自发光默认值', () => {
    const doc = sanitizeLayoutDoc({
      nodes: [
        {
          kind: 'shape',
          id: 's',
          shape: { type: 'box' },
          material: { emissive: 'red', emissiveIntensity: 99 },
        },
      ],
    });
    const m = (doc.nodes[0] as LayoutShape).material;
    expect(m.emissive).toBe('#000000'); // 非 hex 回落
    expect(m.emissiveIntensity).toBe(8); // 上限
  });
});

describe('生成器几何', () => {
  const tris = (g: THREE.BufferGeometry): number => {
    const idx = g.getIndex();
    return (idx ? idx.count : g.getAttribute('position').count) / 3;
  };

  it('阵列复制 n 份（含原件），沿轴拉开', () => {
    const params = defaultShapeParams('box');
    const base = buildShapeGeometry('box', params, 1);
    const arr = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'array', params: { mode: 'linear', axis: 'x', count: 5, spacing: 2, stepScale: 1, spin: 0 } },
    ]);
    expect(tris(arr.geo)).toBeCloseTo(tris(base.geo) * 5, 5);
    arr.geo.computeBoundingBox();
    expect(arr.geo.boundingBox!.max.x).toBeGreaterThan(5);
  });

  it('环形阵列绕轴排布，包围盒在两个方向上都变大', () => {
    const params = defaultShapeParams('box');
    const base = buildShapeGeometry('box', params, 1);
    base.geo.computeBoundingBox();
    const ring = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'array', params: { mode: 'radial', axis: 'y', count: 8, radius: 4, sweep: 360 } },
    ]);
    ring.geo.computeBoundingBox();
    expect(ring.geo.boundingBox!.max.x).toBeGreaterThan(base.geo.boundingBox!.max.x + 2);
    expect(ring.geo.boundingBox!.max.z).toBeGreaterThan(base.geo.boundingBox!.max.z + 2);
    expect(ring.geo.boundingBox!.max.y).toBeCloseTo(base.geo.boundingBox!.max.y, 3);
  });

  it('扭曲改顶点、不改高度；锥化把远端截面放大', () => {
    const params = defaultShapeParams('box');
    const base = buildShapeGeometry('box', params, 1);
    const twisted = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'twist', params: { angle: 180, axis: 'y', taper: 1 } },
    ]);
    const at = (g: THREE.BufferGeometry): number[] =>
      Array.from((g.getAttribute('position') as THREE.BufferAttribute).array as Float32Array).slice(0, 48);
    expect(at(twisted.geo)).not.toEqual(at(base.geo));

    const tapered = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'twist', params: { angle: 0, axis: 'y', taper: 2 } },
    ]);
    tapered.geo.computeBoundingBox();
    base.geo.computeBoundingBox();
    expect(tapered.geo.boundingBox!.max.x).toBeCloseTo(base.geo.boundingBox!.max.x * 2, 3);
    expect(tapered.geo.boundingBox!.max.y).toBeCloseTo(base.geo.boundingBox!.max.y, 3);
  });

  it('线框：盒子的 12 条棱各长一根四棱柱，原表面消失', () => {
    const params = defaultShapeParams('box');
    const base = buildShapeGeometry('box', params, 1);
    const wire = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'wireframe', params: { thickness: 0.02, mode: 'all', angle: 30, surface: 'frame' } },
    ]);
    expect(tris(base.geo)).toBe(12);
    expect(tris(wire.geo)).toBe(12 * 16);
  });

  it('线框：球面「锐边」没有锐边时退回全部边', () => {
    const params = { ...defaultShapeParams('uvsphere'), lon: 10, lat: 6 };
    const base = buildShapeGeometry('uvsphere', params, 1);
    const sharp = buildShapeGeometry('uvsphere', params, 1, undefined, [
      { type: 'wireframe', params: { thickness: 0.01, mode: 'sharp', angle: 30 } },
    ]);
    expect(tris(base.geo)).toBeGreaterThan(0);
    expect(tris(sharp.geo)).toBeGreaterThan(tris(base.geo));
  });

  it('线框：保留表面时两份几何都在', () => {
    const params = defaultShapeParams('box');
    const base = buildShapeGeometry('box', params, 1);
    const both = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'wireframe', params: { thickness: 0.02, mode: 'all', angle: 30, surface: 'both' } },
    ]);
    expect(tris(both.geo)).toBe(tris(base.geo) + 12 * 16);
  });

  it('倒角：盒子的棱长带、顶点补片，外轮廓不变', () => {
    const params = defaultShapeParams('box');
    const base = buildShapeGeometry('box', params, 1);
    const bev = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'bevel', params: { width: 0.1, angle: 30 } },
    ]);
    expect(tris(bev.geo)).toBeGreaterThan(tris(base.geo));
    bev.geo.computeBoundingBox();
    base.geo.computeBoundingBox();
    expect(bev.geo.boundingBox!.max.x).toBeCloseTo(base.geo.boundingBox!.max.x, 3);
    const pos = bev.geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i))).toBe(true);
    }
  });

  it('倒角：角度阈值高于所有二面角时原样返回', () => {
    const params = { ...defaultShapeParams('uvsphere'), lon: 8, lat: 5 };
    const base = buildShapeGeometry('uvsphere', params, 1);
    const bev = buildShapeGeometry('uvsphere', params, 1, undefined, [
      { type: 'bevel', params: { width: 0.02, angle: 89 } },
    ]);
    expect(tris(bev.geo)).toBe(tris(base.geo));
  });

  it('面数上限把份数压下来并标记（不是让页面卡死）', () => {
    const params = { ...defaultShapeParams('uvsphere'), lon: 64, lat: 48 };
    const base = buildShapeGeometry('uvsphere', params, 1);
    const per = tris(base.geo);
    const out = buildShapeGeometry('uvsphere', params, 1, undefined, [
      { type: 'array', params: { count: 48, spacing: 3 } },
    ]);
    expect(out.genClipped).toBe(true);
    expect(tris(out.geo)).toBeGreaterThan(per);
    expect(tris(out.geo)).toBeLessThanOrEqual(GEN_MAX_TRIS * 1.001);
  });

  it('多个生成器按顺序叠加', () => {
    const params = defaultShapeParams('box');
    const out = buildShapeGeometry('box', params, 1, undefined, [
      { type: 'array', params: { count: 3, spacing: 2 } },
      { type: 'twist', params: { angle: 0, axis: 'y', taper: 2 } },
    ]);
    expect(tris(out.geo)).toBeCloseTo(36, 5);
    out.geo.computeBoundingBox();
    expect(out.geo.boundingBox!.max.y).toBeCloseTo(0.8, 3);
  });

  it('界面副本带上生成器，并且是新引用', () => {
    const doc = createLayoutDoc();
    const n = makeShapeNode('box');
    attachNode(doc.nodes, n, null);
    const g = makeGenNode('array');
    attachNode(doc.nodes, g, n.id);
    const copy = cloneNodesForView(doc.nodes)[0] as LayoutShape;
    expect(copy.children?.[0]?.id).toBe(g.id);
    expect(copy.children?.[0]).not.toBe(g);
  });
});

describe('材质自发光与光照颜色', () => {
  it('自发光进材质，太阳 / 环境光颜色进灯', () => {
    const doc = createLayoutDoc();
    doc.scene.sun.color = '#ff0000';
    doc.scene.ambientColor = '#00ff00';
    const n = makeShapeNode('box');
    n.material.emissive = '#112233';
    n.material.emissiveIntensity = 2.5;
    attachNode(doc.nodes, n, null);
    const cache = new GeometryCache();
    const built = buildLayoutScene(doc, { cache });
    const mat = (built.objects.get(n.id) as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHexString()).toBe('112233');
    expect(mat.emissiveIntensity).toBe(2.5);
    const lights = built.root.children.filter((c) => c.userData.isLight) as THREE.Light[];
    expect(
      lights.some((l) => l instanceof THREE.DirectionalLight && l.color.getHexString() === 'ff0000'),
    ).toBe(true);
    expect(
      lights.some((l) => l instanceof THREE.AmbientLight && l.color.getHexString() === '00ff00'),
    ).toBe(true);
    built.dispose();
    cache.dispose();
  });

  it('签名对自发光 / 光色 / 生成器参数都敏感', () => {
    const doc = createLayoutDoc();
    const n = makeShapeNode('box');
    attachNode(doc.nodes, n, null);
    const s1 = docSignature(doc);
    n.material.emissive = '#ffffff';
    const s2 = docSignature(doc);
    doc.scene.ambientColor = '#123456';
    const s3 = docSignature(doc);
    const g = makeGenNode('array', { params: { count: 9 } });
    attachNode(doc.nodes, g, n.id);
    const s4 = docSignature(doc);
    g.gen.params.count = 3;
    const s5 = docSignature(doc);
    expect(new Set([s1, s2, s3, s4, s5]).size).toBe(5);
  });

  it('转换出的代码带自发光 / 光色，生成器烘成顶点且能编译', () => {
    const doc = createLayoutDoc();
    doc.scene.sun.color = '#ffcc00';
    doc.scene.ambientColor = '#334455';
    const n = makeShapeNode('box');
    n.material.color = '#fff'; // 三位 hex 也要生成 0xffffff，而不是 0x000fff
    n.material.emissive = '#00ff88';
    n.material.emissiveIntensity = 2;
    attachNode(doc.nodes, n, null);
    attachNode(doc.nodes, makeGenNode('array', { params: { count: 4 } }), n.id);
    const res = layoutToThreeCode(doc);
    expect(res.ok).toBe(true);
    expect(res.code).toContain('color: 0xffffff');
    expect(res.code).toContain('emissive: 0x00ff88');
    expect(res.code).toContain('DirectionalLight(0xffcc00');
    expect(res.code).toContain('AmbientLight(0x334455');
    expect(res.code).toContain('baked(');
    const compiled = compileThreeCode(res.code);
    expect(compiled.ok, compiled.ok ? '' : compiled.error).toBe(true);
  });
});

describe('生成器的 Agent 入口', () => {
  it('generator 挂在形状下；update 改参数；remove 删掉', () => {
    const doc = createLayoutDoc();
    const shapeId = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    const genId = applyLayoutEdit(doc, {
      op: 'generator',
      nodeId: shapeId,
      genType: 'array',
      params: { count: 4 },
    }).nodeId!;
    const gen = findNode(doc.nodes, genId)!;
    expect(gen.kind).toBe('gen');
    expect(findParent(doc.nodes, genId)?.id).toBe(shapeId);

    applyLayoutEdit(doc, { op: 'update', nodeId: genId, params: { count: 7 } });
    expect(
      (findNode(doc.nodes, genId) as unknown as { gen: { params: { count: number } } }).gen.params.count,
    ).toBe(7);

    const view = layoutReadView('c', doc);
    expect(view.counts.generators).toBe(1);
    expect(view.nodes[0]!.children?.[0]!.kind).toBe('gen');
    expect(view.nodes[0]!.children?.[0]!.gen?.type).toBe('array');

    applyLayoutEdit(doc, { op: 'remove', nodeIds: [genId] });
    expect(layoutReadView('c', doc).counts.generators).toBe(0);
  });

  it('错的目标 / 未知类型 / 生成器的变换与材质都抛错', () => {
    const doc = createLayoutDoc();
    const shapeId = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    expect(() => applyLayoutEdit(doc, { op: 'generator', nodeId: shapeId, genType: 'nope' })).toThrow();
    const genId = applyLayoutEdit(doc, { op: 'generator', nodeId: shapeId, genType: 'twist' }).nodeId!;
    expect(() => applyLayoutEdit(doc, { op: 'generator', nodeId: genId, genType: 'array' })).toThrow();
    expect(() =>
      applyLayoutEdit(doc, { op: 'update', nodeId: genId, transform: { pos: [1, 0, 0] } }),
    ).toThrow();
    expect(() =>
      applyLayoutEdit(doc, { op: 'update', nodeId: genId, material: { color: '#ffffff' } }),
    ).toThrow();
    expect(() => applyLayoutEdit(doc, { op: 'group', nodeIds: [shapeId, genId] })).toThrow();
    expect(() => applyLayoutEdit(doc, { op: 'update', nodeId: genId, params: { junk: 1 } })).toThrow();
  });

  it('扁平参数 → generator op（三条入口共用）', () => {
    const input = layoutEditFromArgs({ op: 'generator', nodeId: 's1', genType: 'wireframe', params: { thickness: 0.02 } });
    expect(input.op).toBe('generator');
    if (input.op === 'generator') {
      expect(input.nodeId).toBe('s1');
      expect(input.genType).toBe('wireframe');
      expect(input.params).toEqual({ thickness: 0.02 });
    }
  });
});

/* --------------------------------------------------------------- 半边结构 */

describe('半边结构', () => {
  it('盒子：焊点 + 共面合并 → 8 顶点 / 12 棱 / 6 个四边形面', () => {
    const soup = geometryToSoup(new THREE.BoxGeometry(1.6, 1.6, 1.6));
    expect(soup.pos.length / 3).toBe(8);
    expect(soup.faces.length).toBe(6);
    const he = halfEdgeFromSoup(soup);
    expect(he.vertices).toHaveLength(8);
    expect(he.faces).toHaveLength(6);
    expect(he.edges).toHaveLength(12);
    expect(he.faces.every((f) => f.loop.length === 4)).toBe(true);
    expect(he.nonManifold).toBe(false);
    expect(edgeAngleDeg(he, 0)).toBeCloseTo(90, 2);
    // 闭合：每条半边的 twin 都存在
    expect(he.halfEdges.every((h) => h.twin >= 0)).toBe(true);
  });

  it('UV 球：接缝焊上、三角面不被误合并', () => {
    const soup = geometryToSoup(new THREE.SphereGeometry(1, 12, 8));
    // 两极 + 7 圈 × 12 经
    expect(soup.pos.length / 3).toBe(2 + 7 * 12);
    const he = halfEdgeFromSoup(soup);
    expect(he.nonManifold).toBe(false);
    expect(he.halfEdges.every((h) => h.twin >= 0)).toBe(true);
    expect(he.edges.length).toBeGreaterThan(0);
  });

  it('开口网格保留边界边（穹顶）', () => {
    const built = buildShapeGeometry('dome', defaultShapeParams('dome'), 1);
    const he = halfEdgeFromSoup(geometryToSoup(built.geo));
    expect(he.halfEdges.some((h) => h.twin < 0)).toBe(true);
    expect(he.nonManifold).toBe(false);
  });

  it('线框几何：盒子的 12 条棱 → 144 个三角面', () => {
    const out = wireframeGeometry(new THREE.BoxGeometry(1.6, 1.6, 1.6), {
      thickness: 0.02,
      mode: 'all',
      angleDeg: 30,
      keepSurface: false,
    });
    expect(out.ok).toBe(true);
    const pos = out.geo.getAttribute('position');
    expect(pos.count / 3).toBe(12 * 16);
  });
});

/* --------------------------------------------------------------- 可编辑网格 */

describe('可编辑网格', () => {
  it('挤出：原面换成新面 + 边界侧壁，顶点沿法线抬起', () => {
    const soup = geometryToSoup(new THREE.BoxGeometry(1, 1, 1));
    // 取顶面（y == 0.5 的那个四边形），沿 +Y 挤出
    const faceIndex = soup.faces.findIndex((f) => f.every((i) => Math.abs(soup.pos[i * 3 + 1]! - 0.5) < 1e-6));
    expect(faceIndex).toBeGreaterThanOrEqual(0);
    const before = soup.faces[faceIndex]!;
    const after = extrudeFaces(soup, [faceIndex], 0.5)!;
    expect(after.pos.length / 3).toBe(soup.pos.length / 3 + before.length);
    // 6 - 1 + 4 侧壁 + 1 顶面
    expect(after.faces.length).toBe(soup.faces.length - 1 + before.length + 1);
    const y1 = Math.max(...after.faces.flat().map((i) => after.pos[i * 3 + 1]!));
    expect(y1).toBeCloseTo(1, 5);
  });

  it('删面：保留其余面；删到只剩一个面时压缩掉孤立顶点', () => {
    const soup = geometryToSoup(new THREE.BoxGeometry(1, 1, 1));
    const one = deleteFaces(soup, [1, 2, 3, 4, 5])!;
    expect(one.faces).toHaveLength(1);
    const compact = compactMesh(one);
    expect(compact.pos.length / 3).toBe(4);
    expect(deleteFaces(soup, [0, 1, 2, 3, 4, 5])).toBeNull();
  });

  it('清洗：坏面逐条丢弃，网格仍然打开', () => {
    const doc = sanitizeLayoutDoc({
      nodes: [
        {
          kind: 'mesh',
          id: 'm',
          pos: [0, 0, 0, 1, 0, 0, 0, 1, 0, 9, 9, 9],
          faces: [[0, 1, 2], [0, 1, 9], [0, 0, 1], [0, 1, 2, 2]],
          material: { color: '#112233' },
        },
      ],
    });
    expect(doc.nodes).toHaveLength(1);
    const mesh = doc.nodes[0] as LayoutMesh;
    expect(mesh.kind).toBe('mesh');
    expect(mesh.faces).toEqual([[0, 1, 2]]);
    expect(mesh.material.color).toBe('#112233');
  });

  it('烘焙：盒子 → 6 个四边形面 / 8 顶点，名称、变换、材质都保留', () => {
    const doc = createLayoutDoc();
    const n = makeShapeNode('box', { name: '盒' });
    n.transform.pos = [1, 2, 3];
    n.material.color = '#abcdef';
    attachNode(doc.nodes, n, null);
    const res = bakeNode(doc, n.id);
    expect(res.ok).toBe(true);
    const mesh = findNode(doc.nodes, res.nodeId!) as LayoutMesh;
    expect(mesh.kind).toBe('mesh');
    expect(mesh.faces).toHaveLength(6);
    expect(mesh.pos.length / 3).toBe(8);
    expect(mesh.name).toBe('盒');
    expect(mesh.transform.pos).toEqual([1, 2, 3]);
    expect(mesh.material.color).toBe('#abcdef');
    expect(doc.nodes).toHaveLength(1);
  });
});

describe('网格的 Agent 入口', () => {
  it('meshMove / meshExtrude / meshDelete 改到文档上', () => {
    const doc = createLayoutDoc();
    const shapeId = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    const baked = bakeNode(doc, shapeId);
    expect(baked.ok).toBe(true);
    const id = baked.nodeId!;
    const before = (findNode(doc.nodes, id) as LayoutMesh).pos[0]!;

    applyLayoutEdit(doc, { op: 'meshMove', nodeId: id, indices: [0], delta: [0.25, 0, 0] });
    expect((findNode(doc.nodes, id) as LayoutMesh).pos[0]).toBeCloseTo(before + 0.25, 5);

    applyLayoutEdit(doc, { op: 'meshExtrude', nodeId: id, faces: [0], distance: 0.3 });
    const extruded = findNode(doc.nodes, id) as LayoutMesh;
    expect(extruded.faces.length).toBe(6 - 1 + 4 + 1);

    applyLayoutEdit(doc, { op: 'meshDelete', nodeId: id, faces: [0] });
    expect((findNode(doc.nodes, id) as LayoutMesh).faces.length).toBe(9);

    const view = layoutReadView('c', doc);
    expect(view.counts.meshes).toBe(1);
    expect(view.nodes[0]!.kind).toBe('mesh');
    expect(view.nodes[0]!.mesh?.faces).toBe(9);
  });

  it('坏索引 / 非网格 / 空面集都抛', () => {
    const doc = createLayoutDoc();
    const shapeId = applyLayoutEdit(doc, { op: 'add', add: { type: 'box' } }).nodeId!;
    expect(() => applyLayoutEdit(doc, { op: 'meshMove', nodeId: shapeId, indices: [0], delta: [1, 0, 0] })).toThrow();
    const id = bakeNode(doc, shapeId).nodeId!;
    expect(() => applyLayoutEdit(doc, { op: 'meshMove', nodeId: id, indices: [999], delta: [1, 0, 0] })).toThrow();
    expect(() => applyLayoutEdit(doc, { op: 'meshDelete', nodeId: id, faces: [] })).toThrow();
  });
});

/* --------------------------------------------------------------- 数学 */

describe('mat4 分解', () => {
  it('组合后分解回原值（含旋转）', () => {
    const pos: [number, number, number] = [1, -2, 3];
    const rot: [number, number, number] = [15, 40, -70];
    const scl: [number, number, number] = [2, 0.5, 1.5];
    const back = mat4Decompose(mat4Compose(pos, rot, scl));
    expect(back.pos.map((v) => +v.toFixed(4))).toEqual(pos);
    expect(back.rot.map((v) => +v.toFixed(4))).toEqual(rot);
    expect(back.scl.map((v) => +v.toFixed(4))).toEqual(scl);
  });
});

/* --------------------------------------------------------------- 快照 */

describe('walkNodes', () => {
  it('父在子前，返回 false 不再下钻', () => {
    const doc = createLayoutDoc();
    const a = makeShapeNode('box');
    attachNode(doc.nodes, a, null);
    groupNodes(doc.nodes, [a.id]);
    const seen: string[] = [];
    walkNodes(doc.nodes, (n) => {
      seen.push(n.kind);
    });
    expect(seen).toEqual(['group', 'shape']);
    const skipped: string[] = [];
    walkNodes(doc.nodes, (n) => {
      skipped.push(n.kind);
      return false;
    });
    expect(skipped).toEqual(['group']);
  });
});
