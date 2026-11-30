<script lang="ts">
  /**
   * AgentRailButton — rail 上的 Agent 入口。
   *
   * 与其它 rail 图标共用 `.ic-btn` 的尺寸 / hover 规则（见 `controls.css`），
   * 额外承担一条**状态指示**：思考/调工具时图标呼吸、运行时右上角计数角标、
   * 等待确认时琥珀色慢脉冲、出错时变 danger。
   *
   * 全部动效是 CSS，`prefers-reduced-motion` 下只保留颜色变化 ——
   * 这个按钮在长时间思考时会一直转，动效必须能被关掉。
   */
  import Icon from '../Icon.svelte';
  import { agentState } from './agent-state.svelte';
  import { appState } from '../app-state.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { tip } from '../tip';

  interface Props {
    /** 零工程时由 rail 传 true：Agent 的一切工具都作用在「当前工程」上。 */
    disabled?: boolean;
  }
  const { disabled = false }: Props = $props();

  const state = $derived.by(() => {
    // 插件审批与「模型在问你」都是「等你行动」，用同一个琥珀点。
    if (agentState.pending || agentState.pendingAsk) return 'approval';
    if (agentState.busy) return agentState.status === 'tool' ? 'tool' : 'thinking';
    const last = agentState.messages[agentState.messages.length - 1];
    if (last?.role === 'error' && !appState.agentOpen) return 'error';
    /*
     * 别的工程上还有任务在跑。它们此刻是**挂起**的（见 `suspend-gate.ts`），
     * 但用户在这份工程里看不见 —— 不提示的话，切走那一刻就像是任务丢了。
     */
    if (agentState.backgroundTasks > 0) return 'background';
    return 'idle';
  });

  const label = $derived.by(() => {
    switch (state) {
      case 'thinking':
        return tr('agent.status.thinking');
      case 'tool':
        return tr('agent.status.tool');
      case 'approval':
        return tr('agent.status.approval');
      case 'error':
        return tr('agent.status.error');
      case 'background':
        return tr('agent.status.background', { n: agentState.backgroundTasks });
      default:
        return tr('agent.railTip');
    }
  });
</script>

<button
  type="button"
  class="ic-btn agent-rail"
  class:active={appState.agentOpen}
  data-state={state}
  data-testid="rail-agent"
  aria-label={label}
  aria-pressed={appState.agentOpen}
  {disabled}
  onclick={() => {
    // 收起面板时设置 modal 也跟着关：它挂在根级，不随抽屉卸载。
    if (appState.agentOpen) agentState.closeSettings();
    appState.toggleAgent();
  }}
  use:tip={{ text: label }}
>
  <span class="glyph"><Icon name="sparkles" size={15} /></span>
  {#if agentState.busy && agentState.toolCalls > 0}
    <span class="badge" data-testid="rail-agent-count">{agentState.toolCalls}</span>
  {/if}
  {#if state === 'approval' || state === 'background'}
    <span class="dot" aria-hidden="true"></span>
  {/if}
</button>

<style>
  .agent-rail {
    position: relative;
    overflow: visible;
  }
  .glyph {
    display: inline-flex;
  }
  /*
   * 呼吸灯而不是旋转弧。
   *
   * 旋转弧有一个歧义：它看起来像"正在加载"，而模型想事情可能想三分钟 ——
   * 用户分不清是它还在跑还是界面卡住了。明暗呼吸只表达一件事：「它还活着」，
   * 且不占用按钮中央的图形（原来那段弧压在图标上，本来就不好看）。
   */
  .agent-rail[data-state='thinking'] .glyph,
  .agent-rail[data-state='tool'] .glyph {
    color: var(--accent);
    animation: agent-breathe 1.8s ease-in-out infinite;
  }
  .agent-rail[data-state='error'] .glyph {
    color: var(--danger);
  }
  .badge {
    position: absolute;
    top: -2px;
    right: -3px;
    min-width: 12px;
    height: 12px;
    padding: 0 3px;
    border-radius: 6px;
    background: var(--text-secondary);
    color: var(--surface-0);
    font-size: 9px;
    line-height: 12px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .dot {
    position: absolute;
    top: 1px;
    right: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--warning, #d99a1f);
    animation: agent-pulse 1.6s ease-in-out infinite;
  }
  /*
   * 别的工程在跑：常亮点，不脉冲。「等待你行动」才需要脉动，
   * 这里只是「它还活着，在那份工程里」。
   */
  .agent-rail[data-state='background'] .dot {
    background: var(--text-muted);
    animation: none;
  }
  @keyframes agent-breathe {
    0%,
    100% {
      opacity: 0.5;
    }
    50% {
      opacity: 1;
    }
  }
  @keyframes agent-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .agent-rail[data-state='thinking'] .glyph,
    .agent-rail[data-state='tool'] .glyph,
    .dot {
      animation: none;
    }
  }
</style>
