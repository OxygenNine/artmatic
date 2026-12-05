/**
 * layout-state.svelte.ts — 3D 草稿编辑器的界面状态与**唯一写入口**。
 *
 * 文档真相在 `store.project`（片段里那份 `doc`），这里只放「这一次在看什么 /
 * 选了什么 / 面板多宽」。与排版编辑器同一条纪律：写文档一律经过本类，
 * 组件不许自己 `c.source.doc.xxx = ...` —— 那条路绕过了撤销栈与脏标记，
 * 表现是「改了没反应，保存后又不在了」。
 *
 * 手势（拖 gizmo / 拖欧拉球 / 拖相机）走 `beginGesture → live → endGesture`：
 * 一次拖动只留一笔撤销。中途 `commit` 会每帧拍一次快照，一次拖拽塞满撤销栈。
 */

import { appState } from '../app-state.svelte';
import { tr } from '../../i18n/index.svelte';
import { resolveProjectColor } from '../project-theme';
import type { MessageKey } from '../../i18n/locales';
import type { SourceClip } from '../../core/schema';
import {
  LAYOUT_MAX_NODES,
  ancestorIds,
  attachNode,
  cloneNodes,
  countNodes,
  createLayoutDoc,
  detachNode,
  findNode,
  findParent,
  groupNodes,
  makeBoolean,
  makeGenNode,
  makeShapeNode,
  nodeChildren,
  ungroupNode,
  uniqueName,
  walkNodes,
  makeLightNode,
  type Layout3DDoc,
  type LayoutBoolOp,
  type LayoutCameraSettings,
  type LayoutLightSettings,
  type LayoutLightType,
  type LayoutMaterial,
  type LayoutMesh,
  type LayoutNode,
  type LayoutSceneSettings,
  type LayoutShape,
  type LayoutTransform,
} from '../../layout3d/document';
import { shapeDef, type ShapeType } from '../../layout3d/primitives';
import { GEN_MAX_PER_SHAPE, genDef, mergeGenParams, type GenType } from '../../layout3d/generators';
import { compactMesh, deleteFaces, extrudeFaces, meshDataOf } from '../../layout3d/mesh-edit';
import type { LayoutStyle } from '../../layout3d/build';

export type LayoutTool = 'move' | 'rotate' | 'scale';
export type SelectMode = 'replace' | 'add' | 'toggle';
/** 对象模式 vs 网格三档（顶点 / 棱 / 面）。 */
export type EditMode = 'object' | 'vertex' | 'edge' | 'face';

/** 网格编辑的当前选择。`verts` 始终是「要移动的那批顶点」。 */
export interface MeshSelection {
  nodeId: string;
  mode: Exclude<EditMode, 'object'>;
  verts: number[];
  edges: number[];
  faces: number[];
}


class LayoutState {
  /** 正在编辑的片段（`null` = 编辑器没打开）。由 `LayoutEditor` 的 `clipId` 写入。 */
  clipId = $state<string | null>(null);

  /** 选中的元素 id（顺序 = 加入顺序）。 */
  selection = $state<string[]>([]);
  /**
   * 选中的特殊行（场景 / 摄像机）。它们不是节点，所以不能进 `selection` ——
   * 混在一起的代价是每一处「删除 / 组合 / 变换」都要先过滤一遍。
   */
  special = $state<'scene' | 'camera' | null>(null);
  /** 树里展开的容器 id。 */
  expanded = $state<string[]>([]);

  tool = $state<LayoutTool>('move');
  /**
   * 「以原点为操作中心」：新建的元素落在原点，gizmo 也停在原点 ——
   * 旋转与缩放相对世界原点，而不是元素自己的中心。
   */
  pivotAtOrigin = $state(false);
  style = $state<LayoutStyle>('default');
  grid = $state(true);

  /* ---------------------------------------------------------- 网格编辑 */

  editMode = $state<EditMode>('object');
  meshSel = $state<MeshSelection | null>(null);

  treeOpen = $state(true);
  inspectorOpen = $state(true);
  treeWidth = $state(244);
  inspectorWidth = $state(308);

  /** 右键菜单（屏幕坐标）。 */
  menu = $state<{ x: number; y: number } | null>(null);
  /** 一次性提示（转换结果 / 保存失败之类）。 */
  notice = $state<string | null>(null);

  /** 视图需要重画时自增（选中高亮、几何重建都在这个信号后面）。 */
  revision = $state(0);

