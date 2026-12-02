<script lang="ts">
  /**
   * LayoutToolbar — 预览上方那一行工具。
   *
   * 滚轮横向滚动（`overflow-x: auto` + wheel → scrollLeft）：按钮只会越加越多，
   * 而这一行的高度是固定的 34px —— 换行会把画面往下推，滚动的代价小得多。
   *
   * 布尔四个按钮的可用性只看「选中 ≥2」，判定与 `layout-state` 里的写入端一致。
   */
  import IconButton from '../controls/IconButton.svelte';
  import Select from '../controls/Select.svelte';
  import { tr } from '../../i18n/index.svelte';
  import type { MessageKey } from '../../i18n/locales';
  import type { IconName } from '../icons';
  import { layoutUi, type EditMode, type LayoutTool } from './layout-state.svelte';
  import type { LayoutStyle } from '../../layout3d/build';
  import type { LayoutBoolOp } from '../../layout3d/document';

  interface Props {
    onAdd: (ev: MouseEvent) => void;
    onSave: () => void;
    onImport: () => void;
    onConvert: () => void;
    onFocus: () => void;
  }
  const { onAdd, onSave, onImport, onConvert, onFocus }: Props = $props();

  let bar = $state<HTMLDivElement | null>(null);

  const TOOLS: { id: LayoutTool; icon: IconName; label: MessageKey; key: string }[] = [
    { id: 'move', icon: 'move', label: 'l3d.tool.move', key: 'G' },
    { id: 'rotate', icon: 'rotate-cw', label: 'l3d.tool.rotate', key: 'R' },
    { id: 'scale', icon: 'scaling', label: 'l3d.tool.scale', key: 'S' },
  ];

  const EDIT_MODES: { id: EditMode; icon: IconName; label: MessageKey }[] = [
    { id: 'object', icon: 'box', label: 'l3d.mode.object' },
    { id: 'vertex', icon: 'circle', label: 'l3d.mode.vertex' },
    { id: 'edge', icon: 'minus', label: 'l3d.mode.edge' },
    { id: 'face', icon: 'square-dashed', label: 'l3d.mode.face' },
  ];

  const BOOLS: { op: LayoutBoolOp; icon: IconName; label: MessageKey }[] = [
    { op: 'union', icon: 'squares-unite', label: 'l3d.bool.union' },
    { op: 'intersect', icon: 'squares-intersect', label: 'l3d.bool.intersect' },
    { op: 'subtract', icon: 'squares-subtract', label: 'l3d.bool.subtract' },
    { op: 'xor', icon: 'squares-exclude', label: 'l3d.bool.xor' },
  ];

  const STYLE_OPTIONS: { value: LayoutStyle; label: string }[] = [
    { value: 'default', label: tr('l3d.style.default') },
    { value: 'unlit', label: tr('l3d.style.unlit') },
    { value: 'wireframe', label: tr('l3d.style.wireframe') },
  ];

  const canBool = $derived(layoutUi.selection.length >= 2);
  const hasSelection = $derived(layoutUi.selection.length > 0);
  const hasGroup = $derived(layoutUi.selectedNodes.some((n) => n.kind === 'group' || n.kind === 'bool'));
  const meshSelected = $derived(layoutUi.meshNode !== null);

  function scroll(ev: WheelEvent): void {
    if (!bar) return;
    if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
    bar.scrollLeft += ev.deltaY;
  }
</script>

