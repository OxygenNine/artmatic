/**
 * agent-memo.ts — 工程目录里 `agent/` 下那两份**给模型看的笔记**。
 *
 * | 文件 | 谁写 | 装什么 |
 * |---|---|---|
 * | `agent/project.md` | 模型（`note_write`） | 这份工程的长期上下文：进度、色板、视觉约定、坑 |
 * | `agent/plan.md` | 模型（`plan_write`）或用户（顶栏弹窗） | 当前任务的计划：目标、镜头表、待办清单 |
 *
 * 为什么是文件而不是 `project.json` 的字段：
 *  - 它们是**过程**，不是工程真相。用户手改、模型重写都不该让工程变脏，
 *    也不该抬 `SCHEMA_VERSION`；
 *  - 顶栏弹窗直接编辑文本，不需要为它设计一套 JSON 结构；
 *  - `.artmatic` 打包只带 `project.json` / `assets.json` / `assets/`，这两份
 *    自然不进包 —— 计划是给这一次工作用的，不是交付物。
 *
 * 只管**字节怎么进出目录**，不认识语义（限额之外的解析、注入、去重都在
 * `src/agent/` 那一侧）。与 `agent-history.ts` 同一分工。
 */

import { readTextIfExists, resolveDir, writeBytesAtomic, type FsDirHandle } from './fs';
import { AGENT_DIR, AGENT_NOTE_FILE, AGENT_PLAN_FILE } from './layout';
import { MEMO_MAX_CHARS, memoRev } from '../agent/memo';
import type { AgentMemoKind } from '../agent/types';

export interface AgentMemo {
  text: string;
  /** 内容短哈希。同一份不重复注入（前缀缓存与上下文都省）。 */
  rev: string;
}

function memoFileName(kind: AgentMemoKind): string {
  return kind === 'plan' ? AGENT_PLAN_FILE : AGENT_NOTE_FILE;
}

/** 读一份笔记。不存在 / 读失败都返回 null —— 笔记缺席是正常状态。 */
export async function readAgentMemo(dir: FsDirHandle, kind: AgentMemoKind): Promise<AgentMemo | null> {
  let adir: FsDirHandle | null = null;
  try {
    adir = await resolveDir(dir, [AGENT_DIR], false);
  } catch {
    return null;
  }
  if (!adir) return null;
  let text: string | null = null;
  try {
    text = await readTextIfExists(adir, memoFileName(kind));
  } catch {
    return null;
  }
  if (text === null) return null;
  return { text, rev: memoRev(text) };
}

export type WriteMemoResult = { ok: true; rev: string } | { ok: false; reason: 'too-long'; limit: number };

/** 写一份笔记。空串 = 删除内容（保留空文件，比「删文件」少一个状态）。 */
export async function writeAgentMemo(
  dir: FsDirHandle,
  kind: AgentMemoKind,
  text: string,
): Promise<WriteMemoResult> {
  const limit = MEMO_MAX_CHARS[kind];
  if (text.length > limit) return { ok: false, reason: 'too-long', limit };
  const adir = await resolveDir(dir, [AGENT_DIR], true);
  await writeBytesAtomic(adir, memoFileName(kind), text);
  return { ok: true, rev: memoRev(text) };
}
