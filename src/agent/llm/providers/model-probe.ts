/**
 * providers/model-probe.ts — 探测上游 API 的可用模型列表（`/models`）。
 *
 * 与 `models-dev.ts` 的分工：
 *   - `models-dev.ts` 是公共目录，作为离线/失败兜底；
 *   - 本模块直接请求用户当前配置的端点与凭证（经 `providerFetch`，
 *     自动复用直连 → `/__llm` 代理回落），拿到网关 / 代理 / 自部署真实提供的模型 id。
 *
 * 全是解析与拼装的纯函数 + 一个薄网络壳，可直接单测。
 */

import { queryString, resolveAuthHeaders } from './endpoint';
import { providerOf } from './registry';
import { resolveProviderDef } from './routing';
import type { ProtocolId, ProviderDef } from './types';
import { providerFetch } from '../transport';
import type { LlmConfig } from '../types';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const trimSlash = (s: string): string => s.trim().replace(/\/+$/, '').toLowerCase();

/** 上游模型探测的缓存键：同提供商 + 同端点 + 同协议/模式共享一份结果。 */
export function probeCacheKey(
  config: Pick<LlmConfig, 'providerId' | 'baseUrl' | 'protocol' | 'endpointMode'>,
): string {
  return `${config.providerId}|${trimSlash(config.baseUrl)}|${config.protocol ?? ''}|${config.endpointMode ?? ''}`;
}

/**
 * `/models` 的相对端点尾巴（含必要查询串）。
 *
 * 两个协议级细节：
 *   - Gemini 的流式对话端点带 `?alt=sse`，但 `/models` 返回 JSON，必须剥掉 `alt`。
 *   - Gemini / Anthropic 默认分页较小，补上 `pageSize=100` / `limit=100`。
 */
export function modelsEndpointTail(def: ProviderDef): string {
  const base = def.modelsPath ?? '/models';
  const query: Record<string, string> = { ...(def.query ?? {}) };
  if (def.protocol === 'gemini') {
    delete query.alt;
    if (query.pageSize === undefined) query.pageSize = '100';
  } else if (def.protocol === 'anthropic') {
    if (query.limit === undefined) query.limit = '100';
  }
  return `${base}${queryString(query)}`;
}

/** 探测 `/models` 时的请求头（GET 不带 `Content-Type`）。 */
export function modelsHeaders(config: LlmConfig, def: ProviderDef): Record<string, string> {
  return resolveAuthHeaders({ Accept: 'application/json' }, config, def, '');
}

/** 剥除 Gemini 原生模型名自带的 `models/` 前缀。 */
function cleanModelId(raw: string, protocol: ProtocolId): string {
  const id = raw.trim();
  if (!id) return '';
  if (protocol === 'gemini' && id.startsWith('models/')) {
    return id.slice('models/'.length).trim();
  }
  return id;
}

/**
 * 解析上游 `/models` 响应体 → 去重、保留上游顺序的模型 id 列表。
 *
 * 兼容四种形状：
 *   - OpenAI / Anthropic / Azure / OpenRouter / one-api：`{ data: [{ id }] }` 或 `{ data: string[] }`
 *   - Gemini 原生：`{ models: [{ name, supportedGenerationMethods? }] }`（过滤非 `generateContent`）
 *   - 裸数组：`[{ id }]` 或 `string[]`
 * 坏数据一律返回空数组，不抛。
 */
export function parseProbedModels(payload: unknown, protocol: ProtocolId): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: unknown): void => {
    if (typeof raw !== 'string') return;
    const id = cleanModelId(raw, protocol);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };

  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (typeof item === 'string') push(item);
      else if (isRecord(item)) push(item.id ?? item.name);
    }
    return out;
  }
  if (!isRecord(payload)) return out;

  if (Array.isArray(payload.data)) {
    for (const item of payload.data) {
      if (typeof item === 'string') push(item);
      else if (isRecord(item)) push(item.id ?? item.name);
    }
    return out;
  }

  if (Array.isArray(payload.models)) {
    for (const item of payload.models) {
      if (typeof item === 'string') {
        push(item);
        continue;
      }
      if (!isRecord(item)) continue;
      if (
        protocol === 'gemini' &&
        Array.isArray(item.supportedGenerationMethods) &&
        !item.supportedGenerationMethods.includes('generateContent')
      ) {
        continue;
      }
      push(item.name ?? item.id);
    }
    return out;
  }

  return out;
}

/** 探测指定配置对应的上游 `/models` 端点，返回去重后的模型 id 列表。 */
export async function probeProviderModels(
  config: LlmConfig,
  signal?: AbortSignal,
): Promise<string[]> {
  const def = resolveProviderDef(providerOf(config.providerId), config);
  const res = await providerFetch(
    config,
    modelsEndpointTail(def),
    { method: 'GET', headers: modelsHeaders(config, def) },
    signal,
  );
  const payload: unknown = await res.json();
  return parseProbedModels(payload, def.protocol);
}
