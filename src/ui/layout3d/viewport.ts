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
  boundsOf,
  buildLayoutScene,
  docSignature,
  type BuiltLayout,
  type LayoutStyle,
} from '../../layout3d/build';
import { ancestorIds, type Layout3DDoc, type LayoutCameraSettings, type LayoutTransform } from '../../layout3d/document';
import type { LayoutTool } from './layout-state.svelte';
import type { MessageKey } from '../../i18n/locales';

export interface ViewportHooks {
  getDoc: () => Layout3DDoc | null;
  getSelection: () => readonly string[];
  getStyle: () => LayoutStyle;
  getGrid: () => boolean;
  getTool: () => LayoutTool;
  /** 「以原点为操作中心」：创建与 gizmo 都落在世界原点。 */
  getPivotAtOrigin: () => boolean;

  onSelect: (ids: string[], mode: 'replace' | 'add' | 'toggle') => void;
  onMenu: (x: number, y: number) => void;
  onCamera: (patch: Partial<LayoutCameraSettings>, live: boolean) => void;
  onTransforms: (list: { id: string; transform: LayoutTransform }[], live: boolean) => void;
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
  stats(): { meshes: number; triangles: number };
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
    drag = null;
    hooks.onGestureEnd('l3d.insp.transform');
    if (pendingRebuild) {
      pendingRebuild = false;
      rebuild();
    }
    hooks.onChanged();
    schedule();
  });

  gizmo.addEventListener('objectChange', () => {
    const driver = gizmo.object;
    if (!driver || !drag) return;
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
    attachGizmo();
    schedule();
  }

  function attachGizmo(): void {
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
    lastStyle = hooks.getStyle();
    refreshSelection();
  }

  /**
   * 相机与显示样式都不算内容：只改它们时不必重建对象树。
   *
   * 用滚动哈希（`docSignature`）而不是 `JSON.stringify` —— 这个函数在拖拽的
   * 每一帧都会被调用，对一份几百个元素的文档做全量序列化会直接把拖动拖垮。
   */
  function contentSignature(doc: Layout3DDoc): string {
    const camera: LayoutCameraSettings = { pos: [0, 0, 0], target: [0, 0, 0], fov: 45, roll: 0, ortho: false, orthoHeight: 1 };
    return `${docSignature({ ...doc, camera })}|${hooks.getStyle()}`;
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
    mode: 'select' | 'orbit' | 'pan' | null;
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
        ev.button === 0 ? 'select'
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
        if (dragging) pendingRebuild = true;
        else rebuild();
      }
      syncSky(doc);
      syncCamera(doc);
      if (!dragging) attachGizmo();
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
      return { meshes: built?.stats.meshes ?? 0, triangles: built?.stats.triangles ?? 0 };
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
