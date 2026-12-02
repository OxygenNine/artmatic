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
import { resolveThemeColor, themeById } from '../../typography/theme';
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
  makeShapeNode,
  ungroupNode,
  uniqueName,
  walkNodes,
  type Layout3DDoc,
  type LayoutBoolOp,
  type LayoutCameraSettings,
  type LayoutMaterial,
  type LayoutNode,
  type LayoutSceneSettings,
  type LayoutTransform,
} from '../../layout3d/document';
import { shapeDef, type ShapeType } from '../../layout3d/primitives';
import type { LayoutStyle } from '../../layout3d/build';

export type LayoutTool = 'move' | 'rotate' | 'scale';
export type SelectMode = 'replace' | 'add' | 'toggle';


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
        if (n.kind !== 'shape' && this.expanded.includes(n.id)) walk(n.children);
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
      if (parentId && (!list || list.kind === 'shape')) {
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
      if (!node) continue;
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

  group(): void {
    if (this.selection.length < 2) return;
    let id: string | null = null;
    this.commit('l3d.menu.group', (doc) => {
      id = groupNodes(doc.nodes, this.selection);
    });
    if (id) this.setSelection([id], 'replace');
    else this.notice = tr('l3d.msg.sameLevel');
  }

  ungroup(id?: string): void {
    const target = id ?? this.selection[0];
    if (!target) return;
    const node = this.nodeById(target);
    // 布尔与组一样可以「解除」：拿回原来的元素（见 `ungroupNode` 的注释）。
    if (!node || node.kind === 'shape') return;
    let ids: string[] = [];
    this.commit('l3d.menu.ungroup', (doc) => {
      ids = ungroupNode(doc.nodes, target);
    });
    if (ids.length) this.setSelection(ids, 'replace');
  }

  boolean(op: LayoutBoolOp): void {
    if (this.selection.length < 2) {
      this.notice = tr('l3d.bool.needTwo');
      return;
    }
    let id: string | null = null;
    this.commit('l3d.menu.bake', (doc) => {
      id = makeBoolean(doc.nodes, this.selection, op);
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
      if (n) n.transform = { ...n.transform, ...patch };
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
     * 表现是「颜色怎么改都是白的」。3D 草稿不在配色方案体系里，所以在这里
     * 就把引用解析成当前默认方案的具体色值。
     */
    const resolved = patch.color !== undefined && !patch.color.startsWith('#')
      ? { ...patch, color: resolveThemeColor(patch.color, themeById(null)) }
      : patch;
    const write = (doc: Layout3DDoc): void => {
      const apply = (n: LayoutNode): void => {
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
    const write = (doc: Layout3DDoc): void => {
      doc.scene = { ...doc.scene, ...patch };
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.insp.sceneLight', write);
  }

  setSun(patch: Partial<LayoutSceneSettings['sun']>, live = false): void {
    const write = (doc: Layout3DDoc): void => {
      doc.scene = { ...doc.scene, sun: { ...doc.scene.sun, ...patch } };
    };
    if (live) this.liveWrite(write);
    else this.commit('l3d.insp.sunIntensity', write);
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
    this.menu = null;
    this.notice = null;
  }

  close(): void {
    this.cancelGesture();
    this.clipId = null;
    this.selection = [];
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
      if (node.kind !== 'group') n += 1;
    });
    return n;
  }

  /** 选中节点所在容器（给「在当前组里添加」用）。 */
  get selectionParent(): string | null {
    const doc = this.doc;
    if (!doc || this.selection.length !== 1) return null;
    const p = findParent(doc.nodes, this.selection[0]!);
    return p ? p.id : null;
  }
}

export const layoutUi = new LayoutState();
