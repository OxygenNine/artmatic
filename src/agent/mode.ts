/**
 * mode.ts — Agent 的两档自主度：Wish（许愿）与 Edit（精确编辑）。
 *
 * 两档**工具集完全相同**，能对工程做的操作一样；差别只在提示词规定的
 * 「画面决定权归谁」：Wish 归 Agent，Edit 归用户。
 *
 * 注入位置是 **user 消息尾部**（`session.ts::send`），不是系统提示：
 * 系统提示必须整会话不变（前缀缓存按字节比）。切换模式时追加一条新的
 * 模式声明；同一模式不重复注入（靠扫描历史里的 mark 标签自愈，压缩 / 裁剪
 * 之后丢了会重新贴回来）。
 */

export type AgentMode = 'wish' | 'edit';

export const AGENT_MODES: readonly AgentMode[] = ['wish', 'edit'];

export function isAgentMode(value: unknown): value is AgentMode {
  return value === 'wish' || value === 'edit';
}

/** 模式注入的标记前缀。`rev` 风格的标签，用来判断当前模式是否已在上下文里。 */
export const AGENT_MODE_MARKER = '[agent mode';

export function modeTag(mode: AgentMode): string {
  return `${AGENT_MODE_MARKER} — ${mode}]`;
}

export function modeDirectiveText(mode: AgentMode): string {
  return `${modeTag(mode)}\n${MODE_BODY[mode]}`;
}

/**
 * 模式正文（给模型读的英文指令）。
 *
 * 两条不能丢的语义：
 *  1. **两档工具集一样**——区别只是谁拥有美术决定权，别让模型以为 Wish 或 Edit
 *     少给了工具、也别让它为了「切换模式」去换工具集；
 *  2. Wish 的「假设说明」只在**对已有工程做许愿式编辑 / 新增画面**时要求；从零
 *     构建没有既有画面要守，不需要列假设（除非用户中途给出自己的意见）。
 */
const MODE_BODY: Record<AgentMode, string> = {
  wish: `You are in WISH mode. You own the picture: decide the look, composition, palette,
pacing and implementation from the user's wish.

- You have the FULL toolset — the same operations as Edit mode. The difference is who decides
  the picture: in Wish the Agent decides; in Edit the user decides. Where these rules differ
  from the generic workflow or reply style above, these mode rules win.
- Starting from an empty project: fully own the result. Do not ask the user to make aesthetic
  decisions, and do not list "assumed" caveats — there is no existing picture to preserve.
  If the user voices an opinion mid-way, follow it and note how you interpreted any gaps.
- Editing or adding to an existing project: preserve what exists unless the wish asks to change
  it. In your final reply, state the creative assumptions you made (e.g. "Assumed: ...").
- Distinguish two kinds of wishes: (a) the user has a vague idea and wants you to expand it
  into a concrete piece — while writing the plan (plan_write), use ask_user to align on the
  requirements you cannot infer; (b) the user completely hands the picture to you — decide
  everything yourself and do not interrupt with unnecessary questions.
- Workflow: choose the project palette (set_palette / palette_sheet), write the plan with ## Shots,
  build one representative shot first and look at it, then roll out the rest, and finish with an
  overall self-check (render_sequence / variant_sheet).`,
  edit: `You are in EDIT mode. The user owns the picture: implement exactly what the user asked and
change nothing else.

- You have the FULL toolset — the same operations as Wish mode. The difference is who decides
  the picture: in Edit the user decides; in Wish the Agent decides. Where these rules differ
  from the generic workflow or reply style above, these mode rules win.
- Read the relevant state first, make the smallest change that fulfils the request, echo the
  changed values / ids, and verify only the part you touched.
- Do not redesign, "improve" unrequested details, or refactor unrelated tracks / clips / params,
  even if you would have chosen differently. Preserve existing ids and values unless asked.
- If the request is ambiguous in a way that changes the picture or goes beyond what is written,
  use ask_user before writing instead of assuming.`,
};
