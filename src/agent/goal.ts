/**
 * goal.ts — `/goal` 的**停不停**判据（纯函数，可单测）。
 *
 * 「不在乎 token，一直做」是一条危险的能力：跑飞的链在没人看着的时候能把一整天的
 * 额度烧完。所以停止条件不是一句提示词，而是四条**机械**的判据 —— 它们必须能
 * 单测、能被变异测试钉住，而不是散在循环里的 `if`。
 *
 * 四条加起来才成立：
 *  1. 次数上限（`MAX_GOAL_CONTINUES`）；
 *  2. **进展**：写次数、场景版本、用过的工具名，三者至少动一个；
 *  3. 重复阶梯：连续同一调用到 `repeatLimit` 次就不再加燃料；
 *  4. 中止信号（用户按停 / 切工程）—— 这一条由调用方先判，不在这里。
 */

export type GoalVerdict = 'continue' | 'limit' | 'repeat' | 'stuck';

export interface GoalMark {
  writes: number;
  version: number;
  /** 上一次续跑之前用过的工具名。 */
  tools: readonly string[];
}

export interface GoalInput {
  /** 已经续跑过几次。 */
  done: number;
  /** 上限。 */
  max: number;
  /** 上一次续跑时的快照。 */
  mark: GoalMark;
  /** 此刻的写次数（会话层数的是「本轮写了多少处」）。 */
  writes: number;
  /** 此刻的场景版本；`-1` = 拿不到（这条判据不参与）。 */
  version: number;
  /** 当前连续同调用的次数。 */
  streak: number;
  /** 阈值：到这个数就不续跑了（与重复调用的阶梯同一个口径）。 */
  repeatLimit: number;
  /** 此刻用过的工具名。 */
  tools: readonly string[];
}

/** 判定：继续，还是因为哪一条停下。 */
export function goalVerdict(input: GoalInput): GoalVerdict {
  if (input.done >= input.max) return 'limit';
  if (input.streak >= input.repeatLimit) return 'repeat';
  // 第一次续跑没有快照可比 —— 那时模型只是「刚说完」，还没机会证明自己在动。
  if (input.done === 0) return 'continue';
  const wrote = input.writes > input.mark.writes;
  const changed = input.version >= 0 && input.version !== input.mark.version;
  const newTool = input.tools.some((t) => !input.mark.tools.includes(t));
  return wrote || changed || newTool ? 'continue' : 'stuck';
}

/** 续跑消息。**短**：它每续一次就进一次历史，长篇会把上下文吃掉。 */
export function goalContinuationText(done: number, max: number): string {
  const k = done + 1;
  return `[goal continuation ${k}/${max} — auto-generated, not from the user]
You stopped calling tools, but \`goal_done\` was not called, so the goal is not finished.
Continue: verify what you have with frame_signature or render_frame, fix the smallest open item
from the plan, then call goal_done. If you are blocked, call ask_user instead of stopping.`;
}
