import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatResult } from '../../src/agent/llm/types';

const streamChatMock = vi.hoisted(() => vi.fn());

vi.mock('../../src/agent/llm/transport', () => ({
  streamChat: streamChatMock,
}));

import { AgentSession } from '../../src/agent/llm/session';
import { AGENT_TOOLS } from '../../src/agent/tools';
import {
  MAX_CONCURRENT_SUBAGENTS,
  SUMMARY_MAX_CHARS,
  WRITE_TARGETS,
  checkWrite,
  claimDomains,
  createWriteFence,
  domainsOverlap,
  isPreset,
  parseSubagentResult,
  presetDef,
  presetNeedsScope,
  presetTools,
  presetWritable,
  writeTargetsOf,
  type WriteClaim,
} from '../../src/agent/llm/subagents';
import { attachImageRefs, registerAgentImage, resetAgentImages } from '../../src/agent/llm/image-store';

// 每个用例都从干净的 mock 出发：`mockResolvedValueOnce` 留在队列里会悄悄顶掉
// 下一个用例的 `mockImplementation`（表现是「断言里拿到 undefined」）。
beforeEach(() => {
  streamChatMock.mockReset();
});

const CONFIG = {
  providerId: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'test-key',
  model: 'deepseek-chat',
  temperature: 0,
  effort: 'off' as const,
  proxyPath: null,
};

/* ------------------------------------------------------------ 域键登记 */

/**
 * 有副作用但 `writes: false` 的工具。它们同样要过栅栏（试挂会执行源码、
 * 安装写盘、导出落盘、开事务改全局状态）。
 */
const SIDE_EFFECT_TOOLS = [
  'plugin_edit',
  'plugin_try',
  'plugin_install',
  'plugin_discard',
  'plugin_remove',
  'export',
  'begin_transaction',
];

describe('写栅栏的域键登记', () => {
  it('每一个会写工程的工具都在 WRITE_TARGETS 里有显式条目', () => {
    const must = [...AGENT_TOOLS.filter((t) => t.writes).map((t) => t.name), ...SIDE_EFFECT_TOOLS];
    const missing = must.filter((n) => !(n in WRITE_TARGETS));
    // 漏一个 = 走 fail-closed 兜底 global；父代理单干时 global 是放行的，
    // 于是「两个代理同时改同一个片段」不会有任何报错。这条断言就是那道闸。
    expect(missing, 'these write tools are missing from WRITE_TARGETS').toEqual([]);
  });

  it('未知工具 fail-closed 到 global', () => {
    expect(writeTargetsOf('some_future_tool', {})).toEqual(['global']);
  });

  it('跨对象的一笔写返回多个域', () => {
    expect(writeTargetsOf('move_clip', { clipId: 'c1', targetTrackId: 't2' })).toEqual([
      'clip:c1',
      'track:t2',
    ]);
  });

  it('typo_* 缺 clipId 时返回空数组（不是 global）', () => {
    // 空数组 =「解析不出目标」：父代理单干时合法（= 当前打开的那份文档），
    // 有子代理在跑时会被拒。global 会把它变成「和所有人都冲突」。
    expect(writeTargetsOf('typo_set_text', { elementId: 'e1' })).toEqual([]);
    expect(writeTargetsOf('typo_set_text', { clipId: 'c9', elementId: 'e1' })).toEqual(['typo:c9']);
  });

  it('工程级主题写的是 project，不是 clip', () => {
    expect(writeTargetsOf('typo_set_theme', { clipId: 'c1', scope: 'project' })).toEqual(['project']);
    expect(writeTargetsOf('typo_save_theme', { clipId: 'c1' })).toEqual(['project']);
    expect(writeTargetsOf('typo_remove_theme', {})).toEqual(['project']);
  });

  it('整工程替换与撤销是 global', () => {
    for (const name of ['load_scene', 'undo', 'redo', 'commit_transaction']) {
      expect(writeTargetsOf(name, {}), name).toEqual(['global']);
    }
  });
});

