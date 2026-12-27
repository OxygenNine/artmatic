/**
 * providers/registry.ts — 提供商注册表（**单一真源**）。
 *
 * 一份数据同时被四个消费者读：
 *   1. 浏览器里的适配器（baseUrl / 端点 / 鉴权 / 思考形态 / 模型规则）
 *   2. `vite.config.ts` 传给 `llmProxy()` 的转发白名单（`PROXY_ROUTES`）
 *   3. 设置面板与抽屉里的下拉（顺序即数组顺序）
 *   4. 单测的注册表守卫
 * 所以这里只放**纯数据与纯查询**，不许有 fetch / DOM / 计时器。
 *
 * ## 关于 `models`
 *
 * 这些是**预设**，不是白名单 —— UI 允许手填任意模型名。别名（`qwen-plus`、
 * `kimi-latest`）会随服务端前移，快照名会过期，两者都不该被当成契约。
 * 端点与差异矩阵见 `docs/provider-matrix.md`。
 *
 * **第一项是该家的默认模型**：取「最新一代里最稳的那个」，其余按发布时间倒序。
 * 快照会腐烂，所以 `models-dev.ts` 会在打开设置时把 models.dev 的实时目录并到
 * 这些预设前面（这里只是**离线兜底**）。改这里时照 `https://models.dev/api.json`
 * 抄当前 id，别凭印象写版本号。
 */

import { LlmError, type LlmConfig } from '../types';
import type { ProviderId } from './ids';
import type { ModelRule, ProviderApis, ProviderDef } from './types';

/* ---------------------------------------------------------------- 共同片段 */

const OPENAI_PATH = '/chat/completions';
const ANTHROPIC_PATH = '/messages';

/** 绝大多数国产厂商：`thinking:{type}` 开关 + `reasoning_content` 回传。 */
const toggle = (canDisable = true) =>
  ({ style: 'toggle', field: 'reasoning_content', echo: 'optional', canDisable }) as const;

const openAiCompat = {
  maxTokensField: 'max_tokens',
  streamUsage: true,
  temperature: 'send',
} as const;

/* ------------------------------------------------------------------ 注册表 */

