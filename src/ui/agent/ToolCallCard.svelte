<script lang="ts">
  /**
   * ToolCallCard — 一条工具调用的折叠卡。
   *
   * 三件不显然的事：
   *  1. **标题是显示名，不是工具 id**：用户看的是「设置轨道」而不是
   *     `set_track`（文案表 `agent.toolName.*`，缺键时回落到 id）。
   *  2. 状态用**名字前的一个小圆点**编码（绿 / 红 / 主题色脉冲），不靠左边框
   *     的色条 —— 那一列颜色在密集列表里几乎看不见。
   *  3. 默认折叠；失败时**在生成过程中**自动展开一次，整轮结束后统一折叠
   *     （用户要的是「过程收起来」，不是十几张卡片铺满面板）。
   */
  import Icon from '../Icon.svelte';
  import type { AgentMessage } from './agent-state.svelte';
  import { agentState } from './agent-state.svelte';
  import { toolLabel } from './tool-labels';
  import { openExternal } from '../external-link';
  import { tr } from '../../i18n/index.svelte';

  interface Props {
    msg: AgentMessage;
  }
  const { msg }: Props = $props();

  let open = $state(false);
  let autoOpened = false;

  $effect(() => {
    // 生成过程中失败 → 自动展开一次；用户手动折叠后不再强行拉开。
    if (!autoOpened && msg.toolStatus === 'error' && agentState.busy) {
      autoOpened = true;
      open = true;
    }
  });

  $effect(() => {
    // 整轮结束：把过程收起来（包括失败卡；用户想看再点开）。
    if (!agentState.busy && msg.toolStatus !== 'running') open = false;
  });

  const statusText = $derived(
    msg.toolStatus === 'running'
      ? tr('agent.tool.running')
      : msg.toolStatus === 'error'
        ? tr('agent.tool.error')
        : tr('agent.tool.ok'),
  );

  /** 出处最多列 5 条（再多就不是「来源」而是搜索结果列表了）。 */
  const SHOWN_SOURCES = 5;
  const shownSources = $derived(msg.sources?.slice(0, SHOWN_SOURCES) ?? []);
  const hiddenSources = $derived(Math.max(0, (msg.sources?.length ?? 0) - SHOWN_SOURCES));

  /** 显示用的短标题：去掉协议与末尾斜杠，长标题在 CSS 里省略。 */
  function hostOf(url: string): string {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  }

  function pretty(v: unknown): string {
    if (v === undefined) return '';
    try {
      const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      return s.length > 4000 ? `${s.slice(0, 4000)}\n…` : s;
    } catch {
      return String(v);
    }
  }
</script>

<div
  class="tool-card"
  class:running={msg.toolStatus === 'running'}
  class:error={msg.toolStatus === 'error'}
  class:ok={msg.toolStatus === 'ok'}
  data-testid="agent-tool-card"
  data-tool={msg.toolName}
  data-status={msg.toolStatus}
>
  <button type="button" class="head" onclick={() => (open = !open)} aria-expanded={open}>
    <span class="dot" aria-hidden="true"></span>
    <span class="name">{toolLabel(msg.toolName ?? '')}</span>
    <span class="status">{statusText}</span>
    {#if msg.code}<span class="code">{msg.code}</span>{/if}
    <span class="spacer"></span>
    {#if msg.ms !== undefined}
      <span class="ms">{msg.ms} ms</span>
    {/if}
    <span class="caret"><Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} /></span>
  </button>

  {#if shownSources.length}
    <!-- 收起来的是过程；「这句话是查来的」这件事不收。 -->
    <div class="sources" data-testid="agent-tool-sources">
      <span class="src-label">{tr('agent.tool.sources')}</span>
      <div class="src-list">
        {#each shownSources as s (s.url)}
          <button type="button" class="src" class:read={s.kind === 'fetch'} title={s.url} onclick={() => openExternal(s.url)}>
            <span class="src-title">{s.title}</span>
            <span class="src-host">{hostOf(s.url)}</span>
          </button>
        {/each}
        {#if hiddenSources}
          <span class="more">{tr('agent.tool.sourcesMore', { n: hiddenSources })}</span>
        {/if}
      </div>
    </div>
  {/if}

  {#if open}
    <div class="body">
      <div class="label">{tr('agent.tool.args')}</div>
      <pre>{pretty(msg.args)}</pre>
      {#if msg.text}
        <div class="label">{tr('agent.tool.result')}</div>
        <pre class:err={msg.toolStatus === 'error'}>{pretty(msg.text)}</pre>
      {/if}
    </div>
  {/if}
</div>

<style>
  .tool-card {
    flex: 0 0 auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--fs-sm);
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    padding: 4px var(--sp-2);
    background: transparent;
    border: none;
    color: var(--text-secondary);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
  }
  .head:hover {
    background: var(--surface-hover);
  }
  /*
   * 状态点：成功绿、失败红、运行中主题色 + 呼吸。
   * 比左边框那一条色条更靠近文字，一眼能扫出一轮里哪一步坏了。
   */
  .dot {
    width: 6px;
    height: 6px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--text-muted);
  }
  .tool-card.ok .dot {
    background: var(--success);
  }
  .tool-card.error .dot {
    background: var(--danger);
  }
  .tool-card.running .dot {
    background: var(--accent);
    animation: tool-pulse 1s ease-in-out infinite;
  }
  .name {
    color: var(--text-primary);
    font-size: 11px;
  }
  .status {
    color: var(--text-muted);
    font-size: 10px;
  }
  .code {
    padding: 0 4px;
    border-radius: 3px;
    background: var(--surface-2);
    color: var(--text-secondary);
    font-family: var(--font-mono);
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
  /*
   * 来源行：紧凑的一列 chip（标题 + 域名）。正文已经在折叠区里了，这里只回答
   * 「查的是哪几篇」，所以不给摘要、不占多行。
   */
  .sources {
    display: flex;
    gap: var(--sp-2);
    align-items: baseline;
    padding: 0 var(--sp-2) var(--sp-2);
  }
  .src-label {
    flex-shrink: 0;
    color: var(--text-muted);
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .src-list {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }
  .src {
    display: inline-flex;
    gap: 4px;
    align-items: baseline;
    max-width: 100%;
    padding: 1px 6px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--surface-0);
    color: var(--text-secondary);
    font-size: 10px;
    cursor: pointer;
  }
  .src:hover {
    border-color: var(--accent);
    color: var(--text-primary);
  }
  /* 真正被读过的那一页比「搜索结果里出现过」更强，左边给一点主题色。 */
  .src.read {
    border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  }
  .src-title {
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .src-host {
    color: var(--text-muted);
    font-size: 9px;
    white-space: nowrap;
  }
  .more {
    color: var(--text-muted);
    font-size: 10px;
    align-self: center;
  }
  .body {
    padding: 0 var(--sp-2) var(--sp-2);
  }
  .label {
    margin: 4px 0 2px;
    color: var(--text-muted);
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  pre {
    margin: 0;
    padding: var(--sp-2);
    max-height: 180px;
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
  pre.err {
    color: var(--danger);
  }
  @keyframes tool-pulse {
    0%,
    100% {
      opacity: 0.35;
    }
    50% {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .tool-card.running .dot {
      animation: none;
    }
  }
</style>