/* --------------------------------------------------------------- 冲突判定 */

function claim(ownerId: string, domains: string[]): WriteClaim {
  return { ownerId, domains: new Set(domains) };
}

describe('checkWrite', () => {
  const tx = { txOpen: true };

  it('自己域内的写放行', () => {
    const verdict = checkWrite([claim('a1', ['clip:c1'])], 'a1', ['clip:c1'], tx);
    expect(verdict.ok).toBe(true);
  });

  it('写到自己的 scope 之外被拒', () => {
    const verdict = checkWrite([claim('a1', ['clip:c1'])], 'a1', ['clip:c2'], tx);
    expect(verdict).toMatchObject({ ok: false, reason: 'scope', target: 'clip:c2' });
  });

  it('父代理撞子代理的 reservation（父的 claim 是全域）', () => {
    const verdict = checkWrite([claim('a1', ['clip:c1'])], 'parent', ['clip:c1'], tx);
    expect(verdict).toMatchObject({ ok: false, reason: 'reserved', owner: 'a1' });
  });

  it('父代理写别处不受影响', () => {
    expect(checkWrite([claim('a1', ['clip:c1'])], 'parent', ['clip:c2'], tx).ok).toBe(true);
  });

  it('两个子代理 scope 相交 → 互相 conflict', () => {
    const claims = [claim('a1', ['plugin:p']), claim('a2', ['plugin:p'])];
    expect(checkWrite(claims, 'a2', ['plugin:p'], tx)).toMatchObject({ ok: false, reason: 'reserved' });
  });

  it('父轮不在事务里时子代理不能写（撤销语义会断裂）', () => {
    const verdict = checkWrite([claim('a1', ['clip:c1'])], 'a1', ['clip:c1'], { txOpen: false });
    expect(verdict).toMatchObject({ ok: false, reason: 'tx-closed' });
  });

  it('解析不出目标：父单干放行，有 reservation 时拒绝', () => {
    expect(checkWrite([], 'parent', [], tx).ok).toBe(true);
    expect(checkWrite([claim('a1', ['clip:c1'])], 'parent', [], tx)).toMatchObject({
      ok: false,
      reason: 'unresolved',
    });
    expect(checkWrite([], 'a1', [], tx)).toMatchObject({ ok: false, reason: 'unresolved' });
  });
});

describe('createWriteFence', () => {
  it('只读的 reservation 不占位（并发上限才有意义）', () => {
    let open = true;
    const fence = createWriteFence({ txOpen: () => open });
    fence.reserve('a1', []);
    expect(fence.active()).toBe(false);
    expect(fence.claims()).toEqual([]);
    open = false;
  });

  it('reserve / release 成对生效', () => {
    const fence = createWriteFence({ txOpen: () => true });
    fence.reserve('a1', ['clip:c1']);
    expect(fence.check('parent', ['clip:c1']).ok).toBe(false);
    fence.release('a1');
    expect(fence.check('parent', ['clip:c1']).ok).toBe(true);
  });
});

describe('claimDomains', () => {
  it('片段同时授予 clip 与 typo（文本片段的文档挂在片段上）', () => {
    const domains = claimDomains({ clips: ['c1'] });
    expect(domains).toContain('clip:c1');
    expect(domains).toContain('typo:c1');
  });

  it('调制器要单独声明（否则 bind / set 一律撞 scope）', () => {
    expect(claimDomains({ modulators: ['m1'] })).toEqual(['modulator:m1']);
  });

  it('空 scope → 空集（纯只读）', () => {
    expect(claimDomains(null)).toEqual([]);
    expect(claimDomains({})).toEqual([]);
  });

  it('overlap 判据只看交集', () => {
    expect(domainsOverlap(['clip:c1'], [])).toBe(false);
    expect(domainsOverlap(['clip:c1'], ['clip:c2'])).toBe(false);
    expect(domainsOverlap(['clip:c1', 'media'], ['media'])).toBe(true);
  });
});

/* ----------------------------------------------------------------- 预设 */

