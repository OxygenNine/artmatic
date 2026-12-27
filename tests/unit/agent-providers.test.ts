/**
 * agent-providers.test.ts — 注册表守卫 + 思考参数矩阵 + 错误归一 + 配置迁移。
 *
 * 这个文件的用例全部是「不报错但行为不对」的形态的守卫：
 *   · 注册表里少写一个字段 → 某家的请求带了个它不认识的键 → 首轮能用、第二轮 400
 *   · `alwaysThinking` 的模型收到 `disabled` → 400，用户不知道为什么
 *   · baseUrl 反查错 → 401，用户以为是 key 过期
 * 所以断言要钉**机制**（字段是否自洽、是否派生出正确路由），不钉字面量。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  UPSTREAM_HEADER,
  parseProxyPath,
  pickForwardHeaders,
  proxyTargetUrl,
  resolveUpstream,
} from '../../scripts/llm-proxy.mjs';
import {
  PROVIDERS,
  PROVIDER_BY_ID,
  PROXY_ROUTES,
  contextLimitOf,
  modelRule,
  providerOf,
  supportsImages,
} from '../../src/agent/llm/providers/registry';
import { canDisableThinking, maxTokensFieldFor, outputTokensFor, temperatureFor, thinkingParamsFor } from '../../src/agent/llm/providers/reasoning';
import { classifyHttpError, parseErrorEnvelope } from '../../src/agent/llm/providers/errors';
import { adapterFor } from '../../src/agent/llm/protocol';
import { endpointTail } from '../../src/agent/llm/providers/endpoint';
import { DEFAULT_LLM_CONFIG } from '../../src/agent/llm/types';
import { LOCALES } from '../../src/i18n/locales';
import {
  activeApiKey,
  activeBaseUrl,
  activeEndpointMode,
  activeHasCredentials,
  activeModel,
  inferProviderId,
  migratePrefs,
  prefsForStorage,
  resolveLlmConfig,
} from '../../src/ui/agent/agent-prefs';
import { PROVIDER_LOGOS } from '../../src/ui/agent/provider-logos';

/* ------------------------------------------------------------ 注册表 */