  private inGesture = false;
  /**
   * Shift 区间选择的锚点（上一次「不带修饰键的单击」）。
   *
   * 不进 `$state`：它只被下一次点击读，改了不需要重画界面。
   */
  private anchorId: string | null = null;

  /* ---------------------------------------------------------------- 读 */

  get clip(): SourceClip | null {
    const id = this.clipId;
    if (!id) return null;
    const found = appState.store.findClip(id);
    if (!found || found.clip.kind !== 'source' || found.clip.source.type !== 'layout') return null;
    return found.clip;
  }

  get doc(): Layout3DDoc | null {
    return this.clip?.source.type === 'layout' ? (this.clip.source as { doc: Layout3DDoc }).doc : null;
  }

  /**
   * 组件里读文档**必须**先碰一下 `appState.version`：
   * `ProjectStore.project` 是普通字段，变化只体现在那个响应式计数上。
   * 直接读 `doc` 拿到的是一份永远不更新的引用 —— 表现是「改了参数，界面上
   * 的数字不动」。
   *
   * ⚠️ 这个 `void` **不能**挪进本类的 getter：getter 里读信号不会把依赖记到
   * 调用方的 `$derived` 上（实测：树不刷新而检查器刷新，因为后者把 void 写在
   * `$derived.by` 里面）。所以统一写成 `$derived.by(() => { void appState.version; ... })`。
   */
  get docLive(): Layout3DDoc | null {
    return this.doc;
  }

  nodeById(id: string): LayoutNode | null {
    const doc = this.doc;
    return doc ? findNode(doc.nodes, id) : null;
  }

  /** 选中的节点里「最外层的那些」（避免子节点与父组同时被处理）。 */
  get selectedNodes(): LayoutNode[] {
    const doc = this.doc;
    if (!doc) return [];
    return this.selection
      .map((id) => findNode(doc.nodes, id))
      .filter((n): n is LayoutNode => !!n);
  }

  get nodes(): LayoutNode[] {
    return this.doc?.nodes ?? [];
  }

  /* ---------------------------------------------------------------- 写 */

  /** 一次性写入（一笔撤销）。 */
  commit(label: MessageKey, fn: (doc: Layout3DDoc) => void): void {
    const id = this.clipId;
    if (!id) return;
    appState.store.updateClip(id, tr(label), (clip) => {
      if (clip.kind !== 'source' || clip.source.type !== 'layout') return;
      fn((clip.source as { doc: Layout3DDoc }).doc);
    });
    this.revision += 1;
  }

  beginGesture(): void {
    if (this.inGesture) return;
    appState.store.beginTx();
    this.inGesture = true;
    appState.registerGestureCancel(() => this.cancelGesture());
  }

  /** 手势中的实时写入：不入撤销栈（整段手势由 `endGesture` 记一笔）。 */
  live(fn: (doc: Layout3DDoc) => void): void {
    const doc = this.doc;
    if (!doc) return;
    fn(doc);
    appState.store.touch();
    this.revision += 1;
  }

  endGesture(label: MessageKey): void {
    if (!this.inGesture) return;
    this.inGesture = false;
    appState.store.endTx(tr(label));
    appState.registerGestureCancel(null);
    this.revision += 1;
  }

  cancelGesture(): void {
    if (!this.inGesture) return;
    this.inGesture = false;
    appState.store.cancelTx();
    appState.registerGestureCancel(null);
    this.revision += 1;
  }

  /* ---------------------------------------------------------------- 选择 */

  setSelection(ids: readonly string[], mode: SelectMode = 'replace'): void {
    if (mode === 'replace' && ids.length === 1) this.anchorId = ids[0]!;
    const next =
      mode === 'replace'
        ? [...ids]
        : mode === 'add'
          ? [...new Set([...this.selection, ...ids])]
          : this.selection.filter((id) => !ids.includes(id)).concat(ids.filter((id) => !this.selection.includes(id)));
    this.selection = next;
    // 网格选择绑在「哪一个节点」上：换了对象就不再成立
    if (this.meshSel && (next.length !== 1 || next[0] !== this.meshSel.nodeId)) this.meshSel = null;
    // 选中的不是网格时退回对象模式，否则对象连 gizmo 都没有（编辑模式把 gizmo 关掉了）
    if (this.editMode !== 'object') {
      const only = next.length === 1 ? findNode(this.doc?.nodes ?? [], next[0]!) : null;
      if (!only || only.kind !== 'mesh') this.editMode = 'object';
    }
    if (next.length) this.special = null;
    // 选中即展开路径：折叠着的树里选中一个深层元素，用户看不到它 —— 那就等于没选。
    const doc = this.doc;
    if (doc) {
      const want: string[] = [];
      for (const id of next) want.push(...ancestorIds(doc.nodes, id));
      if (want.length) this.expanded = [...new Set([...this.expanded, ...want])];
    }
    this.revision += 1;
  }

