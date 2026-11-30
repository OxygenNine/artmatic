/**
 * review.ts — 「做完之后，另一个上下文来验收」的**纯逻辑层**。
 *
 * ## 为什么需要它
 *
 * 主代理的失败形态不是做错，而是**局部最优**：反复打磨一个细节，整体仍然缺一块。
 * 它自己看不出来 —— 那是同一个上下文在自评。所以验收必须换一个上下文，且只读。
 *
 * ## 为什么可以「问用户要不要继续」
 *
 * 审查结论不是命令。它可能错（图看少了、把风格选择当成缺陷），而直接自动续跑
 * 等于给了一个次级代理指挥主代理的权力。所以它只产出一张卡，由用户点。
 *
 * 这一层只做三件事：**判要不要审**、**拼任务书**、**读结论**。跑会话在
 * `subagent-runner.ts`，串起来在 `ui/agent/agent-state.svelte.ts`。
 */

import type { SubagentResult } from './llm/subagents';

/** 一条审查链最多自动审几次。第 3 次基本没有信息增量，只是在烧钱。 */
export const MAX_REVIEWS_PER_CHAIN = 2;

/** 审查子代理的墙钟。只读 + 渲几张图，30 分钟那个上限用不上。 */
export const REVIEW_WALL_MS = 180_000;

export interface ReviewGates {
  /** 设置里的开关。 */
  enabled: boolean;
  /** 这一轮出过错（失败 / 取消 / 撞上下文）：先修错，不谈验收。 */
  hadError: boolean;
  /** 这一轮有没有真的改过工程。只读的一轮没什么可验收的。 */
  writes: number;
  /** 当前模型能读图。不能读图的模型审画面只会编。 */
  imagesOk: boolean;
  /** 设置里允许把截图回传给模型。关掉时审查拿不到画面，结论只能靠猜。 */
  screenshots: boolean;
  /** 正在导出：取帧会被 `assertNoExport` 拒，审了也是白起一次。 */
  exporting: boolean;
  /** 本条链上已经审过几次（用户新开一句会重置）。 */
  chain: number;
}

/**
 * 该不该自动开一次审查。
 *
 * 每一条都是「不满足就别浪费一次子代理」——审查要渲好几帧图，成本比一次普通
 * 回复高一个量级。
 */
export function shouldReview(g: ReviewGates): boolean {
  return (
    g.enabled &&
    !g.hadError &&
    g.writes > 0 &&
    g.imagesOk &&
    g.screenshots &&
    !g.exporting &&
    g.chain < MAX_REVIEWS_PER_CHAIN
  );
}

/**
 * 审查任务书。
 *
 * 必须自带三样东西，否则审查代理会去审**它自己想象的任务**：
 *  - 用户原话（要求是什么）；
 *  - 计划里的 Goal（这一轮想做什么）；
 *  - 明确的判定口径（「完成度」，不是「好不好看」）。
 *
 * 输出契约写死 `verdict` 字段：`parseSubagentResult` 只认已知键，不写在这里的
 * 字段会被丢掉（静默）。
 */
export function reviewTask(input: { prompt: string; goal: string; notes: string }): string {
  const lines = [
    'Audit whether the task below is actually FINISHED in the current project. You cannot modify anything.',
    '',
    'The user asked:',
    input.prompt.trim() || '(no prompt recorded)',
  ];
  if (input.goal.trim()) lines.push('', 'The plan said the goal was:', input.goal.trim());
  if (input.notes.trim()) {
    lines.push('', 'The project note says the style/palette is:', input.notes.trim().slice(0, 600));
  }
  lines.push(
    '',
    'How to judge:',
    '- render_frame / render_sequence the moments the task is about. Judge COMPLETENESS and',
    '  consistency: are all requested parts present, does the whole thing look like one piece,',
    '  is anything obviously unfinished or broken (empty frame, text off-canvas, no ending)?',
    '- Do NOT redesign it. A different taste is not a defect. An unfinished or contradictory',
    '  result is.',
    '- If it is finished, say so — a false alarm costs the user a whole extra round.',
    '',
    'Return the JSON contract with these exact keys:',
    '{"verdict": "done" | "partial" | "broken", "summary": "...", "evidence": ["..."],',
    ' "gaps": ["each concrete defect, as an instruction the parent can act on"],',
    ' "needsDecision": null}',
  );
  return lines.join('\n');
}

export interface ReviewOutcome {
  pass: boolean;
  verdict: 'done' | 'partial' | 'broken';
  summary: string;
  defects: string[];
}

/**
 * 结论 → 卡片上的两行字。
 *
 * `gaps` 是缺陷列表（契约里就是这么用的）；`needsDecision` 是「这件事得用户定」，
 * 也算没通过 —— 但那种情况下按钮不该叫「继续修」。
 */
export function parseVerdict(result: SubagentResult | null): ReviewOutcome {
  if (!result) return { pass: false, verdict: 'broken', summary: '', defects: ['review produced no result'] };
  const verdict = result.verdict ?? 'partial';
  const defects = [...result.gaps];
  if (result.needsDecision) defects.push(result.needsDecision);
  const pass = verdict === 'done' && defects.length === 0;
  return { pass, verdict, summary: result.summary, defects };
}

/**
 * 用户点「继续修」时发给主代理的那句话。
 *
 * 只带**具体缺陷**，不带审查的整段叙述：主代理需要的是待办，不是第二个意见。
 * 并且明确「只修这些」——否则它会顺手重做一遍。
 */
export function reviewFollowUp(input: { prompt: string; defects: string[] }): string {
  const list = input.defects.map((d, i) => `${i + 1}. ${d}`).join('\n');
  return (
    `[follow-up from the automated review — not typed by the user]\n` +
    `The original task was: ${input.prompt.trim() || '(see the conversation)'}\n` +
    `An independent review found these gaps:\n${list}\n\n` +
    'Fix exactly these. Do not start new work and do not redesign what is already fine. ' +
    'Verify with frame_signature or render_frame when done.'
  );
}
