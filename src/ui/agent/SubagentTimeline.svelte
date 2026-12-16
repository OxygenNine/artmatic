<script lang="ts">
  /**
   * SubagentTimeline — 子代理里层事件的按序渲染（思考过程 / 工具调用 / 图片 / 通知）。
   *
   * 主对话里的 `SubagentCard` 展开体与悬浮面板里的详情共用这一份：
   * 思考块是**完整转录的一部分**，不能像父对话的 ReasoningBlock 那样被自动折叠掉。
   */
  import Icon from '../Icon.svelte';
  import ToolCallCard from './ToolCallCard.svelte';
  import AgentImage from './AgentImage.svelte';
  import type { AgentMessage } from './agent-state.svelte';
  import { tr } from '../../i18n/index.svelte';

  interface Props {
    items: readonly AgentMessage[];
  }
  const { items }: Props = $props();
</script>

<div class="timeline">
  {#each items as inner (inner.id)}
    {#if inner.role === 'reasoning'}
      <div class="think" data-testid="agent-subagent-reasoning">
        <div class="think-label">
          <Icon name="brain" size={11} />
          <span>{tr('agent.reasoning')}</span>
        </div>
        <div class="think-text">{inner.text}</div>
      </div>
    {:else if inner.role === 'assistant'}
      <div class="said" data-testid="agent-subagent-said">{inner.text}</div>
    {:else if inner.role === 'tool'}
      <ToolCallCard msg={inner} />
    {:else if inner.role === 'image'}
      {#if inner.image}
        <div class="shot">
          <AgentImage base64={inner.image.base64} mimeType={inner.image.mimeType} alt={inner.text} />
        </div>
      {/if}
    {:else if inner.role === 'notice'}
      <p class="notice">{inner.text}</p>
    {/if}
  {/each}
</div>

<style>
  .timeline {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-height: 0;
  }
  .think {
    padding-left: var(--sp-2);
    border-left: 2px solid var(--border);
  }
  .think-label {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-bottom: 2px;
    color: var(--text-muted);
    font-size: 10px;
    letter-spacing: 0.04em;
  }
  .think-text {
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .said {
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .shot {
    border-radius: 10px;
    border: 1px solid var(--border);
    overflow: hidden;
  }
  .shot :global(img) {
    display: block;
    width: 100%;
    height: auto;
    max-height: 220px;
    object-fit: contain;
    border-radius: 10px;
  }
  .notice {
    margin: 0;
    color: var(--text-muted);
    font-size: 10px;
  }
</style>
