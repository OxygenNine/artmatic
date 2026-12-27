/**
 * llm/types.ts — 模型层的线格式与事件类型。
 *
 * @remarks
 *
 * ## 为什么历史消息继续用 OpenAI 形状
 *
 * `WireMessage`（`role` / `content` / `tool_calls` / `tool_call_id`）是**内部表示**，
 * 不是「我们只支持 OpenAI」。选它当历史格式的理由：
 *
 *   1. `trimMessages` / `recentTail` / `estimateMessagesTokens` 全靠 `role` 与
 *      `tool_call_id` 的邻接关系判断「哪里能切」，换一套中性模型要把这些纯函数
 *      连同 5 条单测一起重写，收益只是「看起来更抽象」。
 *   2. `role:'tool'` 是无损表示。Anthropic 的「tool_result 塞进 user content」
 *      是**确定性折叠**，出站时做一次就够，不需要在历史里长期维持两套形状。
 *   3. DeepSeek 的请求体可以做到**逐字节不变**（`tests/unit/fixtures/
 *      deepseek-request.golden.json` 钉着），因为 OpenAI 序列化器对没有内部字段的
 *      消息是恒等映射。换成中性模型后这个锚点就没了。
 *
 * 代价：`WireMessage` 从此有**内部字段**（`providerMeta`），任何代码都不许直接
 * `JSON.stringify(messages)` 上线，必须走 `protocol/` 的适配器。
 *
 * 一条硬约束（来自官方文档）：**Chat Completions 下图片只能出现在 `user`
 * 消息里**。工具结果（`role:'tool'`）只能带文本，所以截图要在工具轮结束后
 * 以一条 user 消息注入 —— 见 `session.ts`。
 */

import type { ToolSource } from '../types';
import type { AskQuestion } from '../ask-user';

/* ------------------------------------------------------------------ 配置 */

/**
 * 思考强度（界面上的四档）。
 *
 * 这是**UI 词汇**，不是任何一家的原生参数：`off` 在 DeepSeek 是
 * `thinking:{type:'disabled'}`，在 OpenAI 是「干脆不发 `reasoning_effort`」，
 * 在 Anthropic 是不发 `thinking`。翻译全部发生在
 * `providers/reasoning.ts::thinkingParamsFor` —— 那是唯一一处。
 */
export type ReasoningEffort = 'off' | 'low' | 'high' | 'max';

export interface LlmConfig {
  /** 注册表里的 provider id（决定端点、鉴权、思考形态、代理路由）。 */
  providerId: string;
  /** 有效 baseUrl（不带 `/chat/completions`）。自定义服务商时由用户填。 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 可选协议覆写（仅 `protocolSelectable` 的提供商生效，如 `custom`）。 */
  protocol?: 'openai' | 'anthropic' | 'gemini';
  /** 可选端点模式（如 `azure` 的 `foundry` / `classic`）。 */
  endpointMode?: string;
  /** 结构化端点/凭证附加字段（如 `accountId` / `gatewayId` / `upstreamApiKey` / `resourceName` / `apiVersion`）。 */
  fields?: Readonly<Record<string, string>>;
  /** 采样温度。部分推理模型会忽略或拒绝（见 `ModelRule.temperature`）。 */
  temperature: number;
  /** 输出上限。省略 = 服务端默认（Anthropic 例外：它是必填项）。 */
  maxTokens?: number;
  /** 思考强度。**原生参数**，不是提示词 —— 见 `providers/reasoning.ts`。 */
  effort: ReasoningEffort;
  /**
   * 请求级的额外请求体参数（厂商独有字段的逃生舱）。
   *
   * 合并顺序：`ProviderDef.body` → `ModelRule.body` → 这里，后者覆盖前者。
   * 不要用它绕开 `compat`：能声明成方言的（字段名、开关）属于注册表，
   * 这里只放「一次性 / 试验性的参数」（`top_k`、`min_p`、网关路由偏好）。
   */
  extraBody?: Record<string, unknown>;
  /**
   * 直连失败时的同源兜底路径。`null` = 不兜底。
   *
   * 由 `vite.config.ts` 的 `llmProxy()` 中间件提供（dev 与 preview 都注册），
   * 实际路径是 `<proxyPath>/<providerId>/<端点>`。
   */
  proxyPath: string | null;
}

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  providerId: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  apiKey: '',
  model: 'deepseek-flash',
  temperature: 0.3,
  effort: 'high',
  proxyPath: '/__llm',
};

/* ---------------------------------------------------------------- 线格式 */

