import { describe, expect, it } from 'vitest';
import { createToolExecutor } from '../../src/agent/llm/executor';

/**
 * `add_clip` 的参数转发回归。
 *
 * 工具表里写了字段，但执行器漏转发时控制平面只能看到 `{ kind, start, end }`：
 * 字幕会被报成「subtitle 源必须给非空 text」，而模型反复换入参格式也永远过不去。
 * 用假控制平面只验「args → control.addClip」这一层，防止字段再次静默丢失。
 */
describe('executor add_clip 参数转发', () => {
  it('字幕的 text / subtitleStyle 原样传给 control.addClip', async () => {
    const calls: unknown[] = [];
    const control = {
      addClip: async (_trackId: string, input: unknown) => {
        calls.push(input);
        return { ok: true, data: { clipId: 'c1', start: 0, end: 1 } };
      },
    };
    const exec = createToolExecutor(control as never, {});
    const out = await exec(
      'add_clip',
      {
        trackId: 't1',
        kind: 'subtitle',
        start: 0,
        end: 1,
        text: '你好\n世界',
        subtitleStyle: { size: 80, vertical: 'top' },
      },
      {},
    );
    expect(out.ok).toBe(true);
    expect(calls).toEqual([
      {
        kind: 'subtitle',
        start: 0,
        end: 1,
        text: '你好\n世界',
        subtitleStyle: { size: 80, vertical: 'top' },
      },
    ]);
  });
});
