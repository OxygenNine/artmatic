/**
 * providers/types.ts — 提供商描述的结构。
 *
 * 设计判据只有一条：**凡是「同一家不同模型行为不同」的，都必须落在 `ModelRule`
 * 里，不能落在 `ProviderDef` 上。** 智谱既有能关思考的 glm-4.x，也有关不掉的
 * glm-5.3；OpenAI 既有能用 `max_tokens` 的老模型，也有只认 `max_completion_tokens`
 * 的推理模型。把它们写进 provider 级字段，换模型时就必然错。
 */

import type { MessageKey } from '../../../i18n/locales';
import type { ReasoningEffort } from '../types';
import type { ProviderId } from './ids';

export type ProtocolId = 'openai' | 'anthropic' | 'gemini';

/**
 * 思考开关的原生形态。响应里读哪个字段是另一件事（`field`），两者刻意分开：
 * 豆包用 `thinking.type` 开、回 `reasoning_content`；OpenRouter 用 `reasoning.effort`
 * 开、回 `reasoning_details`。
 */
export type ReasoningStyle =
  /** `thinking:{type}` + `reasoning_effort:'low'|'high'|'max'`（DeepSeek） */
  | 'deepseek'
  /** 只有 `thinking:{type:'enabled'|'disabled'}`（智谱 / 豆包 / Kimi） */
  | 'toggle'
  /** `enable_thinking:bool` + `thinking_budget:int`（通义千问 / 硅基流动） */
  | 'budget'
  /** `reasoning_effort:'low'|'medium'|'high'`（OpenAI / Gemini / xAI / MiniMax） */
  | 'effort'
  /** `reasoning:{effort}`（OpenRouter） */
  | 'openrouter'
  /** `thinking:{type:'enabled',budget_tokens:N}`（Anthropic） */
  | 'anthropic'
  /** `generationConfig.thinkingConfig`（Gemini 原生） */
  | 'gemini';

/** 响应里思维链所在的位置。 */
export type ReasoningField =
  | 'reasoning_content'
  | 'reasoning'
  | 'reasoning_details'
  | 'thinking_blocks'
  | 'gemini_parts'
  | 'none';

/**
 * 下一轮请求要不要把思维链带回去。
 *
 *   required  DeepSeek（带 tools 时漏传 = 400）、Anthropic（signature 必须原样）
 *   optional  有就带（豆包 / Kimi / OpenRouter 的 `reasoning_details`）
 *   never     完全删掉（智谱官方明确不回传；OpenAI chat completions 不认这个字段）
 */
export type EchoPolicy = 'required' | 'optional' | 'never';

/**
 * 请求体的**形状差异**（与「这一家是谁」无关，与「这个端点认什么」有关）。
 *
 * 这些键的存在理由和 `thinking.style` 一样：它们不是能力，是**方言**。
 * 默认值取「标准 OpenAI」，偏离标准的才显式声明；`compat.ts` 负责把
 * 自动嗅探（用户自填端点时）与显式数据（注册表 / `ModelRule`）合并成一份。
 */
export interface Compat {
  /** 输出上限写进哪个字段。 */
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  /** 服务端不支持 `stream_options` 时会 400（不是忽略）。 */
  streamUsage: boolean;
  /** 是否接受 `reasoning_effort` / 思考强度；`false` 只发开关键。 */
  supportsReasoningEffort: boolean;
  /** `role:'tool'` 消息必须带 `name`（部分兼容实现硬要求）。 */
  requiresToolResultName: boolean;
  /** tool 结果之后必须隔一条 assistant 才能接 user（少数兼容层）。 */
  requiresAssistantAfterToolResult: boolean;
  /** 采样温度：原样发 / 不发（推理模型只接受默认值）/ 固定 1。 */
  temperature: 'send' | 'omit' | 'one';
}

/** 注册表与 `ModelRule` 里只写差异，缺的键由 `compat.ts` 补默认值。 */
export type CompatOverrides = Partial<Compat>;

/**
 * 鉴权形态。`bearer` = `Authorization: Bearer <key>`；`anthropic` = `x-api-key`；
 * 对象形态给「自家头名」的端点（Azure 的 `api-key`、Cloudflare 网关的
 * `cf-aig-authorization`）。**不要**为某一家往适配器里加分支。
 */
