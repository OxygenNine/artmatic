import { describe, expect, it } from 'vitest';
import { AGENT_TOOLS, toolsFor } from '../../src/agent/tools';
import {
  META_TOOL_NAMES,
  TOOLSET_IDS,
  advertiseTools,
  applyToolsetChange,
  initialToolsets,
  isMetaTool,
  summarizeToolsets,
  toolsetOf,
} from '../../src/agent/toolsets';
import { TOOLS } from '../../mcp/tools.mjs';
import { toolsetOf as mcpToolsetOf } from '../../mcp/toolsets.mjs';

const MCP_ONLY = new Set([
  'artmatic_list_projects',
  'artmatic_compile_all',
  'artmatic_open_project',
  'artmatic_save_project',
]);

const availability = { search: true, fetch: true, subagents: true, goal: false };
const AVAILABLE = toolsFor(availability);

describe('应用内工具集与 MCP 对齐', () => {
  it('每个共享工具的组归属与 MCP 完全一致', () => {
    const problems: string[] = [];
    for (const t of TOOLS as { name: string; kind?: string }[]) {
      if (t.kind === 'meta' || MCP_ONLY.has(t.name)) continue;
      const appName = t.name.replace(/^artmatic_/, '');
      const appSet = toolsetOf(appName);
      const mcpSet = mcpToolsetOf(t.name) as string;
      if (appSet !== mcpSet) problems.push(`${appName}: app=${appSet} mcp=${mcpSet}`);
    }
    expect(problems).toEqual([]);
  });

  it('两个 meta 工具默认表里都有，且标记为 meta', () => {
    const meta = AGENT_TOOLS.filter((t) => t.meta === true).map((t) => t.name).sort();
    expect(meta).toEqual([...META_TOOL_NAMES].sort());
    for (const name of META_TOOL_NAMES) expect(isMetaTool(name)).toBe(true);
  });

  it('默认只公布 core 与 meta，不把排版 / 插件 / 3D / 感知组塞进首发 schema', () => {
    const visible = advertiseTools(AVAILABLE, initialToolsets()).map((t) => t.name);
    expect(visible).toContain('describe');
    expect(visible).toContain('toolsets');
    expect(visible).toContain('use_toolset');
    expect(visible).not.toContain('typo_measure');
    expect(visible).not.toContain('typo_add_element');
    expect(visible).not.toContain('plugin_try');
    expect(visible).not.toContain('layout3d_edit');
    for (const name of ['variant_sheet', 'param_sweep', 'layer_sheet', 'font_sheet']) {
      expect(visible).not.toContain(name);
    }
    expect(visible.length).toBeLessThan(AGENT_TOOLS.length);
  });

  it('meta 工具在清空所有组后仍然可见', () => {
    const visible = advertiseTools(AVAILABLE, new Set()).map((t) => t.name);
    expect(visible.sort()).toEqual([...META_TOOL_NAMES].sort());
  });
});

describe('applyToolsetChange / summarizeToolsets', () => {
  it('挂载 typography 只加它的工具，不改原 active', () => {
    const active = initialToolsets();
    const changed = applyToolsetChange(AVAILABLE, active, 'typography', true);
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.active).toEqual(['core', 'typography']);
    expect(changed.added).toContain('typo_add_element');
    expect(changed.added).not.toContain('plugin_try');
    expect(changed.removed).toEqual([]);
    expect(active.has('typography')).toBe(false);
    const visible = advertiseTools(AVAILABLE, changed.next).map((t) => t.name);
    expect(visible).toContain('typo_measure');
    expect(visible).toContain('describe');
    expect(visible).not.toContain('plugin_try');
  });

  it('all 全挂 / 全摘；未知名称报 not-found 并给合法 id', () => {
    const active = initialToolsets();
    const all = applyToolsetChange(AVAILABLE, active, 'all', true);
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    expect(all.active).toEqual([...TOOLSET_IDS]);
    expect(all.removed).toEqual([]);
    const visible = advertiseTools(AVAILABLE, all.next).map((t) => t.name);
    expect(visible).toContain('typo_add_element');
    expect(visible).toContain('plugin_try');
    expect(visible).toContain('layout3d_edit');
    expect(visible).toContain('variant_sheet');

    const none = applyToolsetChange(AVAILABLE, all.next, 'all', false);
    expect(none.ok).toBe(true);
    if (none.ok) {
      expect(none.active).toEqual([]);
      expect(advertiseTools(AVAILABLE, none.next).map((t) => t.name).sort()).toEqual(
        [...META_TOOL_NAMES].sort(),
      );
    }

    const bad = applyToolsetChange(AVAILABLE, active, 'nope', true);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.validIds).toEqual([...TOOLSET_IDS, 'all']);
  });

  it('summary 覆盖全部组、计数不含 meta、advertised 含 meta', () => {
    const summary = summarizeToolsets(AVAILABLE, initialToolsets(), (id) => id);
    expect(summary.sets.map((s) => s.name)).toEqual([...TOOLSET_IDS]);
    expect(summary.active).toEqual(['core']);
    expect(summary.total).toBe(AVAILABLE.length);
    expect(summary.advertised).toBe(
      advertiseTools(AVAILABLE, initialToolsets()).length,
    );
    const core = summary.sets.find((s) => s.name === 'core')!;
    expect(core.count).toBe(core.tools.length);
    expect(core.tools).not.toContain('toolsets');
    expect(core.tools).not.toContain('use_toolset');
    for (const s of summary.sets) expect(s.tools).not.toContain('toolsets');
  });
});
