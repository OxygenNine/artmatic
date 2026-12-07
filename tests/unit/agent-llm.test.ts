import { describe, expect, it } from 'vitest';
import {
  createSseParser,
  isTransportFailure,
  LLM_IDLE_MS,
  LLM_RECONNECT,
  LLM_THINKING_MS,
  reconnectDelay,
  shouldReconnect,
  silenceBudget,
} from '../../src/agent/llm/transport';
import {
  advanceStreak,
  estimateMessagesTokens,
  NO_STREAK,
  recentTail,
  repeatAction,
  repeatKeyOf,
  shouldCompact,
  trimMessages,
} from '../../src/agent/llm/session';
import { thinkingParamsFor } from '../../src/agent/llm/providers/reasoning';
import { apisOf, providerOf } from '../../src/agent/llm/providers/registry';
import { AGENT_TOOLS, toolsFor } from '../../src/agent/tools';
import { LlmError, type WireMessage } from '../../src/agent/llm/types';
import { EFFECT_HEAD } from '../../src/effects/shader-def';
import { ALGO_HEAD } from '../../src/algos/shader-lib';
import { pluginReference, helpText, HELP_TOPICS } from '../../src/agent/plugin-spec';

/* ------------------------------------------------------------------ SSE */

describe('SSE 解析', () => {
  it('一个事件跨多个 chunk 也能拼回来', () => {
    const p = createSseParser();
    expect(p.push('data: {"a":')).toEqual([]);
    expect(p.push('1}\n\n')).toEqual(['{"a":1}']);
  });

  it('一个 chunk 里多个事件', () => {
    const p = createSseParser();
    expect(p.push('data: 1\n\ndata: 2\n\n')).toEqual(['1', '2']);
  });

  it('CRLF 与注释行', () => {
    const p = createSseParser();
    expect(p.push(': keep-alive\r\ndata: hello\r\n\r\n')).toEqual(['hello']);
  });

  it('多行 data 用换行拼接（规范语义）', () => {
    const p = createSseParser();
    expect(p.push('data: a\ndata: b\n\n')).toEqual(['a\nb']);
  });

  it('flush 吐出没有空行结尾的最后一帧', () => {
    const p = createSseParser();
    expect(p.push('data: tail')).toEqual([]);
    expect(p.flush()).toEqual(['tail']);
  });

  it('[DONE] 原样返回（由上层判断结束）', () => {
    const p = createSseParser();
    expect(p.push('data: [DONE]\n\n')).toEqual(['[DONE]']);
  });
});

/* ------------------------------------------------------------ 断线重连 */

describe('断线重连的判据', () => {
  it('只有传输层失败值得再发一遍', () => {
    expect(isTransportFailure(new LlmError('network', 'failed to fetch'))).toBe(true);
    expect(isTransportFailure(new LlmError('server', 'HTTP 502', 502))).toBe(true);
    // 上游给出的答复：重发一遍还是同一个答复
    for (const code of ['auth', 'balance', 'rate-limit', 'context', 'bad-response'] as const) {
      expect(isTransportFailure(new LlmError(code, 'x')), code).toBe(false);
    }
    // 超时也不重试：静默已经判死，再等一轮预算只是把「卡死」拉得更长
    expect(isTransportFailure(new LlmError('timeout', 'timeout'))).toBe(false);
    // 不是 LlmError 的东西（例如上层 bug）不该被当成网络问题
    expect(isTransportFailure(new TypeError('boom'))).toBe(false);
  });

  it('已经吐过字就不重连（重放半截回答比报错更糟）', () => {
    const net = new LlmError('network', 'dropped');
    expect(shouldReconnect(net, false)).toBe(true);
    expect(shouldReconnect(net, true)).toBe(false);
  });

  it('退避按 2× 递增并封顶', () => {
    expect([1, 2, 3, 4, 12].map(reconnectDelay)).toEqual([800, 1600, 3200, 5000, 5000]);
  });

  it('总退避有界：重连配额加到 6 次就该被这条挡住', () => {
    const waits = Array.from({ length: LLM_RECONNECT.attempts - 1 }, (_, i) => reconnectDelay(i + 1));
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(8_000);
  });
});

