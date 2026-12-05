/**
 * viewport.ts — 3D 草稿编辑器的画面：相机、拾取、框选、变换手柄、网格。
 *
 * ## 这里**不持有文档**
 *
 * 文档在 store 里，视口每帧从 `getDoc()` 读。写回去一律走回调（`onCamera` /
 * `onTransforms`），由 `layout-state` 调 store —— 组件与视口都不直接改工程。
 *
 * ## 两台相机
 *
 * 透视与正交各一台，切换时换的是 `renderer.render` 的入参（`TransformControls`
 * 的 `camera` 也一起换）。用一台相机 + 改 fov 去「近似」正交是行不通的：
 * 正交没有透视收敛，那不是参数，是投影矩阵的种类。
 *
 * ## 拖拽时为什么不能重建场景
 *
 * `TransformControls` 拖的是**场景里的那个 Object3D**。如果每次文档变更都
 * 重建对象树（那是正确做法，见 `build.ts`），中途对象就被换掉、gizmo 脱开，
 * 表现是「拖到一半手柄消失、物体弹回去」。所以拖拽期间只同步**没被拖的那些**
 * 对象，重建推迟到 `dragging-changed = false`。
 *
 * ## 交互约定（与需求一一对应）
 *
 * | 输入 | 行为 |
 * |---|---|
 * | 左键点 | 选中（Shift 加/取消选） |
 * | 左键拖 | 框选 |
 * | 右键拖 | 转相机（Shift+右键 = 平移） |
 * | 中键拖 | 平移相机 |
 * | 滚轮 | 推拉相机（正交时改高度） |
 * | 右键点（没拖） | 菜单 |
 */

import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import {
  GeometryCache,
  applyElementLights,
  applyLighting,
  boundsOf,
  buildLayoutScene,
  docSignature,
  elementLightSignature,
  type BuiltLayout,
  type LayoutStats,
  type LayoutStyle,
} from '../../layout3d/build';
import {
  ancestorIds,
  type Layout3DDoc,
  type LayoutCameraSettings,
  type LayoutMesh,
  type LayoutTransform,
} from '../../layout3d/document';
import { halfEdgeFromSoup, type HalfEdgeMesh } from '../../layout3d/half-edge';
import { faceNormal as faceNormalOf } from '../../layout3d/mesh-edit';
import type { EditMode, LayoutTool, MeshSelection } from './layout-state.svelte';
import type { MessageKey } from '../../i18n/locales';

export interface ViewportHooks {
  getDoc: () => Layout3DDoc | null;
  getSelection: () => readonly string[];
  getStyle: () => LayoutStyle;
  getGrid: () => boolean;
  getTool: () => LayoutTool;
  /** 「以原点为操作中心」：创建与 gizmo 都落在世界原点。 */
  getPivotAtOrigin: () => boolean;
  getEditMode: () => EditMode;
  /** 当前单选的可编辑网格（没有 = null）。 */
  getMeshNode: () => LayoutMesh | null;
  getMeshSel: () => MeshSelection | null;

  onSelect: (ids: string[], mode: 'replace' | 'add' | 'toggle') => void;
  onMenu: (x: number, y: number) => void;
  onCamera: (patch: Partial<LayoutCameraSettings>, live: boolean) => void;
  onTransforms: (list: { id: string; transform: LayoutTransform }[], live: boolean) => void;
  onMeshSelect: (
    nodeId: string,
    mode: Exclude<EditMode, 'object'>,
    picked: { verts: number[]; edges?: number[]; faces?: number[] },
    additive: boolean,
  ) => void;
  onMeshVerts: (
    nodeId: string,
    verts: { index: number; pos: [number, number, number] }[],
    live: boolean,
  ) => void;
  onGestureStart: () => void;
  onGestureEnd: (label: MessageKey) => void;
  /** 需要重画界面（选中变了 / 场景重建了）。 */
  onChanged: () => void;
}

export interface LayoutViewport {
  resize(): void;
  /** 文档 / 选择 / 显示开关变化后调用（内部按签名决定重建或只更新相机）。 */
  sync(): void;
  /** 「聚焦选中」/ 双击树节点。 */
  frame(ids: readonly string[]): void;
  refreshSelection(): void;
  /** 屏幕坐标 → 地面（y=0）上的世界点。点在相机背后 / 与地面平行时返回 null。 */
  groundAt(clientX: number, clientY: number): [number, number, number] | null;
  /** 画面正中央在地面上的落点（工具栏「+」用：那时指针不在画布上）。 */
  groundAtCenter(): [number, number, number] | null;
  stats(): LayoutStats;
  dispose(): void;
}

const ACCENT = 0xffc85a;
/** 创建元素时的落地面（y = 0）。 */
const GROUND = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