export type WirePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }
  /**
   * Files API 上传后的引用（DeepSeek `/files`）。
   *
   * 与 `image_url` 的区别不在语义而在**请求体大小**：base64 内联一张截图是
   * 1–3 MB，`file_id` 是 40 字节。同一张图按 token 算是一样的（约 1024），
   * 按字节算差五个数量级 —— 而服务端卡的是字节（见 `body-budget.ts`）。
   * 只有声明了 `apis.files` 的提供商收这个块，其余在序列化时降级成占位文字。
   */
  | { type: 'file'; file_id: string; filename?: string };

export interface WireToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/**
 * 不透明载荷：协议要求**原样回传**、但我们不该解释的东西。
 *
 *   anthropic-blocks     Anthropic 的 thinking / redacted_thinking 块。
 *                        `signature` 是密码学校验，改一个字节下一轮就 400；
 *                        `redacted_thinking` 连 `signature` 都没有，只有 `data`。
 *   openrouter-details   OpenRouter 的 `reasoning_details[]`（带 format / index / signature）。
 *
 * 存进历史、出站时由适配器决定用不用。**session 只写不读**。
 */
export type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown };

/** Gemini 原生 `Content.parts` 片段（原样保留 `thought` 与 `thoughtSignature`）。 */
export type GeminiPart =
  | { text: string; thought?: boolean; thoughtSignature?: string }
  | { inlineData: { mimeType: string; data: string } }
  | { fileData: { fileUri: string; mimeType?: string } }
  | { functionCall: { id?: string; name: string; args: Record<string, unknown> }; thoughtSignature?: string }
  | { functionResponse: { id?: string; name: string; response: Record<string, unknown> } }
  | { thoughtSignature: string };

export type ReasoningRaw =
  | { kind: 'anthropic-blocks'; blocks: AnthropicBlock[] }
  | { kind: 'openrouter-details'; details: unknown[] }
  | { kind: 'gemini-parts'; parts: GeminiPart[] };

/** 挂在消息上的内部元数据。**任何序列化器都必须剥掉它**。 */
export interface WireProviderMeta {
  /** 产出这条消息的 provider。切家之后旧载荷不该被回传给新家。 */
  providerId: string;
  reasoning?: ReasoningRaw;
}

export interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | WirePart[] | null;
  tool_calls?: WireToolCall[];
  tool_call_id?: string;
  /**
   * 思维链**文本**。带 `tools` 请求时 DeepSeek 要求每一轮都回传（漏传 = 400），
   * 所以 session 无条件写；至于发不发，由适配器按 provider 的 `echo` 策略决定。
   */
  reasoning_content?: string;
  /** 部分兼容服务要求 tool 消息带函数名；DeepSeek 不要求，带上无害。 */
  name?: string;
  /** 内部字段，见 `WireProviderMeta`。**不上线**。 */
  providerMeta?: WireProviderMeta;
}

/**
 * 服务端 usage。**各家口径不同，字段也不统一** —— 归一化在 `usage.ts`。
 *
 * 三种家族（2026-10 实测文档）：
 *   DeepSeek         `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`（prompt_tokens = 两者之和）
 *   OpenAI 兼容家族  `prompt_tokens_details.cached_tokens`（智谱 / Kimi / 阿里 / OpenRouter）；
 *                    阿里部分模型（新加坡地域）把 `cached_tokens` 放在顶层
 *   Anthropic        `cache_read_input_tokens` / `cache_creation_input_tokens`，
 *                    且 `input_tokens` **不含**这两者
 *
 * 没上报缓存的实现这些字段一个都没有 —— 那时**不显示命中率**，而不是显示 0%。
 */
export interface LlmUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  /** DeepSeek：命中 / 未命中。 */
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  /** OpenAI 兼容家族的嵌套口径（部分实现还带缓存写入数）。 */
  prompt_tokens_details?: {
    cached_tokens?: number;
    cache_write_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  /** 少数实现（阿里部分模型 / 地域）把命中数放在顶层。 */
  cached_tokens?: number;
  /** Anthropic：不含缓存读写的输入、以及缓存读 / 写。 */
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
}

/**
 * 一条「插话」：模型正在干活时用户发来的内容。
 *
 * 它不进历史里的旧位置，而是在**下一次模型调用之前**追加成一条 user 消息 ——
 * 见 `session.ts` 的 `drainInterjections`。
 */
export interface InterjectionInput {
  text: string;
  images?: { base64: string; mimeType: string }[];
  /** 用户在斜杠菜单里点名、且这一条插话要带上的技能名。 */
  skills?: string[];
}