/* ------------------------------------------------------------ 静默超时 */

describe('超时是静默判据，不是总时长', () => {
  it('首字节前按思考预算等，远长于流式静默', () => {
    // 守卫的意图：「思考五分钟」本身不能被判超时（按总时长计时就会）
    expect(silenceBudget('first-byte')).toBe(LLM_THINKING_MS);
    expect(silenceBudget('first-byte')).toBeGreaterThan(300_000);
    // 流已经开始之后，卡住 5 分钟就算死
    expect(silenceBudget('stream')).toBe(LLM_IDLE_MS);
    expect(silenceBudget('stream')).toBeLessThan(silenceBudget('first-byte'));
  });
});

/* ------------------------------------------------------------ 上下文裁剪 */

describe('trimMessages', () => {
  const sys: WireMessage = { role: 'system', content: 'SYS' };
  const user = (t: string): WireMessage => ({ role: 'user', content: t });
  const assistant = (t: string): WireMessage => ({ role: 'assistant', content: t });

  it('预算充足时原样返回', () => {
    const m = [sys, user('a'), assistant('b')];
    expect(trimMessages(m, 1000)).toBe(m);
  });

  it('超预算时保留 system，并从 user 边界切开（不留孤立 tool 消息）', () => {
    const m: WireMessage[] = [
      sys,
      user('old-1'),
      assistant('old-2'),
      user('new-1'),
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'result' },
    ];
    const out = trimMessages(m, 10);
    expect(out[0]).toBe(sys);
    expect(out.some((x) => x.role === 'tool')).toBe(true);
    // 第一条非 system 必须不是 tool（否则服务端会 400）
    expect(out[1]!.role).not.toBe('tool');
    // 被裁掉的是最老的那组
    expect(JSON.stringify(out)).not.toContain('old-1');
  });
});

describe('上下文压缩的原语', () => {
  const sys: WireMessage = { role: 'system', content: 'SYS' };
  const user = (t: string): WireMessage => ({ role: 'user', content: t });
  const assistant = (t: string): WireMessage => ({ role: 'assistant', content: t });
  const toolCall = (id: string): WireMessage => ({
    role: 'assistant',
    content: null,
    tool_calls: [{ id, type: 'function', function: { name: 'x', arguments: '{}' } }],
  });
  const tool = (id: string): WireMessage => ({ role: 'tool', tool_call_id: id, content: 'r' });

  it('75% 才触发压缩', () => {
    expect(shouldCompact(749_999, 1_000_000)).toBe(false);
    expect(shouldCompact(750_000, 1_000_000)).toBe(true);
  });

  it('裁剪永远不会从 tool / assistant 中间开始', () => {
    const m = [sys, user('u1'), toolCall('c1'), tool('c1'), user('u2'), assistant('a2')];
    const out = trimMessages(m, 1);
    expect(out[0]).toBe(sys);
    expect(out[1]!.role).toBe('user');
    expect(out.some((x) => x.role === 'tool' && !out.some((y) => y.tool_calls?.some((c) => c.id === x.tool_call_id)))).toBe(false);
  });

  it('recentTail 从 user 边界切，不拆开工具对', () => {
    const m = [sys, user('u1'), assistant('a1'), user('u2'), toolCall('c2'), tool('c2')];
    const tail = recentTail(m, 3);
    expect(tail[0]!.role).toBe('user');
    expect(tail[0]!.content).toBe('u2');
    expect(tail.map((x) => x.role)).toEqual(['user', 'assistant', 'tool']);
  });

  it('估算把 reasoning / tool 参数算进去', () => {
    const a = estimateMessagesTokens([{ role: 'assistant', content: 'x', reasoning_content: 'y'.repeat(25) }]);
    expect(a).toBeGreaterThanOrEqual(10);
  });

  /**
   * 图片按**张**计 1024（DeepSeek 视觉的封顶值），绝不按 base64 长度折算。
   * 这是「环里 12%、上游说输入太大」的一半成因：字节归 `body-budget.ts` 管，
   * token 归这里管，两把尺子不能混。
   */
  it('图片按张计 1024 token，与 base64 长度无关', () => {
    const small = estimateMessagesTokens([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(100)}` } }] },
    ]);
    const huge = estimateMessagesTokens([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(400_000)}` } }] },
    ]);
    expect(huge).toBe(small);
    expect(huge).toBe(1024);
  });

  it('Files API 的 file 块同样按一张图算（它在请求体里只有 40 字节）', () => {
    expect(estimateMessagesTokens([{ role: 'user', content: [{ type: 'file', file_id: 'file-api-x' }] }])).toBe(1024);
  });
});

