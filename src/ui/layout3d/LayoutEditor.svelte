<script lang="ts">
  /**
   * LayoutEditor — 3D 草稿的**全屏子系统**（第四个）。
   *
   * 与时间轴主界面是同格兄弟：切页时主界面只是 `display:none`（不卸载，卸载
   * `<Preview>` 会丢主链的 WebGL 上下文）。本组件自己开**另一台** WebGL 上下文
   * 画草图 —— 与片段渲染那台也无关（那台在 `layout3d/runtime.ts` 里，给合成链
   * 出图；这台的画面只给用户看）。
   *
   * 三列：元素树 | 舞台 | 检查器。中间那列永远在，两侧可隐藏、可拖宽。
   */
  import { onDestroy } from 'svelte';
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import Menu from '../controls/Menu.svelte';
  import Modal from '../controls/Modal.svelte';
  import Button from '../controls/Button.svelte';
  import TextField from '../controls/TextField.svelte';
  import Select from '../controls/Select.svelte';
  import type { MenuItem } from '../controls/menu-model';
  import { layoutUi } from './layout-state.svelte';
  import { createViewport, type LayoutViewport } from './viewport';
import { resolveClipPaletteColors } from '../../core/palette';
  import ElementTree from './ElementTree.svelte';
  import LayoutInspector from './LayoutInspector.svelte';
  import LayoutToolbar from './LayoutToolbar.svelte';
  import EulerBall from './EulerBall.svelte';
  import { SHAPES } from '../../layout3d/primitives';
  import type { ShapeType } from '../../layout3d/primitives';
  import { GENERATORS } from '../../layout3d/generators';
  import { LIGHT_LABEL_KEYS, LIGHT_TYPES, type LayoutBoolOp } from '../../layout3d/document';
  import { listLayouts, loadLayout, saveLayout, layoutDisplayName } from '../../layout3d/storage';
  import { convertLayoutDocToThree } from './convert';
  import { textToPath, defaultTextFamily } from './text-path';

  interface Props {
    clipId: string;
  }
  const { clipId }: Props = $props();

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let stageEl = $state<HTMLDivElement | null>(null);
  let svgInput = $state<HTMLInputElement | null>(null);
  let viewport: LayoutViewport | null = null;
  let stats = $state({ meshes: 0, triangles: 0, booleanOk: true, generatorsClipped: 0 });

  const doc = $derived.by(() => {
    void appState.version;
    const d = layoutUi.doc;
    if (!d) return null;
    // 相机要拷一份给欧拉球：它读 `camera.pos` 那几项，而 store 是原地改的。
    return {
      nodes: d.nodes,
      camera: { ...d.camera, pos: [...d.camera.pos] as [number, number, number], target: [...d.camera.target] as [number, number, number] },
      nodeCount: d.nodes.length,
    };
  });

  $effect(() => {
    layoutUi.open(clipId);
    layoutUi.ensureDoc();
  });

  /* ------------------------------------------------------------ 视口 */

  $effect(() => {
    const canvas = canvasEl;
    if (!canvas) return;
    const vp = createViewport(canvas, {
      getDoc: () => {
        const clip = layoutUi.clip;
        if (!clip) return null;
        const resolved = resolveClipPaletteColors(appState.project, clip);
        return resolved.kind === 'source' && resolved.source.type === 'layout' ? resolved.source.doc : null;
      },
      getSelection: () => layoutUi.selection,
      getStyle: () => layoutUi.style,
      getGrid: () => layoutUi.grid,
      getTool: () => layoutUi.tool,
      getPivotAtOrigin: () => layoutUi.pivotAtOrigin,
      getEditMode: () => layoutUi.editMode,
      getMeshNode: () => layoutUi.meshNode,
      getMeshSel: () => layoutUi.meshSel,
      onSelect: (ids, mode) => layoutUi.setSelection(ids, mode),
      onMenu: (x, y) => openMenuAt(x, y),
      onCamera: (patch, live) => layoutUi.setCamera(patch, live),
      onTransforms: (list, live) => {
        for (const e of list) layoutUi.setTransform(e.id, e.transform, live);
      },
      onMeshSelect: (nodeId, mode, picked, additive) =>
        layoutUi.selectMeshFeature(nodeId, mode, picked, additive),
      onMeshVerts: (nodeId, verts, live) => layoutUi.setMeshVertices(nodeId, verts, live),
      onGestureStart: () => layoutUi.beginGesture(),
      onGestureEnd: (label) => layoutUi.endGesture(label),
      onChanged: () => (stats = vp.stats()),
    });
    viewport = vp;
    return () => {
      vp.dispose();
      viewport = null;
    };
  });

  // 文档 / 选择 / 显示开关变了就同步一次视口。`appState.version` 是文档的
  // 响应式信号（见 `layoutUi.docLive` 的注释）。
  $effect(() => {
    void appState.version;
    void layoutUi.revision;
    void layoutUi.selection;
    void layoutUi.special;
    void layoutUi.style;
    void layoutUi.grid;
    void layoutUi.tool;
    void layoutUi.pivotAtOrigin;
    void layoutUi.editMode;
    void layoutUi.meshSel;
    const vp = viewport;
    if (!vp) return;
    vp.sync();
    stats = vp.stats();
  });

  onDestroy(() => layoutUi.close());

  /* ------------------------------------------------------------ 菜单 */

  let menu = $state<{ x: number; y: number } | null>(null);
  /**
   * 这次菜单的落点（右键时鼠标在地面上的投影）。
   *
   * 在 SketchUp 里「在鼠标位置创建」是默认行为：在原点创建反而要么先点一下
   * 原点、要么创建完再拖过去。「以原点为操作中心」开着时才回到原点。
   */
  let spawn = $state<[number, number, number] | null>(null);

  function openMenuAt(x: number, y: number): void {
    menu = { x, y };
    spawn = viewport?.groundAt(x, y) ?? null;
  }

  function addShape(type: ShapeType): void {
    menu = null;
    const parentId = layoutUi.selectionParent;
    layoutUi.addShape(type, {
      parentId,
      // 开「以原点为操作中心」时由 `addShape` 忽略这个落点
      ...(spawn ? { position: spawn } : {}),
    });
  }

  function menuItems(): MenuItem[] {
    const groups: { key: 'simple' | 'complex' | 'model'; label: string }[] = [
      { key: 'simple', label: tr('l3d.group.simple') },
      { key: 'complex', label: tr('l3d.group.complex') },
      { key: 'model', label: tr('l3d.group.model') },
    ];
    const add: MenuItem = {
      id: 'add',
      label: tr('l3d.menu.add'),
      icon: 'plus',
      children: groups.map((g) => ({
        id: `add-${g.key}`,
        label: g.label,
        children: SHAPES.filter((s) => s.group === g.key).map((s) => ({
          id: `shape-${s.type}`,
          label: tr(s.labelKey),
          onselect: () => addShape(s.type),
        })),
      })),
    };

    // 生成器只能挂在元素上：选中的是元素本身，或它下面的某个生成器
    const host = layoutUi.generatorHost;
    const bakeTarget = layoutUi.selectedNodes.length === 1 && (layoutUi.selectedNodes[0]!.kind === 'shape' || layoutUi.selectedNodes[0]!.kind === 'bool')
      ? layoutUi.selectedNodes[0]!
      : null;
    const gen: MenuItem = {
      id: 'gen',
      label: tr('l3d.menu.addGenerator'),
      icon: 'wand-sparkles',
      testid: 'l3d-menu-gen',
      disabled: !host,
      children: GENERATORS.map((g) => ({
        id: `gen-${g.type}`,
        label: tr(g.labelKey),
        testid: `l3d-menu-gen-${g.type}`,
        onselect: () => {
          if (host) layoutUi.addGenerator(host.id, g.type);
          menu = null;
        },
      })),
    };

    // 元素光源：点 / 平行 / 聚光三盏。它是一个节点（有自己的位置与朝向），
    // 所以列在「添加」旁边而不是塞进形状目录里。
    const light: MenuItem = {
      id: 'light',
      label: tr('l3d.menu.addLight'),
      icon: 'sun',
      testid: 'l3d-menu-light',
      children: LIGHT_TYPES.map((t) => ({
        id: `light-${t}`,
        label: tr(LIGHT_LABEL_KEYS[t]),
        testid: `l3d-menu-light-${t}`,
        onselect: () => {
          layoutUi.addLight(t, { parentId: layoutUi.selectionParent });
          menu = null;
        },
      })),
    };

    const sel = layoutUi.selection;
    const has = sel.length > 0;
    // 生成器没有几何、光源没有表面：组合 / 布尔 / 复制都只算元素（与 `layoutUi` 的过滤同一口径）
    const solids = layoutUi.selectedNodes.filter((n) => n.kind !== 'gen' && n.kind !== 'light');
    const anyGroup = layoutUi.selectedNodes.some((n) => n.kind === 'group' || n.kind === 'bool');
    const ops: { op: LayoutBoolOp; label: string }[] = [
      { op: 'union', label: tr('l3d.bool.union') },
      { op: 'intersect', label: tr('l3d.bool.intersect') },
      { op: 'subtract', label: tr('l3d.bool.subtract') },
      { op: 'xor', label: tr('l3d.bool.xor') },
    ];

    return [
      add,
      light,
      { id: 'svg', label: tr('l3d.menu.addSvg'), icon: 'spline', onselect: () => pickSvg() },
      { id: 'text', label: tr('l3d.menu.addText'), icon: 'type', onselect: () => (textOpen = true, menu = null) },
      gen,
      {
        id: 'bakeMesh',
        label: tr('l3d.menu.bakeMesh'),
        icon: 'grid-3x3',
        testid: 'l3d-menu-bake-mesh',
        disabled: !bakeTarget,
        onselect: () => {
          if (bakeTarget) void layoutUi.bakeSelected(bakeTarget.id);
          menu = null;
        },
      },
      { id: 'sep1', separator: true },
      {
        id: 'group',
        label: tr('l3d.menu.group'),
        icon: 'combine',
        disabled: solids.length < 2,
        onselect: () => {
          layoutUi.group();
          menu = null;
        },
      },
      {
        id: 'ungroup',
        label: tr('l3d.menu.ungroup'),
        icon: 'ungroup',
        disabled: !anyGroup,
        onselect: () => {
          layoutUi.ungroup();
          menu = null;
        },
      },
      {
        id: 'bool',
        label: tr('l3d.menu.bake'),
        icon: 'squares-unite',
        disabled: solids.length < 2,
        children: ops.map((o) => ({
          id: `bool-${o.op}`,
          label: o.label,
          onselect: () => {
            layoutUi.boolean(o.op);
            menu = null;
          },
        })),
      },
      { id: 'sep2', separator: true },
      {
        id: 'dup',
        label: tr('l3d.menu.duplicate'),
        icon: 'copy',
        shortcut: 'Ctrl+D',
        disabled: !solids.length,
        onselect: () => {
          layoutUi.duplicate(sel);
          menu = null;
        },
      },
      {
        id: 'hide',
        label: tr('l3d.menu.hide'),
        icon: 'eye-off',
        disabled: !has,
        onselect: () => {
          layoutUi.toggleHidden(sel);
          menu = null;
        },
      },
      {
        id: 'del',
        label: tr('l3d.menu.delete'),
        icon: 'trash',
        danger: true,
        shortcut: 'Del',
        disabled: !has,
        onselect: () => {
          layoutUi.remove(sel);
          menu = null;
        },
      },
      { id: 'sep3', separator: true },
      {
        id: 'focus',
        label: tr('l3d.menu.focus'),
        icon: 'focus',
        disabled: !has,
        onselect: () => {
          viewport?.frame(sel);
          menu = null;
        },
      },
      { id: 'sep4', separator: true },
      { id: 'save', label: tr('l3d.menu.saveAs'), icon: 'save', onselect: () => (saveOpen = true, menu = null) },
      { id: 'import', label: tr('l3d.menu.importLayout'), icon: 'import', onselect: () => (importOpen = true, menu = null) },
      { id: 'convert', label: tr('l3d.menu.convert'), icon: 'code', onselect: () => { convert(); menu = null; } },
    ];
  }

  /* ------------------------------------------------------------ SVG / 文本 */

  function pickSvg(): void {
    menu = null;
    svgInput?.click();
  }

  async function onSvgPicked(ev: Event): Promise<void> {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      // 只取 `<path d="...">`：SVGLoader 能吃 rect / circle，但那要先转成 path，
      // 而「SVG 挤出」在这个工具里的用法就是「把矢量图挤成立体」——那些基本都是 path。
      const ds = [...text.matchAll(/<path[^>]*\sd=["']([^"']+)["']/gi)].map((m) => m[1]!);
      if (!ds.length) {
        layoutUi.notice = tr('l3d.msg.emptyFile');
        return;
      }
      layoutUi.addShape('extrude', { path: ds.join(' ') });
    } catch (err) {
      layoutUi.notice = tr('l3d.msg.readFailed', { reason: err instanceof Error ? err.message : String(err) });
    }
  }

  let textOpen = $state(false);
  let textValue = $state('ARTMATIC');
  let textFamily = $state(defaultTextFamily());
  let textBusy = $state(false);

  const familyOptions = $derived(
    appState.fonts.families().map((f) => ({ value: f, label: f })),
  );

  async function createText(): Promise<void> {
    textBusy = true;
    const res = await textToPath(textFamily, textValue);
    textBusy = false;
    if (!res.ok) {
      layoutUi.notice = tr('l3d.msg.textFailed', { reason: res.error ?? '' });
      return;
    }
    layoutUi.addShape('text3d', { path: res.path });
    textOpen = false;
  }

  /* ------------------------------------------------------------ 保存 / 导入 / 转换 */

  let saveOpen = $state(false);
  let saveName = $state('scene');
  let importOpen = $state(false);
  let importFiles = $state<string[]>([]);

  async function doSave(): Promise<void> {
    const dir = appState.activeProject.dir;
    const doc = layoutUi.doc;
    if (!dir) {
      layoutUi.notice = tr('l3d.msg.noProjectDir');
      saveOpen = false;
      return;
    }
    if (!doc) return;
    const res = await saveLayout(dir, saveName, doc);
    saveOpen = false;
    layoutUi.notice = res.ok
      ? tr('l3d.msg.saved', { name: res.file })
      : tr('l3d.msg.readFailed', { reason: res.error ?? '' });
  }

  async function openImport(): Promise<void> {
    const dir = appState.activeProject.dir;
    importOpen = true;
    importFiles = dir ? await listLayouts(dir) : [];
  }

  async function doImport(file: string): Promise<void> {
    const dir = appState.activeProject.dir;
    if (!dir) return;
    const res = await loadLayout(dir, file);
    importOpen = false;
    if (!res.ok) {
      layoutUi.notice = tr('l3d.msg.readFailed', { reason: res.error ?? '' });
      return;
    }
    layoutUi.replaceDoc(res.doc);
    layoutUi.notice = tr('l3d.msg.imported', { name: layoutDisplayName(file) });
    viewport?.frame([]);
  }

  /**
   * 转成 three.js 片段：新片段放在**同一条轨**上、紧跟草稿片段之后，
   * 草稿本身留着 —— 转换是「复制一份可编程的」，不是「替换」。
   */
  function convert(): void {
    const doc = layoutUi.doc;
    if (!doc) return;
    const res = convertLayoutDocToThree(clipId, doc);
    layoutUi.notice = res.ok
      ? tr('l3d.msg.converted')
      : tr('l3d.msg.convertFailed', { reason: res.reason });
  }

  /* ------------------------------------------------------------ 面板拖宽 */

  let resizing = $state<'tree' | 'insp' | null>(null);

  function startResize(which: 'tree' | 'insp', ev: PointerEvent): void {
    ev.preventDefault();
    resizing = which;
    const move = (e: PointerEvent): void => {
      if (which === 'tree') {
        layoutUi.treeWidth = Math.max(160, Math.min(460, layoutUi.treeWidth + (e.movementX || 0)));
      } else {
        layoutUi.inspectorWidth = Math.max(220, Math.min(520, layoutUi.inspectorWidth - (e.movementX || 0)));
      }
    };
    const up = (): void => {
      resizing = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /* ------------------------------------------------------------ 键盘 */

  function isTyping(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
  }

  function onKey(ev: KeyboardEvent): void {
    if (isTyping(ev.target)) return;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === 'd') {
      ev.preventDefault();
      layoutUi.duplicate(layoutUi.selection);
      return;
    }
    // Ctrl+G / Ctrl+Shift+G：与 Blender 的组合 / 解组一致
    if (mod && ev.key.toLowerCase() === 'g') {
      ev.preventDefault();
      if (ev.shiftKey) layoutUi.ungroup();
      else layoutUi.group();
      return;
    }
    if (mod) return;
    if (ev.key === 'Escape') {
      if (layoutUi.editMode !== 'object') {
        layoutUi.setEditMode('object');
        return;
      }
    }
    switch (ev.key.toLowerCase()) {
      case 'g':
        layoutUi.tool = 'move';
        break;
      case 'r':
        layoutUi.tool = 'rotate';
        break;
      case 's':
        layoutUi.tool = 'scale';
        break;
      case 'f':
        viewport?.frame(layoutUi.selection);
        break;
      case 'delete':
      case 'backspace':
        ev.preventDefault();
        // 编辑模式下 Delete 是删面，不是删整个元素（那是不可逆的误触）
        if (layoutUi.editMode !== 'object' && layoutUi.meshSel?.faces.length) layoutUi.deleteMeshFaces();
        else if (layoutUi.editMode === 'object') layoutUi.remove(layoutUi.selection);
        break;
      case 'escape':
        menu = null;
        layoutUi.setSelection([], 'replace');
        break;
      default:
    }
  }

  /** 空白片段的第一个元素：给一个立方体当起点（否则新页面是一片虚空）。 */
  function seedIfEmpty(): void {
    if ((layoutUi.doc?.nodes.length ?? 0) > 0) return;
    layoutUi.addShape('box');
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="l3d" data-testid="l3d-editor">
  <LayoutToolbar
    onAdd={(ev) => {
      // 工具栏的「+」不在画布上：落点取画面中心在地面上的投影
      menu = { x: ev.clientX, y: ev.clientY };
      spawn = viewport?.groundAtCenter() ?? null;
    }}
    onSave={() => (saveOpen = true)}
    onImport={() => void openImport()}
    onConvert={convert}
    onFocus={() => viewport?.frame(layoutUi.selection)}
  />

  <div class="main" class:resizing={!!resizing}>
    {#if layoutUi.treeOpen}
      <aside class="col tree" style:width={`${layoutUi.treeWidth}px`}>
        <header class="col-head">
          <span>{tr('l3d.panel.elements')}</span>
          <button class="mini" aria-label={tr('l3d.panel.toggleElements')} onclick={() => (layoutUi.treeOpen = false)}>
            ×
          </button>
        </header>
        <ElementTree onMenu={(x, y) => openMenuAt(x, y)} />
      </aside>
      <div
        class="split"
        role="separator"
        aria-orientation="vertical"
        aria-label={tr('l3d.panel.elements')}
        onpointerdown={(e) => startResize('tree', e)}
      ></div>
    {:else}
      <button
        class="reveal left"
        aria-label={tr('l3d.panel.toggleElements')}
        onclick={() => (layoutUi.treeOpen = true)}
      >
        ›
      </button>
    {/if}

    <div class="stage" bind:this={stageEl}>
      <canvas bind:this={canvasEl} class="gl" data-testid="l3d-canvas"></canvas>
      <div class="euler">
        {#if doc}
          <EulerBall
            camera={doc.camera}
            onCamera={(patch, live) => layoutUi.setCamera(patch, live)}
          />
        {/if}
      </div>
      {#if (doc?.nodeCount ?? 0) === 0}
        <div class="void">
          <p>{tr('l3d.panel.empty')}</p>
          <Button label={tr('l3d.menu.add')} icon="plus" variant="outline" onclick={seedIfEmpty} />
        </div>
      {/if}
      {#if layoutUi.notice}
        <div class="notice" role="status">
          <span>{layoutUi.notice}</span>
          <button class="mini" aria-label="close" onclick={() => (layoutUi.notice = null)}>×</button>
        </div>
      {/if}
    </div>

    {#if layoutUi.inspectorOpen}
      <div
        class="split"
        role="separator"
        aria-orientation="vertical"
        aria-label={tr('l3d.panel.inspector')}
        onpointerdown={(e) => startResize('insp', e)}
      ></div>
      <div class="col insp" style:width={`${layoutUi.inspectorWidth}px`}>
        <header class="col-head">
          <span>{tr('l3d.panel.inspector')}</span>
          <button class="mini" aria-label={tr('l3d.panel.toggleInspector')} onclick={() => (layoutUi.inspectorOpen = false)}>
            ×
          </button>
        </header>
        <LayoutInspector {stats} />
      </div>
    {:else}
      <button
        class="reveal right"
        aria-label={tr('l3d.panel.toggleInspector')}
        onclick={() => (layoutUi.inspectorOpen = true)}
      >
        ‹
      </button>
    {/if}
  </div>
</div>

{#if menu}
  <Menu items={menuItems()} at={menu} onclose={() => (menu = null)} testid="l3d-menu" />
{/if}

<input
  type="file"
  accept=".svg,image/svg+xml"
  class="hidden-input"
  bind:this={svgInput}
  onchange={onSvgPicked}
/>

{#if textOpen}
  <Modal title={tr('l3d.dlg.text')} onclose={() => (textOpen = false)} testid="l3d-text-dialog">
    <div class="dlg">
      <label class="f">
        <span>{tr('l3d.dlg.textContent')}</span>
        <TextField value={textValue} ariaLabel={tr('l3d.dlg.textContent')} maxLength={120} onchange={(v) => (textValue = v)} />
      </label>
      {#if familyOptions.length}
        <label class="f">
          <span>Font</span>
          <Select value={textFamily} options={familyOptions} ariaLabel="font" onchange={(v) => (textFamily = v)} />
        </label>
      {/if}
    </div>
    <div class="actions">
      <Button label={tr('l3d.dlg.cancel')} variant="ghost" onclick={() => (textOpen = false)} />
      <Button label={tr('l3d.dlg.confirm')} variant="accent" disabled={textBusy} onclick={() => void createText()} />
    </div>
  </Modal>
{/if}

{#if saveOpen}
  <Modal title={tr('l3d.tool.save')} onclose={() => (saveOpen = false)} testid="l3d-save-dialog">
    <div class="dlg">
      <label class="f">
        <span>{tr('l3d.dlg.saveName')}</span>
        <TextField value={saveName} ariaLabel={tr('l3d.dlg.saveName')} maxLength={60} onchange={(v) => (saveName = v)} />
      </label>
    </div>
    <div class="actions">
      <Button label={tr('l3d.dlg.cancel')} variant="ghost" onclick={() => (saveOpen = false)} />
      <Button label={tr('l3d.dlg.confirm')} variant="accent" onclick={() => void doSave()} />
    </div>
  </Modal>
{/if}

{#if importOpen}
  <Modal title={tr('l3d.dlg.importPick')} onclose={() => (importOpen = false)} testid="l3d-import-dialog">
    {#if importFiles.length === 0}
      <p class="empty">{tr('l3d.dlg.empty')}</p>
    {:else}
      <ul class="files">
        {#each importFiles as f (f)}
          <li>
            <button onclick={() => void doImport(f)}>{layoutDisplayName(f)}</button>
          </li>
        {/each}
      </ul>
    {/if}
  </Modal>
{/if}

<style>
  .l3d {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--surface-0);
    grid-column: 1 / -1;
    grid-row: 1;
  }
  .main {
    display: flex;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
  }
  .main.resizing {
    user-select: none;
  }
  .col {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    flex: none;
    background: var(--surface-1);
  }
  .col.tree {
    border-right: 1px solid var(--border);
  }
  .col.insp {
    border-left: 1px solid var(--border);
  }
  .col-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 26px;
    padding: 0 6px 0 10px;
    border-bottom: 1px solid var(--border);
    font-size: var(--fs-xs);
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    flex: none;
  }
  .mini {
    border: 0;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 14px;
    line-height: 1;
    padding: 0 4px;
  }
  .mini:hover {
    color: var(--text-primary);
  }
  .split {
    flex: none;
    width: 4px;
    cursor: ew-resize;
    background: transparent;
  }
  .split:hover,
  .resizing .split {
    background: var(--accent);
  }
  .stage {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    background: var(--surface-0);
  }
  .gl {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }
  .euler {
    position: absolute;
    top: 8px;
    left: 8px;
    pointer-events: auto;
  }
  .void {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
    font-size: var(--fs-sm);
    pointer-events: none;
  }
  .void :global(button) {
    pointer-events: auto;
  }
  .notice {
    position: absolute;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface-2);
    color: var(--text-primary);
    font-size: var(--fs-xs);
    box-shadow: var(--sh-pop);
  }
  .reveal {
    flex: none;
    width: 16px;
    border: 0;
    background: var(--surface-1);
    color: var(--text-muted);
    cursor: pointer;
  }
  .reveal.left {
    border-right: 1px solid var(--border);
  }
  .reveal.right {
    border-left: 1px solid var(--border);
  }
  .hidden-input {
    display: none;
  }
  /*
   * 框选矩形由 `viewport.ts` **动态创建**（它不在 Svelte 的作用域里，拿不到
   * 哈希过的 class），所以必须写成 `:global`。少了这条，框选能用但看不见 ——
   * 拖的时候一片空白，用户会以为没选中。
   */
  :global(.l3d-bbox) {
    position: absolute;
    border: 1px solid var(--accent);
    /* 半透明：框住的东西要能看见（不透明的矩形等于把选区遮住） */
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    pointer-events: none;
    z-index: 2;
  }
  .dlg {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 16px;
    min-width: 320px;
  }
  .f {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--fs-xs);
    color: var(--text-secondary);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 10px 16px 14px;
  }
  .empty {
    padding: 16px;
    color: var(--text-muted);
    font-size: var(--fs-sm);
  }
  .files {
    list-style: none;
    margin: 0;
    padding: 6px;
    max-height: 320px;
    overflow-y: auto;
  }
  .files button {
    display: block;
    width: 100%;
    padding: 6px 10px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-primary);
    font-size: var(--fs-sm);
    text-align: left;
    cursor: pointer;
  }
  .files button:hover {
    background: var(--surface-hover);
  }
</style>
