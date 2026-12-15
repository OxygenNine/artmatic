/**
 * memo.ts — 笔记 / 计划的**纯逻辑层**：限额、rev、注入文本、清单解析。
 *
 * 读写字节在 `project/agent-memo.ts`；这里一行 IO 都没有 —— 因为 `capabilities.ts`
 * 要报限额、`capabilities` 不该把 `project/fs`（File System Access）拖进依赖图。
 *
 * ## 两个文件为什么值得存在
 *
 * 模型的两种失败都跟「没有长期状态」有关：
 *  - **忘了自己做过什么**（同一处反复改、越改越乱）→ `project.md`：进度 / 色板 / 坑；
 *  - **忘了最初要做什么**（长任务跑到后半段开始局部最优）→ `plan.md`：目标 + 待办清单。
 *
 * 两者都只在**轮首**与**每 N 步**注入，且按 `rev` 去重 —— 每条注入都是一次前缀
 * 缓存断裂，代价是实打实的钱（见 `PLAN_REMINDER_STEPS` 的注释）。
 */

import type { AgentMemoKind, ScenePaletteView } from './types';
import type { DesignTokens } from '../core/design-tokens';

/** 字符上限。超了**拒绝写**，不静默截断 —— 静默截断会让模型以为写进去了。 */
export const MEMO_MAX_CHARS: Record<AgentMemoKind, number> = { note: 2_000, plan: 8_000 };

/**
 * 计划 reminder 的步数间隔。
 *
 * 8 不是随手取的：每注入一条就是一次新消息，从那一点起**本次请求整段未命中**
 * （之后各步恢复命中）。8 步一次在 200 步的一轮里约 20 次 miss；给 3 会让缓存
 * 基本失效，给 20 又救不回「跑到一半忘了计划」。
 */
export const PLAN_REMINDER_STEPS = 8;

/** 轮首注入的标记前缀。`rev` 跟在后面，用来判断「这份内容还在上下文里吗」。 */
export const MEMO_MARKER = '[project memo';

/** 某一份笔记的标记行。两份各一个（`note` / `plan`），扫描时分得开。 */
export function memoTag(kind: AgentMemoKind, rev: string): string {
  return `${MEMO_MARKER} — ${kind}, rev ${rev}]`;
}

/**
 * `/plan` 那一轮附加在用户消息前的指令。
 *
 * 放在这里而不是 i18n 表：它是**给模型看的**，永远不会显示给用户；i18n 表里
 * 混进一段不展示的英文会把「这文件里的每条都是界面文案」这条约定打破。
 */
export const PLAN_TURN_REQUEST = `[plan mode] Do not change a single pixel this turn — produce the plan only.
1. Read enough to be concrete: describe, get_scene({detail:"ids"}), and render_music_map when music drives it.
2. Write the plan with plan_write. Sections: ## Goal (one sentence), ## Shots (time ranges, what
   happens, which generator/effect), ## Beats (where accents land), ## Palette (real hex values),
   ## Checklist (every step as an atomic "- [ ]" item, in the order you will do them).
3. Reply with three short lines: what the plan covers, how many steps, what you need from the user.
Nothing else.`;