  isSelected(id: string): boolean {
    return this.selection.includes(id);
  }

  /**
   * 树里的**可见行**（深度优先，跳过折叠的子树）。
   *
   * Shift 选「开头到结尾之间的所有」必须按用户**看得见**的顺序算：
   * 折叠着的子树里的元素不该被顺手选中（用户根本看不到它们）。
   */
  visibleIds(): string[] {
    const doc = this.doc;
    if (!doc) return [];
    const out: string[] = [];
    const walk = (list: readonly LayoutNode[]): void => {
      for (const n of list) {
        out.push(n.id);
        const kids = nodeChildren(n);
        if (kids?.length && this.expanded.includes(n.id)) walk(kids);
      }
    };
    walk(doc.nodes);
    return out;
  }

  /** Shift+单击：从锚点选到这一行（含两端）。 */
  selectRange(targetId: string, additive = false): void {
    const ids = this.visibleIds();
    const j = ids.indexOf(targetId);
    const anchor = this.anchorId && ids.includes(this.anchorId) ? this.anchorId : targetId;
    const i = ids.indexOf(anchor);
    if (j < 0) return;
    const range = i < 0 ? [targetId] : ids.slice(Math.min(i, j), Math.max(i, j) + 1);
    if (additive) {
      this.setSelection([...new Set([...this.selection, ...range])], 'replace');
      // 加选不该移动锚点：下一次 Shift 仍从同一个开头量起
      this.anchorId = anchor;
    } else {
      this.setSelection(range, 'replace');
      this.anchorId = anchor;
    }
  }

  toggleExpanded(id: string): void {
    this.expanded = this.expanded.includes(id)
      ? this.expanded.filter((x) => x !== id)
      : [...this.expanded, id];
  }

  expand(id: string): void {
    if (!this.expanded.includes(id)) this.expanded = [...this.expanded, id];
  }

  /* ---------------------------------------------------------------- 元素 */

  private get nodeBudgetLeft(): number {
    const doc = this.doc;
    return doc ? LAYOUT_MAX_NODES - countNodes(doc.nodes) : 0;
  }

  addShape(
    type: ShapeType,
    opts: {
      parentId?: string | null;
      params?: Record<string, number | string>;
      path?: string;
      /** 世界坐标落点（右键菜单取鼠标在地面上的投影）。缺省 = 原点。 */
      position?: [number, number, number];
    } = {},
  ): string | null {
    if (this.nodeBudgetLeft <= 0) {
      this.notice = tr('l3d.msg.maxNodes', { max: LAYOUT_MAX_NODES });
      return null;
    }
    const node = makeShapeNode(type, { params: opts.params, path: opts.path });
    // 「以原点为操作中心」时，落点参数一律忽略 —— 这条规则只在这里实现一次
    if (opts.position && !this.pivotAtOrigin) node.transform.pos = [...opts.position];
    let id: string | null = null;
    this.commit('l3d.menu.add', (doc) => {
      const parentId = opts.parentId ?? null;
      const list = parentId ? findNode(doc.nodes, parentId) : null;
      // 形状的子列表只装生成器：往它下面加基本图形等于把元素藏起来
      if (!parentId || !list || list.kind === 'shape') {
        attachNode(doc.nodes, node, null);
      } else {
        attachNode(doc.nodes, node, parentId);
      }
      id = node.id;
    });
    if (id) {
      if (opts.parentId) this.expand(opts.parentId);
      this.setSelection([id], 'replace');
    }
    return id;
  }

  /* ---------------------------------------------------------------- 光源 */

