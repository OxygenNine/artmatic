/**
 * protocol/gemini.ts — Google Gemini 原生 `v1beta` 协议适配器。
 *
 * 与 OpenAI 兼容层的四个核心差异：
 *
 * 1. `system` 是顶层 `systemInstruction.parts`，不是 `contents[]` 里的一条。
 * 2. 工具结果折进 `role:'user'` 的 `functionResponse` 块，且字段必须是
 *    `{ name, response: object }`（标量 / 数组要包一层 `{ result }`）。
 * 3. `thought: true` 与 `thoughtSignature` 必须原样回传（`gemini-parts`），
 *    否则 Gemini 2.5 / 3 / 4 工具轮会报 400 missing thought_signature。
 * 4. Gemini 对工具 schema 更严格：不认 `additionalProperties` / `$schema` /
 *    `default` / `const` / 数组型 `type`，且空 `properties` 必须省略。
 */

import { toolParameters, type ToolSpec } from '../../tools';
import { endpointFor, resolveAuthHeaders } from '../providers/endpoint';
import { classifyHttpError } from '../providers/errors';
import { outputTokensFor, temperatureFor, thinkingParamsFor } from '../providers/reasoning';
import { ruleFor, thinkingPolicyFor } from '../providers/routing';
import type { ProviderDef, ThinkingPolicy } from '../providers/types';
import type { GeminiPart, LlmConfig, LlmError, WireMessage } from '../types';
import { splitDataUrl } from './anthropic';
import { createGeminiReducer } from './gemini-stream';
import type { BuildBodyArgs, ProtocolAdapter, StreamHandlers, StreamReducer } from './types';

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

