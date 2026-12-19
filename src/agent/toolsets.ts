/**
 * toolsets.ts — 应用内 Agent 的工具集（与 MCP 网关 `mcp/toolsets.mjs` 对齐）。
 *
 * 默认只向模型公布 `core`；排版 / 插件 / 3D 草稿 / 感知拼图各自成组，按需用
 * `use_toolset` 挂载。目的是让系统提示与每次请求的 schema 不被一百多个工具的
 * 描述吃掉 —— MCP 侧已经这样做了，应用内不能继续全量直发。
 *
 * 归属判据与 MCP 一致：`typo_` / `plugin_` / `layout3d_` 前缀，加上感知层与配色资产
 * 的显式名字；其余都落 `core`。两个 meta 工具永远可见，不参与分组计数。
 * 两边分组的一致性由 `tests/unit/agent-toolsets.test.ts` 守。
 */

import type { MessageKey } from '../i18n/locales';
import {
  allowedToolsetsForProfile,
  toolAllowedInProfile,
  toolsetAllowedInProfile,
  type AgentProfileId,
} from './profile';

export type ToolsetId = 'core' | 'typography' | 'plugin' | 'layout3d' | 'look';

export const TOOLSET_IDS: readonly ToolsetId[] = [
  'core',
  'typography',
  'plugin',
  'layout3d',
  'look',
];

export const TOOLSET_LABEL_KEYS: Record<ToolsetId, MessageKey> = {
  core: 'agent.toolset.core',
  typography: 'agent.toolset.typography',
  plugin: 'agent.toolset.plugin',
  layout3d: 'agent.toolset.layout3d',
  look: 'agent.toolset.look',
};

export const META_TOOL_NAMES = new Set(['toolsets', 'use_toolset']);

const PREFIX_TOOLSETS: readonly (readonly [string, ToolsetId])[] = [
  ['typo_', 'typography'],
  ['plugin_', 'plugin'],
  ['layout3d_', 'layout3d'],
];

const LOOK_TOOLS = new Set([
  'variant_sheet',
  'param_sweep',
  'layer_sheet',
  'font_sheet',
  'palette_sheet',
  'set_palette',
  'save_palette',
  'set_design_tokens',
  'demo_search',
  'demo_open',
  'demo_close',
]);

export function isMetaTool(name: string): boolean {
  return META_TOOL_NAMES.has(name);
}

/** 工具属于哪一组。meta 工具也会落到 core，但展示/计数时都会被显式排除。 */
export function toolsetOf(name: string): ToolsetId {
  for (const [prefix, id] of PREFIX_TOOLSETS) {
    if (name.startsWith(prefix)) return id;
  }
  if (LOOK_TOOLS.has(name)) return 'look';
  return 'core';
}

export function initialToolsets(): Set<ToolsetId> {
  return new Set<ToolsetId>(['core']);
}

export interface ToolsetToolLike {
  name: string;
  meta?: true;
}

/** 这一轮真正发给模型的工具：meta 永远在，其余只在已挂载且 Profile 允许的组里。 */
export function advertiseTools<T extends ToolsetToolLike>(
  available: readonly T[],
  active: ReadonlySet<ToolsetId>,
  profile: AgentProfileId = 'full',
): T[] {
  return available.filter(
    (t) =>
      toolAllowedInProfile(t.name, profile) &&
      (t.meta === true || active.has(toolsetOf(t.name))),
  );
}

/** 某组的工具名（不含 meta）；按 Profile 过滤掉被禁的工具。 */
export function toolsInToolset<T extends ToolsetToolLike>(
  available: readonly T[],
  id: ToolsetId,
  profile: AgentProfileId = 'full',
): string[] {
  return available
    .filter((t) => t.meta !== true && toolsetOf(t.name) === id && toolAllowedInProfile(t.name, profile))
    .map((t) => t.name);
}

export interface ToolsetSummary {
  active: ToolsetId[];
  advertised: number;
  total: number;
  sets: {
    name: ToolsetId;
    label: string;
    count: number;
    active: boolean;
    tools: string[];
  }[];
}

export function summarizeToolsets<T extends ToolsetToolLike>(
  available: readonly T[],
  active: ReadonlySet<ToolsetId>,
  labelOf: (id: ToolsetId) => string,
  profile: AgentProfileId = 'full',
): ToolsetSummary {
  const visible = advertiseTools(available, active, profile);
  const allowed = allowedToolsetsForProfile(profile);
  return {
    active: TOOLSET_IDS.filter((id) => active.has(id) && toolsetAllowedInProfile(id, profile)),
    advertised: visible.length,
    total: available.filter((t) => toolAllowedInProfile(t.name, profile)).length,
    sets: TOOLSET_IDS.filter((id) => allowed.includes(id)).map((id) => {
      const tools = toolsInToolset(available, id, profile);
      return {
        name: id,
        label: labelOf(id),
        count: tools.length,
        active: active.has(id),
        tools,
      };
    }),
  };
}

export type ToolsetChange =
  | {
      ok: true;
      next: Set<ToolsetId>;
      active: ToolsetId[];
      advertised: number;
      added: string[];
      removed: string[];
    }
  | {
      ok: false;
      code: 'not-found' | 'not-available';
      validIds: (ToolsetId | 'all')[];
    };

/** 挂载 / 卸载一组或 `all`。改动只影响下一次公布，不碰工程与撤销栈。 */
export function applyToolsetChange<T extends ToolsetToolLike>(
  available: readonly T[],
  active: ReadonlySet<ToolsetId>,
  rawName: string,
  on: boolean,
  profile: AgentProfileId = 'full',
): ToolsetChange {
  const asked = rawName.trim();
  const allowed = allowedToolsetsForProfile(profile);
  if (asked !== 'all' && !TOOLSET_IDS.includes(asked as ToolsetId)) {
    return { ok: false, code: 'not-found', validIds: [...allowed, 'all'] };
  }
  if (asked !== 'all' && !toolsetAllowedInProfile(asked as ToolsetId, profile)) {
    return { ok: false, code: 'not-available', validIds: [...allowed, 'all'] };
  }
  const targets: readonly ToolsetId[] =
    asked === 'all' ? allowed : [asked as ToolsetId];
  const before = advertiseTools(available, active, profile).map((t) => t.name);
  const next = new Set(active);
  if (asked === 'all' && on) {
    // `all` 只挂 Profile 允许的组：被禁的组不能借 `all` 绕回来。
    for (const id of allowed) next.add(id);
  } else {
    for (const id of targets) {
      if (on) next.add(id);
      else next.delete(id);
    }
  }
  const after = advertiseTools(available, next, profile).map((t) => t.name);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return {
    ok: true,
    next,
    active: TOOLSET_IDS.filter((id) => next.has(id) && allowed.includes(id)),
    advertised: after.length,
    added: after.filter((n) => !beforeSet.has(n)),
    removed: before.filter((n) => !afterSet.has(n)),
  };
}
