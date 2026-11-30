<script lang="ts">
  /**
   * ReasoningBlock — 模型的思考过程（`delta.reasoning_content`）。
   *
   * 只有**当前这一步**思考时展开；被下一条消息顶掉就收起 —— 一轮里可能有几十步，
   * 全部展开的话面板会被历史思考占满，而用户要读的是结论。
   * 用户手动开合过的块不再自动变（`touched`）：那是明确的意图，不是默认值。
   *
   * 正文容器有 `max-height`（推理可以很长，不该把回复挤到屏幕外），所以**必须自己
   * 跟随底部**：文字一直在末尾追加，不跟随的话用户永远只看得见最开头那几行，
   * 还得手动往下拖。跟随用「松手即停」的开关而不是每帧强行贴底 —— 用户往上翻去读
   * 前面时不能被拽回来。
   */
  import Icon from '../Icon.svelte';
  import { agentState } from './agent-state.svelte';
  import { tr } from '../../i18n/index.svelte';

  interface Props {
    text: string;
    /** 这是最后一条消息，且模型还在跑 —— 唯一该自动展开的状态。 */
    active: boolean;
  }
  const { text, active }: Props = $props();

  /** 用户手动开合过：之后不再自动跟随 `active`。 */
  let touched = $state(false);
  let open = $state(false);
  let textEl = $state<HTMLDivElement | null>(null);
  /** 贴底跟随。用户手动往上翻时置 false，滚回底部再恢复。 */
  let stick = $state(true);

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
    <Icon name="brain" size={11} />
    <span class="label">{tr('agent.reasoning')}</span>
    <span class="spacer"></span>
    <span class="caret"><Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} /></span>
  </button>
  {#if open}
    <div class="text" data-testid="agent-reasoning-text" bind:this={textEl} onscroll={onScroll}>{text}</div>
  {/if}
</div>

<style>
  .reasoning {
    flex: 0 0 auto;
    border-left: 2px solid var(--border-strong, var(--border));
    padding-left: var(--sp-2);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    padding: 2px 0;
    background: transparent;
    border: none;
    color: var(--text-muted);
    font-size: 10px;
    text-align: left;
    cursor: pointer;
  }
  .head:hover {
    color: var(--text-secondary);
  }
  .label {
    color: var(--text-secondary);
    letter-spacing: 0.04em;
  }
  .spacer {
    flex: 1;
  }
  .caret {
    display: inline-flex;
  }
  .text {
    max-height: 220px;
    overflow-y: auto;
    padding: 2px var(--sp-2) var(--sp-2) 0;
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