<div class="bar" bind:this={bar} onwheel={scroll} data-testid="l3d-toolbar">
  <IconButton icon="plus" label={tr('l3d.menu.add')} size="sm" tipPlacement="bottom" testid="l3d-add" onclick={(e) => onAdd(e)} />
  <span class="sep"></span>

  {#each TOOLS as t (t.id)}
    <IconButton
      icon={t.icon}
      label={tr(t.label)}
      shortcut={t.key}
      size="sm"
      tipPlacement="bottom"
      active={layoutUi.tool === t.id}
      testid={`l3d-tool-${t.id}`}
      onclick={() => (layoutUi.tool = t.id)}
    />
  {/each}

  <span class="sep"></span>
  {#each EDIT_MODES as m (m.id)}
    <IconButton
      icon={m.icon}
      label={tr(m.label)}
      size="sm"
      tipPlacement="bottom"
      active={layoutUi.editMode === m.id}
      disabled={m.id !== 'object' && !meshSelected}
      testid={`l3d-mode-${m.id}`}
      onclick={() => layoutUi.setEditMode(m.id)}
    />
  {/each}

  <span class="sep"></span>
  {#each BOOLS as b (b.op)}
    <IconButton
      icon={b.icon}
      label={tr(b.label)}
      size="sm"
      tipPlacement="bottom"
      disabled={!canBool}
      testid={`l3d-bool-${b.op}`}
      onclick={() => layoutUi.boolean(b.op)}
    />
  {/each}

  <span class="sep"></span>
  <div class="style">
    <Select
      value={layoutUi.style}
      options={STYLE_OPTIONS}
      ariaLabel={tr('l3d.tool.style')}
      testid="l3d-style"
      onchange={(v) => (layoutUi.style = v)}
    />
  </div>

  <span class="sep"></span>
  <IconButton
    icon="grid-3x3"
    label={tr('l3d.tool.grid')}
    size="sm"
    tipPlacement="bottom"
    active={layoutUi.grid}
    testid="l3d-grid"
    onclick={() => (layoutUi.grid = !layoutUi.grid)}
  />
  <IconButton
    icon="axis-3d"
    label={tr('l3d.tool.pivot')}
    size="sm"
    tipPlacement="bottom"
    active={layoutUi.pivotAtOrigin}
    testid="l3d-pivot"
    onclick={() => (layoutUi.pivotAtOrigin = !layoutUi.pivotAtOrigin)}
  />
  <IconButton
    icon="focus"
    label={tr('l3d.tool.focus')}
    shortcut="F"
    size="sm"
    tipPlacement="bottom"
    disabled={!hasSelection}
    testid="l3d-focus"
    onclick={onFocus}
  />
  <IconButton
    icon="copy"
    label={tr('l3d.tool.duplicate')}
    shortcut="Ctrl+D"
    size="sm"
    tipPlacement="bottom"
    disabled={!hasSelection}
    testid="l3d-duplicate"
    onclick={() => layoutUi.duplicate(layoutUi.selection)}
  />
  <IconButton
    icon="trash"
    label={tr('l3d.tool.delete')}
    shortcut="Del"
    size="sm"
    variant="danger"
    tipPlacement="bottom"
    disabled={!hasSelection}
    testid="l3d-delete"
    onclick={() => layoutUi.remove(layoutUi.selection)}
  />
  <IconButton
    icon="combine"
    label={tr('l3d.tool.group')}
    size="sm"
    tipPlacement="bottom"
    disabled={layoutUi.selection.length < 2}
    testid="l3d-group"
    onclick={() => layoutUi.group()}
  />
  <IconButton
    icon="ungroup"
    label={tr('l3d.tool.ungroup')}
    size="sm"
    tipPlacement="bottom"
    disabled={!hasGroup}
    testid="l3d-ungroup"
    onclick={() => layoutUi.ungroup()}
  />

  <span class="grow"></span>
  <IconButton icon="save" label={tr('l3d.tool.save')} size="sm" tipPlacement="bottom" testid="l3d-save" onclick={onSave} />
  <IconButton icon="import" label={tr('l3d.tool.import')} size="sm" tipPlacement="bottom" testid="l3d-import" onclick={onImport} />
  <IconButton icon="code" label={tr('l3d.tool.exportThree')} size="sm" tipPlacement="bottom" testid="l3d-convert" onclick={onConvert} />
</div>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 34px;
    padding: 0 6px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    background: var(--surface-1);
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  .bar::-webkit-scrollbar {
    height: 0;
  }
  .sep {
    width: 1px;
    height: 16px;
    margin: 0 4px;
    background: var(--border);
    flex: none;
  }
  .style {
    width: 108px;
    flex: none;
  }
  .grow {
    flex: 1 1 auto;
    min-width: 8px;
  }
</style>
