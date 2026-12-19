import { describe, expect, it, vi } from 'vitest';
import {
  MINIMAL_ADD_CLIP_KINDS,
  addClipKindAllowed,
  addClipKindsForProfile,
  allowedToolsetsForProfile,
  applyProfileToCapabilities,
  filterToolsForProfile,
  nextProfileChoice,
  resolveProfile,
  toolAllowedInProfile,
  toolsetAllowedInProfile,
  withProfilePrompt,
} from '../../src/agent/profile';
import { AGENT_TOOLS, toolsFor } from '../../src/agent/tools';
import {
  advertiseTools,
  applyToolsetChange,
  initialToolsets,
  summarizeToolsets,
} from '../../src/agent/toolsets';
import { getCapabilities } from '../../src/agent/capabilities';
import { TOOLS } from '../../mcp/tools.mjs';
import {
  advertisedNames,
  parseToolsetSpec,
  toolsInToolset,
  toolsetsForProfile,
} from '../../mcp/toolsets.mjs';
import {
  addClipKindAllowed as mcpAddClipKindAllowed,
  toolAllowedInProfile as mcpToolAllowedInProfile,
} from '../../mcp/profile.mjs';

const AVAILABLE = toolsFor({ search: true, fetch: true, subagents: true });
const MINIMAL_FORBIDDEN = [
  'typo_add_element',
  'typo_measure',
  'get_typography_capabilities',
  'get_typography_doc',
  'layout3d_read',
  'layout3d_edit',
  'layout3d_convert',
  'set_generator',
  'seed_pattern_from_asset',
];
const MINIMAL_KEPT = [
  'add_clip',
  'set_three_code',
  'three_status',
  'three_view',
  'three_grep',
  'set_params',
  'add_effect',
  'add_effect_clip',
  'set_transition',
  'render_frame',
  'render_sequence',
  'frame_signature',
  'variant_sheet',
  'param_sweep',
  'layer_sheet',
  'font_sheet',
  'palette_sheet',
  'plan_write',
  'note_write',
  'read_skill',
  'spawn_agent',
  'ask_user',
  'export',
  'demo_search',
  'demo_open',
  'demo_close',
  'plugin_try',
  'plugin_install',
  'plugin_edit',
  'plugin_view',
  'plugin_check',
];

describe('Profile 解析与三态', () => {
  it('auto 在 Wish 下开启极简，在 Edit 下回落完整', () => {
    expect(resolveProfile('auto', 'wish')).toBe('minimal');
    expect(resolveProfile('auto', 'edit')).toBe('full');
  });

  it('显式选择覆盖默认', () => {
    expect(resolveProfile('minimal', 'edit')).toBe('minimal');
    expect(resolveProfile('full', 'wish')).toBe('full');
  });

  it('三态循环 auto → minimal → full → auto', () => {
    expect(nextProfileChoice('auto')).toBe('minimal');
    expect(nextProfileChoice('minimal')).toBe('full');
    expect(nextProfileChoice('full')).toBe('auto');
  });
});

