/**
 * providers/routing.ts — 「这个模型走哪条路」的**唯一判断点**。
 *
 * 一家提供商默认一种协议，但网关（Cloudflare AI Gateway、自建 one-api /
 * LiteLLM）会在同一 baseUrl 下按模型分流：`anthropic/*` 只能发 `/messages`，
 * `workers-ai/*` 只能发 `/chat/completions`。分流规则是数据
 * （`ModelRule.protocol / pathPrefix`），不是适配器里的分支。
 *
 * 代价说明：`session.ts` / `transport.ts` 里**不许**再出现
 * `def.protocol === ...` —— 一旦出现，网关类就只能在「一半模型能用」之间摆动。
 */

import type { LlmConfig } from '../types';
import { modelRule } from './registry';
import type { ModelRule, ProtocolId, ProviderDef, ThinkingPolicy } from './types';

const CUSTOM_ANTHROPIC_DEFAULTS: Partial<ProviderDef> = {
  protocol: 'anthropic',
  endpointPath: '/messages',
  auth: 'anthropic',
  headers: {
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  },
  modelsPath: '/models',
  defaultMaxTokens: 16_384,
  thinking: {
    style: 'anthropic',
    field: 'thinking_blocks',
    echo: 'required',
    canDisable: true,
    budgets: { low: 2_048, high: 8_192, max: 24_576 },
  },
};

const CUSTOM_GEMINI_DEFAULTS: Partial<ProviderDef> = {
  protocol: 'gemini',
  endpointPath: '/models/{model}:streamGenerateContent',
  query: { alt: 'sse' },
  auth: { header: 'x-goog-api-key' },
  modelsPath: '/models',
  thinking: {
    style: 'gemini',
    field: 'gemini_parts',
    echo: 'required',
    canDisable: true,
    budgets: { low: 1_024, high: 8_192, max: 24_576 },
  },
};

/** 推导当前配置实际生效的端点模式（旧 Azure `.openai.azure.com` 自动识别为 `classic`）。 */
export function resolveEndpointMode(
  def: ProviderDef,
  config?: Partial<Pick<LlmConfig, 'endpointMode' | 'baseUrl'>>,
): string | undefined {
  const modes = def.endpointModes;
  if (!modes?.length) return undefined;
  const requested = config?.endpointMode?.trim();
  if (requested && modes.some((m) => m.id === requested)) return requested;
  const url = (config?.baseUrl ?? '').toLowerCase();
  if (def.id === 'azure' && url.includes('.openai.azure.com') && !url.includes('/openai/v1')) {
    if (modes.some((m) => m.id === 'classic')) return 'classic';
  }
  return def.defaultEndpointMode ?? modes[0]!.id;
}

/**
 * 派生运行期有效的 `ProviderDef`：
 * - `custom` 切换协议（OpenAI / Anthropic / Gemini）
 * - `azure` 切换端点模式（Foundry v1 / Azure OpenAI Classic）并应用 `apiVersion`
 */
export function resolveProviderDef(
  def: ProviderDef,
  config?: Partial<Pick<LlmConfig, 'protocol' | 'endpointMode' | 'fields' | 'baseUrl'>>,
): ProviderDef {
  let out = def;

  if (def.protocolSelectable && config?.protocol && config.protocol !== def.protocol) {
    const patch =
      config.protocol === 'anthropic'
        ? CUSTOM_ANTHROPIC_DEFAULTS
        : config.protocol === 'gemini'
          ? CUSTOM_GEMINI_DEFAULTS
          : null;
    if (patch) out = { ...out, ...patch };
  }

  if (out.endpointModes?.length) {
    const modeId = resolveEndpointMode(out, config);
    const mode = out.endpointModes.find((m) => m.id === modeId);
    if (mode) {
      const baseQuery = mode.query ?? out.query;
      const apiVersion = config?.fields?.apiVersion?.trim();
      const query =
        mode.id === 'classic' && apiVersion
          ? { ...(baseQuery ?? {}), 'api-version': apiVersion }
          : baseQuery;
      out = {
        ...out,
        ...(mode.endpointPath !== undefined ? { endpointPath: mode.endpointPath } : {}),
        ...(query !== undefined ? { query } : {}),
        ...(mode.modelRules !== undefined ? { modelRules: mode.modelRules } : {}),
        ...(mode.modelsPath !== undefined ? { modelsPath: mode.modelsPath } : {}),
      };
    }
  }

  return out;
}

export function ruleFor(def: ProviderDef, model: string): ModelRule | null {
  return modelRule(def, model);
}

/** 有效协议：模型规则优先，缺省跟随提供商。 */
export function protocolFor(def: ProviderDef, model: string): ProtocolId {
  return modelRule(def, model)?.protocol ?? def.protocol;
}

/** 有效思考策略：网关下不同模型可能是不同形态（Claude vs GPT）。 */
export function thinkingPolicyFor(def: ProviderDef, model: string): ThinkingPolicy {
  return modelRule(def, model)?.thinking ?? def.thinking;
}