/* ---------------------------------------------------------- 工具表能力过滤 */

describe('toolsFor（按附加 API 过滤）', () => {
  it('默认全集里有联网工具，但没有附加 API 的提供商看不见它们', () => {
    const all = toolsFor({ search: true, fetch: true }).map((t) => t.name);
    expect(all).toContain('web_search');
    expect(all).toContain('web_fetch');

    const none = toolsFor({ search: false, fetch: false }).map((t) => t.name);
    expect(none).not.toContain('web_search');
    expect(none).not.toContain('web_fetch');
    /*
     * 过滤只针对声明了 `requires` 的工具，别的工具一个都不能少。
     * 差集写死而不是 `length - 2`：新增一个带 requires 的工具时，这里必须有人
     * 明确说「它也该被过滤掉」，而不是数字悄悄对上。
     */
    const missing = AGENT_TOOLS.map((t) => t.name)
      .filter((n) => !none.includes(n))
      .sort();
    expect(missing).toEqual(['goal_done', 'web_fetch', 'web_search']);
  });

  it('两家能力可以分开（只有 search 没有 fetch）', () => {
    const names = toolsFor({ search: true, fetch: false }).map((t) => t.name);
    expect(names).toContain('web_search');
    expect(names).not.toContain('web_fetch');
  });

  it('DeepSeek 注册表声明了四个附加 API，判定据全部来自数据', () => {
    const apis = apisOf('deepseek');
    expect(apis.search?.path).toBe('/v1/tools/search');
    expect(apis.fetch?.path).toBe('/v1/tools/fetch');
    expect(apis.files?.upload).toBe('/files');
    expect(apis.balance?.path).toBe('/user/balance');
    // 其它家没有：工具表因此不会给它们声明这些工具。
    expect(apisOf('openai')).toEqual({});
  });
});

/* --------------------------------------------------------- 重复调用阶梯 */

describe('repeatAction', () => {
  it('前两次不管，第 3 / 6 次提示，12 次才停', () => {
    expect([1, 2, 4, 5, 7, 11].map(repeatAction)).toEqual(Array(6).fill('none'));
    expect(repeatAction(3)).toBe('hint');
    expect(repeatAction(6)).toBe('hint');
    expect(repeatAction(12)).toBe('stop');
    expect(repeatAction(99)).toBe('stop');
  });
});

describe('advanceStreak（只数连续）', () => {
  it('同一键连在一起才累加', () => {
    let s = NO_STREAK;
    for (let i = 0; i < 3; i++) s = advanceStreak(s, 'plugin_try:{}');
    expect(s.count).toBe(3);
  });

  it('中间插进别的工具就清零重数', () => {
    let s = NO_STREAK;
    s = advanceStreak(s, 'plugin_try:{"id":"a"}');
    s = advanceStreak(s, 'plugin_try:{"id":"b"}');
    s = advanceStreak(s, 'render_frame:{"t":0}');
    expect(s.count).toBe(1);
    // 回到原来的键也算新的连续段：累计式计数会在这里数到 2。
    s = advanceStreak(s, 'plugin_try:{"id":"a"}');
    expect(s.count).toBe(1);
  });

  it('同工具不同参数互不累加', () => {
    let s = advanceStreak(NO_STREAK, 'plugin_try:{"v":1}');
    s = advanceStreak(s, 'plugin_try:{"v":2}');
    s = advanceStreak(s, 'plugin_try:{"v":3}');
    expect(s.count).toBe(1);
    expect(repeatAction(s.count)).toBe('none');
  });
});

