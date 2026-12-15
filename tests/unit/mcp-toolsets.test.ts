/**
 * 工具集划分的守卫。
 *
 * 守的是三件事：
 *  1. **每个工具恰好落在一组**（漏了 = 它永远不会被公布；落两组 = 前后两份清单不一致）。
 *  2. `meta` 工具不属于任何一组（它们永远公布，进了组会被「摘掉 core」误伤）。
 *  3. **默认公布数在客户端的告警线以下** —— 这条是这次改动的全部理由，不钉住它
 *     下次加十个排版工具就悄悄回到 100+。
 */

import { describe, expect, it } from 'vitest';
import { TOOLS } from '../../mcp/tools.mjs';
import {
  META_TOOL_NAMES,
  TOOLSETS,
  TOOLSET_NAMES,
  advertisedNames,
  parseToolsetSpec,
  toolsetOf,
  toolsInToolset,
} from '../../mcp/toolsets.mjs';

/** WorkBuddy 一类客户端在 80 个以上开始提示「影响回复质量」。 */
const CLIENT_WARN_AT = 80;

const payload = TOOLS.filter((t) => t.kind !== 'meta');

describe('工具集划分', () => {
  it('每个非 meta 工具恰好落在一组', () => {
    const seen = new Map<string, string>();
    const dup: string[] = [];
    for (const set of TOOLSET_NAMES) {
      for (const name of toolsInToolset(set)) {
        if (seen.has(name)) dup.push(`${name}（${seen.get(name)} + ${set}）`);
        seen.set(name, set);
      }
    }
    expect(dup).toEqual([]);
    expect([...seen.keys()].sort()).toEqual(payload.map((t) => t.name).sort());
  });

  it('meta 工具不进任何一组', () => {
    expect(META_TOOL_NAMES.length).toBeGreaterThan(0);
    for (const name of META_TOOL_NAMES) {
      for (const set of TOOLSET_NAMES) {
        expect(toolsInToolset(set)).not.toContain(name);
      }
    }
  });

  it('排版 / 插件两组按前缀收全了', () => {
    const typo = payload.filter((t) => t.name.startsWith('artmatic_typo_')).map((t) => t.name);
    const plugin = payload.filter((t) => t.name.startsWith('artmatic_plugin_')).map((t) => t.name);
    expect(toolsInToolset('typography').sort()).toEqual(typo.sort());
    expect(toolsInToolset('plugin').sort()).toEqual(plugin.sort());
    expect(typo.length).toBeGreaterThan(20);
    expect(plugin.length).toBeGreaterThan(8);
  });

  it('core 是兜底组：不属于任何前缀的都归它', () => {
    for (const t of payload) {
      const expected = Object.entries(TOOLSETS).find(([, raw]) => {
        const def = raw as { prefix?: string | null; names?: readonly string[] };
        return (def.prefix && t.name.startsWith(def.prefix)) || (def.names && def.names.includes(t.name));
      });
      expect(toolsetOf(t.name)).toBe(expected ? expected[0] : 'core');
    }
  });
});

describe('公布集', () => {
  it('默认（core）在客户端告警线以下，全集明显在上面', () => {
    const dflt = advertisedNames(parseToolsetSpec(undefined).active);
    expect(dflt.size).toBeLessThan(CLIENT_WARN_AT);
    expect(advertisedNames(TOOLSET_NAMES).size).toBeGreaterThan(CLIENT_WARN_AT);
  });

  it('meta 工具永远在内 —— 摘光所有组也能问到索引', () => {
    const onlyMeta = advertisedNames([]);
    expect([...onlyMeta].sort()).toEqual([...META_TOOL_NAMES].sort());
  });

  it('默认集含冷启动入口与排版之外的主力工具', () => {
    const dflt = advertisedNames(['core']);
    for (const name of [
      'artmatic_new_project',
      'artmatic_get_scene',
      'artmatic_add_clip',
      'artmatic_render_frame',
      'artmatic_export',
      'artmatic_toolsets',
    ]) {
      expect(dflt.has(name), name).toBe(true);
    }
    expect(dflt.has('artmatic_typo_add_element')).toBe(false);
  });
});

describe('parseToolsetSpec', () => {
  it('空 = core', () => {
    expect(parseToolsetSpec(undefined)).toEqual({ active: ['core'], unknown: [] });
    expect(parseToolsetSpec('  ')).toEqual({ active: ['core'], unknown: [] });
  });

  it('all = 全部分组，顺序稳定', () => {
    expect(parseToolsetSpec('all').active).toEqual(TOOLSET_NAMES);
  });

  it('多个名字去重保序，不认识的单独收集、不顶掉认识的', () => {
    expect(parseToolsetSpec('typography, core ,typography')).toEqual({
      active: ['typography', 'core'],
      unknown: [],
    });
    expect(parseToolsetSpec('nope,typography')).toEqual({ active: ['typography'], unknown: ['nope'] });
  });

  it('一个都不认识时退回 core，不让网关起不来', () => {
    expect(parseToolsetSpec('nope')).toEqual({ active: ['core'], unknown: ['nope'] });
  });
});