describe('子代理预设', () => {
  /**
   * 三个档**都不许**拿到的东西。分两类：
   *  - 子代理结构本身（深度固定 1）与需要人在环内的工具；
   *  - 会拆掉父会话地板的动作（撤销/事务属于父轮、整文档替换会让父的上下文失效、
   *    导出是单属主动作）。
   */
  const FORBIDDEN = [
    'spawn_agent',
    'wait_for_agent',
    'cancel_agent',
    'ask_user',
    'plugin_try',
    'plugin_install',
    'plugin_invoke',
    'media_op',
    'load_scene',
    'new_project',
    'undo',
    'redo',
    'begin_transaction',
    'commit_transaction',
    'cancel_transaction',
    'export',
    'web_search',
    'web_fetch',
  ];

  const PRESETS = ['view', 'modify', 'full'] as const;

  it('三个预设都不含越权工具', () => {
    for (const preset of PRESETS) {
      const names = presetTools(preset).map((t) => t.name);
      for (const bad of FORBIDDEN) {
        expect(names, `${preset} must not expose ${bad}`).not.toContain(bad);
      }
    }
  });

  it('只有 view 是只读的', () => {
    expect(presetTools('view').filter((t) => t.writes)).toEqual([]);
    expect(presetWritable('view')).toBe(false);
    expect(presetWritable('modify')).toBe(true);
    expect(presetWritable('full')).toBe(true);
  });

  it('三个预设都看得见画面（这是「勘察变成瞎子」那次的教训）', () => {
    for (const preset of PRESETS) {
      const names = presetTools(preset).map((t) => t.name);
      expect(names, preset).toContain('render_frame');
      expect(names, preset).toContain('render_sequence');
      expect(presetDef(preset).needsImages, preset).toBe(true);
    }
  });

  it('read 面覆盖场景 / 画面 / 源码，不看任务类型', () => {
    const names = presetTools('view').map((t) => t.name);
    for (const n of ['get_scene', 'project_stats', 'plugin_source', 'three_view', 'ui_screenshot']) {
      expect(names, n).toContain(n);
    }
  });

  it('modify 不碰轨道 / 工程 / 素材 / 插件', () => {
    const names = presetTools('modify').map((t) => t.name);
    for (const n of ['add_track', 'remove_track', 'move_track', 'set_track', 'set_project', 'media_op', 'set_asset_range', 'edit_sections', 'plugin_edit']) {
      expect(names, n).not.toContain(n);
    }
    // 片段级写要在（不然这个档没意义）。
    for (const n of ['add_clip', 'set_params', 'add_effect', 'typo_set_text']) {
      expect(names, n).toContain(n);
    }
  });

  it('full 拿得到结构写，拿不到撤销与整文档替换', () => {
    const names = presetTools('full').map((t) => t.name);
    for (const n of ['add_track', 'set_track', 'set_project', 'edit_sections', 'plugin_edit']) {
      expect(names, n).toContain(n);
    }
    for (const n of ['undo', 'redo', 'load_scene', 'export']) {
      expect(names, n).not.toContain(n);
    }
  });

  it('能写的档必须声明 scope，只读档不用', () => {
    expect(presetNeedsScope('view')).toBe(false);
    expect(presetNeedsScope('modify')).toBe(true);
    expect(presetNeedsScope('full')).toBe(true);
  });

  it('isPreset 只认三个档', () => {
    expect(isPreset('view')).toBe(true);
    expect(isPreset('explore')).toBe(false);
  });

  it('预设里列的每个名字都真实存在（拼错一个 = 静默少一个工具）', () => {
    const known = new Set(AGENT_TOOLS.map((t) => t.name));
    for (const preset of PRESETS) {
      const def = presetDef(preset);
      const names = [...def.tools, ...def.writes];
      const unknown = names.filter((n) => !known.has(n));
      expect(unknown, `${preset} lists tools that do not exist`).toEqual([]);
    }
  });
});

/* ------------------------------------------------------------- 结果契约 */

