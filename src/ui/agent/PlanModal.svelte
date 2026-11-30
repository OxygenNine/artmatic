<script lang="ts">
  /**
   * PlanModal — 当前工程的计划（`<工程>/agent/plan.md`）。
   *
   * 默认是**读**：模型写下的分镜稿要能当文档读（Markdown 渲染、可滚、行宽收窄），
   * 而不是把一份 markdown 源码摊在 textarea 里让人自己解析。点「编辑」才换成
   * 源码视图 —— 那时用户心里想的就是「改字」，不是「读稿」。
   *
   * 左栏只读：它是章节导航与进度读数，不是第二份可编辑状态（两份必然漂）。
   *
   * 宽度用 `tall`（760px）而不是 `split`（1080px）：这是一篇文档，行宽超过
   * 90 个字符之后阅读速度就掉了；再宽只会让中间那一列文字离边框更远。
   */
  import Modal from '../controls/Modal.svelte';
  import Button from '../controls/Button.svelte';
  import { appState } from '../app-state.svelte';
  import { agentState } from './agent-state.svelte';
  import { renderMarkdown } from './markdown';
  import { tr } from '../../i18n/index.svelte';
  import { planChecklist } from '../../agent/memo';

  interface Props {
    onclose: () => void;
  }
  const { onclose }: Props = $props();

  const initial = appState.agentPlan?.text ?? '';
  let text = $state(initial);
  let saved = $state(initial);
  /** 空计划直接进编辑：没有内容的阅读视图只有一个「还没有计划」。 */
  let editing = $state(initial.trim() === '');
  let busy = $state(false);
  let error = $state('');

  const dirty = $derived(text !== saved);
  const overall = $derived(planChecklist(text));

  /**
   * 章节 + 每节自己的勾选进度（`##` 切块，逐块数清单）。
   *
   * 第一块（第一个 `##` 之前）是文档标题，不进导航 —— 它已经在正文顶部，
   * 放进左栏只会多一行「# 标题」的截断残句。
   */
  const sections = $derived.by(() => {
    const out: { title: string; done: number; total: number }[] = [];
    for (const [i, chunk] of text.split(/^##\s+/m).entries()) {
      if (i === 0 || !chunk.trim()) continue;
      const nl = chunk.indexOf('\n');
      const title = (nl < 0 ? chunk : chunk.slice(0, nl)).trim();
      if (!title) continue;
      const body = nl < 0 ? '' : chunk.slice(nl + 1);
      const c = planChecklist(body);
      out.push({ title, done: c.done, total: c.total });
    }
    return out;
  });

  async function save(): Promise<boolean> {
    busy = true;
    error = '';
    const r = await appState.writeAgentMemo('plan', text);
    busy = false;
    if (!r.ok) {
      error = tr('agent.plan.tooLong', { limit: r.limit ?? 0 });
      return false;
    }
    saved = text;
    editing = false;
    return true;
  }

  function cancel(): void {
    text = saved;
    error = '';
    editing = false;
  }

  /** 保存（如果改过）后关掉弹窗，让 Agent 按计划开工。 */
  async function run(): Promise<void> {
    if (dirty && !(await save())) return;
    onclose();
    void agentState.send(tr('agent.plan.runMessage'));
  }
</script>

<Modal title={tr('agent.plan.title')} width="tall" flushBody testid="plan-modal" {onclose}>
  {#snippet footer()}
    <div class="plan-foot">
      <span class="plan-progress" data-testid="plan-progress">
        {tr('agent.plan.progress', { done: overall.done, total: overall.total })}
      </span>
      <span class="spacer"></span>
      {#if error}<span class="plan-error" data-testid="plan-error">{error}</span>{/if}
      {#if editing}
        <Button
          label={tr('agent.plan.cancel')}
          variant="ghost"
          testid="plan-cancel"
          onclick={cancel}
        />
        <Button
          label={tr('agent.plan.save')}
          variant="accent"
          testid="plan-save"
          disabled={busy || !dirty}
          onclick={() => void save()}
        />
      {:else}
        <Button
          label={tr('agent.plan.edit')}
          variant="outline"
          testid="plan-edit"
          onclick={() => (editing = true)}
        />
        <Button
          label={tr('agent.plan.run')}
          variant="accent"
          testid="plan-run"
          disabled={!text.trim()}
          onclick={() => void run()}
        />
      {/if}
    </div>
  {/snippet}

  <div class="plan-body">
    <nav class="plan-nav" aria-label={tr('agent.plan.title')} data-testid="plan-sections">
      {#each sections as s (s.title)}
        <div class="plan-sec">
          <span class="plan-sec-title">{s.title}</span>
          {#if s.total > 0}<span class="plan-sec-count">{s.done}/{s.total}</span>{/if}
        </div>
      {:else}
        <p class="plan-nav-empty">{tr('agent.plan.empty')}</p>
      {/each}
    </nav>

    <div class="plan-doc">
      {#if editing}
        <textarea
          class="plan-text"
          data-testid="plan-text"
          spellcheck="false"
          placeholder={tr('agent.plan.placeholder')}
          bind:value={text}
        ></textarea>
      {:else if text.trim()}
        <article class="doc" data-testid="plan-doc">{@html renderMarkdown(text)}</article>
      {:else}
        <p class="plan-nav-empty">{tr('agent.plan.empty')}</p>
      {/if}
    </div>
  </div>
</Modal>

<style>
  .plan-body {
    /*
     * 必须显式撑满：`Modal` 的 flush body 是 **flex 行**，而 flex 子项的 basis 是
     * auto ⇒ 宽度按内容收缩。少了这两行，右栏只有一百多像素宽、正文全挤在左边
     * （读模式被长段落撑着看不出来，编辑模式一眼就露）。
     */
    flex: 1;
    width: 100%;
    min-width: 0;
    display: grid;
    /* 定宽侧栏 + 可收缩正文：`minmax(0, 1fr)` 是必须的，否则长 URL 会把
       右栏撑破（grid 的 1fr 默认最小宽度是内容宽度）。 */
    grid-template-columns: 168px minmax(0, 1fr);
    height: 100%;
    min-height: 0;
    overflow: hidden;
  }
  .plan-nav {
    overflow-y: auto;
    padding: var(--sp-2);
    border-right: 1px solid var(--border);
    background: var(--surface-0);
  }
  .plan-sec {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    padding: 3px var(--sp-2);
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: var(--fs-xs);
  }
  .plan-sec-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .plan-sec-count {
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .plan-nav-empty {
    margin: 0;
    padding: var(--sp-2);
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .plan-doc {
    min-width: 0;
    overflow-y: auto;
    padding: var(--sp-4) var(--sp-5) var(--sp-5);
  }
  .plan-text {
    display: block;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    resize: none;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--fs-sm);
    line-height: 1.6;
  }
  .plan-text:focus {
    outline: none;
  }

  /* ---- 阅读视图：行宽收在 ~72 字，标题层级只靠字号与留白（零装饰） ---- */
  .doc {
    max-width: 620px;
    color: var(--text-primary);
    font-size: var(--fs-sm);
    line-height: 1.7;
    word-break: break-word;
  }
  .doc :global(h1),
  .doc :global(h2) {
    margin: var(--sp-4) 0 var(--sp-2);
    font-size: calc(var(--fs-md) * 1.02);
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .doc :global(h1:first-child),
  .doc :global(h2:first-child) {
    margin-top: 0;
  }
  .doc :global(h3) {
    margin: var(--sp-3) 0 var(--sp-1);
    color: var(--text-secondary);
    font-size: var(--fs-sm);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .doc :global(p) {
    margin: 0 0 8px;
  }
  .doc :global(p:last-child) {
    margin-bottom: 0;
  }
  .doc :global(ul),
  .doc :global(ol) {
    margin: 4px 0 8px;
    padding-left: 18px;
  }
  .doc :global(li) {
    margin: 3px 0;
  }
  .doc :global(li::marker) {
    color: var(--text-muted);
  }
  /* 任务清单（`- [ ]`）：marked 输出的是 disabled 的 input。 */
  .doc :global(li > input[type='checkbox']) {
    margin: 0 6px 0 -16px;
    accent-color: var(--accent);
    vertical-align: baseline;
  }
  .doc :global(code) {
    padding: 0 3px;
    border-radius: 3px;
    background: var(--surface-2);
    font-family: var(--font-mono);
    font-size: 0.94em;
  }
  .doc :global(pre) {
    margin: 6px 0 10px;
    padding: var(--sp-2) var(--sp-3);
    border-radius: var(--radius-sm);
    background: var(--surface-0);
    overflow-x: auto;
  }
  .doc :global(pre code) {
    padding: 0;
    background: none;
  }
  .doc :global(blockquote) {
    margin: 6px 0;
    padding-left: var(--sp-3);
    border-left: 2px solid var(--border);
    color: var(--text-secondary);
  }
  /* 表格：计划里最常见的结构（镜头表 / 时间轴），没样式时列会挤成一团。 */
  .doc :global(table) {
    width: 100%;
    margin: 6px 0 12px;
    border-collapse: collapse;
    font-size: var(--fs-xs);
  }
  .doc :global(th),
  .doc :global(td) {
    padding: 4px 8px 4px 0;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
  }
  .doc :global(th) {
    color: var(--text-muted);
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .doc :global(tr:last-child > td) {
    border-bottom: none;
  }
  .doc :global(strong) {
    color: var(--text-primary);
    font-weight: 600;
  }
  .doc :global(hr) {
    margin: var(--sp-3) 0;
    border: none;
    border-top: 1px solid var(--border);
  }

  .plan-foot {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
  }
  .plan-progress {
    color: var(--text-muted);
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
  }
  .plan-error {
    color: var(--danger);
    font-size: var(--fs-xs);
  }
  .spacer {
    flex: 1;
  }
</style>
