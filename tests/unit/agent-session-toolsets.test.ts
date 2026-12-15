import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResult } from '../../src/agent/llm/types';

const streamChatMock = vi.hoisted(() => vi.fn());

vi.mock('../../src/agent/llm/transport', () => ({
  streamChat: streamChatMock,
}));

import { AgentSession } from '../../src/agent/llm/session';
import type { ToolSpec } from '../../src/agent/tools';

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

function makeSession(execute = vi.fn(async () => ({ ok: true, text: '{}' }))) {
  const events: { kind: string; name?: string; text?: string; status?: string }[] = [];
  const session = new AgentSession({
    config: CONFIG,
    control: {
      beginTx: async () => ({ ok: true, data: { open: true } }),
      endTx: async () => ({ ok: true, data: { changed: true } }),
      sceneVersion: async () => ({ ok: true, data: { version: 0, playT: 0 } }),
    } as never,
    execute,
    maxSteps: 4,
    onEvent: (e) => events.push(e as never),
    onStatus: () => {},
  });
  return { session, events, execute };
}

const sentTools = (callIndex: number): string[] =>
  ((streamChatMock.mock.calls[callIndex]?.[2] ?? []) as ToolSpec[]).map((t) => t.name);

describe('AgentSession 工具集', () => {
  beforeEach(() => {
    streamChatMock.mockReset();
  });

  it('默认只发 core；use_toolset 在下一步立刻把新组加进请求', async () => {
    streamChatMock
      .mockResolvedValueOnce(callTool('use_toolset', '{"name":"typography"}'))
      .mockResolvedValueOnce(stop());
    const { session, events, execute } = makeSession();

    await session.send('排版');

    expect(execute).not.toHaveBeenCalled();
    expect(streamChatMock).toHaveBeenCalledTimes(2);
    const first = sentTools(0);
    const second = sentTools(1);
    expect(first).toContain('describe');
    expect(first).toContain('toolsets');
    expect(first).toContain('use_toolset');
    expect(first).not.toContain('typo_measure');
    expect(first).not.toContain('variant_sheet');

    expect(second).toContain('typo_measure');
    expect(second).toContain('typo_add_element');
    expect(second).not.toContain('plugin_try');
    expect(second).not.toContain('layout3d_edit');

    const toolMsg = session.snapshot().messages.find((m) => m.role === 'tool');
    expect(typeof toolMsg?.content).toBe('string');
    const payload = JSON.parse(String(toolMsg?.content));
    expect(payload.ok).toBe(true);
    expect(payload.data.active).toEqual(['core', 'typography']);
    expect(payload.data.added).toContain('typo_measure');

    const toolEvent = events.find((e) => e.kind === 'tool');
    expect(toolEvent?.name).toBe('use_toolset');
    expect(toolEvent?.status).toBe('ok');
  });

  it('toolsets 返回索引与挂载状态，且不改工具清单', async () => {
    streamChatMock
      .mockResolvedValueOnce(callTool('toolsets', '{}'))
      .mockResolvedValueOnce(stop());
    const { session } = makeSession();

    await session.send('有哪些组');
    expect(streamChatMock).toHaveBeenCalledTimes(2);
    expect(sentTools(1)).not.toContain('typo_measure');
    const toolMsg = session.snapshot().messages.find((m) => m.role === 'tool');
    const payload = JSON.parse(String(toolMsg?.content));
    expect(payload.ok).toBe(true);
    expect(payload.data.active).toEqual(['core']);
    expect(payload.data.sets.map((s: { name: string }) => s.name)).toEqual([
      'core',
      'typography',
      'plugin',
      'layout3d',
      'look',
    ]);
    expect(payload.data.advertised).toBe(payload.data.sets.find((s: { name: string }) => s.name === 'core').count + 2);
  });

  it('未知工具集报 not-found，不改变已挂载组', async () => {
    streamChatMock
      .mockResolvedValueOnce(callTool('use_toolset', '{"name":"nope"}'))
      .mockResolvedValueOnce(stop());
    const { session } = makeSession();

    await session.send('切组');
    const toolMsg = session.snapshot().messages.find((m) => m.role === 'tool');
    const payload = JSON.parse(String(toolMsg?.content));
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('not-found');
    expect(payload.error.detail.validIds).toEqual(['core', 'typography', 'plugin', 'layout3d', 'look', 'all']);
    expect(sentTools(1)).not.toContain('typo_measure');
  });

  it('clear 重置回默认 core，下一会话不继承旧工具集', async () => {
    streamChatMock
      .mockResolvedValueOnce(callTool('use_toolset', '{"name":"all"}'))
      .mockResolvedValueOnce(stop('done'));
    const { session } = makeSession();
    await session.send('全部挂上');
    expect(sentTools(1)).toContain('plugin_try');
    expect(sentTools(1)).toContain('variant_sheet');

    session.clear();
    streamChatMock.mockReset();
    streamChatMock.mockResolvedValueOnce(stop('fresh'));
    await session.send('新会话');
    const fresh = sentTools(0);
    expect(fresh).toContain('describe');
    expect(fresh).not.toContain('typo_measure');
    expect(fresh).not.toContain('plugin_try');
  });
});
