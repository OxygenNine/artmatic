/**
 * format-time.ts — 界面用的相对时间。
 *
 * `Date.now()` 在这里是合规的：它是**界面显示**，不是渲染求值 ——
 * 硬约束 1.1 管的是「任何渲染函数不得读 Date.now()」，这条路径不参与出帧。
 *
 * 从 EmptyState 与 Rail 各一份的 `ago()` 收口而来（两份逐字相同）。
 * 放在 `ui/` 而不是 `core/`，因为文案要走 `tr()`（依赖 locale 的 `$state`）。
 */

import { tr } from '../i18n/index.svelte';

/** 时间戳 → 「刚刚 / N 分钟前 / N 小时前 / N 天前」。0 / 缺省 → `—`。 */
export function ago(ts: number): string {
  if (!ts) return '—';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return tr('common.justNow');
  if (s < 3600) return tr('common.minutesAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return tr('common.hoursAgo', { n: Math.floor(s / 3600) });
  return tr('common.daysAgo', { n: Math.floor(s / 86400) });
}

/**
 * 一段耗时 → `3:07` / `1:02:33`。
 *
 * 与 `ago()` 分开：那个读墙钟差，这个只格式化一个时长。子代理卡要显示
 * 「已用多久」—— 它跑起来之后 `ms` 只有结束时才有，进行中得自己算。
 */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
