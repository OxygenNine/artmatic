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
export const MEMO_MAX_CHARS: Record<AgentMemoKind, number> = { note: 2_000, plan: 16_000 };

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
2. Write the plan with plan_write. Sections: ## Goal (one sentence), ## Shots, ## Beats,
   ## Palette (real hex values), ## Checklist (every step as an atomic "- [ ]" item, in the
   order you will do them).
   Under ## Shots write one shot per "### <start>–<end>s · <title>" heading (SECONDS, end
   exclusive), followed by these "- key: value" lines:
   - hero: the main visual (generator / def / image and what it shows)
   - support: supporting layers / effects / palette roles
   - motion: what moves during the shot (curves / modulators / beats)
   - text: on-screen lettering, or none
   - handoff: how this shot cuts into the next (beat / transition)
   - intent: a deliberate departure from the rules (e.g. "intentionally monochrome"), or none
   The preview shows the current shot card and lets the user edit it directly.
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

/* ------------------------------------------------------------ 分镜（## Shots） */

/**
 * 计划里的结构化分镜段（`## Shots` 下每镜一个 `###` 标题 + 字段行）：
 *
 * ```md
 * ## Shots
 * ### 0–4s · 开场
 * - hero: mandelbrot 深蓝中心
 * - support: scanlines @bg
 * - motion: 缓慢推进
 * - text: 标题「ARTMATIC」
 * - handoff: 拍点 3 硬切到下一镜
 * - intent: 故意单色
 * ```
 *
 * markdown 是唯一真源（模型友好、用户可手改）；这里只派生视图（预览上的当前镜头卡）
 * 与「改一镜」的回写 —— 与 `planChecklist` 同一分工。
 */
export const PLAN_SHOT_FIELDS = ['hero', 'support', 'motion', 'text', 'handoff', 'intent'] as const;
export type PlanShotField = (typeof PLAN_SHOT_FIELDS)[number];

export interface PlanShot {
  /** `## Shots` 内的顺序，从 1 起。 */
  index: number;
  /** 起止秒；结束是开区间（与片段 `[start, end)` 同一口径）。没有可解析的时间段时为 null。 */
  start: number | null;
  end: number | null;
  /** 标题里去掉了时间段与分隔符的文字。 */
  title: string;
  fields: Record<PlanShotField, string>;
}

export interface PlanShotPatch {
  start?: number;
  end?: number;
  title?: string;
  fields?: Partial<Record<PlanShotField, string>>;
}

const SHOT_FIELD_ALIASES: Record<string, PlanShotField> = {
  hero: 'hero',
  主体: 'hero',
  主角: 'hero',
  主视觉: 'hero',
  support: 'support',
  辅助: 'support',
  陪体: 'support',
  背景: 'support',
  motion: 'motion',
  运动: 'motion',
  动势: 'motion',
  动态: 'motion',
  text: 'text',
  文字: 'text',
  文案: 'text',
  字幕: 'text',
  handoff: 'handoff',
  交接: 'handoff',
  衔接: 'handoff',
  转场: 'handoff',
  intent: 'intent',
  意图: 'intent',
  声明: 'intent',
  破格: 'intent',
};

const SHOT_TIME_LINE_KEY = /^(?:time|range|时间|时间段|时间范围)$/i;

const SHOT_FIELD_LINE =
  /^\s*[-*]\s*\*{0,2}([A-Za-z][A-Za-z0-9_-]*|[\u3400-\u9fff]+)\*{0,2}\s*[:：]\s*(.*?)\s*$/;
const MD_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const SHOTS_HEADING =
  /^(?:shots?|shot\s*list|storyboard|分镜(?:表|列表)?|镜头(?:表|列表)?)(?:\s*$|[\s（(:：·—\-–])/i;
/** 一级标题只在整张计划的标题就是 Shots 本身时才算章节（`# 分镜表 · 某某片` 是文档名）。 */
const SHOTS_HEADING_EXACT =
  /^(?:shots?|shot\s*list|storyboard|分镜|分镜表|分镜列表|镜头|镜头表|镜头列表)$/i;
const SHOT_TIME_MS =
  /(\d+):(\d{1,2}(?:\.\d+)?)\s*(?:–|—|−|->|→|-|~|～|至|到)\s*(\d+):(\d{1,2}(?:\.\d+)?)/;
const SHOT_TIME_SEC =
  /(\d+(?:\.\d+)?)\s*(?:s|sec|秒)?\s*(?:–|—|−|->|→|-|~|～|至|到)\s*(\d+(?:\.\d+)?)\s*(?:s|sec|秒)/i;

interface TimeRangeMatch {
  start: number;
  end: number;
  index: number;
  length: number;
}

function timeRangeIn(s: string): TimeRangeMatch | null {
  const ms = SHOT_TIME_MS.exec(s);
  if (ms) {
    const start = Number(ms[1]) * 60 + Number(ms[2]);
    const end = Number(ms[3]) * 60 + Number(ms[4]);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return { start, end, index: ms.index, length: ms[0].length };
    }
  }
  const sec = SHOT_TIME_SEC.exec(s);
  if (sec) {
    const start = Number(sec[1]);
    const end = Number(sec[2]);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return { start, end, index: sec.index, length: sec[0].length };
    }
  }
  return null;
}

