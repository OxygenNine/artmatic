<script lang="ts">
  /**
   * ReasoningBlock — 模型的思考过程（`delta.reasoning_content`）。
   *
   * 只有**当前这一步**思考时展开；被下一条消息顶掉就收起 —— 一轮里可能有几十步，
   * 全部展开的话面板会被历史思考占满，而用户要读的是结论。
   * 用户手动开合过的块不再自动变（`touched`）：那是明确的意图，不是默认值。
   *
   * 标题行显示耗时（`思考 (2s)`）；设置→外观开启「详细信息显示」后再追加
   * 每秒 token 数与输出 token 数。
   */
  import Icon from '../Icon.svelte';
  import { agentState } from './agent-state.svelte';
  import { theme } from '../theme.svelte';
  import { formatTokens } from './tool-icons';
  import { tr } from '../../i18n/index.svelte';

  interface Props {
    text: string;
    /** 这是最后一条消息，且模型还在跑 —— 唯一该自动展开的状态。 */
    active: boolean;
    startedAt?: number;
    ms?: number;
    tokens?: number;
    tps?: number;
  }
  const { text, active, startedAt, ms, tokens, tps }: Props = $props();

  /** 用户手动开合过：之后不再自动跟随 `active`。 */
  let touched = $state(false);
  let open = $state(false);
  let textEl = $state<HTMLDivElement | null>(null);
  /** 贴底跟随。用户手动往上翻时置 false，滚回底部再恢复。 */
  let stick = $state(true);

  /* 运行中每秒更新一次耗时（完成后用 `ms`）。 */
  let now = $state(Date.now());
  $effect(() => {
    if (!active) return;
    now = Date.now();
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  const elapsedMs = $derived.by(() => {
    if (ms !== undefined) return ms;
    if (!active) return 0;
    return Math.max(0, now - (startedAt ?? now));
  });
  const seconds = $derived(elapsedMs > 0 ? Math.max(1, Math.round(elapsedMs / 1000)) : 0);
  const detailed = $derived(theme.showDetails);

  /*
   * `pre` 而不是普通 effect：挂载那一刻也要在**首帧之前**决定展开状态，
   * 否则当前正在思考的那一块会先渲染成折叠的，再跳开。
   */
  $effect.pre(() => {
    if (touched) return;
    open = active;
  });

  $effect(() => {
    // 依赖正文长度与展开状态：折叠时元素不在 DOM 里，展开后要立刻补一次。
    void text.length;
    if (!open || !active) return;
    const el = textEl;
    if (el && stick) el.scrollTop = el.scrollHeight;
  });

  function toggle(): void {
    touched = true;
    open = !open;
  }

  function onScroll(): void {
    const el = textEl;
    if (!el) return;
    stick = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
  }
</script>

<div class="reasoning" data-testid="agent-reasoning">
  <button type="button" class="head" onclick={toggle} aria-expanded={open}>
    <Icon name="brain" size={13} />
    <span class="label">{tr('agent.reasoning')}</span>
    {#if seconds > 0}<span class="time" data-testid="agent-reasoning-time">({seconds}s)</span>{/if}
    <span class="spacer"></span>
    {#if detailed && tokens !== undefined && tokens > 0}
      <span class="detail-meta" data-testid="agent-reasoning-stats">
        {#if tps !== undefined}{Math.round(tps)}tok/s | {/if}{formatTokens(tokens)}
      </span>
    {/if}
    <span class="caret"><Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} /></span>
  </button>
  {#if open}
    <div class="text" data-testid="agent-reasoning-text" bind:this={textEl} onscroll={onScroll}>{text}</div>
  {/if}
</div>

<style>
  .reasoning {
    flex: 0 0 auto;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 5px;
    width: 100%;
    padding: 4px 6px;
    background: transparent;
    border: none;
    color: var(--text-muted);
    font-size: 11px;
    line-height: 1.4;
    text-align: left;
    cursor: pointer;
    transition: color var(--motion-duration-hover, 80ms) var(--motion-ease, ease-out);
  }
  .head:hover:not(:disabled) {
    background: transparent;
    color: var(--text-primary);
  }
  .label {
    color: inherit;
  }
  .time {
    color: inherit;
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .spacer {
    flex: 1;
  }
  .detail-meta {
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .caret {
    display: inline-flex;
  }
  .text {
    max-height: 220px;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 2px 6px var(--sp-2) 6px;
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