describe('parseSubagentResult', () => {
  it('裸 JSON', () => {
    const r = parseSubagentResult('{"summary":"ok","evidence":["c1"],"gaps":[],"needsDecision":null}');
    expect(r).toMatchObject({ summary: 'ok', evidence: ['c1'], gaps: [], needsDecision: null, unstructured: false });
  });

  it('包在 markdown fence 里也能取到', () => {
    const r = parseSubagentResult('Here you go:\n```json\n{"summary":"s","evidence":[]}\n```\n');
    expect(r.summary).toBe('s');
    expect(r.unstructured).toBe(false);
  });

  it('前后有废话时取第一个对象', () => {
    const r = parseSubagentResult('I looked at it. {"summary":"found 3","evidence":["t:1"]} done.');
    expect(r.summary).toBe('found 3');
  });

  it('不是 JSON 时不抛，原文当 summary 并记一条 gap', () => {
    const r = parseSubagentResult('the frame is too dark');
    expect(r.unstructured).toBe(true);
    expect(r.summary).toBe('the frame is too dark');
    expect(r.gaps.length).toBe(1);
  });

  it('空输出不抛', () => {
    const r = parseSubagentResult('   ');
    expect(r.summary).toBe('');
    expect(r.unstructured).toBe(true);
  });

  it('超长 summary 被截断到 20K', () => {
    const long = 'x'.repeat(SUMMARY_MAX_CHARS + 5000);
    const r = parseSubagentResult(JSON.stringify({ summary: long }));
    expect(r.summary.length).toBe(SUMMARY_MAX_CHARS);
  });

  it('并发上限是 8', () => {
    expect(MAX_CONCURRENT_SUBAGENTS).toBe(8);
  });

  it('解析结果里的图片引用：images 数组与内联 markdown 都收', () => {
    const r = parseSubagentResult(
      JSON.stringify({
        summary: 'see ![hero](artmatic-image://img-abc)',
        images: [
          'artmatic-image://img-1',
          { url: 'artmatic-image://img-2', caption: 'contact sheet' },
          { url: 'https://example.com/x.png' },
        ],
      }),
    );
    expect(r.images).toEqual([
      { url: 'artmatic-image://img-1' },
      { url: 'artmatic-image://img-2', caption: 'contact sheet' },
      { url: 'artmatic-image://img-abc' },
    ]);
  });

  it('非 JSON 结果也保留里面出现的图片地址', () => {
    const r = parseSubagentResult('look at artmatic-image://img-x please');
    expect(r.unstructured).toBe(true);
    expect(r.images).toEqual([{ url: 'artmatic-image://img-x' }]);
  });
});

/* ------------------------------------------------------- 图片持久化地址 */

