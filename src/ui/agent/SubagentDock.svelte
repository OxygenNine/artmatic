<script lang="ts">
  /**
   * SubagentDock — 输入框上方的子代理入口与列表浮窗。
   *
   * 悬浮胶囊（`bot` + 「子代理 N」）→ 小浮窗列表（`bot-check` 图标 + 档位胶囊 +
   * 任务摘要 + chevron）。点某一行就把**整个抽屉**切到该子代理的界面
   * （`AgentDrawer` 里的 `SubagentView`，主聊天流保持挂载只是隐藏），不是把
   * 详情塞进这个浮窗里。
   *
   * 浮窗是绝对定位挂进抽屉而不是条件渲染整条 stream —— 主聊天区始终保留。
   */
  import Icon from '../Icon.svelte';
  import type { AgentMessage } from './agent-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { subagentPresetLabel, taskSnippet } from './subagent-meta';

  interface Props {
    subs: AgentMessage[];
    /** 距抽屉底部的像素（= 输入框实测高度 + 间距）。 */
    bottom: number;
    /** 选中一个子代理：由 AgentDrawer 把整个抽屉切到子代理界面。 */
    onOpen: (agentId: string) => void;
  }
  const { subs, bottom, onOpen }: Props = $props();

  let open = $state(false);
  let root = $state<HTMLDivElement | null>(null);

  const running = $derived(subs.some((m) => m.subagent?.status === 'running'));

  $effect(() => {
    if (subs.length === 0) open = false;
  });

  $effect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent): void => {
      if (root && !root.contains(e.target as Node)) open = false;
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') open = false;
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  });

  function openSub(agentId: string): void {
    open = false;
    onOpen(agentId);
  }
</script>

<div
  class="sub-dock"
  bind:this={root}
  style:bottom={`${bottom}px`}
  data-testid="agent-subagent-dock"
>
  {#if open}
    <div
      class="sub-pop"
      role="dialog"
      aria-label={tr('agent.subagent.fab', { n: subs.length })}
      data-testid="agent-subagent-panel"
    >
      <div class="list" data-testid="agent-subagent-list">
        {#each subs as msg (msg.id)}
          {@const sub = msg.subagent}
          {#if sub}
            <button
              type="button"
              class="row"
              data-testid="agent-subagent-row"
              data-agent={sub.agentId}
              title={sub.task}
              onclick={() => openSub(sub.agentId)}
            >
              <span class="row-icon"><Icon name="bot-check" size={14} /></span>
              <span class="badge">{subagentPresetLabel(sub.preset)}</span>
              <span class="row-task">{taskSnippet(sub.task)}</span>
              {#if sub.status === 'running'}<span class="run-dot" aria-hidden="true"></span>{/if}
              <span class="row-chev"><Icon name="chevron-right" size={12} /></span>
            </button>
          {/if}
        {/each}
      </div>
    </div>
  {/if}

  <button
    type="button"
    class="fab"
    class:active={open}
    aria-expanded={open}
    aria-haspopup="dialog"
    data-testid="agent-subagent-fab"
    onclick={() => (open = !open)}
  >
    <Icon name="bot" size={14} />
    <span>{tr('agent.subagent.fab', { n: subs.length })}</span>
    {#if running}<span class="run-dot" aria-hidden="true"></span>{/if}
  </button>
</div>

<style>
  .sub-dock {
    position: absolute;
    left: var(--sp-3);
    right: var(--sp-3);
    z-index: 4;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    pointer-events: none;
  }
  .sub-dock > * {
    pointer-events: auto;
  }

  .fab {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 11px;
    border: 1px solid var(--accent-border, var(--accent));
    border-radius: 999px;
    background: var(--surface-1);
    color: var(--accent);
    font-size: 11px;
    line-height: 1;
    cursor: pointer;
    transition:
      background-color var(--motion-duration-hover, 80ms) var(--motion-ease, ease-out),
      color var(--motion-duration-hover, 80ms) var(--motion-ease, ease-out);
  }
  .fab:hover,
  .fab.active {
    background: var(--accent-weak);
  }
  .fab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .sub-pop {
    width: min(360px, 100%);
    max-height: min(56vh, 380px);
    display: flex;
    flex-direction: column;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    overflow: hidden;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px;
    overflow-y: auto;
    min-height: 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    color: var(--text-primary);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }
  .row:hover {
    background: var(--surface-hover);
  }
  .row-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--accent);
  }
  .badge {
    flex-shrink: 0;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--accent-weak);
    color: var(--accent);
    font-size: 10px;
    line-height: 16px;
  }
  .row-task {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-primary);
    line-height: 1.4;
  }
  .row-chev {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--text-muted);
  }
  .run-dot {
    width: 6px;
    height: 6px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--accent);
    animation: sub-dock-pulse 1s ease-in-out infinite;
  }
  @keyframes sub-dock-pulse {
    0%,
    100% {
      opacity: 0.35;
    }
    50% {
      opacity: 1;
    }
  }
</style>
