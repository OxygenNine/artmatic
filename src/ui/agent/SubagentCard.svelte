<script lang="ts">
  /**
   * SubagentCard — 一张子代理卡（折叠）。
   *
   * 与 `ToolCallCard` 同一套视觉语言，但多一层：**子代理自己的工具调用留在卡里**。
   * 父对话只看得到结论，过程需要展开才看得见 —— 这正是子代理省上下文的方式，
   * 所以「过程在哪」必须在界面上是明确的，而不是消失。
   *
   * 里层工具的 `callId` 只在**那个会话内**唯一，父子的 `call_0` 必然撞号，
   * 所以这里按数组顺序渲染，不参与全局索引。
   */
  import Icon from '../Icon.svelte';
  import SubagentTimeline from './SubagentTimeline.svelte';
  import type { AgentMessage } from './agent-state.svelte';
  import { agentState } from './agent-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { clock } from '../format-time';
  import { subagentPresetLabel, subagentStatusLabel } from './subagent-meta';

  interface Props {
    msg: AgentMessage;
  }
  const { msg }: Props = $props();

  let open = $state(false);

  $effect(() => {
    // 整轮结束就收起来（与工具卡同一条纪律：用户要的是结论，不是铺满面板的过程）。
    if (!agentState.busy && msg.subagent?.status !== 'running') open = false;
  });

  const sub = $derived(msg.subagent);
  const status = $derived(sub?.status ?? 'running');
  const presetLabel = $derived(subagentPresetLabel(sub?.preset));
  const statusText = $derived(subagentStatusLabel(status));

  /*
   * 运行中每秒走一格：`ms` 只有结束时才有，而「已经跑了 19 分钟」正是用户
   * 此刻唯一需要判断的东西（30 分钟的墙钟摆在那里）。
   */
  let now = $state(Date.now());
  $effect(() => {
    if (status !== 'running') return;
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });
  const elapsed = $derived(sub?.ms ?? Math.max(0, now - (sub?.startedAt ?? now)));
</script>

<div
  class="sub-card"
  class:running={status === 'running'}
  class:error={status === 'error'}
  class:cancelled={status === 'cancelled' || status === 'timeout'}
  data-testid="agent-subagent-card"
  data-agent={sub?.agentId}
  data-status={status}
>
  <button type="button" class="head" onclick={() => (open = !open)} aria-expanded={open}>
    <span class="icon" aria-hidden="true"><Icon name="bot" size={13} /></span>
    <span class="name">{tr('agent.subagent.spawned')}</span>
    <span class="preset">{presetLabel}</span>
    <span class="status">{statusText}</span>
    <span class="spacer"></span>
    {#if sub?.writes}
      <span class="badge">{tr('agent.subagent.writes', { n: sub.writes })}</span>
    {/if}
    {#if sub}
      <span class="ms">{tr('agent.subagent.elapsed', { t: clock(elapsed) })}</span>
    {/if}
    <span class="caret"><Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} /></span>
  </button>

  {#if sub}
    <p class="task">{sub.task}</p>

    {#if !open && sub.summary}
      <p class="summary">{sub.summary}</p>
    {/if}

    {#if open}
      <div class="body">
        {#if sub.tools.length}
          <SubagentTimeline items={sub.tools} />
        {/if}
        {#if sub.text && sub.status === 'running'}
          <pre class="answer">{sub.text}</pre>
        {/if}
        {#if sub.summary}
          <div class="label">{tr('agent.subagent.result')}</div>
          <pre class="answer">{sub.summary}</pre>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .sub-card {
    flex: 0 0 auto;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface-1);
    font-size: var(--fs-sm);
    overflow: hidden;
    --sub-color: var(--text-muted);
  }
  .sub-card.running {
    --sub-color: var(--accent);
  }
  .sub-card.error {
    --sub-color: var(--danger);
  }
  .sub-card.cancelled {
    --sub-color: var(--warning, var(--text-muted));
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    padding: 6px var(--sp-2);
    background: transparent;
    border: none;
    color: var(--sub-color);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }
  .head:hover {
    background: transparent;
    color: color-mix(in srgb, var(--sub-color) 72%, var(--text-primary));
  }
  .icon {
    display: inline-flex;
    flex-shrink: 0;
  }
  .running .icon {
    animation: sub-pulse 1s ease-in-out infinite;
  }
  .name {
    color: inherit;
    font-size: 11px;
  }
  .preset {
    color: var(--text-muted);
    font-size: 10px;
  }
  .status {
    color: var(--text-muted);
    font-size: 10px;
  }
  .badge {
    padding: 0 4px;
    border-radius: 3px;
    background: var(--surface-2);
    color: var(--text-secondary);
    font-size: 10px;
  }
  .spacer {
    flex: 1;
  }
  .ms {
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .caret {
    display: inline-flex;
    color: var(--text-muted);
  }
  .task {
    margin: 0;
    padding: 0 var(--sp-2) 4px;
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.45;
    white-space: pre-wrap;
  }
  .summary {
    margin: 0;
    padding: 0 var(--sp-2) var(--sp-2);
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 0 var(--sp-2) var(--sp-2);
  }
  .label {
    margin: 4px 0 2px;
    color: var(--text-muted);
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  pre.answer {
    margin: 0;
    padding: var(--sp-2);
    max-height: 220px;
    overflow: auto;
    background: var(--surface-0);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 10px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
  @media (prefers-reduced-motion: reduce) {
    .running .icon {
      animation: none;
    }
  }
  @keyframes sub-pulse {
    0%,
    100% {
      opacity: 0.35;
    }
    50% {
      opacity: 1;
    }
  }
</style>
