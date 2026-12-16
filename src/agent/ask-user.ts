/**
 * ask-user.ts — `ask_user` 入参的纯函数归一化。
 *
 * 模型可能一次抛来多个问题（`questions` 数组），旧调用点仍可能只给一个
 * `question` 与 `options`；两种写法都归一成同一份 `AskQuestion[]`，界面与
 * 会话层只认这一份形状。上限钉在这里（最多 5 问），超出就截断 —— 面板上
 * 多出来问不完的卡比少问一个更糟。
 */

export interface AskQuestion {
  question: string;
  options: string[];
  /** 指定推荐项；必须出现在 `options` 里，否则被丢掉。 */
  recommended?: string;
  allowFreeText: boolean;
}

export interface AskAnswer {
  question: string;
  answer: string;
}

export const ASK_MAX_QUESTIONS = 5;
export const ASK_MAX_OPTIONS = 6;

function normalizeOptions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const s = item.trim();
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= ASK_MAX_OPTIONS) break;
  }
  return out;
}

function normalizeQuestion(raw: unknown): AskQuestion | null {
  if (typeof raw === 'string') {
    const s = raw.trim();
    return s ? { question: s, options: [], allowFreeText: true } : null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const question = typeof r.question === 'string' ? r.question.trim() : '';
  if (!question) return null;
  const options = normalizeOptions(r.options);
  const recRaw = typeof r.recommended === 'string' ? r.recommended.trim() : '';
  const recommended = recRaw && options.includes(recRaw) ? recRaw : undefined;
  const allowFreeText = r.allowFreeText !== false;
  return {
    question,
    options,
    ...(recommended ? { recommended } : {}),
    allowFreeText,
  };
}

/**
 * 解析 `ask_user` 的参数。旧单问写法（`question` / `options` /
 * `allowFreeText`）继续支持；`questions` 数组优先。没有有效问题时返回空数组。
 */
export function parseAskQuestions(args: Record<string, unknown>): AskQuestion[] {
  const out: AskQuestion[] = [];
  const multi = args.questions;
  if (Array.isArray(multi)) {
    for (const raw of multi) {
      const q = normalizeQuestion(raw);
      if (q) out.push(q);
      if (out.length >= ASK_MAX_QUESTIONS) break;
    }
    if (out.length) return out;
  }
  const single = normalizeQuestion({
    question: args.question,
    options: args.options,
    recommended: args.recommended,
    allowFreeText: args.allowFreeText,
  });
  if (single) out.push(single);
  return out;
}
