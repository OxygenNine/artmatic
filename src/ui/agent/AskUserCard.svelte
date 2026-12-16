<script lang="ts">
  /**
   * AskUserCard — 模型通过 `ask_user` 暂停任务时的问答卡。
   *
   * 一次可以问多问（最多 5 个，由 `agent/ask-user.ts` 归一）：上方是当前问的
   * 进度与上一问 / 跳过，选项一行一个、推荐项带「（推荐）」；自由输入按
   * Enter 或「下一问」进入下一问；**全部作答后**才出现发送键。
   *
   * 去掉主题色左边框：等待状态只靠标题行的主题色图标与文字表达，卡片本身是
   * 中性边框 + surface-1。
   */
  import Icon from '../Icon.svelte';
  import type { AgentMessage } from './agent-state.svelte';
  import { agentState } from './agent-state.svelte';
  import { tr } from '../../i18n/index.svelte';

  interface Props {
    msg: AgentMessage;
  }
  const { msg }: Props = $props();

  const questions = $derived(
    msg.questions?.length
      ? msg.questions
      : [{ question: msg.text, options: [], allowFreeText: true }],
  );
  const done = $derived(msg.answers !== undefined);

  let idx = $state(0);
  let answers = $state<(string | null)[]>([]);
  let text = $state('');

  const current = $derived(questions[Math.min(idx, questions.length - 1)]!);
  const currentAnswer = $derived(answers[idx] ?? null);
  const isLast = $derived(idx >= questions.length - 1);
  const allAnswered = $derived(
    questions.length > 0 &&
      questions.every((_, i) => {
        const a = answers[i];
        return typeof a === 'string' && a.trim().length > 0;
      }),
  );

  const skippedText = $derived(tr('agent.ask.skipped'));

  function syncText(): void {
    const ans = answers[idx];
    if (!ans) {
      text = '';
      return;
    }
    // 预设选项 / 跳过文本不回填到输入框；只有自定义回答才回填。
    const opt = questions[idx]?.options ?? [];
    text = opt.includes(ans) || ans === tr('agent.ask.skipped') ? '' : ans;
  }

  function record(value: string, advance: boolean): void {
    const v = value.trim();
    if (!v) return;
    const next = answers.slice();
    next[idx] = v;
    answers = next;
    if (advance && idx < questions.length - 1) {
      idx += 1;
      syncText();
    } else {
      text = '';
    }
  }

  function pick(opt: string): void {
    record(opt, true);
  }

  function skip(): void {
    record(skippedText, true);
  }

  function prev(): void {
    if (idx <= 0) return;
    idx -= 1;
    syncText();
  }

  function submitCustom(): void {
    const v = text.trim();
    if (!v) return;
    record(v, true);
  }

  function sendAll(): void {
    if (!allAnswered) return;
    agentState.resolveAsk(
      questions.map((q, i) => ({ question: q.question, answer: (answers[i] ?? '').trim() })),
    );
  }
</script>