/** 秒数的紧凑写法：整数不带小数，其余最多两位小数。 */
export function formatShotSeconds(v: number): string {
  const r = Math.round(v * 100) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

/** 分镜时间段的展示 / 回写格式：`0–4s`、`0.5–3.25s`。 */
export function formatShotRange(start: number, end: number): string {
  return `${formatShotSeconds(start)}–${formatShotSeconds(end)}s`;
}

interface ShotBlockRange {
  headingLine: number;
  /** 不含：块的最后一行之后。 */
  endLine: number;
  level: number;
  heading: string;
}

/**
 * 找 `## Shots` 下的每个镜头块。
 *
 * 只认比 `## Shots` 更深的标题作为块边界；更深的子标题属于当前镜头内容（被忽略），
 * 与章节同级的标题直接结束整段。这样 `### 0–4s · 开场` 里面的 `#### Notes` 不会
 * 被当成第二个镜头。
 */
function scanShotBlocks(lines: readonly string[]): ShotBlockRange[] {
  const out: ShotBlockRange[] = [];
  let shotsLevel = 0;
  let open: ShotBlockRange | null = null;
  const close = (at: number): void => {
    if (!open) return;
    open.endLine = at;
    out.push(open);
    open = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const m = MD_HEADING.exec(lines[i] ?? '');
    if (!m) continue;
    const level = m[1]!.length;
    const title = m[2]!.trim();
    if (shotsLevel > 0 && level <= shotsLevel) {
      close(i);
      shotsLevel = 0;
    }
    if (shotsLevel > 0) {
      if (!open) {
        open = { headingLine: i, endLine: -1, level, heading: title };
      } else if (level <= open.level) {
        close(i);
        open = { headingLine: i, endLine: -1, level, heading: title };
      }
      // 更深一层的子标题：留在当前镜头里，不是新镜头。
      continue;
    }
    // `# 分镜表 · 某某片` 是文档标题，不是分镜章节的开头 —— 一旦误认成 `shotsLevel = 1`，
    // 后面的 `## Goal` / `## 音乐地图` 会先被当成分镜块，真正的 `### 0–4s · …` 反而被
    // 当成块内子标题全部吞掉（实测「预览看不到镜头卡」的一种常见形态）。
    const isShotsTitle = level >= 2 ? SHOTS_HEADING.test(title) : SHOTS_HEADING_EXACT.test(title);
    if (isShotsTitle) shotsLevel = level;
  }
  close(lines.length);
  return out;
}

function cleanShotTitleSide(s: string): string {
  return s
    .replace(/^[\s·•|｜/—–,，、-]+/, '')
    .replace(/[\s·•|｜/—–,，、-]+$/, '')
    .trim();
}

function parseShotBlock(
  lines: readonly string[],
  block: ShotBlockRange,
  index: number,
): PlanShot {
  const rawHeading = block.heading;
  const range = timeRangeIn(rawHeading);
  let start = range?.start ?? null;
  let end = range?.end ?? null;
  const title = range
    ? [
        cleanShotTitleSide(rawHeading.slice(0, range.index)),
        cleanShotTitleSide(rawHeading.slice(range.index + range.length)),
      ]
        .filter(Boolean)
        .join(' · ')
    : rawHeading.trim();
  const fields: Record<PlanShotField, string> = {
    hero: '',
    support: '',
    motion: '',
    text: '',
    handoff: '',
    intent: '',
  };
  for (let i = block.headingLine + 1; i < block.endLine; i++) {
    const fm = SHOT_FIELD_LINE.exec(lines[i] ?? '');
    if (!fm) continue;
    const rawKey = fm[1]!.trim();
    const lower = rawKey.toLowerCase();
    const value = (fm[2] ?? '').trim();
    if (SHOT_TIME_LINE_KEY.test(rawKey)) {
      if (start === null) {
        const r = timeRangeIn(value);
        if (r) {
          start = r.start;
          end = r.end;
        }
      }
      continue;
    }
    const field = SHOT_FIELD_ALIASES[lower];
    if (field) fields[field] = value;
  }
  return { index, start, end, title, fields };
}

/** 解析 `## Shots`：每个 `###` 标题一镜，字段行读 `- key: value`。 */
export function planShots(text: string): PlanShot[] {
  const lines = (text ?? '').split(/\r?\n/);
  return scanShotBlocks(lines).map((block, i) => parseShotBlock(lines, block, i + 1));
}

/**
 * 当前 `t`（秒）落在哪一镜：`[start, end)`。
 *
 * 与片段一致用左闭右开：t 正好等于切点时，画面已经是后一镜。
 * 没有时间段（解析不到）的块不参与 —— 它们不会让预览显示一张猜的卡。
 */
export function activePlanShot(shots: readonly PlanShot[], t: number): PlanShot | null {
  for (const s of shots) {
    if (s.start === null || s.end === null) continue;
    if (t >= s.start && t < s.end) return s;
  }
  return null;
}

/**
 * 改一镜并回写成 markdown（纯函数；改不到就原样返回）。
 *
 * 只碰这一镜的标题与字段行：段落顺序、别的镜头、`## Goal` / `## Checklist`
 * 与块内的额外说明全保留。写入的是规范形状（标题 `### 起–止s · 标题`、字段键
 * 用英文规范名、时间只留在标题里）—— 用户通过预览改过的镜头会归一化，读回端
 * 解析器永远认得。
 */
export function updatePlanShot(text: string, index: number, patch: PlanShotPatch): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const blocks = scanShotBlocks(lines);
  const block = blocks[index - 1];
  if (!block) return text;

  const current = parseShotBlock(lines, block, index);
  const start = patch.start ?? current.start;
  const end = patch.end ?? current.end;
  const timeTouched = patch.start !== undefined || patch.end !== undefined;
  const validTime =
    start !== null &&
    end !== null &&
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start >= 0 &&
    end > start;
  if (timeTouched && !validTime) return text;

  if (validTime) {
    const hm = /^(#{1,6})\s+/.exec(lines[block.headingLine] ?? '');
    const hashes = hm?.[1] ?? '#'.repeat(block.level);
    const title = patch.title !== undefined ? patch.title.trim() : current.title;
    lines[block.headingLine] = title
      ? `${hashes} ${formatShotRange(start, end)} · ${title}`
      : `${hashes} ${formatShotRange(start, end)}`;
  }

  const fieldsPatch = patch.fields ?? {};
  const hasFieldPatch = (field: PlanShotField): boolean =>
    Object.prototype.hasOwnProperty.call(fieldsPatch, field);
  const body = lines.slice(block.headingLine + 1, block.endLine);
  const out: string[] = [];
  let lastFieldPos = -1;
  const applied = new Set<PlanShotField>();

  for (const line of body) {
    const fm = SHOT_FIELD_LINE.exec(line);
    if (fm) {
      const rawKey = fm[1]!.trim();
      const lower = rawKey.toLowerCase();
      if (SHOT_TIME_LINE_KEY.test(rawKey)) {
        // 标题现在带时间段：旧的时间字段行是重复声明，移除。
        if (validTime) continue;
      }
      const field = SHOT_FIELD_ALIASES[lower];
      if (field) {
        if (hasFieldPatch(field)) {
          if (applied.has(field)) continue;
          applied.add(field);
          const v = (fieldsPatch[field] ?? '').trim();
          if (v) {
            out.push(`- ${field}: ${v}`);
            lastFieldPos = out.length - 1;
          }
          continue;
        }
        out.push(line);
        lastFieldPos = out.length - 1;
        continue;
      }
    }
    out.push(line);
  }

  const fresh: string[] = [];
  for (const field of PLAN_SHOT_FIELDS) {
    if (!hasFieldPatch(field) || applied.has(field)) continue;
    const v = (fieldsPatch[field] ?? '').trim();
    if (v) fresh.push(`- ${field}: ${v}`);
  }
  if (fresh.length > 0) {
    const at = lastFieldPos >= 0 ? lastFieldPos + 1 : 0;
    out.splice(at, 0, ...fresh);
  }

  lines.splice(block.headingLine + 1, body.length, ...out);
  return lines.join(eol);
}