  /**
   * 新建一盏元素光源。
   *
   * 位置默认取「相机与原点之间偏上」的位置：放在原点会被自己照亮的那一堆物体
   * 挡住，用户第一眼看不到它是干什么的。加进来就选中它 —— 光源没有几何，除了
   * 检查器没有任何可见入口。
   */
  addLight(type: LayoutLightType, opts: { parentId?: string | null } = {}): string | null {
    if (this.nodeBudgetLeft <= 0) {
      this.notice = tr('l3d.msg.maxNodes', { max: LAYOUT_MAX_NODES });
      return null;
    }
    const node = makeLightNode(type);
    if (!this.pivotAtOrigin) node.transform.pos = [2.2, 3.4, 2.2];
    let id: string | null = null;
    this.commit('l3d.menu.addLight', (doc) => {
      const parentId = opts.parentId ?? null;
      const parent = parentId ? findNode(doc.nodes, parentId) : null;
      // 灯只住在根与组里（形状只收生成器、布尔是几何容器）
      const target = parent && parent.kind === 'group' ? parentId : null;
      node.name = uniqueName(doc.nodes, node.name);
      attachNode(doc.nodes, node, target);
      id = node.id;
    });
    if (id) {
      if (opts.parentId) this.expand(opts.parentId);
      this.setSelection([id], 'replace');
    }
    return id;
  }