/**
 * Files API 上传后的引用（落进会话历史用）。
 *
 * 存的是 `file_id` 而不是 base64：一张 640px 截图 base64 之后 1–3 MB，而会话
 * 记录每条上限 20k 字符 —— 存图会把工程目录撑成几十 MB，而 `file_id` 只有 40 字节，
 * 恢复会话时还能按 id 重新指向同一张图。
 * `expiresAt` 是毫秒时间戳（`null` = 官方没给有效期），过期后恢复时丢弃这个引用。
 */
export interface StoredFile {
  fileId: string;
  mimeType: string;
  caption?: string;
  expiresAt: number | null;
}

export interface ToolCallResult {
  id: string;
  name: string;
  /** 原始 JSON 字符串（由模型生成，可能不合法）。 */
  arguments: string;
}

export interface ChatResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCallResult[];
  usage: LlmUsage | null;
  finishReason: string | null;
  /** 需要原样回传的不透明载荷（Anthropic 块 / OpenRouter details）。 */
  reasoningRaw?: ReasoningRaw;
  /**
   * 这次请求为了压回字节预算，把多少张旧的内联截图换成了占位文字。
   * 会话层据此提示一次 —— 静默丢弃画面的后果是模型"记得自己截过图"却看不到。
   */
  omittedImages?: number;
}

/* ------------------------------------------------------------------ 错误 */

export type LlmErrorCode =
  | 'no-key'
  | 'auth'
  | 'balance'
  | 'rate-limit'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'bad-response'
  | 'server'
  /** 传输路径不可用（例如 provider 禁止浏览器直连、又没配代理）。 */
  | 'transport'
  /** 上下文超限：要**压缩**，不能像普通 400 那样清空历史。 */
  | 'context'
  /** 这个 provider / 模型组合不支持当前操作。 */
  | 'unsupported';

export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    message: string,
    readonly status?: number,
    readonly detail?: string,
    /**
     * `timeout` 专用：是**哪一份静默预算**判死的（毫秒）。
     *
     * 上游自报的 408 / 504 也是 `timeout`，但它跟本地的静默阈值无关，所以缺席 ——
     * 面板据此分成两句话，否则「网关超时」会被说成「模型 5 分钟没响应」。
     */
    readonly timeoutMs?: number,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

/**
 * 一次断线重连的通知。由传输层发出，会话层把它转成一条 `notice` ——
 * 静默重试的后果是用户以为界面卡死了。
 *
 * 重连期间**没有**任何新请求进历史：重发的是同一份请求体，见
 * `transport.ts::streamChat` 里那句 `JSON.stringify`。
 */
export interface RetryInfo {
  /** 第几次重连（从 1 起 —— 首发不在计数里）。 */
  retry: number;
  /** 最多重连几次。 */
  of: number;
  /** 这次等多久再发（毫秒）。 */
  delayMs: number;
  /** 上一把失败的原因（`network` / `server`）。 */
  code?: LlmErrorCode;
}

/* ------------------------------------------------------------------ 事件 */

export type AgentStatus =
  | 'idle'
  | 'thinking'
  | 'tool'
  | 'awaiting-approval'
  | 'awaiting-user'
  /**
   * 挂起：任务还在，但当前工程不是它的宿主（用户切到了另一份工程选项卡）。
   * 见 `suspend-gate.ts` —— 切回来会自己接着跑，不需要用户重发。
   */
  | 'suspended'
  | 'error';

/**
 * 缓存账本：一轮里**所有请求**的输入 token 与命中 token 之和。
 *
 * 单次请求的命中率会误导人：工具循环里第一步几乎必然 0%（它是最长的前缀，
 * 第一次见），后几步接近 100%。用户关心的是「这一轮我少付了多少」。
 */
export interface CacheStats {
  /** 命中（按折扣价计费）的输入 token。 */
  hit: number;
  /** 未命中（按原价计费）的输入 token。 */
  newTokens: number;
  /** 输入 token 总数 = hit + newTokens。 */
  total: number;
  /** 缓存写入 token（Anthropic / Kimi 会单独计费）。 */
  writes: number;
  /** 命中率 0–1。 */
  rate: number;
}

/**
 * 一轮的估算费用（元 / 美元，取决于价目表的币种）。
 *
 * 只是**估算**：以服务端上报的 token 数乘官方价目表，加上搜索 / 抓取的按次
 * 计费，不含赠送额度的抵扣顺序。绝对值不必精确到分，它的用途是让用户
 * 在「多聊十轮」和「多付几毛」之间有个数。
 */
