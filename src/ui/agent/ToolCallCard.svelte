<script lang="ts">
  /**
   * ToolCallCard — 一条工具调用。
   *
   * 绝大多数工具是**无边框行**（icon + 显示名），hover 时背景仍透明、只加深文字；
   * 只有产出图像 / 需要看图的工具（截图、拼图）与派生子代理保留卡片外框。
   *
   * 状态直接用整行颜色编码：成功灰、运行中主题色、失败红。展开后的入参与结果
   * 合并进同一个 `div.detail`，不分两段卡片、不加内部滚动条。
   */
  import Icon from '../Icon.svelte';
  import type { AgentMessage } from './agent-state.svelte';
  import { agentState } from './agent-state.svelte';
  import { toolLabel } from './tool-labels';
  import { toolIcon, toolKeepsCard, formatMs, formatTokens } from './tool-icons';
  import { theme } from '../theme.svelte';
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
    // 整轮结束：把过程收起来（包括失败；用户想看再点开）。
    if (!agentState.busy && msg.toolStatus !== 'running') open = false;
  });

  const isCard = $derived(toolKeepsCard(msg.toolName));
  const icon = $derived(toolIcon(msg.toolName));
  const detailed = $derived(theme.showDetails);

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

  const hasArgs = $derived.by(() => {
    if (msg.args === undefined || msg.args === null) return false;
    if (typeof msg.args === 'object' && !Array.isArray(msg.args)) {
      return Object.keys(msg.args as Record<string, unknown>).length > 0;
    }
    return true;
  });
  const argsText = $derived(hasArgs ? pretty(msg.args) : tr('agent.tool.none'));
</script>

<div
  class="tool-card"
  class:card={isCard}
  class:running={msg.toolStatus === 'running'}
  class:error={msg.toolStatus === 'error'}
  class:ok={msg.toolStatus === 'ok'}
  data-testid="agent-tool-card"
  data-tool={msg.toolName}
  data-status={msg.toolStatus}
  data-card={isCard}
>
  <button type="button" class="head" onclick={() => (open = !open)} aria-expanded={open}>
    <span class="icon" aria-hidden="true"><Icon name={icon} size={13} /></span>
    <span class="name">{toolLabel(msg.toolName ?? '')}</span>
    {#if detailed && msg.toolName}
      <span class="raw">({msg.toolName})</span>
    {/if}
    {#if msg.code && (msg.toolStatus === 'error' || detailed)}
      <span class="code">{msg.code}</span>
    {/if}
    <span class="spacer"></span>
    {#if detailed && msg.ms !== undefined}
      <span class="meta" data-testid="agent-tool-ms">{formatMs(msg.ms)}</span>
    {/if}
    {#if detailed && msg.tokens !== undefined && msg.tokens > 0}
      <span class="meta-sep">|</span>
      <span class="meta" data-testid="agent-tool-tokens">{formatTokens(msg.tokens)}</span>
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
    <div class="detail" data-testid="agent-tool-detail">
      <div class="detail-label">{tr('agent.tool.args')}</div>
      <div class="detail-value">{argsText}</div>
      {#if msg.text}
        <div class="detail-label">{tr('agent.tool.result')}</div>
        <div class="detail-value" class:err={msg.toolStatus === 'error'}>{pretty(msg.text)}</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .tool-card {
    flex: 0 0 auto;
    font-size: var(--fs-sm);
    --tool-color: var(--text-muted);
    --tool-hover: var(--text-primary);
  }
  .tool-card.running {
    --tool-color: var(--accent);
    --tool-hover: color-mix(in srgb, var(--accent) 72%, var(--text-primary));
  }
  .tool-card.error {
    --tool-color: var(--danger);
    --tool-hover: color-mix(in srgb, var(--danger) 72%, var(--text-primary));
  }
  .tool-card.card {
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface-1);
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 5px;
    width: 100%;
    padding: 4px 6px;
    background: transparent;
    border: none;
    color: var(--tool-color);
    font-size: 11px;
    line-height: 1.4;
    text-align: left;
    cursor: pointer;
    transition: color var(--motion-duration-hover, 80ms) var(--motion-ease, ease-out);
  }
  .card > .head {
    padding: 6px 8px;
  }
  .head:hover:not(:disabled) {
    background: transparent;
    color: var(--tool-hover);
  }
  .icon {
    display: inline-flex;
    flex-shrink: 0;
  }
  .running .icon {
    animation: tool-pulse 1s ease-in-out infinite;
  }
  .name {
    color: inherit;
    font-size: 11px;
  }
  .raw {
    color: var(--text-muted);
    font-family: var(--font-mono);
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
  .meta {
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .meta-sep {
    color: var(--border);
    font-size: 10px;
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
  .detail {
    margin: 0 6px 6px;
    padding: 8px 10px;
    max-height: 240px;
    overflow-y: auto;
    overscroll-behavior: contain;
    border-radius: 8px;
    background: var(--surface-2);
  }
  .card > .detail {
    margin: 0 8px 8px;
  }
  .detail-label {
    margin-top: 6px;
    color: var(--text-muted);
    font-size: 10px;
  }
  .detail-label:first-child {
    margin-top: 0;
  }
  .detail-value {
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 10px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .detail-value.err {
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
    .running .icon {
      animation: none;
    }
  }
</style>
