<script lang="ts">
  /**
   * ReviewCard — 独立上下文的验收结论（`agent/review.ts`）。
   *
   * 它不是「模型说的话」：来的是一个只读的后置检查，结论可能错，所以动作是
   * [继续修] / [忽略]，而不是自动续跑 —— 不给次级代理指挥主代理的权力。
   *
   * 只在轮末出现一次；用户下一次真的打字时由 `send()` 清掉。
   */
  import Button from '../controls/Button.svelte';
  import Icon from '../Icon.svelte';
  import { agentState } from './agent-state.svelte';
  import { tr } from '../../i18n/index.svelte';

  const review = $derived(agentState.review);
  const title = $derived(
    review?.status === 'running'
      ? tr('agent.review.running')
      : review?.pass
        ? tr('agent.review.pass')
        : tr('agent.review.fail'),
  );
</script>

{#if review}
  <div
    class="review"
    data-testid="agent-review"
    data-status={review.status}
    data-pass={review.pass}
  >
    <div class="head">
      <Icon name="microscope" size={11} />
      <span class="label">{title}</span>
      <span class="spacer"></span>
      {#if review.tokens}<span class="meta">{review.tokens} tok</span>{/if}
    </div>

    {#if review.status === 'done'}
      {#if review.summary}<p class="summary">{review.summary}</p>{/if}
      {#if review.defects.length}
        <ul class="defects">
          {#each review.defects as d, i (i)}<li>{d}</li>{/each}
        </ul>
      {/if}
      <div class="actions">
        {#if !review.pass}
          <Button
            label={tr('agent.review.continue')}
            variant="accent"
            size="sm"
            testid="agent-review-continue"
            onclick={() => void agentState.continueFromReview()}
          />
        {/if}
        <Button
          label={tr('agent.review.dismiss')}
          variant="ghost"
          size="sm"
          testid="agent-review-dismiss"
          onclick={() => agentState.dismissReview()}
        />
      </div>
    {/if}
  </div>
{/if}

<style>
  .review {
    flex: 0 0 auto;
    border: 1px solid var(--border);
    border-left: 2px solid var(--accent);
    border-radius: var(--radius-sm);
    background: var(--surface-1);
    font-size: var(--fs-sm);
  }
  .review[data-pass='true'] {
    border-left-color: var(--success);
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: 4px var(--sp-2);
    color: var(--text-secondary);
    font-size: 11px;
  }
  .spacer {
    flex: 1;
  }
  .meta {
    color: var(--text-muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .summary,
  .defects {
    margin: 0;
    padding: 0 var(--sp-2) 4px;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.5;
  }
  .summary {
    white-space: pre-wrap;
  }
  .defects {
    padding-left: calc(var(--sp-2) + 14px);
  }
  .defects li {
    margin: 2px 0;
  }
  .actions {
    display: flex;
    gap: var(--sp-2);
    padding: 0 var(--sp-2) var(--sp-2);
  }
</style>