describe('极简模式的工具过滤', () => {
  it('隐藏排版 / 生成器 / 3D 草稿，保留 three、特效、观察与插件工具', () => {
    for (const name of MINIMAL_FORBIDDEN) {
      expect(toolAllowedInProfile(name, 'minimal'), name).toBe(false);
    }
    for (const name of MINIMAL_KEPT) {
      expect(toolAllowedInProfile(name, 'minimal'), name).toBe(true);
    }
    for (const t of AVAILABLE) expect(toolAllowedInProfile(t.name, 'full'), t.name).toBe(true);
  });

  it('工具集只允许 core / plugin / look', () => {
    expect(allowedToolsetsForProfile('minimal')).toEqual(['core', 'plugin', 'look']);
    expect(toolsetAllowedInProfile('typography', 'minimal')).toBe(false);
    expect(toolsetAllowedInProfile('layout3d', 'minimal')).toBe(false);
    expect(toolsetAllowedInProfile('plugin', 'minimal')).toBe(true);
    expect(toolsetAllowedInProfile('core', 'minimal')).toBe(true);
    expect(toolsetAllowedInProfile('look', 'minimal')).toBe(true);
  });

  it('add_clip 的 kind 收窄为 three / solid / image / video', () => {
    expect(MINIMAL_ADD_CLIP_KINDS).toEqual(['three', 'solid', 'image', 'video']);
    for (const kind of ['three', 'solid', 'image', 'video']) {
      expect(addClipKindAllowed(kind, 'minimal'), kind).toBe(true);
    }
    for (const kind of ['algo', 'text', 'subtitle', 'layout']) {
      expect(addClipKindAllowed(kind, 'minimal'), kind).toBe(false);
    }
    expect(addClipKindsForProfile('full')).toContain('subtitle');
  });

  it('公布集合按 Profile 过滤，挂载被禁工具集返回 not-available 且不能靠 all 绕回', () => {
    const visible = advertiseTools(AVAILABLE, initialToolsets(), 'minimal').map((t) => t.name);
    expect(visible).toContain('add_clip');
    expect(visible).toContain('render_frame');
    expect(visible).not.toContain('typo_measure');
    expect(visible).not.toContain('layout3d_edit');
    expect(visible).not.toContain('set_generator');

    const rejected = applyToolsetChange(AVAILABLE, initialToolsets(), 'typography', true, 'minimal');
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.code).toBe('not-available');
      expect(rejected.validIds).toEqual(['core', 'plugin', 'look', 'all']);
    }

    const plugin = applyToolsetChange(AVAILABLE, initialToolsets(), 'plugin', true, 'minimal');
    expect(plugin.ok).toBe(true);
    if (plugin.ok) expect(plugin.active).toEqual(['core', 'plugin']);

    const all = applyToolsetChange(AVAILABLE, initialToolsets(), 'all', true, 'minimal');
    expect(all.ok).toBe(true);
    if (all.ok) {
      expect(all.active).toEqual(['core', 'plugin', 'look']);
      const names = advertiseTools(AVAILABLE, all.next, 'minimal').map((t) => t.name);
      expect(names).toContain('plugin_try');
      expect(names).not.toContain('typo_measure');
      expect(names).not.toContain('layout3d_edit');
      expect(names).not.toContain('set_generator');
    }
  });

  it('toolsets 汇总按 Profile 收窄投影与总数', () => {
    const summary = summarizeToolsets(AVAILABLE, initialToolsets(), (id) => id, 'minimal');
    expect(summary.sets.map((s) => s.name)).toEqual(['core', 'plugin', 'look']);
    expect(summary.total).toBe(AVAILABLE.filter((t) => toolAllowedInProfile(t.name, 'minimal')).length);
    const core = summary.sets.find((s) => s.name === 'core')!;
    expect(core.tools).not.toContain('set_generator');
    expect(core.tools).toContain('add_clip');
    const plugin = summary.sets.find((s) => s.name === 'plugin')!;
    expect(plugin.tools).toContain('plugin_try');
  });

  it('filterToolsForProfile 不修改入参', () => {
    const input = [...AGENT_TOOLS];
    const out = filterToolsForProfile(input, 'minimal');
    expect(out.length).toBeLessThan(input.length);
    expect(input).toEqual(AGENT_TOOLS);
  });
});

