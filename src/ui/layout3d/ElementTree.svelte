<script lang="ts">
  /**
   * ElementTree — 场景元素一览（左列）。
   *
   * 两个特殊行（场景 / 摄像机）永远在顶部、**不可删除**：它们不是节点，
   * 选中它们是 `layoutUi.special`，与元素选中互斥。
   *
   * 折叠状态住在 `layoutUi.expanded`，选中元素时自动展开父链（在 `setSelection`
   * 里做）—— 折叠着的树里选中一个深层元素等于没选。
   *
   * 递归在 `TreeBranch` 里：**snippet 的参数不是响应式的**（写成
   * `{#render branch(nodes, 0)}` 时节点从 0 变 4、行数仍是 0，且不报错），
   * 递归组件才是。
   */
  import { tr } from '../../i18n/index.svelte';
  import Icon from '../Icon.svelte';
  import { layoutUi } from './layout-state.svelte';
  import { appState } from '../app-state.svelte';
  import TreeBranch from './TreeBranch.svelte';
  import { cloneNodesForView } from '../../layout3d/document';

  interface Props {
    onMenu: (x: number, y: number, targetId: string | null) => void;
  }
  const { onMenu }: Props = $props();

  /*
   * 为什么拷一份：`store` 是原地改的，`doc.nodes` 的引用不随提交变化，
   * 而 `$derived` 靠 `===` 判等 —— 不拷的话「加了一个元素，树里还是空的」。
   */
  const nodes = $derived.by(() => {
    void appState.version;
    return cloneNodesForView(layoutUi.doc?.nodes ?? []);
  });
  const selection = $derived.by(() => {
    void appState.version;
    return layoutUi.selection;
  });

  function clickSpecial(which: 'scene' | 'camera'): void {
    layoutUi.special = which;
    layoutUi.setSelection([], 'replace');
  }
</script>

<div
  class="tree"
  role="tree"
  aria-label={tr('l3d.panel.elements')}
  data-testid="l3d-tree"
  data-count={nodes.length}
>
  <button
    class="row special"
    class:on={layoutUi.special === 'scene'}
    style:padding-left="8px"
    role="treeitem"
    aria-selected={layoutUi.special === 'scene'}
    data-testid="l3d-row-scene"
    onclick={() => clickSpecial('scene')}
  >
    <span class="spacer"></span>
    <Icon name="sun" size={13} />
    <span class="name">{tr('l3d.node.scene')}</span>
  </button>
  <button
    class="row special"
    class:on={layoutUi.special === 'camera'}
    style:padding-left="8px"
    role="treeitem"
    aria-selected={layoutUi.special === 'camera'}
    data-testid="l3d-row-camera"
    onclick={() => clickSpecial('camera')}
  >
    <span class="spacer"></span>
    <Icon name="camera" size={13} />
    <span class="name">{tr('l3d.node.camera')}</span>
  </button>

  {#if nodes.length === 0 && selection.length === 0}
    <p class="empty">{tr('l3d.panel.empty')}</p>
  {/if}

  <TreeBranch {nodes} depth={0} {onMenu} />
</div>

<style>
  .tree {
    padding: 4px 0 12px;
    overflow-y: auto;
    min-height: 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 24px;
    padding-right: 6px;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--fs-sm);
    text-align: left;
    cursor: default;
  }
  .row:hover {
    background: var(--surface-hover);
  }
  .row.on {
    background: var(--accent-weak);
    color: var(--text-primary);
  }
  .name {
    flex: 1 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .spacer {
    width: 12px;
    flex: none;
  }
  .empty {
    margin: 12px 12px 0;
    color: var(--text-muted);
    font-size: var(--fs-xs);
    line-height: 1.5;
  }
</style>
