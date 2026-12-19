<script lang="ts">
  /**
   * ThreeOverlay — 叠在 Preview 画面上的控件层（由 `Preview.svelte` 在操控页渲染）。
   *
   * 只负责命中检测、画选择框 / 手柄与把拖拽换算成参数写入：矩形由代码的
   * `controls(params)` 给出，宿主不保存任何与代码平行的几何数据。
   *
   * 坐标基准是 `.pv-stage`（它正好包住 canvas 的显示盒），所以百分比直接就是
   * 画面归一化坐标。拖动是一笔撤销（beginTx → touch → endTx）；中途 Esc /
   * pointercancel / 卸载都回滚，不留悬空事务。
   */
  import { onDestroy } from 'svelte';
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { resolveLabel } from '../../i18n/label';
  import { modTable } from '../../core/modulation';
  import {
    type ThreeControlDef,
    type ThreeParamDef,
  } from '../../three/code';
  import {
    controlCapability,
    dragThreeControl,
    type ThreeControlHandle,
  } from '../../three/controls';
  import { resolveThreeCode } from '../../three/ref';
  import { buildThreeView } from './three-view';
  import { threePage } from './three-state.svelte';
  import Icon from '../Icon.svelte';

  let rootEl = $state<HTMLDivElement | null>(null);

  const view = $derived.by(() => {
    void appState.version;
    void appState.pluginRevision;
    const clipId = appState.threeClipId;
    if (!clipId) return null;
    const found = appState.store.findClip(clipId);
    if (!found || found.clip.kind !== 'source' || found.clip.source.type !== 'three') return null;
    const clip = found.clip;
    const src = found.clip.source;
    const code = resolveThreeCode(src, (r) => appState.plugins.threeCode(r.plugin, r.name));
    const project = appState.store.project;
    return buildThreeView({
      clip,
      code,
      rctx: {
        grid: project.beatGrid,
        fps: project.fps,
        seed: project.seed,
        clipStart: clip.start,
        mods: modTable(project.modulators),
        music: (t: number) => appState.audio.musicAt(t),
      },
      t: appState.playT,
    });
  });

  /** 片段被删 / 控件表变化后，选中的 id 可能已经不存在。 */
  $effect(() => {
    const ids = view?.controls.map((c) => c.id) ?? [];
    if (threePage.selectedControl !== null && !ids.includes(threePage.selectedControl)) {
      threePage.select(null);
    }
  });

  interface DragState {
    control: ThreeControlDef;
    handle: ThreeControlHandle;
    pointerId: number;
    startX: number;
    startY: number;
    startValues: Record<string, number | string>;
    defs: ThreeParamDef[];
    driven: Set<string>;
    tx: boolean;
    cleanup: () => void;
  }

  let drag: DragState | null = null;

  function finishDrag(cancel: boolean): void {
    const state = drag;
    if (!state) return;
    drag = null;
    state.cleanup();
    if (state.tx) {
      appState.registerGestureCancel(null);
      if (cancel) appState.store.cancelTx();
      else appState.store.endTx(tr('insp.editParam'));
    }
  }

  function onMove(ev: PointerEvent, state: DragState): void {
    if (drag !== state) return;
    const root = rootEl;
    if (!root) return;
    const r = root.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const dx = (ev.clientX - state.startX) / r.width;
    const dy = (ev.clientY - state.startY) / r.height;
    const res = dragThreeControl({
      control: state.control,
      defs: state.defs,
      startValues: state.startValues,
      driven: state.driven,
      handle: state.handle,
      dx,
      dy,
    });
    if (Object.keys(res.patch).length === 0) return;
    if (!state.tx) {
      appState.store.beginTx();
      state.tx = true;
      appState.registerGestureCancel(() => finishDrag(true));
    }
    const clipId = appState.threeClipId;
    const found = clipId ? appState.store.findClip(clipId) : null;
    if (!found || found.clip.kind !== 'source' || found.clip.source.type !== 'three') return;
    found.clip.source.params = { ...(found.clip.source.params ?? {}), ...res.patch };
    appState.store.touch();
  }

  function beginDrag(e: PointerEvent, control: ThreeControlDef, handle: ThreeControlHandle): void {
    if (e.button !== 0 || !view) return;
    const cap = controlCapability(control, view.defs, view.driven);
    if (handle === 'move' ? !cap.move : !cap.resize) return;
    const state: DragState = {
      control,
      handle,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startValues: { ...(view.source.params ?? {}) },
      defs: view.defs,
      driven: view.driven,
      tx: false,
      cleanup: () => {},
    };
    const onPointerMove = (ev: PointerEvent): void => {
      if (ev.pointerId === state.pointerId) onMove(ev, state);
    };
    const onPointerEnd = (ev: PointerEvent): void => {
      if (ev.pointerId === state.pointerId) finishDrag(ev.type === 'pointercancel');
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finishDrag(true);
    };
    state.cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('keydown', onKey, true);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    window.addEventListener('keydown', onKey, true);
    drag = state;
  }

  function boxDown(e: PointerEvent, control: ThreeControlDef): void {
    e.stopPropagation();
    if (e.button !== 0) return;
    e.preventDefault();
    threePage.select(control.id);
    beginDrag(e, control, 'move');
  }

  function resizeDown(e: PointerEvent, control: ThreeControlDef): void {
    e.preventDefault();
    e.stopPropagation();
    if (e.button !== 0) return;
    threePage.select(control.id);
    beginDrag(e, control, 'resize');
  }

  onDestroy(() => finishDrag(true));