describe('应用内与 MCP 的 Profile 规则一致', () => {
  it('工具表逐条一致（MCP 的 artmatic_ 前缀剥离后同一判据）', () => {
    const problems: string[] = [];
    for (const t of TOOLS as { name: string }[]) {
      const appName = t.name.replace(/^artmatic_/, '');
      if (toolAllowedInProfile(appName, 'minimal') !== mcpToolAllowedInProfile(t.name, 'minimal')) {
        problems.push(appName);
      }
    }
    expect(problems).toEqual([]);
  });

  it('工具集与 add_clip 清单一致', () => {
    expect(toolsetsForProfile('minimal')).toEqual([...allowedToolsetsForProfile('minimal')]);
    for (const kind of ['three', 'solid', 'image', 'video', 'algo', 'text', 'subtitle', 'layout']) {
      expect(mcpAddClipKindAllowed(kind, 'minimal')).toBe(addClipKindAllowed(kind, 'minimal'));
    }
    expect(mcpAddClipKindAllowed('effect', 'minimal')).toBe(false);
  });

  it('MCP 公布集 / use_toolset 按 Profile 收窄', () => {
    const shown = advertisedNames(['core', 'plugin', 'typography'], 'minimal');
    expect(shown).toContain('artmatic_add_clip');
    expect(shown).toContain('artmatic_plugin_try');
    expect(shown).not.toContain('artmatic_typo_add_element');
    expect(shown).not.toContain('artmatic_set_generator');
    expect(toolsInToolset('core', 'minimal')).not.toContain('artmatic_set_generator');

    expect(parseToolsetSpec('all', 'minimal').active).toEqual(['core', 'plugin', 'look']);
    const spec = parseToolsetSpec('typography,core', 'minimal');
    expect(spec.active).toEqual(['core']);
    expect(spec.unknown).toEqual(['typography']);
  });
});

describe('能力清单按 Profile 裁剪', () => {
  const full = getCapabilities();
  const minimal = applyProfileToCapabilities(full, 'minimal');

  it('清空生成器、隐藏 3D 草稿、收窄源类型', () => {
    expect(minimal.profile).toBe('minimal');
    expect(minimal.generators).toEqual([]);
    expect(minimal.intents.generators).toEqual([]);
    expect(minimal.layout3d).toBeUndefined();
    expect(minimal.sourceTypes).toEqual([...MINIMAL_ADD_CLIP_KINDS]);
    expect(Object.keys(minimal.defAliases.generators)).toEqual([]);
    expect(minimal.effects.length).toBe(full.effects.length);
    expect(minimal.transitions.length).toBe(full.transitions.length);
  });

  it('features.three 位于清单前部，且不包含生成器说明段', () => {
    const keys = Object.keys(minimal);
    expect(keys.indexOf('features')).toBeLessThan(keys.indexOf('effects'));
    expect(keys.indexOf('effects')).toBeLessThan(keys.indexOf('transitions'));
    expect(Object.keys(minimal.features)[0]).toBe('three');
    expect(minimal.features.three).toBeDefined();
    expect('subtitle' in minimal.features).toBe(false);
    expect('particles' in minimal.features).toBe(false);
    expect('fluid' in minimal.features).toBe(false);
    expect('modulation' in minimal.features).toBe(false);
    expect(JSON.stringify(minimal)).not.toContain('"layout3d"');
  });

  it('features.three 在最前，极简清单落在工具结果上限内', () => {
    const json = JSON.stringify(minimal);
    expect(json.indexOf('"three"')).toBeLessThan(64);
    expect(json.length).toBeLessThan(20_000);
    expect(json.length).toBeLessThan(JSON.stringify(full).length);
  });

  it('full 原样返回', () => {
    expect(applyProfileToCapabilities(full, 'full')).toBe(full);
  });
});

describe('Profile 提示词', () => {
  it('minimal 附加 three-only 约束与插件块限制，full 不加', () => {
    const base = 'BASE';
    expect(withProfilePrompt(base, 'full')).toBe(base);
    const text = withProfilePrompt(base, 'minimal');
    expect(text.startsWith(base)).toBe(true);
    expect(text).toContain('minimal (three-only)');
    expect(text).toContain('features.three');
    expect(text).toContain('generators');
    expect(text).toContain('typography');
  });
});