export interface TurnCost {
  currency: string;
  /** 输入合计（命中 + 未命中）。 */
  input: number;
  output: number;
  /** 搜索 / 抓取的按次计费金额（与 token 费用分列，已计入 total）。 */
  perRequest: number;
  total: number;
  /** 按哪个时段算的价（谷价 = 峰价的一半）。 */
  peak: boolean;
  hit: number;
  miss: number;
  out: number;
}

export interface ToolCallEvent {
  kind: 'tool';
  /** 工具调用 id（同一个 call 的 running / done 两条事件用它配对）。 */
  callId: string;
  name: string;
  args: unknown;
  status: 'running' | 'ok' | 'error';
  /** 结果文本（已截断）。 */
  text?: string;
  code?: string;
  ms?: number;
  /** 产出这次调用的模型步消耗的输出 token（详细模式显示）。 */
  tokens?: number;
  /** 联网检索的出处（面板上那张「来源」列表，见 `ToolOutcome.sources`）。 */
  sources?: ToolSource[];
}

export type SessionEvent =
  | { kind: 'user'; text: string; images?: { base64: string; mimeType: string }[]; files?: StoredFile[] }
  | { kind: 'assistant'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'image'; base64: string; mimeType: string; caption: string; file?: StoredFile }
  /** 模型通过 `ask_user` 主动暂停（面板弹一张问答卡，可一次多问）。 */
  | { kind: 'ask'; questions: AskQuestion[] }
  /**
   * 一次模型请求的统计（请求耗时、输出 token、每秒 token）。
   * 界面在「详细信息显示」里用它标注思考块；子代理侧不透传（见 subagent-runner）。
   */
  | { kind: 'step'; ms: number; tokens: number; tps: number }
  /** 会话层自己的提示（重复调用提醒、上下文压缩等），不是模型的输出。 */
  | { kind: 'notice'; text: string }
  /** 上下文用量（面板的环形进度条）。`tokens` 优先取服务端 usage。 */
  | { kind: 'context'; tokens: number; limit: number }
  | ToolCallEvent
  | { kind: 'error'; message: string; code?: string }
  /**
   * 子代理的生命周期（见 `subagents.ts`）。**一个变体带 `phase`**，不是三个。
   *
   * `event` 里只允许 tool / assistant / reasoning / image / notice —— `user`、
   * `turn-end`、`context`、`error` 会被 runner 挡掉：透传它们会污染父对话的
   * 用户气泡、父轮的费用账、父的环形进度条。
   */
  | {
      kind: 'subagent';
      phase: 'start' | 'event' | 'end';
      agentId: string;
      /** 预设名（`view` / `modify` / `full`，见 `subagents.ts`）。 */
      preset?: string;
      task?: string;
      /** `timeout` = 撞墙钟被中止（与用户按停的 `cancelled` 分开，否则看不出为什么停了）。 */
      status?: 'running' | 'ok' | 'error' | 'cancelled' | 'timeout';
      event?: SessionEvent;
      summary?: string;
      ms?: number;
      writes?: number;
      tokens?: number;
    }
  | {
      kind: 'turn-end';
      writes: number;
      ms: number;
      cache?: CacheStats;
      /**
       * 这一轮的估算费用。**只有注册了价目表的提供商才有**（`llm/billing.ts`），
       * 缺席时面板什么都不显示 —— 与缓存命中率同一条纪律：不拿 0 冒充"没有这项数据"。
       */
      cost?: TurnCost;
    };

/* ------------------------------------------------------------------ 工具结果 */

export interface ToolOutcome {
  ok: boolean;
  /** 回给模型的文本（JSON 或一句话）。 */
  text: string;
  /** 需要注入成 user 消息的截图。`url` 是持久化图片地址（`artmatic-image://...`）。 */
  images?: { base64: string; mimeType: string; caption: string; url?: string }[];
  /** 机器可读的失败码（`needs-approval` 等）。 */
  code?: string;
  /** 失败的结构化细节（`needs-approval` 时带 pluginId / 源码体积）。 */
  detail?: unknown;
  /**
   * 联网检索的出处（只有 `web_search` / `web_fetch` 会给）。
   *
   * 它**不进模型的上下文**：`text` 里已经有 url 了，再塞一遍只是多花 token。
   * 它的消费者是面板与历史 —— 没有它，用户看到的就是「一段不知道从哪来的话」。
   */
  sources?: ToolSource[];
  /**
   * 这一刀按次计费（只有 `web_search` / `web_fetch` 成功时给）。
   *
   * 不进模型上下文；session 读它把厂商的按次费用记进本轮账单 —— 那笔钱
   * 不会出现在 `usage` 里，只看 token 会系统性少算。
   */
  charge?: 'search' | 'fetch';
}
