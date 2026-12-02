import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  attachNode,
  cloneNodesForView,
  createLayoutDoc,
  detachNode,
  findNode,
  groupNodes,
  makeBoolean,
  makeShapeNode,
  sanitizeLayoutDoc,
  ungroupNode,
  walkNodes,
  type LayoutGroup,
  type LayoutShape,
} from '../../src/layout3d/document';
import { defaultShapeParams, mergeShapeParams, shapeDef, SHAPES } from '../../src/layout3d/primitives';
import { buildShapeGeometry } from '../../src/layout3d/geometry';
import { booleanGeometry } from '../../src/layout3d/csg';
import { buildLayoutScene, GeometryCache, docSignature } from '../../src/layout3d/build';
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
