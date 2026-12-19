import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResult } from '../../src/agent/llm/types';

const streamChatMock = vi.hoisted(() => vi.fn());

vi.mock('../../src/agent/llm/transport', () => ({
  streamChat: streamChatMock,
}));

import { AgentSession } from '../../src/agent/llm/session';
import { presetTools } from '../../src/agent/llm/subagents';
import type { ToolSpec } from '../../src/agent/tools';
import type { AgentProfileId } from '../../src/agent/profile';

const CONFIG = {
  providerId: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'test-key',
  model: 'deepseek-chat',
  temperature: 0,
  effort: 'off' as const,
  proxyPath: null,
};

function stop(content = 'ok'): ChatResult {
  return { content, reasoning: '', toolCalls: [], usage: null, finishReason: 'stop' };
}

function callTool(name: string, args: string, id = 'c1'): ChatResult {
  return {
    content: '',
    reasoning: '',
    toolCalls: [{ id, name, arguments: args }],
    usage: null,
    finishReason: 'tool_calls',
  };
}

function makeSession(profile: AgentProfileId, execute = vi.fn(async () => ({ ok: true, text: '{}' }))) {
  const events: { kind: string; name?: string; text?: string; status?: string; code?: string }[] = [];
  const session = new AgentSession({
    config: CONFIG,
    control: {
      beginTx: async () => ({ ok: true, data: { open: true } }),
      endTx: async () => ({ ok: true, data: { changed: true } }),
      sceneVersion: async () => ({ ok: true, data: { version: 0, playT: 0 } }),
    } as never,
    execute,
    profile,
    maxSteps: 4,
    onEvent: (e) => events.push(e as never),
    onStatus: () => {},
  });
  return { session, events, execute };
}

const sentTools = (callIndex: number): string[] =>
  ((streamChatMock.mock.calls[callIndex]?.[2] ?? []) as ToolSpec[]).map((t) => t.name);

describe('AgentSession 极简模式', () => {
  beforeEach(() => {
    streamChatMock.mockReset();
  });

  it('公布前过滤被禁工具，系统提示附加 minimal 约束', async () => {
    streamChatMock.mockResolvedValueOnce(stop());
    const { session } = makeSession('minimal');
    await session.send('做一个 three 场景');
    const tools = sentTools(0);
    expect(tools).toContain('add_clip');
    expect(tools).toContain('set_three_code');
    expect(tools).toContain('render_frame');
    expect(tools).not.toContain('typo_add_element');
    expect(tools).not.toContain('layout3d_edit');
    expect(tools).not.toContain('set_generator');
    expect(tools).not.toContain('seed_pattern_from_asset');
    expect(tools).not.toContain('get_typography_capabilities');
    const sys = session.snapshot().messages[0]?.content;
    expect(String(sys)).toContain('Session profile: minimal (three-only)');
  });

  it('完整模式不附加 minimal 约束且仍公布生成器工具', async () => {
    streamChatMock.mockResolvedValueOnce(stop());
    const { session } = makeSession('full');
    await session.send('hi');
    expect(String(session.snapshot().messages[0]?.content)).not.toContain('Session profile: minimal');
    const tools = sentTools(0);
    expect(tools).toContain('set_generator');
    expect(tools).not.toContain('typo_measure');
  });

  it('use_toolset 不能挂载 typography / layout3d；plugin 可以挂载', async () => {
    streamChatMock
      .mockResolvedValueOnce(callTool('use_toolset', '{"name":"typography"}', 'c1'))
      .mockResolvedValueOnce(callTool('use_toolset', '{"name":"layout3d"}', 'c2'))
      .mockResolvedValueOnce(callTool('use_toolset', '{"name":"plugin"}', 'c3'))
      .mockResolvedValueOnce(stop());
    const { session } = makeSession('minimal');
    await session.send('切组');

    expect(streamChatMock).toHaveBeenCalledTimes(4);
    expect(sentTools(1)).not.toContain('typo_measure');
    expect(sentTools(2)).not.toContain('layout3d_edit');
    expect(sentTools(3)).not.toContain('typo_measure');
    expect(sentTools(3)).toContain('plugin_try');

    const results = session
      .snapshot()
      .messages.filter((m) => m.role === 'tool')
      .map((m) => JSON.parse(String(m.content)) as { ok: boolean; error?: { code: string } });
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error?.code).toBe('not-available');
    expect(results[1]?.error?.code).toBe('not-available');
    expect(results[2]?.ok).toBe(true);
  });

  it('toolsets 汇总只列 core / plugin / look', async () => {
    streamChatMock.mockResolvedValueOnce(callTool('toolsets', '{}')).mockResolvedValueOnce(stop());
    const { session } = makeSession('minimal');
    await session.send('有哪些组');
    const toolMsg = session.snapshot().messages.find((m) => m.role === 'tool');
    const payload = JSON.parse(String(toolMsg?.content));
    expect(payload.ok).toBe(true);
    expect(payload.data.sets.map((s: { name: string }) => s.name)).toEqual(['core', 'plugin', 'look']);
    expect(payload.data.sets.find((s: { name: string }) => s.name === 'core').tools).not.toContain('set_generator');
  });

  it('模型硬调被禁工具时在执行前被拒绝', async () => {
    streamChatMock
      .mockResolvedValueOnce(callTool('typo_add_element', '{"kind":"text","text":"x"}'))
      .mockResolvedValueOnce(stop());
    const { session, execute, events } = makeSession('minimal');
    await session.send('排版');
    expect(execute).not.toHaveBeenCalled();
    const toolMsg = session.snapshot().messages.find((m) => m.role === 'tool');
    const payload = JSON.parse(String(toolMsg?.content));
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('not-available');
    const ev = events.find((e) => e.kind === 'tool');
    expect(ev?.status).toBe('error');
    expect(ev?.code).toBe('not-available');
  });

  it('执行入口拿到当前 profile；切换 Profile 更新系统提示并收窄工具集', async () => {
    streamChatMock
      .mockResolvedValueOnce(callTool('use_toolset', '{"name":"all"}'))
      .mockResolvedValueOnce(callTool('render_frame', '{"t":0}'))
      .mockResolvedValueOnce(stop());
    const { session, execute } = makeSession('minimal');
    await session.send('跑一下');
    expect(execute).toHaveBeenCalledTimes(1);
    expect((execute.mock.calls[0] as unknown[])[2]).toMatchObject({ profile: 'minimal' });

    session.setProfile('full');
    expect(String(session.snapshot().messages[0]?.content)).not.toContain('Session profile: minimal');
    streamChatMock.mockReset();
    streamChatMock.mockResolvedValueOnce(stop());
    await session.send('再看');
    // 切回完整模式后 typography 不再被 profile 挡住（all 已挂载过，但 minimal 时被剪掉了）
    const tools = sentTools(0);
    expect(tools).not.toContain('typo_add_element'); // 挂载集合在切 Profile 时被收窄过
  });

  it('子代理预设工具继承 Profile 过滤', () => {
    const names = presetTools('full', 'minimal').map((t) => t.name);
    expect(names).toContain('add_clip');
    expect(names).toContain('render_frame');
    expect(names).not.toContain('typo_add_element');
    expect(names).not.toContain('set_generator');
    expect(names).not.toContain('seed_pattern_from_asset');
    expect(names).not.toContain('get_typography_doc');
  });
});