export function createViewport(canvas: HTMLCanvasElement, hooks: ViewportHooks): LayoutViewport {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const helpers = new THREE.Group();
  scene.add(helpers);

  const cache = new GeometryCache();
  let built: BuiltLayout | null = null;
  let contentSig = '';
  let lastStyle: LayoutStyle | null = null;
  let pendingRebuild = false;
  let dragging = false;

  const persp = new THREE.PerspectiveCamera(45, 1, 0.02, 2000);
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 2000);
  persp.position.set(6, 4, 8);
  ortho.position.set(6, 4, 8);
  let camera: THREE.Camera = persp;

  /**
   * 修饰键的当前状态。
   *
   * `objectChange` 里拿不到原始事件（它由 TransformControls 内部派发），
   * 所以在这几条入口上记录一份。用 `ev.ctrlKey` 而不是自己数 keydown：
   * 拖到一半按下 Ctrl 也会在下一次 pointermove 里带出来。
   */
  const mods = { ctrl: false, alt: false };
  const trackMods = (ev: PointerEvent | KeyboardEvent | MouseEvent): void => {
    mods.ctrl = ev.ctrlKey || ev.metaKey;
    mods.alt = ev.altKey;
  };

  const grid = new THREE.GridHelper(40, 40, 0x39404d, 0x22262f);
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.55;
  helpers.add(grid);

  /* ------------------------------------------------------------- 手柄 */
  const gizmo = new TransformControls(persp, canvas);
  gizmo.setSize(0.9);
  gizmo.setSpace('world');
  scene.add(gizmo.getHelper());
  /*
   * 悬停高亮由 gizmo 自己在 `axis` 变化时派发 `change`，而我们的渲染是**按需**的
   * —— 不监听它，指针移到箭头上的那一刻不会重画，看起来就是「hover 不亮」。
   */
  gizmo.addEventListener('change', () => schedule());

  /**
   * 拖动中的状态。**driver** 是 gizmo 真正牵着的那个对象：
   * 默认是选中元素自己；开了「以原点为操作中心」时是一个停在原点的代理。
   *
   * 位移/旋转/缩放全部换算成「相对 pivot」的增量再写到每个节点上 —— 这样
   * 两种模式共用一份数学，「绕原点转」与「绕自己转」只差一个 pivot 坐标。
   */
  interface DragNode {
    id: string;
    start: LayoutTransform;
    /** 局部包围盒的三个最小分量（Alt 单边缩放要用）。 */
    localMin: THREE.Vector3 | null;
  }
  let drag: {
    nodes: DragNode[];
    startPos: THREE.Vector3;
    startQuat: THREE.Quaternion;
    startScale: THREE.Vector3;
    pivot: boolean;
  } | null = null;

  /**
   * 顶点拖动。与对象拖动分开一套状态：作用对象是「一批顶点」，不是 Object3D；
   * gizmo 牵的是一个停在选中重心的代理。
   */
  let meshDrag: {
    nodeId: string;
    indices: number[];
    /** 拖动开始时的世界坐标（每帧从它算，避免误差累积）。 */
    startWorld: THREE.Vector3[];
    centroid: THREE.Vector3;
    invWorld: THREE.Matrix4;
    startPos: THREE.Vector3;
    startQuat: THREE.Quaternion;
    startScale: THREE.Vector3;
  } | null = null;

  /** 网格编辑的叠加层（点 / 线 / 面）。挂在网格对象下面，跟着它的变换走。 */
  let editOverlay: THREE.Group | null = null;
  let editHe: HalfEdgeMesh | null = null;
  let editHeNode: string | null = null;
  let editSig = '';

  /** 「以原点为操作中心」用的代理：没有几何，只给 gizmo 一个落点。 */
  const pivotProxy = new THREE.Object3D();
  pivotProxy.name = 'pivot-proxy';
  scene.add(pivotProxy);

  function quatOf(rot: readonly [number, number, number]): THREE.Quaternion {
    return new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        (rot[0] * Math.PI) / 180,
        (rot[1] * Math.PI) / 180,
        (rot[2] * Math.PI) / 180,
        'XYZ',
      ),
    );
  }

  function eulerOf(q: THREE.Quaternion): [number, number, number] {
    const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
    return [THREE.MathUtils.radToDeg(e.x), THREE.MathUtils.radToDeg(e.y), THREE.MathUtils.radToDeg(e.z)];
  }

  /**
   * 元素在自己局部空间里的最小角。Alt 单边缩放拿它当固定面。
   *
   * 走「世界包围盒 → 对象局部」的换算：旋转过的物体上它是个保守估计，
   * 但**方向对**（缩放仍然只朝 + 侧长），比对称缩放更接近用户的意思。
   */
  function localMinOf(obj: THREE.Object3D | undefined): THREE.Vector3 | null {
    if (!obj) return null;
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return null;
    const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const v = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      v.set(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z,
      ).applyMatrix4(inv);
      min.min(v);
    }
    return min;
  }

  gizmo.addEventListener('dragging-changed', (event) => {
    dragging = (event as unknown as { value: boolean }).value;
    if (dragging) {
      hooks.onGestureStart();
      if (beginMeshDrag()) return;
      const pivot = hooks.getPivotAtOrigin();
      const nodes: DragNode[] = hooks
        .getSelection()
        .map((id) => {
          const obj = built?.objects.get(id);
          const t = obj ? readTransform(obj) : null;
          return t ? { id, start: t, localMin: pivot ? null : localMinOf(obj) } : null;
        })
        .filter((x): x is DragNode => !!x);
      const driver = gizmo.object;
      drag = driver
        ? {
            nodes,
            startPos: driver.position.clone(),
            startQuat: driver.quaternion.clone(),
            startScale: driver.scale.clone(),
            pivot,
          }
        : null;
      return;
    }
    const wasMesh = !!meshDrag;
    meshDrag = null;
    drag = null;
    hooks.onGestureEnd(wasMesh ? 'l3d.mesh.move' : 'l3d.insp.transform');
    if (pendingRebuild) {
      pendingRebuild = false;
      rebuild();
    }
    if (wasMesh) refreshSelection();
    hooks.onChanged();
    schedule();
  });

  gizmo.addEventListener('objectChange', () => {
    const driver = gizmo.object;
    if (!driver) return;
    if (meshDrag) {
      applyMeshDrag(driver);
      return;
    }
    if (!drag) return;
    /*
     * 只有**平移**才认 driver 的位置变化。缩放模式下 TransformControls 只写
     * `scale`，位置一动不动 —— 但我们在上一帧把单边缩放的补偿写进了位置，
     * 于是这一帧读到的「位移」里混着上一帧自己的补偿，再叠一次就是指数发散
     * （实测拖一下跑出去 3.6 个单位）。
     */
    const mode = hooks.getTool();
    const dPos = mode === 'move' ? driver.position.clone().sub(drag.startPos) : new THREE.Vector3();
    const dQuat = driver.quaternion.clone().multiply(drag.startQuat.clone().invert()).normalize();
    const dScale = new THREE.Vector3(
      driver.scale.x / (drag.startScale.x || 1),
      driver.scale.y / (drag.startScale.y || 1),
      driver.scale.z / (drag.startScale.z || 1),
    );
    const pivot = drag.pivot ? new THREE.Vector3(0, 0, 0) : null;
    // 修饰键由本文件在 pointer / key 事件里记录（一处状态，避免两个镜像漂移）
    const snapGrid = mods.ctrl;
    const oneSided = mods.alt;

    const edits: { id: string; transform: LayoutTransform }[] = [];
    for (const node of drag.nodes) {
      const t = node.start;
      let next: LayoutTransform;
      if (drag.pivot) {
        // 绕原点：位置先转/缩放，再绕 pivot 旋转
        const p = new THREE.Vector3(t.pos[0] - pivot!.x, t.pos[1] - pivot!.y, t.pos[2] - pivot!.z);
        if (mode === 'rotate') {
          p.applyQuaternion(dQuat);
        } else if (mode === 'scale') {
          p.set(p.x * dScale.x, p.y * dScale.y, p.z * dScale.z);
        } else {
          p.add(dPos);
        }
        next = {
          pos: [p.x + pivot!.x, p.y + pivot!.y, p.z + pivot!.z],
          rot: mode === 'rotate' ? eulerOf(dQuat.clone().multiply(quatOf(t.rot))) : [...t.rot],
          scl: mode === 'scale' ? [t.scl[0] * dScale.x, t.scl[1] * dScale.y, t.scl[2] * dScale.z] : [...t.scl],
        };
      } else {
        next = {
          pos: [t.pos[0] + dPos.x, t.pos[1] + dPos.y, t.pos[2] + dPos.z],
          rot: mode === 'rotate'
            ? eulerOf(dQuat.clone().multiply(quatOf(t.rot)))
            : [t.rot[0], t.rot[1], t.rot[2]],
          scl: mode === 'scale'
            ? [t.scl[0] * dScale.x, t.scl[1] * dScale.y, t.scl[2] * dScale.z]
            : [t.scl[0], t.scl[1], t.scl[2]],
        };
      }

      /*
       * Alt 单边缩放：把负侧的面钉住。
       * 缩放发生在局部轴上，所以偏移 = 局部最小角 × 缩放增量，再转回父空间。
       * 对称缩放（默认）会让两侧一起长，改尺寸时「贴地的那一面会飘」。
       */
      if (mode === 'scale' && oneSided && node.localMin) {
        const d = new THREE.Vector3(
          next.scl[0] - t.scl[0],
          next.scl[1] - t.scl[1],
          next.scl[2] - t.scl[2],
        );
        const off = new THREE.Vector3(
          node.localMin.x * d.x,
          node.localMin.y * d.y,
          node.localMin.z * d.z,
        ).applyQuaternion(quatOf(t.rot));
        next.pos = [next.pos[0] + off.x, next.pos[1] + off.y, next.pos[2] + off.z];
      }

      // Ctrl 对齐网格：平移吸附到整数单位（网格格距）。
      if (mode === 'move' && snapGrid) {
        next.pos = [
          Math.round(next.pos[0]),
          Math.round(next.pos[1]),
          Math.round(next.pos[2]),
        ];
      }
      applyTransformToObject(built?.objects.get(node.id), next);
      edits.push({ id: node.id, transform: next });
    }
    // driver 是元素自己时，把它被 gizmo 写过的姿态换成吸附后的值（否则手柄与网格错开）
    if (!drag.pivot) {
      const own = edits.find((e) => e.id === driver.userData?.nodeId);
      if (own) applyTransformToObject(driver, own.transform);
    }
    hooks.onTransforms(edits, true);
    schedule();
  });

  function readTransform(obj: THREE.Object3D): LayoutTransform {
    return {
      pos: [obj.position.x, obj.position.y, obj.position.z],
      rot: [
        THREE.MathUtils.radToDeg(obj.rotation.x),
        THREE.MathUtils.radToDeg(obj.rotation.y),
        THREE.MathUtils.radToDeg(obj.rotation.z),
      ],
      scl: [obj.scale.x, obj.scale.y, obj.scale.z],
    };
  }

  function applyTransformToObject(obj: THREE.Object3D | undefined, t: LayoutTransform): void {
    if (!obj) return;
    obj.position.set(...t.pos);
    obj.rotation.set(
      (t.rot[0] * Math.PI) / 180,
      (t.rot[1] * Math.PI) / 180,
      (t.rot[2] * Math.PI) / 180,
    );
    obj.scale.set(...t.scl);
  }

  /* ------------------------------------------------------------- 高亮 */
  const outlines = new Map<string, THREE.BoxHelper>();

  function clearOutlines(): void {
    for (const box of outlines.values()) {
      helpers.remove(box);
      box.geometry.dispose();
      (box.material as THREE.Material).dispose();
    }
    outlines.clear();
  }

  function refreshSelection(): void {
    clearOutlines();
    if (built) {
      for (const id of hooks.getSelection()) {
        const obj = built.objects.get(id);
        if (!obj) continue;
        const box = new THREE.BoxHelper(obj, ACCENT);
        (box.material as THREE.Material).depthTest = false;
        (box.material as THREE.Material).transparent = true;
        helpers.add(box);
        outlines.set(id, box);
      }
    }
    refreshEditOverlay();
    if (!meshDrag) attachGizmo();
    schedule();
  }

  function attachGizmo(): void {
    const editMode = hooks.getEditMode();
    if (editMode !== 'object') {
      const sel = hooks.getMeshSel();
      const node = hooks.getMeshNode();
      const center = sel && node && sel.nodeId === node.id && sel.verts.length
        ? meshCentroidWorld(node, sel.verts)
        : null;
      if (!center) {
        gizmo.detach();
        gizmo.enabled = false;
        return;
      }
      // 代理停在选中重心：gizmo 画在那里，旋转 / 缩放也绕着它发生
      pivotProxy.position.copy(center);
      pivotProxy.quaternion.identity();
      pivotProxy.scale.set(1, 1, 1);
      gizmo.enabled = true;
      gizmo.attach(pivotProxy);
      const tool = hooks.getTool();
      gizmo.setMode(tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : 'scale');
      return;
    }
    const sel = hooks.getSelection();
    const obj = sel.length ? built?.objects.get(sel[0]!) : null;
    if (!obj) {
      gizmo.detach();
      gizmo.enabled = false;
      return;
    }
    gizmo.enabled = true;
    if (hooks.getPivotAtOrigin()) {
      // 代理停在原点：gizmo 画在原点，旋转/缩放也就绕着原点发生。
      pivotProxy.position.set(0, 0, 0);
      pivotProxy.quaternion.identity();
      pivotProxy.scale.set(1, 1, 1);
      gizmo.attach(pivotProxy);
    } else {
      gizmo.attach(obj);
    }
    const tool = hooks.getTool();
    gizmo.setMode(tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : 'scale');
  }

  /* ------------------------------------------------------------- 网格编辑 */

  function meshObject(node: LayoutMesh): THREE.Mesh | null {
    return (built?.objects.get(node.id) as THREE.Mesh | undefined) ?? null;
  }

  function meshCentroidWorld(node: LayoutMesh, verts: readonly number[]): THREE.Vector3 | null {
    const obj = meshObject(node);
    if (!obj) return null;
    obj.updateMatrixWorld(true);
    const c = new THREE.Vector3();
    const v = new THREE.Vector3();
    for (const i of verts) {
      v.set(node.pos[i * 3] ?? 0, node.pos[i * 3 + 1] ?? 0, node.pos[i * 3 + 2] ?? 0).applyMatrix4(obj.matrixWorld);
      c.add(v);
    }
    return verts.length ? c.multiplyScalar(1 / verts.length) : null;
  }

  function beginMeshDrag(): boolean {
    const mode = hooks.getEditMode();
    const sel = hooks.getMeshSel();
    const node = hooks.getMeshNode();
    const driver = gizmo.object;
    if (mode === 'object' || !sel || !node || !driver || sel.nodeId !== node.id || !sel.verts.length) return false;
    const obj = meshObject(node);
    if (!obj) return false;
    obj.updateMatrixWorld(true);
    const world = obj.matrixWorld.clone();
    const indices = [...sel.verts];
    const startWorld: THREE.Vector3[] = [];
    const centroid = new THREE.Vector3();
    for (const i of indices) {
      const w = new THREE.Vector3(
        node.pos[i * 3] ?? 0,
        node.pos[i * 3 + 1] ?? 0,
        node.pos[i * 3 + 2] ?? 0,
      ).applyMatrix4(world);
      startWorld.push(w);
      centroid.add(w);
    }
    centroid.multiplyScalar(1 / Math.max(1, indices.length));
    meshDrag = {
      nodeId: node.id,
      indices,
      startWorld,
      centroid,
      invWorld: world.clone().invert(),
      startPos: driver.position.clone(),
      startQuat: driver.quaternion.clone(),
      startScale: driver.scale.clone(),
    };
    return true;
  }

  function applyMeshDrag(driver: THREE.Object3D): void {
    const d = meshDrag;
    if (!d) return;
    const mode = hooks.getTool();
    const dPos = mode === 'move' ? driver.position.clone().sub(d.startPos) : new THREE.Vector3();
    const dQuat = driver.quaternion.clone().multiply(d.startQuat.clone().invert()).normalize();
    const dScale = new THREE.Vector3(
      driver.scale.x / (d.startScale.x || 1),
      driver.scale.y / (d.startScale.y || 1),
      driver.scale.z / (d.startScale.z || 1),
    );
    const edits: { index: number; pos: [number, number, number] }[] = [];
    for (let i = 0; i < d.indices.length; i++) {
      const p = d.startWorld[i]!.clone().sub(d.centroid);
      if (mode === 'scale') p.set(p.x * dScale.x, p.y * dScale.y, p.z * dScale.z);
      if (mode === 'rotate') p.applyQuaternion(dQuat);
      p.add(d.centroid).add(dPos).applyMatrix4(d.invWorld);
      edits.push({ index: d.indices[i]!, pos: [p.x, p.y, p.z] });
    }
    hooks.onMeshVerts(d.nodeId, edits, true);
    schedule();
  }

  function disposeEditOverlay(): void {
    if (!editOverlay) return;
    editOverlay.parent?.remove(editOverlay);
    editOverlay.traverse((o) => {
      const any = o as THREE.Mesh;
      any.geometry?.dispose?.();
      const mat = any.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) for (const m of mat) m.dispose();
      else mat?.dispose?.();
    });
    editOverlay = null;
    editHe = null;
    editHeNode = null;
  }

  /**
   * 点 / 线 / 面叠加层。**挂在网格对象下面**：坐标直接用网格的局部空间，
   * 父容器（组）的变换自动继承，不用每帧算世界矩阵。
   */
  function refreshEditOverlay(): void {
    disposeEditOverlay();
    const mode = hooks.getEditMode();
    const sel = hooks.getMeshSel();
    const node = hooks.getMeshNode();
    if (mode === 'object' || !sel || !node || sel.nodeId !== node.id) return;
    const obj = meshObject(node);
    if (!obj) return;

    editHe = halfEdgeFromSoup({ pos: node.pos, faces: node.faces });
    editHeNode = node.id;
    const group = new THREE.Group();
    group.name = 'mesh-edit-overlay';
    const add = (o: THREE.Object3D): void => {
      o.raycast = () => {};
      group.add(o);
    };

    // 叠加层与表面共面会 z-fighting（点直接消失）：沿顶点法线外推一个亚像素量。
    // 深度测试仍然开着，所以背面的点线依旧被前面挡住（不是 x-ray）。
    const he = editHe;
    const box = new THREE.Box3();
    const tmp = new THREE.Vector3();
    for (let i = 0; i < node.pos.length / 3; i++) {
      box.expandByPoint(tmp.set(node.pos[i * 3] ?? 0, node.pos[i * 3 + 1] ?? 0, node.pos[i * 3 + 2] ?? 0));
    }
    const diag = box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length();
    const eps = Math.max(1e-4, diag * 1.5e-3);
    const vN = new THREE.Vector3();
    const vertexNormal = (vi: number): THREE.Vector3 => {
      vN.set(0, 0, 0);
      for (const h of he.vertices[vi]?.out ?? []) {
        vN.add(he.faces[he.halfEdges[h]!.face]!.normal);
      }
      return vN.lengthSq() > 1e-12 ? vN.normalize() : vN.set(0, 0, 0);
    };
    const lifted = (vi: number, out: number[]): void => {
      const p = he.vertices[vi]!.pos;
      const n = vertexNormal(vi);
      out.push(p.x + n.x * eps, p.y + n.y * eps, p.z + n.z * eps);
    };

    const all: number[] = [];
    for (let i = 0; i < node.pos.length / 3; i++) lifted(i, all);
    const pointGeo = new THREE.BufferGeometry();
    pointGeo.setAttribute('position', new THREE.Float32BufferAttribute(all, 3));
    add(new THREE.Points(pointGeo, new THREE.PointsMaterial({
      color: 0x93a4bd,
      size: 4,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    })));

    const linePos: number[] = [];
    for (let e = 0; e < he.edges.length; e++) {
      const [a, b] = edgeVertexIds(he, e);
      lifted(a, linePos);
      lifted(b, linePos);
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
    add(new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({
      color: 0x5c6c84,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    })));

    if (mode === 'vertex' && sel.verts.length) {
      const arr: number[] = [];
      for (const i of sel.verts) if (he.vertices[i]) lifted(i, arr);
      const selGeo = new THREE.BufferGeometry();
      selGeo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      add(new THREE.Points(selGeo, new THREE.PointsMaterial({
        color: ACCENT,
        size: 9,
        sizeAttenuation: false,
        depthWrite: false,
        depthTest: false,
      })));
    }

    if (mode === 'edge' && sel.edges.length) {
      const pos: number[] = [];
      for (const e of sel.edges) {
        if (!he.edges[e]) continue;
        const [a, b] = edgeVertexIds(he, e);
        lifted(a, pos);
        lifted(b, pos);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: ACCENT, depthWrite: false, depthTest: false })));
    }

    if (mode === 'face' && sel.faces.length) {
      const pos: number[] = [];
      for (const f of sel.faces) {
        const face = node.faces[f];
        if (!face || face.length < 3) continue;
        const fn = faceNormalOf(node.pos, face);
        const off = new THREE.Vector3(fn[0], fn[1], fn[2]).multiplyScalar(eps * 1.5);
        const P = (i: number): [number, number, number] => [
          (node.pos[i * 3] ?? 0) + off.x,
          (node.pos[i * 3 + 1] ?? 0) + off.y,
          (node.pos[i * 3 + 2] ?? 0) + off.z,
        ];
        for (let k = 1; k < face.length - 1; k++) {
          for (const i of [face[0]!, face[k]!, face[k + 1]!]) pos.push(...P(i));
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: ACCENT,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })));
    }

    obj.add(group);
    editOverlay = group;
  }

  function edgeEnds(mesh: HalfEdgeMesh, edgeId: number): [THREE.Vector3, THREE.Vector3] {
    const h = mesh.halfEdges[mesh.edges[edgeId]!]!;
    return [mesh.vertices[h.origin]!.pos, mesh.vertices[mesh.halfEdges[h.next]!.origin]!.pos];
  }

  function edgeVertexIds(mesh: HalfEdgeMesh, edgeId: number): [number, number] {
    const h = mesh.halfEdges[mesh.edges[edgeId]!]!;
    return [h.origin, mesh.halfEdges[h.next]!.origin];
  }

  function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  }

  /**
   * 屏幕上的一次点击 → 网格特征。
   *
   * 面用射线命中点 + 多边形包含判据（O(面数)，一次点击的量级）；顶点与棱用
   * **屏幕距离**（阈值 12 / 9 px）—— 按 3D 距离会被大网格的透视压扁。
   */
  function pickMeshAt(ev: PointerEvent): {
    nodeId: string;
    mode: Exclude<EditMode, 'object'>;
    picked: { verts: number[]; edges?: number[]; faces?: number[] };
  } | null {
    const mode = hooks.getEditMode();
    const node = hooks.getMeshNode();
    if (mode === 'object' || !node) return null;
    const obj = meshObject(node);
    if (!obj) return null;
    obj.updateMatrixWorld(true);
    const r = hostRect();
    const ndc = new THREE.Vector2(
      ((ev.clientX - r.left) / Math.max(1, r.width)) * 2 - 1,
      -(((ev.clientY - r.top) / Math.max(1, r.height)) * 2 - 1),
    );
    raycaster.setFromCamera(ndc, camera);
    const point = raycaster.intersectObject(obj, false)[0]?.point ?? null;

    if (mode === 'face') {
      if (!point) return null;
      const f = faceAt(node, obj, point);
      return f >= 0
        ? { nodeId: node.id, mode, picked: { verts: [...node.faces[f]!], faces: [f] } }
        : null;
    }

    const cx = ev.clientX - r.left;
    const cy = ev.clientY - r.top;
    const toScreen = (v: THREE.Vector3): { x: number; y: number } => {
      const p = v.clone().applyMatrix4(obj.matrixWorld).project(camera);
      return { x: ((p.x + 1) / 2) * r.width, y: ((1 - p.y) / 2) * r.height };
    };
    const local = (i: number): THREE.Vector3 =>
      new THREE.Vector3(node.pos[i * 3] ?? 0, node.pos[i * 3 + 1] ?? 0, node.pos[i * 3 + 2] ?? 0);

    if (mode === 'vertex') {
      let best = -1;
      let bestD = 12;
      for (let i = 0; i < node.pos.length / 3; i++) {
        const s = toScreen(local(i));
        const d = Math.hypot(s.x - cx, s.y - cy);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best >= 0 ? { nodeId: node.id, mode, picked: { verts: [best] } } : null;
    }

    const he = editHe && editHeNode === node.id ? editHe : halfEdgeFromSoup({ pos: node.pos, faces: node.faces });
    let bestEdge = -1;
    let bestD = 9;
    for (let e = 0; e < he.edges.length; e++) {
      const [a, b] = edgeEnds(he, e);
      const sa = toScreen(a);
      const sb = toScreen(b);
      const d = distanceToSegment(cx, cy, sa.x, sa.y, sb.x, sb.y);
      if (d < bestD) {
        bestD = d;
        bestEdge = e;
      }
    }
    if (bestEdge < 0) return null;
    const h = he.halfEdges[he.edges[bestEdge]!]!;
    return {
      nodeId: node.id,
      mode,
      picked: { verts: [h.origin, he.halfEdges[h.next]!.origin], edges: [bestEdge] },
    };
  }

  /** 命中点落在哪个面上（面可能被删成洞，所以不能只信三角形）。 */
  function faceAt(node: LayoutMesh, obj: THREE.Mesh, point: THREE.Vector3): number {
    const local = point.clone().applyMatrix4(obj.matrixWorld.clone().invert());
    let best = -1;
    let bestD = Infinity;
    // 非平面四边形（烘焙过的曲面片）的命中点到面平面有微小偏差，容差按网格尺度给
    const box = new THREE.Box3();
    for (let i = 0; i < node.pos.length / 3; i++) {
      box.expandByPoint(new THREE.Vector3(node.pos[i * 3] ?? 0, node.pos[i * 3 + 1] ?? 0, node.pos[i * 3 + 2] ?? 0));
    }
    const tol = Math.max(1e-4, (box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length()) * 0.01);
    for (let f = 0; f < node.faces.length; f++) {
      const face = node.faces[f]!;
      if (face.length < 3) continue;
      const p0 = new THREE.Vector3(node.pos[face[0]! * 3] ?? 0, node.pos[face[0]! * 3 + 1] ?? 0, node.pos[face[0]! * 3 + 2] ?? 0);
      const p1 = new THREE.Vector3(node.pos[face[1]! * 3] ?? 0, node.pos[face[1]! * 3 + 1] ?? 0, node.pos[face[1]! * 3 + 2] ?? 0);
      const p2 = new THREE.Vector3(node.pos[face[2]! * 3] ?? 0, node.pos[face[2]! * 3 + 1] ?? 0, node.pos[face[2]! * 3 + 2] ?? 0);
      const n = new THREE.Vector3().subVectors(p1, p0).cross(new THREE.Vector3().subVectors(p2, p0));
      if (n.lengthSq() < 1e-18) continue;
      n.normalize();
      const d = Math.abs(new THREE.Vector3().subVectors(local, p0).dot(n));
      if (d > tol || d >= bestD) continue;
      const ref = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const u = new THREE.Vector3().crossVectors(ref, n).normalize();
      const v = new THREE.Vector3().crossVectors(n, u).normalize();
      const pt = new THREE.Vector2(new THREE.Vector3().subVectors(local, p0).dot(u), new THREE.Vector3().subVectors(local, p0).dot(v));
      const poly = face.map((i) => {
        const rel = new THREE.Vector3(
          node.pos[i * 3] ?? 0,
          node.pos[i * 3 + 1] ?? 0,
          node.pos[i * 3 + 2] ?? 0,
        ).sub(p0);
        return new THREE.Vector2(rel.dot(u), rel.dot(v));
      });
      if (!pointInPolygon(pt, poly)) continue;
      bestD = d;
      best = f;
    }
    return best;
  }

  function pointInPolygon(p: THREE.Vector2, poly: readonly THREE.Vector2[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i]!;
      const b = poly[j]!;
      if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  /* ------------------------------------------------------------- 构建 */

  function rebuild(): void {
    if (built) {
      scene.remove(built.root);
      built.dispose();
      built = null;
    }
    const doc = hooks.getDoc();
    if (!doc) return;
    built = buildLayoutScene(doc, { cache, style: hooks.getStyle() });
    scene.add(built.root);
    contentSig = contentSignature(doc);
    lightSig = lightingSignature(doc);
    lastStyle = hooks.getStyle();
    refreshSelection();
  }

  /**
   * 场景设置（天空 / 光照）**不进重建签名**。
   *
   * 拖太阳颜色或环境光时，文档每帧变一次 —— 若它算内容变化，每帧都要重建
   * 整棵对象树（含布尔 CSG），拖动会直接卡死。天空与灯各自有独立的同步路径
   * （`syncSky` / `syncLighting`），它们的成本是换几个 uniform。
   */
  const NEUTRAL_SCENE: Layout3DDoc['scene'] = {
    sky: '#000000',
    sun: { az: 0, elev: 45, intensity: 0, color: '#ffffff' },
    ambient: 0,
    ambientColor: '#ffffff',
  };
  let lightSig = '';

  function contentSignature(doc: Layout3DDoc): string {
    const camera: LayoutCameraSettings = { pos: [0, 0, 0], target: [0, 0, 0], fov: 45, roll: 0, ortho: false, orthoHeight: 1 };
    // 光源参数同样不进内容签名（见 `nodeSignature` 的 `lightParams`）。
    return `${docSignature({ ...doc, camera, scene: NEUTRAL_SCENE }, { lightParams: false })}|${hooks.getStyle()}`;
  }

  function lightingSignature(doc: Layout3DDoc): string {
    const s = doc.scene.sun;
    return `${s.az}|${s.elev}|${s.intensity}|${s.color}|${doc.scene.ambient}|${doc.scene.ambientColor}|${elementLightSignature(doc)}`;
  }

  /**
   * 只换灯：把上一轮的灯摘掉（按 `userData.isLight` 认，不靠名字），再按文档重造。
   *
   * 元素光源也在这一步重建（位置 / 方向 / 参数全在那份文档里），所以拖滑杆
   * 只换灯、不重建几何。
   */
  function syncLighting(doc: Layout3DDoc): void {
    if (!built) return;
    const sig = lightingSignature(doc);
    if (sig === lightSig) return;
    lightSig = sig;
    for (const child of [...built.root.children]) {
      // 只摘**场景灯**：元素灯由 `applyElementLights` 原地更新（换对象会让 gizmo 脱手）。
      if (child.userData?.isLight && !child.userData?.isElementLight) built.root.remove(child);
    }
    applyLighting(built.root, doc);
    applyElementLights(built.root, doc, built.objects);
  }

  /** 天空：编辑器里也按场景设置显示（否则「天空颜色」这个参数看起来没生效）。 */
  function syncSky(doc: Layout3DDoc): void {
    scene.background = doc.scene.transparent === true ? null : new THREE.Color(doc.scene.sky);
  }

  function syncCamera(doc: Layout3DDoc): void {
    const c = doc.camera;
    const target = new THREE.Vector3(...c.target);
    const pos = new THREE.Vector3(...c.pos);
    const aspect = Math.max(1e-3, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    persp.position.copy(pos);
    persp.up.set(0, 1, 0);
    persp.lookAt(target);
    if (c.roll) persp.rotateZ((c.roll * Math.PI) / 180);
    persp.fov = c.fov;
    persp.aspect = aspect;
    persp.near = 0.02;
    persp.far = 4000;
    persp.updateProjectionMatrix();
    persp.updateMatrixWorld(true);

    ortho.position.copy(pos);
    ortho.quaternion.copy(persp.quaternion);
    ortho.up.copy(persp.up);
    const hh = Math.max(0.02, c.orthoHeight) / 2;
    const hw = hh * aspect;
    ortho.left = -hw;
    ortho.right = hw;
    ortho.top = hh;
    ortho.bottom = -hh;
    ortho.near = -4000;
    ortho.far = 4000;
    ortho.updateProjectionMatrix();
    ortho.updateMatrixWorld(true);

    camera = c.ortho ? ortho : persp;
    if (gizmo.camera !== camera) gizmo.camera = camera as THREE.PerspectiveCamera;
  }

  /* ------------------------------------------------------------- 交互 */

  const raycaster = new THREE.Raycaster();
  let pointerDown: {
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    button: number;
    shift: boolean;
    moved: boolean;
    mode: 'select' | 'orbit' | 'pan' | 'none' | null;
  } | null = null;
  let rectEl: HTMLDivElement | null = null;
  let rectStart = { x: 0, y: 0 };

  function hostRect(): DOMRect {
    return canvas.getBoundingClientRect();
  }

  /** 拾取：组里点选选中组；父已选中时下钻一层（与树里的行为一致）。 */
  function pick(ev: PointerEvent): string | null {
    const doc = hooks.getDoc();
    if (!doc || !built) return null;
    const r = hostRect();
    const ndc = new THREE.Vector2(
      ((ev.clientX - r.left) / Math.max(1, r.width)) * 2 - 1,
      -(((ev.clientY - r.top) / Math.max(1, r.height)) * 2 - 1),
    );
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(built.root.children, true);
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj && !obj.userData?.nodeId) obj = obj.parent;
      const id = obj?.userData?.nodeId as string | undefined;
      if (!id || !obj || !obj.visible) continue;
      const path = [...ancestorIds(doc.nodes, id).reverse(), id];
      const sel = hooks.getSelection();
      let choose = path[0] ?? id;
      for (let i = 0; i < path.length - 1; i++) {
        if (sel.includes(path[i]!)) choose = path[i + 1]!;
        else break;
      }
      return choose;
    }
    return null;
  }

  function selectAt(ev: PointerEvent): void {
    const id = pick(ev);
    hooks.onSelect(id ? [id] : [], ev.shiftKey ? 'toggle' : 'replace');
    refreshSelection();
  }

  function boxSelect(rect: { x: number; y: number; w: number; h: number }, additive: boolean): void {
    const doc = hooks.getDoc();
    if (!doc || !built) return;
    const r = hostRect();
    const toScreen = (v: THREE.Vector3): { x: number; y: number } => {
      const p = v.clone().project(camera);
      return { x: ((p.x + 1) / 2) * r.width, y: ((1 - p.y) / 2) * r.height };
    };
    const picked: string[] = [];
    for (const node of doc.nodes) {
      const obj = built.objects.get(node.id);
      if (!obj || node.hidden) continue;
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < 8; i++) {
        const corner = new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z,
        );
        const s = toScreen(corner);
        minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x);
        minY = Math.min(minY, s.y); maxY = Math.max(maxY, s.y);
      }
      const hit = !(maxX < rect.x || minX > rect.x + rect.w || maxY < rect.y || minY > rect.y + rect.h);
      if (hit) picked.push(node.id);
    }
    hooks.onSelect(picked, additive ? 'add' : 'replace');
    refreshSelection();
  }

  function orbit(dx: number, dy: number): void {
    const doc = hooks.getDoc();
    if (!doc) return;
    const c = doc.camera;
    const target = new THREE.Vector3(...c.target);
    const off = new THREE.Vector3(...c.pos).sub(target);
    const r = Math.max(1e-3, off.length());
    let theta = Math.atan2(off.x, off.z);
    const phi = Math.acos(Math.max(-1, Math.min(1, off.y / r)));
    theta -= dx * 0.0075;
    const nextPhi = Math.max(0.02, Math.min(Math.PI - 0.02, phi - dy * 0.0075));
    hooks.onCamera({
      pos: [
        target.x + r * Math.sin(nextPhi) * Math.sin(theta),
        target.y + r * Math.cos(nextPhi),
        target.z + r * Math.sin(nextPhi) * Math.cos(theta),
      ],
    }, true);
  }

  /** 世界单位 / 屏幕像素：透视按距离与 fov，正交按可见高度。 */
  function unitsPerPixel(doc: Layout3DDoc): number {
    const h = Math.max(1, canvas.clientHeight);
    if (doc.camera.ortho) return Math.max(0.02, doc.camera.orthoHeight) / h;
    const dist = new THREE.Vector3(...doc.camera.pos).distanceTo(new THREE.Vector3(...doc.camera.target));
    return (2 * Math.tan((doc.camera.fov * Math.PI) / 360) * dist) / h;
  }

  function pan(dx: number, dy: number): void {
    const doc = hooks.getDoc();
    if (!doc) return;
    const c = doc.camera;
    const target = new THREE.Vector3(...c.target);
    const dir = new THREE.Vector3(...c.pos).sub(target).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    const up = new THREE.Vector3().crossVectors(dir, right).normalize();
    const k = unitsPerPixel(doc);
    const move = right.multiplyScalar(-dx * k).add(up.multiplyScalar(dy * k));
    hooks.onCamera({
      pos: [c.pos[0] + move.x, c.pos[1] + move.y, c.pos[2] + move.z],
      target: [c.target[0] + move.x, c.target[1] + move.y, c.target[2] + move.z],
    }, true);
  }

  function zoom(delta: number): void {
    const doc = hooks.getDoc();
    if (!doc) return;
    const c = doc.camera;
    const k = Math.exp(delta * 0.0012);
    if (c.ortho) {
      // 正交没有「距离」可言：滚轮改的是可见高度。
      hooks.onCamera({ orthoHeight: Math.max(0.05, Math.min(2000, c.orthoHeight * k)) }, true);
      return;
    }
    const target = new THREE.Vector3(...c.target);
    const off = new THREE.Vector3(...c.pos).sub(target);
    off.multiplyScalar(Math.max(0.1, Math.min(10, k)));
    if (off.length() < 0.05) return;
    hooks.onCamera({ pos: [target.x + off.x, target.y + off.y, target.z + off.z] }, true);
  }

  /* ------------------------------------------------------------- 事件 */

  const onPointerDown = (ev: PointerEvent): void => {
    trackMods(ev);
    if (gizmo.axis !== null) return;
    pointerDown = {
      x: ev.clientX,
      y: ev.clientY,
      lastX: ev.clientX,
      lastY: ev.clientY,
      button: ev.button,
      shift: ev.shiftKey,
      moved: false,
      mode:
        ev.button === 0
          ? hooks.getEditMode() !== 'object' && hooks.getMeshNode()
            ? 'none' // 网格编辑：左键是选特征，不拉框选
            : 'select'
          : ev.button === 1 || (ev.button === 2 && ev.shiftKey) ? 'pan'
            : ev.button === 2 ? 'orbit'
              : null,
    };
    if (pointerDown.mode === 'orbit' || pointerDown.mode === 'pan') hooks.onGestureStart();
    if (ev.button === 1) ev.preventDefault();
  };

  const onPointerMove = (ev: PointerEvent): void => {
    trackMods(ev);
    const down = pointerDown;
    if (!down) return;
    const dx = ev.clientX - down.x;
    const dy = ev.clientY - down.y;
    if (!down.moved && Math.hypot(dx, dy) > 4) down.moved = true;
    if (!down.moved) return;

    if (down.mode === 'select' && down.button === 0) {
      const r = hostRect();
      if (!rectEl) {
        rectEl = document.createElement('div');
        rectEl.className = 'l3d-bbox';
        (canvas.parentElement ?? document.body).appendChild(rectEl);
        rectStart = { x: down.x - r.left, y: down.y - r.top };
      }
      const x = Math.min(rectStart.x, ev.clientX - r.left);
      const y = Math.min(rectStart.y, ev.clientY - r.top);
      rectEl.style.left = `${x}px`;
      rectEl.style.top = `${y}px`;
      rectEl.style.width = `${Math.abs(ev.clientX - r.left - rectStart.x)}px`;
      rectEl.style.height = `${Math.abs(ev.clientY - r.top - rectStart.y)}px`;
    } else if (down.mode === 'orbit') {
      orbit(ev.clientX - down.lastX, ev.clientY - down.lastY);
    } else if (down.mode === 'pan') {
      pan(ev.clientX - down.lastX, ev.clientY - down.lastY);
    }
    down.lastX = ev.clientX;
    down.lastY = ev.clientY;
    schedule();
  };

  const onPointerUp = (ev: PointerEvent): void => {
    trackMods(ev);
    const down = pointerDown;
    if (!down) return;
    pointerDown = null;
    if (rectEl) {
      const r = hostRect();
      const rect = {
        x: Math.min(rectStart.x, ev.clientX - r.left),
        y: Math.min(rectStart.y, ev.clientY - r.top),
        w: Math.abs(ev.clientX - r.left - rectStart.x),
        h: Math.abs(ev.clientY - r.top - rectStart.y),
      };
      rectEl.remove();
      rectEl = null;
      if (rect.w > 3 && rect.h > 3) boxSelect(rect, down.shift);
    } else if (down.mode === 'select' && down.button === 0 && !down.moved) {
      selectAt(ev);
    } else if (down.mode === 'none' && down.button === 0 && !down.moved) {
      const node = hooks.getMeshNode();
      const mode = hooks.getEditMode();
      const hit = pickMeshAt(ev);
      if (node && mode !== 'object') {
        if (hit) hooks.onMeshSelect(hit.nodeId, hit.mode, hit.picked, ev.shiftKey);
        else hooks.onMeshSelect(node.id, mode, { verts: [] }, false);
        refreshSelection();
      }
    } else if (down.mode === 'orbit' && !down.moved) {
      hooks.onMenu(ev.clientX, ev.clientY);
    } else if (down.mode === 'orbit' || down.mode === 'pan') {
      hooks.onGestureEnd('l3d.insp.camera');
    }
    schedule();
  };

  let wheelTimer = 0;
  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    if (!wheelTimer) hooks.onGestureStart();
    zoom(ev.deltaY);
    // 一次滚轮的十几个事件合成一笔撤销：每个 notch 一条撤销记录是没法用的。
    window.clearTimeout(wheelTimer);
    wheelTimer = window.setTimeout(() => {
      wheelTimer = 0;
      hooks.onGestureEnd('l3d.insp.camera');
    }, 260);
  };

  const onContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
  };

  /*
   * 指针离开画布时 gizmo 的 `axis` 不会自己清 —— TransformControls 只在
   * pointermove 里更新它，而「移出画布」之后就没有 pointermove 了。留着的表现是
   * 箭头永远高亮、而且我们的 pointerdown 因为 `axis !== null` 直接早退
   * （点选失灵）。这一行是那个状态机的唯一出口。
   */
  const onPointerLeave = (): void => {
    if (!dragging && gizmo.axis !== null) {
      gizmo.axis = null;
      schedule();
    }
  };
  canvas.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('keydown', trackMods);
  window.addEventListener('keyup', trackMods);

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);

  /* ------------------------------------------------------------- 渲染 */

  let frame = 0;

  function schedule(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderer.render(scene, camera);
      for (const box of outlines.values()) box.update();
    });
  }

  function resize(): void {
    const w = Math.max(2, canvas.clientWidth);
    const h = Math.max(2, canvas.clientHeight);
    renderer.setSize(w, h, false);
    const doc = hooks.getDoc();
    if (doc) syncCamera(doc);
    schedule();
  }

  const observer = new ResizeObserver(() => resize());
  observer.observe(canvas);

  /* ------------------------------------------------------------- 对外 */

  resize();
  rebuild();
  {
    const doc = hooks.getDoc();
    if (doc) {
      syncSky(doc);
      syncCamera(doc);
    }
  }

  return {
    resize,
    sync() {
      const doc = hooks.getDoc();
      if (!doc) return;
      grid.visible = hooks.getGrid();
      const styleChanged = lastStyle !== hooks.getStyle();
      if (!built || styleChanged || contentSignature(doc) !== contentSig) {
        // 顶点拖动要每帧看到新几何；对象拖动才推迟重建（gizmo 牵着那个对象）
        if (dragging && !meshDrag) pendingRebuild = true;
        else rebuild();
      }
      const sel = hooks.getMeshSel();
      const es = `${hooks.getEditMode()}|${sel?.nodeId ?? ''}|${sel?.verts.length ?? 0}|${sel?.edges.length ?? 0}|${sel?.faces.length ?? 0}`;
      if (es !== editSig) {
        editSig = es;
        refreshSelection();
      } else if (!dragging) {
        attachGizmo();
      }
      syncSky(doc);
      syncLighting(doc);
      syncCamera(doc);
      for (const box of outlines.values()) box.update();
      schedule();
    },
    frame(ids) {
      const doc = hooks.getDoc();
      if (!built || !doc) return;
      const box = boundsOf(built.objects, ids.length ? ids : doc.nodes.map((n) => n.id));
      if (box.isEmpty()) return;
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const radius = Math.max(0.3, size.length() / 2);
      const dist = (radius * 1.4) / Math.max(0.05, Math.sin((doc.camera.fov * Math.PI) / 360));
      const dir = new THREE.Vector3(...doc.camera.pos).sub(new THREE.Vector3(...doc.camera.target));
      if (dir.lengthSq() < 1e-6) dir.set(0.6, 0.5, 1);
      dir.normalize();
      hooks.onGestureStart();
      hooks.onCamera({
        target: [center.x, center.y, center.z],
        pos: [center.x + dir.x * dist, center.y + dir.y * dist, center.z + dir.z * dist],
        ...(doc.camera.ortho ? { orthoHeight: radius * 2.6 } : {}),
      }, true);
      hooks.onGestureEnd('l3d.insp.camera');
    },
    refreshSelection,
    groundAt(clientX, clientY) {
      const r = hostRect();
      const ndc = new THREE.Vector2(
        ((clientX - r.left) / Math.max(1, r.width)) * 2 - 1,
        -(((clientY - r.top) / Math.max(1, r.height)) * 2 - 1),
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = new THREE.Vector3();
      const ok = raycaster.ray.intersectPlane(GROUND, hit);
      return ok ? [hit.x, 0, hit.z] : null;
    },
    groundAtCenter() {
      const r = hostRect();
      return this.groundAt(r.left + r.width / 2, r.top + r.height / 2);
    },
    stats() {
      return {
        meshes: built?.stats.meshes ?? 0,
        triangles: built?.stats.triangles ?? 0,
        booleanOk: built?.stats.booleanOk ?? true,
        generatorsClipped: built?.stats.generatorsClipped ?? 0,
      };
    },
    dispose() {
      observer.disconnect();
      window.clearTimeout(wheelTimer);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('keydown', trackMods);
      window.removeEventListener('keyup', trackMods);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      if (frame) cancelAnimationFrame(frame);
      clearOutlines();
      disposeEditOverlay();
      gizmo.detach();
      gizmo.dispose();
      if (built) {
        scene.remove(built.root);
        built.dispose();
      }
      cache.dispose();
      renderer.dispose();
    },
  };
}
