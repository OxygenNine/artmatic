/**
 * profile.mjs — MCP 网关侧的 Agent Profile 规则（与 `src/agent/profile.ts` 对齐）。
 *
 * 网关是纯 Node 进程，不能直接 import TS；两份规则由
 * `tests/unit/agent-profile.test.ts` 逐工具比对，漂移会变红。
 *
 * 极简模式（minimal）：隐藏并拒绝排版 / 生成器 / 3D 草稿工具，`add_clip` 只允许
 * three / solid / image / video；插件工具保留，清单块由页面内控制平面拒绝
 * generators 与 typography。
 */

export const PROFILE_IDS = ['full', 'minimal'];

export function isProfileId(value) {
  return value === 'full' || value === 'minimal';
}

export function parseProfile(raw) {
  const v = String(raw ?? '').trim();
  return isProfileId(v) ? v : 'full';
}

export function bareToolName(name) {
  return String(name).startsWith('artmatic_') ? String(name).slice('artmatic_'.length) : String(name);
}

/** 与 `TOOLSET_NAMES` 同序（不能 import toolsets.mjs：后者要 import 本文件）。 */
export const ALL_TOOLSETS = ['core', 'typography', 'plugin', 'layout3d', 'look'];
export const MINIMAL_TOOLSETS = ['core', 'plugin', 'look'];

export function allowedToolsetsForProfile(profile = 'full') {
  return profile === 'minimal' ? MINIMAL_TOOLSETS : ALL_TOOLSETS;
}

export function toolsetAllowedInProfile(id, profile = 'full') {
  return profile === 'full' || MINIMAL_TOOLSETS.includes(id);
}

const MINIMAL_FORBIDDEN_TOOLS = new Set(['set_generator', 'seed_pattern_from_asset']);
const MINIMAL_FORBIDDEN_PREFIXES = ['typo_', 'layout3d_', 'get_typography_'];

export function toolAllowedInProfile(name, profile = 'full') {
  if (profile === 'full') return true;
  const bare = bareToolName(name);
  if (MINIMAL_FORBIDDEN_TOOLS.has(bare)) return false;
  return !MINIMAL_FORBIDDEN_PREFIXES.some((prefix) => bare.startsWith(prefix));
}

export const ALL_ADD_CLIP_KINDS = ['algo', 'solid', 'image', 'video', 'text', 'subtitle', 'three', 'layout'];
export const MINIMAL_ADD_CLIP_KINDS = ['three', 'solid', 'image', 'video'];

export function addClipKindsForProfile(profile = 'full') {
  return profile === 'minimal' ? MINIMAL_ADD_CLIP_KINDS : ALL_ADD_CLIP_KINDS;
}

export function addClipKindAllowed(kind, profile = 'full') {
  return addClipKindsForProfile(profile).includes(String(kind));
}

/** `tools/list` 的公布集合（meta 永远在内，其余按 Profile 过滤）。 */
export function profileFilterNames(names, profile = 'full') {
  if (profile === 'full') return new Set(names);
  return new Set([...names].filter((n) => toolAllowedInProfile(n, profile)));
}

export function pluginBlockViolation(blocks, profile = 'full') {
  if (profile !== 'minimal' || !blocks) return null;
  const generators = blocks.generators === true;
  const typography = blocks.typography === true;
  return generators || typography ? { generators, typography } : null;
}