</script>

<div class="tc-root" bind:this={rootEl} data-testid="three-overlay" data-controls={view?.controls.length ?? 0}>
  {#if view}
    {#each view.controls as c (c.id)}
      {@const cap = controlCapability(c, view.defs, view.driven)}
      {@const selected = threePage.selectedControl === c.id}
      {@const label = resolveLabel(c.label, tr)}
      <div
        class="tc-box"
        class:selected
        class:driven={cap.locked.length > 0}
        data-testid={`three-control-${c.id}`}
        data-control-id={c.id}
        data-selected={selected ? 'true' : undefined}
        data-movable={cap.move ? 'true' : 'false'}
        data-resizable={cap.resize ? 'true' : 'false'}
        data-driven={cap.locked.length > 0 ? 'true' : undefined}
        role="button"
        tabindex="-1"
        aria-label={label}
        title={cap.locked.length > 0 ? tr('three.control.lockedTip') : undefined}
        style:left={`${c.rect.x * 100}%`}
        style:top={`${c.rect.y * 100}%`}
        style:width={`${c.rect.w * 100}%`}
        style:height={`${c.rect.h * 100}%`}
        onpointerdown={(e) => boxDown(e, c)}
        oncontextmenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <span class="tc-label">{label}</span>
        {#if cap.locked.length > 0}
          <span class="tc-lock" data-testid={`three-control-locked-${c.id}`} aria-hidden="true">
            <Icon name="lock" size={10} />
          </span>
        {/if}
        {#if selected && cap.resize}
          <span
            class="tc-resize"
            role="presentation"
            aria-label={tr('three.control.resize')}
            data-testid={`three-resize-${c.id}`}
            onpointerdown={(e) => resizeDown(e, c)}
          ></span>
        {/if}
      </div>
    {/each}
  {/if}
</div>

<style>
  .tc-root {
    position: absolute;
    inset: 0;
    z-index: 4;
    pointer-events: none;
    overflow: hidden;
  }
  .tc-box {
    position: absolute;
    box-sizing: border-box;
    border: 1px solid color-mix(in srgb, var(--accent) 70%, transparent);
    background: color-mix(in srgb, var(--accent) 6%, transparent);
    pointer-events: auto;
    user-select: none;
    touch-action: none;
  }
  .tc-box[data-movable='true'] {
    cursor: move;
  }
  .tc-box:hover {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .tc-box.selected {
    border-color: var(--accent);
    border-width: 2px;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .tc-box.driven {
    border-style: dashed;
    border-color: color-mix(in srgb, var(--text-dim) 70%, transparent);
    background: transparent;
  }
  .tc-box.driven[data-movable='true'] {
    cursor: default;
  }
  .tc-label {
    position: absolute;
    left: 0;
    top: 0;
    max-width: 100%;
    padding: 1px 4px;
    background: color-mix(in srgb, var(--surface-0) 72%, transparent);
    color: var(--text);
    font-size: var(--fs-xs);
    line-height: 1.35;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
  }
  .tc-lock {
    position: absolute;
    right: 2px;
    top: 2px;
    display: grid;
    place-items: center;
    color: var(--text-dim);
    pointer-events: none;
  }
  .tc-resize {
    position: absolute;
    right: -4px;
    bottom: -4px;
    width: 10px;
    height: 10px;
    border: 1px solid var(--surface-0);
    background: var(--accent);
    cursor: nwse-resize;
    pointer-events: auto;
  }
</style>