export interface GeminiPayload {
  systemInstruction?: { parts: { text: string }[] };
  contents: GeminiContent[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function textOf(content: WireMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (p.type === 'text' ? p.text : '')).join('');
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseToolResponse(raw: string): Record<string, unknown> {
  if (!raw?.trim()) return { result: '' };
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : { result: parsed };
  } catch {
    return { result: raw };
  }
}

function clonePart(p: GeminiPart): GeminiPart {
  if ('functionCall' in p) {
    return {
      functionCall: { ...p.functionCall, args: { ...p.functionCall.args } },
      ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
    };
  }
  if ('functionResponse' in p) {
    return {
      functionResponse: { ...p.functionResponse, response: { ...p.functionResponse.response } },
    };
  }
  if ('inlineData' in p) return { inlineData: { ...p.inlineData } };
  if ('fileData' in p) return { fileData: { ...p.fileData } };
  return { ...p };
}

function toolMetaById(messages: readonly WireMessage[]): Map<string, { name: string; origId?: string }> {
  const out = new Map<string, { name: string; origId?: string }>();
  for (const m of messages) {
    const origIds = new Map<string, string>();
    if (m.providerMeta?.reasoning?.kind === 'gemini-parts') {
      let fcIdx = 0;
      for (const p of m.providerMeta.reasoning.parts) {
        if ('functionCall' in p) {
          const call = m.tool_calls?.[fcIdx];
          if (call && p.functionCall.id) origIds.set(call.id, p.functionCall.id);
          fcIdx++;
        }
      }
    }
    for (const call of m.tool_calls ?? []) {
      const origId = origIds.get(call.id);
      out.set(call.id, { name: call.function.name, ...(origId ? { origId } : {}) });
    }
  }
  return out;
}

function userParts(content: WireMessage['content']): GeminiPart[] {
  if (typeof content === 'string') return content ? [{ text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: GeminiPart[] = [];
  for (const part of content) {
    if (part.type === 'text') {
      if (part.text) out.push({ text: part.text });
      continue;
    }
    if (part.type === 'file') {
      out.push({ text: '[image]' });
      continue;
    }
    const inline = splitDataUrl(part.image_url.url);
    if (inline) {
      out.push({ inlineData: { mimeType: inline.media_type, data: inline.data } });
    } else {
      out.push({ fileData: { fileUri: part.image_url.url } });
    }
  }
  return out;
}

function modelParts(m: WireMessage, def: ProviderDef, policy: ThinkingPolicy): GeminiPart[] {
  const meta = m.providerMeta;
  const sameProvider = !meta || meta.providerId === def.id;
  if (policy.echo !== 'never' && sameProvider && meta?.reasoning?.kind === 'gemini-parts') {
    const cloned = meta.reasoning.parts.map(clonePart);
    if (cloned.length) return cloned;
  }

  const out: GeminiPart[] = [];
  const text = textOf(m.content);
  if (text) out.push({ text });
  for (const call of m.tool_calls ?? []) {
    out.push({ functionCall: { name: call.function.name, args: parseArgs(call.function.arguments) } });
  }
  return out;
}

function pushContent(contents: GeminiContent[], role: 'user' | 'model', parts: GeminiPart[]): void {
  if (!parts.length) return;
  const last = contents[contents.length - 1];
  if (last?.role === role) {
    last.parts.push(...parts);
    return;
  }
  contents.push({ role, parts });
}

/** 补齐孤立的 `functionCall`（如用户中途按停），避免后续每轮 400。 */
function pairGeminiToolResults(contents: GeminiContent[]): void {
  for (let i = 0; i < contents.length; i++) {
    const m = contents[i]!;
    if (m.role !== 'model') continue;
    const calls = m.parts.filter(
      (p): p is Extract<GeminiPart, { functionCall: unknown }> => 'functionCall' in p,
    );
    if (!calls.length) continue;
    const next = contents[i + 1];
    const existing =
      next?.role === 'user'
        ? next.parts.filter((p): p is Extract<GeminiPart, { functionResponse: unknown }> => 'functionResponse' in p)
        : [];
    const matched = new Set<number>();
    const missing: GeminiPart[] = [];
    for (const c of calls) {
      const hitIdx = existing.findIndex(
        (r, idx) =>
          !matched.has(idx) &&
          (c.functionCall.id ? r.functionResponse.id === c.functionCall.id : r.functionResponse.name === c.functionCall.name),
      );
      if (hitIdx >= 0) {
        matched.add(hitIdx);
        continue;
      }
      missing.push({
        functionResponse: {
          ...(c.functionCall.id ? { id: c.functionCall.id } : {}),
          name: c.functionCall.name,
          response: { ok: false, error: 'the turn was interrupted' },
        },
      });
    }
    if (!missing.length) continue;
    if (next?.role === 'user') {
      next.parts = [...missing, ...next.parts];
    } else {
      contents.splice(i + 1, 0, { role: 'user', parts: missing });
    }
  }
}

export function serializeGeminiMessages(
  input: readonly WireMessage[],
  def: ProviderDef,
  model = '',
): GeminiPayload {
  const policy = thinkingPolicyFor(def, model);
  const metaMap = toolMetaById(input);
  const system: string[] = [];
  const contents: GeminiContent[] = [];

  for (const m of input) {
    if (m.role === 'system') {
      const text = textOf(m.content);
      if (text) system.push(text);
      continue;
    }
    if (m.role === 'user') {
      pushContent(contents, 'user', userParts(m.content));
      continue;
    }
    if (m.role === 'assistant') {
      pushContent(contents, 'model', modelParts(m, def, policy));
      continue;
    }
    const callMeta = metaMap.get(m.tool_call_id ?? '');
    const name = m.name || callMeta?.name || 'tool';
    pushContent(contents, 'user', [
      {
        functionResponse: {
          ...(callMeta?.origId ? { id: callMeta.origId } : {}),
          name,
          response: parseToolResponse(textOf(m.content)),
        },
      },
    ]);
  }

  pairGeminiToolResults(contents);
  return {
    ...(system.length ? { systemInstruction: { parts: [{ text: system.join('\n\n') }] } } : {}),
    contents,
  };
}

/* ------------------------------------------------------------------- 工具 */

const GEMINI_DROP_KEYS = new Set(['additionalProperties', '$schema', 'default', 'const']);

/**
 * 清洗 JSON Schema 为 Gemini 原生 API 能接受的子集：
 * - 去掉 `additionalProperties` / `$schema` / `default` / `const`
 * - `type: ['object', 'null']` → `type: 'object', nullable: true`
 * - 多具体类型（如 `json` 参数）省略 `type`
 * - 空 `properties: {}` 省略
 */
export function normalizeSchemaForGemini(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalizeSchemaForGemini);
  if (typeof node !== 'object' || node === null) return node;

  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  let nullable = false;

  for (const [key, value] of Object.entries(src)) {
    if (GEMINI_DROP_KEYS.has(key)) continue;
    if (key === 'type' && Array.isArray(value)) {
      const concrete = value.filter((t) => t !== 'null');
      if (concrete.length < value.length) nullable = true;
      if (concrete.length === 1) out.type = concrete[0];
      continue;
    }
    if (key === 'properties' && isRecord(value)) {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(value)) {
        props[pk] = normalizeSchemaForGemini(pv);
      }
      if (Object.keys(props).length > 0) out.properties = props;
      continue;
    }
    if (key === 'required' && Array.isArray(value)) {
      if (value.length > 0) out.required = [...value];
      continue;
    }
    out[key] = normalizeSchemaForGemini(value);
  }

  if (nullable && out.type !== undefined) out.nullable = true;
  // 若 required 引用了被清空的 properties，同步移除避免 400。
  if (out.required && !out.properties) delete out.required;
  return out;
}

export function geminiTools(tools: readonly ToolSpec[]): Record<string, unknown>[] {
  const functionDeclarations = tools.map((t) => {
    const raw = toolParameters(t);
    const normalized = normalizeSchemaForGemini(raw);
    const hasProps =
      isRecord(normalized) &&
      isRecord(normalized.properties) &&
      Object.keys(normalized.properties).length > 0;
    return {
      name: t.name,
      description: t.description,
      ...(hasProps ? { parameters: normalized } : {}),
    };
  });
  return [{ functionDeclarations }];
}

/* ----------------------------------------------------------------- 适配器 */

export function buildGeminiBody({ config, provider, messages, tools }: BuildBodyArgs): Record<string, unknown> {
  const payload = serializeGeminiMessages(messages, provider, config.model);
  const body: Record<string, unknown> = {
    contents: payload.contents,
  };
  if (payload.systemInstruction) body.systemInstruction = payload.systemInstruction;

  if (tools?.length) {
    body.tools = geminiTools(tools);
    body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
  }

  const generationConfig: Record<string, unknown> = {};
  const temperature = temperatureFor(provider, config.effort, config.model, config.temperature, config.baseUrl);
  if (temperature !== undefined) generationConfig.temperature = temperature;
  const maxTokens = outputTokensFor(provider, config);
  if (maxTokens) generationConfig.maxOutputTokens = maxTokens;
  Object.assign(generationConfig, thinkingParamsFor(provider, config.effort, config.model, config.baseUrl));
  if (Object.keys(generationConfig).length) body.generationConfig = generationConfig;

  Object.assign(body, provider.body, ruleFor(provider, config.model)?.body, config.extraBody);
  return body;
}

export const geminiAdapter: ProtocolAdapter = {
  id: 'gemini',

  endpoint(baseUrl: string, def: ProviderDef, model: string): string {
    return endpointFor(baseUrl, def, model, ruleFor(def, model));
  },

  headers(config: LlmConfig, def: ProviderDef, model: string): Record<string, string> {
    return resolveAuthHeaders({ 'Content-Type': 'application/json' }, config, def, model);
  },

  buildBody: buildGeminiBody,

  createReducer(def: ProviderDef, handlers: StreamHandlers, model = ''): StreamReducer {
    return createGeminiReducer(def, handlers, model);
  },

  classify(status: number, bodyText: string): LlmError {
    return classifyHttpError(status, bodyText);
  },
};