describe('repeatKeyOf（场景版本参与判据）', () => {
  it('render_frame 在工程变化后是新问题，播放头也是判据的一部分', () => {
    const args = '{"t":0.5,"size":{"w":320,"h":180}}';
    const a = repeatKeyOf('render_frame', args, { version: 5, playT: 0.5 });
    const b = repeatKeyOf('render_frame', args, { version: 6, playT: 0.5 });
    const c = repeatKeyOf('render_frame', args, { version: 6, playT: 1 });
    expect(new Set([a, b, c]).size).toBe(3);
    expect(repeatKeyOf('render_frame', args, { version: 6, playT: 0.5 })).toBe(b);
  });

  it('其它工具不受场景版本影响；没有版本时退回纯参数', () => {
    const args = '{"clipId":"c1"}';
    expect(repeatKeyOf('get_clip', args, { version: 5, playT: 0 })).toBe(repeatKeyOf('get_clip', args, { version: 9, playT: 3 }));
    expect(repeatKeyOf('render_frame', args, null)).toBe(`render_frame:${args}`);
  });
});

/* ------------------------------------------------------------ 思考强度 */

describe('thinkingParams（DeepSeek 原生 reasoning_effort）', () => {
  const deepseek = providerOf('deepseek');

  it('off 只发 thinking.disabled，不带强度', () => {
    expect(thinkingParamsFor(deepseek, 'off', 'deepseek-flash')).toEqual({
      thinking: { type: 'disabled' },
    });
  });

  it('low / high / max 原样作为 reasoning_effort，并显式开启思考', () => {
    for (const effort of ['low', 'high', 'max'] as const) {
      expect(thinkingParamsFor(deepseek, effort, 'deepseek-flash')).toEqual({
        thinking: { type: 'enabled' },
        reasoning_effort: effort,
      });
    }
  });
});

/* ------------------------------------------------------------ 插件说明书 */

function uniformsOf(head: string): string[] {
  return [...head.matchAll(/uniform\s+\w+\s+(u_\w+)\s*;/g)].map((m) => m[1]!);
}

describe('插件协议说明书', () => {
  const ref = pluginReference();

  it('包含两份共享头的**全部** uniform（防止文档与代码漂移）', () => {
    for (const name of [...uniformsOf(EFFECT_HEAD), ...uniformsOf(ALGO_HEAD)]) {
      expect(ref, `缺少 ${name}`).toContain(name);
    }
  });

  it('包含工作流与关键约定', () => {
    for (const needle of ['artmatic-plugin', 'setUniforms', 'plugin_try', 'plugin_install', 'u_time']) {
      expect(ref).toContain(needle);
    }
  });

  it('成本纪律一节在：intRes 由宿主读、aa 是默认关掉的选项', () => {
    // 模型看不见 sdf-lib：这两条必须写在说明书里，否则它要么不声明 intRes，
    // 要么声明一个没人读的 u_aa（AA 静默失效成"off 也不对、x4 也不对"）。
    for (const needle of [
      'Cost discipline',
      'intRes',
      'u_aa',
      "defaultValue: 'off'",
      'n = 1',
    ]) {
      expect(ref, `缺少 ${needle}`).toContain(needle);
    }
  });

  it('help 的主题都可取且非空；未知主题返回可用清单', () => {
    for (const topic of HELP_TOPICS) {
      expect(helpText(topic).length).toBeGreaterThan(100);
    }
    const unknown = helpText('nope');
    for (const topic of HELP_TOPICS) expect(unknown).toContain(topic);
  });
});