describe('agent image store', () => {
  beforeEach(() => resetAgentImages());

  it('同一张图得到同一个地址，并写进工具回执 JSON', () => {
    const img = { base64: 'aGVsbG8=', mimeType: 'image/png', caption: 'frame' };
    const a = registerAgentImage(img);
    const b = registerAgentImage(img);
    expect(a.url).toMatch(/^artmatic-image:\/\//);
    expect(b.url).toBe(a.url);
    const text = attachImageRefs(JSON.stringify({ ok: true, data: { w: 10, h: 10 } }), [a]);
    const parsed = JSON.parse(text) as { ok: boolean; data: { imageUrl: string } };
    expect(parsed.data.imageUrl).toBe(a.url);
  });
});

/* ------------------------------------------------------- 会话层的闸门 */

function stopResult(content = 'done'): ChatResult {
  return { content, reasoning: '', toolCalls: [], usage: null, finishReason: 'stop' };
}

function oneToolCall(name: string, args: Record<string, unknown> = {}): ChatResult {
  return {
    content: '',
    reasoning: '',
    toolCalls: [{ id: 'c1', name, arguments: JSON.stringify(args) }],
    usage: null,
    finishReason: 'tool_calls',
  };
}

describe('AgentSession 的子代理形态', () => {
  it('白名单外的工具不会被执行（幻觉调用也不行）', async () => {
    const execute = vi.fn(async () => ({ ok: true, text: '{}' }));
    streamChatMock.mockResolvedValueOnce(oneToolCall('set_params', { clipId: 'c1' })).mockResolvedValueOnce(stopResult());

    const allowed = AGENT_TOOLS.filter((t) => t.name === 'get_scene');
    const session = new AgentSession({
      config: CONFIG,
      control: {
        beginTx: async () => ({ ok: true, data: { open: true } }),
        endTx: async () => ({ ok: true, data: { changed: true } }),
        sceneVersion: async () => ({ ok: false, error: { code: 'x', message: '' } }),
      } as never,
      execute,
      tools: allowed,
      onEvent: () => {},
      onStatus: () => {},
    });

    await session.send('hi');
    expect(execute).not.toHaveBeenCalled();
    const toolMsg = session.snapshot().messages.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('not-available');
  });

  it('tx:false 时不开也不关事务（父轮已经持着一笔）', async () => {
    const beginTx = vi.fn(async () => ({ ok: true as const, data: { open: true } }));
    const endTx = vi.fn(async () => ({ ok: true as const, data: { changed: true } }));
    streamChatMock.mockResolvedValueOnce(stopResult());

    const session = new AgentSession({
      config: CONFIG,
      control: { beginTx, endTx } as never,
      execute: async () => ({ ok: true, text: '{}' }),
      tx: false,
      onEvent: () => {},
      onStatus: () => {},
    });

    await session.send('hi');
    expect(beginTx).not.toHaveBeenCalled();
    expect(endTx).not.toHaveBeenCalled();
  });

  it('systemPrompt / contextLimit 生效，且 400 自愈之后仍然是子代理的人格', async () => {
    const { LlmError } = await import('../../src/agent/llm/types');
    streamChatMock.mockRejectedValueOnce(new LlmError('bad-response', 'bad')).mockResolvedValueOnce(stopResult());

    const session = new AgentSession({
      config: CONFIG,
      control: {
        beginTx: async () => ({ ok: true, data: { open: true } }),
        endTx: async () => ({ ok: true, data: { changed: true } }),
      } as never,
      execute: async () => ({ ok: true, text: '{}' }),
      systemPrompt: 'SUBAGENT PERSONA',
      contextLimit: 1234,
      onEvent: () => {},
      onStatus: () => {},
    });

    expect(session.context.limit).toBe(1234);
    await session.send('hi');
    expect(session.snapshot().messages[0]?.content).toBe('SUBAGENT PERSONA');
  });
});

/* ------------------------------------------------------------ 收件箱 */

describe('子代理结果的投递', () => {
  it('父轮开始时把排队的结论拼进这条消息', async () => {
    const sent: string[] = [];
    streamChatMock.mockImplementation((_cfg, messages: { role: string; content: unknown }[]) => {
      const last = messages[messages.length - 1];
      sent.push(typeof last?.content === 'string' ? last.content : '');
      return Promise.resolve(stopResult());
    });

    let queued = [{ text: '[subagent view a1] tracks 3-5 are empty', images: [] }];
    const session = new AgentSession({
      config: CONFIG,
      control: {
        beginTx: async () => ({ ok: true, data: { open: true } }),
        endTx: async () => ({ ok: true, data: { changed: true } }),
      } as never,
      execute: async () => ({ ok: true, text: '{}' }),
      subagents: {
        takeResults: () => {
          const out = queued;
          queued = [];
          return out;
        },
        cancelAll: () => {},
        available: () => true,
        usage: () => ({ hit: 0, miss: 0, out: 0 }),
        resetUsage: () => {},
      },
      onEvent: () => {},
      onStatus: () => {},
    });

    await session.send('continue');
    expect(sent[0]).toContain('tracks 3-5 are empty');
    expect(sent[0]).toContain('continue');
    // 只投递一次。
    expect(queued).toEqual([]);
  });
});
