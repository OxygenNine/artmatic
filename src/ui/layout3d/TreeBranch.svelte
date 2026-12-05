<script lang="ts">
  /**
   * TreeBranch — 元素树的一层（自递归）。
   *
   * 为什么是组件而不是 `{#snippet}`：**snippet 的参数不是响应式的**。写成
   * `{#render branch(nodes, 0)}` 时，节点数组从 `[]` 变成 4 项，树仍然是空的
   * （实测：`data-count` 是 4、渲染出来的行是 0，没有任何报错）。组件的 props
   * 才是响应式的，而递归组件在 Svelte 5 里就是「自己渲染自己」。
   */
  import Icon from '../Icon.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { layoutUi } from './layout-state.svelte';
  import type { IconName } from '../icons';
  import { nodeChildren, type LayoutNode } from '../../layout3d/document';
  // 自引用要显式 import（Svelte 5 去掉了 `<svelte:self>`，但也没给隐式自引用）
  import TreeBranch from './TreeBranch.svelte';

  interface Props {
    nodes: LayoutNode[];
    depth: number;
    onMenu: (x: number, y: number, targetId: string | null) => void;
  }
  const { nodes, depth, onMenu }: Props = $props();

  function iconOf(n: LayoutNode): IconName {
    if (n.kind === 'group') return 'layers';
    if (n.kind === 'bool') return 'combine';
    if (n.kind === 'mesh') return 'grid-3x3';
    // 不新增 Lucide 图标（bundle 预算是按个数的）：已注册的三个拿来区分三种灯。
    if (n.kind === 'light') return n.light.type === 'spot' ? 'highlighter' : n.light.type === 'point' ? 'sparkles' : 'sun';
    if (n.kind === 'gen') {
      if (n.gen.type === 'array') return 'layout-grid';
      if (n.gen.type === 'twist') return 'wand-sparkles';
      if (n.gen.type === 'bevel') return 'frame';
      return 'grid-3x3';
    }
    return 'box';
  }

  /**
   * 三种点击（与文件管理器 / 大纲视图一致）：
   *  - 单击：只选它
   *  - Ctrl / Cmd + 单击：加选或取选
   *  - Shift + 单击：从**上一次单击**选到这一行（按当前可见顺序）
   */
  function clickNode(ev: MouseEvent, id: string): void {
    if (ev.shiftKey) layoutUi.selectRange(id, ev.ctrlKey || ev.metaKey);
    else if (ev.ctrlKey || ev.metaKey) layoutUi.setSelection([id], 'toggle');
    else layoutUi.setSelection([id], 'replace');
    layoutUi.special = null;
  }
</script>

{#each nodes as node (node.id)}
  {@const open = layoutUi.expanded.includes(node.id)}
  {@const kids = nodeChildren(node)}
  <!-- 形状只有挂了生成器才是「容器」；组 / 布尔永远是 -->
  {@const isContainer = node.kind === 'group' || node.kind === 'bool' || !!kids?.length}
  <div
    class="row"
    class:on={layoutUi.isSelected(node.id)}
    class:hidden={!!node.hidden}
    style:padding-left={`${8 + depth * 14}px`}
    role="treeitem"
    aria-selected={layoutUi.isSelected(node.id)}
    aria-expanded={isContainer ? open : undefined}
    tabindex="-1"
    data-testid="l3d-row"
    data-node={node.id}
    onclick={(e) => clickNode(e, node.id)}
    onkeydown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') clickNode(e as unknown as MouseEvent, node.id);
    }}
    oncontextmenu={(e) => {
      e.preventDefault();
      if (!layoutUi.isSelected(node.id)) {
        layoutUi.setSelection([node.id], 'replace');
        layoutUi.special = null;
      }
      onMenu(e.clientX, e.clientY, node.id);
    }}
  >
    {#if isContainer}
      <button
        class="twist"
        aria-label={open ? 'collapse' : 'expand'}
        onclick={(e) => {
          e.stopPropagation();
          layoutUi.toggleExpanded(node.id);
        }}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
      </button>
    {:else}
      <span class="spacer"></span>
    {/if}
    <Icon name={iconOf(node)} size={13} />
    <span class="name">{node.name}</span>
    <button
      class="eye"
      aria-label={node.hidden ? tr('l3d.menu.show') : tr('l3d.menu.hide')}
      onclick={(e) => {
        e.stopPropagation();
        layoutUi.toggleHidden([node.id]);
      }}
    >
      <Icon name={node.hidden ? 'eye-off' : 'eye'} size={12} />
    </button>
  </div>
  {#if isContainer && open && kids?.length}
    <TreeBranch nodes={kids} depth={depth + 1} {onMenu} />
  {/if}
{/each}

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 24px;
    padding-right: 6px;
    color: var(--text-secondary);
    font-size: var(--fs-sm);
    cursor: default;
    user-select: none;
  }
  .row:hover {
    background: var(--surface-hover);
  }
  .row.on {
    background: var(--accent-weak);
    color: var(--text-primary);
  }
  .row.hidden .name {
    opacity: 0.45;
    text-decoration: line-through;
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
  .twist,
  .eye {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    flex: none;
  }
  .eye {
    opacity: 0;
  }
  .row:hover .eye,
  .row.hidden .eye {
    opacity: 1;
  }
</style>