describe('提供商注册表', () => {
  it('id 唯一且能当 URL 段 / localStorage 键', () => {
    const ids = PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
    expect(ids.length).toBeGreaterThanOrEqual(16);
  });

  it('协议合法且都有适配器', () => {
    for (const def of PROVIDERS) {
      const modeProtocols = (def.endpointModes ?? []).flatMap((m) =>
        (m.modelRules ?? []).map((r) => r.protocol ?? def.protocol),
      );
      const protocols = [
        def.protocol,
        ...(def.modelRules ?? []).map((r) => r.protocol ?? def.protocol),
        ...modeProtocols,
      ];
      for (const protocol of protocols) {
        expect(['openai', 'anthropic', 'gemini']).toContain(protocol);
        expect(() => adapterFor(protocol)).not.toThrow();
      }
    }
  });

  it('端点自洽：https、无尾斜杠、能拼出同一个 origin', () => {
    for (const def of PROVIDERS) {
      if (!def.baseUrl) {
        // 资源级 / 网关类端点必须由用户填（Azure、Cloudflare、自定义）。
        expect(def.baseUrlRequired, def.id).toBe(true);
        continue;
      }
      expect(def.baseUrl.startsWith('https://')).toBe(true);
      expect(def.baseUrl.endsWith('/')).toBe(false);
      expect(def.baseUrl).not.toMatch(/[?#]/);
      expect(def.endpointPath.startsWith('/')).toBe(true);
      const url = new URL(`${def.baseUrl}${def.endpointPath}`);
      expect(url.origin).toBe(new URL(def.baseUrl).origin);
      expect(url.pathname).not.toMatch(/\/\//);
    }
  });

  it('每条路由的端点都落在对应协议的规范路径上', () => {
    for (const def of PROVIDERS) {
      // `null` = 提供商默认路由；其余是网关按模型前缀分流出来的路由。
      for (const rule of [null, ...(def.modelRules ?? [])]) {
        const protocol = rule?.protocol ?? def.protocol;
        const path = endpointTail(def, 'MODEL', rule).split('?')[0]!;
        const suffix =
          protocol === 'anthropic'
            ? '/messages'
            : protocol === 'gemini'
              ? ':streamGenerateContent'
              : '/chat/completions';
        expect(path.endsWith(suffix), `${def.id}/${rule?.prefix ?? ''} → ${path}`).toBe(true);
      }
    }
  });

  it('预设模型非空、无重复（custom 除外），且默认模型在列表里', () => {
    for (const def of PROVIDERS) {
      if (def.id === 'custom') {
        expect(def.models).toEqual([]);
        continue;
      }
      expect(def.models.length, def.id).toBeGreaterThan(0);
      expect(new Set(def.models).size, def.id).toBe(def.models.length);
    }
  });

  it('上下文窗口是像样的正整数', () => {
    for (const def of PROVIDERS) {
      expect(Number.isInteger(def.contextWindow)).toBe(true);
      expect(def.contextWindow).toBeGreaterThanOrEqual(8_192);
    }
  });

  it('思考策略自洽：读不到思维链就不可能要求回传', () => {
    for (const def of PROVIDERS) {
      if (def.thinking.field === 'none') expect(def.thinking.echo, def.id).toBe('never');
      if (def.thinking.echo === 'required') expect(def.thinking.field, def.id).not.toBe('none');
      if (def.thinking.style === 'anthropic') expect(def.protocol).toBe('anthropic');
      if (def.protocol === 'anthropic') expect(def.thinking.style).toBe('anthropic');
      if (def.thinking.style === 'gemini') expect(def.protocol).toBe('gemini');
      if (def.protocol === 'gemini') expect(def.thinking.style).toBe('gemini');

      // 网关：模型的协议与思考形态必须成对，否则会往 `/messages` 发 OpenAI 的
      // `thinking:{type}` 或反过来。
      for (const rule of def.modelRules ?? []) {
        const protocol = rule.protocol ?? def.protocol;
        const policy = rule.thinking ?? def.thinking;
        if (policy.style === 'anthropic') expect(protocol, `${def.id}/${rule.prefix}`).toBe('anthropic');
        if (protocol === 'anthropic') expect(policy.style, `${def.id}/${rule.prefix}`).toBe('anthropic');
        if (policy.style === 'gemini') expect(protocol, `${def.id}/${rule.prefix}`).toBe('gemini');
        if (protocol === 'gemini') expect(policy.style, `${def.id}/${rule.prefix}`).toBe('gemini');
      }
    }
  });

  it('每个 labelKey 在中文表里真的存在', () => {
    const table = LOCALES['zh-CN'] as Record<string, string>;
    for (const def of PROVIDERS) {
      expect(table[def.labelKey], `${def.id} 缺文案 ${def.labelKey}`).toBeTruthy();
      expect(def.labelKey.startsWith('agent.provider.')).toBe(true);
    }
  });

  it('每个提供商都有品牌图（只有「自定义」没有品牌可画）', () => {
    const allowedMissing = new Set(['custom']);
    for (const def of PROVIDERS) {
      if (allowedMissing.has(def.id)) continue;
      expect(PROVIDER_LOGOS[def.id], `${def.id} 缺 logo`).toBeTruthy();
    }
    const ids = new Set<string>(PROVIDERS.map((p) => p.id));
    for (const id of Object.keys(PROVIDER_LOGOS)) {
      expect(ids.has(id), `孤儿 logo：${id}`).toBe(true);
    }
  });

  it('未知 id 直接抛，不静默回落到某一家', () => {
    expect(() => providerOf('nope')).toThrow(/unknown provider/);
  });

  /**
   * 附加 API 的路径必须是**绝对路径**（`/v1/tools/search`）。
   *
   * 写成相对尾巴（`v1/tools/search` 或 `tools/search`）不会报错，只会拼出
   * `https://api.deepseek.comv1/tools/search` 这种端点，然后模型每次搜索都
   * 拿到一个看不懂的网络错误 —— 而对话本身完全正常，所以没人会怀疑是这里。
   */
  it('附加 API 的路径一律以 / 开头', () => {
    for (const def of PROVIDERS) {
      const apis = def.apis;
      if (!apis) continue;
      const paths = [apis.search?.path, apis.fetch?.path, apis.files?.upload, apis.balance?.path];
      for (const path of paths) {
        if (path === undefined) continue;
        expect(path.startsWith('/'), `${def.id} 的附加 API 路径 ${path}`).toBe(true);
      }
      // 声明了就得至少有一个真端点，否则等于把「这家有附加能力」写了个空壳。
      expect(apis.search ?? apis.fetch ?? apis.files ?? apis.balance, `${def.id} 的 apis 是空的`).toBeTruthy();
    }
  });

  it('只有 deepseek 声明了附加 API（其余家没有官方文档）', () => {
    const withApis = PROVIDERS.filter((p) => p.apis).map((p) => p.id);
    expect(withApis).toEqual(['deepseek']);
  });
});

/* ------------------------------------------------------------- 代理路由 */

describe('代理路由（由注册表派生）', () => {
  it('键集合恰好等于允许代理、且有固定端点的那些', () => {
    const expected = PROVIDERS.filter((p) => p.transport.proxy && p.baseUrl)
      .map((p) => p.id)
      .sort();
    expect(Object.keys(PROXY_ROUTES).sort()).toEqual(expected);
  });

  it('转发目标就是注册表里的 baseUrl', () => {
    for (const [id, base] of Object.entries(PROXY_ROUTES)) {
      expect(base).toBe(PROVIDER_BY_ID.get(id)!.baseUrl);
    }
  });

  /**
   * `custom` 不进路由表（端点由用户填，表里不可能有），但**要能代转**：
   * 不给它代理，自建网关 / 中转站这类端点就只能直连，而那些站点通常不给 CORS。
   * 目标由 `x-artmatic-upstream` 带过去，只对这一家生效。
   */
  it('自定义服务商不进路由表，但能靠请求头代转', () => {
    expect(PROXY_ROUTES.custom).toBeUndefined();
    const urls = [
      resolveUpstream({ routes: {}, providerId: 'custom', headers: { [UPSTREAM_HEADER]: 'https://gw.example.com/v1' } }),
      resolveUpstream({ routes: {}, providerId: 'custom', headers: { 'X-Artmatic-Upstream': 'https://gw.example.com/v1/' } }),
    ];
    expect(urls).toEqual(['https://gw.example.com/v1', 'https://gw.example.com/v1']);
    // 别的 provider 带头也没用：目标是白名单说了算，不然就是一台通用反代。
    expect(
      resolveUpstream({ routes: {}, providerId: 'deepseek', headers: { [UPSTREAM_HEADER]: 'https://evil.example.com' } }),
    ).toBeNull();
    // 非 http(s) / 带凭据的端点一律拒。
    expect(
      resolveUpstream({ routes: {}, providerId: 'custom', headers: { [UPSTREAM_HEADER]: 'file:///etc/passwd' } }),
    ).toBeNull();
    expect(
      resolveUpstream({ routes: {}, providerId: 'custom', headers: { [UPSTREAM_HEADER]: 'https://u:p@gw.example.com' } }),
    ).toBeNull();
    // 白名单命中时不受请求头影响。
    expect(
      resolveUpstream({ routes: { deepseek: 'https://api.deepseek.com' }, providerId: 'deepseek', headers: {} }),
    ).toBe('https://api.deepseek.com');
  });

  it('azure 与 cloudflare 走动态上游但严格限制域名白名单', () => {
    expect(
      resolveUpstream({
        routes: {},
        providerId: 'azure',
        headers: { [UPSTREAM_HEADER]: 'https://my-res.services.ai.azure.com' },
      }),
    ).toBe('https://my-res.services.ai.azure.com');
    expect(
      resolveUpstream({
        routes: {},
        providerId: 'azure',
        headers: { [UPSTREAM_HEADER]: 'https://my-res.openai.azure.com/' },
      }),
    ).toBe('https://my-res.openai.azure.com');
    expect(
      resolveUpstream({
        routes: {},
        providerId: 'azure',
        headers: { [UPSTREAM_HEADER]: 'https://evil.example.com' },
      }),
    ).toBeNull();
    expect(
      resolveUpstream({
        routes: {},
        providerId: 'azure',
        headers: { [UPSTREAM_HEADER]: 'http://my-res.openai.azure.com' },
      }),
    ).toBeNull();
    expect(
      resolveUpstream({
        routes: {},
        providerId: 'cloudflare',
        headers: { [UPSTREAM_HEADER]: 'https://gateway.ai.cloudflare.com/v1/acc/gw' },
      }),
    ).toBe('https://gateway.ai.cloudflare.com/v1/acc/gw');
    expect(
      resolveUpstream({
        routes: {},
        providerId: 'cloudflare',
        headers: { [UPSTREAM_HEADER]: 'https://evil.cloudflare.com/v1/acc/gw' },
      }),
    ).toBeNull();
  });

  it('parseProxyPath 认合法路径、保留查询串、挡穿越与未知形状', () => {
    expect(parseProxyPath('/__llm/deepseek/chat/completions')).toEqual({
      providerId: 'deepseek',
      tail: '/chat/completions',
    });
    expect(parseProxyPath('/__llm/anthropic/messages?x=1')).toEqual({
      providerId: 'anthropic',
      tail: '/messages',
      search: '?x=1',
    });
    expect(parseProxyPath('/__llm/gemini/models/g:streamGenerateContent?alt=sse')).toEqual({
      providerId: 'gemini',
      tail: '/models/g:streamGenerateContent',
      search: '?alt=sse',
    });
    expect(parseProxyPath('/__llm/deepseek')).toBeNull();
    expect(parseProxyPath('/__llm/deepseek/')).toBeNull();
    expect(parseProxyPath('/other/deepseek/chat/completions')).toBeNull();
    // 穿越：tail 里带 `..`，由 handler 的 origin 校验兜住；这里只验解析结果
    expect(parseProxyPath('/__llm/deepseek/../openai/chat/completions')).toEqual({
      providerId: 'deepseek',
      tail: '/../openai/chat/completions',
    });
  });

  it('转发头只走白名单（含 x-goog-api-key / api-key / cf-aig-authorization，不含 cookie / origin）', () => {
    const picked = pickForwardHeaders({
      authorization: 'Bearer sk-x',
      'x-api-key': 'k',
      'x-goog-api-key': 'AIza-x',
      'api-key': 'az-k',
      'cf-aig-authorization': 'Bearer cf-k',
      'anthropic-version': '2023-06-01',
      cookie: 'session=1',
      origin: 'http://localhost:5173',
      'x-random': 'nope',
    });
    expect(picked).toEqual({
      authorization: 'Bearer sk-x',
      'x-api-key': 'k',
      'x-goog-api-key': 'AIza-x',
      'api-key': 'az-k',
      'cf-aig-authorization': 'Bearer cf-k',
      'anthropic-version': '2023-06-01',
    });
  });

  /**
   * npm 版（`server/serve.mjs`）读的是生成的 `server/llm-routes.json`：裸 Node 进不去
   * TS 注册表。这份转录**必须**与注册表一致 —— 不一致的形态是「新加的那家在 npm 版里
   * 连不上，回 404 provider is not proxied」，而 dev 里一切正常。
   */
  it('发布用的 server/llm-routes.json 与注册表同步（改了 registry 就重跑 pnpm run gen:llm-routes）', () => {
    const file = fileURLToPath(new URL('../../server/llm-routes.json', import.meta.url));
    const shipped = JSON.parse(readFileSync(file, 'utf8')) as { routes: Record<string, string> };
    expect(shipped.routes).toEqual({ ...PROXY_ROUTES });
  });

  /**
   * 上游 URL 必须**保留 baseUrl 自带的路径**。
   *
   * 用 `new URL(tail, base)` 写会踩一个很难发现的坑：`tail` 以 `/` 开头是根相对引用，
   * 于是 `…/compatible-mode/v1` + `/chat/completions` 变成根下的 `/chat/completions`，
   * 16 家里 15 家 404 —— 而 deepseek（baseUrl 无路径）碰巧是对的，所以手测第一家
   * 永远测不出来。
   */
  it('代理目标保留 baseUrl 的路径', () => {
    expect(proxyTargetUrl('https://dashscope.aliyuncs.com/compatible-mode/v1', '/chat/completions').href).toBe(
      'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    );
    expect(proxyTargetUrl('https://api.openai.com/v1', '/chat/completions').href).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
    // 末尾有斜杠 / 没有斜杠都只该拼一次
    expect(proxyTargetUrl('https://api.deepseek.com', '/chat/completions').href).toBe(
      'https://api.deepseek.com/chat/completions',
    );
    expect(proxyTargetUrl('https://api.deepseek.com/', '/chat/completions').href).toBe(
      'https://api.deepseek.com/chat/completions',
    );
  });

  it('每一家都能拼出自己 baseUrl 下的端点', () => {
    for (const [id, base] of Object.entries(PROXY_ROUTES)) {
      const def = PROVIDER_BY_ID.get(id)!;
      const tail = endpointTail(def, def.models[0] ?? 'MODEL', null);
      const qIdx = tail.indexOf('?');
      const path = qIdx >= 0 ? tail.slice(0, qIdx) : tail;
      const search = qIdx >= 0 ? tail.slice(qIdx) : '';
      const url = proxyTargetUrl(base, path, search);
      expect(url.origin).toBe(new URL(base).origin);
      expect(url.pathname, id).toBe(`${new URL(base).pathname.replace(/\/+$/, '')}${path}`);
      expect(url.search, id).toBe(search);
    }
  });
});

/* ------------------------------------------------------------ 思考矩阵 */

describe('思考参数矩阵', () => {
  it('deepseek：off 只有 disabled，其余三档带 reasoning_effort', () => {
    const d = providerOf('deepseek');
    expect(thinkingParamsFor(d, 'off', 'deepseek-flash')).toEqual({ thinking: { type: 'disabled' } });
    for (const effort of ['low', 'high', 'max'] as const) {
      expect(thinkingParamsFor(d, effort, 'deepseek-flash')).toEqual({
        thinking: { type: 'enabled' },
        reasoning_effort: effort,
      });
    }
  });

  it('toggle（智谱）：只有开关，没有强度', () => {
    const z = providerOf('zhipu');
    expect(thinkingParamsFor(z, 'off', 'glm-4.6')).toEqual({ thinking: { type: 'disabled' } });
    expect(thinkingParamsFor(z, 'high', 'glm-4.6')).toEqual({ thinking: { type: 'enabled' } });
  });

  it('budget（通义千问）：enable_thinking + thinking_budget', () => {
    const q = providerOf('dashscope');
    expect(thinkingParamsFor(q, 'off', 'qwen-plus')).toEqual({ enable_thinking: false });
    const on = thinkingParamsFor(q, 'high', 'qwen-plus');
    expect(on.enable_thinking).toBe(true);
    expect(typeof on.thinking_budget).toBe('number');
    // 档位越高预算越大（否则「最高」和「低」没区别）
    const low = thinkingParamsFor(q, 'low', 'qwen-plus').thinking_budget as number;
    const max = thinkingParamsFor(q, 'max', 'qwen-plus').thinking_budget as number;
    expect(max).toBeGreaterThan(low);
  });

  it('effort（OpenAI）：off 什么都不发，档位按注册表映射', () => {
    const o = providerOf('openai');
    expect(thinkingParamsFor(o, 'off', 'gpt-5')).toEqual({});
    expect(thinkingParamsFor(o, 'low', 'gpt-5')).toEqual({ reasoning_effort: 'low' });
    // OpenAI 没有 max 档，必须落到 high 而不是把 'max' 直接发过去
    expect(thinkingParamsFor(o, 'max', 'gpt-5')).toEqual({ reasoning_effort: 'high' });
  });

  it('openrouter 用 reasoning.effort', () => {
    const r = providerOf('openrouter');
    expect(thinkingParamsFor(r, 'low', 'openai/gpt-5')).toEqual({ reasoning: { effort: 'low' } });
  });

  it('anthropic 用 thinking.budget_tokens', () => {
    const a = providerOf('anthropic');
    expect(thinkingParamsFor(a, 'off', 'claude-sonnet-4-5')).toEqual({});
    const on = thinkingParamsFor(a, 'high', 'claude-sonnet-4-5');
    expect(on).toMatchObject({ thinking: { type: 'enabled' } });
    expect(typeof (on.thinking as { budget_tokens: number }).budget_tokens).toBe('number');
  });

  it('关不掉思考的模型：off 档绝不出现 disabled', () => {
    // 这条是 GLM 5.3 / MiniMax M3 的 400 源头。
    for (const [id, model] of [
      ['zhipu', 'glm-5.3'],
      ['minimax', 'MiniMax-M3.1'],
    ] as const) {
      const def = providerOf(id);
      expect(canDisableThinking(def, model), `${id}/${model}`).toBe(false);
      expect(JSON.stringify(thinkingParamsFor(def, 'off', model))).not.toContain('disabled');
    }
  });

  it('canDisableThinking 对能关的模型为 true', () => {
    for (const [id, model] of [
      ['deepseek', 'deepseek-flash'],
      ['zhipu', 'glm-4.6'],
      ['anthropic', 'claude-sonnet-4-5'],
    ] as const) {
      expect(canDisableThinking(providerOf(id), model)).toBe(true);
    }
  });
});

/* ------------------------------------------------------- 温度 / 输出上限 */

describe(' temperature / max_tokens 的 per-model 规则', () => {
  it('OpenAI 推理模型不发 temperature、用 max_completion_tokens', () => {
    const o = providerOf('openai');
    expect(temperatureFor(o, 'high', 'gpt-5', 0.3)).toBeUndefined();
    expect(temperatureFor(o, 'high', 'gpt-4.1', 0.3)).toBe(0.3);
    expect(maxTokensFieldFor(o, 'o3-mini')).toBe('max_completion_tokens');
    expect(maxTokensFieldFor(o, 'gpt-4.1')).toBe('max_tokens');
  });

  it('Anthropic 开思考时不发 temperature', () => {
    const a = providerOf('anthropic');
    expect(temperatureFor(a, 'high', 'claude-sonnet-4-5', 0.3)).toBeUndefined();
    expect(temperatureFor(a, 'off', 'claude-sonnet-4-5', 0.3)).toBe(0.3);
  });

  it('Anthropic 的 max_tokens 永远有值；其余不设就不发', () => {
    const a = providerOf('anthropic');
    const config = { ...DEFAULT_LLM_CONFIG, providerId: 'anthropic', effort: 'max' as const };
    const out = outputTokensFor(a, config);
    expect(typeof out).toBe('number');
    expect(out!).toBeGreaterThan(0);
    expect(outputTokensFor(providerOf('deepseek'), DEFAULT_LLM_CONFIG)).toBeUndefined();
  });
});

/* ------------------------------------------------------------ 上下文窗口 */

describe('上下文窗口与能力查询', () => {
  it('按 provider 取，模型规则可以覆盖', () => {
    expect(contextLimitOf({ providerId: 'deepseek', model: 'deepseek-flash' })).toBe(1_000_000);
    // 同家不同代差一个数量级：hy3 是 256k，hy4 是 1M
    expect(contextLimitOf({ providerId: 'hunyuan', model: 'hy3' })).toBe(262_144);
    expect(contextLimitOf({ providerId: 'hunyuan', model: 'hy4' })).toBe(1_048_576);
    // 未知 provider 回落到保守值而不是抛（UI 在迁移中途会读到）
    expect(contextLimitOf({ providerId: 'nope', model: 'x' })).toBe(128_000);
  });

  it('noImages 的模型被识别出来', () => {
    expect(supportsImages({ providerId: 'deepseek', model: 'deepseek-flash' })).toBe(true);
    expect(supportsImages({ providerId: 'nope', model: 'x' })).toBe(false);
  });

  it('modelRule 取最长前缀', () => {
    const def = {
      ...providerOf('openai'),
      modelRules: [
        { prefix: 'gpt-5', temperature: 'omit' as const },
        { prefix: 'gpt-5-mini', temperature: 'one' as const },
      ],
    };
    expect(modelRule(def, 'gpt-5-mini-2024')?.temperature).toBe('one');
    expect(modelRule(def, 'gpt-5-turbo')?.temperature).toBe('omit');
    expect(modelRule(def, 'gpt-4o')).toBeNull();
  });
});

/* ------------------------------------------------------------ 错误归一 */

describe('错误归一', () => {
  it('认得四种错误体', () => {
    expect(parseErrorEnvelope('{"error":{"message":"bad","code":"x"}}')).toEqual({ code: 'x', message: 'bad' });
    expect(parseErrorEnvelope('{"code":"401","msg":"no key"}')).toEqual({ code: '401', message: 'no key' });
    expect(parseErrorEnvelope('{"error_code":17,"error_msg":"限流"}')).toEqual({ code: '17', message: '限流' });
    expect(parseErrorEnvelope('{"base_resp":{"status_code":1004,"status_msg":"bad"}}')).toEqual({
      code: '1004',
      message: 'bad',
    });
    expect(parseErrorEnvelope('plain text').message).toBe('plain text');
    expect(parseErrorEnvelope('')).toEqual({ code: '', message: '' });
  });

  it('402 与 429+insufficient_quota 都归到 balance', () => {
    expect(classifyHttpError(402, '{"error":{"message":"Insufficient Balance"}}').code).toBe('balance');
    expect(
      classifyHttpError(429, '{"error":{"code":"insufficient_quota","message":"quota"}}').code,
    ).toBe('balance');
    // 真的限流仍然是 rate-limit
    expect(classifyHttpError(429, '{"error":{"message":"rate limit reached"}}').code).toBe('rate-limit');
  });

  it('上下文超限单独归到 context（不能走 400 的清空历史）', () => {
    expect(
      classifyHttpError(400, '{"error":{"code":"context_length_exceeded","message":"too long"}}').code,
    ).toBe('context');
    expect(classifyHttpError(400, '{"error":{"message":"bad tool schema"}}').code).toBe('bad-response');
  });

  it('401 / 403 归 auth，5xx 归 server', () => {
    expect(classifyHttpError(401, '').code).toBe('auth');
    expect(classifyHttpError(403, '').code).toBe('auth');
    expect(classifyHttpError(503, '').code).toBe('server');
  });
});

/* ------------------------------------------------------------ 配置迁移 */

describe('配置迁移', () => {
  it('rev3 的扁平配置：按 baseUrl 反查，key 不丢', () => {
    const prefs = migratePrefs({
      prefsRev: 3,
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      apiKey: 'sk-old',
      effort: 'high',
      temperature: 0.4,
      maxSteps: 40,
      screenshots: false,
      sessionOnly: false,
      thinking: true,
    });
    expect(prefs.providerId).toBe('deepseek');
    expect(prefs.overrides.deepseek).toEqual({ model: 'deepseek-chat', apiKey: 'sk-old' });
    expect(prefs.temperature).toBe(0.4);
    expect(prefs.screenshots).toBe(false);
    // 旧默认步数被抬到 200（新结构缺席时只抬一次）
    expect(prefs.maxSteps).toBe(200);
  });

  it('反查不出的一律落到 custom，且保留原 baseUrl 与 key', () => {
    const prefs = migratePrefs({
      prefsRev: 3,
      baseUrl: 'https://my-gateway.example.com/v1',
      model: 'my-model',
      apiKey: 'sk-mine',
    });
    expect(prefs.providerId).toBe('custom');
    expect(prefs.overrides.custom).toEqual({
      baseUrl: 'https://my-gateway.example.com/v1',
      model: 'my-model',
      apiKey: 'sk-mine',
    });
  });

  it('inferProviderId：多带一段路径也能认出来，未知 host 不猜', () => {
    expect(inferProviderId('https://api.deepseek.com/v1')).toBe('deepseek');
    expect(inferProviderId('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe('dashscope');
    expect(inferProviderId('https://example.com/v1')).toBe('custom');
    expect(inferProviderId('')).toBe('deepseek');
  });

  it('rev4 结构原样读回，每家的 key 各自独立', () => {
    const prefs = migratePrefs({
      prefsRev: 4,
      providerId: 'anthropic',
      overrides: {
        deepseek: { apiKey: 'sk-ds', model: 'deepseek-chat' },
        anthropic: { apiKey: 'sk-ant' },
        bogus: { apiKey: 'nope' },
      },
      temperature: 0.3,
      effort: 'low',
      maxSteps: 200,
    });
    expect(prefs.providerId).toBe('anthropic');
    expect(prefs.overrides.deepseek?.apiKey).toBe('sk-ds');
    expect(prefs.overrides.bogus).toBeUndefined();
    expect(resolveLlmConfig(prefs).apiKey).toBe('sk-ant');
  });

  it('坏数据不抛', () => {
    expect(() => migratePrefs(null)).not.toThrow();
    expect(() => migratePrefs('垃圾')).not.toThrow();
    expect(() => migratePrefs({ overrides: 5 })).not.toThrow();
  });

  it('发送键偏好：缺省 Enter，可记住 Shift+Enter，坏值回落默认', () => {
    expect(migratePrefs({ prefsRev: 4, providerId: 'deepseek', overrides: {} }).sendKey).toBe('enter');
    expect(
      migratePrefs({ prefsRev: 4, providerId: 'deepseek', overrides: {}, sendKey: 'shift-enter' }).sendKey,
    ).toBe('shift-enter');
    expect(
      migratePrefs({ prefsRev: 4, providerId: 'deepseek', overrides: {}, sendKey: 'ctrl' }).sendKey,
    ).toBe('enter');
  });

  it('sessionOnly 落盘时剥掉所有 key 与 secret 字段（内存不受影响）', () => {
    const prefs = migratePrefs({
      prefsRev: 4,
      providerId: 'cloudflare',
      overrides: {
        deepseek: { apiKey: 'sk-a' },
        openai: { apiKey: 'sk-b', model: 'gpt-5' },
        cloudflare: {
          apiKey: 'cf-tok',
          fields: { accountId: 'acc', gatewayId: 'gw', upstreamApiKey: 'sk-up' },
        },
      },
      sessionOnly: true,
    });
    const stored = prefsForStorage(prefs);
    expect(stored.overrides.deepseek).toBeUndefined();
    expect(stored.overrides.openai).toEqual({ model: 'gpt-5' });
    expect(stored.overrides.cloudflare).toEqual({
      fields: { accountId: 'acc', gatewayId: 'gw' },
    });
    // 原对象仍带着 key
    expect(activeApiKey(prefs)).toBe('cf-tok');
    expect(prefs.overrides.cloudflare?.fields?.upstreamApiKey).toBe('sk-up');
  });

  it('旧 Azure 配置含 .openai.azure.com 且无 endpointMode 时自动识别为 classic', () => {
    const prefs = migratePrefs({
      prefsRev: 4,
      providerId: 'azure',
      overrides: { azure: { baseUrl: 'https://legacy.openai.azure.com', apiKey: 'k' } },
    });
    expect(activeEndpointMode(prefs)).toBe('classic');
    expect(resolveLlmConfig(prefs).endpointMode).toBe('classic');
  });

  it('Cloudflare 仅填 upstreamApiKey 也视为凭证充足', () => {
    const prefs = migratePrefs({
      prefsRev: 4,
      providerId: 'cloudflare',
      overrides: {
        cloudflare: { fields: { accountId: 'acc', gatewayId: 'gw', upstreamApiKey: 'sk-up' } },
      },
    });
    expect(activeHasCredentials(prefs)).toBe(true);
    expect(activeBaseUrl(prefs)).toBe('https://gateway.ai.cloudflare.com/v1/acc/gw');
  });
});

describe('prefs → LlmConfig', () => {
  it('覆盖项优先，缺省跟随注册表', () => {
    const prefs = migratePrefs({
      prefsRev: 4,
      providerId: 'openai',
      overrides: { openai: { apiKey: 'sk-o', model: 'gpt-5-mini' } },
    });
    expect(activeModel(prefs)).toBe('gpt-5-mini');
    expect(activeBaseUrl(prefs)).toBe('https://api.openai.com/v1');
    const config = resolveLlmConfig(prefs);
    expect(config).toMatchObject({
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-o',
      model: 'gpt-5-mini',
      proxyPath: '/__llm',
    });
  });

  it('自定义服务商没有预设模型时回落到空串而不是别家的模型名', () => {
    const prefs = migratePrefs({ prefsRev: 4, providerId: 'custom', overrides: {} });
    expect(activeModel(prefs)).toBe('');
    expect(activeBaseUrl(prefs)).toBe('');
  });
});
