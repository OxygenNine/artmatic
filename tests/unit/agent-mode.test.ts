import { describe, expect, it } from 'vitest';
import {
  AGENT_MODES,
  AGENT_MODE_MARKER,
  isAgentMode,
  modeDirectiveText,
  modeTag,
} from '../../src/agent/mode';

describe('Wish / Edit 模式指令', () => {
  it('只认两档，未知值回落为 false', () => {
    expect(AGENT_MODES).toEqual(['wish', 'edit']);
    expect(isAgentMode('wish')).toBe(true);
    expect(isAgentMode('edit')).toBe(true);
    for (const bad of ['plan', 'goal', '', null, undefined, 1]) {
      expect(isAgentMode(bad), String(bad)).toBe(false);
    }
  });

  it('标签以 mark 前缀开头且两档互不相同', () => {
    expect(modeTag('wish').startsWith(AGENT_MODE_MARKER)).toBe(true);
    expect(modeTag('wish')).not.toBe(modeTag('edit'));
  });

  it('两档都声明共享完整工具集，并写清画面决定权归属', () => {
    const wish = modeDirectiveText('wish');
    const edit = modeDirectiveText('edit');
    expect(wish.startsWith(modeTag('wish'))).toBe(true);
    expect(edit.startsWith(modeTag('edit'))).toBe(true);
    for (const text of [wish, edit]) {
      expect(text).toContain('FULL toolset');
      expect(text).toContain('ask_user');
    }
    expect(wish).toContain('You own the picture');
    expect(wish).toContain('Starting from an empty project');
    expect(wish).toContain('vague idea');
    expect(edit).toContain('The user owns the picture');
  });

  it('Wish 的假设说明限定在已有工程的编辑 / 新增，从零构建不要求列假设', () => {
    const wish = modeDirectiveText('wish');
    expect(wish).toContain('Editing or adding to an existing project');
    expect(wish).toContain('do not list "assumed" caveats');
  });
});
