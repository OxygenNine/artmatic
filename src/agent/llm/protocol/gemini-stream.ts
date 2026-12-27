/**
 * protocol/gemini-stream.ts — Gemini 原生 `streamGenerateContent?alt=sse` 流式归约。
 *
 * 与 OpenAI / Anthropic 的三个关键差异：
 *
 * 1. **思考片段混在 `parts[]` 里**：以 `thought: true` 区分，不是独立事件类型。
 * 2. **`thoughtSignature` 必须原样保存并回传**：它可能挂在 `thought`、`text`、
 *    `functionCall` 或单独的尾部 part 上；丢了它下一轮带工具调用会 400。
 * 3. **`functionCall.args` 是完整 JSON 对象**，不是分片字符串。
 */

import { classifyStreamError } from '../providers/errors';
import type { ProviderDef } from '../providers/types';
import type { ChatResult, GeminiPart, LlmUsage, ToolCallResult } from '../types';
import type { StreamHandlers, StreamReducer } from './types';

interface RawGeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: {
    id?: string;
    name?: string;
    args?: unknown;
  };
}

interface GeminiChunk {
  candidates?: {
    content?: {
      parts?: RawGeminiPart[];
    };
    finishReason?: string;
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  error?: {
    code?: number | string;
    status?: string;
    message?: string;
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 合并相邻的同类型无签名文本 / 思考块，避免回传成上百个单字 part。 */
function pushTextPart(
  parts: GeminiPart[],
  text: string,
  thought: boolean,
  signature: string | undefined,
): void {
  const last = parts[parts.length - 1];
  if (
    !signature &&
    last &&
    'text' in last &&
    !last.thoughtSignature &&
    Boolean(last.thought) === thought
  ) {
    last.text += text;
    return;
  }
  const next: Extract<GeminiPart, { text: string }> = { text };
  if (thought) next.thought = true;
  if (signature) next.thoughtSignature = signature;
  parts.push(next);
}

export function createGeminiReducer(
  _def: ProviderDef,
  handlers: StreamHandlers,
  _model = '',
): StreamReducer {
  const rawParts: GeminiPart[] = [];
  const toolCalls: ToolCallResult[] = [];
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  let usage: LlmUsage | null = null;
  let callSeq = 0;

  const push = (data: string): boolean => {
    if (data === '[DONE]') return true;
    let chunk: GeminiChunk;
    try {
      chunk = JSON.parse(data) as GeminiChunk;
    } catch {
      return false; // 坏帧跳过，别毁整段回答
    }

    if (chunk.error) {
      const type = String(chunk.error.status ?? chunk.error.code ?? '');
      throw classifyStreamError(type, chunk.error.message ?? 'stream error');
    }

    if (chunk.usageMetadata) {
      const u = chunk.usageMetadata;
      const prompt = typeof u.promptTokenCount === 'number' ? u.promptTokenCount : 0;
      const candidates = typeof u.candidatesTokenCount === 'number' ? u.candidatesTokenCount : 0;
      const thoughts = typeof u.thoughtsTokenCount === 'number' ? u.thoughtsTokenCount : 0;
      const completion = candidates + thoughts;
      const total = typeof u.totalTokenCount === 'number' ? u.totalTokenCount : prompt + completion;
      if (prompt || completion || total) {
        usage = {
          prompt_tokens: prompt,
          completion_tokens: completion,
          total_tokens: total,
          ...(typeof u.cachedContentTokenCount === 'number'
            ? { prompt_tokens_details: { cached_tokens: u.cachedContentTokenCount } }
            : {}),
        };
      }
    }

    const candidate = chunk.candidates?.[0];
    if (!candidate) return false;
    if (candidate.finishReason) finishReason = candidate.finishReason;

    for (const part of candidate.content?.parts ?? []) {
      const sig = typeof part.thoughtSignature === 'string' && part.thoughtSignature ? part.thoughtSignature : undefined;

      if (part.functionCall && typeof part.functionCall.name === 'string' && part.functionCall.name) {
        const idx = toolCalls.length;
        const origId = typeof part.functionCall.id === 'string' && part.functionCall.id ? part.functionCall.id : undefined;
        const id = origId ?? `gemini-call-${callSeq++}`;
        const args = isRecord(part.functionCall.args) ? part.functionCall.args : {};
        toolCalls.push({
          id,
          name: part.functionCall.name,
          arguments: JSON.stringify(args),
        });
        handlers.onToolStart?.({ index: idx, id, name: part.functionCall.name });
        rawParts.push({
          functionCall: {
            ...(origId ? { id: origId } : {}),
            name: part.functionCall.name,
            args,
          },
          ...(sig ? { thoughtSignature: sig } : {}),
        });
        continue;
      }

      if (typeof part.text === 'string') {
        if (part.thought) {
          if (part.text) {
            reasoning += part.text;
            handlers.onReasoning?.(part.text);
            pushTextPart(rawParts, part.text, true, sig);
          } else if (sig) {
            attachSignature(rawParts, sig);
          }
        } else if (part.text) {
          content += part.text;
          handlers.onText?.(part.text);
          pushTextPart(rawParts, part.text, false, sig);
        } else if (sig) {
          attachSignature(rawParts, sig);
        }
        continue;
      }

      if (sig) attachSignature(rawParts, sig);
    }

    return false;
  };

  return {
    push,
    finish(): ChatResult {
      return {
        content,
        reasoning,
        toolCalls,
        usage,
        finishReason,
        ...(rawParts.length ? { reasoningRaw: { kind: 'gemini-parts', parts: rawParts } } : {}),
      };
    },
  };
}

function attachSignature(parts: GeminiPart[], sig: string): void {
  const last = parts[parts.length - 1];
  if (last && !('thoughtSignature' in last && last.thoughtSignature)) {
    (last as { thoughtSignature?: string }).thoughtSignature = sig;
    return;
  }
  parts.push({ thoughtSignature: sig });
}