  /** 光源参数（颜色同样要先把主题引用解析成 hex）。 */
  setLight(id: string, patch: Partial<LayoutLightSettings>, live = false): void {
    const next: Partial<LayoutLightSettings> = { ...patch };
    if (patch.color !== undefined && !patch.color.startsWith('#')) {
      next.color = resolveProjectColor(patch.color);
    }
    const write = (doc: Layout3DDoc): void => {
      const n = findNode(doc.nodes, id);
      if (n && n.kind === 'light') n.light = { ...n.light, ...next };
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.insp.light', write);
  }

  /* ---------------------------------------------------------------- 生成器 */

  /**
   * 给某个元素挂一个生成器。
   *
   * 生成器是元素的子节点（`shape.children`），不是独立元素：它没有自己的
   * 变换，只能在所属元素的几何上动手。所以这里只认形状，并且受两条上限约束
   * （每个元素 8 个、全局节点上限）。
   */
  addGenerator(shapeId: string, type: GenType): string | null {
    const doc = this.doc;
    const host = doc ? findNode(doc.nodes, shapeId) : null;
    if (!host || host.kind !== 'shape') return null;
    if ((nodeChildren(host)?.length ?? 0) >= GEN_MAX_PER_SHAPE) {
      this.notice = tr('l3d.msg.maxGenerators', { max: GEN_MAX_PER_SHAPE });
      return null;
    }
    if (this.nodeBudgetLeft <= 0) {
      this.notice = tr('l3d.msg.maxNodes', { max: LAYOUT_MAX_NODES });
      return null;
    }
    const node = makeGenNode(type);
    let id: string | null = null;
    this.commit('l3d.gen.add', (d) => {
      const target = findNode(d.nodes, shapeId);
      if (!target || target.kind !== 'shape') return;
      node.name = uniqueName(d.nodes, node.name);
      attachNode(d.nodes, node, shapeId);
      id = node.id;
    });
    if (id) {
      this.expand(shapeId);
      this.setSelection([id], 'replace');
    }
    return id;
  }

  /** 当前能挂生成器的元素：选中元素本身，或选中它的某个生成器。 */
  get generatorHost(): LayoutShape | null {
    const doc = this.doc;
    if (!doc || this.selection.length !== 1) return null;
    const n = findNode(doc.nodes, this.selection[0]!);
    if (!n) return null;
    if (n.kind === 'shape') return n;
    if (n.kind !== 'gen') return null;
    const p = findParent(doc.nodes, n.id);
    return p && p.kind === 'shape' ? p : null;
  }

  setGenParam(id: string, key: string, value: number | string, live = false): void {
    const write = (doc: Layout3DDoc): void => {
      const n = findNode(doc.nodes, id);
      if (!n || n.kind !== 'gen') return;
      const type = n.gen.type;
      const def = genDef(type);
      if (!def || !def.params.some((p) => p.key === key)) return;
      n.gen = { type, params: mergeGenParams(type, { ...n.gen.params, [key]: value }) };
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.gen.params', write);
  }

  /* ---------------------------------------------------------------- 网格 */

  /** 当前单选的可编辑网格（编辑模式只对它生效）。 */
  get meshNode(): LayoutMesh | null {
    const doc = this.doc;
    if (!doc || this.selection.length !== 1) return null;
    const n = findNode(doc.nodes, this.selection[0]!);
    return n && n.kind === 'mesh' ? n : null;
  }

  setEditMode(mode: EditMode): void {
    if (this.editMode === mode) return;
    this.editMode = mode;
    this.meshSel = null;
    this.revision += 1;
  }

  /**
   * 网格选择。`verts` 由视口从拓扑里算好传进来（棱 → 两端点、面 → 全部角点），
   * 状态层不重建半边结构 —— 那是渲染侧的事。
   */
  selectMeshFeature(
    nodeId: string,
    mode: Exclude<EditMode, 'object'>,
    picked: { verts: number[]; edges?: number[]; faces?: number[] },
    additive: boolean,
  ): void {
    const prev =
      additive && this.meshSel?.nodeId === nodeId && this.meshSel.mode === mode ? this.meshSel : null;
    const merge = (a: readonly number[], b: readonly number[]): number[] => [...new Set([...a, ...b])];
    this.meshSel = {
      nodeId,
      mode,
      verts: merge(prev?.verts ?? [], picked.verts),
      edges: merge(prev?.edges ?? [], picked.edges ?? []),
      faces: merge(prev?.faces ?? [], picked.faces ?? []),
    };
    this.revision += 1;
  }

  /** 顶点写入（gizmo 拖动与 Agent 共用的唯一入口）。 */
  setMeshVertices(
    nodeId: string,
    verts: readonly { index: number; pos: [number, number, number] }[],
    live = false,
  ): void {
    const write = (doc: Layout3DDoc): void => {
      const n = findNode(doc.nodes, nodeId);
      if (!n || n.kind !== 'mesh') return;
      for (const v of verts) {
        const at = v.index * 3;
        if (!Number.isInteger(v.index) || at < 0 || at + 2 >= n.pos.length) continue;
        n.pos[at] = v.pos[0];
        n.pos[at + 1] = v.pos[1];
        n.pos[at + 2] = v.pos[2];
      }
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.mesh.move', write);
  }

  /** 删除选中的面（拓扑编辑：删完可能留下洞，双面材质保证背面可见）。 */
  deleteMeshFaces(): void {
    const sel = this.meshSel;
    if (!sel?.faces.length) return;
    const node = this.nodeById(sel.nodeId);
    if (!node || node.kind !== 'mesh') return;
    const next = deleteFaces(meshDataOf(node), sel.faces);
    if (!next) {
      this.notice = tr('l3d.msg.meshKeepOne');
      return;
    }
    const compact = compactMesh(next);
    this.commit('l3d.mesh.deleteFaces', (doc) => {
      const n = findNode(doc.nodes, sel.nodeId);
      if (!n || n.kind !== 'mesh') return;
      n.pos = compact.pos;
      n.faces = compact.faces;
    });
    this.meshSel = null;
    this.revision += 1;
  }

  /** 沿面法线挤出选中面。 */
  extrudeMeshFaces(distance: number): void {
    const sel = this.meshSel;
    if (!sel?.faces.length) return;
    const node = this.nodeById(sel.nodeId);
    if (!node || node.kind !== 'mesh') return;
    const next = extrudeFaces(meshDataOf(node), sel.faces, distance);
    if (!next) {
      this.notice = tr('l3d.msg.meshExtrudeFailed');
      return;
    }
    this.commit('l3d.mesh.extrude', (doc) => {
      const n = findNode(doc.nodes, sel.nodeId);
      if (!n || n.kind !== 'mesh') return;
      n.pos = next.pos;
      n.faces = next.faces;
    });
    // 拓扑变了，旧的棱 / 面索引不再指向原处
    this.meshSel = null;
    this.editMode = 'face';
    this.revision += 1;
  }

  /**
   * 参数化元素 → 可编辑网格。**动态 import `bake.ts`**：那段要用 three 构建几何，
   * 而本文件在主 bundle 里（状态栏也读它），静态 import 会把 three 拖进首屏。
   */
  async bakeSelected(nodeId?: string): Promise<void> {
    const id = nodeId ?? (this.selection.length === 1 ? this.selection[0] : null);
    if (!id) return;
    const node = this.nodeById(id);
    if (!node || (node.kind !== 'shape' && node.kind !== 'bool' && node.kind !== 'mesh')) return;
    const { bakeNode } = await import('../../layout3d/bake');
    let result: { ok: boolean; nodeId?: string; verts?: number; faces?: number; reason?: string } = { ok: false };
    this.commit('l3d.mesh.bake', (doc) => {
      result = bakeNode(doc, id);
    });
    if (result.ok && result.nodeId) {
      this.editMode = 'vertex';
      this.setSelection([result.nodeId], 'replace');
      this.notice = tr('l3d.msg.baked', { verts: result.verts ?? 0, faces: result.faces ?? 0 });
    } else {
      this.notice = tr('l3d.msg.bakeFailed', { reason: result.reason ?? '' });
    }
  }

  addGroupWith(nodes: readonly LayoutNode[], name?: string): string | null {
    const ids = nodes.map((n) => n.id);
    let id: string | null = null;
    this.commit('l3d.menu.group', (doc) => {
      id = groupNodes(doc.nodes, ids, name ?? tr('l3d.node.group'));
    });
    if (id) this.setSelection([id], 'replace');
    return id;
  }

  remove(ids: readonly string[]): void {
    if (!ids.length) return;
    this.commit('l3d.menu.delete', (doc) => {
      for (const id of ids) detachNode(doc.nodes, id);
    });
    this.setSelection(this.selection.filter((id) => !ids.includes(id)), 'replace');
  }

  /** 复制：副本落在**原节点的同一个父容器**里（落到根等于把组里的东西抖出来）。 */
  duplicate(ids: readonly string[]): void {
    const doc = this.doc;
    if (!doc || !ids.length) return;
    const plan: { copy: LayoutNode; parentId: string | null }[] = [];
    for (const id of ids) {
      const node = findNode(doc.nodes, id);
      // 生成器属于它的元素，复制一份挂到根下面既画不出来也删不掉
      if (!node || node.kind === 'gen') continue;
      const [copy] = cloneNodes([node]);
      if (!copy) continue;
      copy.name = uniqueName(doc.nodes, node.name);
      const parent = findParent(doc.nodes, id);
      plan.push({ copy, parentId: parent ? parent.id : null });
    }
    if (!plan.length) return;
    this.commit('l3d.menu.duplicate', (d) => {
      for (const { copy, parentId } of plan) attachNode(d.nodes, copy, parentId);
    });
    this.setSelection(plan.map((p) => p.copy.id), 'replace');
  }

  /** 选中项里能参与组合 / 布尔的（生成器没有几何，混进去会让整组退化成空）。 */
  private get solidSelection(): string[] {
    const doc = this.doc;
    if (!doc) return [];
    return this.selection.filter((id) => findNode(doc.nodes, id)?.kind !== 'gen');
  }

  group(): void {
    const ids = this.solidSelection;
    if (ids.length < 2) return;
    let id: string | null = null;
    this.commit('l3d.menu.group', (doc) => {
      id = groupNodes(doc.nodes, ids);
    });
    if (id) this.setSelection([id], 'replace');
    else this.notice = tr('l3d.msg.sameLevel');
  }

  ungroup(id?: string): void {
    const target = id ?? this.selection[0];
    if (!target) return;
    const node = this.nodeById(target);
    // 布尔与组一样可以「解除」：拿回原来的元素（见 `ungroupNode` 的注释）。
    if (!node || node.kind === 'shape' || node.kind === 'gen' || node.kind === 'mesh') return;
    let ids: string[] = [];
    this.commit('l3d.menu.ungroup', (doc) => {
      ids = ungroupNode(doc.nodes, target);
    });
    if (ids.length) this.setSelection(ids, 'replace');
  }

  boolean(op: LayoutBoolOp): void {
    /*
     * 光源不是几何：混进布尔只会让 `makeBoolean` 返回 null（那条「需要两个元素」的
     * 提示会把人引向错的方向），所以在**这里**先摘掉它。分组仍然允许带灯 ——
     * 「把灯和它照的东西放一组」是常见用法（一起移动）。
     */
    const doc0 = this.doc;
    const ids = this.solidSelection.filter((id) => doc0 && findNode(doc0.nodes, id)?.kind !== 'light');
    if (ids.length < 2) {
      this.notice = tr('l3d.bool.needTwo');
      return;
    }
    let id: string | null = null;
    this.commit('l3d.menu.bake', (doc) => {
      id = makeBoolean(doc.nodes, ids, op);
    });
    if (id) this.setSelection([id], 'replace');
    else this.notice = tr('l3d.msg.sameLevel');
  }

  /** 选中项被删除 / 重建后，把选中的 id 收敛到「仍然存在」的那批。 */
  private fixSelection(): void {
    const doc = this.doc;
    if (!doc) return;
    const alive = this.selection.filter((id) => !!findNode(doc.nodes, id));
    if (alive.length !== this.selection.length) this.selection = alive;
  }

  rename(id: string, name: string): void {
    const next = name.trim().slice(0, 64);
    if (!next) return;
    this.commit('l3d.insp.name', (doc) => {
      const n = findNode(doc.nodes, id);
      if (n) n.name = next;
    });
  }

  toggleHidden(ids: readonly string[]): void {
    const doc = this.doc;
    if (!doc || !ids.length) return;
    const anyVisible = ids.some((id) => !findNode(doc.nodes, id)?.hidden);
    this.commit('l3d.menu.hide', (d) => {
      for (const id of ids) {
        const n = findNode(d.nodes, id);
        if (!n) continue;
        if (anyVisible) n.hidden = true;
        else delete n.hidden;
      }
    });
  }

  /* ---------------------------------------------------------------- 属性 */

  setTransform(id: string, patch: Partial<LayoutTransform>, live = false): void {
    const write = (doc: Layout3DDoc): void => {
      const n = findNode(doc.nodes, id);
      // 生成器没有自己的变换（它跟着所属元素走）
      if (n && n.kind !== 'gen') n.transform = { ...n.transform, ...patch };
    };
    if (live) this.live(write);
    else this.commit('l3d.insp.transform', write);
  }

  /** 连续改动（滑杆 / 拖拽）的统一入口：第一次自动开手势，最后必须 `endLive`。 */
  liveWrite(fn: (doc: Layout3DDoc) => void): void {
    if (!this.inGesture) this.beginGesture();
    this.live(fn);
  }

  /** 收尾一次连续改动（一次撤销）。 */
  endLive(label: MessageKey): void {
    if (this.inGesture) this.endGesture(label);
  }

  /**
   * 材质 / 材质类字段的批量写入。
   *
   * **组没有材质**：写组的时候把补丁下发给它的所有后代形状 —— 「选中这个组合
   * 改颜色」是用户最自然的动作，而组本身没有表面可以涂。
   */
  setMaterial(ids: readonly string[], patch: Partial<LayoutMaterial>, live = false): void {
    /*
     * 取色卡给的是**主题引用**（`@accent1` / `@accent1.40`），而 three 的
     * `Color` 只认 hex —— 直接存引用会让 `new Color('@accent1')` 解析失败变白，
     * 表现是「颜色怎么改都是白的」。所以写入时就按**工程级**配色方案解析成具体
     * 色值（与检查器 / 粒子参数同一条口径：非排版字段存裸 hex，不存引用）。
     */
    const resolve = (c: string | undefined): string | undefined =>
      c !== undefined && !c.startsWith('#') ? resolveProjectColor(c) : c;
    const resolved: Partial<LayoutMaterial> = { ...patch };
    const color = resolve(patch.color);
    if (color !== undefined) resolved.color = color;
    const emissive = resolve(patch.emissive);
    if (emissive !== undefined) resolved.emissive = emissive;
    const write = (doc: Layout3DDoc): void => {
      const apply = (n: LayoutNode): void => {
        // 生成器与光源没有材质，补丁下发时跳过它们（组则继续下钻）
        if (n.kind === 'gen' || n.kind === 'light') return;
        if (n.kind === 'group') {
          for (const c of n.children) apply(c);
          return;
        }
        n.material = { ...n.material, ...resolved };
      };
      for (const id of ids) {
        const n = findNode(doc.nodes, id);
        if (n) apply(n);
      }
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.insp.material', write);
  }

  setShapeParam(id: string, key: string, value: number | string, live = false): void {
    const write = (doc: Layout3DDoc): void => {
      const n = findNode(doc.nodes, id);
      if (n && n.kind === 'shape') n.shape = { ...n.shape, params: { ...n.shape.params, [key]: value } };
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.insp.shape', write);
  }

  setShapePath(id: string, path: string): void {
    this.commit('l3d.insp.path', (doc) => {
      const n = findNode(doc.nodes, id);
      if (n && n.kind === 'shape') n.path = path;
    });
  }

  setShapeType(id: string, type: ShapeType): void {
    this.commit('l3d.insp.shape', (doc) => {
      const n = findNode(doc.nodes, id);
      if (n && n.kind === 'shape') {
        const fresh = makeShapeNode(type);
        n.shape = fresh.shape;
        n.name = shapeDef(type) ? tr(shapeDef(type)!.labelKey) : n.name;
      }
    });
  }

  /* ---------------------------------------------------------------- 场景 / 相机 */

  setScene(patch: Partial<LayoutSceneSettings>, live = false): void {
    /*
     * 天空 / 环境光颜色会被 `new Color()` / `codegen` 直接吃进去，只认 hex；
     * 取色卡给的是槽位引用，所以与材质同一条口径，写入时就按工程方案解析。
     */
    const next: Partial<LayoutSceneSettings> = { ...patch };
    if (patch.sky !== undefined && !patch.sky.startsWith('#')) next.sky = resolveProjectColor(patch.sky);
    if (patch.ambientColor !== undefined && !patch.ambientColor.startsWith('#')) {
      next.ambientColor = resolveProjectColor(patch.ambientColor);
    }
    const write = (doc: Layout3DDoc): void => {
      doc.scene = { ...doc.scene, ...next };
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.insp.sceneLight', write);
  }

  setSun(patch: Partial<LayoutSceneSettings['sun']>, live = false): void {
    const next: Partial<LayoutSceneSettings['sun']> = { ...patch };
    if (patch.color !== undefined && !patch.color.startsWith('#')) next.color = resolveProjectColor(patch.color);
    const write = (doc: Layout3DDoc): void => {
      doc.scene = { ...doc.scene, sun: { ...doc.scene.sun, ...next } };
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.insp.sun', write);
  }

  /** 透明背景开关（`true` 才写键，删键 = 不透明）。 */
  setTransparent(on: boolean): void {
    this.commit('l3d.insp.transparent', (doc) => {
      if (on) doc.scene.transparent = true;
      else delete doc.scene.transparent;
    });
  }

  setCamera(patch: Partial<LayoutCameraSettings>, live = false): void {
    const write = (doc: Layout3DDoc): void => {
      doc.camera = { ...doc.camera, ...patch };
    };
    if (live) this.live(write);
    else this.commit('l3d.insp.camera', write);
  }

  /** 整份换掉文档（导入草图 / 重置）。 */
  replaceDoc(doc: Layout3DDoc): void {
    this.commit('l3d.msg.imported', (d) => {
      d.nodes = doc.nodes;
      d.scene = doc.scene;
      d.camera = doc.camera;
      d.seed = doc.seed;
    });
    this.setSelection([], 'replace');
  }

  /* ---------------------------------------------------------------- 生命周期 */

  /** 进编辑器（片段 id 变了就重置选中与展开）。 */
  open(clipId: string): void {
    if (this.clipId === clipId) return;
    this.clipId = clipId;
    this.selection = [];
    this.expanded = [];
    this.special = null;
    this.editMode = 'object';
    this.meshSel = null;
    this.menu = null;
    this.notice = null;
  }

  close(): void {
    this.cancelGesture();
    this.clipId = null;
    this.selection = [];
    this.editMode = 'object';
    this.meshSel = null;
    this.menu = null;
    this.notice = null;
  }

  /** 空文档的兜底：片段存在但没有 doc（手改 JSON / 早期数据）。 */
  ensureDoc(): void {
    const clip = this.clip;
    if (!clip || clip.source.type !== 'layout') return;
    const doc = (clip.source as { doc?: Layout3DDoc }).doc;
    if (!doc || !Array.isArray(doc.nodes)) {
      this.commit('l3d.title', (d) => {
        Object.assign(d, createLayoutDoc(appState.store.project.seed));
      });
    }
  }

  /** 场景里有多少个可渲染表面（检查器与工具栏的计数）。 */
  get meshCount(): number {
    let n = 0;
    walkNodes(this.nodes, (node) => {
      if (node.kind === 'shape' || node.kind === 'bool' || node.kind === 'mesh') n += 1;
    });
    return n;
  }

  /**
   * 选中节点所在容器（给「在当前组里添加」用）。
   *
   * 形状与生成器都返回 null：形状的子列表只装生成器，而生成器的「容器」就是
   * 它的元素 —— 往那里面加基本图形会得到一个永远画不出来的节点。
   */
  get selectionParent(): string | null {
    const doc = this.doc;
    if (!doc || this.selection.length !== 1) return null;
    const self = findNode(doc.nodes, this.selection[0]!);
    if (!self || self.kind === 'shape' || self.kind === 'gen' || self.kind === 'mesh') return null;
    const p = findParent(doc.nodes, self.id);
    return p && p.kind === 'shape' ? null : p ? p.id : null;
  }
}

export const layoutUi = new LayoutState();