/** 内容的稳定短哈希（FNV-1a 32 位）。只为「变了没有」，不是安全校验。 */
export function memoRev(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export interface MemoDoc {
  text: string;
  rev: string;
}

/**
 * 轮首注入的一段文字。两份都空 ⇒ 返回空串（连标题都不加）。
 *
 * 为什么贴在 **user 消息尾部**而不是系统提示：系统提示是整会话常量，改它等于
 * 让全部历史按未命中计费（`session.ts` 的 `send()` 有同样的注释）。
 */
export function memoContextText(note: MemoDoc | null, plan: MemoDoc | null): string {
  const parts: string[] = [];
  if (note?.text.trim()) {
    parts.push(
      `${memoTag('note', note.rev)}\n` +
        'This is your own long-term note for this project. Keep it true; update it with note_write ' +
        'when the look or the progress changes.\n\n' +
        note.text.trim(),
    );
  }
  if (plan?.text.trim()) {
    parts.push(
      `${memoTag('plan', plan.rev)}\n` +
        'This is the task plan. Follow it; tick items with plan_write as you finish them ' +
        '(`- [ ]` -> `- [x]`).\n\n' +
        plan.text.trim(),
    );
  }
  return parts.join('\n\n');
}

/**
 * 工程级资产（色板 + Design Token）的轮首注入文本。
 *
 * 与笔记 / 计划同一套规则：贴在 user 消息尾部，按内容 rev 去重，绝不进系统提示。
 * 色板变化（`set_palette` / `save_palette`）或 Token 改动后 rev 会变，下一轮重新注入。
 */
export function projectAssetsContextText(assets: {
  palette?: ScenePaletteView;
  designTokens?: DesignTokens;
}): string {
  const { palette, designTokens } = assets;
  if (!palette || !designTokens) return '';
  const r = palette.roles;
  const t = designTokens.typeScale;
  const sp = designTokens.spacing;
  const m = designTokens.motion;
  const body = [
    '# Project palette & design tokens (auto-generated; refreshed when changed)',
    `Palette: ${palette.name} (${palette.id})${palette.description ? ` — ${palette.description}` : ''}`,
    `Role refs: @bg ${r.bg} | @ink ${r.ink} | @text ${r.text} | @accent ${r.accent} | @muted ${r.muted}`,
    'Slot refs: @accent1..6, @dk1, @dk2, @lt1, @lt2 (optional shade suffix .l80/.l60/.l40/.d25/.d50).',
    "A ref resolves against the clip's private palette when it has one, otherwise the project palette. " +
      'Use set_palette to choose the project or a clip palette, palette_sheet to preview, save_palette to create custom ones.',
    `Design tokens (1080-high reference canvas): typeScale display ${t.display}px / title ${t.title}px / ` +
      `body ${t.body}px / caption ${t.caption}px; spacing margin ${sp.margin}px / gap ${sp.gap}px; ` +
      `motion easing ${m.easing} / accentDuration ${m.accentDuration}s; density ${designTokens.density}.`,
  ].join('\n');
  const rev = memoRev(body);
  return `[project assets — rev ${rev}]\n${body}`;
}

export interface PlanChecklist {
  total: number;
  done: number;
  /** 还没勾的条目原文（去掉 `- [ ]` 前缀）。 */
  open: string[];
  /** `## Goal` 段的第一行正文（没有就取全文第一行非标题文字）。 */
  goal: string;
}

const CHECK_ITEM = /^\s*[-*]\s*\[( |x|X)\]\s*(.+?)\s*$/;
const HEADING = /^#{1,6}\s*(.+?)\s*$/;

/**
 * 从 markdown 计划里数清单与目标。
 *
 * 只认顶层 `- [ ]` / `- [x]`（缩进的子项也算，用户手写时会缩）：勾选进度是
 * 「用户与模型共用的唯一状态」，解析歪了会变成「明明做完了提醒还在催」。
 */
export function planChecklist(text: string): PlanChecklist {
  const lines = (text ?? '').split(/\r?\n/);
  let total = 0;
  let done = 0;
  const open: string[] = [];
  for (const line of lines) {
    const item = CHECK_ITEM.exec(line);
    if (!item) continue;
    total += 1;
    if (item[1] === ' ') open.push(item[2]!);
    else done += 1;
  }
  return { total, done, open, goal: planGoal(lines) };
}

/**
 * 计划的目标一行。
 *
 * 优先 `## Goal` 段的第一句正文；没有那一段时退回全文第一个正文行。
 * 只取**一行**：reminder 里它每天出现很多次，段落会把它变成第二份计划。
 */
function planGoal(lines: readonly string[]): string {
  let inGoal = false;
  let fallback = '';
  for (const raw of lines) {
    const head = HEADING.exec(raw);
    if (head) {
      inGoal = /^goal\b/i.test(head[1]!);
      continue;
    }
    const t = raw.trim();
    if (!t || CHECK_ITEM.test(t)) continue;
    if (inGoal) return t;
    if (!fallback) fallback = t;
  }
  return fallback;
}

/**
 * 中途 reminder：**只在还有没勾的条目时**返回非空。
 *
 * 刻意短（≤ ~500 字符）：它每 8 步出现一次，全文重发等于把计划在上下文里复制
 * 二十份。目标一行 + 进度 + 前三条未完成项就够了。
 */
export function planReminder(text: string, maxOpen = 3): string | null {
  const c = planChecklist(text);
  if (c.open.length === 0) return null;
  /*
   * 每一行都要夹：目标与条目来自模型自己写的 markdown，可以是几千字的一行。
   * 不夹的话「短提醒」会变成把计划再发一遍 —— 而这东西每 8 步出现一次。
   */
  const short = (s: string, n = 120): string => (s.length > n ? `${s.slice(0, n)}…` : s);
  const lines = [
    `[plan reminder — auto-generated, not from the user]`,
    c.goal ? `goal: ${short(c.goal)}` : '',
    `done: ${c.done}/${c.total}`,
  ].filter(Boolean);
  for (const item of c.open.slice(0, maxOpen)) {
    lines.push(`- [ ] ${short(item)}`);
  }
  if (c.open.length > maxOpen) lines.push(`… ${c.open.length - maxOpen} more`);
  lines.push('Tick finished items with plan_write. Do not restate the whole plan.');
  return lines.join('\n');
}