export type AuthSpec =
  | 'bearer'
  | 'anthropic'
  | { readonly header: string; readonly scheme?: 'bearer' | 'raw' };

/** 模型级的例外。按 `prefix` 最长匹配，`registry.modelRule()` 负责查。 */
export interface ModelRule {
  /** 模型 id 前缀（大小写敏感）。空串 = 该 provider 的兜底规则。 */
  prefix: string;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  /** 这一条规则走哪个协议（网关按模型前缀分流）。缺省 = `provider.protocol`。 */
  protocol?: ProtocolId;
  /** 端点路径前缀（网关的每协议子路径，如 `/anthropic/v1`）。 */
  pathPrefix?: string;
  /** 完整端点路径覆盖，可含 `{model}` 占位符。 */
  endpointPath?: string;
  /** 替换 `{model}` 前是否剥掉 `prefix`（如 Cloudflare 的 `google-ai-studio/`）。 */
  stripPrefix?: boolean;
  /** 覆盖鉴权形态（如 Foundry 下 `claude-*` 走 Anthropic `x-api-key`）。 */
  auth?: AuthSpec;
  /** 附加 / 覆盖查询串（如 Gemini 原生的 `alt=sse`）。 */
  query?: Readonly<Record<string, string>>;
  /** 覆盖思考策略（同一个网关下 Claude 与 GPT 的形态不同）。 */
  thinking?: ThinkingPolicy;
  /** 该模型独有的静态请求参数（厂商参数的数据化出口）。 */
  body?: Readonly<Record<string, unknown>>;
  /** 追加 / 覆盖头部；`null` = 删掉同名的默认头。 */
  headers?: Readonly<Record<string, string | null>>;
  /** 覆盖 `Compat`。 */
  compat?: CompatOverrides;
  /**
   * 采样温度。
   *   send 原样发（默认）
   *   omit 不发（推理模型只接受默认值）
   *   one  发 1
   */
  temperature?: 'send' | 'omit' | 'one';
  /** 该模型拒绝 `thinking:{type:'disabled'}`，传了直接 400。 */
  alwaysThinking?: boolean;
  /** 覆盖 provider 的上下文窗口（同家不同模型差一个数量级）。 */
  contextWindow?: number;
  /** 该模型不收图片。为 true 时 session 跳过截图注入，避免「凭空描述画面」。 */
  noImages?: boolean;
}

export interface ThinkingPolicy {
  style: ReasoningStyle;
  field: ReasoningField;
  echo: EchoPolicy;
  /** 默认能否关掉思考。模型级例外走 `ModelRule.alwaysThinking`。 */
  canDisable: boolean;
  /** UI 档位 → 原生值。缺省恒等。 */
  effortMap?: Partial<Record<Exclude<ReasoningEffort, 'off'>, string>>;
  /** 档位 → token 预算（`budget` / `anthropic` 用）。 */
  budgets?: Partial<Record<Exclude<ReasoningEffort, 'off'>, number>>;
}

/**
 * 对话**之外**的厂商 API：网页搜索 / 网页抓取 / 文件上传 / 账户余额。
 *
 * 这些端点与 `/chat/completions` 是两个东西（自己的路径、自己的限额、有的还自己的
 * 计费单位），但它们和方言一样是**数据**：
 *
 *   - 不支持的那一家就不写这个字段，能力查询据此返回 null，工具表据此过滤
 *     （`tools.ts::toolsFor`）—— 适配器与 session 里**都不许**出现
 *     `providerId === 'deepseek'`。
 *   - 路径是**绝对路径**（如 `/v1/tools/search`），不是相对 baseUrl 的尾巴：
 *     搜索在 `/v1` 下、对话在根下，相对写法会拼出 `/v1/chat/completions` 这类错端点。
 */
export interface ProviderApis {
  /** 网页搜索：`POST {base}{search}` → `{results[]}`。 */
  search?: { path: string };
  /** 网页抓取：`POST {base}{fetch}` → `{title, content}`（Markdown 正文）。 */
  fetch?: { path: string };
  /**
   * 文件上传：`POST {base}{upload}`（multipart）→ `{id}`。
   * 有了它，图片就能以 `{type:'file', file_id}` 进对话 —— 请求体里只留 id，
   * 不再把 base64 背着走（见 `llm/files.ts`）。
   */
  files?: { upload: string; /** 单文件上限（字节），运行时本地先挡一道。 */ maxBytes?: number };
  /** 账户余额：`GET {base}{path}`。 */
  balance?: { path: string };
}

