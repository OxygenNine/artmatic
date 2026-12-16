/**
 * subagent-meta.ts — 子代理卡 / 浮窗共用的显示名与状态文案。
 *
 * 两处各写一份三元链迟早会漂（一边改了档位名另一边还停在旧词）。
 */
import { tr } from '../../i18n/index.svelte';

export function subagentPresetLabel(preset: string | undefined): string {
  if (preset === 'modify') return tr('agent.subagent.presetModify');
  if (preset === 'full') return tr('agent.subagent.presetFull');
  return tr('agent.subagent.presetView');
}

export type SubagentStatus = 'running' | 'ok' | 'error' | 'cancelled' | 'timeout';

export function subagentStatusLabel(status: SubagentStatus): string {
  switch (status) {
    case 'running':
      return tr('agent.subagent.running');
    case 'timeout':
      return tr('agent.subagent.timeout');
    case 'cancelled':
      return tr('agent.subagent.cancelled');
    case 'error':
      return tr('agent.subagent.failed');
    default:
      return tr('agent.subagent.done');
  }
}

/** 列表里一行只给任务摘要：首行、压缩空白。 */
export function taskSnippet(task: string): string {
  return task.replace(/\s+/g, ' ').trim();
}