{#if done}
  <div class="ask done" data-testid="agent-ask">
    <div class="ask-head">
      <span class="ask-title">
        <Icon name="message-circle-question-mark" size={13} />
        <span>{msg.answers === null ? tr('agent.ask.cancelled') : tr('agent.ask.answered')}</span>
      </span>
    </div>
    {#if msg.answers !== null}
      <div class="result" data-testid="agent-ask-answer">
        {#each msg.answers as a, i (i)}
          <div class="result-row">
            {#if questions.length > 1}
              <span class="result-q">{a.question}</span>
            {/if}
            <span class="result-a">{a.answer}</span>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{:else}
  <div class="ask" data-testid="agent-ask">
    <div class="ask-head">
      <span class="ask-title">
        <Icon name="message-circle-question-mark" size={13} />
        <span>{tr('agent.ask.waiting')}</span>
      </span>
      <span class="ask-actions">
        {#if idx > 0}
          <button type="button" class="ask-nav" data-testid="agent-ask-prev" onclick={prev}>
            <Icon name="chevron-left" size={12} />
            <span>{tr('agent.ask.prev')}</span>
          </button>
        {/if}
        <button type="button" class="ask-nav" data-testid="agent-ask-skip" onclick={skip}>
          <span>{tr('agent.ask.skip')}</span>
          <Icon name="chevron-right" size={12} />
        </button>
      </span>
    </div>

    {#if questions.length > 1}
      <div class="ask-progress" data-testid="agent-ask-progress">
        {tr('agent.ask.progress', { i: idx + 1, n: questions.length })}
      </div>
    {/if}

    <div class="question" data-testid="agent-ask-question">{current.question}</div>

    {#if current.options.length}
      <div class="options">
        {#each current.options as opt (opt)}
          {@const rec = current.recommended === opt}
          <button
            type="button"
            class="option"
            class:recommended={rec}
            class:selected={currentAnswer === opt}
            data-testid="agent-ask-option"
            data-recommended={rec ? 'true' : 'false'}
            onclick={() => pick(opt)}
          >
            <span class="option-label">{opt}</span>
            {#if rec}<span class="option-rec">{tr('agent.ask.recommended')}</span>{/if}
          </button>
        {/each}
      </div>
    {/if}

    {#if current.allowFreeText !== false}
      <div class="input-row">
        <input
          type="text"
          data-exempt
          spellcheck="false"
          data-testid="agent-ask-input"
          placeholder={tr('agent.ask.placeholder')}
          bind:value={text}
          onkeydown={(e) => {
            if (e.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              submitCustom();
            }
          }}
        />
        {#if text.trim()}
          <button
            type="button"
            class="ask-next"
            data-testid="agent-ask-next"
            onclick={submitCustom}
          >
            <Icon name="chevron-right" size={13} />
            <span>{tr(isLast ? 'agent.ask.confirm' : 'agent.ask.next')}</span>
          </button>
        {/if}
        {#if allAnswered}
          <button type="button" class="ask-send" data-testid="agent-ask-send" onclick={sendAll}>
            <Icon name="send" size={12} />
            <span>{tr('agent.ask.send')}</span>
          </button>
        {/if}
      </div>
    {:else if allAnswered}
      <div class="input-row ask-foot">
        <button type="button" class="ask-send" data-testid="agent-ask-send" onclick={sendAll}>
          <Icon name="send" size={12} />
          <span>{tr('agent.ask.send')}</span>
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  .ask {
    flex: 0 0 auto;
    padding: var(--sp-3);
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface-1);
    font-size: var(--fs-sm);
  }
  .ask-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .ask-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--accent);
    font-size: 11px;
    font-weight: 500;
  }
  .ask.done .ask-title {
    color: var(--text-muted);
  }
  .ask-actions {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    flex-shrink: 0;
  }
  .ask-nav {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px 4px;
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    font-size: 11px;
    cursor: pointer;
  }
  .ask-nav:hover:not(:disabled) {
    background: transparent;
    color: var(--text-primary);
  }
  .ask-progress {
    margin-top: 2px;
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .question {
    margin-top: 6px;
    color: var(--text-primary);
    font-size: var(--fs-sm);
    line-height: 1.55;
    white-space: pre-wrap;
  }
  .options {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: var(--sp-2);
  }
  .option {
    display: flex;
    align-items: baseline;
    gap: 4px;
    width: 100%;
    padding: 7px 9px;
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.45;
    text-align: left;
    cursor: pointer;
  }
  .option:hover {
    background: var(--surface-2);
    color: var(--text-primary);
  }
  .option.recommended,
  .option.selected {
    background: var(--surface-2);
    color: var(--text-primary);
    font-weight: 600;
  }
  .option.selected {
    box-shadow: inset 0 0 0 1px var(--border-strong, var(--border));
  }
  .option-rec {
    color: var(--text-muted);
    font-size: 11px;
    font-weight: 400;
  }
  .input-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: var(--sp-2);
  }
  input {
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 10px;
    background: var(--surface-0);
    border: 1px solid var(--border);
    border-radius: 8px;
    color: var(--text-primary);
    font-family: inherit;
    font-size: 11px;
  }
  input:focus {
    outline: none;
    border-color: var(--accent);
  }
  input::placeholder {
    color: var(--text-muted);
  }
  .ask-next,
  .ask-send {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
    height: 30px;
    padding: 0 8px;
    background: transparent;
    border: none;
    border-radius: 8px;
    color: var(--accent);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
  }
  .ask-next:hover:not(:disabled),
  .ask-send:hover:not(:disabled) {
    background: var(--accent-weak);
  }
  .ask-foot {
    justify-content: flex-end;
  }
  .result {
    margin-top: var(--sp-2);
    padding: 7px 9px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.5;
  }
  .result-row {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .result-row + .result-row {
    margin-top: 6px;
  }
  .result-q {
    color: var(--text-muted);
    font-size: 10px;
  }
  .result-a {
    color: var(--text-primary);
    white-space: pre-wrap;
  }
</style>