export interface TransportPolicy {
  /**
   * **先试直连**，在收到第一个字节之前失败才退化到 `/__llm`。
   * `false` = 官方明确拒绝带 `Origin` 的请求（目前只有 OpenAI），只走代理。
   */
  browserDirect: boolean;
  /** 允许经 `/__llm/<id>/...` 转发。`custom` 也开了：目标由请求头带给代理。 */
  proxy: boolean;
}

/** 声明式结构化端点字段（Cloudflare Account/Gateway ID、Azure Resource Name 等）。 */
export interface EndpointFieldDef {
  key: string;
  labelKey: MessageKey;
  placeholder: string;
  required?: boolean;
  defaultValue?: string;
  /** 敏感凭证（`sessionOnly` 落盘时一并剥离，UI 使用密码框）。 */
  secret?: boolean;
  /** 仅在这些 `endpointModes` 下显示；省略 = 所有模式均显示。 */
  modes?: readonly string[];
}

/** 声明式端点模式（Microsoft Foundry v1 / Azure OpenAI 经典部署）。 */
export interface EndpointModeDef {
  id: string;
  labelKey: MessageKey;
  endpointPath?: string;
  query?: Readonly<Record<string, string>>;
  modelRules?: readonly ModelRule[];
  modelsPath?: string;
}

export interface ProviderDef {
  id: ProviderId;
  /** i18n 键 `agent.provider.<id>`（品牌名进语言表，`src/` 不许有中文）。 */
  labelKey: MessageKey;
  group: 'cn' | 'intl' | 'custom';
  protocol: ProtocolId;
  /** 允许用户在「访问」页切换协议（目前只有 `custom`）。 */
  protocolSelectable?: boolean;
  /** 不带尾斜杠、不含端点路径。 */
  baseUrl: string;
  /** `/chat/completions`、`/messages` 或 `/models/{model}:streamGenerateContent`。 */
  endpointPath: string;
  auth: AuthSpec;
  /** 主密钥输入标签（缺省 = `agent.key`）。 */
  keyLabelKey?: MessageKey;
  /** 主密钥可留空（如 Cloudflare 仅填上游 Key 而不使用网关 Token）。 */
  keyOptional?: boolean;
  /** 协议固定头（不含鉴权）。值为 `null` 时**删掉**同名默认头。 */
  headers?: Readonly<Record<string, string | null>>;
  /** 固定查询串（Azure 的 `api-version`、Gemini 的 `alt=sse`）。 */
  query?: Readonly<Record<string, string>>;
  /** 模型列表探测端点路径（缺省 `/models`）。 */
  modelsPath?: string;
  /** 结构化端点/凭证字段（用于自动拼接 `baseUrl`）。 */
  endpointFields?: readonly EndpointFieldDef[];
  /** 可选端点模式（如 Foundry v1 / Azure Classic）。 */
  endpointModes?: readonly EndpointModeDef[];
  defaultEndpointMode?: string;
  /** 请求体方言。与 `ModelRule.compat` 合并，后者优先。 */
  compat?: CompatOverrides;
  /** 这一家的固定请求参数（合并顺序在 thinking 之后，可被模型规则覆盖）。 */
  body?: Readonly<Record<string, unknown>>;
  /** 对话之外的附加 API（搜索 / 抓取 / 文件 / 余额）。没有 = 这家没有。 */
  apis?: ProviderApis;
  /** `baseUrl` 必须由用户填（Azure / 自建网关）。 */
  baseUrlRequired?: boolean;
  /** 必填输出上限的默认值（Anthropic）；缺省 = 只在用户设置时才发。 */
  defaultMaxTokens?: number;
  /**
   * 预设模型，**第一项是该家的默认**。可以是别名（`qwen-plus` 这类会随服务端前移）。
   * 值会腐烂 —— 所以 UI 里模型名必须可手填，预设只是省打字。
   */
  models: readonly string[];
  /**
   * 默认上下文窗口（token）。取**保守下界**：宁可早一点压缩，也不要在跑到一半时
   * 400（现有 400 自愈会清空历史，用户看到的是「聊着聊着失忆了」）。
   */
  contextWindow: number;
  thinking: ThinkingPolicy;
  transport: TransportPolicy;
  modelRules?: readonly ModelRule[];
}