export const PROVIDERS: readonly ProviderDef[] = [
  /* ---------------------------------------------------------------- 国内 */
  {
    id: 'deepseek',
    labelKey: 'agent.provider.deepseek',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    contextWindow: 1_000_000,
    thinking: {
      style: 'deepseek',
      field: 'reasoning_content',
      // 带 tools 时**漏传就 400**，官方硬要求。这条是整个适配层最不能简化的一项。
      echo: 'required',
      canDisable: true,
    },
    compat: openAiCompat,
    transport: { browserDirect: true, proxy: true },
    /*
     * 对话之外的四个附加 API（2026-11 核实官方文档）。目前只有这一家有：
     *   search/fetch  自研搜索引擎，按成功请求计费（5 元 / 1000 次）
     *   files         图片上传，返回 `file-api-...`，对话里用 `{type:'file'}` 引用
     *   balance       GET /user/balance
     * 判据全在数据里 —— 工具表（`toolsFor`）与 UI 都只问「这家有没有」。
     */
    apis: {
      search: { path: '/v1/tools/search' },
      fetch: { path: '/v1/tools/fetch' },
      files: { upload: '/files', maxBytes: 64 * 1024 * 1024 },
      balance: { path: '/user/balance' },
    },
  },
  {
    id: 'dashscope',
    labelKey: 'agent.provider.dashscope',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3.8-omni-flash', 'qwen3.7-plus'],
    contextWindow: 1_000_000,
    thinking: {
      style: 'budget',
      field: 'reasoning_content',
      /*
       * `preserve_thinking` 默认 false，官方对我们这种「不带回历史思维链」的用法
       * 是兼容的（文档明确：历史里没有 reasoning_content 不报错）。选择不回传：
       * 回了要把历史思考重新计费，而且 qwen3.8-max 那几个型号还强制要求完整回传，
       * 一旦切模型就会在「有时对有时错」之间摆动。
       */
      echo: 'never',
      canDisable: true,
      budgets: { low: 1_024, high: 4_096, max: 16_384 },
    },
    compat: openAiCompat,
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'zhipu',
    labelKey: 'agent.provider.zhipu',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['glm-5.3-flashx', 'glm-5.3-flash', 'glm-5.3', 'glm-5v-turbo'],
    contextWindow: 1_000_000,
    thinking: {
      style: 'toggle',
      field: 'reasoning_content',
      // 官方明确「不要在后续请求里携带 reasoning_content」。
      echo: 'never',
      canDisable: true,
    },
    compat: openAiCompat,
    // glm-5.3 / 5.3-flash 关不掉思考，传 disabled 直接 400。
    modelRules: [
      { prefix: 'glm-5.3', alwaysThinking: true },
      { prefix: 'glm-5v', contextWindow: 200_000 },
    ],
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'kimi',
    labelKey: 'agent.provider.kimi',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3', 'kimi-k2.7-code'],
    contextWindow: 1_048_576,
    thinking: toggle(),
    compat: openAiCompat,
    modelRules: [
      // K3 一代固定采样参数，传 temperature 直接 400。
      { prefix: 'kimi-k3', temperature: 'omit' },
      { prefix: 'kimi-k2', contextWindow: 262_144, temperature: 'omit' },
    ],
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'doubao',
    labelKey: 'agent.provider.doubao',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    /*
     * 方舟早期要求填**推理接入点 id**（`ep-...`），新版认模型名。两种都合法，
     * 所以这里给模型名、允许用户改填 ep id。
     */
    models: ['doubao-seed-2-1-pro-260628', 'doubao-seed-2-1-turbo-260628', 'doubao-seed-2-0-code-preview-260215'],
    contextWindow: 256_000,
    thinking: toggle(),
    compat: openAiCompat,
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'hunyuan',
    labelKey: 'agent.provider.hunyuan',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['hy4', 'hy4-preview', 'hy3'],
    contextWindow: 262_144,
    thinking: toggle(),
    compat: openAiCompat,
    modelRules: [{ prefix: 'hy4', contextWindow: 1_048_576 }],
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'qianfan',
    labelKey: 'agent.provider.qianfan',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['ernie-5.1', 'ernie-5.0', 'ernie-4.5-turbo-128k', 'ernie-4.5-turbo-vl'],
    contextWindow: 131_072,
    thinking: toggle(),
    compat: openAiCompat,
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'spark',
    labelKey: 'agent.provider.spark',
    group: 'cn',
    protocol: 'openai',
    /*
     * X2.6 一代已迁到「讯飞星辰 MaaS」平台，控制台给的 OpenAI 兼容地址就是这条
     * （`/v2` 不是版本号，是平台路径）。旧 `spark-api-open.xf-yun.com/v1` +
     * `4.0Ultra` 那一套仍然活着，老 key 可以手动改回那个 baseUrl —— 两套的模型名
     * 互不通用，所以这里只能二选一。
     */
    baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['spark-x2.6', 'spark-x2.5'],
    contextWindow: 1_000_000,
    thinking: { ...toggle(), field: 'none', echo: 'never' },
    compat: openAiCompat,
    modelRules: [{ prefix: 'spark-x2.5', contextWindow: 262_144 }],
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'stepfun',
    labelKey: 'agent.provider.stepfun',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://api.stepfun.com/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['step-5-preview', 'step-3.7-flash', 'step-3.5-flash'],
    contextWindow: 262_144,
    thinking: {
      style: 'effort',
      field: 'reasoning_content',
      echo: 'optional',
      canDisable: true,
      effortMap: { low: 'low', high: 'high', max: 'high' },
    },
    compat: openAiCompat,
    modelRules: [{ prefix: 'step-5', contextWindow: 1_000_000 }],
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'minimax',
    labelKey: 'agent.provider.minimax',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://api.minimaxi.com/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M3', 'MiniMax-M2.7'],
    contextWindow: 1_000_000,
    thinking: {
      style: 'effort',
      field: 'reasoning_content',
      echo: 'optional',
      canDisable: true,
      effortMap: { low: 'low', high: 'high', max: 'max' },
    },
    compat: { ...openAiCompat, maxTokensField: 'max_completion_tokens' },
    // M3.x 强制思考：传 disabled 回 400 "requires adaptive thinking"。
    modelRules: [
      { prefix: 'MiniMax-M3', alwaysThinking: true },
      { prefix: 'MiniMax-M2', contextWindow: 204_800 },
    ],
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'siliconflow',
    labelKey: 'agent.provider.siliconflow',
    group: 'cn',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['zai-org/GLM-5.3', 'deepseek-ai/DeepSeek-V4-Pro', 'Qwen/Qwen3.8-27B', 'moonshotai/Kimi-K3'],
    contextWindow: 262_144,
    thinking: {
      style: 'budget',
      field: 'reasoning_content',
      echo: 'never',
      canDisable: true,
      budgets: { low: 1_024, high: 4_096, max: 16_384 },
    },
    compat: openAiCompat,
    modelRules: [
      { prefix: 'zai-org/GLM-5', contextWindow: 1_048_576 },
      { prefix: 'deepseek-ai/DeepSeek-V4', contextWindow: 1_000_000 },
    ],
    transport: { browserDirect: true, proxy: true },
  },

  /* ---------------------------------------------------------------- 国外 */
  {
    id: 'openai',
    labelKey: 'agent.provider.openai',
    group: 'intl',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6'],
    contextWindow: 1_050_000,
    thinking: {
      style: 'effort',
      field: 'none',
      echo: 'never',
      canDisable: true,
      // OpenAI 没有 max 档；`off` 走「不发 reasoning_effort」（部分模型支持显式 none）。
      effortMap: { low: 'low', high: 'high', max: 'high' },
    },
    compat: openAiCompat,
    modelRules: [
      { prefix: 'gpt-6', maxTokensField: 'max_completion_tokens', temperature: 'omit' },
      { prefix: 'gpt-5', maxTokensField: 'max_completion_tokens', temperature: 'omit' },
      { prefix: 'o1', maxTokensField: 'max_completion_tokens', temperature: 'omit' },
      { prefix: 'o3', maxTokensField: 'max_completion_tokens', temperature: 'omit' },
      { prefix: 'o4', maxTokensField: 'max_completion_tokens', temperature: 'omit' },
    ],
    // 官方端点拒绝带 Origin 的请求（CORS 不开放），只能走代理。
    transport: { browserDirect: false, proxy: true },
  },
  {
    id: 'anthropic',
    labelKey: 'agent.provider.anthropic',
    group: 'intl',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    endpointPath: ANTHROPIC_PATH,
    auth: 'anthropic',
    headers: {
      'anthropic-version': '2023-06-01',
      // 没有这个头，浏览器里发出去的请求会被当成 CORS 请求拒掉。
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
    contextWindow: 1_000_000,
    thinking: {
      style: 'anthropic',
      field: 'thinking_blocks',
      // 带 signature 的 thinking / redacted_thinking 块必须原样回传，否则第二轮 400。
      echo: 'required',
      canDisable: true,
      budgets: { low: 2_048, high: 8_192, max: 24_576 },
    },
    compat: { maxTokensField: 'max_tokens', streamUsage: true, temperature: 'send' },
    // Anthropic 的 max_tokens 是必填项。
    defaultMaxTokens: 16_384,
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'gemini',
    labelKey: 'agent.provider.gemini',
    group: 'intl',
    protocol: 'gemini',
    // 走原生 v1beta 端点：thoughtSignature 回传、thinkingConfig、缓存命中与原生 /models。
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    endpointPath: '/models/{model}:streamGenerateContent',
    query: { alt: 'sse' },
    auth: { header: 'x-goog-api-key' },
    modelsPath: '/models',
    models: ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-flash-latest'],
    contextWindow: 1_048_576,
    thinking: {
      style: 'gemini',
      field: 'gemini_parts',
      echo: 'required',
      canDisable: true,
      budgets: { low: 1_024, high: 8_192, max: 24_576 },
    },
    compat: openAiCompat,
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'openrouter',
    labelKey: 'agent.provider.openrouter',
    group: 'intl',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: [
      'anthropic/claude-sonnet-5.5',
      'openai/gpt-6.1-terra',
      'google/gemini-4-argon',
      'deepseek/deepseek-v4-pro',
      'z-ai/glm-5.3',
    ],
    contextWindow: 262_144,
    thinking: {
      style: 'openrouter',
      // 新格式是 `reasoning_details[]`（带 signature / encrypted），旧字段 `reasoning` 仍在。
      field: 'reasoning_details',
      echo: 'optional',
      canDisable: true,
      effortMap: { low: 'low', high: 'high', max: 'high' },
    },
    compat: openAiCompat,
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'xai',
    labelKey: 'agent.provider.xai',
    group: 'intl',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: ['grok-4.7', 'grok-4.6', 'grok-4.5'],
    contextWindow: 500_000,
    thinking: {
      style: 'effort',
      field: 'reasoning_content',
      echo: 'optional',
      canDisable: true,
      effortMap: { low: 'low', high: 'high', max: 'high' },
    },
    compat: openAiCompat,
    transport: { browserDirect: true, proxy: true },
  },

  /* ---------------------------------------------------------------- 网关 / 云 */
  {
    id: 'azure',
    labelKey: 'agent.provider.azure',
    group: 'intl',
    protocol: 'openai',
    /*
     * Microsoft Foundry / Azure OpenAI（保留 id = 'azure' 兼容旧配置）：
     * - foundry（默认）：https://{resource}.services.ai.azure.com/openai/v1/...
     *   Claude 模型自动走 /anthropic/v1/messages（Anthropic 协议 + x-api-key）。
     * - classic：https://{resource}.openai.azure.com/openai/deployments/{model}/chat/completions?api-version=...
     */
    baseUrl: '',
    baseUrlRequired: true,
    endpointPath: '/openai/v1/chat/completions',
    modelsPath: '/openai/v1/models',
    defaultEndpointMode: 'foundry',
    endpointFields: [
      { key: 'resourceName', labelKey: 'agent.field.azureResource', placeholder: 'my-foundry-resource', required: true },
      { key: 'apiVersion', labelKey: 'agent.field.azureApiVersion', placeholder: '2024-10-21', defaultValue: '2024-10-21', modes: ['classic'] },
    ],
    endpointModes: [
      {
        id: 'foundry',
        labelKey: 'agent.mode.azureFoundry',
        endpointPath: '/openai/v1/chat/completions',
        query: {},
        modelsPath: '/openai/v1/models',
        modelRules: [
          {
            prefix: 'claude-',
            protocol: 'anthropic',
            endpointPath: '/anthropic/v1/messages',
            auth: 'anthropic',
            headers: {
              'anthropic-version': '2023-06-01',
              'anthropic-dangerous-direct-browser-access': 'true',
            },
            contextWindow: 1_000_000,
            thinking: {
              style: 'anthropic',
              field: 'thinking_blocks',
              echo: 'required',
              canDisable: true,
              budgets: { low: 2_048, high: 8_192, max: 24_576 },
            },
          },
          {
            prefix: 'anthropic/',
            stripPrefix: true,
            protocol: 'anthropic',
            endpointPath: '/anthropic/v1/messages',
            auth: 'anthropic',
            headers: {
              'anthropic-version': '2023-06-01',
              'anthropic-dangerous-direct-browser-access': 'true',
            },
            contextWindow: 1_000_000,
            thinking: {
              style: 'anthropic',
              field: 'thinking_blocks',
              echo: 'required',
              canDisable: true,
              budgets: { low: 2_048, high: 8_192, max: 24_576 },
            },
          },
          { prefix: 'gpt-4', maxTokensField: 'max_tokens' },
          { prefix: 'gpt-6', temperature: 'omit' },
          { prefix: 'o1', temperature: 'omit' },
          { prefix: 'o3', temperature: 'omit' },
          { prefix: 'o4', temperature: 'omit' },
        ],
      },
      {
        id: 'classic',
        labelKey: 'agent.mode.azureClassic',
        endpointPath: '/openai/deployments/{model}/chat/completions',
        query: { 'api-version': '2024-10-21' },
        modelsPath: '/openai/models',
        modelRules: [
          { prefix: 'gpt-4', maxTokensField: 'max_tokens' },
          { prefix: 'gpt-6', temperature: 'omit' },
          { prefix: 'o1', temperature: 'omit' },
          { prefix: 'o3', temperature: 'omit' },
          { prefix: 'o4', temperature: 'omit' },
        ],
      },
    ],
    // Azure / Foundry OpenAI 默认使用 `api-key` 头。
    auth: { header: 'api-key' },
    models: ['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6'],
    contextWindow: 1_050_000,
    defaultMaxTokens: 16_384,
    thinking: {
      style: 'effort',
      field: 'none',
      echo: 'never',
      canDisable: true,
      effortMap: { low: 'low', high: 'high', max: 'high' },
    },
    compat: { maxTokensField: 'max_completion_tokens' },
    modelRules: [
      { prefix: 'gpt-4', maxTokensField: 'max_tokens' },
      { prefix: 'gpt-6', temperature: 'omit' },
      { prefix: 'o1', temperature: 'omit' },
      { prefix: 'o3', temperature: 'omit' },
      { prefix: 'o4', temperature: 'omit' },
    ],
    // 资源域名的 CORS 受限于配置；代理侧已施加 Azure 域名白名单。
    transport: { browserDirect: true, proxy: true },
  },
  {
    id: 'cloudflare',
    labelKey: 'agent.provider.cloudflare',
    group: 'intl',
    /*
     * Cloudflare AI Gateway：一个 baseUrl 下按路径前缀分多条上游通道。
     * `accountId` + `gatewayId` 自动拼接 `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>`。
     * 支持双凭证：网关 Token（`cf-aig-authorization`）与可选上游 Key（按有效协议派发头名）。
     */
    baseUrl: '',
    baseUrlRequired: true,
    protocol: 'openai',
    endpointPath: '/compat/chat/completions',
    modelsPath: '/compat/models',
    keyLabelKey: 'agent.field.cfToken',
    keyOptional: true,
    endpointFields: [
      { key: 'accountId', labelKey: 'agent.field.cfAccountId', placeholder: '0123456789abcdef...', required: true },
      { key: 'gatewayId', labelKey: 'agent.field.cfGatewayId', placeholder: 'my-gateway', required: true },
      { key: 'upstreamApiKey', labelKey: 'agent.field.upstreamApiKey', placeholder: 'sk-… / AIza…', secret: true },
    ],
    // 网关自身用 `cf-aig-authorization`，上游 key 可由控制台托管（BYOK）或通过 `upstreamApiKey` 透传。
    auth: { header: 'cf-aig-authorization', scheme: 'bearer' },
    // 未提供 upstreamApiKey 时掐掉默认 Authorization，避免误把网关 Token 当成上游 Key。
    headers: { Authorization: null },
    models: [
      'anthropic/claude-fable-5-2',
      'openai/gpt-6.1-terra',
      'google-ai-studio/gemini-4-argon',
      'workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017',
    ],
    contextWindow: 262_144,
    // Claude 的 max_tokens 必填且必须大于 thinking 预算（high 档 8192）。
    defaultMaxTokens: 16_384,
    thinking: {
      style: 'effort',
      field: 'reasoning_content',
      echo: 'never',
      canDisable: true,
      effortMap: { low: 'low', high: 'high', max: 'high' },
    },
    modelRules: [
      {
        prefix: 'anthropic/',
        protocol: 'anthropic',
        pathPrefix: '/anthropic/v1',
        endpointPath: '/messages',
        headers: {
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        contextWindow: 1_000_000,
        // 走真 Anthropic 协议：thinking 块带 signature，必须原样回传。
        thinking: {
          style: 'anthropic',
          field: 'thinking_blocks',
          echo: 'required',
          canDisable: true,
          budgets: { low: 2_048, high: 8_192, max: 24_576 },
        },
      },
      {
        prefix: 'google-ai-studio/',
        stripPrefix: true,
        protocol: 'gemini',
        pathPrefix: '/google-ai-studio/v1beta',
        endpointPath: '/models/{model}:streamGenerateContent',
        query: { alt: 'sse' },
        contextWindow: 1_048_576,
        thinking: {
          style: 'gemini',
          field: 'gemini_parts',
          echo: 'required',
          canDisable: true,
          budgets: { low: 1_024, high: 8_192, max: 24_576 },
        },
      },
      {
        prefix: 'openai/',
        pathPrefix: '/openai/v1',
        endpointPath: '/chat/completions',
        contextWindow: 1_050_000,
      },
      { prefix: 'workers-ai/', contextWindow: 1_048_576, endpointPath: '/compat/chat/completions' },
    ],
    // 代理侧已限制为 gateway.ai.cloudflare.com。
    transport: { browserDirect: true, proxy: true },
  },

  /* ---------------------------------------------------------------- 兜底 */
  {
    id: 'custom',
    labelKey: 'agent.provider.custom',
    group: 'custom',
    protocol: 'openai',
    protocolSelectable: true,
    // 用户必须自己填 baseUrl（设置里空值时也能用，请求会明确报「未填端点」）。
    baseUrl: '',
    baseUrlRequired: true,
    endpointPath: OPENAI_PATH,
    auth: 'bearer',
    models: [],
    contextWindow: 128_000,
    thinking: {
      style: 'effort',
      // OpenAI 兼容服务的思维链字段不统一，三者都读。
      field: 'reasoning_content',
      echo: 'optional',
      canDisable: true,
      effortMap: { low: 'low', high: 'high', max: 'high' },
    },
    compat: openAiCompat,
    /*
     * 端点由用户填，所以转发目标也由请求带过去（`x-artmatic-upstream`）——
     * 代理只对 `custom`（以及带域名白名单的 `azure` / `cloudflare`）认这个头。
     */
    transport: { browserDirect: true, proxy: true },
  },
];

/* ------------------------------------------------------------------ 查询 */

export const DEFAULT_PROVIDER_ID: ProviderId = 'deepseek';

export const PROVIDER_BY_ID: ReadonlyMap<string, ProviderDef> = new Map(
  PROVIDERS.map((p) => [p.id, p]),
);

/**
 * 代理转发白名单：id → 上游 origin。
 *
 * 由注册表**派生**而不是手写第二份 —— 手写的那份一定会在加第 17 家时漏掉，
 * 而漏掉的表现是「这家在 dev 里就是连不上」，且错误信息是 404 而不是人话。
 *
 * **只收有固定端点的那些**：`custom` 的 baseUrl 是用户填的，进不了这张表 ——
 * 它走的是请求头（`x-artmatic-upstream`，见 `scripts/llm-proxy.mjs`）。
 */
export const PROXY_ROUTES: Readonly<Record<string, string>> = Object.fromEntries(
  PROVIDERS.filter((p) => p.transport.proxy && p.baseUrl).map((p) => [p.id, p.baseUrl]),
);

/** 未知 id 不该静默回落到 DeepSeek —— 那会让「配置没生效」看起来像「模型答得不对」。 */
export function providerOf(id: string): ProviderDef {
  const def = PROVIDER_BY_ID.get(id);
  if (!def) throw new LlmError('unsupported', `unknown provider: ${id}`);
  return def;
}

/** 按 `prefix` 最长匹配取模型规则；没有匹配返回 `null`。 */
export function modelRule(def: ProviderDef, model: string): ModelRule | null {
  let best: ModelRule | null = null;
  for (const rule of def.modelRules ?? []) {
    if (!model.startsWith(rule.prefix)) continue;
    if (!best || rule.prefix.length > best.prefix.length) best = rule;
  }
  return best;
}

/** 这个 (provider, model) 组合的有效上下文窗口。 */
export function contextLimitOf(config: Pick<LlmConfig, 'providerId' | 'model'>): number {
  const def = PROVIDER_BY_ID.get(config.providerId);
  if (!def) return 128_000;
  return modelRule(def, config.model)?.contextWindow ?? def.contextWindow;
}

/** 这个组合能不能收图片。 */
export function supportsImages(config: Pick<LlmConfig, 'providerId' | 'model'>): boolean {
  const def = PROVIDER_BY_ID.get(config.providerId);
  if (!def) return false;
  return modelRule(def, config.model)?.noImages !== true;
}

/**
 * 对话之外的附加 API（搜索 / 抓取 / 文件 / 余额）。
 *
 * 未知 id 返回空对象而不是抛：这些能力是**可选**的，没有就是没有，
 * 让调用方按 `undefined` 判空 —— 抛异常会让「换了一家」变成面板打不开。
 */
export function apisOf(providerId: string): ProviderApis {
  return PROVIDER_BY_ID.get(providerId)?.apis ?? {};
}
